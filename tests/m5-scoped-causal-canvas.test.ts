// Milestone 5: recursive scope tree + full-level parent/child duality runtime +
// bipartite causal canvas (● circle / ■ card / 📁 folder) + 5 live-fire bug regressions.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m5-test-"));
process.env.WORKBENCH_DATA_DIR = path.join(tmpRoot, "data");
process.env.PI_CODING_AGENT_DIR = path.join(tmpRoot, "pi-agent");
fs.mkdirSync(process.env.WORKBENCH_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });

const dbMod = await import("../server/db.ts");
const wsMod = await import("../server/workspace-manager.ts");
const opsMod = await import("../server/ops-graph.ts");
const boardMod = await import("../server/board-protocol.ts");
const graphMod = await import("../server/graph-projection.ts");
const launcherMod = await import("../server/agent-tree/node-launcher.ts");
const controlsMod = await import("../server/agent-tree/controls.ts");
const registryMod = await import("../server/agent-tree/node-registry.ts");
const sharedMod = await import("../server/agent-tree/shared.ts");
const parentWakeMod = await import("../server/agent-tree/parent-wake.ts");
const backfillMod = await import("../server/agent-tree/settlement-backfill.ts");
const deferredMod = await import("../server/deferred-coordinator.ts");
const turnCtxMod = await import("../server/runtime/turn-context.ts");
const mcpMod = await import("../server/mcp-manager.ts");
const toolpackMod = await import("../server/toolpack-manager.ts");
const layoutMod = await import("../client/src/components/ops/ops-layout.ts");

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const coordinators: Array<InstanceType<typeof deferredMod.DeferredResultCoordinator>> = [];

after(() => {
	for (const active of registryMod.listActiveNodes()) registryMod.unregisterActiveNode(active.runId, "test_finished");
	for (const c of coordinators) c.stop();
	try {
		dbMod.closeDatabase();
	} catch {
		// already closed
	}
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		// best-effort temp cleanup
	}
});

let wsSeq = 0;
function makeWs(tag: string) {
	wsSeq += 1;
	const rootDir = path.join(tmpRoot, "workspaces", `${tag}-${wsSeq}`);
	fs.mkdirSync(rootDir, { recursive: true });
	const ws = wsMod.createWorkspace({ name: `m5-${tag}-${wsSeq}`, rootDir });
	new opsMod.OpsGraphManager().ensureScopeNodes(ws.id);
	return ws;
}

let sesSeq = 0;
function makeSession(workspaceId: string) {
	sesSeq += 1;
	return dbMod.insertSession({
		workspace_id: workspaceId,
		title: `m5-session-${sesSeq}`,
		session_file: path.join(tmpRoot, `m5_ses_${sesSeq}.jsonl`),
	});
}

interface FakePromptCtx {
	text: string;
	opts: Record<string, unknown>;
	session: { messages: Array<Record<string, unknown>> };
}

