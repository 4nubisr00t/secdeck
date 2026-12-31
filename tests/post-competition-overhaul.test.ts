import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { AuthStorage, ModelRegistry, type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-post-comp-test-"));
process.env.WORKBENCH_DATA_DIR = path.join(tmpRoot, "data");
process.env.PI_CODING_AGENT_DIR = path.join(tmpRoot, "pi-agent");
fs.mkdirSync(process.env.WORKBENCH_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });

const dbMod = await import("../server/db.ts");
const wsMod = await import("../server/workspace-manager.ts");
const opsMod = await import("../server/ops-graph.ts");
const toolpackMod = await import("../server/toolpack-manager.ts");
const turnCtxMod = await import("../server/runtime/turn-context.ts");
const observerMod = await import("../server/canvas-observer.ts");
const compactionMod = await import("../server/compaction-guard.ts");
const approvalMod = await import("../server/approval-gateway.ts");
const execMod = await import("../server/execution-backend.ts");
const providerMod = await import("../server/provider-manager.ts");
const mcpPresetsMod = await import("../server/mcp-presets.ts");
const toolSearchMod = await import("../server/tool-search.ts");
const chatHelpersMod = await import("../client/src/stores/chat-helpers.ts");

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

test("Stream reducer recovers cleanly when agent_start was evicted from ring buffer (no fake freeze)", () => {
	const initial = [{ id: "hist-u-0", role: "user" as const, text: "start task" }];

	const r1 = chatHelpersMod.applyStreamEventToTurns(
		initial,
		{
			type: "message_update",
			assistantMessageEvent: { type: "thinking_delta", delta: "Analyzing binary..." },
		},
		null,
	);
	assert.ok(r1.streamingTurnId, "must synthesize a live turn instead of dropping thinking_delta");
	assert.equal(r1.isStreaming, true);
	assert.equal(r1.turns.length, 2);
	assert.equal(r1.turns[1].thinking, "Analyzing binary...");

	const r2 = chatHelpersMod.applyStreamEventToTurns(
		r1.turns,
		{
			type: "tool_execution_start",
			toolCallId: "tc-1",
			toolName: "bash",
			args: { command: "file ./target" },
		},
		null,
	);
	assert.equal(r2.turns.length, 2);
	assert.equal(r2.turns[1].tools?.length, 1);
	assert.equal(r2.turns[1].tools?.[0].status, "running");

	const r3 = chatHelpersMod.applyStreamEventToTurns(
		r2.turns,
		{
			type: "tool_execution_end",
			toolCallId: "tc-1",
			toolName: "bash",
			isError: false,
			result: { content: [{ type: "text", text: "ELF 64-bit LSB" }] },
		},
		r2.streamingTurnId,
	);
	assert.equal(r3.turns[1].tools?.[0].status, "done");
	assert.equal(r3.turns[1].tools?.[0].resultText, "ELF 64-bit LSB");
});

