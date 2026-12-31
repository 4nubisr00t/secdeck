// M4 & Settings 收口 Verification Suite:
// - Persisted multi-provider fallback pools (PUT /api/model-routing) & per-provider concurrency caps (PUT /api/runtime/scheduler/config)
// - Non-security default skill hygiene (NON_SECURITY_DEFAULT_OFF filters noise without deleting disk files)
// - M4-1 Mini-Eval Engine: 10-task benchmark manifest, CTFJudge stage milestone scoring, budget checks, baseline delta comparison
// - M4-2 Zero-Noise Frontier Radar: Atom XML parsing, relevance ranking, <=8 hard cap, seen-state deduplication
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
const evalMod = await import("../server/eval/mini-eval-engine.ts");
const radarMod = await import("../server/eval/frontier-radar.ts");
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

test("M4-1 Mini-Eval Engine: loads 10-task benchmark, scores stage milestones, compares baselines & writes reports", () => {
	const manifestPath = path.resolve(process.cwd(), "evals", "mini_benchmark.json");
	const manifest = evalMod.loadMiniBenchmark(manifestPath);
	assert.equal(manifest.tasks.length, 10);

	const t0 = manifest.tasks[0];
	// Partial progress (2 of 4 milestones -> 0.40 score, not solved)
	const partial = evalMod.scoreTaskRun(t0, {
		taskId: t0.id,
		transcriptText: "Found main entry at 0x401200 and xor checksum mask loop",
		turnsUsed: 12,
		tokensUsed: 30_000,
		durationMs: 12_000,
		cacheHitRatio: 0.92,
		toolCalls: 10,
		toolErrors: 1,
	});
	assert.equal(partial.solved, false);
	assert.equal(partial.milestoneScore, 0.4);
	assert.equal(partial.passBudget, true);

	// Full solve within budget
	const full = evalMod.scoreTaskRun(t0, {
		taskId: t0.id,
		transcriptText: "Found main 0x401200, recovered xor mask, wrote python solver script, live run printed UNLOCKED",
		turnsUsed: 15,
		tokensUsed: 48_000,
		durationMs: 18_000,
		cacheHitRatio: 0.95,
		toolCalls: 12,
		toolErrors: 0,
	});
	assert.equal(full.solved, true);
	assert.equal(full.milestoneScore, 1);
	assert.equal(full.passBudget, true);

	// Over-budget check
	const overBudget = evalMod.scoreTaskRun(t0, {
		taskId: t0.id,
		transcriptText: "main xor python UNLOCKED",
		turnsUsed: t0.budget.maxTurns + 5,
		tokensUsed: t0.budget.maxTokens + 1000,
		durationMs: 10_000,
		cacheHitRatio: 0.5,
		toolCalls: 20,
		toolErrors: 4,
	});
	assert.equal(overBudget.passBudget, false);

	const baseReport = evalMod.aggregateEvalSuiteReport({
		runLabel: "baseline-v1",
		manifest,
		mode: "dry-run",
		provider: "test",
		model: "m1",
		results: [partial],
	});
	const candReport = evalMod.aggregateEvalSuiteReport({
		runLabel: "candidate-v2",
		manifest,
		mode: "dry-run",
		provider: "test",
		model: "m2",
		results: [full],
	});
	const cmp = evalMod.compareEvalReports(baseReport, candReport);
	assert.equal(cmp.deltaMilestoneScore, 0.6);
	assert.equal(cmp.deltaSolveRate, 1);
	assert.equal(cmp.improvements.length, 1);
	assert.equal(cmp.regressions.length, 0);

	const outDir = path.join(tmpRoot, "eval_out");
	const saved = evalMod.saveEvalReportFiles(outDir, candReport, cmp);
	assert.equal(fs.existsSync(saved.jsonPath), true);
	assert.equal(fs.existsSync(saved.mdPath), true);
	assert.match(fs.readFileSync(saved.mdPath, "utf8"), /Baseline Comparison/);
});

