// Milestone 6A regression matrix:
// - External root/tree discipline prompts + fork KV-cache byte identity + todo_write direct
// - 4-tier tree quota presets / session columns / dynamic orchestration_quota / deadlock-free slots
// - Strict per-session isolation (graph / board / war board / projection)
// - Own-agent-circle default fact anchor + deleted settlement backfill
// - TB/LR adaptive layout + live pulse helpers
// - Deferred in-flight delivery lock + root fact self-wake guard + transcript text cleanliness
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m6a-test-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const arsenalDir = path.join(tmpRoot, "arsenal");
for (const d of [dataDir, piDir, path.join(arsenalDir, "skills"), path.join(arsenalDir, "kb"), path.join(arsenalDir, "packs")]) {
	fs.mkdirSync(d, { recursive: true });
}
process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.HOST = "127.0.0.1";
process.env.PORT = "0";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The test uses an isolated SEC_ARSENAL_DIR; seed its prompts from the bundled editable source.
fs.mkdirSync(path.join(arsenalDir, "prompts"), { recursive: true });
for (const name of ["root-commander.md", "tree-node.md"]) {
	fs.copyFileSync(path.join(REPO_ROOT, "sec-arsenal", "prompts", name), path.join(arsenalDir, "prompts", name));
}
const dbMod = await import("../server/db.ts");
const wsMod = await import("../server/workspace-manager.ts");
const opsMod = await import("../server/ops-graph.ts");
const boardMod = await import("../server/board-protocol.ts");
const graphMod = await import("../server/graph-projection.ts");
const launcherMod = await import("../server/agent-tree/node-launcher.ts");
const treeToolsMod = await import("../server/agent-tree/tree-tools.ts");
const registryMod = await import("../server/agent-tree/node-registry.ts");
const sharedMod = await import("../server/agent-tree/shared.ts");
const warMod = await import("../server/agent-tree/war-board.ts");
const transcriptMod = await import("../server/agent-tree/transcript.ts");
const livePulseMod = await import("../server/agent-tree/live-pulse.ts");
const quotaMod = await import("../server/agent-tree/tree-quota.ts");
const deferredMod = await import("../server/deferred-coordinator.ts");
const turnCtxMod = await import("../server/runtime/turn-context.ts");
const toolpackMod = await import("../server/toolpack-manager.ts");
const layoutMod = await import("../client/src/components/ops/ops-layout.ts");
const indexMod = await import("../server/index.ts");
const { app, runtime } = indexMod;

const coordinators: Array<InstanceType<typeof deferredMod.DeferredResultCoordinator>> = [];

after(async () => {
	for (const active of registryMod.listActiveNodes()) registryMod.unregisterActiveNode(active.runId, "test_finished");
	for (const c of coordinators) c.stop();
	await runtime.shutdown().catch(() => {});
	try {
		dbMod.closeDatabase();
	} catch {
		// already closed
	}
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		// best effort cleanup
	}
});

let wsSeq = 0;
function makeWs(tag: string) {
	wsSeq += 1;
	const rootDir = path.join(tmpRoot, "workspaces", `${tag}-${wsSeq}`);
	fs.mkdirSync(rootDir, { recursive: true });
	const ws = wsMod.createWorkspace({ name: `m6a-${tag}-${wsSeq}`, rootDir });
	new opsMod.OpsGraphManager().ensureScopeNodes(ws.id);
	return ws;
}

let sesSeq = 0;
function makeSession(workspaceId: string, quota?: { depth?: number; concurrency?: number }) {
	sesSeq += 1;
	const s = dbMod.insertSession({
		workspace_id: workspaceId,
		title: `m6a-session-${sesSeq}`,
		session_file: path.join(tmpRoot, `m6a_ses_${sesSeq}.jsonl`),
	});
	if (quota) {
		dbMod.updateSession(s.id, {
			...(quota.depth !== undefined ? { tree_max_depth: quota.depth } : {}),
			...(quota.concurrency !== undefined ? { tree_max_concurrency: quota.concurrency } : {}),
		});
	}
	return dbMod.getSessionById(s.id)!;
}

function makeFakeFactory() {
	return {
		resolveTierModel: () => undefined,
		async createSession(opts: Record<string, unknown>) {
			const session = {
				model: { provider: (opts.provider as string) || "fake-prov", id: (opts.modelId as string) || "fake-model", contextWindow: 128000 },
				messages: [] as Array<Record<string, unknown>>,
				sessionFile: (opts.sessionManager as { getSessionFile: () => string | null }).getSessionFile(),
				isStreaming: false,
				subscribe: () => () => {},
				async prompt(text: string) {
					session.messages.push({ role: "user", content: text });
					session.messages.push({ role: "assistant", content: [{ type: "text", text: "FAKE_DONE" }] });
				},
				getSessionStats: () => ({ tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 }, cost: 0 }),
				async abort() {},
				dispose() {},
			};
			return { session, engineHandle: {}, profile: {}, readOnly: false, workingDir: opts.workingDir as string };
		},
		async releaseRunResources() {},
	};
}

function makeDeps(workspaceId: string, parentSessionId: string, events: unknown[], extra?: Record<string, unknown>) {
	const coordinator = new deferredMod.DeferredResultCoordinator();
	coordinators.push(coordinator);
	coordinator.setDeliverHandler(async () => {});
	return {
		workspaceId,
		parentSessionId,
		parentRunId: null as string | null,
		depth: 0,
		agentFactory: makeFakeFactory() as never,
		deferredCoordinator: coordinator,
		emitToParent: (ev: unknown) => events.push(ev),
		broadcastWorkspaceEvent: (_ws: string, ev: unknown) => events.push(ev),
		...extra,
	} as Record<string, unknown> & { parentRunId: string | null; depth: number; workspaceId: string; parentSessionId: string };
}