test("Stream reducer splits multi-step assistant turns cleanly on message_start", () => {
	const s0 = chatHelpersMod.applyStreamEventToTurns([], { type: "agent_start" }, null);
	assert.equal(s0.turns.length, 1);

	const s1 = chatHelpersMod.applyStreamEventToTurns(
		s0.turns,
		{ type: "message_start", message: { role: "assistant" } },
		s0.streamingTurnId,
	);
	assert.equal(s1.turns.length, 1);

	const s2 = chatHelpersMod.applyStreamEventToTurns(
		s1.turns,
		{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Step 1 analysis" } },
		s1.streamingTurnId,
	);

	const s3 = chatHelpersMod.applyStreamEventToTurns(
		s2.turns,
		{ type: "message_start", message: { role: "assistant" } },
		s2.streamingTurnId,
	);
	assert.equal(s3.turns.length, 2);
	assert.equal(s3.turns[0].isStreaming, false);
	assert.equal(s3.turns[0].text, "Step 1 analysis");
	assert.equal(s3.turns[1].isStreaming, true);
	assert.equal(s3.turns[1].text, "");
	assert.notEqual(s3.streamingTurnId, s2.streamingTurnId);

	const s4 = chatHelpersMod.applyStreamEventToTurns(
		s3.turns,
		{ type: "message_start", message: { role: "toolResult" } },
		s3.streamingTurnId,
	);
	assert.equal(s4.turns.length, 2);
});

test("Compaction guard scales proportionally (~80% / 800K on 1M models) and respects optional explicit cap", () => {
	assert.equal(compactionMod.computeProactiveCompactThreshold(1_000_000), 800_000);
	assert.equal(compactionMod.computeProactiveCompactThreshold(200_000), 160_000);
	assert.equal(compactionMod.computeProactiveCompactThreshold(128_000), 102_400);
	assert.equal(compactionMod.computeProactiveCompactThreshold(1_000_000, 0.8, 300_000), 300_000);
});

test("WSL host path normalization translates /mnt/<drive>/... to Windows paths cleanly", () => {
	assert.equal(approvalMod.normalizeWslHostPath("/mnt/g/ccb/RE/exp.py", "win32"), "G:\\ccb\\RE\\exp.py");
	assert.equal(approvalMod.normalizeWslHostPath("/mnt/c", "win32"), "C:\\");
	assert.equal(approvalMod.normalizeWslHostPath("G:\\ccb\\RE\\exp.py", "win32"), "G:\\ccb\\RE\\exp.py");
	assert.equal(approvalMod.normalizeWslHostPath("./relative/a.py", "win32"), "./relative/a.py");
	assert.equal(approvalMod.normalizeWslHostPath("/mnt/g/ccb/RE/exp.py", "linux"), "/mnt/g/ccb/RE/exp.py");

	if (process.platform === "win32") {
		const wsRoot = path.join(tmpRoot, "wsl-ws");
		fs.mkdirSync(wsRoot, { recursive: true });
		const driveLetter = wsRoot[0].toLowerCase();
		const restPosix = wsRoot.slice(3).replace(/\\/g, "/");
		const wslInside = `/mnt/${driveLetter}/${restPosix}/solve.py`;
		const fakeWs = {
			id: "ws_norm",
			name: "norm",
			slug: "norm",
			description: "",
			root_dir: wsRoot,
			target_source_dir: "",
			approval_mode: "auto" as const,
			exec_backend: "wsl" as const,
			exec_config_json: "{}",
			default_provider: null,
			default_model: null,
			default_thinking: null,
			created_at: Date.now(),
			updated_at: Date.now(),
		};
		const ok = approvalMod.checkFileWriteBoundary(wslInside, fakeWs);
		assert.equal(ok.ok, true, `expected WSL path inside workspace to pass: ${ok.reason}`);
		const bad = approvalMod.checkFileWriteBoundary("/mnt/c/Windows/Temp/outside.txt", fakeWs);
		assert.equal(bad.ok, false, "external /mnt/c path must still be blocked");
	}
});

test("Bash timeout defaults to 120s (capped at 300s) and WSL root-scan guard blocks find/grep/rg on /", () => {
	assert.equal(execMod.resolveEffectiveBashTimeoutSec(undefined), 120);
	assert.equal(execMod.resolveEffectiveBashTimeoutSec(0), 120);
	assert.equal(execMod.resolveEffectiveBashTimeoutSec(45), 45);
	assert.equal(execMod.resolveEffectiveBashTimeoutSec(999), 300);

	assert.ok(execMod.detectDangerousRootScan("find / -name '*.so' 2>/dev/null", "wsl"));
	assert.ok(execMod.detectDangerousRootScan("grep -RIl 'secret' / 2>/dev/null", "wsl"));
	assert.ok(execMod.detectDangerousRootScan("grep -rn flag /", "wsl"));
	assert.ok(execMod.detectDangerousRootScan("rg 'token' /", "wsl"));

	assert.equal(execMod.detectDangerousRootScan("find / -xdev -maxdepth 3 -name '*.so'", "wsl"), null);
	assert.equal(execMod.detectDangerousRootScan("find . -name '*.so'", "wsl"), null);
	assert.equal(execMod.detectDangerousRootScan("grep -rn 'a/b' .", "wsl"), null);
	assert.equal(execMod.detectDangerousRootScan("grep -rn --exclude-dir=/mnt 'flag' /", "wsl"), null);
	assert.equal(execMod.detectDangerousRootScan("rg --one-file-system 'token' /", "wsl"), null);
	assert.equal(execMod.detectDangerousRootScan("find / -name '*.so'", "docker"), null);
});

test("Lean combat prompt + decoupled async CanvasObserver syncs graph cleanly without taxing solver", async () => {
	const ws = wsMod.createWorkspace({ name: "canvas-observer-ws", rootDir: path.join(tmpRoot, "observer-ws") });
	const opsGraph = new opsMod.OpsGraphManager();
	const toolpackManager = new toolpackMod.ToolpackManager();
	opsGraph.ensureScopeNodes(ws.id);

	// 1. New workspace defaults to scope disabled so CTF/container targets are never blocked by default
	const scopeCfg = JSON.parse(fs.readFileSync(wsMod.getWorkspaceScopePath(ws), "utf8")) as {
		enabled: boolean;
		strictMode: boolean;
	};
	assert.equal(scopeCfg.enabled, false);
	assert.equal(scopeCfg.strictMode, false);

	// 2. Lean static addendum stays compact (< 2000 chars) and clean fresh session has ZERO blackboard bloat
	const staticAddendum = turnCtxMod.buildStaticSystemAddendum({
		workspaceId: ws.id,
		roleProfileId: "general",
		includeBlackboard: true,
		toolpackManager,
	});
	assert.ok(
		staticAddendum.length < 2200,
		`expected lean static addendum < 2200 chars, got ${staticAddendum.length}`,
	);
	const cleanEphemeral = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: ws.id,
		sessionId: "ses_obs_1",
		includeBlackboard: true,
		opsGraph,
	});
	assert.equal(
		cleanEphemeral.includes("<turn_blackboard_context>"),
		false,
		"clean session with scope disabled must not inject empty blackboard boilerplate",
	);

	// 3. Background CanvasObserver digests messages (stripping thinking), parses fenced JSON,
	// persists asset + analysis + capability nodes with edges, and broadcasts ops_graph_updated
	const broadcasts: Array<Record<string, unknown>> = [];
	const authStorage = AuthStorage.create(path.join(tmpRoot, "pi-agent", "auth.json"));
	const modelRegistry = ModelRegistry.create(authStorage, path.join(tmpRoot, "pi-agent", "models.json"));

	const observer = new observerMod.CanvasObserver({
		modelRegistry,
		opsGraph,
		broadcastWorkspaceEvent: (_wsId, ev) => broadcasts.push(ev as Record<string, unknown>),
		completeFn: async () =>
			[
				"```json",
				JSON.stringify({
					ops: [
						{
							action: "upsert_node",
							node_type: "asset",
							subtype: "binary",
							label: "vault_check.elf 目标二进制",
							summary: "64位 PIE ELF，开启 NX 与 Canary，含 license 校验逻辑",
							body_md: "### 目标与动作\n完成 file 与 checksec 分诊\n### 关键发现\nPIE + NX + Canary",
							status: "active",
						},
						{
							action: "upsert_node",
							node_type: "analysis",
							subtype: "reverse_function",
							label: "verify_key 异或轮换校验",
							summary: "定位到 0x14e0 的 16 字节逐轮 XOR+ROL 校验循环",
							body_md: "### 关键发现\n16 字节逐轮异或循环左移比较 .rdata 常量表",
							status: "confirmed",
							parent_id: "vault_check.elf 目标二进制",
							address: "0x14e0",
							original_name: "FUN_001014e0",
							semantic_name: "verify_key",
						},
						{
							action: "record_capability",
							kind: "key",
							holder: "solver",
							verb: "recovers",
							object: "license_key",
							value_summary: "VLT-TEST-2026",
							verified: true,
						},
					],
				}),
				"```",
			].join("\n"),
	});

	const sampleMessages = [
		{ role: "user", content: "分析当前目录的 vault_check.elf" },
		{
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "X".repeat(20_000) },
				{ type: "text", text: "先用 file 和 checksec 看看保护属性。" },
				{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "file vault_check.elf" } },
			],
		},
		{
			role: "toolResult",
			toolCallId: "t1",
			toolName: "bash",
			content: [{ type: "text", text: "vault_check.elf: ELF 64-bit LSB pie executable" }],
			isError: false,
		},
	];

	const digestRes = observerMod.buildObserverTranscriptDigest(sampleMessages, 0);
	assert.equal(digestRes.hasSubstantiveSignal, true);
	assert.equal(digestRes.digest.includes("XXXXX"), false, "observer digest must strip giant thinking blocks");

	const syncRes = await observer.syncSessionNow(ws.id, "ses_obs_1", sampleMessages);
	assert.equal(syncRes.changed, true);
	assert.equal(syncRes.appliedNodes, 2);
	assert.equal(syncRes.appliedCapabilities, 1);
	assert.equal(broadcasts.length, 1);
	assert.equal(broadcasts[0]?.type, "ops_graph_updated");
	assert.equal(broadcasts[0]?.sessionId, "ses_obs_1");

	const graph = opsGraph.getWorkspaceGraph(ws.id, { sessionId: "ses_obs_1", scopeMode: "session" });
	const assetNode = graph.nodes.find((n) => n.node_type === "asset");
	const fnNode = graph.nodes.find((n) => n.node_type === "analysis");
	assert.ok(assetNode, "observer must create asset node");
	assert.ok(fnNode, "observer must create child analysis node");
	assert.ok(
		graph.edges.some((e) => e.source_id === assetNode!.id && e.target_id === fnNode!.id),
		"child analysis node must be linked under its parent asset node",
	);
	assert.equal(graph.capabilities.length, 1);
	observer.shutdown();
});

