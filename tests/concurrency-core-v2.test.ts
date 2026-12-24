// Route A (Concurrency Core v2) unit & integration tests:
// - Zero circular imports regression guard across server/**/*.ts
// - Provider-aware RunScheduler (multi-provider parallelism, priority, abort, 429 cooldown isolation, budget guard)
// - Multiplexed WorkspaceEventBus (monotonic seq, sinceSeq replay, overflow fallback, ops_graph_delta)
// - Client applyOpsGraphDelta pure O(1) graph patcher & stats recalculation
// - Per-run isolated scratch directories & BrowserManager multi-context keying
// - Durable workflow spec_json persistence & lossless reconstructWorkflowResumeSpec
// - AgentEngineAdapter wiring & /api/runtime/scheduler routes
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-v2-test-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const arsenalDir = path.join(tmpRoot, "arsenal");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(piDir, { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "skills"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "kb"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "packs"), { recursive: true });

process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.HOST = "127.0.0.1";
process.env.PORT = "0";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

const schedulerMod = await import("../server/runtime/run-scheduler.ts");
const eventBusMod = await import("../server/runtime/event-bus.ts");
const browserMod = await import("../server/browser-manager.ts");
const wsMgrMod = await import("../server/workspace-manager.ts");
const workflowMod = await import("../server/workflow-engine.ts");
const dbMod = await import("../server/db.ts");
const indexMod = await import("../server/index.ts");
const deltaMod = await import("../client/src/stores/ops-delta.ts");

const { app, runtime } = indexMod;

after(async () => {
	await runtime.shutdown();
	dbMod.closeDatabase();
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* ignore cleanup race */
	}
});

// ── 1. Zero circular dependencies guard ──

test("architecture guard: server/**/*.ts has zero circular import cycles", () => {
	const serverRoot = path.join(REPO_ROOT, "server");
	const files: string[] = [];
	const walk = (dir: string) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.name.endsWith(".ts")) files.push(full);
		}
	};
	walk(serverRoot);
	const fileSet = new Set(files);
	const adj = new Map<string, string[]>();
	for (const f of files) {
		const src = fs.readFileSync(f, "utf8");
		const dir = path.dirname(f);
		const deps = new Set<string>();
		for (const m of src.matchAll(/from\s+"(\.[^"]+)"/g)) {
			const resolved = path.resolve(dir, m[1].replace(/\.js$/, ".ts"));
			if (fileSet.has(resolved)) deps.add(resolved);
		}
		adj.set(f, Array.from(deps));
	}
	const visited = new Set<string>();
	const stack: string[] = [];
	const cycles: string[] = [];
	const dfs = (u: string) => {
		visited.add(u);
		stack.push(u);
		for (const v of adj.get(u) ?? []) {
			const idx = stack.indexOf(v);
			if (idx >= 0) {
				cycles.push(
					stack
						.slice(idx)
						.concat(v)
						.map((p) => path.relative(serverRoot, p))
						.join(" -> "),
				);
			} else if (!visited.has(v)) {
				dfs(v);
			}
		}
		stack.pop();
	};
	for (const f of files) {
		if (!visited.has(f)) dfs(f);
	}
	assert.deepEqual(cycles, [], `Unexpected circular dependencies: ${cycles.join("; ")}`);
});

// ── 2. Provider-aware RunScheduler ──

test("RunScheduler: enforces per-provider cap while allowing cross-provider parallelism & priority order", async () => {
	const sched = new schedulerMod.RunScheduler({
		maxGlobalConcurrent: 6,
		defaultPerProviderConcurrent: 2,
		maxPerWorkspaceConcurrent: 6,
	});
	try {
		const activeByProv: Record<string, number> = { deepseek: 0, anthropic: 0 };
		let maxDeepseek = 0;
		let maxTotal = 0;
		let curTotal = 0;
		const dispatchOrder: string[] = [];

		const runJob = (id: string, provider: string, priority: number, delayMs: number) =>
			sched.run({ runId: id, workspaceId: "ws_1", provider, priority }, async () => {
				dispatchOrder.push(id);
				activeByProv[provider] = (activeByProv[provider] || 0) + 1;
				curTotal += 1;
				maxDeepseek = Math.max(maxDeepseek, activeByProv.deepseek);
				maxTotal = Math.max(maxTotal, curTotal);
				await new Promise((r) => setTimeout(r, delayMs));
				activeByProv[provider] -= 1;
				curTotal -= 1;
				return id;
			});

		// Launch 2 deepseek + 2 anthropic (4 parallel immediately) + 2 queued deepseek with different priorities
		const p1 = runJob("ds_1", "deepseek", 10, 60);
		const p2 = runJob("ds_2", "deepseek", 10, 60);
		const p3 = runJob("an_1", "anthropic", 10, 60);
		const p4 = runJob("an_2", "anthropic", 10, 60);
		const pLow = runJob("ds_low", "deepseek", 1, 10);
		const pHigh = runJob("ds_high", "deepseek", 50, 10);

		const results = await Promise.all([p1, p2, p3, p4, pLow, pHigh]);
		assert.equal(results.length, 6);
		assert.equal(maxDeepseek, 2, "per-provider cap must hold deepseek at <= 2");
		assert.equal(maxTotal, 4, "cross-provider jobs must run in parallel up to 4");
		assert.ok(
			dispatchOrder.indexOf("ds_high") < dispatchOrder.indexOf("ds_low"),
			`higher priority task should dispatch first: ${dispatchOrder.join(",")}`,
		);
	} finally {
		sched.shutdown();
	}
});

