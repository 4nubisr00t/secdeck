// Milestone 6C regression matrix: single model source of truth, Root wake storm elimination,
// MCP OAuth revocation stop-loss, canvas Root anchor, prompt discipline dual-repo sync.
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m6c-test-"));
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
fs.mkdirSync(path.join(arsenalDir, "prompts"), { recursive: true });
for (const name of ["root-commander.md", "tree-node.md"]) {
	fs.copyFileSync(path.join(REPO_ROOT, "sec-arsenal", "prompts", name), path.join(arsenalDir, "prompts", name));
}

const { SessionManager } = await import("@mariozechner/pi-coding-agent");
const dbMod = await import("../server/db.ts");
const wsMod = await import("../server/workspace-manager.ts");
const opsMod = await import("../server/ops-graph.ts");
const boardMod = await import("../server/board-protocol.ts");
const launcherMod = await import("../server/agent-tree/node-launcher.ts");
const controlsMod = await import("../server/agent-tree/controls.ts");
const registryMod = await import("../server/agent-tree/node-registry.ts");
const warMod = await import("../server/agent-tree/war-board.ts");
const parentWakeMod = await import("../server/agent-tree/parent-wake.ts");
const deferredMod = await import("../server/deferred-coordinator.ts");
const factoryMod = await import("../server/agent-factory.ts");
const oauthFlowMod = await import("../server/mcp/oauth-flow.ts");
const oauthClientMod = await import("../hanako/core/mcp/clients/oauth.ts");
const indexMod = await import("../server/index.ts");
const { app, runtime } = indexMod;

const coordinators: Array<InstanceType<typeof deferredMod.DeferredResultCoordinator>> = [];

after(async () => {
	for (const active of registryMod.listActiveNodes()) registryMod.unregisterActiveNode(active.runId, "test_finished");
	for (const c of coordinators) c.stop();
	parentWakeMod.resetParentWakes();
	await runtime.shutdown().catch(() => {});
	try {
		dbMod.closeDatabase();
	} catch (err) {
		console.warn("[m6c-test] db already closed", err instanceof Error ? err.message : String(err));
	}
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch (err) {
		console.warn("[m6c-test] temp dir cleanup skipped", err instanceof Error ? err.message : String(err));
	}
});

// ── helpers ──

let wsSeq = 0;
function makeWs(tag: string) {
	wsSeq += 1;
	const rootDir = path.join(tmpRoot, "workspaces", `${tag}-${wsSeq}`);
	fs.mkdirSync(rootDir, { recursive: true });
	const ws = wsMod.createWorkspace({ name: `m6c-${tag}-${wsSeq}`, rootDir });
	new opsMod.OpsGraphManager().ensureScopeNodes(ws.id);
	return ws;
}

let sesSeq = 0;
function makeSession(workspaceId: string, opts: { provider?: string | null; model?: string | null; title?: string } = {}) {
	sesSeq += 1;
	return dbMod.insertSession({
		workspace_id: workspaceId,
		title: opts.title ?? `m6c-session-${sesSeq}`,
		session_file: path.join(tmpRoot, `m6c_ses_${sesSeq}.jsonl`),
		provider: opts.provider ?? null,
		model: opts.model ?? null,
	});
}

async function waitFor(check: () => boolean, timeoutMs = 4000, label = "condition"): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error(`timed out waiting for ${label}`);
}

function makeDeps(workspaceId: string, parentSessionId: string, events: unknown[], extra: Record<string, unknown> = {}) {
	const coordinator = new deferredMod.DeferredResultCoordinator();
	coordinators.push(coordinator);
	coordinator.setDeliverHandler(async () => {});
	return {
		workspaceId,
		parentSessionId,
		parentRunId: null as string | null,
		depth: 0,
		deferredCoordinator: coordinator,
		emitToParent: (ev: unknown) => events.push(ev),
		broadcastWorkspaceEvent: (_ws: string, ev: unknown) => events.push(ev),
		...extra,
	} as Record<string, any>;
}

interface FakeFactoryOptions {
	hasAvailableModel?: (provider?: string | null, modelId?: string | null) => boolean;
	onPrompt?: (text: string, ctx: { session: any; opts: any }) => Promise<void> | void;
}

function makeFakeFactory(opts: FakeFactoryOptions = {}) {
	const captured: Array<{ provider?: string; modelId?: string }> = [];
	const factory = {
		captured,
		hasAvailableModel: opts.hasAvailableModel,
		resolveTierModel: () => undefined,
		async createSession(o: any) {
			captured.push({ provider: o.provider, modelId: o.modelId });
			const session: any = {
				model: { provider: o.provider || "fallback-prov", id: o.modelId || "fallback-model", contextWindow: 128000 },
				messages: [] as any[],
				sessionFile: o.sessionManager.getSessionFile(),
				isStreaming: false,
				subscribe: () => () => {},
				async prompt(text: string) {
					if (opts.onPrompt) await opts.onPrompt(text, { session, opts: o });
					session.messages.push({ role: "user", content: text });
					session.messages.push({ role: "assistant", content: [{ type: "text", text: "FAKE_DONE" }] });
				},
				getSessionStats: () => ({ tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 }, cost: 0 }),
				async abort() {},
				dispose() {},
			};
			return { session, engineHandle: {}, profile: {}, readOnly: false, workingDir: o.workingDir };
		},
		async releaseRunResources() {},
	};
	return factory;
}

function makeHandle(runId: string, patch: Record<string, unknown> = {}) {
	const now = Date.now();
	return {
		runId,
		nodeId: `node_${runId}`,
		parentSessionId: "ses_dummy",
		parentRunId: null as string | null,
		workspaceId: "ws_dummy",
		depth: 1,
		spawnMode: "spawn",
		role: "worker",
		task: "task",
		workingDir: tmpRoot,
		startedAt: now,
		turns: 0,
		turnsSinceMeaningful: 0,
		toolCalls: 0,
		lastTool: "",
		lastActivityAt: now,
		lastFactAt: 0,
		lastMeaningfulAt: now,
		lastSubBranchAt: 0,
		status: "running",
		aborted: false,
		interrupted: false,
		usage: registryMod.emptyUsage(),
		abort: async () => {},
		steer: async () => {},
		...patch,
	} as any;
}

// ═══════════════════════════════════════════════════════════════════════
// 1. `&& !tierName` regression: unresolved tier falls back to the SESSION model
// ═══════════════════════════════════════════════════════════════════════
test("m6c-1: subagent_spawn with unresolved model_tier=strong inherits the current session model (never the first-listed provider)", async () => {
	const ws = makeWs("tier");
	// Workspace default points at a DIFFERENT provider (like opencode-go first in the DB).
	dbMod.updateWorkspace(ws.id, { default_provider: "opencode-go", default_model: "gpt-5.4" });
	const wsRow = dbMod.getWorkspaceById(ws.id)!;
	const ses = makeSession(ws.id, { provider: "custom-provider", model: "global:deepseek-v4.1-flash-sg" });
	const factory = makeFakeFactory();
	const events: unknown[] = [];
	const deps = makeDeps(ws.id, ses.id, events, { agentFactory: factory });
	const res = await launcherMod.launchNodeBranchSubagent(deps as never, {
		label: "tier-strong-child",
		task: "tier fallback must inherit session",
		model_tier: "strong",
		spawnMode: "spawn",
		run_in_background: false,
	});
	assert.equal(res.ok, true, res.error);
	assert.equal(res.provider, "custom-provider");
	assert.equal(res.model, "global:deepseek-v4.1-flash-sg");
	assert.equal(factory.captured.at(-1)?.provider, "custom-provider");
	assert.equal(factory.captured.at(-1)?.modelId, "global:deepseek-v4.1-flash-sg");
	const row = dbMod.getSubagentRunById(res.runId)!;
	assert.equal(row.provider, "custom-provider");
	assert.equal(row.model, "global:deepseek-v4.1-flash-sg");
	assert.notEqual(row.provider, wsRow.default_provider, "must never jump to the workspace/first-listed provider");
});

