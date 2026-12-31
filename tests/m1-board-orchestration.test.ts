import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { AuthStorage, ModelRegistry } from "@mariozechner/pi-coding-agent";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m1-board-test-"));
process.env.WORKBENCH_DATA_DIR = path.join(tmpRoot, "data");
process.env.PI_CODING_AGENT_DIR = path.join(tmpRoot, "pi-agent");
fs.mkdirSync(process.env.WORKBENCH_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });

const dbMod = await import("../server/db.ts");
const wsMod = await import("../server/workspace-manager.ts");
const opsMod = await import("../server/ops-graph.ts");
const boardMod = await import("../server/board-protocol.ts");
const guardsMod = await import("../server/runtime-guards.ts");
const schedulerMod = await import("../server/runtime/run-scheduler.ts");
const roleMod = await import("../server/role-profiles.ts");
const turnCtxMod = await import("../server/runtime/turn-context.ts");
const toolpackMod = await import("../server/toolpack-manager.ts");

after(() => {
	try {
		dbMod.closeDatabase();
	} catch {
		/* ignore */
	}
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
});

test("Board atomic Intent lock prevents sibling Worker collision and supports lease expiration + release", () => {
	const ws = wsMod.createWorkspace({ name: "m1-lock-ws", rootDir: path.join(tmpRoot, "lock-ws") });
	const node = dbMod.upsertOpsNode({
		id: "intent_auth_audit",
		workspace_id: ws.id,
		node_type: "intent",
		label: "Auth JWT Audit",
		status: "pending",
		owner_leader_id: "leader_web_1",
	});
	const rev0 = dbMod.getWorkspaceBoardRev(ws.id);
	assert.ok(rev0 >= 1);

	// Worker A acquires atomic lock
	const claimA = dbMod.claimOpsIntentAtomic({
		workspaceId: ws.id,
		nodeId: node.id,
		runId: "run_worker_A",
		role: "web-worker-A",
		leaseMs: 60_000,
		ownerLeaderId: "leader_web_1",
	});
	assert.equal(claimA.ok, true);
	assert.ok(claimA.boardRev > rev0);
	assert.equal(claimA.node?.claimed_by_run_id, "run_worker_A");

	// Worker B attempting to claim the same Intent MUST be blocked
	const claimB = dbMod.claimOpsIntentAtomic({
		workspaceId: ws.id,
		nodeId: node.id,
		runId: "run_worker_B",
		role: "web-worker-B",
		leaseMs: 60_000,
	});
	assert.equal(claimB.ok, false);
	assert.equal(claimB.holderRunId, "run_worker_A");
	assert.equal(claimB.holderRole, "web-worker-A");

	// Snapshot excludes self lock and exposes sibling lock clearly
	const snapForB = boardMod.buildBoardSnapshotPrompt(ws.id, { excludeRunId: "run_worker_B" });
	assert.match(snapForB.text, /LOCKED by web-worker-A/);
	const snapForA = boardMod.buildBoardSnapshotPrompt(ws.id, { excludeRunId: "run_worker_A" });
	assert.equal(snapForA.text.includes("LOCKED by web-worker-A"), false);

	// Release unlocks cleanly so Worker B can take over if needed
	const rel = dbMod.releaseOpsIntentClaim({
		workspaceId: ws.id,
		nodeId: node.id,
		runId: "run_worker_A",
		nextStatus: "completed",
	});
	assert.equal(rel.releasedCount, 1);
	const claimBAfter = dbMod.claimOpsIntentAtomic({
		workspaceId: ws.id,
		nodeId: node.id,
		runId: "run_worker_B",
		role: "web-worker-B",
	});
	assert.equal(claimBAfter.ok, true);
});