function makeFakeFactory(onPrompt?: (ctx: FakePromptCtx) => Promise<void> | void) {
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
					if (onPrompt) {
						await onPrompt({ text, opts, session });
						return;
					}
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

function edgesFrom(workspaceId: string, sourceId: string, targetId: string) {
	return dbMod.listOpsEdgesByWorkspace(workspaceId).filter((e) => e.source_id === sourceId && e.target_id === targetId);
}

test("m5-A: recursive scope creation (root default new, depth>=1 default inherit, explicit new, fork locked inherit)", async () => {
	const ws = makeWs("scopes");
	const sess = makeSession(ws.id);
	const events: unknown[] = [];
	const deps = makeDeps(ws.id, sess.id, events);
	const rootId = `scope_root_${ws.id.slice(0, 8)}`;

	// Root default -> "new": opens a child scope room, honest anchor is root (no fabricated fact).
	const rootChild = await launcherMod.launchNodeBranchSubagent(deps as never, {
		label: "recon-room",
		scope_title: "外网侦察",
		task: "root default new scope",
		spawnMode: "spawn",
		run_in_background: false,
	});
	assert.equal(rootChild.ok, true, rootChild.error);
	const rootChildRun = dbMod.getSubagentRunById(rootChild.runId)!;
	assert.match(rootChildRun.board_scope_id, /^scope_/);
	assert.notEqual(rootChildRun.board_scope_id, rootId);
	const roomNode = dbMod.getOpsNodeById(rootChildRun.board_scope_id)!;
	assert.equal(roomNode.node_type, "scope");
	assert.equal(roomNode.parent_scope_id, rootId);
	assert.equal(roomNode.scope_id, rootId);
	assert.equal(roomNode.label, "外网侦察");
	const roomMeta = JSON.parse(roomNode.meta_json);
	assert.deepEqual(roomMeta.handoffFactIds, [], "no fact yet -> empty handoff, never a fake fact square");
	const rootAgent = dbMod.getOpsNodeById(rootChild.branchNodeId!)!;
	assert.equal(rootAgent.node_type, "agent");
	assert.equal(rootAgent.scope_id, rootChildRun.board_scope_id);
	assert.equal(JSON.parse(rootAgent.meta_json).branch, true);
	const openEdge = edgesFrom(ws.id, rootId, roomNode.id)[0];
	assert.equal(openEdge?.relation, "opens_scope");
	assert.equal(JSON.parse(openEdge.meta_json).edgeKind, "causal");
	const agentEdge = edgesFrom(ws.id, roomNode.id, rootChild.branchNodeId!)[0];
	assert.equal(agentEdge?.relation, "spawns");
	assert.equal(JSON.parse(agentEdge.meta_json).edgeKind, "causal");

	// depth>=1 default -> "inherit": shares parent scope, honest anchor = parent agent circle (no fact yet).
	const inheritChild = await launcherMod.launchNodeBranchSubagent(
		{ ...deps, parentRunId: rootChild.runId, depth: 1 } as never,
		{ label: "inherit-worker", task: "depth1 default inherit", spawnMode: "spawn", run_in_background: false },
	);
	assert.equal(inheritChild.ok, true, inheritChild.error);
	const inheritRun = dbMod.getSubagentRunById(inheritChild.runId)!;
	assert.equal(inheritRun.board_scope_id, rootChildRun.board_scope_id);
	const inheritNode = dbMod.getOpsNodeById(inheritChild.branchNodeId!)!;
	assert.equal(inheritNode.scope_id, rootChildRun.board_scope_id);
	assert.equal(
		dbMod.listOpsNodesByWorkspace(ws.id).filter((n) => n.node_type === "scope").length,
		2,
		"inherit must not create a new scope node",
	);
	const honestAnchorEdge = edgesFrom(ws.id, rootChild.branchNodeId!, inheritChild.branchNodeId!)[0];
	assert.ok(honestAnchorEdge, "child must anchor to parent agent circle");
	assert.equal(JSON.parse(honestAnchorEdge.meta_json).edgeKind, "causal");
	assert.equal(
		dbMod.listOpsBoardFacts(ws.id).some((n) => JSON.parse(n.meta_json).fact === true && n.label.includes("inherit")),
		false,
		"no fabricated empty fact square",
	);

	// depth>=1 explicit "new": opens a nested child room; anchor = parent circle.
	const nestedNew = await launcherMod.launchNodeBranchSubagent(
		{ ...deps, parentRunId: inheritChild.runId, depth: 2 } as never,
		{
			label: "nested-room",
			scope_title: "内网DB",
			task: "explicit nested new",
			spawnMode: "spawn",
			boardScope: "new",
			run_in_background: false,
		},
	);
	assert.equal(nestedNew.ok, true, nestedNew.error);
	const nestedRun = dbMod.getSubagentRunById(nestedNew.runId)!;
	assert.notEqual(nestedRun.board_scope_id, inheritRun.board_scope_id);
	const nestedScope = dbMod.getOpsNodeById(nestedRun.board_scope_id)!;
	assert.equal(nestedScope.parent_scope_id, inheritRun.board_scope_id);
	assert.equal(nestedScope.label, "内网DB");
	assert.equal(dbMod.getOpsNodeById(nestedNew.branchNodeId!)!.scope_id, nestedRun.board_scope_id);
	assert.ok(edgesFrom(ws.id, inheritChild.branchNodeId!, nestedScope.id).length > 0, "anchor -> childScope causal edge");
	assert.ok(edgesFrom(ws.id, nestedScope.id, nestedNew.branchNodeId!).length > 0, "childScope -> childAgent causal edge");

	// fork is hard-locked to inherit even if caller tries boardScope="new".
	const scopeCountBefore = dbMod.listOpsNodesByWorkspace(ws.id).filter((n) => n.node_type === "scope").length;
	const forkChild = await launcherMod.launchNodeBranchSubagent(
		{ ...deps, parentRunId: inheritChild.runId, depth: 2 } as never,
		{
			label: "fork-hypothesis",
			direction: "parallel hypothesis B",
			fork: true,
			spawnMode: "fork",
			boardScope: "new",
			run_in_background: false,
		},
	);
	assert.equal(forkChild.ok, true, forkChild.error);
	const forkRun = dbMod.getSubagentRunById(forkChild.runId)!;
	assert.equal(forkRun.spawn_mode, "fork");
	assert.equal(forkRun.board_scope_id, inheritRun.board_scope_id, "fork must inherit parent scope");
	assert.equal(
		dbMod.listOpsNodesByWorkspace(ws.id).filter((n) => n.node_type === "scope").length,
		scopeCountBefore,
		"fork must never create a scope node",
	);
	assert.equal(dbMod.getOpsNodeById(forkChild.branchNodeId!)!.scope_id, inheritRun.board_scope_id);
});

test("m5-B: multi-parent derived_from + intel adoption + flag writeback + transfer intel + push/pull scope projection", async () => {
	const ws = makeWs("board");
	const opsGraph = new opsMod.OpsGraphManager();
	opsGraph.ensureScopeNodes(ws.id);
	const sessBoard = makeSession(ws.id).id;
	const rootId = `scope_root_${ws.id.slice(0, 8)}`;
	const mkScope = (id: string, label: string) =>
		dbMod.upsertOpsNode({
			id,
			workspace_id: ws.id,
			node_type: "scope",
			label,
			status: "running",
			scope_id: rootId,
			parent_scope_id: rootId,
			meta: { handoffFactIds: [], transferredFactIds: [] },
		});
	mkScope("scope_roomA", "Web-DMZ");
	mkScope("scope_roomB", "内网DB");
	mkScope("scope_roomC", "孤立房间");
	const mkRun = (id: string, scopeId: string, branchNodeId: string | null) =>
		dbMod.insertSubagentRun({
			id,
			workspace_id: ws.id,
			parent_session_id: sessBoard,
			role: id,
			task: id,
			branch_node_id: branchNodeId,
			board_scope_id: scopeId,
		});
	mkRun("run_scope_a1", rootId, null);
	mkRun("run_scope_a2", rootId, null);
	mkRun("run_scope_b", "scope_roomB", "agent_roomB");
	dbMod.upsertOpsNode({
		id: "agent_roomB",
		workspace_id: ws.id,
		node_type: "agent",
		label: "DB agent",
		status: "running",
		scope_id: "scope_roomB",
		meta: { branch: true },
	});
	mkRun("run_scope_c", "scope_roomC", "agent_roomC");
	dbMod.upsertOpsNode({
		id: "agent_roomC",
		workspace_id: ws.id,
		node_type: "agent",
		label: "RoomC agent",
		status: "running",
		scope_id: "scope_roomC",
		meta: { branch: true },
	});

	// Same-scope cross-run causal adoption: f1 -> f2 writes causal + intel (adopts_intel) edges.
	const f1 = boardMod.commitBoardFact({
		workspaceId: ws.id,
		sessionId: sessBoard,
		runId: "run_scope_a1",
		kind: "service",
		title: "svc-8080",
		description: "open port 8080",
	});
	const f2 = boardMod.commitBoardFact({
		workspaceId: ws.id,
		sessionId: sessBoard,
		runId: "run_scope_a2",
		kind: "loot",
		title: "derived clue",
		description: "adopted from f1",
		derivedFrom: [f1.nodeId],
	});
	const f2Edges = edgesFrom(ws.id, f1.nodeId, f2.nodeId);
	const f2Causal = f2Edges.find((e) => e.relation === "leads_to");
	const f2Intel = f2Edges.find((e) => e.relation === "adopts_intel");
	assert.ok(f2Causal, "single parent default causal relation = leads_to");
	assert.equal(JSON.parse(f2Causal.meta_json).edgeKind, "causal");
	assert.ok(f2Intel, "cross-node adoption must record a deduplicated intel edge");
	assert.equal(JSON.parse(f2Intel.meta_json).edgeKind, "intel");

	// Multi-parent convergence DAG: f1 + f2 -> f3 (combines); intel only for the foreign-authored parent.
	const f3 = boardMod.commitBoardFact({
		workspaceId: ws.id,
		sessionId: sessBoard,
		runId: "run_scope_a1",
		kind: "vuln",
		title: "converged vuln",
		description: "two clues combine",
		derivedFrom: [f1.nodeId, f2.nodeId],
	});
	const f3Edges = dbMod.listOpsEdgesByWorkspace(ws.id).filter((e) => e.target_id === f3.nodeId && e.source_id !== f3.nodeId);
	const combineCausal = f3Edges.filter((e) => e.relation === "combines");
	assert.equal(combineCausal.length, 2, "multi-parent derived_from must write 2 causal combine edges");
	assert.ok(combineCausal.every((e) => JSON.parse(e.meta_json).edgeKind === "causal"));
	const adoptIntel = f3Edges.filter((e) => e.relation === "adopts_intel");
	assert.equal(adoptIntel.length, 1, "same-author parent gets no intel edge; foreign parent gets one");
	assert.equal(adoptIntel[0].source_id, f2.nodeId);

	// Bug 4b: flag_status="submitted" writes back in place (same flag node, no duplicate card).
	const flag1 = boardMod.commitBoardFact({
		workspaceId: ws.id,
		runId: "run_scope_a1",
		kind: "flag",
		title: "FLAG{m5_scoped}",
		description: "captured FLAG{m5_scoped}",
	});
	const flag2 = boardMod.commitBoardFact({
		workspaceId: ws.id,
		runId: "run_scope_a1",
		kind: "flag",
		title: "提交 FLAG{m5_scoped}",
		description: "FLAG{m5_scoped} submitted to judge",
		flagStatus: "submitted",
	});
	assert.equal(flag2.nodeId, flag1.nodeId, "submitted flag must update the existing flag card in place");
	const flagRow = dbMod.getOpsNodeById(flag1.nodeId)!;
	assert.equal(JSON.parse(flagRow.meta_json).flag_status, "submitted");
	assert.equal(flagRow.status, "submitted");
	const flagFacts = dbMod.listOpsBoardFacts(ws.id).filter((n) => {
		const m = JSON.parse(n.meta_json);
		return m.kind === "flag" && n.scope_id === rootId && n.label.includes("m5_scoped");
	});
	assert.equal(flagFacts.length, 1, "no duplicate flag card");

	// Bug 5: default anchor never leaks back to scope_root — uses caller's own scope fact or its own agent circle.
	const roomCFact = boardMod.commitBoardFact({
		workspaceId: ws.id,
		runId: "run_scope_c",
		kind: "loot",
		title: "roomC first clue",
		description: "anchored on its own agent circle",
	});
	const roomCNode = dbMod.getOpsNodeById(roomCFact.nodeId)!;
	assert.equal(roomCNode.scope_id, "scope_roomC");
	const roomCEdge = dbMod.listOpsEdgesByWorkspace(ws.id).find((e) => e.target_id === roomCFact.nodeId);
	assert.equal(roomCEdge?.source_id, "agent_roomC", "default anchor is the caller's own agent circle, not scope_root");

	// Room B private fact + transferred intel from f2 (root scope -> descendant room B).
	const bFact = boardMod.commitBoardFact({
		workspaceId: ws.id,
		runId: "run_scope_b",
		kind: "cred",
		title: "roomB private admin cookie",
		description: "B_ONLY_SECRET",
	});
	const deltaBeforeTransfer = boardMod.buildBoardDeltaPrompt(ws.id, 0, { runId: "run_scope_b" });
	assert.equal(deltaBeforeTransfer.text.includes("svc-8080"), false, "sibling/root private facts must not leak via <board_delta>");
	assert.equal(deltaBeforeTransfer.text.includes("derived clue"), false, "untransferred fact must not leak via <board_delta>");
	assert.equal(deltaBeforeTransfer.text.includes("roomC first clue"), false);
	const events: unknown[] = [];
	const transferTool = boardMod.createBoardTransferIntelTool({
		workspaceId: ws.id,
		runId: null,
		opsGraph,
		broadcast: (ev) => events.push(ev),
	}) as never as { execute: (id: string, p: Record<string, unknown>) => Promise<any> };
	const transferRes = await transferTool.execute("tc_tr", {
		fact_id: f2.nodeId,
		target_scope_id: "scope_roomB",
		note: "KEY_CLUE_FOR_DB",
	});
	assert.equal(transferRes.details.ok, true);
	const roomBNode = dbMod.getOpsNodeById("scope_roomB")!;
	const roomBMeta = JSON.parse(roomBNode.meta_json);
	assert.ok(roomBMeta.transferredFactIds.includes(f2.nodeId));
	const intelEdge = dbMod
		.listOpsEdgesByWorkspace(ws.id)
		.find((e) => e.relation === "transfers_intel" && e.source_id === f2.nodeId && e.target_id === "scope_roomB");
	assert.ok(intelEdge, "board_transfer_intel must draw one intel edge");
	assert.equal(JSON.parse(intelEdge.meta_json).edgeKind, "intel");
	assert.equal(JSON.parse(intelEdge.meta_json).note, "KEY_CLUE_FOR_DB");
	const deltaAfterTransfer = boardMod.buildBoardDeltaPrompt(ws.id, 0, { runId: "run_scope_b" });
	assert.ok(deltaAfterTransfer.text.includes("derived clue"), "transferred fact becomes visible in target room delta");
	assert.equal(deltaAfterTransfer.text.includes("svc-8080"), false, "root-only facts stay hidden in child room delta");
	const roomBIndex = path.join(ws.root_dir, ".secdeck", "board", "scopes", "scope_roomB", "INDEX.md");
	assert.ok(fs.existsSync(roomBIndex), "target scope INDEX.md must be refreshed on disk");
	assert.ok(
		fs.existsSync(path.join(ws.root_dir, ".secdeck", "board", "scopes", "scope_roomB", "facts", `${bFact.nodeId}.md`)),
		"scoped facts/<nodeId>.md mirror must exist",
	);

	// Read-only inspection (board_recall / board_doc) must draw ZERO new edges.
	const edgeCountBefore = dbMod.listOpsEdgesByWorkspace(ws.id).length;
	const recallRoot = boardMod.createBoardRecallTool({ workspaceId: ws.id }) as never as {
		execute: (id: string, p: Record<string, unknown>) => Promise<any>;
	};
	const inspectRes = await recallRoot.execute("tc_rec_inspect", { query: "", scope_id: "scope_roomB" });
	assert.equal(inspectRes.details.ok, true);
	assert.ok(inspectRes.details.ids.includes(bFact.nodeId), "parent can inspect all descendant facts (empty query)");
	assert.ok(inspectRes.content[0].text.includes("B_ONLY_SECRET"));
	const docTool = boardMod.createBoardDocTool({ workspaceId: ws.id }) as never as {
		execute: (id: string, p: Record<string, unknown>) => Promise<any>;
	};
	const docRes = await docTool.execute("tc_doc_ro", { node_id: bFact.nodeId });
	assert.equal(docRes.details.ok, true);
	assert.equal(dbMod.listOpsEdgesByWorkspace(ws.id).length, edgeCountBefore, "read-only inspection must not add permanent edges");

	// Sibling scope 0 leakage: roomB recall never returns roomC's private facts; sibling scope_id query rejected.
	const roomBCaller = boardMod.createBoardRecallTool({ workspaceId: ws.id, runId: "run_scope_b" }) as never as {
		execute: (id: string, p: Record<string, unknown>) => Promise<any>;
	};
	const roomBRecall = await roomBCaller.execute("tc_rec_b", { query: "" });
	assert.equal(roomBRecall.details.ok, true);
	assert.ok(roomBRecall.details.ids.includes(bFact.nodeId), "own scope facts visible");
	assert.ok(roomBRecall.details.ids.includes(f2.nodeId), "transferred fact visible to target room");
	assert.equal(roomBRecall.details.ids.includes(roomCFact.nodeId), false, "sibling room fact must NOT leak");
	const forbiddenRecall = await roomBCaller.execute("tc_rec_forbidden", { query: "", scope_id: "scope_roomC" });
	assert.equal(forbiddenRecall.isError, true);
	assert.match(forbiddenRecall.content[0].text, /越权/);
	assert.equal(dbMod.getOpsNodeById("scope_roomC")!.summary.includes("B_ONLY_SECRET"), false);

	// Transfer permission: roomB cannot deliver to sibling roomC nor read root-owned fact f2.
	const roomBTransfer = boardMod.createBoardTransferIntelTool({ workspaceId: ws.id, runId: "run_scope_b" }) as never as {
		execute: (id: string, p: Record<string, unknown>) => Promise<any>;
	};
	const siblingTransfer = await roomBTransfer.execute("tc_tr_bad", { fact_id: bFact.nodeId, target_scope_id: "scope_roomC" });
	assert.equal(siblingTransfer.isError, true);
	assert.match(siblingTransfer.content[0].text, /越权投递被拒/);
	const unreadableTransfer = await roomBTransfer.execute("tc_tr_bad2", { fact_id: f1.nodeId, target_scope_id: "scope_roomB" });
	assert.equal(unreadableTransfer.isError, true);
	assert.match(unreadableTransfer.content[0].text, /越权读取被拒/);

	// Push/pull projection: root sees 1-line child pointers; roomB sees transferred clue, not sibling facts.
	const rootProjection = graphMod.buildBranchProjection(ws.id, rootId, { scopeId: rootId });
	assert.ok(rootProjection.childScopePointers.some((p: string) => p.includes("scope_roomB") && p.includes('inspect: board_recall(scope_id="scope_roomB")')));
	assert.ok(rootProjection.childScopePointers[0].includes("facts="));
	const roomBProjection = graphMod.buildBranchProjection(ws.id, "agent_roomB", { scopeId: "scope_roomB" });
	assert.ok(roomBProjection.handoffFacts.some((n: { id: string }) => n.id === f2.nodeId), "transferred intel visible in roomB projection");
	const roomBProjectionJson = JSON.stringify(roomBProjection);
	assert.equal(roomBProjectionJson.includes("roomC first clue"), false, "sibling room facts 0 leak in projection");
	assert.equal(roomBProjectionJson.includes("svc-8080"), false, "root private facts 0 leak in child projection");
	const childCtx = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: ws.id,
		runId: "run_scope_b",
		includeBlackboard: true,
		opsGraph,
	});
	assert.ok(childCtx.includes("derived clue"), "transferred clue is pulled into child turn context");
	assert.equal(childCtx.includes("roomC first clue"), false, "sibling scope 0 leak in ephemeral context");
	const rootCtx = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: ws.id,
		runId: null,
		includeBlackboard: true,
		opsGraph,
	});
	assert.ok(rootCtx.includes("📁 scope_roomB"), "root turn context contains 1-line child scope pointer");
	assert.ok(rootCtx.includes('inspect: board_recall(scope_id="scope_roomB")'));
});

