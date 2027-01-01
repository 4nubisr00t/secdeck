import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m2-test-"));
process.env.WORKBENCH_DATA_DIR = path.join(tmpRoot, "data");
process.env.PI_CODING_AGENT_DIR = path.join(tmpRoot, "pi-agent");
fs.mkdirSync(process.env.WORKBENCH_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });

const dbMod = await import("../server/db.ts");
const wsMod = await import("../server/workspace-manager.ts");
const boardMod = await import("../server/board-protocol.ts");
const forkMod = await import("../server/agent-tree/fork-snapshot.ts");
const registryMod = await import("../server/agent-tree/node-registry.ts");
const launcherMod = await import("../server/agent-tree/node-launcher.ts");
const toolsMod = await import("../server/agent-tree/tree-tools.ts");
const warMod = await import("../server/agent-tree/war-board.ts");
const errorMod = await import("../server/runtime/provider-errors.ts");
const { SessionManager } = await import("@mariozechner/pi-coding-agent");

after(() => {
	for (const active of registryMod.listActiveNodes()) registryMod.unregisterActiveNode(active.runId, "test_finished");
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

const ws = wsMod.createWorkspace({ name: "m2-kernel-ws", rootDir: path.join(tmpRoot, "m2-ws") });

test("fork-snapshot: balanced completed-turn prefix excludes in-flight toolCall and seeds only forkPrefixLen", () => {
	const messages = [
		{ role: "user", content: "first task" },
		{ role: "assistant", content: [{ type: "text", text: "first answer complete" }] },
		{ role: "user", content: "second task" },
		{ role: "assistant", content: [{ type: "toolCall", id: "tc_1", name: "bash", arguments: { command: "ls" } }] },
		{ role: "toolResult", toolCallId: "tc_1", toolName: "bash", content: [{ type: "text", text: "ok" }] },
		{ role: "assistant", content: [{ type: "toolCall", id: "tc_2", name: "read", arguments: { path: "a" } }] },
	];
	const prefix = forkMod.extractCompletedTurnPrefix(messages);
	assert.equal(prefix.length, 5, "keeps the completed plain-text turn plus the closed tool round");
	assert.equal(forkMod.isBalancedMessagePrefix(prefix), true);
	const fullOpen = forkMod.extractForkPrefix(messages);
	assert.equal(fullOpen.forkPrefixLen, 5);
	assert.equal(fullOpen.balanced, true);
	assert.equal(fullOpen.messages.some((m: any) => m.content?.[0]?.id === "tc_2"), false, "in-flight toolCall is excluded");
	assert.equal(fullOpen.messages.some((m: any) => m.role === "toolResult" && m.toolCallId === "tc_1"), true);

	const parent = SessionManager.inMemory(ws.root_dir);
	for (const m of messages.slice(0, 5)) parent.appendMessage(m as any);
	const child = SessionManager.inMemory(ws.root_dir);
	const seeded = forkMod.seedForkedSession({ parentSessionManager: parent, childSessionManager: child });
	assert.equal(seeded.forkPrefixLen, 5);
	assert.equal(child.getEntries().filter((e: any) => e.type === "message").length, 5);
	child.appendMessage({ role: "user", content: "fork only new work" } as any);
	const childMessages = forkMod.readSessionMessages(child);
	assert.equal(forkMod.countNewMessagesAfterFork(childMessages, seeded.forkPrefixLen), 1);
	assert.equal(childMessages[seeded.forkPrefixLen].content, "fork only new work");
});

test("fork-snapshot: multi-step toolCall+toolResult chain without plain-text assistant keeps complete balanced prefix", () => {
	const multiStep = [
		{ role: "user", content: "solve multi-step target" },
		{ role: "assistant", content: [{ type: "toolCall", id: "step_1", name: "bash", arguments: { command: "ls" } }] },
		{ role: "toolResult", toolCallId: "step_1", toolName: "bash", content: [{ type: "text", text: "a.py" }] },
		{ role: "assistant", content: [{ type: "toolCall", id: "step_2", name: "read", arguments: { path: "a.py" } }] },
		{ role: "toolResult", toolCallId: "step_2", toolName: "read", content: [{ type: "text", text: "print(1)" }] },
	];
	const prefix = forkMod.extractCompletedTurnPrefix(multiStep);
	assert.equal(prefix.length, 5, "mid-loop fork after the last matched toolResult retains all prior tool context");
	assert.equal(forkMod.isBalancedMessagePrefix(prefix), true);
	const res = forkMod.extractForkPrefix(multiStep);
	assert.equal(res.forkPrefixLen, 5);
	assert.equal(res.balanced, true);
	assert.equal(res.droppedMessages, 0);

	const withNextInFlight = [
		...multiStep,
		{ role: "assistant", content: [{ type: "toolCall", id: "step_3", name: "bash", arguments: { command: "cat a.py" } }] },
	];
	const stillSafe = forkMod.extractForkPrefix(withNextInFlight);
	assert.equal(stillSafe.forkPrefixLen, 5, "an open next toolCall is not seeded");
	assert.equal(stillSafe.balanced, true);
	assert.equal(stillSafe.messages.some((m: any) => m.content?.[0]?.id === "step_3"), false);
});

test("interrupt_agent stops only the target current turn; descendants and mailbox survive", async () => {
	let targetAborts = 0;
	const mkHandle = (runId: string, parentRunId: string | null) =>
		({
			runId,
			nodeId: `node_${runId}`,
			parentSessionId: "ses_test_parent",
			parentRunId,
			workspaceId: ws.id,
			depth: parentRunId ? 2 : 1,
			spawnMode: "spawn",
			role: runId,
			task: "t",
			workingDir: path.join(ws.root_dir, ".secdeck", "runs", runId),
			startedAt: Date.now(),
			turns: 1,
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
			abort: async () => {
				targetAborts += 1;
			},
			steer: async () => {},
		}) as any;
	registryMod.registerActiveNode(mkHandle("run_int_parent", null));
	registryMod.registerActiveNode(mkHandle("run_int_child", "run_int_parent"));
	const mail = registryMod.enqueueMailbox("run_int_parent", {
		fromRunId: "run_int_child",
		content: "[HELP] keep this mailbox item",
		kind: "help",
	});
	const tools = toolsMod.createSubagentTools({
		workspaceId: ws.id,
		parentSessionId: "ses_test_parent",
		agentFactory: {} as any,
		deferredCoordinator: {} as any,
		emitToParent: () => {},
	});
	const names = tools.map((t) => t.name);
	assert.deepEqual(names, [
		"subagent_spawn",
		"subagent_fork",
		"send_message",
		"interrupt_agent",
		"list_agents",
		"peek_agent",
	]);
	assert.equal(names.includes("spawn_subagent"), false);
	assert.equal(names.includes("list_subagents"), false);
	const interruptTool = tools.find((t) => t.name === "interrupt_agent")!;
	await (interruptTool as any).execute("tc_int", { agent_id: "run_int_parent" });
	assert.equal(targetAborts, 1);
	assert.equal(registryMod.getActiveNode("run_int_parent")?.interrupted, true);
	assert.ok(registryMod.getActiveNode("run_int_child"), "descendant must remain active");
	assert.equal(registryMod.getMailbox("run_int_parent")[0].id, mail.id, "mailbox must be preserved");
	assert.equal(registryMod.drainMailbox("run_int_parent").length, 1);
	registryMod.unregisterActiveNode("run_int_parent", "interrupted");
	registryMod.unregisterActiveNode("run_int_child", "completed");
});

test("subagent_fork inherits exact parent model by default and model_tier=strong routes to reasoning tier", async () => {
	const sess = dbMod.insertSession({
		workspace_id: ws.id,
		title: "fork-model-session",
		session_file: path.join(ws.root_dir, "fork_model.jsonl"),
		provider: "parent-prov",
		model: "parent-model",
	});
	const parentSm = SessionManager.inMemory(ws.root_dir);
	parentSm.appendMessage({ role: "user", content: "parent completed task" } as any);
	parentSm.appendMessage({ role: "assistant", content: [{ type: "text", text: "parent done" }] } as any);
	const seenModels: Array<{ provider?: string | null; model?: string | null; cwd: string }> = [];
	const fakeFactory = {
		resolveTierModel: (tier: string) =>
			tier === "strong" ? { provider: "strong-prov", id: "strong-model" } : { provider: "fast-prov", id: "fast-model" },
		async createSession(opts: any) {
			seenModels.push({ provider: opts.provider, model: opts.modelId, cwd: opts.workingDir });
			const session = {
				model: { provider: opts.provider || "fallback", id: opts.modelId || "fallback-model", contextWindow: 128000 },
				messages: [] as any[],
				sessionFile: opts.sessionManager.getSessionFile(),
				isStreaming: false,
				subscribe: () => () => {},
				async prompt(text: string) {
					this.messages.push({ role: "user", content: text });
					this.messages.push({ role: "assistant", content: [{ type: "text", text: "FAKE_MODEL_REPLY" }] });
				},
				getSessionStats: () => ({ tokens: { input: 11, output: 7, cacheRead: 3, cacheWrite: 2, total: 23 }, cost: 0 }),
				async abort() {},
				dispose() {},
			};
			return { session, engineHandle: {} as any, profile: {} as any, readOnly: false, workingDir: opts.workingDir };
		},
		async releaseRunResources() {},
	};
	const deps = {
		workspaceId: ws.id,
		parentSessionId: sess.id,
		parentRunId: null,
		depth: 0,
		agentFactory: fakeFactory as any,
		deferredCoordinator: { createTask: () => ({ id: "def" }), completeTask: async () => ({}), failTask: async () => ({}) } as any,
		emitToParent: () => {},
		parentSessionManager: parentSm,
	};
	const inherited = await launcherMod.launchNodeBranchSubagent(deps, {
		label: "fork-inherit",
		direction: "explore hypothesis B",
		fork: true,
		spawnMode: "fork",
		run_in_background: false,
	});
	assert.equal(inherited.ok, true, inherited.error);
	assert.equal(inherited.provider, "parent-prov");
	assert.equal(inherited.model, "parent-model");
	assert.equal(inherited.forkPrefixLen, 2);
	assert.equal(inherited.forkedFromRunId, null);
	const run1 = dbMod.getSubagentRunById(inherited.runId)!;
	assert.equal(run1.spawn_mode, "fork");
	assert.equal(run1.provider, "parent-prov");
	assert.equal(run1.model, "parent-model");
	assert.equal(run1.forked_from_run_id, null);
	assert.equal(run1.working_dir, path.join(ws.root_dir, ".secdeck", "runs", run1.id));
	assert.ok(fs.existsSync(run1.working_dir!));
	assert.equal(seenModels[0].provider, "parent-prov");
	assert.equal(seenModels[0].model, "parent-model");

	const strong = await launcherMod.launchNodeBranchSubagent(deps, {
		label: "fork-strong",
		direction: "escalate to strong model on full history",
		fork: true,
		spawnMode: "fork",
		model_tier: "strong",
		run_in_background: false,
	});
	assert.equal(strong.ok, true, strong.error);
	assert.equal(strong.provider, "strong-prov");
	assert.equal(strong.model, "strong-model");
	assert.equal(seenModels[1].provider, "strong-prov");
	assert.equal(seenModels[1].model, "strong-model");
	const run2 = dbMod.getSubagentRunById(strong.runId)!;
	assert.equal(run2.provider, "strong-prov");
	assert.equal(run2.model, "strong-model");
	const usage = registryMod.getNodeRuntimeStats(strong.runId)?.usage;
	assert.equal(usage?.inputTokens, 11);
	assert.equal(usage?.cacheReadTokens, 3);
});

test("send_message cold wake reuses the original runId and later children keep parent_run_id on that run", async () => {
	const sess = dbMod.insertSession({
		workspace_id: ws.id,
		title: "cold-wake-session",
		session_file: path.join(ws.root_dir, "cold_wake.jsonl"),
		provider: "parent-prov",
		model: "parent-model",
	});
	let promptCalls = 0;
	const fakeFactory = {
		async createSession(opts: any) {
			const session = {
				model: { provider: opts.provider || "fallback", id: opts.modelId || "fallback-model", contextWindow: 128000 },
				messages: [] as any[],
				sessionFile: opts.sessionManager.getSessionFile(),
				isStreaming: false,
				subscribe: () => () => {},
				async prompt(text: string) {
					promptCalls += 1;
					const reply = `FAKE_REPLY_${promptCalls}`;
					this.messages.push({ role: "user", content: text });
					this.messages.push({ role: "assistant", content: [{ type: "text", text: reply }] });
					opts.sessionManager.appendMessage({ role: "user", content: text } as any);
					opts.sessionManager.appendMessage({ role: "assistant", content: [{ type: "text", text: reply }] } as any);
				},
				getSessionStats: () => ({ tokens: { input: 5, output: 2, cacheRead: 1, cacheWrite: 0, total: 8 }, cost: 0 }),
				async abort() {},
				dispose() {},
			};
			return { session, engineHandle: {} as any, profile: {} as any, readOnly: false, workingDir: opts.workingDir };
		},
		async releaseRunResources() {},
	};
	const deps = {
		workspaceId: ws.id,
		parentSessionId: sess.id,
		parentRunId: null,
		depth: 0,
		agentFactory: fakeFactory as any,
		deferredCoordinator: { createTask: () => ({ id: "def" }), completeTask: async () => ({}), failTask: async () => ({}) } as any,
		emitToParent: () => {},
	};
	const first = await launcherMod.launchNodeBranchSubagent(deps, {
		label: "round1-worker",
		task: "complete round 1",
		spawnMode: "spawn",
		run_in_background: false,
	});
	assert.equal(first.ok, true, first.error);
	const originalId = first.runId;
	const originalRun = dbMod.getSubagentRunById(originalId)!;
	const originalSessionFile = originalRun.session_file;
	const originalWorkingDir = originalRun.working_dir;
	const originalNodeId = originalRun.branch_node_id;
	assert.ok(originalSessionFile && fs.existsSync(originalSessionFile), "round 1 persisted its session file");
	assert.equal(originalRun.status, "completed");

	const woke = await launcherMod.sendMessageToAgent(deps, {
		agent_id: originalId,
		message: "resume the same node without creating a new run",
	});
	assert.equal(woke.ok, true, woke.error);
	assert.equal(woke.mode, "woke");
	assert.equal(woke.runId, originalId, "cold wake must return the original runId");
	const deadline = Date.now() + 3000;
	while (Date.now() < deadline) {
		const row = dbMod.getSubagentRunById(originalId);
		if (promptCalls >= 2 && row?.status === "completed" && row.ended_at && row.summary) break;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.equal(promptCalls, 2, "cold wake ran one more prompt");
	const resumed = dbMod.getSubagentRunById(originalId)!;
	assert.equal(resumed.status, "completed");
	assert.equal(resumed.error, null);
	assert.ok(resumed.ended_at, "new completion timestamp is set");
	assert.equal(resumed.task, "resume the same node without creating a new run");
	assert.equal(resumed.session_file, originalSessionFile, "original session file is reused");
	assert.equal(resumed.working_dir, originalWorkingDir, "original working_dir is reused");
	assert.equal(resumed.branch_node_id, originalNodeId, "original branch_node_id is reused");
	const nodeRuns = dbMod
		.listSubagentRunsBySession(sess.id)
		.filter((r: any) => r.branch_node_id === originalNodeId);
	assert.equal(nodeRuns.length, 1, "cold wake must not insert a duplicate sibling run row");
	assert.equal(nodeRuns[0].id, originalId);

	const child = await launcherMod.launchNodeBranchSubagent(
		{ ...deps, parentRunId: originalId, depth: 1 },
		{ label: "after-resume-child", task: "spawn under the resumed run", spawnMode: "spawn", run_in_background: false },
	);
	assert.equal(child.ok, true, child.error);
	const childRow = dbMod.getSubagentRunById(child.runId)!;
	assert.equal(childRow.parent_run_id, originalId, "derived child parent_run_id still points at original runId");
});

test("three-layer Fact double-writes SQLite + mirror files + board_recall/board_doc + ops_graph_delta", async () => {
	const events: any[] = [];
	const res = boardMod.commitBoardFact({
		workspaceId: ws.id,
		sessionId: "ses_board_test",
		runId: "run_board_test",
		role: "web-worker",
		kind: "vuln",
		title: "登录注入",
		description: "登录接口 bool 注入为真",
		doc: "# 证据\n\n```bash\ncurl -d \"user=admin' AND 1=1--\" /login\n```\nHTTP 200 回包已确认。",
		tags: ["sqli", "login"],
		closureState: "confirmed",
		artifacts: ["/tmp/login-response.txt"],
		broadcast: (ev) => events.push(ev),
	});
	const row = dbMod.getOpsNodeById(res.nodeId)!;
	assert.equal(row.label, "登录注入");
	assert.equal(row.summary, "登录接口 bool 注入为真");
	assert.match(row.body_md, /AND 1=1/);
	const meta = JSON.parse(row.meta_json);
	assert.equal(meta.kind, "vuln");
	assert.equal(meta.closure_state, "confirmed");
	assert.equal(meta.fact, true);
	assert.equal(res.factPath, path.join(ws.root_dir, ".secdeck", "board", "facts", `${res.nodeId}.md`));
	assert.ok(fs.existsSync(res.factPath));
	assert.match(fs.readFileSync(res.factPath, "utf8"), /HTTP 200 回包已确认/);
	assert.match(fs.readFileSync(path.join(ws.root_dir, ".secdeck", "board", "INDEX.md"), "utf8"), /登录注入/);
	const commanderPath = path.join(ws.root_dir, ".secdeck", "board", "commander-state.md");
	assert.ok(fs.existsSync(commanderPath));
	const commanderText = fs.readFileSync(commanderPath, "utf8");
	assert.ok(commanderText.split(/\r?\n/).length <= 150);
	assert.match(commanderText, new RegExp(`\\| ${res.nodeId} \\| vuln \\|`), "commander-state first column must be the real node id");
	const delta = events.find((e) => e.type === "ops_graph_delta");
	assert.ok(delta, "1ms ops_graph_delta broadcast must fire");
	assert.equal(delta.patch.upsertNodes[0].id, res.nodeId);
	assert.equal(delta.patch.upsertNodes[0].meta_json.includes("登录注入"), true);

	const recall = boardMod.recallBoardFacts(ws.id, "sqli login");
	assert.equal(recall[0]?.id, res.nodeId);
	const recallTool = boardMod.createBoardRecallTool({ workspaceId: ws.id }) as any;
	const recallRes = await recallTool.execute("tc_recall", { query: "bool 注入" });
	assert.ok(recallRes.details.ids.includes(res.nodeId));
	const docTool = boardMod.createBoardDocTool({ workspaceId: ws.id }) as any;
	const docRes = await docTool.execute("tc_doc", { node_id: res.nodeId });
	assert.match(docRes.details.doc, /curl -d/);
	const flag = boardMod.commitBoardFact({
		workspaceId: ws.id,
		runId: "run_board_test",
		kind: "flag",
		title: "已拿Flag",
		description: "flag{demo}",
		flagStatus: "submitted",
	});
	assert.equal(JSON.parse(dbMod.getOpsNodeById(flag.nodeId)!.meta_json).flag_status, "submitted");
	const gap = boardMod.commitBoardFact({
		workspaceId: ws.id,
		runId: "run_board_test",
		kind: "cred",
		title: "待补证凭据",
		description: "疑似 admin cookie 尚未复现",
		closureState: "open_proof_gap",
	});
	assert.equal(JSON.parse(dbMod.getOpsNodeById(gap.nodeId)!.meta_json).closure_state, "open_proof_gap");
});

test("War Board <80 lines, event-driven default, zero patrol wake with 0 active children, stall cooldown", () => {
	const session = dbMod.insertSession({
		workspace_id: ws.id,
		title: "war-board-session",
		session_file: path.join(ws.root_dir, "war_board.jsonl"),
		autonomous_patrol: 0,
	});
	// M6A: War Board only counts facts that belong to this session (no cross-session legacy mixing).
	boardMod.commitBoardFact({
		workspaceId: ws.id,
		sessionId: session.id,
		kind: "flag",
		title: "WB_FLAG",
		description: "flag{wb}",
		flagStatus: "submitted",
	});
	boardMod.commitBoardFact({
		workspaceId: ws.id,
		sessionId: session.id,
		kind: "cred",
		title: "WB_GAP",
		description: "pending evidence",
		closureState: "open_proof_gap",
	});
	for (let i = 0; i < 60; i += 1) {
		dbMod.insertSubagentRun({
			workspace_id: ws.id,
			parent_session_id: session.id,
			role: `worker-${i}`,
			task: `task ${i} `.repeat(6),
			depth: i % 4 === 0 ? 2 : 1,
			spawn_mode: i % 3 === 0 ? "fork" : "spawn",
			status: undefined,
		} as any);
	}
	const runs = dbMod.listSubagentRunsBySession(session.id);
	const forkRun = runs.find((r) => r.spawn_mode === "fork")!;
	// mark last run completed so no active children exist for patrol checks
	for (const r of runs) {
		if (r.status === "running") dbMod.updateSubagentRun(r.id, { status: "completed", ended_at: r.started_at + 5000 });
	}
	const boardText = warMod.renderWarBoard(ws.id, session.id);
	const lines = boardText.split("\n");
	assert.ok(lines.length < 80, `War Board must be <80 lines, got ${lines.length}`);
	assert.match(boardText, /mode=event/);
	assert.match(boardText, /spawn/);
	assert.match(boardText, /fork/);
	const summary = warMod.summarizeWarBoard(ws.id, session.id);
	assert.equal(summary.lineCount, lines.length);
	assert.ok(summary.flagsRecorded >= 0 && summary.flagsSubmitted >= 1 && summary.openProofGaps >= 1);

	const wakes: Array<{ reason: string; board: string }> = [];
	const host = {
		wakeRoot: (_ws: string, _sid: string, reason: string, board: string) => {
			wakes.push({ reason, board });
		},
		isRootIdle: () => true,
		getPatrolConfig: (sid: string) => {
			const s = dbMod.getSessionById(sid);
			return { enabled: Boolean(s?.autonomous_patrol), intervalMs: s?.patrol_interval_ms || 1000 };
		},
	};
	const mgr = new warMod.WarBoardManager(host);
	// default event-driven track is on even with patrol disabled
	assert.equal(mgr.notifyChildSettled(forkRun.id), true);
	assert.equal(wakes.at(-1)?.reason, "child_settled");
	assert.ok(wakes.at(-1)!.board.split("\n").length < 80);
	assert.equal(mgr.notifyFact({ workspaceId: ws.id, sessionId: session.id, runId: forkRun.id, kind: "flag" }), true);
	assert.equal(wakes.at(-1)?.reason, "high_value_fact");
	assert.equal(mgr.notifyAgentMessage(forkRun.id, "[HELP] need a parser"), true);
	assert.equal(wakes.at(-1)?.reason, "agent_help");

	// Track 2: enabled but 0 active children => 0 wake, 0 token.
	dbMod.updateSession(session.id, { autonomous_patrol: 1, patrol_interval_ms: 10_000 });
	mgr.configurePatrolSession(session.id, true, 10_000, 1_000);
	const before = wakes.length;
	assert.equal(mgr.patrolTick(session.id, 100_000), false);
	assert.equal(wakes.length, before, "0 active children must stay 100% silent");

	// With an active child and idle root, after interval patrol wakes with compact board.
	const activeRun = dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: session.id,
		role: "active-probe",
		task: "probe",
		spawn_mode: "spawn",
	});
	mgr.configurePatrolSession(session.id, true, 10_000, 1_000);
	assert.equal(mgr.patrolTick(session.id, 10_500), false, "not due before interval");
	assert.equal(mgr.patrolTick(session.id, 11_001), true);
	assert.equal(wakes.at(-1)?.reason, "patrol");
	dbMod.updateSubagentRun(activeRun.id, { status: "completed", ended_at: Date.now() });

	// Deterministic stall: >=8 turns wakes once, 5-minute per-node cooldown suppresses spam.
	const stalledHandle = {
		runId: "run_stalled",
		nodeId: "node_stalled",
		parentSessionId: session.id,
		parentRunId: null,
		workspaceId: ws.id,
		depth: 1,
		spawnMode: "spawn",
		role: "stalled",
		task: "stuck",
		workingDir: path.join(ws.root_dir, ".secdeck", "runs", "run_stalled"),
		startedAt: 0,
		turns: 8,
		toolCalls: 0,
		lastTool: "bash",
		lastActivityAt: 1000,
		lastFactAt: 0,
		lastMeaningfulAt: 1000,
		lastSubBranchAt: 0,
		status: "running",
		aborted: false,
		interrupted: false,
		usage: registryMod.emptyUsage(),
		abort: async () => {},
		steer: async () => {},
	} as any;
	registryMod.registerActiveNode(stalledHandle);
	dbMod.updateSession(session.id, { autonomous_patrol: 0 });
	assert.equal(mgr.checkStall(10_000), 1);
	assert.equal(mgr.checkStall(11_000), 0);
	assert.equal(mgr.checkStall(10_000 + 5 * 60 * 1000), 1);
	registryMod.unregisterActiveNode("run_stalled", "completed");
});

test("Provider failure classification + credential redaction + recursive usage merge", async () => {
	const rate = errorMod.classifyProviderFailure("HTTP 429 rate limit exceeded: Too many requests");
	assert.equal(rate.category, "rate_limit");
	assert.equal(rate.retryable, true);
	const auth = errorMod.classifyProviderFailure("401 Unauthorized invalid api_key=sk-secret123456");
	assert.equal(auth.category, "auth");
	assert.equal(auth.retryable, false);
	assert.equal(auth.message.includes("sk-secret123456"), false);
	const billing = errorMod.classifyProviderFailure("402 insufficient_quota: account balance too low");
	assert.equal(billing.category, "billing_quota");
	assert.equal(billing.retryable, false);
	const overflow = errorMod.classifyProviderFailure("maximum context length exceeded: too many tokens");
	assert.equal(overflow.category, "context_overflow");
	assert.equal(overflow.retryable, false);
	const usageMod = await import("../server/agent-tree/usage.ts");
	const merged = usageMod.mergeUsage(
		{ tokens: { input: 10, output: 5, cacheRead: 20, cacheWrite: 2 } },
		{ inputTokens: 3, outputTokens: 1, cacheReadTokens: 4, cacheWriteTokens: 1 },
	);
	assert.equal(merged.inputTokens, 13);
	assert.equal(merged.cacheReadTokens, 24);
});