test("Worker structured report parser + Board commit grows Facts/Artifacts/Dead-Ends and drives KV-safe <board_delta>", async () => {
	const ws = wsMod.createWorkspace({ name: "m1-report-ws", rootDir: path.join(tmpRoot, "report-ws") });
	const opsGraph = new opsMod.OpsGraphManager();
	const toolpackManager = new toolpackMod.ToolpackManager();
	opsGraph.ensureScopeNodes(ws.id);

	const branch = dbMod.upsertOpsNode({
		id: "branch_re_1",
		workspace_id: ws.id,
		session_id: "ses_main_1",
		owner_leader_id: "leader_re",
		node_type: "intent",
		label: "Analyze auth_daemon.elf",
		status: "in_progress",
	});

	// Wire turn-context hook on a running sibling session to verify KV-safe tail <board_delta> injection
	let beforeStartCb: ((ev: Record<string, unknown>) => unknown) | null = null;
	let contextCb: ((ev: Record<string, unknown>) => unknown) | null = null;
	const factory = turnCtxMod.createTurnContextExtensionFactory({
		workspaceId: ws.id,
		sessionId: "ses_main_1",
		runId: "run_sibling_2",
		includeBlackboard: true,
		opsGraph,
		toolpackManager,
		getRoleProfileId: () => "worker",
	});
	factory({
		on(name: string, cb: (ev: Record<string, unknown>) => unknown) {
			if (name === "before_agent_start") beforeStartCb = cb;
			if (name === "context") contextCb = cb;
		},
	} as unknown as Parameters<typeof factory>[0]);

	const revBefore = dbMod.getWorkspaceBoardRev(ws.id);
	beforeStartCb!({ systemPrompt: "BASE" });

	// Parse & commit a Worker structured report
	const rawWorkerReply = [
		"已完成初步逆向分析，关键原语如下：",
		"```secdeck-report",
		JSON.stringify({
			outcome: "breakthrough",
			summary: "Extracted 16-byte XOR key and unpacked binary",
			facts: [
				{
					kind: "key",
					title: "license_xor_key",
					value: "0x5a,0x13,0x29",
					evidence_ref: ".scratch/run_1/verify.py",
					verified: true,
				},
			],
			artifacts: [{ path: ".scratch/run_1/unpacked.elf", desc: "UPX unpacked ELF OEP=0x401200" }],
			dead_ends: [{ hypothesis: "Buffer overflow in argv[1]", why: "strncpy bounded to 32 bytes" }],
			next_proposals: [
				{ title: "Invert 16-round cipher", domain: "reverse", action: "split_worker" },
				{ title: "Audit companion web endpoint", domain: "web", action: "new_leader" },
			],
		}),
		"```",
	].join("\n");

	const parsed = boardMod.parseWorkerStructuredReport(rawWorkerReply);
	assert.ok(parsed, "must parse fenced secdeck-report block");
	assert.equal(parsed!.outcome, "breakthrough");
	assert.equal(parsed!.facts.length, 1);
	assert.equal(parsed!.artifacts.length, 1);
	assert.equal(parsed!.dead_ends.length, 1);
	assert.equal(parsed!.next_proposals.length, 2);

	const applied = boardMod.applyWorkerStructuredReportToBoard({
		workspaceId: ws.id,
		sessionId: "ses_main_1",
		parentNodeId: branch.id,
		ownerLeaderId: "leader_re",
		runId: "run_worker_1",
		role: "re-worker",
		report: parsed!,
		opsGraph,
	});
	assert.equal(applied.appliedFacts, 1);
	assert.equal(applied.appliedArtifacts, 1);
	assert.equal(applied.appliedDeadEnds, 1);
	assert.ok(applied.boardRev > revBefore);

	// Sibling session's next `context` hook must receive `<board_delta>` on tail toolResult without mutating static prompt
	const ctxOut = contextCb!({
		messages: [
			{ role: "user", content: "solve target" },
			{ role: "assistant", content: [{ type: "toolCall", id: "t1", name: "bash", arguments: {} }] },
			{ role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "ok" }] },
		],
	}) as { messages: Array<{ role: string; content: Array<{ text: string }> }> };
	const tailText = ctxOut.messages[2].content.map((c) => c.text).join("\n");
	assert.match(tailText, /<board_delta from="/);
	assert.match(tailText, /license_xor_key/);
	assert.match(tailText, /Buffer overflow in argv\[1\]/);

	// Chain-of-command Hint routing resolves owner_leader_id deterministically in <5ms
	const route = boardMod.resolveCanvasHintCommandChain(ws.id, branch.id, "先看 0x14e0", "deep_dive");
	assert.ok(route);
	assert.equal(route!.routeType, "owning_leader");
	assert.equal(route!.ownerLeaderId, "leader_re");
	assert.match(route!.envelopeMessage, /画布深挖\/拆分支指令/);
});