test("m5-C: send_message folds into ONE message edge with incrementing count and recent previews", async () => {
	const ws = makeWs("msg");
	const opsGraph = new opsMod.OpsGraphManager();
	opsGraph.ensureScopeNodes(ws.id);
	const sessMsg = makeSession(ws.id).id;
	const rootId = `scope_root_${ws.id.slice(0, 8)}`;
	const parentNode = dbMod.upsertOpsNode({
		id: "agent_msg_parent",
		workspace_id: ws.id,
		node_type: "agent",
		label: "parent agent",
		status: "running",
		scope_id: rootId,
		meta: { branch: true },
	});
	const childNode = dbMod.upsertOpsNode({
		id: "agent_msg_child",
		workspace_id: ws.id,
		node_type: "agent",
		label: "child agent",
		status: "running",
		scope_id: rootId,
		meta: { branch: true },
	});
	const parentRun = dbMod.insertSubagentRun({
		id: "run_msg_parent",
		workspace_id: ws.id,
		parent_session_id: sessMsg,
		role: "parent",
		task: "parent",
		branch_node_id: parentNode.id,
	});
	const childRun = dbMod.insertSubagentRun({
		id: "run_msg_child",
		workspace_id: ws.id,
		parent_session_id: sessMsg,
		parent_run_id: parentRun.id,
		role: "child",
		task: "child",
		branch_node_id: childNode.id,
	});
	const steered: string[] = [];
	registryMod.registerActiveNode({
		runId: childRun.id,
		nodeId: childNode.id,
		parentSessionId: sessMsg,
		parentRunId: parentRun.id,
		workspaceId: ws.id,
		depth: 2,
		spawnMode: "spawn",
		role: "child",
		task: "child",
		workingDir: path.join(ws.root_dir, ".secdeck", "runs", childRun.id),
		startedAt: Date.now(),
		turns: 0,
		toolCalls: 0,
		lastTool: "",
		lastActivityAt: Date.now(),
		lastFactAt: 0,
		lastMeaningfulAt: Date.now(),
		lastSubBranchAt: 0,
		status: "running",
		aborted: false,
		interrupted: false,
		usage: registryMod.emptyUsage(),
		abort: async () => {},
		steer: async (m: string) => {
			steered.push(m);
		},
	} as never);
	const events: unknown[] = [];
	const deps = makeDeps(ws.id, sessMsg, events, { parentRunId: parentRun.id, depth: 1 });
	const r1 = await controlsMod.sendMessageToAgent(deps as never, {
		agent_id: childRun.id,
		message: "first instruction",
		from_run_id: parentRun.id,
	});
	const r2 = await controlsMod.sendMessageToAgent(deps as never, {
		agent_id: childRun.id,
		message: "second instruction",
		from_run_id: parentRun.id,
	});
	assert.equal(r1.ok, true);
	assert.equal(r2.ok, true);
	assert.deepEqual(steered, ["first instruction", "second instruction"]);
	const msgEdges = dbMod
		.listOpsEdgesByWorkspace(ws.id)
		.filter((e) => e.relation === "message" && e.source_id === parentNode.id && e.target_id === childNode.id);
	assert.equal(msgEdges.length, 1, "message edge must be folded to ONE edge per direction");
	const meta = JSON.parse(msgEdges[0].meta_json);
	assert.equal(meta.edgeKind, "message");
	assert.equal(meta.count, 2);
	assert.equal(meta.lastPreview, "second instruction");
	assert.equal(meta.messages.length, 2);
	assert.ok(events.some((e) => (e as { type?: string; patch?: { upsertEdges?: unknown[] } }).type === "ops_graph_delta" && ((e as { patch?: { upsertEdges?: unknown[] } }).patch?.upsertEdges?.length ?? 0) > 0));
	registryMod.unregisterActiveNode(childRun.id, "completed");
});