// ═══════════════════════════════════════════════════════════════════════
// 2. spawn is not infected by a stale parentRun; fork falls back when its old model is gone
// ═══════════════════════════════════════════════════════════════════════
test("m6c-2: spawn uses the live session model even under a stale parentRun; fork falls back when its parentRun model is unavailable", async () => {
	const ws = makeWs("inherit");
	const ses = makeSession(ws.id, { provider: "new-prov", model: "new-model" });
	const parentNode = dbMod.upsertOpsNode({
		id: "agent_m6c_stale_parent",
		workspace_id: ws.id,
		session_id: ses.id,
		node_type: "agent",
		label: "stale-parent",
		status: "completed",
		scope_id: `scope_root_${ws.id.slice(0, 8)}`,
		meta: { branch: true, depth: 1 },
	});
	const oldParent = dbMod.insertSubagentRun({
		id: "run_m6c_stale_parent",
		workspace_id: ws.id,
		parent_session_id: ses.id,
		depth: 1,
		role: "sub-root",
		task: "old model run",
		provider: "deleted-prov",
		model: "deleted-model",
		branch_node_id: parentNode.id,
		spawn_mode: "spawn",
	});
	dbMod.updateSubagentRun(oldParent.id, { status: "completed", ended_at: Date.now() });
	// Only the current session model is registered + authenticated.
	const factory = makeFakeFactory({
		hasAvailableModel: (p, m) => p === "new-prov" && m === "new-model",
	});
	const deps = makeDeps(ws.id, ses.id, [], { agentFactory: factory, parentRunId: oldParent.id, depth: 1 });

	const spawned = await launcherMod.launchNodeBranchSubagent(deps as never, {
		label: "depth2-spawn",
		task: "spawn must not inherit stale parentRun model",
		spawnMode: "spawn",
		run_in_background: false,
	});
	assert.equal(spawned.ok, true, spawned.error);
	assert.equal(factory.captured.at(-1)?.provider, "new-prov");
	assert.equal(factory.captured.at(-1)?.modelId, "new-model");
	const spawnedRow = dbMod.getSubagentRunById(spawned.runId)!;
	assert.equal(spawnedRow.provider, "new-prov");
	assert.equal(spawnedRow.model, "new-model");
	assert.equal(spawnedRow.parent_run_id, oldParent.id);
	assert.equal(spawnedRow.depth, 2);

	const forked = await launcherMod.launchNodeBranchSubagent(deps as never, {
		label: "depth2-fork",
		task: "fork must fall back to session when parentRun model is gone",
		fork: true,
		spawnMode: "fork",
		run_in_background: false,
	});
	assert.equal(forked.ok, true, forked.error);
	assert.equal(factory.captured.at(-1)?.provider, "new-prov");
	assert.equal(factory.captured.at(-1)?.modelId, "new-model");
	const forkedRow = dbMod.getSubagentRunById(forked.runId)!;
	assert.equal(forkedRow.spawn_mode, "fork");
	assert.equal(forkedRow.provider, "new-prov");
	assert.equal(forkedRow.model, "new-model");

	// When the parentRun model IS still available, fork keeps it (KV-cache reuse).
	const liveFactory = makeFakeFactory({ hasAvailableModel: () => true });
	const forkDeps = makeDeps(ws.id, ses.id, [], { agentFactory: liveFactory, parentRunId: oldParent.id, depth: 1 });
	const kept = await launcherMod.launchNodeBranchSubagent(forkDeps as never, {
		label: "depth2-fork-keep",
		task: "fork keeps an available parentRun model",
		fork: true,
		spawnMode: "fork",
		run_in_background: false,
	});
	assert.equal(kept.ok, true, kept.error);
	assert.equal(liveFactory.captured.at(-1)?.provider, "deleted-prov");
	assert.equal(liveFactory.captured.at(-1)?.modelId, "deleted-model");
});

// ═══════════════════════════════════════════════════════════════════════
// 3. Cold wake of waiting_children / completed runs syncs to the live session model
// ═══════════════════════════════════════════════════════════════════════
test("m6c-3: cold wake of waiting_children and completed runs switches to the current session model", async () => {
	const ws = makeWs("coldwake");
	const ses = makeSession(ws.id, { provider: "switched-prov", model: "switched-model" });
	const factory = makeFakeFactory();
	const deps = makeDeps(ws.id, ses.id, [], { agentFactory: factory });
	parentWakeMod.resetParentWakes();

	for (const status of ["waiting_children", "completed"] as const) {
		const node = dbMod.upsertOpsNode({
			id: `agent_m6c_cold_${status}`,
			workspace_id: ws.id,
			session_id: ses.id,
			node_type: "agent",
			label: `cold-${status}`,
			status,
			scope_id: `scope_root_${ws.id.slice(0, 8)}`,
			meta: { branch: true, depth: 1 },
		});
		const run = dbMod.insertSubagentRun({
			id: `run_m6c_cold_${status}`,
			workspace_id: ws.id,
			parent_session_id: ses.id,
			depth: 1,
			role: "cold-worker",
			task: "old task",
			provider: "old-prov",
			model: "old-model",
			branch_node_id: node.id,
			spawn_mode: "spawn",
		});
		dbMod.updateSubagentRun(run.id, { status, ended_at: status === "completed" ? Date.now() : null });
		const res = await controlsMod.sendMessageToAgent(deps as never, {
			agent_id: run.id,
			message: `continue after ${status}`,
		});
		assert.equal(res.ok, true, res.error);
		assert.equal(res.runId, run.id);
		await waitFor(() => dbMod.getSubagentRunById(run.id)?.status === "completed" && dbMod.getSubagentRunById(run.id)?.ended_at !== null, 5000, `cold wake ${status}`);
		const row = dbMod.getSubagentRunById(run.id)!;
		assert.equal(row.provider, "switched-prov", `${status} cold wake must use the session provider`);
		assert.equal(row.model, "switched-model", `${status} cold wake must use the session model`);
	}
	const seen = factory.captured.slice(-2);
	for (const c of seen) {
		assert.equal(c.provider, "switched-prov");
		assert.equal(c.modelId, "switched-model");
	}
});