async function req(method: string, urlPath: string, body?: unknown) {
	const res = await app.request(urlPath, {
		method,
		headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	let json: any = null;
	try {
		json = JSON.parse(text);
	} catch {
		json = text;
	}
	return { status: res.status, json };
}

function edgesBetween(workspaceId: string, sourceId: string, targetId: string) {
	return dbMod.listOpsEdgesByWorkspace(workspaceId).filter((e) => e.source_id === sourceId && e.target_id === targetId);
}

test("m6a-A: external discipline prompts, workspace override, root/child static split, fork KV-cache identity, todo_write direct", () => {
	const bundledRoot = path.join(REPO_ROOT, "sec-arsenal", "prompts", "root-commander.md");
	const bundledTree = path.join(REPO_ROOT, "sec-arsenal", "prompts", "tree-node.md");
	for (const f of [bundledRoot, bundledTree]) assert.ok(fs.existsSync(f), `${f} must exist`);
	const rootText = fs.readFileSync(bundledRoot, "utf8");
	const treeText = fs.readFileSync(bundledTree, "utf8");
	const siblingArsenal = path.resolve(REPO_ROOT, "..", "sec-arsenal");
	const siblingRoot = path.join(siblingArsenal, "prompts", "root-commander.md");
	const siblingTree = path.join(siblingArsenal, "prompts", "tree-node.md");
	if (fs.existsSync(siblingRoot) && fs.existsSync(siblingTree)) {
		assert.equal(fs.readFileSync(siblingRoot, "utf8"), rootText, "external and bundled root-commander.md must stay in sync");
		assert.equal(fs.readFileSync(siblingTree, "utf8"), treeText, "external and bundled tree-node.md must stay in sync");
	}
	for (const kw of ["永远纯总控", "todo_write", "Sub-Root", "child_max_concurrency", "scope_root"]) assert.ok(rootText.includes(kw), `root prompt missing ${kw}`);
	for (const kw of ["Worker × Sub-Root", "subagent_fork", "derived_from", "4 个自然作结点", "Flag 回写"]) assert.ok(treeText.includes(kw), `tree prompt missing ${kw}`);

	const ws = makeWs("prompts");
	const overrideDir = path.join(ws.root_dir, ".secdeck", "prompts");
	fs.mkdirSync(overrideDir, { recursive: true });
	const overridePath = path.join(overrideDir, "tree-node.md");
	fs.writeFileSync(overridePath, "WORKSPACE_OVERRIDE_TREE_NODE_V1", "utf8");
	assert.equal(turnCtxMod.loadDisciplinePrompt("tree-node", ws.root_dir), "WORKSPACE_OVERRIDE_TREE_NODE_V1");
	fs.rmSync(overridePath);
	assert.equal(turnCtxMod.loadDisciplinePrompt("tree-node", ws.root_dir), treeText.trim(), "without override falls back to bundled arsenal prompts");

	const tp = new toolpackMod.ToolpackManager();
	const rootStatic = turnCtxMod.buildStaticSystemAddendum({ workspaceId: ws.id, roleProfileId: "general", includeBlackboard: true, toolpackManager: tp, isRoot: true });
	const childStatic1 = turnCtxMod.buildStaticSystemAddendum({ workspaceId: ws.id, roleProfileId: "worker", includeBlackboard: true, toolpackManager: tp, isRoot: false });
	const childStatic2 = turnCtxMod.buildStaticSystemAddendum({ workspaceId: ws.id, roleProfileId: "explore", includeBlackboard: true, toolpackManager: tp, isRoot: false });
	assert.ok(rootStatic.includes("永远纯总控"));
	assert.equal(rootStatic.includes("Worker × Sub-Root 一体两面"), false);
	assert.ok(childStatic1.includes("Worker × Sub-Root 一体两面"));
	assert.equal(childStatic1, childStatic2, "all depth>=1 nodes must receive byte-identical static prefix");
	assert.equal(childStatic1.includes("<orchestration_quota"), false, "dynamic quota must never pollute static prefix");
	assert.equal(rootStatic.includes("<orchestration_quota"), false);

	const factorySrc = fs.readFileSync(path.join(REPO_ROOT, "server", "agent-factory.ts"), "utf8");
	const setMatch = /const LEAN_RUNTIME_DIRECT_NAMES = new Set<string>\(\[([\s\S]*?)\]\);/.exec(factorySrc);
	assert.ok(setMatch);
	const directNames = [...setMatch![1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
	assert.equal(directNames.length, 19);
	assert.ok(directNames.includes("todo_write"));
	const toolSearchSrc = fs.readFileSync(path.join(REPO_ROOT, "server", "tool-search.ts"), "utf8");
	assert.match(toolSearchSrc, /MAX_RECOMMENDED_DIRECT_CUSTOM_TOOLS\s*=\s*25/);
	assert.ok(factorySrc.includes('isRoot: opts.mode === "main"'));
});

test("m6a-B: preference presets + session tree quota API clamp/zero persistence", async () => {
	const before = await req("GET", "/api/preferences");
	assert.equal(before.status, 200);
	assert.equal(before.json.preferences.treeQuotaPresets.length, 3);
	assert.deepEqual(before.json.preferences.treeQuotaPresets.map((p: any) => p.id), ["serial", "standard", "fleet"]);

	const put = await req("PUT", "/api/preferences", {
		preferences: {
			treeQuotaPresets: [
				{ name: "自定义串行", maxDepth: 99, maxConcurrency: 0 },
				{ name: "", maxDepth: -3, maxConcurrency: 99 },
				{ name: "大舰队改", maxDepth: 5, maxConcurrency: 9 },
			],
		},
	});
	assert.equal(put.status, 200);
	const presets = put.json.preferences.treeQuotaPresets;
	assert.equal(presets.length, 3);
	assert.equal(presets[0].name, "自定义串行");
	assert.equal(presets[0].maxDepth, 8);
	assert.equal(presets[0].maxConcurrency, 1);
	assert.equal(presets[1].name, "标准波次");
	assert.equal(presets[1].maxDepth, 1);
	assert.equal(presets[1].maxConcurrency, 16);
	assert.equal(presets[2].maxConcurrency, 9);
	const getBack = await req("GET", "/api/preferences");
	assert.deepEqual(getBack.json.preferences.treeQuotaPresets, presets);
	await req("PUT", "/api/preferences", { preferences: { treeQuotaPresets: quotaMod.DEFAULT_TREE_QUOTA_PRESETS } });

	const ws = makeWs("api-quota");
	const created = await req("POST", `/api/workspaces/${ws.id}/sessions`, { title: "quota-zero", treeMaxDepth: 0, treeMaxConcurrency: 0 });
	assert.equal(created.status, 201);
	const sid = created.json.session.id;
	assert.equal(created.json.session.tree_max_depth, 0);
	assert.equal(created.json.session.tree_max_concurrency, 0);

	const clamped = await req("PATCH", `/api/sessions/${sid}`, { treeMaxDepth: 99, treeMaxConcurrency: 99 });
	assert.equal(clamped.status, 200);
	assert.equal(clamped.json.session.tree_max_depth, 8);
	assert.equal(clamped.json.session.tree_max_concurrency, 16);

	const snake = await req("PATCH", `/api/sessions/${sid}`, { tree_max_depth: 0, tree_max_concurrency: 1 });
	assert.equal(snake.status, 200);
	assert.equal(snake.json.session.tree_max_depth, 0);
	assert.equal(snake.json.session.tree_max_concurrency, 1);
	const row = dbMod.getSessionById(sid)!;
	assert.equal(row.tree_max_depth, 0);
	assert.equal(row.tree_max_concurrency, 1);

	const defaults = makeSession(ws.id);
	assert.equal(defaults.tree_max_depth, 3);
	assert.equal(defaults.tree_max_concurrency, 3);
});

test("m6a-C: dynamic <orchestration_quota> unlimited/serial/parallel + subtree narrowing guidance", () => {
	const ws = makeWs("quota-context");
	const session = makeSession(ws.id, { depth: 0, concurrency: 0 });
	const opsGraph = new opsMod.OpsGraphManager();
	const unlimited = turnCtxMod.buildEphemeralTurnContext({ workspaceId: ws.id, sessionId: session.id, runId: null, includeBlackboard: false, opsGraph });
	assert.ok(unlimited.includes("<orchestration_quota "));
	assert.ok(unlimited.includes('max_depth="unlimited"'));
	assert.ok(unlimited.includes('max_concurrency="unlimited"'));
	assert.ok(unlimited.includes('mode="unlimited"'));
	assert.ok(unlimited.includes("active_running=\"0\""));

	dbMod.updateSession(session.id, { tree_max_depth: 3, tree_max_concurrency: 3 });
	dbMod.insertSubagentRun({ workspace_id: ws.id, parent_session_id: session.id, role: "running-child", task: "x", status: "running" } as any);
	const limited = turnCtxMod.buildEphemeralTurnContext({ workspaceId: ws.id, sessionId: session.id, runId: null, includeBlackboard: false, opsGraph });
	assert.ok(limited.includes('max_depth="3"'));
	assert.ok(limited.includes('max_concurrency="3"'));
	assert.ok(limited.includes('active_running="1"'));
	assert.ok(limited.includes('available_slots="2"'));
	assert.ok(limited.includes('mode="parallel"'));

	dbMod.updateSession(session.id, { tree_max_concurrency: 1 });
	const serial = turnCtxMod.buildEphemeralTurnContext({ workspaceId: ws.id, sessionId: session.id, runId: null, includeBlackboard: false, opsGraph });
	assert.ok(serial.includes('max_concurrency="1"'));
	assert.ok(serial.includes('available_slots="0"'));
	assert.ok(serial.includes('mode="serial"'));

	const narrowed = turnCtxMod.buildOrchestrationQuotaPrompt({ maxDepth: 0, maxConcurrency: 0, activeRunning: 0, subtreeMaxConcurrency: 1 });
	assert.ok(narrowed.includes('max_depth="unlimited"'));
	assert.ok(narrowed.includes('max_concurrency="1"'));
	assert.ok(narrowed.includes('mode="serial"'));
});

test("m6a-D: depth gate, depth-invariant tools, serial deadlock-free slots, waiting_children=0, subtree narrowing", async () => {
	const ws = makeWs("quota-runtime");
	const session = makeSession(ws.id, { depth: 1, concurrency: 1 });
	const events: unknown[] = [];
	const deps = makeDeps(ws.id, session.id, events);

	// Tool set is identical at every depth and leaf nodes keep send_message.
	const namesAt1 = treeToolsMod.createSubagentTools({ ...deps, depth: 1, parentRunId: "sub_x" } as never).map((t: any) => t.name);
	const namesAt12 = treeToolsMod.createSubagentTools({ ...deps, depth: 12, parentRunId: "sub_y" } as never).map((t: any) => t.name);
	assert.deepEqual(namesAt1, ["subagent_spawn", "subagent_fork", "send_message", "interrupt_agent", "list_agents", "peek_agent"]);
	assert.deepEqual(namesAt12, namesAt1);

	// tree_max_depth=1 rejects depth-2 spawn from a depth-1 node cleanly.
	const tooDeep = await launcherMod.launchNodeBranchSubagent({ ...deps, depth: 1, parentRunId: null } as never, {
		label: "grandchild",
		task: "should be blocked by depth",
		run_in_background: false,
	});
	assert.equal(tooDeep.ok, false);
	assert.match(tooDeep.error, /最大递归深度上限 \(1\)/);
	assert.match(tooDeep.error, /send_message/);

	// Root -> SubRoot(d1) -> Worker(d2) under maxConcurrency=1 must not deadlock: caller itself is excluded.
	const subRoot = dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: session.id,
		role: "WEB-SubRoot",
		task: "zone",
		depth: 1,
		status: "running",
	} as any);
	// Allow d2 for this test so the serial dispatch chain can be observed.
	dbMod.updateSession(session.id, { tree_max_depth: 3, tree_max_concurrency: 1 });
	const worker = await launcherMod.launchNodeBranchSubagent({ ...deps, parentRunId: subRoot.id, depth: 1 } as never, {
		label: "WEB-leaf",
		task: "serial worker",
		run_in_background: false,
	});
	assert.equal(worker.ok, true, worker.error);
	const workerRow = dbMod.getSubagentRunById(worker.runId)!;
	assert.equal(workerRow.depth, 2);
	assert.equal(workerRow.parent_run_id, subRoot.id);

	// A waiting_children parent occupies 0 slots.
	dbMod.updateSubagentRun(subRoot.id, { status: "waiting_children" });
	const waitingAllowed = await launcherMod.launchNodeBranchSubagent({ ...deps, depth: 0 } as never, {
		label: "after-waiting",
		task: "waiting parent does not consume a slot",
		run_in_background: false,
	});
	assert.equal(waitingAllowed.ok, true, waitingAllowed.error);
	dbMod.updateSubagentRun(waitingAllowed.runId, { status: "completed", ended_at: Date.now() });

	// One genuinely running leaf occupies the only slot -> second concurrent launch is rejected with slot list.
	const runningLeaf = dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: session.id,
		role: "busy-leaf",
		task: "hold the only slot",
		depth: 1,
		status: "running",
	} as any);
	const blocked = await launcherMod.launchNodeBranchSubagent({ ...deps, depth: 0 } as never, {
		label: "second-leaf",
		task: "must be rejected",
		run_in_background: false,
	});
	assert.equal(blocked.ok, false);
	assert.match(blocked.error, /并发槽位已满（本会话上限 1）/);
	assert.ok(blocked.error.includes(runningLeaf.id), "slot error must list occupied runId");
	assert.ok(blocked.error.includes("busy-leaf"), "slot error must list role");
	assert.ok(blocked.error.includes("深度=1"), "slot error must list depth");
	assert.equal(dbMod.getSubagentRunById(runningLeaf.id)?.status, "running", "full slots must never hard-kill a running agent");
	dbMod.updateSubagentRun(runningLeaf.id, { status: "completed", ended_at: Date.now() });
	dbMod.updateSubagentRun(subRoot.id, { status: "completed", ended_at: Date.now() });

	// Unlimited session still honors child_max_concurrency=1 narrowing on a subtree.
	const unlimitedSession = makeSession(ws.id, { depth: 0, concurrency: 0 });
	const zone = dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: unlimitedSession.id,
		role: "zone-subroot",
		task: "single-container web",
		depth: 1,
		status: "running",
	} as any);
	const leafInZone = dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: unlimitedSession.id,
		parent_run_id: zone.id,
		role: "zone-leaf-1",
		task: "running leaf",
		depth: 2,
		status: "running",
	} as any);
	quotaMod.registerRunSubtreeQuota(zone.id, { sessionId: unlimitedSession.id, maxConcurrency: 1, rootRunId: zone.id });
	const uDeps = makeDeps(ws.id, unlimitedSession.id, []);
	const narrowedBlocked = await launcherMod.launchNodeBranchSubagent({ ...uDeps, parentRunId: zone.id, depth: 1 } as never, {
		label: "zone-leaf-2",
		task: "must be blocked by subtree cap",
		run_in_background: false,
	});
	assert.equal(narrowedBlocked.ok, false);
	assert.match(narrowedBlocked.error, /子树收窄上限 1/);
	assert.ok(narrowedBlocked.error.includes(leafInZone.id));

	const resolvedNarrow = quotaMod.resolveEffectiveSubtreeQuota({ parentRunId: null, requested: 5, sessionMaxConcurrency: 3, childRunId: "child_x" });
	assert.equal(resolvedNarrow.maxConcurrency, 3, "subtree narrowing must never exceed session cap");
	const resolvedFree = quotaMod.resolveEffectiveSubtreeQuota({ parentRunId: null, requested: 1, sessionMaxConcurrency: 0, childRunId: "child_y" });
	assert.equal(resolvedFree.maxConcurrency, 1, "unlimited session can still narrow one zone to serial");

	// Unlimited depth is only fenced by SAFETY_MAX_DEPTH=12.
	const safety = await launcherMod.launchNodeBranchSubagent({ ...uDeps, depth: 12, parentRunId: null } as never, {
		label: "too-deep-safety",
		task: "must hit safety ceiling",
		run_in_background: false,
	});
	assert.equal(safety.ok, false);
	assert.match(safety.error, /系统最大递归深度安全上限 \(12\)/);
	assert.equal(quotaMod.SAFETY_MAX_DEPTH, 12);
});