test("m5-D: waiting_children suspends without completion report; child settle coalesces + cold-wakes direct parent reusing runId", async () => {
	const ws = makeWs("wait");
	const sess = makeSession(ws.id);
	const events: unknown[] = [];
	const coordinator = new deferredMod.DeferredResultCoordinator();
	coordinators.push(coordinator);
	coordinator.setDeliverHandler(async () => {});

	let releaseChild: (() => void) | null = null;
	const childGate = new Promise<void>((resolve) => {
		releaseChild = resolve;
	});
	let parentPrompts = 0;
	let spawnedChildRunId = "";
	let parentRunId = "";
	let rootDeps: Record<string, unknown>;
	const fakeFactory = makeFakeFactory(async ({ text, opts, session }: FakePromptCtx) => {
		const runId = opts.subagentRunId as string;
		if (text.includes("child-work") && (spawnedChildRunId ? runId === spawnedChildRunId : true)) {
			await childGate;
			session.messages.push({ role: "assistant", content: [{ type: "text", text: "CHILD_DONE_OK" }] });
			return;
		}
		if (text.includes("parent-round-1")) {
			parentPrompts += 1;
			parentRunId = runId;
			const childDeps = { ...rootDeps, parentRunId: opts.subagentRunId as string, depth: 1 };
			const child = await launcherMod.launchNodeBranchSubagent(childDeps as never, {
				label: "child-worker",
				task: "child-work please",
				spawnMode: "spawn",
				run_in_background: true,
			});
			spawnedChildRunId = child.runId;
			session.messages.push({ role: "assistant", content: [{ type: "text", text: "PARENT_WAIT_TURN" }] });
			return;
		}
		parentPrompts += 1;
		// Real-thinking block must NEVER leak into summaries/canvas.
		session.messages.push({
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "SECRET_THOUGHT_SHOULD_NOT_LEAK" },
				{ type: "text", text: "PARENT_FINAL_REPORT: all children settled." },
			],
		});
	});
	rootDeps = makeDeps(ws.id, sess.id, events, { agentFactory: fakeFactory });

	const parentLaunch = await launcherMod.launchNodeBranchSubagent(rootDeps as never, {
		label: "parent-host",
		task: "parent-round-1 start",
		spawnMode: "spawn",
		run_in_background: false,
	});
	parentRunId = parentLaunch.runId;
	assert.equal(parentLaunch.ok, true, parentLaunch.error);
	assert.equal(parentLaunch.status, "waiting_children", "active direct child must suspend parent as waiting_children");
	const waitingRow = dbMod.getSubagentRunById(parentRunId)!;
	assert.equal(waitingRow.status, "waiting_children");
	assert.equal(waitingRow.ended_at, null);
	const parentNodeRow = dbMod.getOpsNodeById(parentLaunch.branchNodeId!)!;
	assert.equal(parentNodeRow.status, "waiting_children");
	assert.ok(events.some((e) => (e as { type?: string; action?: string }).type === "subagent_event" && (e as { action?: string }).action === "waiting_children"));
	assert.equal(
		events.some((e) => (e as { action?: string }).action === "completed" && (e as { run?: { id?: string } }).run?.id === parentRunId),
		false,
		"waiting parent must NOT report completion upward",
	);
	assert.equal(parentPrompts, 1);

	// Release the direct child -> child completes -> 800ms coalesced cold wake of parent (same runId).
	releaseChild?.();
	const deadline = Date.now() + 8000;
	while (Date.now() < deadline) {
		const row = dbMod.getSubagentRunById(parentRunId);
		const childRow = dbMod.getSubagentRunById(spawnedChildRunId);
		if (row?.status === "completed" && childRow?.status === "completed") break;
		await new Promise((r) => setTimeout(r, 60));
	}
	const finalParent = dbMod.getSubagentRunById(parentRunId)!;
	const childRow = dbMod.getSubagentRunById(spawnedChildRunId)!;
	assert.equal(childRow.status, "completed");
	assert.equal(finalParent.status, "completed", "parent must be cold-woken and truly complete after child settles");
	assert.ok(finalParent.summary?.includes("PARENT_FINAL_REPORT"));
	assert.equal((finalParent.summary || "").includes("[thinking]"), false);
	assert.equal((finalParent.summary || "").includes("SECRET_THOUGHT"), false);
	assert.equal(parentPrompts, 2, "cold wake must re-prompt the same persistent parent run");
	const parentRuns = dbMod
		.listSubagentRunsBySession(sess.id)
		.filter((r) => r.branch_node_id === parentLaunch.branchNodeId);
	assert.equal(parentRuns.length, 1, "cold wake reuses the same runId (no duplicate run row)");
	assert.equal(parentRuns[0].id, parentRunId);
	assert.equal(childRow.parent_run_id, parentRunId);
});