test("M4-2 Frontier Radar: parses Atom feeds, ranks high-signal items, enforces <=8 cap, and deduplicates across runs", async () => {
	const entriesXml = Array.from({ length: 12 }, (_, i) => {
		const isNoise = i >= 10;
		const title = isNoise
			? `Weekly NFT marketing wallpaper roundup #${i}`
			: `Blackboard Multi-Agent Security Agent Benchmark & Observation Masking #${i}`;
		const summary = isNoise
			? "Generic seo merch news"
			: "Hierarchical leader/worker orchestration with KV cache compaction, MCP sandbox, and binary analysis harness.";
		return [
			"<entry>",
			`<id>urn:radar:item-${i}</id>`,
			`<title>${title}</title>`,
			`<link href="https://example.org/radar/${i}"/>`,
			`<updated>2026-12-30T10:00:00Z</updated>`,
			`<summary>${summary}</summary>`,
			"</entry>",
		].join("");
	}).join("\n");

	const mockXml = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom">${entriesXml}</feed>`;
	const statePath = path.join(tmpRoot, "radar_seen.json");

	const digest1 = await radarMod.runFrontierRadar({
		feeds: [{ name: "Mock Security Agent Feed", url: "https://mock.local/feed.atom", kind: "atom" }],
		statePath,
		fetcher: async () => mockXml,
	});
	assert.equal(digest1.totalFetched, 12);
	assert.equal(digest1.selected.length, radarMod.MAX_RADAR_ITEMS_PER_DIGEST, "Must strictly cap digest at 8 items");
	assert.ok(digest1.selected.every((item) => !item.title.includes("NFT")));
	assert.equal(digest1.selected[0].adoptionTag, "参考/可借鉴");

	const mdPath = radarMod.saveRadarDigestFile(path.join(tmpRoot, "radar_out"), digest1);
	assert.equal(fs.existsSync(mdPath), true);
	assert.match(fs.readFileSync(mdPath, "utf8"), /\[参考\/可借鉴\]/);

	// Second run on same feed must deduplicate all 8 already-seen items
	const digest2 = await radarMod.runFrontierRadar({
		feeds: [{ name: "Mock Security Agent Feed", url: "https://mock.local/feed.atom", kind: "atom" }],
		statePath,
		fetcher: async () => mockXml,
	});
	assert.equal(digest2.skippedSeen, 8);
	assert.equal(digest2.selected.length, 2, "Only the 2 remaining unseen high-signal items should appear");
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

	// 1. Coordinator ("general"): MUST expose read/ls/grep/find + spawn_subagent/spawn_leader/monitor_start/bg_exec/tool_search/tool_invoke, NO foreground bash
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
	assert.ok(coordTools.has("ls"), "general must have ls");
	assert.ok(coordTools.has("grep"), "general must have safe grep");
	assert.ok(coordTools.has("spawn_subagent"), "general MUST have spawn_subagent");
	assert.ok(coordTools.has("spawn_leader"), "general MUST have spawn_leader");
	assert.ok(coordTools.has("monitor_start"), "general MUST have monitor_start");
	assert.ok(coordTools.has("bash"), "general retains full bash execution capability");
	assert.ok(coordTools.has("bg_exec"), "general retains bg_exec for daemons/auto-submitters");
	assert.ok(coordTools.has("tool_search"), "general MUST have tool_search");
	assert.ok(coordTools.has("tool_invoke"), "general MUST have tool_invoke");

	// Verify sighted async CanvasObserver emits rate-limited non-blocking orchestration advisories (zero mechanical blocks)
	const { CanvasObserver } = await import("../server/canvas-observer.js");
	const { OpsGraphManager } = await import("../server/ops-graph.js");
	const advisories: string[] = [];
	const obsGraph = new OpsGraphManager();
	const sightedObs = new CanvasObserver({
		modelRegistry: { getAvailable: () => [], hasConfiguredAuth: () => false, find: () => undefined } as unknown as import("@mariozechner/pi-coding-agent").ModelRegistry,
		opsGraph: obsGraph,
		broadcastWorkspaceEvent: () => {},
		advisoryCooldownMs: 60_000,
		onAdvisory: (ev) => {
			advisories.push(ev.advisory);
		},
		completeFn: async () =>
			JSON.stringify({
				ops: [],
				advisory: "检测到音频隐写存在频谱/第三声道/语音三条独立假设，建议用 spawn_subagent(async: true) 并行分叉探索。",
			}),
	});
	const sampleMsgs = [
		{ role: "user", content: "分析音频" },
		{
			role: "assistant",
			content: [
				{ type: "toolCall", name: "bash", arguments: { command: "python3 analyze.py" } },
				{ type: "text", text: "准备串行尝试频谱、第三声道与语音识别。" },
			],
		},
		{ role: "toolResult", toolName: "bash", content: "done", isError: false },
	];
	const firstSync = await sightedObs.syncSessionNow(ws.id, "ses_coord_tools_check", sampleMsgs, undefined, {
		streamKey: "sub_audio_tree_1",
		roleLabel: "misc-crack",
	});
	assert.match(firstSync.advisory || "", /spawn_subagent/);
	assert.equal(advisories.length, 1);
	// Second immediate call within cooldown must NOT spam duplicate advisory
	const secondSync = await sightedObs.syncSessionNow(
		ws.id,
		"ses_coord_tools_check",
		[...sampleMsgs, { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: "python3 step2.py" } }] }],
		undefined,
		{ streamKey: "sub_audio_tree_1", roleLabel: "misc-crack" },
	);
	assert.equal(secondSync.advisory, undefined, "advisory cooldown must suppress immediate duplicate nagging");
	assert.equal(advisories.length, 1);
	sightedObs.shutdown();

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

	// 2. Hands-on Worker ("worker"): MUST expose bash/pty_start/pty_send/spawn_subagent/board_commit_fact/tool_search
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
	assert.ok(workerTools.has("pty_start"), "worker MUST have pty_start");
	assert.ok(workerTools.has("pty_send"), "worker MUST have pty_send");
	assert.ok(workerTools.has("spawn_subagent"), "worker MUST have spawn_subagent");
	assert.ok(workerTools.has("board_commit_fact"), "worker MUST have board_commit_fact");
	assert.ok(workerTools.has("tool_search"), "worker MUST have tool_search");
	assert.ok(workerTools.has("tool_invoke"), "worker MUST have tool_invoke");
});