// ═══════════════════════════════════════════════════════════════════════
// 4. Hot model switch + provider edit refresh across the whole tree
// ═══════════════════════════════════════════════════════════════════════
test("m6c-4: runtime.setModel hot-switches this session's live subagents only; provider edit refreshes Root + subagent Model instances", async () => {
	const ws = makeWs("hotswitch");
	const sesA = makeSession(ws.id, { provider: "deepseek", model: "deepseek-reasoner" });
	const sesB = makeSession(ws.id, { provider: "deepseek", model: "deepseek-reasoner" });

	// Register two custom providers in the real runtime registry.
	runtime.providerManager.upsertProvider(runtime.authStorage, runtime.modelRegistry, {
		id: "prov-m6c-a",
		displayName: "M6C Relay A",
		baseUrl: "https://relay-a.example/v1",
		api: "openai-completions",
		apiKey: "sk-m6c-test-a",
		isCustom: true,
		models: [{ modelId: "a-1", displayName: "A1" }, { modelId: "a-2", displayName: "A2" }],
	});
	runtime.providerManager.upsertProvider(runtime.authStorage, runtime.modelRegistry, {
		id: "prov-m6c-b",
		displayName: "M6C Relay B",
		baseUrl: "https://relay-b.example/v1",
		api: "openai-completions",
		apiKey: "sk-m6c-test-b",
		isCustom: true,
		models: [{ modelId: "b-1", displayName: "B1" }],
	});
	runtime.providerManager.upsertProvider(runtime.authStorage, runtime.modelRegistry, {
		id: "deepseek",
		displayName: "DeepSeek",
		baseUrl: "https://api.deepseek.com",
		api: "openai-completions",
		apiKey: "sk-m6c-test-ds",
		models: [{ modelId: "deepseek-reasoner", displayName: "DeepSeek Reasoner", reasoning: true }],
	});
	const modelA1 = runtime.modelRegistry.find("prov-m6c-a", "a-1");
	assert.ok(modelA1, "prov-m6c-a/a-1 must be registered");
	assert.equal(modelA1!.baseUrl, "https://relay-a.example/v1");

	// Fake loaded Root entries for both sessions (no network / no real Pi session needed).
	const rootACalls: any[] = [];
	const rootAEvents: any[] = [];
	const rootA: any = {
		sessionId: sesA.id,
		workspaceId: ws.id,
		agentSession: {
			isStreaming: false,
			model: modelA1,
			async setModel(m: any) {
				rootACalls.push(m);
				this.model = m;
			},
			messages: [],
			dispose() {},
		},
		sessionManager: null,
		subscribers: new Set([(ev: unknown) => rootAEvents.push(ev)]),
		unsubscribePi: () => {},
	};
	const rootB: any = {
		sessionId: sesB.id,
		workspaceId: ws.id,
		agentSession: {
			isStreaming: false,
			model: runtime.modelRegistry.find("deepseek", "deepseek-reasoner") ?? { provider: "deepseek", id: "deepseek-reasoner" },
			async setModel(m: any) {
				this.model = m;
			},
			messages: [],
			dispose() {},
		},
		sessionManager: null,
		subscribers: new Set(),
		unsubscribePi: () => {},
	};
	(runtime as any).active.set(sesA.id, rootA);
	(runtime as any).active.set(sesB.id, rootB);

	// Other session's active subagent (pinned to provider B, untouched by edits on provider A).
	const otherSteerCalls: any[] = [];
	registryMod.registerActiveNode(
		makeHandle("run_m6c_other_session", {
			parentSessionId: sesB.id,
			provider: "prov-m6c-b",
			modelId: "b-1",
			setModel: async (m: any) => {
				otherSteerCalls.push(m);
			},
		}),
	);

	// Real background subagent of session A (run-session registers the real setModel closure).
	let releaseChild: (() => void) | null = null;
	const childGate = new Promise<void>((resolve) => {
		releaseChild = resolve;
	});
	const childSetModelCalls: any[] = [];
	const childFactory = makeFakeFactory({
		onPrompt: async () => {
			await childGate;
		},
	});
	const originalCreate = childFactory.createSession.bind(childFactory);
	(childFactory as any).createSession = async (o: any) => {
		const created = await originalCreate(o);
		const sess = created.session as any;
		sess.setModel = async (m: any) => {
			childSetModelCalls.push(m);
			sess.model = m;
		};
		return created;
	};
	const childEvents: unknown[] = [];
	const deps = makeDeps(ws.id, sesA.id, childEvents, { agentFactory: childFactory });
	const launched = await launcherMod.launchNodeBranchSubagent(deps as never, {
		label: "hot-child",
		task: "block until hot switch is verified",
		provider: "prov-m6c-a",
		model: "a-1",
		spawnMode: "spawn",
		run_in_background: true,
		deferNotifyParent: false,
	});
	assert.equal(launched.ok, true, launched.error);
	const childRunId = launched.runId;
	// Make the child's prompt block so its active handle stays registered.
	await waitFor(() => Boolean(registryMod.getActiveNode(childRunId)), 4000, "child active handle");
	const activeChild = registryMod.getActiveNode(childRunId)!;
	assert.equal(activeChild.provider, "prov-m6c-a");
	assert.equal(activeChild.modelId, "a-1");
	assert.equal(typeof activeChild.setModel, "function");

	// (a) runtime.setModel → Root + THIS session's live subagents only.
	const summary = await runtime.setModel(sesA.id, "prov-m6c-a", "a-2");
	assert.equal(summary.id, "a-2");
	assert.equal(rootACalls.at(-1)?.id, "a-2");
	assert.equal(childSetModelCalls.at(-1)?.provider, "prov-m6c-a");
	assert.equal(childSetModelCalls.at(-1)?.id, "a-2");
	assert.equal(otherSteerCalls.length, 0, "other session's active subagent must stay untouched");
	const childRowAfterSwitch = dbMod.getSubagentRunById(childRunId)!;
	assert.equal(childRowAfterSwitch.provider, "prov-m6c-a");
	assert.equal(childRowAfterSwitch.model, "a-2");
	const liveAfterSwitch = registryMod.getActiveNode(childRunId)!;
	assert.equal(liveAfterSwitch.provider, "prov-m6c-a");
	assert.equal(liveAfterSwitch.modelId, "a-2");
	const sessionRowAfterSwitch = dbMod.getSessionById(sesA.id)!;
	assert.equal(sessionRowAfterSwitch.provider, "prov-m6c-a");
	assert.equal(sessionRowAfterSwitch.model, "a-2");
	assert.equal(dbMod.getSessionById(sesB.id)?.model, "deepseek-reasoner");

	// (b) PUT /api/providers/:id changes the baseUrl → live Root + subagent get the fresh Model instance.
	const putRes = await app.request("/api/providers/prov-m6c-a", {
		method: "PUT",
		headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
		body: JSON.stringify({
			displayName: "M6C Relay A v2",
			baseUrl: "https://relay-a-v2.example/v1",
			api: "openai-completions",
			isCustom: true,
			models: [{ modelId: "a-1", displayName: "A1" }, { modelId: "a-2", displayName: "A2" }],
		}),
	});
	assert.equal(putRes.status, 200);
	const refreshedRootModel = rootACalls.at(-1);
	assert.equal(refreshedRootModel.provider, "prov-m6c-a");
	assert.equal(refreshedRootModel.id, "a-2");
	assert.equal(refreshedRootModel.baseUrl, "https://relay-a-v2.example/v1", "Root must receive the fresh Model with the new baseUrl");
	const refreshedChildModel = childSetModelCalls.at(-1);
	assert.equal(refreshedChildModel.provider, "prov-m6c-a");
	assert.equal(refreshedChildModel.id, "a-2");
	assert.equal(refreshedChildModel.baseUrl, "https://relay-a-v2.example/v1", "subagent must receive the fresh Model with the new baseUrl");
	assert.ok(
		rootAEvents.some((e) => e?.type === "session_model_changed" && e?.sessionId === sesA.id && e?.model?.id === "a-2"),
		"Root subscribers must be told about session_model_changed",
	);
	assert.equal(otherSteerCalls.length, 0, "unrelated session/subagent must not be refreshed by provider A edit");

	// (c) DELETE the model in use → both stay on the SAME provider's remaining model (never jump to provider B).
	const delRes = await app.request("/api/providers/prov-m6c-a/models/a-2", {
		method: "DELETE",
		headers: { host: "127.0.0.1:4100" },
	});
	assert.equal(delRes.status, 200);
	assert.equal(rootACalls.at(-1)?.provider, "prov-m6c-a");
	assert.equal(rootACalls.at(-1)?.id, "a-1", "Root stays on the edited provider's remaining model");
	assert.equal(childSetModelCalls.at(-1)?.provider, "prov-m6c-a");
	assert.equal(childSetModelCalls.at(-1)?.id, "a-1", "subagent stays on the edited provider's remaining model");
	assert.equal(dbMod.getSessionById(sesA.id)?.model, "a-1");
	assert.equal(dbMod.getSubagentRunById(childRunId)?.model, "a-1");
	assert.equal(dbMod.getSubagentRunById(childRunId)?.provider, "prov-m6c-a");
	assert.equal(otherSteerCalls.length, 0);

	// Release the blocked child and clean up fake entries.
	releaseChild?.();
	await waitFor(() => dbMod.getSubagentRunById(childRunId)?.status === "completed", 5000, "child settle");
	registryMod.unregisterActiveNode("run_m6c_other_session", "completed");
	(runtime as any).active.delete(sesA.id);
	(runtime as any).active.delete(sesB.id);
});