test("m5-D2: child->waiting_children/completed parent send_message never skips to Root; concurrent wakes never double-resume one runId", async () => {
	const ws = makeWs("route");
	const sess = makeSession(ws.id).id;
	const rootId = `scope_root_${ws.id.slice(0, 8)}`;
	const parentNode = dbMod.upsertOpsNode({
		id: "agent_route_parent",
		workspace_id: ws.id,
		node_type: "agent",
		label: "route parent",
		status: "running",
		scope_id: rootId,
		meta: { branch: true },
	});
	const parentRun = dbMod.insertSubagentRun({
		id: "run_route_parent",
		workspace_id: ws.id,
		parent_session_id: sess,
		role: "parent",
		task: "parent",
		branch_node_id: parentNode.id,
	});
	const childRun = dbMod.insertSubagentRun({
		id: "run_route_child",
		workspace_id: ws.id,
		parent_session_id: sess,
		parent_run_id: parentRun.id,
		role: "child",
		task: "child",
		branch_node_id: null,
	});
	const wakeCalls: Array<{ sid: string; msg: string }> = [];
	const events: unknown[] = [];
	const deps = makeDeps(ws.id, sess, events, {
		wakeSession: async (sid: string, msg: string) => {
			wakeCalls.push({ sid, msg });
		},
	});
	// Clear any trailing timer left by the previous waiting_children scenario (distinct parent id).
	parentWakeMod.resetParentWakes();
	// waiting_children parent, no active handle -> buffered direct-parent wake, Root wakeSession untouched.
	dbMod.updateSubagentRun(parentRun.id, { status: "waiting_children" });
	const rWait = await controlsMod.sendMessageToAgent(deps as never, {
		agent_id: parentRun.id,
		message: "child report for waiting parent",
		from_run_id: childRun.id,
	});
	assert.equal(rWait.ok, true);
	assert.equal(rWait.runId, parentRun.id);
	assert.equal(wakeCalls.length, 0, "waiting_children parent must not skip to Root");
	assert.equal(parentWakeMod.pendingParentWakeCount(), 1, "message routed to direct-parent coalescing buffer");
	parentWakeMod.resetParentWakes();
	// completed parent -> same direct-parent coalescing route, never Root.
	dbMod.updateSubagentRun(parentRun.id, { status: "completed" });
	const rDone = await controlsMod.sendMessageToAgent(deps as never, {
		agent_id: parentRun.id,
		message: "child report for completed parent",
		from_run_id: childRun.id,
	});
	assert.equal(rDone.ok, true);
	assert.equal(wakeCalls.length, 0, "completed parent must be cold-woken, not skipped to Root");
	assert.equal(parentWakeMod.pendingParentWakeCount(), 1);
	parentWakeMod.resetParentWakes();
	// dead parent -> only then fall back to Root wakeSession.
	dbMod.updateSubagentRun(parentRun.id, { status: "failed" });
	const rDead = await controlsMod.sendMessageToAgent(deps as never, {
		agent_id: parentRun.id,
		message: "fallback for dead parent",
		from_run_id: childRun.id,
	});
	assert.equal(rDead.ok, true);
	assert.equal(wakeCalls.length, 1, "dead parent falls back to Root wakeSession");
	assert.equal(wakeCalls[0].sid, sess);
	parentWakeMod.resetParentWakes();

	// Concurrency: overlapping cold wakes for the same runId must never launch two sessions.
	const qNode = dbMod.upsertOpsNode({
		id: "agent_wake_q",
		workspace_id: ws.id,
		node_type: "agent",
		label: "wake q",
		status: "completed",
		scope_id: rootId,
		meta: { branch: true },
	});
	const qRun = dbMod.insertSubagentRun({
		id: "run_wake_q",
		workspace_id: ws.id,
		parent_session_id: sess,
		role: "parent-q",
		task: "q",
		branch_node_id: qNode.id,
	});
	dbMod.updateSubagentRun(qRun.id, { status: "completed", ended_at: Date.now() });
	const originalResumer = parentWakeMod.getParentWakeResumer();
	assert.ok(originalResumer, "controls.ts must have registered the real parent-wake resumer");
	const resumed: Array<{ id: string; message: string }> = [];
	parentWakeMod.setParentWakeResumer(async (_deps, parentRun, message) => {
		resumed.push({ id: parentRun.id, message });
		dbMod.updateSubagentRun(parentRun.id, { status: "running", ended_at: null });
		// Simulate session creation / handle registration latency: status is running but handle not ready yet.
		await new Promise((r) => setTimeout(r, 40));
	});
	try {
		const wakeDeps = makeDeps(ws.id, sess, events, { wakeSession: async () => {} });
		parentWakeMod.scheduleParentWake(wakeDeps as never, qRun.id, "first wake message", 15);
		const firstFlush = parentWakeMod.flushParentWake(qRun.id);
		// Second event arrives while the first cold resume is still in flight (wakingParents occupied).
		parentWakeMod.scheduleParentWake(wakeDeps as never, qRun.id, "second wake message", 15);
		await new Promise((r) => setTimeout(r, 30));
		await firstFlush;
		assert.equal(resumed.length, 1, "only one cold resume allowed while wakingParents is occupied");
		// Parent status is now running but getActiveNode is still null: retries must buffer, never call resumer twice.
		await new Promise((r) => setTimeout(r, 260));
		assert.equal(resumed.length, 1, "running && !active parent must not be resumed again");
		assert.equal(parentWakeMod.pendingParentWakeCount(), 1, "second message stays buffered while parent starts");
		// Once the active handle registers, the buffered message is steered into the live session.
		const steered: string[] = [];
		registryMod.registerActiveNode({
			runId: qRun.id,
			nodeId: qNode.id,
			parentSessionId: sess,
			parentRunId: null,
			workspaceId: ws.id,
			depth: 1,
			spawnMode: "spawn",
			role: "parent-q",
			task: "q",
			workingDir: path.join(ws.root_dir, ".secdeck", "runs", qRun.id),
			startedAt: Date.now(),
			turns: 0,
			toolCalls: 0,
			lastTool: "",
			lastActivityAt: Date.now(),
			lastFactAt: 0,
			lastMeaningfulAt: Date.now(),
			lastSubBranchAt: 0,
			status: "running",
			aborted: false,
			interrupted: false,
			usage: registryMod.emptyUsage(),
			abort: async () => {},
			steer: async (m: string) => {
				steered.push(m);
			},
		} as never);
		const deadline = Date.now() + 2500;
		while (!steered.some((m) => m.includes("second wake message")) && Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 30));
		}
		assert.equal(resumed.length, 1, "exactly one cold resume for the runId under concurrent events");
		assert.ok(steered.some((m) => m.includes("second wake message")), "buffered follow-up is steered once active handle is ready");
		assert.equal(parentWakeMod.pendingParentWakeCount(), 0);
		registryMod.unregisterActiveNode(qRun.id, "completed");
	} finally {
		if (originalResumer) parentWakeMod.setParentWakeResumer(originalResumer);
		parentWakeMod.resetParentWakes();
	}
});

