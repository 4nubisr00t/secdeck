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