// ═══════════════════════════════════════════════════════════════════════
// 5. agent-factory fallback never jumps to an unrelated first-listed provider
// ═══════════════════════════════════════════════════════════════════════
function makeModel(provider: string, id: string, extra: Record<string, unknown> = {}) {
	return {
		provider,
		id,
		name: `${provider}/${id}`,
		api: "openai-completions",
		baseUrl: `https://${provider}.example/v1`,
		reasoning: false,
		input: ["text"],
		contextWindow: 128000,
		maxTokens: 4096,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		...extra,
	};
}

function makeFakeRegistry(models: any[], authedKeys: string[]) {
	const authed = new Set(authedKeys);
	return {
		getAll: () => models,
		getAvailable: () => models.filter((m) => authed.has(`${m.provider}/${m.id}`)),
		find: (p: string, id: string) => models.find((m) => m.provider === p && m.id === id),
		hasConfiguredAuth: (m: any) => Boolean(m && authed.has(`${m.provider}/${m.id}`)),
	};
}

async function resolveThroughFactory(registry: any, ws: any, opts: Record<string, unknown>) {
	const captured: any[] = [];
	const factory = new factoryMod.AgentSessionFactory({
		authStorage: {} as any,
		modelRegistry: registry,
		approvalGateway: { createExtensionFactory: () => () => ({}) } as any,
		executionBackend: { createExtensionFactory: () => () => ({}), createBashToolForWorkspace: () => undefined } as any,
		skillRegistry: { createSkillTools: () => [] } as any,
		toolpackManager: { createEnabledTools: () => [] } as any,
		opsGraph: {} as any,
		kbManager: { createKbTools: () => [] } as any,
		browserManager: { createBrowserTools: () => [] } as any,
		mcpManager: {} as any,
		broadcastWorkspaceEvent: () => {},
		engineAdapter: {
			async createSession(o: any) {
				captured.push(o);
				return { raw: { model: o.model }, engineHandle: {} };
			},
		} as any,
	});
	await factory.createSession({
		mode: "subagent",
		workspace: ws,
		sessionId: "ses_factory_m6c",
		subagentRunId: "sub_factory_m6c",
		sessionManager: SessionManager.inMemory(ws.root_dir),
		emit: () => {},
		...opts,
	});
	return captured[0]?.model;
}

test("m6c-5: agent-factory fallback prefers sessionFallbackModel, then the SAME target provider, never the first unrelated provider", async () => {
	const ws = makeWs("fallback");
	// First-listed available provider is "opencode-go" (the classic hijacker), target provider is "relay-x".
	const registry = makeFakeRegistry(
		[
			makeModel("opencode-go", "gpt-5.4"),
			makeModel("opencode-go", "glm-5.3"),
			makeModel("deepseek", "deepseek-reasoner"),
			makeModel("relay-x", "x-old"),
			makeModel("relay-x", "x-alive"),
		],
		["opencode-go/gpt-5.4", "opencode-go/glm-5.3", "deepseek/deepseek-reasoner", "relay-x/x-alive"],
	);
	// (1) requested deleted model + sessionFallbackModel present → session model wins over everything.
	const pickedSession = await resolveThroughFactory(registry, ws, {
		provider: "relay-x",
		modelId: "x-old",
		sessionFallbackModel: { provider: "deepseek", modelId: "deepseek-reasoner" },
	});
	assert.equal(pickedSession?.provider, "deepseek");
	assert.equal(pickedSession?.id, "deepseek-reasoner");

	// (2) no session fallback → SAME target provider's available model, not the first-listed opencode-go.
	const pickedSameProvider = await resolveThroughFactory(registry, ws, {
		provider: "relay-x",
		modelId: "x-old",
		sessionFallbackModel: null,
	});
	assert.equal(pickedSameProvider?.provider, "relay-x");
	assert.equal(pickedSameProvider?.id, "x-alive");

	// (3) session fallback points at an unauthenticated model → ignored, same target provider still wins.
	const pickedUnauthed = await resolveThroughFactory(registry, ws, {
		provider: "relay-x",
		modelId: "x-old",
		sessionFallbackModel: { provider: "relay-x", modelId: "x-old" },
	});
	assert.equal(pickedUnauthed?.provider, "relay-x");
	assert.equal(pickedUnauthed?.id, "x-alive");

	// (4) no target provider info at all → last resort is the first non-local available model.
	const pickedAny = await resolveThroughFactory(registry, ws, {
		provider: "vanished-provider",
		modelId: "gone",
		sessionFallbackModel: null,
	});
	assert.ok(pickedAny, "must still resolve an available model");
	assert.notEqual(pickedAny?.provider, "vanished-provider");
	assert.equal(registry.hasConfiguredAuth(pickedAny), true);
});