test("Regression: Windows host Git Bash excludes WSL stub, DeepSeek V4 vision enabled, local-fast isolated, subagent CanvasObserver anchors under branchNodeId, and uncapped turns", async () => {
	const { findWindowsGitBash } = await import("../server/execution-backend.js");
	const { inferVisionSupport } = await import("../server/provider-manager.js");
	const { isLocalOnlyProvider } = await import("../server/role-profiles.js");
	const { CanvasObserver } = await import("../server/canvas-observer.js");
	const { OpsGraphManager } = await import("../server/ops-graph.js");
	const { upsertOpsNode, listOpsEdgesByWorkspace } = await import("../server/db.js");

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

	// 6. CanvasObserver tracks independent subagent streamKeys and anchors new nodes under branchNodeId
	const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-obs-sub-"));
	try {
		const { insertWorkspace } = await import("../server/db.js");
		const ws = insertWorkspace({
			name: "Observer Subagent Test",
			slug: `obs-sub-${Date.now()}`,
			root_dir: wsDir,
		});
		const opsGraph = new OpsGraphManager();
		opsGraph.ensureScopeNodes(ws.id);
		const branchNodeId = `branch_test_${Date.now()}`;
		upsertOpsNode({
			id: branchNodeId,
			workspace_id: ws.id,
			session_id: "ses_parent_obs",
			node_type: "intent",
			subtype: "deep_dive",
			label: "media-forensics",
			status: "in_progress",
			summary: "分析视频与图片线索",
		});

		const broadcasts: unknown[] = [];
		const observer = new CanvasObserver({
			modelRegistry: {
				getAvailable: () => [],
				hasConfiguredAuth: () => false,
				find: () => undefined,
			} as unknown as import("@mariozechner/pi-coding-agent").ModelRegistry,
			opsGraph,
			broadcastWorkspaceEvent: (_wsId, ev) => broadcasts.push(ev),
			completeFn: async () =>
				JSON.stringify({
					ops: [
						{
							action: "upsert_node",
							node_type: "analysis",
							label: "发现芯片型号 XC500 与 PROMETHEUS",
							summary: "视频第 15 帧 OCR 与视觉复核均证实 XC500 / PROMETHEUS。",
							status: "confirmed",
						},
					],
				}),
		});

		const subMsgs = [
			{ role: "user", content: "分析视频帧" },
			{
				role: "assistant",
				content: [
					{ type: "toolCall", name: "read", arguments: { path: "frames/f_15.png" } },
					{ type: "text", text: "确认画面中包含 XC500 / EVT 与 PROMETHEUS 大字。" },
				],
			},
			{ role: "toolResult", toolName: "read", content: "Read image file [image/png]", isError: false },
		];
		const res = await observer.syncSessionNow(ws.id, "ses_parent_obs", subMsgs, undefined, {
			streamKey: "sub_run_obs_1",
			preferredParentNodeId: branchNodeId,
			roleLabel: "media-forensics",
		});
		assert.equal(res.changed, true);
		assert.equal(res.appliedNodes, 1);
		assert.ok(broadcasts.length >= 1);

		const edges = listOpsEdgesByWorkspace(ws.id);
		assert.ok(
			edges.some((e) => e.source_id === branchNodeId),
			"Subagent-observed node must be anchored directly under the subagent's branchNodeId",
		);
		observer.shutdown();
	} finally {
		fs.rmSync(wsDir, { recursive: true, force: true });
	}
});