test("RunScheduler: isolates 429 cooldown per provider, handles queued AbortSignal, and enforces workspace budget", async () => {
	const sched = new schedulerMod.RunScheduler({
		maxGlobalConcurrent: 4,
		defaultPerProviderConcurrent: 1,
		maxPerWorkspaceConcurrent: 4,
	});
	try {
		// 1. Cooldown on deepseek does NOT block anthropic
		sched.reportRateLimit("deepseek", 500);
		const start = Date.now();
		const anResult = await sched.run({ workspaceId: "ws_cd", provider: "anthropic" }, async () => "ok-anthropic");
		assert.equal(anResult, "ok-anthropic");
		assert.ok(Date.now() - start < 250, "unrelated provider must not wait for deepseek cooldown");

		// 2. Queued abort cleans up without deadlocking
		const ac = new AbortController();
		const release = await sched.acquire({ workspaceId: "ws_cd", provider: "openai" });
		const queuedPromise = sched.acquire({ workspaceId: "ws_cd", provider: "openai", signal: ac.signal });
		ac.abort();
		await assert.rejects(queuedPromise, /aborted/i);
		release();
		assert.equal(sched.getSnapshot().queuedCount, 0);

		// 3. Token budget guard
		sched.setWorkspaceBudget("ws_budget", { maxTokens: 5000 });
		sched.recordUsage("ws_budget", { inputTokens: 3000, outputTokens: 2500 });
		await assert.rejects(
			sched.run({ workspaceId: "ws_budget", provider: "openai" }, async () => "should-not-run"),
			(err: unknown) => err instanceof schedulerMod.BudgetExceededError,
		);
	} finally {
		sched.shutdown();
	}
});

// ── 3. WorkspaceEventBus & Client O(1) OpsGraph Delta Patcher ──

test("WorkspaceEventBus: monotonic seq, sinceSeq incremental replay, and overflow fallback", () => {
	const bus = new eventBusMod.WorkspaceEventBus(16);
	const received: Array<Record<string, unknown>> = [];
	const unsub = bus.subscribeWorkspace("ws_bus", (ev) => received.push(ev));

	const e1 = bus.publish("ws_bus", { type: "ping", n: 1 });
	const e2 = bus.publishOpsDelta("ws_bus", { phase: "exploitation" });
	assert.equal(e1.seq, 1);
	assert.equal(e2.seq, 2);
	assert.equal(received.length, 2);
	assert.equal(received[1].type, "ops_graph_delta");
	assert.equal(received[1]._seq, 2);

	const missed = bus.getEventsSince("ws_bus", 1);
	assert.ok(Array.isArray(missed) && missed.length === 1 && missed[0].seq === 2);

	// Overflow ring buffer beyond 16 items -> sinceSeq=1 must return null (triggers full snapshot resync)
	for (let i = 0; i < 20; i++) {
		bus.publish("ws_bus", { type: "tick", i });
	}
	assert.equal(bus.getEventsSince("ws_bus", 1), null);
	const recent = bus.getEventsSince("ws_bus", bus.getLatestSeq("ws_bus") - 2);
	assert.ok(Array.isArray(recent) && recent.length === 2);
	unsub();
});