test("m6a-E: strict session isolation in graph, recall, war board, projection and commit anchors", async () => {
	const ws = makeWs("isolation");
	const oldSes = makeSession(ws.id);
	const newSes = makeSession(ws.id);
	const opsGraph = new opsMod.OpsGraphManager();
	const rootId = opsGraph.getScopeRootId(ws.id);

	dbMod.upsertOpsNode({ id: "scope_old", workspace_id: ws.id, session_id: oldSes.id, node_type: "scope", label: "OLD-ROOM", status: "running", scope_id: rootId, parent_scope_id: rootId, meta: { room: true } });
	dbMod.upsertOpsNode({ id: "agent_old", workspace_id: ws.id, session_id: oldSes.id, node_type: "agent", label: "old-agent", status: "completed", scope_id: "scope_old", meta: { branch: true, depth: 1, role: "old-worker" } });
	dbMod.insertSubagentRun({ id: "run_old", workspace_id: ws.id, parent_session_id: oldSes.id, role: "old-worker", task: "old", branch_node_id: "agent_old", board_scope_id: "scope_old", status: "completed" } as any);
	const oldFlag = boardMod.commitBoardFact({
		workspaceId: ws.id,
		sessionId: oldSes.id,
		runId: "run_old",
		kind: "flag",
		title: "FLAG{OLD_ONLY}",
		description: "old session flag",
		flagStatus: "submitted",
	});
	const oldGap = boardMod.commitBoardFact({ workspaceId: ws.id, sessionId: oldSes.id, runId: "run_old", kind: "cred", title: "OLD_GAP", description: "old gap", closureState: "open_proof_gap" });

	// New session sees the shared scope_root but zero old child scopes / agents / facts.
	const graphNew = opsGraph.getWorkspaceGraph(ws.id, { sessionId: newSes.id, scopeMode: "session" });
	const idsNew = new Set(graphNew.nodes.map((n) => n.id));
	assert.ok(idsNew.has(rootId), "shared workspace scope_root stays visible");
	for (const leaked of ["scope_old", "agent_old", oldFlag.nodeId, oldGap.nodeId]) {
		assert.equal(idsNew.has(leaked), false, `old session node ${leaked} must not leak into new session graph`);
	}
	assert.equal(graphNew.nodes.filter((n) => n.node_type === "scope" && n.parent_scope_id).length, 0);
	const edgesNew = graphNew.edges.map((e) => `${e.source_id}->${e.target_id}`);
	assert.equal(edgesNew.some((e) => e.includes("old") || e.includes(oldFlag.nodeId)), false);

	// War Board counts only the active session.
	const oldBoard = warMod.summarizeWarBoard(ws.id, oldSes.id);
	assert.equal(oldBoard.flagsSubmitted, 1);
	assert.equal(oldBoard.openProofGaps, 1);
	const newBoard = warMod.summarizeWarBoard(ws.id, newSes.id);
	assert.equal(newBoard.flagsRecorded, 0);
	assert.equal(newBoard.flagsSubmitted, 0);
	assert.equal(newBoard.flagsRejected, 0);
	assert.equal(newBoard.openProofGaps, 0);
	const newBoardText = warMod.renderWarBoard(ws.id, newSes.id);
	assert.ok(newBoardText.includes("flags(recorded/submitted/rejected)=0/0/0 open_proof_gap=0"));
	assert.equal(newBoardText.includes("OLD_ONLY"), false);

	// Recall defaults to current session when sessionId is supplied.
	const recalledNew = boardMod.recallBoardFacts(ws.id, "", 50, { sessionId: newSes.id });
	assert.equal(recalledNew.some((f: any) => f.id === oldFlag.nodeId || f.id === oldGap.nodeId), false);
	const recalledOld = boardMod.recallBoardFacts(ws.id, "", 50, { callerScopeId: "scope_old", sessionId: oldSes.id });
	assert.ok(recalledOld.some((f: any) => f.id === oldFlag.nodeId));
	// The actual board_recall tool must also carry the sessionId (Root's runId is null, so it cannot infer it).
	const recallToolNew = boardMod.createBoardRecallTool({ workspaceId: ws.id, sessionId: newSes.id }) as any;
	const recallToolRes = await recallToolNew.execute("tc_recall_new", { scope_id: "scope_old", query: "", limit: 20 });
	assert.equal(recallToolRes.details.ok, true);
	assert.deepEqual(recallToolRes.details.ids, [], "board_recall tool must never return another session's facts even when scope_id is known");
	const docToolNew = boardMod.createBoardDocTool({ workspaceId: ws.id, sessionId: newSes.id }) as any;
	const docToolRes = await docToolNew.execute("tc_doc_new", { node_id: oldFlag.nodeId });
	assert.equal(docToolRes.isError, true, "board_doc must reject another session's fact");
	const ctxNew = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: ws.id,
		sessionId: newSes.id,
		runId: null,
		includeBlackboard: true,
		opsGraph,
	});
	assert.equal(ctxNew.includes("scope_legacy_old"), false, "turn context child scope pointers must be session-scoped");
	assert.equal(ctxNew.includes("OLD_GAP"), false);

	// New-session commits must never reuse or anchor to old-session nodes.
	dbMod.upsertOpsNode({ id: "scope_new", workspace_id: ws.id, session_id: newSes.id, node_type: "scope", label: "NEW-ROOM", status: "running", scope_id: rootId, parent_scope_id: rootId, meta: { room: true, handoffFactIds: [], transferredFactIds: [] } });
	dbMod.upsertOpsNode({ id: "agent_new", workspace_id: ws.id, session_id: newSes.id, node_type: "agent", label: "new-agent", status: "running", scope_id: "scope_new", meta: { branch: true, depth: 1, role: "new-worker" } });
	dbMod.insertSubagentRun({ id: "run_new", workspace_id: ws.id, parent_session_id: newSes.id, role: "new-worker", task: "new", branch_node_id: "agent_new", board_scope_id: "scope_new", status: "running" } as any);

	const sameTitleNew = boardMod.commitBoardFact({ workspaceId: ws.id, sessionId: newSes.id, runId: "run_new", kind: "flag", title: "FLAG{OLD_ONLY}", description: "old session flag", flagStatus: "submitted" });
	assert.notEqual(sameTitleNew.nodeId, oldFlag.nodeId, "same flag text in a new session must create a new session-owned card");
	assert.equal(dbMod.getOpsNodeById(sameTitleNew.nodeId)?.session_id, newSes.id);
	assert.equal(dbMod.getOpsNodeById(oldFlag.nodeId)?.session_id, oldSes.id);
	assert.equal(JSON.parse(dbMod.getOpsNodeById(oldFlag.nodeId)!.meta_json).flag_status, "submitted");
	const newFlagIncoming = dbMod.listOpsEdgesByWorkspace(ws.id).filter((e) => e.target_id === sameTitleNew.nodeId);
	assert.ok(newFlagIncoming.some((e) => e.source_id === "agent_new"));
	assert.equal(newFlagIncoming.some((e) => e.source_id === "agent_old" || e.source_id === oldFlag.nodeId), false);

	// Default anchor: 3 independent flags fan out from the producing ● agent circle, never a flag1->flag2 chain.
	const flags = [1, 2, 3].map((n) =>
		boardMod.commitBoardFact({ workspaceId: ws.id, sessionId: newSes.id, runId: "run_new", kind: "flag", title: `FLAG{N${n}}`, description: `independent ${n}` }),
	);
	for (const f of flags) {
		const incoming = dbMod.listOpsEdgesByWorkspace(ws.id).filter((e) => e.target_id === f.nodeId);
		assert.equal(incoming.length, 1, `independent flag ${f.nodeId} must have exactly one anchor edge`);
		assert.equal(incoming[0].source_id, "agent_new", "default anchor must be the caller's own agent circle");
		assert.equal(JSON.parse(incoming[0].meta_json).edgeKind, "causal");
	}
	for (let i = 0; i < flags.length; i += 1) {
		for (let j = 0; j < flags.length; j += 1) {
			if (i === j) continue;
			assert.equal(edgesBetween(ws.id, flags[i].nodeId, flags[j].nodeId).length, 0, "independent flags must never be auto-chained");
		}
	}

	// Explicit derived_from still builds a real causal edge.
	const clue = boardMod.commitBoardFact({ workspaceId: ws.id, sessionId: newSes.id, runId: "run_new", kind: "service", title: "CLUE_A", description: "clue" });
	const derived = boardMod.commitBoardFact({ workspaceId: ws.id, sessionId: newSes.id, runId: "run_new", kind: "vuln", title: "VULN_B", description: "derived", derivedFrom: [clue.nodeId] });
	const causal = edgesBetween(ws.id, clue.nodeId, derived.nodeId).find((e) => JSON.parse(e.meta_json).edgeKind === "causal");
	assert.ok(causal, "explicit derived_from must create a causal edge");
	const derivedIncoming = dbMod.listOpsEdgesByWorkspace(ws.id).filter((e) => e.target_id === derived.nodeId);
	assert.equal(derivedIncoming.some((e) => e.source_id === "agent_new"), false, "explicit derived_from must not also attach a default agent edge");

	// Branch projection is session-scoped.
	const projection = graphMod.buildBranchProjection(ws.id, "agent_new", { scopeId: "scope_new", sessionId: newSes.id });
	const projectionJson = JSON.stringify(projection);
	assert.ok(projectionJson.includes("CLUE_A"));
	assert.equal(projectionJson.includes(oldFlag.nodeId), false, "old session flag node must not leak into projection");
	assert.equal(projectionJson.includes(oldGap.nodeId), false, "old session gap node must not leak into projection");
	assert.equal(projectionJson.includes("OLD_GAP"), false);

	// emitGraphUpdated carries sessionId and a session-scoped snapshot.
	const emitted: any[] = [];
	const deps = makeDeps(ws.id, newSes.id, emitted);
	sharedMod.emitGraphUpdated(deps as never, ws.id);
	const update = emitted.find((e) => e.type === "ops_graph_updated");
	assert.ok(update);
	assert.equal(update.sessionId, newSes.id);
	assert.equal(update.graph.nodes.some((n: any) => n.session_id === oldSes.id && n.node_type !== "scope"), false);
});

