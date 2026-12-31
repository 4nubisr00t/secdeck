// M4 & Settings 收口 Verification Suite:
// - Persisted multi-provider fallback pools (PUT /api/model-routing) & per-provider concurrency caps (PUT /api/runtime/scheduler/config)
// - Non-security default skill hygiene (NON_SECURITY_DEFAULT_OFF filters noise without deleting disk files)
// - PiEngineAdapter real session active tools + recursive subagent_runs lineage persistence
// - Host regression checks (Git Bash, vision support, local-only providers, uncapped turns)
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m4-test-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const arsenalDir = path.join(tmpRoot, "arsenal");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(piDir, { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "skills"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "kb"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "packs"), { recursive: true });

// Seed one noisy non-security skill and one security skill to verify default-off hygiene
fs.writeFileSync(
	path.join(arsenalDir, "skills", "video-understanding.md"),
	"---\nname: video-understanding\ndescription: Summarize local videos\n---\n# Video",
	"utf8",
);
fs.writeFileSync(
	path.join(arsenalDir, "skills", "binary-checksec.md"),
	"---\nname: binary-checksec\ndescription: ELF mitigation triage\n---\n# Checksec",
	"utf8",
);

process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.HOST = "127.0.0.1";
process.env.PORT = "0";

const dbMod = await import("../server/db.ts");
const safeFsMod = await import("../server/safe-fs-tools.ts");
const indexMod = await import("../server/index.ts");

const { app, runtime } = indexMod;

after(async () => {
	await runtime.shutdown();
	dbMod.closeDatabase();
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
});

test("Settings APIs persist multi-provider fallback overflow pools and per-provider concurrency caps", async () => {
	const routeRes = await app.request("/api/model-routing", {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			reasoningModel: "helunox::astra-6.3",
			fastModel: "deepseek::deepseek-chat",
			criticModel: "anthropic::claude-sonnet-4",
			reasoningFallbacks: ["deepseek::deepseek-reasoner", "openai::gpt-5"],
			fastFallbacks: ["helunox::fast-mini"],
			criticFallbacks: ["deepseek::deepseek-reasoner"],
		}),
	});
	assert.equal(routeRes.status, 200);
	const routeBody = (await routeRes.json()) as {
		modelRouting: {
			reasoningFallbacks?: string[];
			fastFallbacks?: string[];
			criticFallbacks?: string[];
		};
	};
	assert.deepEqual(routeBody.modelRouting.reasoningFallbacks, ["deepseek::deepseek-reasoner", "openai::gpt-5"]);
	assert.deepEqual(routeBody.modelRouting.fastFallbacks, ["helunox::fast-mini"]);
	assert.deepEqual(routeBody.modelRouting.criticFallbacks, ["deepseek::deepseek-reasoner"]);

	const schedRes = await app.request("/api/runtime/scheduler/config", {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			maxGlobalConcurrent: 14,
			defaultPerProviderConcurrent: 5,
			maxPerWorkspaceConcurrent: 9,
			providerLimits: { helunox: 8, deepseek: 4 },
		}),
	});
	assert.equal(schedRes.status, 200);
	const schedBody = (await schedRes.json()) as {
		scheduler: {
			globalLimit: number;
			providers: Array<{ provider: string; limit: number }>;
		};
	};
	assert.equal(schedBody.scheduler.globalLimit, 14);
	assert.equal(schedBody.scheduler.providers.find((p) => p.provider === "helunox")?.limit, 8);
	assert.equal(schedBody.scheduler.providers.find((p) => p.provider === "deepseek")?.limit, 4);

	const persisted = dbMod.getAppSetting<{ providerLimits?: Record<string, number> }>("runtime_scheduler_config");
	assert.equal(persisted?.providerLimits?.helunox, 8);
	assert.equal(persisted?.providerLimits?.deepseek, 4);
});

test("Skill hygiene: non-security skills default OFF while security skills remain ON", () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);
	runtime.skillRegistry.invalidateCache();
	const { skills } = runtime.skillRegistry.listWorkspaceSkillBundles(ws.id);
	const videoSkill = skills.find((s) => s.name === "video-understanding");
	const secSkill = skills.find((s) => s.name === "binary-checksec");
	assert.ok(videoSkill);
	assert.ok(secSkill);
	assert.equal(videoSkill.enabled, false, "non-security skill must default OFF");
	assert.equal(secSkill.enabled, true, "security skill must stay ON");
});