test("Runtime guards enforce 3-error threshold, semantic error-hash loop block, and maxTurns budget", () => {
	const factory = guardsMod.createRuntimeGuardsExtensionFactory({
		maxTurns: 2,
		maxConsecutiveToolErrors: 3,
		maxRepeatedErrorHash: 3,
		maxDuplicateToolCalls: 0,
	});
	let beforeStart: (() => void) | null = null;
	let onTurnStart: (() => void) | null = null;
	let onToolCall: ((ev: Record<string, unknown>, ctx?: Record<string, unknown>) => { block?: boolean; reason?: string } | undefined) | null = null;
	let onToolEnd: ((ev: Record<string, unknown>) => void) | null = null;

	factory({
		on(name: string, cb: (...args: any[]) => any) {
			if (name === "before_agent_start") beforeStart = cb;
			if (name === "turn_start") onTurnStart = cb;
			if (name === "tool_call") onToolCall = cb;
			if (name === "tool_execution_end") onToolEnd = cb;
		},
	} as unknown as Parameters<typeof factory>[0]);

	beforeStart!();
	onTurnStart!();

	// 3 calls with DIFFERENT args but SAME semantic error hash (addresses/numbers normalized)
	for (let i = 1; i <= 3; i += 1) {
		const res = onToolCall!({ toolName: "bash", input: { command: `probe ${i}` } });
		assert.equal(res, undefined);
		onToolEnd!({
			toolName: "bash",
			isError: true,
			result: { content: [{ type: "text", text: `Error at 0x100${i} line ${i * 10}: command not found` }] },
		});
	}
	const blocked = onToolCall!({ toolName: "bash", input: { command: "probe 4" } });
	assert.equal(blocked?.block, true, "4th attempt after 3 semantic identical errors must be blocked");
	assert.match(blocked?.reason || "", /语义死循环|连续失败 3 次/);

	// Switching tools succeeds on turn 2, then turn 3 exceeds maxTurns=2 budget
	onTurnStart!();
	assert.equal(onToolCall!({ toolName: "read", input: { path: "a.py" } }), undefined);
	onTurnStart!();
	const budgetBlocked = onToolCall!({ toolName: "read", input: { path: "b.py" } });
	assert.equal(budgetBlocked?.block, true);
	assert.match(budgetBlocked?.reason || "", /轮次硬预算上限 \(2 轮\)/);
});

test("RunScheduler saturation + resolveModelWithOverflow smoothly spills to healthy fallback provider", async () => {
	const sched = new schedulerMod.RunScheduler({
		maxGlobalConcurrent: 12,
		defaultPerProviderConcurrent: 2,
	});
	assert.equal(sched.isProviderSaturatedOrCooling("helunox"), false);

	// Trigger 429 cooldown on primary provider -> isProviderSaturatedOrCooling becomes true
	sched.reportRateLimit("helunox", 30_000);
	assert.equal(sched.isProviderSaturatedOrCooling("helunox"), true);
	assert.equal(sched.isProviderSaturatedOrCooling("opencode-go"), false);

	// Configure mock registry with two authenticated providers and verify overflow
	const authStorage = AuthStorage.create(path.join(tmpRoot, "pi-agent", "auth.json"));
	const modelRegistry = ModelRegistry.create(authStorage, path.join(tmpRoot, "pi-agent", "models.json"));
	modelRegistry.registerProvider("prov-primary", {
		baseUrl: "https://primary.invalid/v1",
		api: "openai-completions",
		apiKey: "sk-primary-test",
		models: [{ id: "m-fast", name: "Primary Fast", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
	});
	modelRegistry.registerProvider("prov-backup", {
		baseUrl: "https://backup.invalid/v1",
		api: "openai-completions",
		apiKey: "sk-backup-test",
		models: [{ id: "m-backup", name: "Backup Fast", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
	});

	roleMod.saveModelTierRouting({
		reasoningModel: "prov-primary::m-fast",
		reasoningFallbacks: ["prov-backup::m-backup"],
	});

	const healthyPick = roleMod.resolveModelWithOverflow(modelRegistry, "reasoning", () => false);
	assert.equal(healthyPick?.provider, "prov-primary");

	const overflowPick = roleMod.resolveModelWithOverflow(
		modelRegistry,
		"reasoning",
		(p) => p === "prov-primary",
	);
	assert.equal(overflowPick?.provider, "prov-backup", "must overflow to healthy fallback when primary is busy/429");
	assert.equal(overflowPick?.id, "m-backup");

	sched.shutdown();
});