test("applyOpsGraphDelta: patches nodes, edges, capabilities, frontier, phase & recomputes stats", () => {
	const base = {
		scope: {
			enabled: true,
			strictMode: true,
			allowedDomains: ["localhost"],
			allowedIPs: ["127.0.0.1"],
			blockedTargets: [],
			ignoredHostTokens: [],
			seedTargets: [],
			notes: "",
		},
		currentPhase: "recon" as const,
		nodes: [
			{
				id: "n1",
				workspace_id: "ws1",
				node_type: "asset" as const,
				subtype: "web",
				label: "API",
				status: "covered",
				severity: null,
				priority: null,
				summary: "",
				body_md: "",
				meta_json: "{}",
				created_at: 1,
				updated_at: 1,
				human_verdict: "unreviewed" as const,
			},
			{
				id: "n2",
				workspace_id: "ws1",
				node_type: "finding" as const,
				subtype: "sqli",
				label: "SQLi",
				status: "hypothesis",
				severity: "high",
				priority: "p1",
				summary: "",
				body_md: "",
				meta_json: "{}",
				created_at: 2,
				updated_at: 2,
				human_verdict: "unreviewed" as const,
			},
		],
		edges: [
			{
				id: "e1",
				workspace_id: "ws1",
				source_id: "n1",
				target_id: "n2",
				relation: "leads_to",
				label: "",
				created_at: 1,
			},
		],
		stats: {
			assetsTotal: 1,
			assetsCovered: 1,
			intentsOpen: 0,
			stepsTotal: 0,
			findingsConfirmed: 0,
			findingsHypothesis: 1,
			reportsTotal: 0,
		},
		capabilities: [],
		frontier: [],
	};

	const afterVerdict = deltaMod.applyOpsGraphDelta(base, {
		phase: "exploitation",
		upsertNodes: [{ ...base.nodes[1], status: "confirmed", human_verdict: "confirmed" }],
		upsertCapabilities: [
			{
				id: "cap_1",
				workspace_id: "ws1",
				source_node_id: "n2",
				kind: "credential",
				holder: "admin",
				verb: "login",
				object: "/admin",
				value_summary: "jwt",
				evidence: "ok",
				verified: 1,
				pinned: 1,
				status: "active",
				created_at: 1,
				updated_at: 1,
			},
		],
		upsertFrontier: [
			{
				id: "fr_1",
				workspace_id: "ws1",
				surface: "/api",
				risk_area: "sqli",
				vector: "id",
				actor: "anon",
				state: "untested",
				linked_node_id: null,
				notes: "",
				updated_at: 1,
			},
		],
	});
	assert.equal(afterVerdict.currentPhase, "exploitation");
	assert.equal(afterVerdict.stats.findingsConfirmed, 1);
	assert.equal(afterVerdict.stats.humanConfirmed, 1);
	assert.equal(afterVerdict.stats.capabilitiesActive, 1);
	assert.equal(afterVerdict.stats.frontierOpen, 1);

	const afterDelete = deltaMod.applyOpsGraphDelta(afterVerdict, {
		removeNodeIds: ["n2"],
		removeCapabilityIds: ["cap_1"],
	});
	assert.equal(afterDelete.nodes.length, 1);
	assert.equal(afterDelete.edges.length, 0, "deleting node must cascade-remove incident edges");
	assert.equal(afterDelete.capabilities?.length, 0);
	assert.equal(afterDelete.stats.capabilitiesActive, 0);
});

// ── 4. Per-run scratch isolation & Multi-BrowserContext keying ──

test("Concurrency isolation: per-run scratch dirs are isolated & safe, BrowserManager keys per owner", () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);

	const dirA = wsMgrMod.getWorkspaceRunScratchDir(ws, "sub_run_a");
	const dirB = wsMgrMod.getWorkspaceRunScratchDir(ws, "sub_run_b");
	const dirTraversal = wsMgrMod.getWorkspaceRunScratchDir(ws, "../../escape_attempt");

	assert.notEqual(dirA, dirB);
	assert.ok(fs.existsSync(dirA) && fs.existsSync(dirB));
	assert.ok(dirA.startsWith(path.resolve(ws.root_dir)), "scratch dir must remain inside workspace root");
	assert.ok(dirTraversal.startsWith(path.resolve(ws.root_dir)), "sanitized runId must not escape workspace");

	const keyMain = browserMod.BrowserManager.buildSlotKey(ws.id, "main");
	const keySub1 = browserMod.BrowserManager.buildSlotKey(ws.id, "sub_1");
	const keySub2 = browserMod.BrowserManager.buildSlotKey(ws.id, "sub_2");
	assert.notEqual(keyMain, keySub1);
	assert.notEqual(keySub1, keySub2);
	assert.deepEqual(runtime.browserManager.getActiveSlotKeys(ws.id), []);
});