// ═══════════════════════════════════════════════════════════════════════
// 6. Root wake storm eradication
// ═══════════════════════════════════════════════════════════════════════
test("m6c-6a: checkStall counts only turnsSinceMeaningful, skips supervising Sub-Roots and routes depth>=2 stalls to the direct parent", () => {
	const ws = makeWs("stall");
	const ses = makeSession(ws.id, { provider: "p", model: "m" });
	const now = Date.now();
	const wakes: Array<{ reason: string; meta: any }> = [];
	const childStalls: Array<{ runId: string; meta: any }> = [];
	const host = {
		wakeRoot: (_ws: string, _sid: string, reason: string, _board: string, meta?: Record<string, unknown>) => {
			wakes.push({ reason, meta });
		},
		isRootIdle: () => true,
		getPatrolConfig: () => ({ enabled: false, intervalMs: 180000 }),
		notifyChildStall: (active: any, meta: Record<string, unknown>) => {
			childStalls.push({ runId: active.runId, meta });
			return true;
		},
	};
	const mgr = new warMod.WarBoardManager(host as any);
	const ids = [
		"run_m6c_stall_recent",
		"run_m6c_stall_real",
		"run_m6c_stall_leaf",
		"run_m6c_subroot",
		"run_m6c_subleaf",
		"run_m6c_stall_orphan",
	];
	try {
		// 12 turns total but only 2 turns since the last Fact at turn 10 → NOT stalled.
		registryMod.registerActiveNode(
			makeHandle("run_m6c_stall_recent", {
				parentSessionId: ses.id,
				workspaceId: ws.id,
				turns: 12,
				turnsSinceMeaningful: 2,
				lastMeaningfulAt: now - 500,
				lastFactAt: now - 500,
			}),
		);
		// Sub-Root supervising a live direct child → never stalled; the child itself has 0 turns since meaningful.
		registryMod.registerActiveNode(
			makeHandle("run_m6c_subroot", {
				parentSessionId: ses.id,
				workspaceId: ws.id,
				depth: 1,
				turns: 20,
				turnsSinceMeaningful: 20,
				lastMeaningfulAt: now,
			}),
		);
		registryMod.registerActiveNode(
			makeHandle("run_m6c_subleaf", {
				parentSessionId: ses.id,
				workspaceId: ws.id,
				depth: 2,
				parentRunId: "run_m6c_subroot",
				turns: 1,
				turnsSinceMeaningful: 0,
				lastMeaningfulAt: now,
			}),
		);
		assert.equal(mgr.checkStall(now), 0, "recent-meaningful + supervising Sub-Root must produce zero stall wakes");
		assert.equal(wakes.length, 0);
		assert.equal(childStalls.length, 0);

		// 8 consecutive turns without any Fact / sub-branch / report → exactly one stall wake.
		registryMod.registerActiveNode(
			makeHandle("run_m6c_stall_real", {
				parentSessionId: ses.id,
				workspaceId: ws.id,
				depth: 1,
				turns: 8,
				turnsSinceMeaningful: 8,
				lastMeaningfulAt: now,
			}),
		);
		assert.equal(mgr.checkStall(now), 1);
		assert.equal(wakes.length, 1);
		assert.equal(wakes[0].reason, "stall");
		assert.equal(wakes[0].meta.runId, "run_m6c_stall_real");
		assert.equal(mgr.checkStall(now + 1000), 0, "5-minute per-node stall cooldown suppresses repeats");

		// depth=2 leaf → routed to its DIRECT parent (not Root).
		registryMod.registerActiveNode(
			makeHandle("run_m6c_stall_leaf", {
				parentSessionId: ses.id,
				workspaceId: ws.id,
				depth: 2,
				parentRunId: "run_m6c_parent_alive",
				turns: 8,
				turnsSinceMeaningful: 8,
				lastMeaningfulAt: now,
			}),
		);
		assert.equal(mgr.checkStall(now + 1000), 1);
		assert.equal(childStalls.length, 1);
		assert.equal(childStalls[0].runId, "run_m6c_stall_leaf");
		assert.equal(wakes.length, 1, "depth>=2 stall routed to the direct parent must NOT wake Root");

		// Clear the earlier active nodes so the dead-parent fallback check isolates a single orphan leaf.
		for (const id of ["run_m6c_stall_recent", "run_m6c_stall_real", "run_m6c_stall_leaf", "run_m6c_subroot", "run_m6c_subleaf"]) {
			registryMod.unregisterActiveNode(id, "completed");
		}
		// Dead direct parent (notifyChildStall returns false) → Root fallback wake.
		const deadWakes: string[] = [];
		const mgrDead = new warMod.WarBoardManager({
			wakeRoot: (_ws: string, _sid: string, reason: string, _board: string, meta?: Record<string, unknown>) => {
				deadWakes.push(`${reason}:${String(meta?.runId ?? "")}`);
			},
			isRootIdle: () => true,
			getPatrolConfig: () => ({ enabled: false, intervalMs: 180000 }),
			notifyChildStall: () => false,
		} as any);
		registryMod.registerActiveNode(
			makeHandle("run_m6c_stall_orphan", {
				parentSessionId: ses.id,
				workspaceId: ws.id,
				depth: 2,
				parentRunId: "run_m6c_dead_parent",
				turns: 8,
				turnsSinceMeaningful: 8,
				lastMeaningfulAt: now,
			}),
		);
		assert.equal(mgrDead.checkStall(now), 1);
		assert.deepEqual(deadWakes, ["stall:run_m6c_stall_orphan"]);
	} finally {
		for (const id of ids) registryMod.unregisterActiveNode(id, "completed");
	}
});