test("m5-D3: cold-wake fallback projection explicitly uses runRow.board_scope_id", async () => {
	const ws = makeWs("resume-scope");
	const sess = makeSession(ws.id).id;
	const opsGraph = new opsMod.OpsGraphManager();
	opsGraph.ensureScopeNodes(ws.id);
	const rootId = `scope_root_${ws.id.slice(0, 8)}`;
	dbMod.upsertOpsNode({
		id: "scope_resume_s",
		workspace_id: ws.id,
		node_type: "scope",
		label: "Resume Room S",
		status: "completed",
		scope_id: rootId,
		parent_scope_id: rootId,
		meta: { handoffFactIds: [], transferredFactIds: [] },
	});
	boardMod.commitBoardFact({
		workspaceId: ws.id,
		kind: "loot",
		title: "ROOT_PRIVATE_FACT",
		description: "root only secret",
	});
	boardMod.commitBoardFact({
		workspaceId: ws.id,
		kind: "loot",
		title: "SCOPE_S_FACT",
		description: "visible inside room S",
		scopeId: "scope_resume_s",
	});
	dbMod.upsertOpsNode({
		id: "agent_resume_s",
		workspace_id: ws.id,
		node_type: "agent",
		label: "resume agent",
		status: "completed",
		// Deliberately stale root scope_id on node: runRow.board_scope_id must win for the projection.
		scope_id: rootId,
		meta: { branch: true },
	});
	const targetRun = dbMod.insertSubagentRun({
		id: "run_resume_s",
		workspace_id: ws.id,
		parent_session_id: sess,
		role: "resume-worker",
		task: "resume",
		branch_node_id: "agent_resume_s",
		board_scope_id: "scope_resume_s",
		session_file: path.join(tmpRoot, "missing_resume_s.jsonl"),
	});
	dbMod.updateSubagentRun(targetRun.id, { status: "completed", ended_at: Date.now() });
	const captured: string[] = [];
	const fakeFactory = makeFakeFactory(({ text, session }) => {
		captured.push(text);
		session.messages.push({ role: "assistant", content: [{ type: "text", text: "RESUMED_OK" }] });
	});
	const deps = makeDeps(ws.id, sess, [], { agentFactory: fakeFactory });
	const res = await controlsMod.sendMessageToAgent(deps as never, { agent_id: targetRun.id, message: "please continue now" });
	assert.equal(res.ok, true);
	const deadline = Date.now() + 3000;
	while (captured.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
	assert.equal(captured.length, 1, "continued run must build an initial prompt");
	assert.ok(captured[0].includes("SCOPE_S_FACT"), "projection must use runRow.board_scope_id so room S facts are visible");
	assert.equal(captured[0].includes("ROOT_PRIVATE_FACT"), false, "root-scope private fact must not leak into room S resume projection");
	const doneDeadline = Date.now() + 2000;
	while (dbMod.getSubagentRunById(targetRun.id)?.status !== "completed" && Date.now() < doneDeadline) {
		await new Promise((r) => setTimeout(r, 25));
	}
});

test("m5-E: Plan B deterministic settlement backfill builds step causal chain only for bare outcomes", () => {
	const ws = makeWs("backfill");
	const opsGraph = new opsMod.OpsGraphManager();
	opsGraph.ensureScopeNodes(ws.id);
	const sessBf = makeSession(ws.id).id;
	const rootId = `scope_root_${ws.id.slice(0, 8)}`;
	const mkAgent = (id: string, runId: string) => {
		dbMod.insertSubagentRun({
			id: runId,
			workspace_id: ws.id,
			parent_session_id: sessBf,
			role: "worker",
			task: "bf",
			branch_node_id: id,
		});
		dbMod.upsertOpsNode({
			id,
			workspace_id: ws.id,
			node_type: "agent",
			label: "bf agent",
			status: "completed",
			scope_id: rootId,
			meta: { branch: true },
		});
	};
	mkAgent("agent_bf1", "run_bf1");
	const flag = boardMod.commitBoardFact({
		workspaceId: ws.id,
		runId: "run_bf1",
		kind: "flag",
		title: "FLAG{backfill}",
		description: "bare flag outcome",
	});
	const report = [
		"## 第一步：确认入口",
		"1. 枚举监听端口并锁定 8080 服务",
		"2. 构造越权请求拿到管理员 Cookie",
		"3. 提交 FLAG{backfill} 并复核通过",
	].join("\n");
	const res = backfillMod.runSettlementBackfill({
		workspaceId: ws.id,
		runId: "run_bf1",
		nodeId: "agent_bf1",
		summary: report,
	});
	assert.equal(res.skipped, false);
	assert.ok(res.stepIds.length >= 2 && res.stepIds.length <= 3, "must backfill 2~3 step facts");
	assert.equal(res.outcomeNodeId, flag.nodeId);
	const stepNodes = res.stepIds.map((id: string) => dbMod.getOpsNodeById(id)!);
	assert.ok(stepNodes.every((n: { subtype: string; meta_json: string }) => n.subtype === "step" && JSON.parse(n.meta_json).backfilled === true));
	const edges = dbMod.listOpsEdgesByWorkspace(ws.id);
	let cursor = "agent_bf1";
	for (const stepId of [...res.stepIds, flag.nodeId]) {
		const edge = edges.find((e) => e.source_id === cursor && e.target_id === stepId);
		assert.ok(edge, `causal chain missing ${cursor} -> ${stepId}`);
		assert.equal(edge.relation, "leads_to");
		assert.equal(JSON.parse(edge.meta_json).edgeKind, "causal");
		cursor = stepId;
	}
	const again = backfillMod.runSettlementBackfill({ workspaceId: ws.id, runId: "run_bf1", nodeId: "agent_bf1", summary: report });
	assert.equal(again.skipped, true, "second settlement must be idempotent/skipped");

	// Node with >= 2 intermediate facts must NOT be overwritten.
	mkAgent("agent_bf2", "run_bf2");
	boardMod.commitBoardFact({ workspaceId: ws.id, runId: "run_bf2", kind: "service", title: "intermediate 1", description: "step clue" });
	boardMod.commitBoardFact({ workspaceId: ws.id, runId: "run_bf2", kind: "loot", title: "intermediate 2", description: "step clue 2" });
	boardMod.commitBoardFact({ workspaceId: ws.id, runId: "run_bf2", kind: "flag", title: "FLAG{bf2}", description: "flag" });
	const skipped = backfillMod.runSettlementBackfill({
		workspaceId: ws.id,
		runId: "run_bf2",
		nodeId: "agent_bf2",
		summary: "## s1\n1. a\n2. b\n3. c " + "x".repeat(140),
	});
	assert.equal(skipped.skipped, true);
	assert.equal(skipped.reason, "has_intermediate_facts");
	assert.equal(
		dbMod.listOpsBoardFacts(ws.id).filter((n) => {
			const m = JSON.parse(n.meta_json);
			return m.backfilled === true && m.runId === "run_bf2";
		}).length,
		0,
	);
});

test("m5-F: Bug 1/2/3/4/5 unit regressions (busy deferred coalescing, plain text, disabled MCP, static prompt identity)", async () => {
	// Bug 1a: DeferredResultCoordinator accumulates while busy, then merges into ONE deferred_results wakeup.
	const wsBusy = makeWs("busy");
	const sessBusy = makeSession(wsBusy.id).id;
	const seen: Array<{ sid: string; message: string }> = [];
	const coordinator = new deferredMod.DeferredResultCoordinator();
	coordinators.push(coordinator);
	coordinator.setDeliverHandler(async (sid: string, message: string) => {
		seen.push({ sid, message });
	});
	let busy = true;
	coordinator.setIsSessionBusy(() => busy);
	const t1 = coordinator.createTask({ workspaceId: wsBusy.id, parentSessionId: sessBusy, kind: "subagent", label: "a (sub_aaa)" });
	const t2 = coordinator.createTask({ workspaceId: wsBusy.id, parentSessionId: sessBusy, kind: "subagent", label: "b (sub_bbb)" });
	const t3 = coordinator.createTask({ workspaceId: wsBusy.id, parentSessionId: sessBusy, kind: "subagent", label: "c (sub_ccc)" });
	await coordinator.completeTask(t1.id, "one");
	await coordinator.completeTask(t2.id, "two");
	await coordinator.completeTask(t3.id, "three");
	await new Promise((r) => setTimeout(r, 1100));
	assert.equal(seen.length, 0, "busy session must never receive followUp drips");
	busy = false;
	coordinator.notifySessionIdle(sessBusy);
	const waitDeadline = Date.now() + 2000;
	while (seen.length === 0 && Date.now() < waitDeadline) await new Promise((r) => setTimeout(r, 25));
	assert.equal(seen.length, 1, "idle notification must deliver exactly ONE merged wakeup");
	assert.match(seen[0].message, /<deferred_results count="3">/);
	assert.match(seen[0].message, /sub_aaa/);
	assert.match(seen[0].message, /sub_ccc/);
	const deliveredDeadline = Date.now() + 1000;
	while (dbMod.getDeferredTaskById(t1.id)?.delivered !== 1 && Date.now() < deliveredDeadline) {
		await new Promise((r) => setTimeout(r, 20));
	}
	assert.equal(dbMod.getDeferredTaskById(t1.id)?.delivered, 1);
	coordinator.stop();

	// Bug 1b: even without an explicit idle notification, a busy-gated batch retries and delivers once idle.
	const seenAuto: string[] = [];
	const autoCoordinator = new deferredMod.DeferredResultCoordinator();
	coordinators.push(autoCoordinator);
	autoCoordinator.setDeliverHandler(async (_sid: string, message: string) => {
		seenAuto.push(message);
	});
	let busyAuto = true;
	autoCoordinator.setIsSessionBusy(() => busyAuto);
	const autoTask = autoCoordinator.createTask({ workspaceId: wsBusy.id, parentSessionId: sessBusy, kind: "subagent", label: "auto (sub_auto)" });
	await autoCoordinator.completeTask(autoTask.id, "auto result");
	await new Promise((r) => setTimeout(r, 1400));
	assert.equal(seenAuto.length, 0, "stays queued while busy");
	busyAuto = false;
	const autoDeadline = Date.now() + 1500;
	while (seenAuto.length === 0 && Date.now() < autoDeadline) await new Promise((r) => setTimeout(r, 40));
	assert.equal(seenAuto.length, 1, "bounded retry must eventually deliver exactly once after busy flips");
	autoCoordinator.stop();

	// Bug 2: extractPlainAssistantText strictly strips [thinking] & tool calls.
	const mixed = [
		{ type: "thinking", thinking: "HIDDEN_REASONING" },
		{ type: "text", text: "VISIBLE_TEXT" },
		{ type: "toolCall", name: "bash", arguments: { cmd: "ls" } },
	];
	assert.equal(sharedMod.extractPlainAssistantText(mixed), "VISIBLE_TEXT");
	const outcome = sharedMod.extractLastAssistantOutcome([
		{ role: "assistant", content: mixed },
	]);
	assert.equal(outcome.isError, false);
	assert.equal(outcome.text.includes("[thinking]"), false);
	assert.equal(outcome.text.includes("HIDDEN_REASONING"), false);
	assert.equal(outcome.text, "VISIBLE_TEXT");

	// Bug 3: listLazyMcpConnections excludes enabled=0 servers.
	const ws = makeWs("bug3");
	dbMod.insertMcpServer({ workspace_id: ws.id, name: "enabled-mcp", transport: "http", url: "http://127.0.0.1:1/mcp", enabled: true });
	dbMod.insertMcpServer({ workspace_id: ws.id, name: "disabled-mcp", transport: "http", url: "http://127.0.0.1:2/mcp", enabled: false });
	const mcpManager = new mcpMod.McpManager();
	const connections = await mcpManager.listLazyMcpConnections(ws.id);
	assert.ok(connections.some((c: { name: string }) => c.name === "enabled-mcp"));
	assert.equal(connections.some((c: { name: string }) => c.name === "disabled-mcp"), false, "disabled MCP must not be listed");

	// Bug 4: static System Prompt is byte-identical between Root and any child (no per-child static blocks).
	const tp = new toolpackMod.ToolpackManager();
	const rootStatic = turnCtxMod.buildStaticSystemAddendum({
		workspaceId: ws.id,
		roleProfileId: "general",
		includeBlackboard: true,
		toolpackManager: tp,
	});
	const childStatic = turnCtxMod.buildStaticSystemAddendum({
		workspaceId: ws.id,
		roleProfileId: "worker",
		includeBlackboard: true,
		toolpackManager: tp,
	});
	assert.equal(rootStatic, childStatic, "Root and child static prompts must be byte-identical");
	assert.ok(rootStatic.includes("父子二象树形协作纪律"));
	assert.equal(rootStatic.includes("默认单点起步直接执刀"), false, "obsolete solo doctrine must be gone");
	const factorySrc = fs.readFileSync(path.join(REPO_ROOT, "server", "agent-factory.ts"), "utf8");
	const turnCtxStart = factorySrc.indexOf("createTurnContextExtensionFactory({");
	const turnCtxBlock = factorySrc.slice(turnCtxStart, factorySrc.indexOf("}),", turnCtxStart));
	for (const forbiddenField of ["hierarchyTier:", "domain:", "taskQuery:", "focusPacks:"]) {
		assert.equal(turnCtxBlock.includes(forbiddenField), false, `turn-context static factory must not receive ${forbiddenField}`);
	}
	assert.ok(turnCtxBlock.includes("includeBlackboard: true"));
});

test("m5-G: frontend pure canvas functions — flat inline expand/collapse, breadcrumb, folded intel aggregation, zero overlap", () => {
	const rootId = "scope_root_wsfront1";
	const mkNode = (id: string, node_type: string, scope_id: string | null, extra: Record<string, unknown> = {}) => ({
		id,
		workspace_id: "wsfront1",
		node_type,
		subtype: "",
		label: id,
		status: "completed",
		severity: null,
		priority: null,
		summary: "",
		body_md: "",
		meta_json: "{}",
		created_at: 1,
		updated_at: 1,
		scope_id,
		...extra,
	});
	const nodes = [
		mkNode(rootId, "scope", rootId, { parent_scope_id: null, label: "root" }),
		mkNode("agent_root", "agent", rootId, { label: "Root", meta_json: JSON.stringify({ branch: true, depth: 0 }) }),
		mkNode("scope_A", "scope", rootId, { parent_scope_id: rootId, label: "Web-DMZ", status: "running" }),
		mkNode("scope_B", "scope", rootId, { parent_scope_id: rootId, label: "内网DB", status: "running" }),
		mkNode("agent_A", "agent", "scope_A", { meta_json: JSON.stringify({ branch: true, depth: 1 }) }),
		mkNode("fact_A", "finding", "scope_A", { subtype: "loot", meta_json: JSON.stringify({ fact: true, kind: "loot" }) }),
		mkNode("agent_B", "agent", "scope_B", { meta_json: JSON.stringify({ branch: true, depth: 1 }) }),
		mkNode("fact_B", "finding", "scope_B", { subtype: "cred", meta_json: JSON.stringify({ fact: true, kind: "cred" }) }),
	];
	const edges = [
		{ id: "e_root_agent", workspace_id: "wsfront1", source_id: rootId, target_id: "agent_root", relation: "spawns", label: "", meta_json: JSON.stringify({ edgeKind: "causal" }), created_at: 1 },
		{ id: "e_root_folder", workspace_id: "wsfront1", source_id: "agent_root", target_id: "scope_A", relation: "opens_scope", label: "", meta_json: JSON.stringify({ edgeKind: "causal" }), created_at: 1 },
		{ id: "e_a_agent_fact", workspace_id: "wsfront1", source_id: "agent_A", target_id: "fact_A", relation: "leads_to", label: "", meta_json: JSON.stringify({ edgeKind: "causal" }), created_at: 1 },
		{ id: "e_a_msg", workspace_id: "wsfront1", source_id: "agent_A", target_id: "fact_A", relation: "message", label: "消息", meta_json: JSON.stringify({ edgeKind: "message", count: 3, lastPreview: "hello preview", messages: [] }), created_at: 1 },
		{ id: "e_intel_ab", workspace_id: "wsfront1", source_id: "fact_A", target_id: "scope_B", relation: "transfers_intel", label: "SHARED-KEY", meta_json: JSON.stringify({ edgeKind: "intel", note: "SHARED-KEY" }), created_at: 1 },
	];
	const snapshot = { nodes, edges };

	// Top-level collapsed view: root agent circle + 2 folder cards, intel folded between folder A and folder B.
	const top = layoutMod.selectVisibleScopedGraph(snapshot, null, []);
	const topIds = top.nodes.map((n: { id: string }) => n.id);
	assert.ok(topIds.includes("agent_root"));
	assert.ok(topIds.includes("scope_A") && topIds.includes("scope_B"));
	assert.equal(topIds.includes("agent_A"), false, "collapsed child contents hidden");
	assert.equal(topIds.includes("fact_A"), false);
	const topIntel = top.edges.find((e: { relation: string }) => e.relation === "transfers_intel");
	assert.ok(topIntel, "cross-room intel edge must be proxied in collapsed state");
	assert.equal(topIntel.source_id, "scope_A");
	assert.equal(topIntel.target_id, "scope_B");
	const topIntelMeta = JSON.parse(topIntel.meta_json);
	assert.equal(topIntelMeta.edgeKind, "intel");
	const topCausal = top.edges.find((e: { id: string }) => e.id === "e_root_folder");
	assert.ok(topCausal, "visible causal edge agent_root -> folder must be kept");
	assert.equal(JSON.parse(topCausal.meta_json).edgeKind, "causal");
	assert.equal(top.edges.some((e: { id: string }) => e.id === "e_root_agent"), false, "edge touching hidden active-root scope node is dropped");

	// Flat inline expand A: A's circle + square + message x3 become visible; collapse folds back.
	const expandedA = layoutMod.selectVisibleScopedGraph(snapshot, null, ["scope_A"]);
	const expandedIds = expandedA.nodes.map((n: { id: string }) => n.id);
	assert.ok(expandedIds.includes("agent_A") && expandedIds.includes("fact_A"));
	assert.ok(expandedIds.includes("scope_A"), "folder card remains as head of expanded inline branch");
	assert.equal(expandedIds.includes("fact_B"), false);
	const msgEdge = expandedA.edges.find((e: { relation: string }) => e.relation === "message");
	assert.ok(msgEdge, "message edge visible when scope expanded");
	const msgMeta = JSON.parse(msgEdge.meta_json);
	assert.equal(msgMeta.edgeKind, "message");
	assert.equal(msgMeta.count, 3);
	assert.equal(layoutMod.resolveEdgeKind(msgEdge), "message");
	const expandedIntel = expandedA.edges.find((e: { relation: string }) => e.relation === "transfers_intel");
	assert.equal(expandedIntel?.source_id, "fact_A", "expanded intel edge shows exact fact -> target folder detail");
	const collapsedAgain = layoutMod.selectVisibleScopedGraph(snapshot, null, []);
	assert.equal(collapsedAgain.nodes.some((n: { id: string }) => n.id === "agent_A"), false);

	// Drill into room B: only B's internal nodes, breadcrumb = 全盘沙盘 / 内网DB.
	const inB = layoutMod.selectVisibleScopedGraph(snapshot, "scope_B", []);
	const inBIds = inB.nodes.map((n: { id: string }) => n.id);
	assert.ok(inBIds.includes("agent_B") && inBIds.includes("fact_B"));
	assert.equal(inBIds.includes("scope_A"), false);
	const crumbs = layoutMod.computeScopeBreadcrumb(snapshot, "scope_B");
	assert.deepEqual(crumbs.map((c: { label: string }) => c.label), ["全盘沙盘", "内网DB"]);
	const rootCrumbs = layoutMod.computeScopeBreadcrumb(snapshot, null);
	assert.equal(rootCrumbs.length, 1, "single root room shows minimal breadcrumb");
	const stats = layoutMod.computeScopeStatsById(snapshot);
	assert.equal(stats.scope_A.facts, 1);
	assert.equal(stats.scope_B.cred, 1);
	// Folder badge/status consistency: running + ● 0 must degrade to the real settled state.
	const folderBase = mkNode("fs", "scope", rootId, { parent_scope_id: rootId, label: "Folder S" });
	const settledStats = layoutMod.computeScopeStatsById({
		nodes: [
			folderBase,
			mkNode("fa_done", "agent", "fs", { status: "completed", meta_json: JSON.stringify({ branch: true }) }),
			mkNode("ff_done", "finding", "fs", { meta_json: JSON.stringify({ fact: true, kind: "loot" }) }),
		],
		edges: [],
	}).fs;
	assert.equal(settledStats.agents, 0);
	assert.equal(settledStats.totalAgents, 1);
	assert.equal(layoutMod.resolveScopeFolderStatus("running", settledStats), "completed", "running folder with ● 0 active degrades to settled state");
	const liveStats = layoutMod.computeScopeStatsById({
		nodes: [folderBase, mkNode("fa_live", "agent", "fs", { status: "running", meta_json: JSON.stringify({ branch: true }) })],
		edges: [],
	}).fs;
	assert.equal(liveStats.agents, 1);
	assert.equal(liveStats.runningAgents, 1);
	assert.equal(layoutMod.resolveScopeFolderStatus("running", liveStats), "running");
	const waitingStats = layoutMod.computeScopeStatsById({
		nodes: [folderBase, mkNode("fa_wait", "agent", "fs", { status: "waiting_children", meta_json: JSON.stringify({ branch: true }) })],
		edges: [],
	}).fs;
	assert.equal(waitingStats.agents, 1);
	assert.equal(waitingStats.waitingAgents, 1);
	assert.equal(layoutMod.resolveScopeFolderStatus("running", waitingStats), "waiting_children");

	// Mixed-shape Dagre layout: agentCircle 128x116 / scopeFolder 276x138 / opsCard 296xH, zero overlap LR & TB.
	const layoutNodes = [
		mkNode("l_agent_root", "agent", rootId, { meta_json: JSON.stringify({ branch: true }) }),
		mkNode("l_folder", "scope", rootId, { parent_scope_id: rootId, label: "folder" }),
		mkNode("l_card", "finding", rootId, { subtype: "vuln", summary: "x".repeat(80), body_md: "y".repeat(80), meta_json: JSON.stringify({ fact: true }) }),
	];
	const layoutEdges = [
		{ id: "le1", workspace_id: "wsfront1", source_id: "l_agent_root", target_id: "l_folder", relation: "opens_scope", label: "", meta_json: "{}", created_at: 1 },
		{ id: "le2", workspace_id: "wsfront1", source_id: "l_folder", target_id: "l_card", relation: "spawns", label: "", meta_json: "{}", created_at: 1 },
	];
	for (const rankdir of ["LR", "TB"] as const) {
		const layout = layoutMod.computeFlowLayout(layoutNodes, layoutEdges, rankdir);
		assert.equal(layout.positions.size, 3);
		const boxes = layoutNodes.map((n: Record<string, unknown>) => {
			const size = layoutMod.resolveNodeBoxSize(n);
			const pos = layout.positions.get(n.id as string)!;
			return { id: n.id as string, x: pos.x, y: pos.y, width: size.width, height: size.height, kind: size.kind };
		});
		const agentBox = boxes.find((b: { id: string }) => b.id === "l_agent_root")!;
		const folderBox = boxes.find((b: { id: string }) => b.id === "l_folder")!;
		assert.equal(agentBox.width, 128);
		assert.equal(agentBox.height, 116);
		assert.equal(agentBox.kind, "agentCircle");
		assert.equal(folderBox.width, 276);
		assert.equal(folderBox.height, 138);
		assert.equal(folderBox.kind, "scopeFolder");
		if (rankdir === "LR") {
			const ordered = [...boxes].sort((a: { x: number }, b: { x: number }) => a.x - b.x);
			const rankGap = ordered[1].x - (ordered[0].x + ordered[0].width);
			assert.ok(rankGap >= 120, `LR rank gap ${rankGap} must clear edge capsules (ranksep 124)`);
		}
		for (let i = 0; i < boxes.length; i += 1) {
			for (let j = i + 1; j < boxes.length; j += 1) {
				const a = boxes[i];
				const b = boxes[j];
				const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
				assert.equal(overlap, false, `${rankdir}: boxes ${a.id} and ${b.id} must not overlap`);
			}
		}
	}
});

test("m5-H: lazy War Board renders fresh at delivery time and keeps only the latest queued wake per session", async () => {
	const { SessionRuntimeManager } = await import("../server/session-runtime.ts");
	const runtime = new SessionRuntimeManager();
	try {
		const ws = makeWs("lazy");
		const session = runtime.createSessionRecord(ws, "m5-lazy-session", "worker");
		const prompts: string[] = [];
		let streaming = true;
		const fakeEntry = {
			sessionId: session.id,
			workspaceId: ws.id,
			agentSession: {
				isStreaming: true,
				thinkingLevel: "medium",
				model: null,
				messages: [],
				async prompt(message: string) {
					prompts.push(message);
				},
				getSessionStats: () => ({ tokens: {}, cost: 0 }),
				getActiveToolNames: () => [],
				dispose() {},
			},
			sessionManager: null,
			subscribers: new Set(),
			unsubscribePi: () => {},
		};
		const getStreaming = () => streaming;
		Object.defineProperty(fakeEntry.agentSession, "isStreaming", {
			get: getStreaming,
			configurable: true,
		});
		(runtime as unknown as { active: Map<string, unknown> }).active.set(session.id, fakeEntry);
		(runtime as unknown as { lastHumanPromptAt: Map<string, number> }).lastHumanPromptAt.set(session.id, 0);
		const run = dbMod.insertSubagentRun({
			workspace_id: ws.id,
			parent_session_id: session.id,
			role: "lazy-worker",
			task: "lazy board",
		});
		// Queue a flag wake while streaming; then a later fact lands. Nothing may be delivered yet.
		runtime.broadcastWorkspaceEvent(ws.id, {
			type: "board_fact_committed",
			workspaceId: ws.id,
			sessionId: session.id,
			runId: run.id,
			kind: "flag",
			title: "FIRST_FLAG",
			nodeId: "n1",
		});
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(prompts.length, 0, "busy session must queue the war-board wake");
		boardMod.commitBoardFact({
			workspaceId: ws.id,
			sessionId: session.id,
			kind: "help",
			title: "LATE_HELP_AFTER_QUEUE",
			description: "landed after the wake was queued",
		});
		streaming = false;
		(runtime as unknown as { flushPendingRootWakes: (sid: string) => void }).flushPendingRootWakes(session.id);
		const deadline = Date.now() + 2000;
		while (prompts.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
		assert.equal(prompts.length, 1, "one coalesced wake delivered when idle");
		assert.match(prompts[0], /高价值|high_value_fact|Root War Board wake/);
		assert.ok(prompts[0].includes("LATE_HELP_AFTER_QUEUE"), "war board must be rendered lazily at delivery (fresh snapshot)");

		// New event overwrites the queued slot: only the latest wake is delivered.
		streaming = true;
		runtime.broadcastWorkspaceEvent(ws.id, {
			type: "board_fact_committed",
			workspaceId: ws.id,
			sessionId: session.id,
			runId: run.id,
			kind: "flag",
			title: "SECOND_FLAG",
			nodeId: "n2",
		});
		runtime.broadcastWorkspaceEvent(ws.id, {
			type: "loop_stall",
			workspaceId: ws.id,
			runId: run.id,
			toolName: "bash",
			count: 4,
		});
		streaming = false;
		(runtime as unknown as { flushPendingRootWakes: (sid: string) => void }).flushPendingRootWakes(session.id);
		const deadline2 = Date.now() + 2000;
		while (prompts.length < 2 && Date.now() < deadline2) await new Promise((r) => setTimeout(r, 20));
		assert.equal(prompts.length, 2, "queued slot must coalesce into a single latest wake");
		assert.match(prompts[1], /loop_stall/);
		assert.equal(prompts[1].includes("high_value_fact"), false);
	} finally {
		await runtime.shutdown().catch(() => {});
	}
});