// ── 5. Durable Workflow spec_json persistence & lossless resume reconstruction ──

test("Durable workflow resume: persists and reconstructs exact step specs + input from spec_json", () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);
	const originalSteps = [
		{
			id: "recon",
			role: "recon",
			roleProfile: "web-recon",
			promptTemplate: "Enumerate endpoints for {{input}} and return JSON.",
			provider: "deepseek",
			model: "deepseek-chat",
			readOnly: true,
			expectJson: true,
			retries: 2,
		},
		{
			id: "verify",
			role: "verifier",
			roleProfile: "verifier",
			dependsOn: ["recon"],
			when: "contains:admin",
			promptTemplate: "Verify findings from {{step.recon}}",
			readOnly: true,
		},
	];
	const row = dbMod.insertWorkflowRun({
		workspace_id: ws.id,
		name: "Durable Test WF",
		steps_json: JSON.stringify(originalSteps.map((s) => ({ id: s.id, role: s.role, dependsOn: s.dependsOn, status: "pending" }))),
		spec_json: JSON.stringify({ input: "https://lab.local", steps: originalSteps }),
	});
	const loaded = dbMod.getWorkflowRunById(row.id)!;
	const reconstructed = workflowMod.reconstructWorkflowResumeSpec(loaded);
	assert.equal(reconstructed.fromPersistedSpec, true);
	assert.equal(reconstructed.input, "https://lab.local");
	assert.deepEqual(reconstructed.steps, originalSteps);

	// Legacy row without spec_json still reconstructs gracefully
	const legacyRow = dbMod.insertWorkflowRun({
		workspace_id: ws.id,
		name: "Legacy WF",
		steps_json: JSON.stringify([{ id: "s1", role: "recon", status: "completed" }]),
	});
	const legacyLoaded = dbMod.getWorkflowRunById(legacyRow.id)!;
	const legacyRec = workflowMod.reconstructWorkflowResumeSpec(legacyLoaded);
	assert.equal(legacyRec.fromPersistedSpec, false);
	assert.equal(legacyRec.steps[0].id, "s1");
});

// ── 6. Live routes: /api/runtime/scheduler, budget config, and ops_graph_delta broadcast ──

test("Runtime routes: scheduler observability, dynamic config, EngineAdapter identity & ops_graph_delta emit", async () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);

	const schedRes = await app.request("/api/runtime/scheduler");
	assert.equal(schedRes.status, 200);
	const schedJson = (await schedRes.json()) as {
		engine: { id: string; label: string };
		scheduler: { globalLimit: number; defaultPerProviderLimit: number };
	};
	assert.equal(schedJson.engine.id, "pi-sdk");
	assert.ok(schedJson.scheduler.globalLimit >= 1);

	const cfgRes = await app.request("/api/runtime/scheduler/config", {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ maxGlobalConcurrent: 10, providerLimits: { deepseek: 4 } }),
	});
	assert.equal(cfgRes.status, 200);
	const cfgJson = (await cfgRes.json()) as { config: { maxGlobalConcurrent: number; providerLimits: Record<string, number> } };
	assert.equal(cfgJson.config.maxGlobalConcurrent, 10);
	assert.equal(cfgJson.config.providerLimits.deepseek, 4);

	// Verify verdict mutation emits incremental ops_graph_delta through EventBus
	const node = dbMod.upsertOpsNode({
		id: "node_delta_test",
		workspace_id: ws.id,
		node_type: "finding",
		label: "Delta Target",
		status: "hypothesis",
	});
	const deltaEvents: Array<Record<string, unknown>> = [];
	const unsub = runtime.eventBus.subscribeWorkspace(ws.id, (ev) => deltaEvents.push(ev));
	try {
		const verdictRes = await app.request(
			`/api/workspaces/${encodeURIComponent(ws.id)}/ops/nodes/${encodeURIComponent(node.id)}/verdict`,
			{
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ verdict: "confirmed" }),
			},
		);
		assert.equal(verdictRes.status, 200);
		assert.ok(
			deltaEvents.some((ev) => ev.type === "ops_graph_delta" && typeof ev._seq === "number"),
			"verdict patch should publish ops_graph_delta with monotonic _seq",
		);
	} finally {
		unsub();
	}
});