test("m6a-F: deferred in-flight lock, root fact no self-wake, transcript strips thinking/toolCall", async () => {
	const ws = makeWs("bugs");
	const session = makeSession(ws.id);

	// Bug 1: slow deliverHandler (300ms) + repeated flushPending => exactly one delivery.
	const deliveries: string[] = [];
	const coordinator = new deferredMod.DeferredResultCoordinator();
	coordinators.push(coordinator);
	coordinator.setDeliverHandler(async (_sid: string, message: string) => {
		deliveries.push(message);
		await new Promise((r) => setTimeout(r, 300));
	});
	const t1 = coordinator.createTask({ workspaceId: ws.id, parentSessionId: session.id, kind: "subagent", label: "slow-report (sub_slow)" });
	const t2 = coordinator.createTask({ workspaceId: ws.id, parentSessionId: session.id, kind: "subagent", label: "slow-report-2 (sub_slow2)" });
	await coordinator.completeTask(t1.id, "REPORT_BODY_16KB");
	await coordinator.completeTask(t2.id, "REPORT_BODY_2");
	// Drop the 800ms coalesce timer and start delivery immediately (idle notification), then hammer flushPending
	// while the 300ms deliverHandler is still in flight and the DB rows are still delivered=0.
	for (const timer of (coordinator as any).coalesceTimers.values()) clearTimeout(timer);
	(coordinator as any).coalesceTimers.clear();
	coordinator.notifySessionIdle(session.id);
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(deliveries.length, 1, "idle notification must have started exactly one delivery");
	await Promise.all([coordinator.flushPending(), coordinator.flushPending(), coordinator.flushPending(), coordinator.flushPending()]);
	await new Promise((r) => setTimeout(r, 360));
	assert.equal(deliveries.length, 1, "same batch must be delivered exactly once while in flight");
	assert.match(deliveries[0], /<deferred_results count="2">/);
	assert.equal(dbMod.getDeferredTaskById(t1.id)?.delivered, 1);
	assert.equal(dbMod.getDeferredTaskById(t2.id)?.delivered, 1);
	coordinator.stop();

	// Bug 2: root-authored fact (runId null/empty) never triggers high_value_fact wake; child facts still do.
	const wakes: Array<{ reason: string; meta: any }> = [];
	const mgr = new warMod.WarBoardManager({
		wakeRoot: (_ws: string, _sid: string, reason: string, _board: string, meta?: Record<string, unknown>) => {
			wakes.push({ reason, meta });
		},
		isRootIdle: () => true,
		getPatrolConfig: () => ({ enabled: false, intervalMs: 180000 }),
	});
	assert.equal(mgr.notifyFact({ workspaceId: ws.id, sessionId: session.id, runId: null, kind: "flag" }), false);
	assert.equal(mgr.notifyFact({ workspaceId: ws.id, sessionId: session.id, runId: "", kind: "cred" }), false);
	assert.equal(wakes.length, 0, "root self-written fact must not self-wake");
	const child = dbMod.insertSubagentRun({ workspace_id: ws.id, parent_session_id: session.id, role: "child", task: "child", status: "running" } as any);
	assert.equal(mgr.notifyFact({ workspaceId: ws.id, sessionId: session.id, runId: child.id, kind: "flag" }), true);
	assert.equal(wakes.length, 1);
	assert.equal(wakes[0].reason, "high_value_fact");
	assert.equal(wakes[0].meta.runId, child.id);

	// Runtime path: board_fact_committed with runId=null skips notifyFact entirely.
	const wb: any = (runtime as any).warBoard;
	const originalNotify = wb.notifyFact.bind(wb);
	let notifyCalls = 0;
	wb.notifyFact = (input: any) => {
		notifyCalls += 1;
		return originalNotify(input);
	};
	try {
		runtime.broadcastWorkspaceEvent(ws.id, {
			type: "board_fact_committed",
			workspaceId: ws.id,
			sessionId: session.id,
			runId: null,
			kind: "flag",
			title: "ROOT_SELF_FACT",
			nodeId: "fact_root_self",
		});
		await new Promise((r) => setTimeout(r, 40));
		assert.equal(notifyCalls, 0, "root fact event with null runId must never call high_value_fact notify");
	} finally {
		wb.notifyFact = originalNotify;
	}

	// Bug 3: transcript assistant content is plain text only; thinking/toolCalls stay in dedicated fields.
	const transcriptFile = path.join(tmpRoot, "subagent_transcript.jsonl");
	const lines = [
		{
			type: "message",
			message: {
				role: "assistant",
				timestamp: 123,
				content: [
					{ type: "thinking", thinking: "SECRET_THINKING_BLOCK" },
					{ type: "text", text: "VISIBLE_ASSISTANT_REPLY" },
					{ type: "toolCall", id: "tc_1", name: "bash", arguments: { command: "id" } },
				],
			},
		},
		{
			type: "custom_message",
			timestamp: 124,
			content: [
				{ type: "thinking", thinking: "CUSTOM_HIDDEN_THINK" },
				{ type: "text", text: "CUSTOM_VISIBLE_TEXT" },
			],
		},
	];
	fs.writeFileSync(transcriptFile, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
	const trRun = dbMod.insertSubagentRun({ workspace_id: ws.id, parent_session_id: session.id, role: "tr", task: "tr", session_file: transcriptFile, status: "completed" } as any);
	const transcript = transcriptMod.getSubagentRunTranscript(trRun.id);
	const assistant = transcript.messages.find((m: any) => m.role === "assistant")!;
	assert.equal(assistant.content, "VISIBLE_ASSISTANT_REPLY");
	for (const forbidden of ["[thinking]", "[toolCall]", "SECRET_THINKING_BLOCK"]) {
		assert.equal(assistant.content.includes(forbidden), false, `assistant content must not leak ${forbidden}`);
	}
	assert.equal(assistant.thinking, "SECRET_THINKING_BLOCK");
	assert.equal(assistant.toolCalls?.length, 1);
	assert.equal(assistant.toolCalls?.[0].name, "bash");
	assert.ok(assistant.toolCalls?.[0].argsText.includes('"command":"id"'));
	const custom = transcript.messages.find((m: any) => m.entryType === "custom_message")!;
	assert.equal(custom.content, "CUSTOM_VISIBLE_TEXT");
	assert.equal(custom.content.includes("CUSTOM_HIDDEN_THINK"), false);
});

test("m6a-G: TB vertical / LR horizontal layout, rankdir handles, scope checklist, live pulse helpers", () => {
	const mkNode = (id: string, node_type: string, scope_id: string, extra: Record<string, unknown> = {}) => ({
		id,
		workspace_id: "wsfront",
		node_type,
		subtype: "",
		label: id,
		status: "running",
		severity: null,
		priority: null,
		summary: "",
		body_md: "",
		meta_json: "{}",
		created_at: 1,
		updated_at: 1,
		scope_id,
		parent_scope_id: null,
		...extra,
	});
	const rootId = "scope_root_wsfront";
	const folderId = "scope_room";
	const nodes = [
		mkNode("agent_root", "agent", rootId, { meta_json: JSON.stringify({ branch: true, depth: 0, role: "Root", livePulse: { taskSnippet: "调度战区", toolName: "bash", turns: 2, startedAt: 1 } }) }),
		mkNode("scope_room", "scope", rootId, { parent_scope_id: rootId, label: "WEB 战区", status: "running", meta_json: JSON.stringify({ room: true }) }),
		mkNode("agent_web", "agent", folderId, { meta_json: JSON.stringify({ branch: true, depth: 1, role: "web-runner", livePulse: { taskSnippet: "打通 WEB 容器队列", toolName: "bash", turns: 6, startedAt: 1 } }) }),
		mkNode("fact_1", "finding", folderId, { subtype: "flag", label: "FLAG{A}", status: "confirmed", meta_json: JSON.stringify({ fact: true, kind: "flag", description: "flag A" }) }),
		mkNode("fact_2", "finding", folderId, { subtype: "vuln", label: "VULN_B", status: "confirmed", meta_json: JSON.stringify({ fact: true, kind: "vuln", description: "vuln B" }) }),
		mkNode("fact_3", "finding", folderId, { subtype: "help", label: "HELP_C", status: "confirmed", meta_json: JSON.stringify({ fact: true, kind: "help", closure_state: "open_proof_gap" }) }),
	];
	const edges = [
		{ id: "e1", workspace_id: "wsfront", source_id: "agent_root", target_id: "scope_room", relation: "opens_scope", label: "", meta_json: JSON.stringify({ edgeKind: "causal" }), created_at: 1 },
		{ id: "e2", workspace_id: "wsfront", source_id: "scope_room", target_id: "agent_web", relation: "spawns", label: "", meta_json: JSON.stringify({ edgeKind: "causal" }), created_at: 1 },
		{ id: "e3", workspace_id: "wsfront", source_id: "agent_web", target_id: "fact_1", relation: "leads_to", label: "", meta_json: JSON.stringify({ edgeKind: "causal" }), created_at: 1 },
		{ id: "e4", workspace_id: "wsfront", source_id: "agent_web", target_id: "fact_2", relation: "leads_to", label: "", meta_json: JSON.stringify({ edgeKind: "causal" }), created_at: 1 },
		{ id: "e5", workspace_id: "wsfront", source_id: "agent_web", target_id: "fact_3", relation: "leads_to", label: "", meta_json: JSON.stringify({ edgeKind: "causal" }), created_at: 1 },
	];
	const boxesFor = (rankdir: "TB" | "LR") => {
		const layout = layoutMod.computeFlowLayout(nodes as any, edges as any, rankdir);
		assert.equal(layout.positions.size, nodes.length);
		return nodes.map((n) => {
			const size = layoutMod.resolveNodeBoxSize(n as any);
			const pos = layout.positions.get(n.id)!;
			return { id: n.id, x: pos.x, y: pos.y, width: size.width, height: size.height };
		});
	};
	const assertNoOverlap = (boxes: Array<{ id: string; x: number; y: number; width: number; height: number }>, label: string) => {
		for (let i = 0; i < boxes.length; i += 1) {
			for (let j = i + 1; j < boxes.length; j += 1) {
				const a = boxes[i];
				const b = boxes[j];
				const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
				assert.equal(overlap, false, `${label}: ${a.id} overlaps ${b.id}`);
			}
		}
	};
	const tb = boxesFor("TB");
	assertNoOverlap(tb, "TB");
	const byId = new Map(tb.map((b) => [b.id, b]));
	const tbGap = (parent: string, child: string) => byId.get(child)!.y - (byId.get(parent)!.y + byId.get(parent)!.height);
	assert.ok(byId.get("agent_root")!.y < byId.get("scope_room")!.y, "TB root must be above folder");
	assert.ok(byId.get("scope_room")!.y < byId.get("agent_web")!.y, "TB folder must be above agent");
	assert.ok(byId.get("agent_web")!.y < byId.get("fact_1")!.y, "TB agent must be above facts");
	for (const [p, c] of [["agent_root", "scope_room"], ["scope_room", "agent_web"], ["agent_web", "fact_1"]]) {
		assert.ok(tbGap(p, c) >= 80, `TB rank gap ${p}->${c} = ${tbGap(p, c)} must be >= 80`);
	}

	const lr = boxesFor("LR");
	assertNoOverlap(lr, "LR");
	const lrById = new Map(lr.map((b) => [b.id, b]));
	assert.ok(lrById.get("agent_root")!.x < lrById.get("scope_room")!.x, "LR root must be left of folder");
	assert.ok(lrById.get("scope_room")!.x < lrById.get("agent_web")!.x, "LR folder must be left of agent");
	assert.ok(lrById.get("agent_web")!.x < lrById.get("fact_1")!.x, "LR agent must be left of facts");

	const layoutTB = layoutMod.computeFlowLayout(nodes as any, edges as any, "TB");
	const flowTB = layoutMod.buildFlowElements(nodes as any, layoutTB, undefined, { rankdir: "TB" });
	assert.ok(flowTB.nodes.length === nodes.length);
	assert.ok(flowTB.nodes.every((n: any) => n.data?.rankdir === "TB"), "all TB nodes must carry data.rankdir=TB");
	const layoutLR = layoutMod.computeFlowLayout(nodes as any, edges as any, "LR");
	const flowLR = layoutMod.buildFlowElements(nodes as any, layoutLR, undefined, { rankdir: "LR" });
	assert.ok(flowLR.nodes.every((n: any) => n.data?.rankdir === "LR"), "all LR nodes must carry data.rankdir=LR");

	const layoutSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "ops", "ops-layout.ts"), "utf8");
	assert.equal(layoutSrc.includes("boxes.length > 3"), false, "legacy 2-column TB flattening hack must be gone");
	for (const comp of ["AgentCircleNode.tsx", "ScopeFolderNode.tsx", "OpsNodeCard.tsx"]) {
		const src = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "ops", comp), "utf8");
		assert.ok(src.includes("Position.Top") && src.includes("Position.Bottom"), `${comp} must switch handles to top/bottom in TB`);
		assert.ok(src.includes("Position.Left") && src.includes("Position.Right"), `${comp} must switch handles to left/right in LR`);
		assert.ok(src.includes("rankdir"), `${comp} must read data.rankdir`);
	}
	const css = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "styles", "canvas.css"), "utf8");
	assert.ok(css.includes(".ops-node-card.is-rankdir-tb .ops-node-handle.ops-pin-in"));
	assert.ok(css.includes("top: -5px !important"));
	assert.ok(css.includes("bottom: -5px !important"));
	const opsPanelSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "ops", "OpsGraphPanel.tsx"), "utf8");
	assert.ok(opsPanelSrc.includes('data-rankdir={rankdir}'));
	assert.ok(opsPanelSrc.includes('workspaceMode === "split" && !opsFullscreen'));
	assert.ok(
		opsPanelSrc.includes(
			'const graphContextKey = `${expectedGraphKey || "none"}:${opsViewMode}:${rankdir}:${activeScopeId || "root"}:${[...expandedScopeIds].sort().join(",")}`',
		),
		"graphContextKey must include activeScopeId + sorted expandedScopeIds for auto fitView",
	);

	// Deterministic scope checklist from snapshot only.
	const checklists = layoutMod.computeScopeChecklists({ nodes: nodes as any });
	const roomList = checklists[folderId] ?? [];
	assert.equal(roomList[0].kind, "running");
	assert.equal((roomList[0] as any).role, "web-runner");
	assert.ok(roomList.some((i: any) => i.kind === "done" && i.title === "FLAG{A}"));
	assert.ok(roomList.some((i: any) => i.kind === "help" && i.title === "HELP_C"));

	// Live pulse sanitizers.
	const dirty = "| col | val |\n|---|---|\n```bash\nid\n```\n真正结论：路径遍历读flag";
	const clean = livePulseMod.sanitizePulseText(dirty, 48);
	assert.equal(clean.includes("|---"), false);
	assert.equal(clean.includes("```"), false);
	assert.ok(clean.includes("真正结论"));
	assert.equal(livePulseMod.sanitizePulseText("前言[thinking]SECRET", 48).includes("SECRET"), false);
	const summary = livePulseMod.cleanSettlementSummary("## 结论\n| a | b |\n|---|---|\n最终拿到 flag 并已提交。", 160);
	assert.equal(summary.includes("|"), false);
	assert.ok(summary.includes("最终拿到 flag"));
	assert.equal(livePulseMod.buildToolBrief("bash", { command: "python3 exp.py --url http://x" }), "python3 exp.py");
	assert.equal(livePulseMod.buildToolBrief("call_mcp", { name: "ctf2_start_env" }), "ctf2_start_env");
	assert.ok(livePulseMod.truncatePulse("abcdefghijklmnopqrstuvwxyz", 8).length <= 8);
	const runSrc = fs.readFileSync(path.join(REPO_ROOT, "server", "agent-tree", "run-session.ts"), "utf8");
	assert.equal(runSrc.includes("runSettlementBackfill"), false);
	assert.equal(runSrc.includes("settlement-backfill"), false);
	assert.ok(runSrc.includes("livePulse"));
});