test("Safe pure-Node grep & find skip binary files and return fast without external rg/fd", async () => {
	const dir = path.join(tmpRoot, "safe_fs_sample");
	fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
	fs.writeFileSync(path.join(dir, "notes.txt"), "hello\nbrowser playwright ready\nend\n", "utf8");
	fs.writeFileSync(path.join(dir, "sub", "firmware.bin"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x00, 0x62, 0x72, 0x6f, 0x77, 0x73, 0x65, 0x72]));

	const tools = safeFsMod.createSafeFsTools(dir) as unknown as Array<{ name: string; execute: Function }>;
	const grepTool = tools.find((t) => t.name === "grep")!;
	const findTool = tools.find((t) => t.name === "find")!;

	const t0 = Date.now();
	const grepRes = await grepTool.execute("c1", { pattern: "browser|playwright", limit: 20 });
	assert.ok(Date.now() - t0 < 2000);
	assert.match(grepRes.content[0].text, /notes\.txt:2:browser playwright ready/);
	assert.equal(grepRes.content[0].text.includes("firmware.bin"), false, "binary files must be skipped");

	const findRes = await findTool.execute("c2", { pattern: "*.txt" });
	assert.match(findRes.content[0].text, /notes\.txt/);
});

test("PiEngineAdapter real session active tools: NEVER strips customTools when builtinToolsAllowlist is set", async () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);
	const { SessionManager } = await import("@mariozechner/pi-coding-agent");
	const { createSubagentTools } = await import("../server/subagent-runner.ts");

	const makeExtra = (sessionId: string) =>
		createSubagentTools({
			workspaceId: ws.id,
			parentSessionId: sessionId,
			agentFactory: runtime.agentFactory,
			deferredCoordinator: runtime.deferredCoordinator,
			emitToParent: () => {},
		});

	// 1. Root ("general"): unified tree tool table exposes read/ls/grep/find + subagent_spawn/monitor_start/bg_exec/tool_search/tool_invoke
	const coordCreated = await runtime.agentFactory.createSession({
		mode: "main",
		workspace: ws,
		sessionId: "ses_coord_tools_check",
		subagentRunId: null,
		sessionManager: SessionManager.inMemory(ws.root_dir),
		emit: () => {},
		roleProfileId: "general",
		extraTools: makeExtra("ses_coord_tools_check"),
	});
	const coordTools = new Set(coordCreated.session.getActiveToolNames());
	coordCreated.session.dispose();
	assert.ok(coordTools.has("read"), "general must have read");
	assert.ok(coordTools.has("write"), "general MUST have direct write");
	assert.ok(coordTools.has("edit"), "general MUST have direct edit");
	assert.ok(coordTools.has("load_skill"), "general must have load_skill");
	assert.ok(coordTools.has("kb_search"), "general MUST have direct kb_search");
	assert.ok(coordTools.has("kb_show"), "general MUST have direct kb_show");
	assert.ok(coordTools.has("kb_add"), "general MUST have direct kb_add");
	assert.ok(coordTools.has("board_recall"), "general MUST have direct board_recall");
	assert.ok(coordTools.has("board_doc"), "general MUST have direct board_doc");
	assert.ok(coordTools.has("subagent_spawn"), "general MUST have subagent_spawn");
	assert.ok(coordTools.has("subagent_fork"), "general MUST have subagent_fork");
	assert.ok(coordTools.has("send_message"), "general MUST have send_message");
	assert.ok(coordTools.has("interrupt_agent"), "general MUST have interrupt_agent");
	assert.ok(coordTools.has("list_agents"), "general MUST have list_agents");
	assert.ok(coordTools.has("peek_agent"), "general MUST have peek_agent");
	assert.equal(coordTools.has("spawn_subagent"), false, "legacy alias must not be exposed");
	assert.ok(coordTools.has("bash"), "general retains full bash execution capability");
	assert.ok(coordTools.has("board_commit_fact"), "general MUST have board_commit_fact");
	assert.ok(coordTools.has("tool_search"), "general MUST have tool_search");
	assert.ok(coordTools.has("tool_invoke"), "general MUST have tool_invoke");
	assert.ok(coordTools.size <= 24, `active tool table must stay <=24, got ${coordTools.size}`);
	assert.equal(coordTools.has("monitor_start"), false, "non-core tools are deferred behind tool_search");
	assert.equal(coordTools.has("bg_exec"), false, "non-core tools are deferred behind tool_search");

	// Verify recursive subagent_runs tree lineage (parent_run_id + depth) persists cleanly
	const { insertSubagentRun, getSubagentRunById } = await import("../server/db.js");
	const treeSess = runtime.createSessionRecord(ws, "Recursive Tree Lineage Session", "general");
	const parentRun = insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: treeSess.id,
		role: "misc-root",
		task: "Crack audio stego",
		depth: 1,
	});
	const childRun = insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: treeSess.id,
		parent_run_id: parentRun.id,
		depth: 2,
		role: "misc-spectrogram",
		task: "Analyze spectrogram hypothesis",
	});
	const loadedChild = getSubagentRunById(childRun.id);
	assert.equal(loadedChild?.parent_run_id, parentRun.id);
	assert.equal(loadedChild?.depth, 2);

	// 2. Hands-on Worker ("worker"): MUST expose bash/pty_start/pty_send/subagent_spawn/board_commit_fact/tool_search
	const workerCreated = await runtime.agentFactory.createSession({
		mode: "main",
		workspace: ws,
		sessionId: "ses_worker_tools_check",
		subagentRunId: null,
		sessionManager: SessionManager.inMemory(ws.root_dir),
		emit: () => {},
		roleProfileId: "worker",
		extraTools: makeExtra("ses_worker_tools_check"),
	});
	const workerTools = new Set(workerCreated.session.getActiveToolNames());
	workerCreated.session.dispose();
	assert.ok(workerTools.has("bash"), "worker MUST have bash");
	assert.ok(workerTools.has("write"), "worker MUST have direct write");
	assert.ok(workerTools.has("edit"), "worker MUST have direct edit");
	assert.ok(workerTools.has("kb_search"), "worker MUST have direct kb_search");
	assert.ok(workerTools.has("kb_show"), "worker MUST have direct kb_show");
	assert.ok(workerTools.has("kb_add"), "worker MUST have direct kb_add");
	assert.ok(workerTools.has("board_recall"), "worker MUST have direct board_recall");
	assert.ok(workerTools.has("board_doc"), "worker MUST have direct board_doc");
	assert.ok(workerTools.has("subagent_spawn"), "worker MUST have subagent_spawn");
	assert.equal(workerTools.has("spawn_subagent"), false, "worker must not see legacy alias");
	assert.ok(workerTools.has("board_commit_fact"), "worker MUST have board_commit_fact");
	assert.ok(workerTools.has("tool_search"), "worker MUST have tool_search");
	assert.ok(workerTools.has("tool_invoke"), "worker MUST have tool_invoke");
	assert.ok(workerTools.size <= 24, `worker active tool table must stay <=24, got ${workerTools.size}`);
	assert.deepEqual([...workerTools].sort(), [...coordTools].sort(), "Root/child core tool table is identical");
});