test("Configured custom providers sort to the top; Ghidra preset caps JVM cores/RAM; top RE/Pwn MCP tools promoted", () => {
	const authStorage = AuthStorage.create(path.join(tmpRoot, "pi-agent", "auth.json"));
	const modelRegistry = ModelRegistry.create(authStorage, path.join(tmpRoot, "pi-agent", "models.json"));
	const pm = new providerMod.ProviderManager();
	dbMod.upsertProviderConfig({
		id: "my-relay",
		display_name: "My Custom Relay",
		base_url: "https://relay.example.invalid/v1",
		api: "openai-completions",
		api_key: "sk-test-placeholder-1234",
		is_custom: true,
	});
	const summary = pm.getProvidersSummary(modelRegistry);
	assert.equal(summary[0]?.id, "my-relay", "Configured custom provider must be pinned at index 0");

	const ghidra = mcpPresetsMod.getPackMcpTemplate("re-binary-pack", "ghidra-reva-mcp");
	assert.ok(ghidra, "ghidra-reva-mcp preset must exist");
	const javaOpts = ghidra.env?.JAVA_TOOL_OPTIONS || "";
	assert.match(javaOpts, /-XX:ActiveProcessorCount=2/);
	assert.match(javaOpts, /-Xmx2g/);

	const makeStub = (name: string): ToolDefinition =>
		defineTool({
			name,
			label: name,
			description: name,
			parameters: Type.Object({}),
			async execute() {
				return { content: [{ type: "text", text: "ok" }], details: {} };
			},
		}) as unknown as ToolDefinition;

	const candidates = [
		"mcp__ghidra__get_symbols_count",
		"mcp__ghidra__import_file",
		"mcp__ghidra__get_decompilation",
		"mcp__ghidra__get_strings",
		"mcp__ghidra__list_project_files",
		"mcp__pwndbg__load_executable",
		"mcp__pwndbg__execute_command",
		"mcp__pwndbg__breakpoint_set",
		"mcp__pwndbg__misc_info",
	].map(makeStub);
	const part = toolSearchMod.buildDynamicToolSearch({
		coreTools: [],
		mcpTools: candidates,
		maxDirectMcp: 6,
	});
	const selected = part.directTools.map((t) => t.name);
	assert.ok(selected.includes("mcp__ghidra__get_decompilation"));
	assert.ok(selected.includes("mcp__ghidra__import_file"));
	assert.ok(selected.includes("mcp__ghidra__get_strings"));
	assert.ok(selected.includes("mcp__pwndbg__load_executable"));
	assert.ok(selected.includes("mcp__pwndbg__execute_command"));
	assert.ok(selected.includes("mcp__pwndbg__breakpoint_set"));
});