test("m6a-H: Root spawn materializes Root circle + opens_scope edge; TB grows vertical, LR grows horizontal; legacy root-scope edges remap", async () => {
	const ws = makeWs("root-topology");
	const session = makeSession(ws.id);
	const events: unknown[] = [];
	const deps = makeDeps(ws.id, session.id, events);
	const res = await launcherMod.launchNodeBranchSubagent(deps as never, {
		label: "root-topology-child",
		scope_title: "WEB 战区",
		task: "root topology",
		spawnMode: "spawn",
		boardScope: "new",
		run_in_background: false,
	});
	assert.equal(res.ok, true, res.error);
	const opsGraph = new opsMod.OpsGraphManager();
	const rootScopeId = opsGraph.getScopeRootId(ws.id);
	const rootAgentId = `root_agent_${session.id}`;
	const rootAgent = dbMod.getOpsNodeById(rootAgentId);
	assert.ok(rootAgent, "Root spawn must materialize session-scoped Root agent circle");
	assert.equal(rootAgent!.node_type, "agent");
	assert.equal(rootAgent!.subtype, "root");
	assert.equal(rootAgent!.label, "Root");
	assert.equal(rootAgent!.status, "running");
	assert.equal(rootAgent!.session_id, session.id);
	assert.equal(rootAgent!.scope_id, rootScopeId);
	const rootMeta = JSON.parse(rootAgent!.meta_json);
	assert.equal(rootMeta.branch, true);
	assert.equal(rootMeta.role, "root");
	assert.equal(rootMeta.depth, 0);
	assert.equal(rootMeta.isRoot, true);
	assert.equal(rootMeta.taskSnippet, "全局总控调度");

	const run = dbMod.getSubagentRunById(res.runId)!;
	const childScopeId = run.board_scope_id!;
	assert.notEqual(childScopeId, rootScopeId);
	const allEdges = dbMod.listOpsEdgesByWorkspace(ws.id);
	const opensEdge = allEdges.find((e) => e.source_id === rootAgentId && e.target_id === childScopeId);
	assert.ok(opensEdge, "Root circle -> child folder opens_scope edge must exist");
	assert.equal(opensEdge!.relation, "opens_scope");
	assert.equal(JSON.parse(opensEdge!.meta_json).edgeKind, "causal");
	assert.ok(allEdges.some((e) => e.source_id === childScopeId && e.target_id === res.branchNodeId && e.relation === "spawns"));

	// Second Root spawn reuses the same Root circle idempotently (one node, not duplicates).
	const res2 = await launcherMod.launchNodeBranchSubagent(deps as never, {
		label: "root-topology-child-2",
		scope_title: "MISC 战区",
		task: "root topology 2",
		spawnMode: "spawn",
		boardScope: "new",
		run_in_background: false,
	});
	assert.equal(res2.ok, true, res2.error);
	assert.equal(dbMod.listOpsNodesByWorkspace(ws.id).filter((n) => n.id === rootAgentId).length, 1, "Root circle must be idempotent");
	const childScopeId2 = dbMod.getSubagentRunById(res2.runId)!.board_scope_id!;
	assert.ok(
		dbMod.listOpsEdgesByWorkspace(ws.id).some((e) => e.source_id === rootAgentId && e.target_id === childScopeId2 && e.relation === "opens_scope"),
		"second child folder must also connect from the same Root circle",
	);

	const graph = opsGraph.getWorkspaceGraph(ws.id, { sessionId: session.id, scopeMode: "session" });
	const visible = layoutMod.selectVisibleScopedGraph(graph, null, []);
	assert.ok(visible.nodes.some((n: any) => n.id === rootAgentId));
	assert.ok(visible.nodes.some((n: any) => n.id === childScopeId));
	assert.ok(visible.nodes.some((n: any) => n.id === childScopeId2));
	assert.ok(visible.edges.some((e: any) => e.source_id === rootAgentId && e.target_id === childScopeId));
	assert.ok(visible.edges.some((e: any) => e.source_id === rootAgentId && e.target_id === childScopeId2));

	const boxesFor = (rankdir: "TB" | "LR") => {
		const layout = layoutMod.computeFlowLayout(visible.nodes as any, visible.edges as any, rankdir);
		const map = new Map<string, { x: number; y: number; w: number; h: number }>();
		for (const n of visible.nodes) {
			const size = layoutMod.resolveNodeBoxSize(n as any);
			const pos = layout.positions.get(n.id)!;
			map.set(n.id, { x: pos.x, y: pos.y, w: size.width, h: size.height });
		}
		return { map, list: [...map.entries()] };
	};
	const tb = boxesFor("TB");
	const rootTb = tb.map.get(rootAgentId)!;
	const webTb = tb.map.get(childScopeId)!;
	const miscTb = tb.map.get(childScopeId2)!;
	assert.ok(rootTb.y < webTb.y, `TB Root.y (${rootTb.y}) must be above WEB folder.y (${webTb.y})`);
	assert.ok(rootTb.y < miscTb.y, `TB Root.y (${rootTb.y}) must be above MISC folder.y (${miscTb.y})`);
	assert.ok(webTb.y - (rootTb.y + rootTb.h) >= 80, "TB rank gap must be >= 80");
	const tbOverlap = (() => {
		for (let i = 0; i < tb.list.length; i += 1) {
			for (let j = i + 1; j < tb.list.length; j += 1) {
				const [ai, a] = tb.list[i];
				const [bi, b] = tb.list[j];
				if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return `${ai}<->${bi}`;
			}
		}
		return "";
	})();
	assert.equal(tbOverlap, "", "TB nodes must not overlap");

	const lr = boxesFor("LR");
	const rootLr = lr.map.get(rootAgentId)!;
	const webLr = lr.map.get(childScopeId)!;
	const miscLr = lr.map.get(childScopeId2)!;
	assert.ok(rootLr.x < webLr.x, `LR Root.x (${rootLr.x}) must be left of WEB folder.x (${webLr.x})`);
	assert.ok(rootLr.x < miscLr.x, `LR Root.x (${rootLr.x}) must be left of MISC folder.x (${miscLr.x})`);

	// Historical/seed graph: an old opens_scope edge still sourced from the hidden scope_root must
	// be proxied onto the visible depth=0/role=root circle so Root -> folder stays connected.
	const rootSecret = graph.nodes.find((n: any) => n.id === rootScopeId)!;
	const historicalNodes = [
		rootSecret,
		rootAgent,
		graph.nodes.find((n: any) => n.id === childScopeId)!,
	];
	const historicalEdge = {
		id: "hist_opens_scope",
		workspace_id: ws.id,
		source_id: rootScopeId,
		target_id: childScopeId,
		relation: "opens_scope",
		label: "开辟子房间",
		meta_json: JSON.stringify({ edgeKind: "causal", relation: "opens_scope" }),
		created_at: 1,
	};
	const remapped = layoutMod.selectVisibleScopedGraph({ nodes: historicalNodes as any, edges: [historicalEdge as any] }, null, []);
	const remappedEdge = remapped.edges.find((e: any) => e.target_id === childScopeId);
	assert.ok(remappedEdge, "historical root-scope opens_scope edge must survive visible slicing");
	assert.equal(remappedEdge!.source_id, rootAgentId, "scope_root source must remap to visible Root circle");
});