test("Regression: Windows host Git Bash excludes WSL stub, DeepSeek V4 vision enabled, local-fast isolated, and uncapped turns", async () => {
	const { findWindowsGitBash } = await import("../server/execution-backend.js");
	const { inferVisionSupport } = await import("../server/provider-manager.js");
	const { isLocalOnlyProvider } = await import("../server/role-profiles.js");

	// 1. Windows host bash MUST never resolve WSL's System32\bash.exe or WindowsApps\bash.exe
	if (process.platform === "win32") {
		const gitBash = findWindowsGitBash(true);
		if (gitBash) {
			assert.doesNotMatch(gitBash, /[\\/](?:system32|sysnative|windowsapps)[\\/]bash\.exe$/i);
		}
	}

	// 2. Multimodal vision inference covers DeepSeek V4 / Grok-4 / GPT-6
	assert.deepEqual(inferVisionSupport("deepseek-v4.1-flash", "opencode-go"), ["text", "image"]);
	assert.deepEqual(inferVisionSupport("deepseek-v4.1-flash-1214", "helunox"), ["text", "image"]);
	assert.deepEqual(inferVisionSupport("grok-4.7", "opencode-go"), ["text", "image"]);

	// 3. Local-only providers are identified so automatic fallbacks never route silently to local Ollama
	assert.equal(isLocalOnlyProvider("local-fast"), true);
	assert.equal(isLocalOnlyProvider("ollama"), true);
	assert.equal(isLocalOnlyProvider("opencode-go"), false);
	assert.equal(isLocalOnlyProvider("helunox"), false);

	// 4. DefaultResourceLoader uses noExtensions: true so zombie .pi-pentest/extensions/scope-guard.ts never loads
	const repoRoot = process.cwd();
	const factorySrc = fs.readFileSync(path.join(repoRoot, "server", "agent-factory.ts"), "utf8");
	assert.match(factorySrc, /noExtensions:\s*true/);
	assert.doesNotMatch(factorySrc, /maxToolCallsPerRun:\s*120/);

	// 5. Subagent runner has no hardcoded 80-turn kill and starts in ws.root_dir
	const runnerSrc = fs.readFileSync(path.join(repoRoot, "server", "subagent-runner.ts"), "utf8");
	assert.doesNotMatch(runnerSrc, /defaultTurnsByArchetype/);
	assert.match(runnerSrc, /workingDir:\s*ws\.root_dir/);
	assert.match(runnerSrc, /subagent_milestone/);
});