test("m6c-6b: send_message stops grandchild over-notify and depth=1 double-wake; reports reset the parent stall counter", async () => {
	const ws = makeWs("sendmsg");
	const ses = makeSession(ws.id, { provider: "p", model: "m" });
	const rootScope = `scope_root_${ws.id.slice(0, 8)}`;
	const parentNode = dbMod.upsertOpsNode({
		id: "agent_m6c_msg_parent",
		workspace_id: ws.id,
		session_id: ses.id,
		node_type: "agent",
		label: "parent",
		status: "running",
		scope_id: rootScope,
		meta: { branch: true, depth: 1 },
	});
	const childNode2 = dbMod.upsertOpsNode({
		id: "agent_m6c_msg_child2",
		workspace_id: ws.id,
		session_id: ses.id,
		node_type: "agent",
		label: "grandchild",
		status: "running",
		scope_id: rootScope,
		meta: { branch: true, depth: 2 },
	});
	const childNode1 = dbMod.upsertOpsNode({
		id: "agent_m6c_msg_child1",
		workspace_id: ws.id,
		session_id: ses.id,
		node_type: "agent",
		label: "depth1-child",
		status: "running",
		scope_id: rootScope,
		meta: { branch: true, depth: 1 },
	});
	const parentRun = dbMod.insertSubagentRun({
		id: "run_m6c_msg_parent",
		workspace_id: ws.id,
		parent_session_id: ses.id,
		depth: 1,
		role: "sub-root",
		task: "parent",
		branch_node_id: parentNode.id,
		spawn_mode: "spawn",
	});
	const grandChildRun = dbMod.insertSubagentRun({
		id: "run_m6c_msg_child2",
		workspace_id: ws.id,
		parent_session_id: ses.id,
		parent_run_id: parentRun.id,
		depth: 2,
		role: "leaf",
		task: "grandchild",
		branch_node_id: childNode2.id,
		spawn_mode: "spawn",
	});
	const child1Run = dbMod.insertSubagentRun({
		id: "run_m6c_msg_child1",
		workspace_id: ws.id,
		parent_session_id: ses.id,
		depth: 1,
		role: "leaf-root-child",
		task: "depth1",
		branch_node_id: childNode1.id,
		spawn_mode: "spawn",
	});
	const deadParentRun = dbMod.insertSubagentRun({
		id: "run_m6c_msg_dead_parent",
		workspace_id: ws.id,
		parent_session_id: ses.id,
		depth: 1,
		role: "dead-parent",
		task: "dead",
		spawn_mode: "spawn",
	});
	dbMod.updateSubagentRun(deadParentRun.id, { status: "failed", ended_at: Date.now() });
	const orphanChildRun = dbMod.insertSubagentRun({
		id: "run_m6c_msg_orphan_child",
		workspace_id: ws.id,
		parent_session_id: ses.id,
		parent_run_id: deadParentRun.id,
		depth: 2,
		role: "orphan-leaf",
		task: "orphan",
		spawn_mode: "spawn",
	});

	const steered: string[] = [];
	registryMod.registerActiveNode(
		makeHandle(parentRun.id, {
			parentSessionId: ses.id,
			workspaceId: ws.id,
			parentRunId: null,
			depth: 1,
			nodeId: parentNode.id,
			turnsSinceMeaningful: 4,
			steer: async (m: string) => {
				steered.push(m);
			},
		}),
	);
	const wakeCalls: Array<{ sid: string; msg: string }> = [];
	const agentMessageCalls: Array<{ fromRunId: string; message: string }> = [];
	const events: unknown[] = [];
	const deps = makeDeps(ws.id, ses.id, events, {
		wakeSession: async (sid: string, msg: string) => {
			wakeCalls.push({ sid, msg });
		},
		onAgentMessage: (fromRunId: string, message: string) => {
			agentMessageCalls.push({ fromRunId, message });
		},
	});
	parentWakeMod.resetParentWakes();
	try {
		// depth=2 → depth=1 ordinary progress report: steer direct parent only, zero Root notify.
		const normal = await controlsMod.sendMessageToAgent(deps as never, {
			agent_id: parentRun.id,
			message: "普通进度：仍在验证第二个假设",
			from_run_id: grandChildRun.id,
		});
		assert.equal(normal.ok, true, normal.error);
		assert.equal(normal.mode, "parent");
		assert.deepEqual(steered, ["普通进度：仍在验证第二个假设"]);
		assert.equal(agentMessageCalls.length, 0, "ordinary grandchild report must NOT carbon-copy Root");
		assert.equal(wakeCalls.length, 0);
		assert.equal(registryMod.getActiveNode(parentRun.id)?.turnsSinceMeaningful, 0, "parent stall counter resets on child report");

		// [HELP] is the only grandchild message that is carbon-copied to Root.
		const help = await controlsMod.sendMessageToAgent(deps as never, {
			agent_id: parentRun.id,
			message: "[HELP] 需要父节点支援解析器",
			from_run_id: grandChildRun.id,
		});
		assert.equal(help.ok, true, help.error);
		assert.equal(agentMessageCalls.length, 1);
		assert.equal(agentMessageCalls[0].fromRunId, grandChildRun.id);
		assert.match(agentMessageCalls[0].message, /\[HELP\]/);

		// depth=1 → Root: delivered by wakeSession exactly once, NEVER double-woken via onAgentMessage.
		const toRoot = await controlsMod.sendMessageToAgent(deps as never, {
			agent_id: ses.id,
			message: "Root: depth1 worker finished",
			from_run_id: child1Run.id,
		});
		assert.equal(toRoot.ok, true, toRoot.error);
		assert.equal(wakeCalls.length, 1, "Root must be woken exactly once via wakeSession");
		assert.equal(wakeCalls[0].sid, ses.id);
		assert.equal(agentMessageCalls.length, 1, "wakeSession delivery must not additionally trigger onAgentMessage");
		assert.ok(
			events.some((e: any) => e?.type === "agent_message" && e?.fromRunId === child1Run.id),
			"frontend is still notified with an agent_message event",
		);

		// Dead direct parent → Root fallback wake, still single wake (no onAgentMessage).
		const orphan = await controlsMod.sendMessageToAgent(deps as never, {
			agent_id: deadParentRun.id,
			message: "orphan report after parent died",
			from_run_id: orphanChildRun.id,
		});
		assert.equal(orphan.ok, true, orphan.error);
		assert.equal(wakeCalls.length, 2, "dead parent falls back to a single Root wakeSession");
		assert.equal(agentMessageCalls.length, 1, "fallback Root wake must not double-notify via onAgentMessage");

		// Downward depth=1 parent → depth=2 child command must NEVER wake Root via onAgentMessage.
		const childSteered: string[] = [];
		registryMod.registerActiveNode(
			makeHandle(grandChildRun.id, {
				parentSessionId: ses.id,
				workspaceId: ws.id,
				parentRunId: parentRun.id,
				depth: 2,
				nodeId: childNode2.id,
				steer: async (m: string) => {
					childSteered.push(m);
				},
			}),
		);
		const downward = await controlsMod.sendMessageToAgent(deps as never, {
			agent_id: grandChildRun.id,
			message: "子总控指令：继续验证第二个偏移",
			from_run_id: parentRun.id,
		});
		assert.equal(downward.ok, true, downward.error);
		assert.equal(downward.mode, "steered");
		assert.deepEqual(childSteered, ["子总控指令：继续验证第二个偏移"]);
		assert.equal(agentMessageCalls.length, 1, "downward parent->child command must not notify Root");
	} finally {
		registryMod.unregisterActiveNode(grandChildRun.id, "completed");
		registryMod.unregisterActiveNode(parentRun.id, "completed");
		parentWakeMod.resetParentWakes();
	}
});

test("m6c-6c: SessionRuntime coalesces non-urgent Root wakes behind the cooldown, dedupes deferred_result within 60s and resets patrol.lastWakeAt", async () => {
	const { SessionRuntimeManager } = await import("../server/session-runtime.ts");
	const rt = new SessionRuntimeManager();
	try {
		const ws = makeWs("wakecooldown");
		const session = rt.createSessionRecord(ws, "m6c-wake-session", "worker");
		dbMod.updateSession(session.id, { autonomous_patrol: 1, patrol_interval_ms: 60_000 });
		const prompts: string[] = [];
		const fakeEntry: any = {
			sessionId: session.id,
			workspaceId: ws.id,
			agentSession: {
				isStreaming: false,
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
		(rt as any).active.set(session.id, fakeEntry);
		(rt as any).lastHumanPromptAt.set(session.id, 0);
		// Short cooldown for the test (default is 30_000ms).
		rt.rootNonUrgentWakeCooldownMs = 160;
		rt.warBoard.configurePatrolSession(session.id, true, 60_000, 1_000);

		const run = dbMod.insertSubagentRun({
			workspace_id: ws.id,
			parent_session_id: session.id,
			role: "fact-worker",
			task: "produce high value facts",
			spawn_mode: "spawn",
		});

		// Real board commits (DB + broadcast) so the lazily rendered War Board snapshot reflects every fact.
		const commitFact = (title: string) =>
			boardMod.commitBoardFact({
				workspaceId: ws.id,
				sessionId: session.id,
				runId: run.id,
				kind: "flag",
				title,
				description: `${title} evidence`,
				flagStatus: "submitted",
				broadcast: (ev: unknown) => rt.broadcastWorkspaceEvent(ws.id, ev),
			});

		// First non-urgent wake: no prior Root activity → delivered immediately.
		commitFact("FACT_1");
		await waitFor(() => prompts.length === 1, 2000, "first non-urgent wake");
		assert.match(prompts[0], /Root War Board wake · high_value_fact/);
		assert.match(prompts[0], /flags_submitted=1/);
		const activityAt = (rt as any).lastRootActivityAt.get(session.id) as number;
		assert.ok(activityAt > 0, "lastRootActivityAt must be recorded after delivering a Root wake");
		const patrolState = rt.warBoard.getTrackState(session.id);
		assert.ok(patrolState.lastPatrolWakeAt >= activityAt, "patrol.lastWakeAt must be reset to the Root activity time");
		// Patrol would fire at +5s if lastWakeAt were stale (1_000), but must stay silent after the reset.
		const patrolWoke = rt.warBoard.patrolTick(session.id, Date.now() + 5_000);
		assert.equal(patrolWoke, false, "patrol must not re-wake the Root right after it handled a wake");
		assert.equal(prompts.length, 1);

		// Two more non-urgent wakes inside the cooldown window → merged into ONE pending slot, zero extra prompts yet.
		commitFact("FACT_2");
		commitFact("FACT_3");
		await new Promise((resolve) => setTimeout(resolve, 40));
		assert.equal(prompts.length, 1, "non-urgent wakes inside the cooldown must not prompt the Root immediately");
		assert.equal((rt as any).pendingRootWakes.get(session.id)?.reason, "high_value_fact");

		// After the cooldown expires, the single-flight timer flushes exactly one merged wake (latest snapshot).
		await waitFor(() => prompts.length === 2, 3000, "coalesced wake after cooldown");
		assert.match(prompts[1], /Root War Board wake · high_value_fact/);
		assert.match(prompts[1], /flags_submitted=3/, "lazy snapshot at delivery time includes every committed fact");
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.equal(prompts.length, 2, "coalesced non-urgent wakes must collapse into exactly one Root wake");

		// <deferred_result> for the same runId supersedes a queued non-urgent wake inside the 60s window.
		rt.rootNonUrgentWakeCooldownMs = 600; // widen so FACT_4 is still inside the cooldown window
		commitFact("FACT_4");
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(prompts.length, 2, "FACT_4 queued behind the cooldown");
		assert.equal((rt as any).pendingRootWakes.has(session.id), true);
		const task = rt.deferredCoordinator.createTask({
			workspaceId: ws.id,
			parentSessionId: session.id,
			kind: "subagent",
			label: `fact-worker (${run.id})`,
		});
		await rt.deferredCoordinator.completeTask(task.id, "worker finished with report");
		// Drop the 800ms coalesce debounce and deliver now (idle notification path).
		for (const timer of (rt.deferredCoordinator as any).coalesceTimers.values()) clearTimeout(timer);
		(rt.deferredCoordinator as any).coalesceTimers.clear();
		rt.deferredCoordinator.notifySessionIdle(session.id);
		await waitFor(() => prompts.length === 3, 3000, "deferred_result delivery");
		assert.match(prompts[2], /<deferred_result/);
		assert.ok(prompts[2].includes(`(${run.id})`), "deferred result carries the runId label");
		assert.equal((rt as any).pendingRootWakes.has(session.id), false, "queued non-urgent wake for the same runId is cleared");
		await new Promise((resolve) => setTimeout(resolve, 700));
		assert.equal(prompts.length, 3, "superseded war-board wake must never fire after the deferred_result");
	} finally {
		await rt.shutdown().catch(() => {});
	}
});

// ═══════════════════════════════════════════════════════════════════════
// 7. MCP OAuth revocation stop-loss + transient failure cooldown
// ═══════════════════════════════════════════════════════════════════════
test("m6c-7: revoked refresh token family stops after ONE POST, clears tokens, and transient failures enter a 15s cooldown", async () => {
	const ws = makeWs("oauth");
	const server = dbMod.insertMcpServer({
		workspace_id: ws.id,
		name: "m6c-oauth-fixture",
		transport: "http",
		url: "https://mcp-m6c.example/mcp",
		enabled: true,
	});
	const setRecord = (rec: Record<string, unknown>) => dbMod.updateMcpServerOAuth(server.id, JSON.stringify(rec));
	setRecord({
		accessToken: "old-access-token",
		refreshToken: "rt-single-use-replayed",
		expiresAt: Date.now() - 10_000,
		obtainedAt: Date.now() - 3_600_000,
		tokenEndpoint: "https://auth-m6c.example/token",
		clientId: "client-m6c",
		clientSecret: "secret-m6c",
		requiresOAuth: false,
	});
	const flow: any = { pendingOAuth: new Map(), refreshInFlight: new Map(), refreshCooldownUntil: new Map() };
	let replayPosts = 0;
	const replayFetch = (async (_url: string, _init?: any) => {
		replayPosts += 1;
		return new Response(
			JSON.stringify({
				// Deliberately NOT an auth-terminal oauthError code: the terminal signal is in error_description.
				error: "invalid_request",
				error_description: "refresh token replay detected; the complete token family was revoked",
			}),
			{ status: 400, headers: { "content-type": "application/json" } },
		);
	}) as unknown as typeof globalThis.fetch;

	assert.equal(oauthFlowMod.isTerminalRefreshError({ status: 400, oauthError: "invalid_request", message: "refresh token replay detected; the complete token family was revoked" }), true);
	const first = await oauthFlowMod.refreshOAuthAccessToken(flow, server.id, replayFetch);
	assert.equal(first, null);
	assert.equal(replayPosts, 1, "terminal revocation must issue exactly ONE POST (no retry loop)");
	const cleared = JSON.parse(dbMod.getMcpServerById(server.id)!.oauth_json);
	assert.equal(cleared.accessToken, undefined, "accessToken must be cleared");
	assert.equal(cleared.refreshToken, undefined, "refreshToken must be cleared");
	assert.equal(cleared.expiresAt, null, "expiresAt must be cleared");
	assert.equal(cleared.requiresOAuth, true, "requiresOAuth must be persisted");
	// Second call: nothing left to refresh → null without any HTTP request.
	const second = await oauthFlowMod.refreshOAuthAccessToken(flow, server.id, replayFetch);
	assert.equal(second, null);
	assert.equal(replayPosts, 1, "second call must not hit /token again");

	// Refresh-token POST never retries on transport errors (would trip server-side replay protection).
	let netCalls = 0;
	const netFetch = (async () => {
		netCalls += 1;
		throw new Error("ECONNRESET");
	}) as unknown as typeof globalThis.fetch;
	await assert.rejects(() =>
		oauthClientMod.refreshMcpOAuthToken({
			tokenEndpoint: "https://auth-m6c.example/token",
			refreshToken: "rt-single-use",
			clientId: "client-m6c",
			fetchImpl: netFetch,
		}),
	);
	assert.equal(netCalls, 1, "refreshMcpOAuthToken must use noRetry:true (single POST even on transport error)");

	// Transient 503 → 15s cooldown, no immediate hammering.
	const transientServer = dbMod.insertMcpServer({
		workspace_id: ws.id,
		name: "m6c-oauth-transient",
		transport: "http",
		url: "https://mcp-m6c-2.example/mcp",
		enabled: true,
	});
	dbMod.updateMcpServerOAuth(
		transientServer.id,
		JSON.stringify({
			accessToken: "access-transient",
			refreshToken: "rt-transient",
			expiresAt: Date.now() - 10_000,
			obtainedAt: Date.now() - 3_600_000,
			tokenEndpoint: "https://auth-m6c.example/token",
			clientId: "client-m6c",
			requiresOAuth: false,
		}),
	);
	let transientPosts = 0;
	const transientFetch = (async () => {
		transientPosts += 1;
		return new Response("upstream unavailable", { status: 503 });
	}) as unknown as typeof globalThis.fetch;
	const before = Date.now();
	const t1 = await oauthFlowMod.refreshOAuthAccessToken(flow, transientServer.id, transientFetch);
	assert.equal(t1, null);
	assert.equal(transientPosts, 1);
	const cooldownUntil = flow.refreshCooldownUntil.get(transientServer.id) as number;
	assert.ok(cooldownUntil >= before + oauthFlowMod.OAUTH_REFRESH_FAILURE_COOLDOWN_MS - 50, "15s cooldown must be armed");
	const t2 = await oauthFlowMod.refreshOAuthAccessToken(flow, transientServer.id, transientFetch);
	assert.equal(t2, null);
	assert.equal(transientPosts, 1, "cooldown window must block immediate re-hammering of /token");
	const transientRecord = JSON.parse(dbMod.getMcpServerById(transientServer.id)!.oauth_json);
	assert.equal(transientRecord.refreshToken, "rt-transient", "transient failures keep the refresh token");
	assert.equal(transientRecord.requiresOAuth, false);
});

// ═══════════════════════════════════════════════════════════════════════
// 8. Canvas Root anchor + prompt dual-repo byte identity
// ═══════════════════════════════════════════════════════════════════════
test("m6c-8: message edges and root facts anchor on root_agent_<sid>; both prompt repositories are byte-identical", async () => {
	const ws = makeWs("anchor");
	const ses = makeSession(ws.id, { provider: "p", model: "m" });
	const rootScope = `scope_root_${ws.id.slice(0, 8)}`;
	const rootAgentId = `root_agent_${ses.id}`;
	const childNode = dbMod.upsertOpsNode({
		id: "agent_m6c_anchor_child",
		workspace_id: ws.id,
		session_id: ses.id,
		node_type: "agent",
		label: "anchor-child",
		status: "running",
		scope_id: rootScope,
		meta: { branch: true, depth: 1 },
	});
	const childRun = dbMod.insertSubagentRun({
		id: "run_m6c_anchor_child",
		workspace_id: ws.id,
		parent_session_id: ses.id,
		depth: 1,
		role: "anchor-worker",
		task: "anchor",
		branch_node_id: childNode.id,
		spawn_mode: "spawn",
	});
	const wakeCalls: string[] = [];
	const events: unknown[] = [];
	const deps = makeDeps(ws.id, ses.id, events, {
		wakeSession: async (sid: string, msg: string) => {
			wakeCalls.push(`${sid}:${msg}`);
		},
	});

	// Root circle does not exist yet; depth=1 child → Root send_message must materialize + anchor on it.
	assert.equal(dbMod.getOpsNodeById(rootAgentId), undefined);
	const toRoot = await controlsMod.sendMessageToAgent(deps as never, {
		agent_id: ses.id,
		message: "child reports to Root",
		from_run_id: childRun.id,
	});
	assert.equal(toRoot.ok, true, toRoot.error);
	assert.equal(wakeCalls.length, 1);
	const rootAgentNode = dbMod.getOpsNodeById(rootAgentId);
	assert.ok(rootAgentNode, "root_agent_<sid> must be materialized idempotently");
	assert.equal(rootAgentNode!.node_type, "agent");
	assert.equal(rootAgentNode!.label, "Root");
	const childToRootEdges = dbMod
		.listOpsEdgesByWorkspace(ws.id)
		.filter((e) => e.relation === "message" && e.source_id === childNode.id && e.target_id === rootAgentId);
	assert.equal(childToRootEdges.length, 1, "message edge must target root_agent_<sid>");
	const scopeRootEdges = dbMod
		.listOpsEdgesByWorkspace(ws.id)
		.filter((e) => e.relation === "message" && e.target_id === rootScope);
	assert.equal(scopeRootEdges.length, 0, "message edges must never dangle on the hidden scope_root");

	// Root → child send_message (live child) must use the same Root anchor as source.
	const steered: string[] = [];
	registryMod.registerActiveNode(
		makeHandle(childRun.id, {
			parentSessionId: ses.id,
			workspaceId: ws.id,
			parentRunId: null,
			depth: 1,
			nodeId: childNode.id,
			steer: async (m: string) => {
				steered.push(m);
			},
		}),
	);
	try {
		const fromRoot = await controlsMod.sendMessageToAgent(deps as never, {
			agent_id: childRun.id,
			message: "Root instructs child",
		});
		assert.equal(fromRoot.ok, true, fromRoot.error);
		assert.deepEqual(steered, ["Root instructs child"]);
		const rootToChildEdges = dbMod
			.listOpsEdgesByWorkspace(ws.id)
			.filter((e) => e.relation === "message" && e.source_id === rootAgentId && e.target_id === childNode.id);
		assert.equal(rootToChildEdges.length, 1, "Root -> child message edge must start at root_agent_<sid>");
	} finally {
		registryMod.unregisterActiveNode(childRun.id, "completed");
	}

	// Root-authored fact (runId null) anchors on the existing root_agent_<sid>, not scope_root.
	const fact = boardMod.commitBoardFact({
		workspaceId: ws.id,
		sessionId: ses.id,
		runId: null,
		kind: "cred",
		title: "ROOT_FACT_ANCHOR",
		description: "root-authored fact",
	});
	const factIncoming = dbMod.listOpsEdgesByWorkspace(ws.id).filter((e) => e.target_id === fact.nodeId);
	assert.equal(factIncoming.length, 1);
	assert.equal(factIncoming[0].source_id, rootAgentId, "root fact must anchor on root_agent_<sid>");
	assert.equal(JSON.parse(factIncoming[0].meta_json).edgeKind, "causal");

	// Prompt discipline: bundled prompts carry the new rules; when an external sibling sec-arsenal exists, both stay byte-identical.
	const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
	const siblingArsenal = path.resolve(REPO_ROOT, "..", "sec-arsenal");
	for (const name of ["root-commander.md", "tree-node.md"]) {
		const left = path.join(REPO_ROOT, "sec-arsenal", "prompts", name);
		const right = path.join(siblingArsenal, "prompts", name);
		assert.ok(fs.existsSync(left), `${left} must exist`);
		if (fs.existsSync(right)) {
			assert.equal(sha(left), sha(right), `${name} must be byte-identical across both prompt repositories`);
		}
	}
	const rootPrompt = fs.readFileSync(path.join(REPO_ROOT, "sec-arsenal", "prompts", "root-commander.md"), "utf8");
	assert.ok(rootPrompt.includes("cd .secdeck/runs/"), "root prompt forbids debugging child runs by hand");
	assert.ok(rootPrompt.includes("宿主工作台源码"), "root prompt forbids reading host workbench source");
	assert.ok(rootPrompt.includes("只抽检有新变化或异常的节点"), "root prompt forbids mechanical polling of healthy nodes");
	assert.ok(rootPrompt.includes("冷唤醒原战区节点续跑"), "root prompt prefers cold-waking failed zones over spawning R2/R3/R4");
	const treePrompt = fs.readFileSync(path.join(REPO_ROOT, "sec-arsenal", "prompts", "tree-node.md"), "utf8");
	assert.ok(treePrompt.includes("list_agents") && treePrompt.includes("peek_agent"), "tree prompt requires checking the original node first");
	assert.ok(treePrompt.includes("严禁重复派同一道题"), "tree prompt forbids duplicate same-task dispatch");
});
