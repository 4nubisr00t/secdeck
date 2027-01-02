// Milestone 7A-1 acceptance guards: multi-skill node binding, grouped SkillRegistry catalog
// with legacy root_path migration, static <kb_catalog> + Root-only live lessons (KV-cache safety),
// 50-skill quality gate, cleanup/privacy scan, dual-repo sync, NOTICE compliance, red lines.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLED_ARSENAL = path.join(REPO_ROOT, "sec-arsenal");

// ── Isolate every persisted artifact BEFORE importing server modules ──
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "m7a-arsenal-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const wsRoot = path.join(tmpRoot, "ws");
for (const d of [dataDir, piDir, wsRoot]) fs.mkdirSync(d, { recursive: true });

process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = BUNDLED_ARSENAL;
process.env.WORKBENCH_LOCAL_PRESETS_FILE = path.join(tmpRoot, "no-local-presets.json");
delete process.env.SEC_ARSENAL_KB_DIR;
delete process.env.SEC_ARSENAL_KB_ENTRIES_DIR;
delete process.env.WORKBENCH_KB_ENTRIES_DIR;

const dbMod = await import("../server/db.ts");
const wsMod = await import("../server/workspace-manager.ts");
const opsMod = await import("../server/ops-graph.ts");
const skillMod = await import("../server/skill-registry.ts");
const turnCtxMod = await import("../server/runtime/turn-context.ts");
const launcherMod = await import("../server/agent-tree/node-launcher.ts");
const treeToolsMod = await import("../server/agent-tree/tree-tools.ts");
const registryMod = await import("../server/agent-tree/node-registry.ts");
const deferredMod = await import("../server/deferred-coordinator.ts");

const coordinators: Array<{ stop: () => void }> = [];

after(() => {
	for (const active of registryMod.listActiveNodes()) {
		try {
			registryMod.unregisterActiveNode(active.runId, "test_finished");
		} catch (err) {
			console.warn("[m7a-test] unregister skipped", err instanceof Error ? err.message : String(err));
		}
	}
	for (const c of coordinators) {
		try {
			c.stop();
		} catch (err) {
			console.warn("[m7a-test] coordinator stop skipped", err instanceof Error ? err.message : String(err));
		}
	}
	try {
		dbMod.closeDatabase();
	} catch (err) {
		console.warn("[m7a-test] db close skipped", err instanceof Error ? err.message : String(err));
	}
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	} catch (err) {
		console.warn("[m7a-test] tmp cleanup skipped", err instanceof Error ? err.message : String(err));
	}
});

// ── helpers ──

function walkFiles(root: string): string[] {
	const out: string[] = [];
	if (!fs.existsSync(root)) return out;
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		const full = path.join(root, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(full));
		else if (entry.isFile()) out.push(full);
	}
	return out;
}

function countLines(file: string): number {
	const text = fs.readFileSync(file, "utf8");
	const lines = text.split(/\r?\n/);
	if (lines[lines.length - 1] === "") lines.pop();
	return lines.length;
}

function sha256(file: string): string {
	return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function makeWorkspace(tag: string) {
	const root = path.join(tmpRoot, `ws-${tag}`);
	fs.mkdirSync(root, { recursive: true });
	const ws = wsMod.createWorkspace({ name: `m7a-${tag}`, rootDir: root });
	new opsMod.OpsGraphManager().ensureScopeNodes(ws.id);
	return ws;
}

function makeSession(workspaceId: string) {
	return dbMod.insertSession({
		workspace_id: workspaceId,
		title: "m7a-session",
		session_file: path.join(tmpRoot, `m7a-session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jsonl`),
		provider: "fake-provider",
		model: "fake-model",
	});
}

interface CapturedPrompt {
	text: string;
	opts: Record<string, unknown>;
}

function makeFakeFactory() {
	const prompts: CapturedPrompt[] = [];
	const factory = {
		prompts,
		resolveTierModel: () => undefined,
		async createSession(o: any) {
			const session: any = {
				model: { provider: o.provider || "fake-provider", id: o.modelId || "fake-model", contextWindow: 128000 },
				messages: [] as any[],
				sessionFile: o.sessionManager?.getSessionFile?.(),
				isStreaming: false,
				subscribe: () => () => {},
				async prompt(text: string) {
					prompts.push({ text, opts: o });
					session.messages.push({ role: "user", content: text });
					session.messages.push({ role: "assistant", content: [{ type: "text", text: "FAKE_E2E_DONE" }] });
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

function makeDeps(workspaceId: string, parentSessionId: string, extra: Record<string, unknown> = {}) {
	const coordinator = new deferredMod.DeferredResultCoordinator();
	coordinators.push(coordinator);
	coordinator.setDeliverHandler(async () => {});
	return {
		workspaceId,
		parentSessionId,
		parentRunId: null as string | null,
		depth: 0,
		deferredCoordinator: coordinator,
		emitToParent: () => {},
		broadcastWorkspaceEvent: () => {},
		...extra,
	} as Record<string, any>;
}

function extractBlock(text: string, tag: string): string {
	// Require a newline right after the opening tag so inline backticked mentions
	// in the discipline templates (e.g. "`<kb_catalog>`") are never mistaken for the real block.
	const m = new RegExp(`<${tag}[^>]*>\\n[\\s\\S]*?\\n</${tag}>`).exec(text);
	assert.ok(m, `missing <${tag}> block`);
	return m[0];
}

// ═══════════════════════════════════════════════════════════════════════════
// Guard B: grouped SkillRegistry discovery + legacy root_path migration
// ═══════════════════════════════════════════════════════════════════════════

test("Guard B: SkillRegistry migrates a legacy skills/core root_path to skills/ and emits the grouped 50-skill catalog", () => {
	const ws = makeWorkspace("registry");
	const legacyCore = path.join(BUNDLED_ARSENAL, "skills", "core");
	dbMod.insertSkillSource({
		bundle_id: "sec-arsenal",
		name: "SEC Arsenal Skills",
		root_path: legacyCore,
		mode: "reference",
		default_enabled: true,
		is_builtin: true,
	});
	const registry = new skillMod.SkillRegistry();
	const view = registry.listWorkspaceSkillBundles(ws.id);

	const rows = dbMod.listSkillSources().filter((s: any) => s.bundle_id === "sec-arsenal");
	assert.equal(rows.length, 1, "exactly one sec-arsenal source row");
	assert.equal(path.resolve(rows[0].root_path), path.resolve(BUNDLED_ARSENAL, "skills"), "legacy root_path must be migrated");
	assert.equal(Boolean(rows[0].is_builtin), true);
	assert.equal(view.skills.filter((s: any) => s.bundleId === "sec-arsenal").length, 50, "all 50 skills must be discovered after migration");

	const catalog = registry.buildCoreSkillCatalog(ws.id);
	assert.match(catalog, /<skill_catalog count="50">/);
	for (const header of [
		"[Root 战役指挥与自进化]",
		"[Node 阶段与战术指挥]",
		"[资产测绘与报告交付]",
		"[Web · SRC 黑盒专项]",
		"[白盒代码审计]",
		"[移动与云原生]",
		"[内网 · 密码 · 取证 · 杂项]",
		"[Pwn · 二进制利用]",
		"[Reverse · 逆向分析]",
	]) {
		assert.ok(catalog.includes(header), `grouped catalog missing ${header}`);
	}
	assert.equal(catalog.split(/\r?\n/).filter((l) => l.startsWith("- ")).length, 50);
	assert.ok(catalog.includes("Root 首轮仅加载 1 个战役 Skill（cmd-*）"));
	assert.ok(catalog.includes("- cmd-src-pentest:"));
	assert.ok(catalog.includes("- root-self-evolve:"));

	// Second registry on an already-migrated DB must not duplicate rows.
	const registry2 = new skillMod.SkillRegistry();
	registry2.listWorkspaceSkillBundles(ws.id);
	assert.equal(dbMod.listSkillSources().filter((s: any) => s.bundle_id === "sec-arsenal").length, 1);

	// Shared fixture for Guard A / Guard C below.
	shared.registry = registry;
	shared.ws = ws;
});

const shared: { registry?: InstanceType<typeof skillMod.SkillRegistry>; ws?: any } = {};

// ═══════════════════════════════════════════════════════════════════════════
// Guard A: 1~3 orthogonal skills per node, hard cap, explicit errors, 24K budget
// ═══════════════════════════════════════════════════════════════════════════

test("Guard A1: spawn/fork schemas expose skills[] alongside skill, and 4 skills / unknown skills are rejected explicitly", async () => {
	const registry = shared.registry!;
	const ws = shared.ws!;
	const ses = makeSession(ws.id);
	const deps = makeDeps(ws.id, ses.id, { agentFactory: makeFakeFactory(), skillRegistry: registry });

	const tools = treeToolsMod.createSubagentTools(deps as never) as any[];
	for (const name of ["subagent_spawn", "subagent_fork"]) {
		const tool = tools.find((t) => t.name === name);
		assert.ok(tool, `${name} must exist`);
		const props = (tool.parameters as any).properties;
		assert.ok(props.skills, `${name} schema must expose skills`);
		assert.ok(props.skill, `${name} schema must keep skill for backward compatibility`);
	}
	const spawnTool = tools.find((t) => t.name === "subagent_spawn");

	const tooMany = await spawnTool.execute("m7a-too-many", {
		label: "too-many",
		task: "should be rejected",
		skills: ["web-recon", "web-auth-session", "web-business-logic", "web-injection-rce"],
	});
	assert.equal(tooMany.isError, true);
	assert.equal(tooMany.details.ok, false);
	assert.ok(
		String(tooMany.content[0].text).includes("最多只能为单个节点绑定 3 个正交 Skill（当前传入 4 个）"),
		`4 skills must be rejected with explicit cap message, got: ${tooMany.content[0].text}`,
	);

	const missing = await spawnTool.execute("m7a-missing", {
		label: "missing-skill",
		task: "should be rejected",
		skills: ["web-auth-session", "skill-that-does-not-exist-xyz"],
	});
	assert.equal(missing.isError, true);
	assert.equal(missing.details.ok, false);
	const missingText = String(missing.content[0].text);
	assert.ok(missingText.includes("skill-that-does-not-exist-xyz"), `missing skill name must be listed, got: ${missingText}`);

	// Dedupe: skill + skills with the same name (case/space variants) collapse to one -> not a >3 rejection.
	const deduped = await launcherMod.launchNodeBranchSubagent(
		makeDeps(ws.id, ses.id, { agentFactory: makeFakeFactory(), skillRegistry: registry }) as never,
		{
			label: "dedupe",
			task: "dedupe check",
			spawnMode: "spawn",
			run_in_background: false,
			skill: " Web-Recon ",
			skills: ["web-recon", "  ", "WEB-RECON"],
		},
	);
	assert.equal(deduped.ok, true, deduped.error);
	assert.equal(dbMod.getSubagentRunById(deduped.runId)!.skill_name, "web-recon");
});

test("Guard A2: spawn binds two orthogonal skills (merged prompt + comma-joined metadata) and single skill stays compatible", async () => {
	const registry = shared.registry!;
	const ws = shared.ws!;
	const ses = makeSession(ws.id);

	// 1) two skills via `skills: [...]`
	const factory2 = makeFakeFactory();
	const res2 = await launcherMod.launchNodeBranchSubagent(
		makeDeps(ws.id, ses.id, { agentFactory: factory2, skillRegistry: registry }) as never,
		{
			label: "two-skills",
			task: "two-skill binding",
			spawnMode: "spawn",
			run_in_background: false,
			skills: ["web-auth-session", "web-business-logic"],
		},
	);
	assert.equal(res2.ok, true, res2.error);
	const prompt2 = factory2.prompts.at(-1)!.text;
	assert.ok(prompt2.includes('<primary_skills count="2" names="web-auth-session,web-business-logic">'), "merged wrapper block missing");
	assert.equal((prompt2.match(/<primary_skill name="/g) ?? []).length, 2, "both primary_skill blocks must be injected");
	assert.ok(prompt2.includes('<primary_skill name="web-auth-session"'));
	assert.ok(prompt2.includes('<primary_skill name="web-business-logic"'));
	assert.ok(prompt2.includes("</primary_skills>"));
	assert.ok(prompt2.includes('skill="web-auth-session,web-business-logic"'), "envelope skill attr must be comma-joined");
	assert.ok(prompt2.includes("web-auth-session") && prompt2.includes("web-business-logic"));
	const row2 = dbMod.getSubagentRunById(res2.runId)!;
	assert.equal(row2.skill_name, "web-auth-session,web-business-logic", "runs.skill_name must store comma-joined names");
	const node2 = dbMod.getOpsNodeById(res2.branchNodeId!)!;
	assert.equal(JSON.parse(node2.meta_json || "{}").skill, "web-auth-session,web-business-logic", "node meta.skill must store comma-joined names");

	// 2) legacy single `skill`
	const factory1 = makeFakeFactory();
	const res1 = await launcherMod.launchNodeBranchSubagent(
		makeDeps(ws.id, ses.id, { agentFactory: factory1, skillRegistry: registry }) as never,
		{
			label: "one-skill",
			task: "single skill binding",
			spawnMode: "spawn",
			run_in_background: false,
			skill: "web-recon",
		},
	);
	assert.equal(res1.ok, true, res1.error);
	const prompt1 = factory1.prompts.at(-1)!.text;
	assert.ok(prompt1.includes('<primary_skill name="web-recon"'), "single skill keeps <primary_skill name=...> wrapper");
	assert.equal(prompt1.includes("<primary_skills "), false, "single skill must not use the multi-skill wrapper");
	assert.ok(prompt1.includes('skill="web-recon"'));
	assert.equal(dbMod.getSubagentRunById(res1.runId)!.skill_name, "web-recon");

	// 3) fork also accepts skills[] (merged with skill and deduped)
	const factoryFork = makeFakeFactory();
	const resFork = await launcherMod.launchNodeBranchSubagent(
		makeDeps(ws.id, ses.id, { agentFactory: factoryFork, skillRegistry: registry }) as never,
		{
			label: "fork-two-skills",
			direction: "fork with two orthogonal skills",
			fork: true,
			spawnMode: "fork",
			run_in_background: false,
			skill: "strat-blackbox-hunt",
			skills: ["web-js-api-mining"],
		},
	);
	assert.equal(resFork.ok, true, resFork.error);
	const forkPrompt = factoryFork.prompts.at(-1)!.text;
	assert.ok(forkPrompt.includes('<primary_skills count="2" names="strat-blackbox-hunt,web-js-api-mining">'));
	assert.equal(dbMod.getSubagentRunById(resFork.runId)!.skill_name, "strat-blackbox-hunt,web-js-api-mining");
});

test("Guard A3: merged skill payload respects the 24_000-char total budget (single 12_000 cap) and marks truncation", async () => {
	const ws = shared.ws!;
	const ses = makeSession(ws.id);
	const huge = "A".repeat(30_000);
	const hugeRegistry = {
		getSingleSkill: (_workspaceId: string, name: string) => ({
			name,
			description: `stub ${name}`,
			filePath: `/virtual/${name}/SKILL.md`,
			enabled: true,
			content: huge,
		}),
	};

	const runWith = async (skillNames: string[]) => {
		const factory = makeFakeFactory();
		const res = await launcherMod.launchNodeBranchSubagent(
			makeDeps(ws.id, ses.id, { agentFactory: factory, skillRegistry: hugeRegistry }) as never,
			{
				label: "budget",
				task: "budget check",
				spawnMode: "spawn",
				run_in_background: false,
				skills: skillNames,
			},
		);
		assert.equal(res.ok, true, res.error);
		return factory.prompts.at(-1)!.text;
	};

	const one = await runWith(["huge-one"]);
	assert.ok(one.includes('<primary_skill name="huge-one"'));
	assert.ok(one.includes("...[truncated]"));
	// Count only the long "A..." runs injected as stub skill bodies (ignores stray capital A's in labels/paths).
	const countRuns = (text: string) => (text.match(/A{50,}/g) ?? []).reduce((n, s) => n + s.length, 0);
	const a1 = countRuns(one);
	assert.ok(a1 <= 12_000, `single skill payload must be capped at 12_000 chars, got ${a1}`);
	assert.ok(a1 > 11_500, `single skill payload should use its 12_000 budget, got ${a1}`);

	const two = await runWith(["huge-one", "huge-two"]);
	assert.equal((two.match(/\.\.\.\[truncated\]/g) ?? []).length, 2, "each of the 2 blocks must be truncated");
	const a2 = countRuns(two);
	assert.ok(a2 <= 24_000, `2-skill payload must stay within the 24_000 total budget, got ${a2}`);
	assert.ok(a2 > 20_000, `2-skill payload should use its budget, got ${a2}`);

	const three = await runWith(["huge-one", "huge-two", "huge-three"]);
	assert.equal((three.match(/\.\.\.\[truncated\]/g) ?? []).length, 3, "each of the 3 blocks must be truncated");
	const a3 = countRuns(three);
	assert.ok(a3 <= 24_000, `3-skill payload must stay within the 24_000 total budget, got ${a3}`);
	assert.ok(a3 > 20_000, `3-skill payload should use its budget, got ${a3}`);
	assert.ok(three.includes('<primary_skills count="3" names="huge-one,huge-two,huge-three">'));
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard C: static <kb_catalog> + Root-only live lessons (KV-cache isolation)
// ═══════════════════════════════════════════════════════════════════════════

test("Guard C: <kb_catalog> is byte-identical for Root and children; <root_live_lessons> is Root-only and hot-reloads with a 100-line hard cap", () => {
	const registry = shared.registry!;
	const ws = shared.ws!;
	const toolpackManager = { getEnabledPromptAddon: () => "" } as any;
	const addendum = (isRoot: boolean, workspaceRootDir: string) =>
		turnCtxMod.buildStaticSystemAddendum({
			workspaceId: ws.id,
			roleProfileId: isRoot ? "general" : "worker",
			workspaceRootDir,
			includeBlackboard: true,
			isRoot,
			toolpackManager,
			skillRegistry: registry,
		});

	const rootStatic = addendum(true, ws.root_dir);
	const child1 = addendum(false, ws.root_dir);
	const child2 = addendum(false, ws.root_dir);

	// Static catalog pointers
	const rootCatalog = extractBlock(rootStatic, "skill_catalog");
	const childCatalog = extractBlock(child1, "skill_catalog");
	assert.match(rootCatalog, /<skill_catalog count="50">/);
	assert.equal(rootCatalog, childCatalog, "skill catalog must be byte-identical across Root and children");

	const kbRoot = extractBlock(rootStatic, "kb_catalog");
	const kbChild1 = extractBlock(child1, "kb_catalog");
	const kbChild2 = extractBlock(child2, "kb_catalog");
	assert.equal(kbRoot, kbChild1, "<kb_catalog> must be byte-identical for Root and children");
	assert.equal(kbChild1, kbChild2);
	assert.ok(kbRoot.includes("01-Web"), "kb catalog must list 01-Web");
	assert.ok(kbRoot.includes("02-Pwn"));
	assert.ok(kbRoot.includes("03-Reverse"));
	assert.ok(kbRoot.includes("04-Crypto"));
	assert.ok(kbRoot.includes("07-Mobile"));
	assert.ok(kbRoot.includes("11-AI"));
	assert.ok(kbRoot.includes("entries（2 条 kb*.json）"), "kb catalog must count entries/kb*.json");
	assert.equal(kbRoot.includes("legacy-skills"), false, "legacy-skills must be skipped/removed");
	assert.equal(kbRoot.includes("离线检索"), false, "离线检索 must be skipped in the catalog");
	assert.ok(kbRoot.includes("严禁遍历整库"));
	assert.ok(kbRoot.includes("kb_search(query)"));
	assert.ok(kbRoot.includes("kb_show(id)"));
	assert.ok(rootStatic.indexOf(kbRoot) > rootStatic.indexOf(rootCatalog), "<kb_catalog> must follow <skill_catalog>");

	// Root-only live lessons (arsenal default: bundled prompts/root-lessons.md)
	assert.ok(rootStatic.includes("<root_live_lessons>"));
	assert.ok(rootStatic.includes("# Root 活经验 · root-lessons.md"));
	assert.ok(rootStatic.includes("</root_live_lessons>"));
	assert.equal(child1.includes("<root_live_lessons>"), false, "children must never receive root live lessons");
	assert.equal(child1.includes("root-lessons"), false);
	assert.equal(child1, child2, "childStatic1 === childStatic2 (byte-identical)");

	// Workspace override + hot reload (mtime/size cache invalidation)
	const overrideDir = path.join(ws.root_dir, ".secdeck", "prompts");
	fs.mkdirSync(overrideDir, { recursive: true });
	const overrideFile = path.join(overrideDir, "root-lessons.md");
	fs.writeFileSync(overrideFile, "# 工作区活经验\n\n- WS_OVERRIDE_MARKER_V1 → 动作：先加载工作区教训\n", "utf8");
	assert.ok(turnCtxMod.loadRootLiveLessons(ws.root_dir).includes("WS_OVERRIDE_MARKER_V1"));
	const rootOverride = addendum(true, ws.root_dir);
	assert.ok(rootOverride.includes("WS_OVERRIDE_MARKER_V1"), "root addendum must pick the workspace override");
	assert.equal(rootOverride.includes("# Root 活经验 · root-lessons.md"), false, "workspace override must win over arsenal default");
	assert.equal(addendum(false, ws.root_dir).includes("WS_OVERRIDE_MARKER_V1"), false, "children never see workspace root-lessons either");

	fs.writeFileSync(
		overrideFile,
		"# 工作区活经验（热更新）\n\n- WS_OVERRIDE_MARKER_V2_LONGER → 动作：缓存应按 mtime+size 失效\n",
		"utf8",
	);
	const reloaded = turnCtxMod.loadRootLiveLessons(ws.root_dir);
	assert.ok(reloaded.includes("WS_OVERRIDE_MARKER_V2_LONGER"), "hot reload must pick up new content");
	assert.equal(reloaded.includes("WS_OVERRIDE_MARKER_V1"), false);

	// Hard truncation at 100 lines (+1 reminder line)
	const manyLines: string[] = [];
	for (let i = 0; i < 140; i += 1) manyLines.push(`- LESSON_LINE_${String(i).padStart(3, "0")} → 动作：示例`);
	fs.writeFileSync(overrideFile, `${manyLines.join("\n")}\n`, "utf8");
	const truncated = turnCtxMod.loadRootLiveLessons(ws.root_dir);
	const truncatedLines = truncated.split(/\r?\n/);
	assert.equal(truncatedLines.length, 101, "must keep exactly 100 lines + 1 reminder line");
	assert.equal(truncatedLines[99], manyLines[99]);
	assert.equal(truncated.includes("LESSON_LINE_100"), false, "lines beyond 100 must be cut");
	assert.ok(truncatedLines[100].includes("截断") && truncatedLines[100].includes("100"), "truncation reminder must be appended");
	const rootTruncated = addendum(true, ws.root_dir);
	assert.ok(rootTruncated.includes("LESSON_LINE_099"));
	assert.equal(rootTruncated.includes("LESSON_LINE_100"), false);

	// Whitespace-only workspace override counts as "absent/non-empty check failed" -> falls back to arsenal default.
	fs.writeFileSync(overrideFile, "   \n\n", "utf8");
	assert.equal(turnCtxMod.loadRootLiveLessons(ws.root_dir), turnCtxMod.loadRootLiveLessons(undefined), "blank workspace override must fall back to arsenal default");
	assert.ok(turnCtxMod.loadRootLiveLessons(ws.root_dir).includes("# Root 活经验 · root-lessons.md"));
	fs.rmSync(overrideDir, { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard D: 50-skill quality gate + 9 migrated Python scripts compile + JS syntax check
// ═══════════════════════════════════════════════════════════════════════════

const REVIVED_PWN = [
	"pwn-env-triage-patch", "pwn-stack-rop-ret2libc", "pwn-fmtstr-exploitation", "pwn-heap-tcache-fastbin",
	"pwn-heap-unsorted-largebin", "pwn-heap-fsop-iofile", "pwn-shellcode-seccomp-orw", "pwn-srop-dlresolve-advanced",
	"pwn-kernel-lpe-basics", "pwn-cross-arch-mips-arm", "pwn-vm-jit-interpreter", "pwn-exploit-stabilize-debug",
];
const REVIVED_RE = [
	"re-triage-static-dynamic", "re-unpack-antidebug", "re-crypto-algo-recovery", "re-obfuscation-mba",
	"re-vm-bytecode", "re-go-rust-wasm", "re-python-pyc-packer", "re-dotnet-unity-game",
	"re-android-apk-jni", "re-emulation-sidechannel", "re-patch-hook-bypass", "re-to-pwn-handoff",
];

test("Guard D: exactly 50 uniquely named skills, no hollow templates, 22 core skills carry split points, 9 Python scripts compile", () => {
	const skillsRoot = path.join(BUNDLED_ARSENAL, "skills");
	const skillFiles = walkFiles(skillsRoot).filter((f) => path.basename(f) === "SKILL.md");
	assert.equal(skillFiles.length, 50, `expected 50 SKILL.md files, got ${skillFiles.length}`);

	const seen = new Set<string>();
	const byCategory: Record<string, number> = {};
	for (const file of skillFiles) {
		const content = fs.readFileSync(file, "utf8");
		const nameMatch = /^name:\s*(.+)$/m.exec(content);
		assert.ok(nameMatch, `${file} must declare name in frontmatter`);
		const name = nameMatch![1].trim();
		assert.equal(name, path.basename(path.dirname(file)), `${file} frontmatter name must equal its directory name`);
		assert.equal(seen.has(name), false, `duplicate skill name ${name}`);
		seen.add(name);
		const category = path.relative(skillsRoot, file).split(path.sep)[0];
		byCategory[category] = (byCategory[category] ?? 0) + 1;
	}
	assert.deepEqual(Object.fromEntries(Object.entries(byCategory).sort()), {
		command: 5,
		"cloud-mobile": 2,
		"ctf-infra": 4,
		pwn: 13,
		"recon-report": 4,
		reverse: 13,
		web: 6,
		whitebox: 3,
	});

	const revived = new Set([...REVIVED_PWN, ...REVIVED_RE]);
	const core22 = [...seen].filter((name) => !revived.has(name) && !["fofa-lite-asset-recon", "web-search-recon", "vuln-report-evidence", "butian-report-submit"].includes(name));
	assert.equal(core22.length, 22, `expected 22 rewritten core/strategy/specialist skills, got ${core22.length}`);

	let totalLines = 0;
	for (const file of skillFiles) {
		const name = path.basename(path.dirname(file));
		const lines = countLines(file);
		totalLines += lines;
		assert.ok(lines >= 90, `${name} must be >= 90 lines (no hollow 20~35-line shells), got ${lines}`);
		const content = fs.readFileSync(file, "utf8");
		if (revived.has(name)) {
			assert.ok(lines <= 380, `revived skill ${name} must be <= 380 lines, got ${lines}`);
			const base = path.dirname(file);
			for (const rel of ["examples/walkthrough.md", "references/checklist.md", "scripts/helper.py"]) {
				assert.equal(fs.existsSync(path.join(base, rel)), true, `revived skill ${name} must keep ${rel}`);
			}
		} else if (core22.includes(name)) {
			assert.ok(lines <= 250, `core skill ${name} must be <= 250 lines, got ${lines}`);
			assert.ok(content.includes("## 领域自然分裂点"), `${name} must contain "## 领域自然分裂点"`);
			assert.ok(content.includes("kb_search"), `${name} must reference kb_search timing`);
			assert.ok(content.includes("confirmed") && content.includes("ruled_out") && content.includes("open_proof_gap"), `${name} must define the three closure states`);
		}
	}
	assert.ok(totalLines > 8_000, `50 skills must carry real substance, total lines=${totalLines}`);

	// 9 migrated Python scripts: compile copies in a temp dir so the repo tree stays clean.
	const pyFiles = walkFiles(path.join(BUNDLED_ARSENAL, "skills", "recon-report")).filter((f) => f.endsWith(".py"));
	assert.equal(pyFiles.length, 9, `expected 9 migrated Python scripts, got ${pyFiles.length}`);
	const compileDir = path.join(tmpRoot, "py-compile");
	fs.mkdirSync(compileDir, { recursive: true });
	const compiled: string[] = [];
	for (const py of pyFiles) {
		const copy = path.join(compileDir, path.basename(py));
		fs.copyFileSync(py, copy);
		const res = spawnSync("python", ["-m", "py_compile", copy], { encoding: "utf8" });
		assert.equal(res.status, 0, `py_compile failed for ${path.basename(py)}: ${res.stderr || res.stdout}`);
		compiled.push(path.basename(py));
	}
	assert.deepEqual(compiled.sort(), [
		"build_detail_html.py", "cluster.py", "cors_image_server.py", "fetch_first.py", "fingerprint.py",
		"fofa_lite.py", "free_search.py", "pivot.py", "websearch2.py",
	]);
	const butianJs = path.join(skillsRoot, "recon-report", "butian-report-submit", "scripts", "butian_console.js");
	const jsCheck = spawnSync("node", ["--check", butianJs], { encoding: "utf8" });
	assert.equal(jsCheck.status, 0, `node --check failed for butian_console.js: ${jsCheck.stderr || jsCheck.stdout}`);
	const pivot = fs.readFileSync(path.join(skillsRoot, "recon-report", "fofa-lite-asset-recon", "scripts", "pivot.py"), "utf8");
	assert.equal(pivot.includes(".dsh"), false, "pivot.py must not depend on .dsh paths");
	assert.ok(pivot.includes("parents[2]"), "pivot.py must locate free_search.py relative to __file__");
	assert.equal(walkFiles(path.join(skillsRoot, "recon-report")).some((f) => f.includes(`__pycache__`)), false, "no __pycache__ left in repo");
});

test("Guard D2: zero phantom skill references across all 50 skills & prompts, valid root-lessons path, and anti-bloat commander rules", () => {
	const skillsRoot = path.join(BUNDLED_ARSENAL, "skills");
	const skillFiles = walkFiles(skillsRoot).filter((f) => path.basename(f) === "SKILL.md");
	const realNames = new Set(skillFiles.map((f) => path.basename(path.dirname(f))));
	assert.equal(realNames.size, 50);

	const promptFiles = walkFiles(path.join(BUNDLED_ARSENAL, "prompts")).filter((f) => f.endsWith(".md"));
	const invalidRefs: string[] = [];
	const isPlaceholder = (s: string) => /^<|^name$|^xxx$|\.\.\.|^\s*$/.test(s);

	for (const file of [...skillFiles, ...promptFiles]) {
		const rel = path.relative(BUNDLED_ARSENAL, file).replace(/\\/g, "/");
		const text = fs.readFileSync(file, "utf8");

		// 1) Every skills=[...] array literal must contain only real registered skill names.
		for (const m of text.matchAll(/skills\s*=\s*\[([^\]]+)\]/g)) {
			for (const sm of m[1].matchAll(/"([^"]+)"|'([^']+)'/g)) {
				const ref = (sm[1] || sm[2] || "").trim();
				if (ref && !isPlaceholder(ref) && !realNames.has(ref)) {
					invalidRefs.push(`${rel} skills=[${ref}]`);
				}
			}
		}
		// 2) Every load_skill("...") call must reference a real registered skill name (no vague placeholders either).
		for (const m of text.matchAll(/load_skill\(\s*["']([^"']+)["']\s*\)/g)) {
			const ref = m[1].trim();
			if (ref && ref !== "<name>" && ref !== "name" && !realNames.has(ref)) {
				invalidRefs.push(`${rel} load_skill("${ref}")`);
			}
		}
	}
	assert.deepEqual(invalidRefs, [], `Invalid/phantom skill references found: ${invalidRefs.join("; ")}`);

	// 3) All 22 newly authored/rewritten core skills must not contain backticked phantom skill IDs from external packs.
	const revived = new Set([...REVIVED_PWN, ...REVIVED_RE]);
	const bannedBacktickIds = [
		"idor", "bfla", "business-logic", "race-condition", "mass-assignment", "api-inventory-version-drift",
		"api-property-authorization", "unauth-exploit", "information-disclosure", "dir-bruteforce",
		"nuclei-scan", "web-fingerprint", "cors-policy", "jwt-oidc-auth", "password-reset-recovery",
		"session-lifecycle", "open-redirect", "sql-injection", "ssti", "server-side-template-injection",
		"rce", "ssrf", "xxe", "insecure-deserialization", "insecure-file-upload", "path-traversal-lfi-rfi",
		"http-request-desync", "prototype-pollution", "xss", "evidence-handling", "finding-report",
		"graphql-security", "subdomain-takeover", "asset-correlation", "active-scan", "dsh-mapscan",
		"saml-sso-assertion-attacks", "rsa-attack-techniques", "lattice-crypto-attacks",
		"hash-attack-techniques", "classical-cipher-analysis", "memory-forensics-volatility",
		"network-protocol-attacks", "linux-privilege-escalation", "windows-privilege-escalation",
		"container-escape-techniques", "active-directory-acl-abuse", "active-directory-kerberos-attacks",
		"pcap-protocol-forensics",
	];
	const bannedRe = new RegExp("`(" + bannedBacktickIds.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")`", "g");
	const phantomBackticks: string[] = [];
	for (const file of skillFiles) {
		const name = path.basename(path.dirname(file));
		if (revived.has(name) || name === "vuln-report-evidence") continue;
		const rel = path.relative(BUNDLED_ARSENAL, file).replace(/\\/g, "/");
		const text = fs.readFileSync(file, "utf8");
		for (const m of text.matchAll(bannedRe)) {
			phantomBackticks.push(`${rel} -> \`${m[1]}\``);
		}
	}
	assert.deepEqual(phantomBackticks, [], `Phantom skill IDs found in skill docs: ${phantomBackticks.join("; ")}`);

	// 4) root-self-evolve must point to the real turn-context.ts live-lessons path (not workspace root).
	const selfEvolve = fs.readFileSync(path.join(skillsRoot, "command", "root-self-evolve", "SKILL.md"), "utf8");
	assert.ok(selfEvolve.includes(".secdeck/prompts/root-lessons.md"), "root-self-evolve must reference .secdeck/prompts/root-lessons.md");
	assert.equal(selfEvolve.includes("位置：工作区根目录 `root-lessons.md`"), false, "root-self-evolve must not instruct writing to workspace root");

	// 5) Commander skills must forbid parent self-loading child skills and forbid multi-spawning Phase 3 nodes.
	const cmdSrc = fs.readFileSync(path.join(skillsRoot, "command", "cmd-src-pentest", "SKILL.md"), "utf8");
	assert.ok(cmdSrc.includes("严禁 Root 在派单前替子节点 `load_skill`"), "cmd-src-pentest must forbid Root preloading child skills");
	assert.ok(cmdSrc.includes("只开 1 个") && cmdSrc.includes("phase3a"), "cmd-src-pentest must forbid spawning multiple Phase 3 report nodes");
	assert.ok(cmdSrc.includes("禁止在子房正常推进期间每几秒循环刷"), "cmd-src-pentest must forbid tight busy-polling peek_agent");
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard E: junk removed + zero privacy leaks across prompts/skills/kb
// ═══════════════════════════════════════════════════════════════════════════

test("Guard E: legacy junk is gone and the whole sec-arsenal tree has zero personal-path/third-party leaks", () => {
	assert.equal(fs.existsSync(path.join(BUNDLED_ARSENAL, "skills", "core")), false, "skills/core must be deleted");
	assert.equal(fs.existsSync(path.join(BUNDLED_ARSENAL, "kb", "legacy-skills")), false, "kb/legacy-skills must be deleted");
	for (const rel of [
		"kb/01-Web/sqli-three-gate.md",
		"kb/01-Web/ssti-jinja2-bypass.md",
		"kb/02-Pwn/heap-tcache-poisoning.md",
		"kb/03-Reverse/elf-triage-checklist.md",
	]) {
		assert.equal(fs.existsSync(path.join(BUNDLED_ARSENAL, rel)), false, `${rel} must be deleted`);
	}

	const forbidden = [
		"LLZY2",
		"G:\\pantest",
		"G:/pantest",
		"D:\\MyMarkdown",
		"D:\\Workspace",
		".dsh",
		"5sim.net",
	];
	const scannedRoots = ["prompts", "skills", "kb"].map((d) => path.join(BUNDLED_ARSENAL, d));
	const leaks: string[] = [];
	let fileCount = 0;
	for (const root of scannedRoots) {
		for (const file of walkFiles(root)) {
			fileCount += 1;
			const text = fs.readFileSync(file, "utf8").toLowerCase();
			for (const needle of forbidden) {
				if (text.includes(needle.toLowerCase())) {
					leaks.push(`${path.relative(BUNDLED_ARSENAL, file)} -> ${needle}`);
				}
			}
		}
	}
	assert.deepEqual(leaks, [], `privacy leaks found: ${leaks.slice(0, 20).join("; ")}`);
	assert.ok(fileCount > 100, `privacy scan must cover the real arsenal tree, scanned ${fileCount}`);

	// root-lessons.md must stay lean and contain the required codified triggers.
	const lessons = fs.readFileSync(path.join(BUNDLED_ARSENAL, "prompts", "root-lessons.md"), "utf8");
	const lessonLines = countLines(path.join(BUNDLED_ARSENAL, "prompts", "root-lessons.md"));
	assert.ok(lessonLines >= 25 && lessonLines <= 45, `initial root-lessons.md must be 25~45 lines, got ${lessonLines}`);
	assert.ok(lessons.includes("触发") && lessons.includes("动作"));
	assert.ok(lessons.includes("100"));
	assert.ok(lessons.includes("双账号") || lessons.includes("双角色"));
	assert.ok(
		lessons.includes("用户明确同意") || lessons.includes("用户明确确认") || lessons.includes("用户确认") || lessons.includes("用户明确批准"),
		"root-lessons.md must state that writes require explicit user confirmation",
	);

	for (const [name, needles] of [
		["root-commander.md", ["cd .secdeck/runs/", "宿主工作台源码", "只抽检有新变化或异常的节点", "冷唤醒原战区节点续跑", "cmd-src-pentest", "cmd-ctf-campaign", "root-self-evolve", "未经用户明确同意"]],
		["tree-node.md", ["Worker × Sub-Root 一体两面", "list_agents", "peek_agent", "严禁重复派同一道题", "1~3 个正交 Skill", "kb_search", "kb_show", "subagent_spawn(board_scope=\"new\", skills=[\"strat-whitebox-audit\", \"web-source-audit\"])", "confirmed", "ruled_out", "open_proof_gap"]],
	] as const) {
		const text = fs.readFileSync(path.join(BUNDLED_ARSENAL, "prompts", name), "utf8");
		for (const needle of needles) {
			assert.ok(text.includes(needle), `${name} must keep/contain: ${needle}`);
		}
	}
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard F: dual-repo parity (prompts/, skills/, kb/)
// ═══════════════════════════════════════════════════════════════════════════

test("Guard F: sibling sec-arsenal (when present) matches bundled prompts/, skills/, kb/ byte for byte", () => {
	const sibling = path.resolve(BUNDLED_ARSENAL, "..", "..", "sec-arsenal");
	if (!fs.existsSync(sibling)) return;
	for (const sub of ["prompts", "skills", "kb"]) {
		const aRoot = path.join(BUNDLED_ARSENAL, sub);
		const bRoot = path.join(sibling, sub);
		const aRel = walkFiles(aRoot).map((f) => path.relative(aRoot, f).replace(/\\/g, "/")).sort();
		const bRel = walkFiles(bRoot).map((f) => path.relative(bRoot, f).replace(/\\/g, "/")).sort();
		assert.deepEqual(bRel, aRel, `sibling ${sub}/ file list must equal bundled ${sub}/ file list`);
		for (const rel of aRel) {
			const ha = sha256(path.join(aRoot, rel.split("/").join(path.sep)));
			const hb = sha256(path.join(bRoot, rel.split("/").join(path.sep)));
			assert.equal(hb, ha, `sibling ${sub}/${rel} must be byte-identical to bundled copy`);
		}
	}
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard G: NOTICE compliance + no copyleft code copies in the repo
// ═══════════════════════════════════════════════════════════════════════════

test("Guard G: NOTICE credits all MIT/Apache references and the repo carries no copyleft leak", () => {
	const notice = fs.readFileSync(path.join(REPO_ROOT, "NOTICE"), "utf8");
	for (const credit of ["Strix", "cloudflare/security-audit-skill", "hack-skills", "nuclei-templates", "PayloadsAllTheThings"]) {
		assert.ok(notice.includes(credit), `NOTICE must credit ${credit}`);
	}
	assert.ok(notice.includes("Apache-2.0") && notice.includes("MIT"));

	const skipDir = (name: string) => ["node_modules", ".git", "dist", "data", "qa-reports", ".vite"].includes(name);
	const scan = (dir: string): string[] => {
		const out: string[] = [];
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory()) {
				if (skipDir(entry.name)) continue;
				out.push(...scan(path.join(dir, entry.name)));
			} else if (entry.isFile()) {
				if (/\.(db|db-wal|db-shm|png|jpg|jpeg|gif|ico|zip|pdf|exe|dll|so|node|tsbuildinfo)$/i.test(entry.name)) continue;
				if (entry.name === ".env" || entry.name === "package-lock.json") continue;
				out.push(path.join(dir, entry.name));
			}
		}
		return out;
	};
	const leaked: string[] = [];
	// Needles are assembled at runtime so this test file itself never contains the banned license tokens.
	const bannedTokens = [String.fromCharCode(115, 104, 97, 110, 110, 111, 110), ["a", "g", "p", "l"].join("")];
	for (const file of scan(REPO_ROOT)) {
		let text = "";
		try {
			text = fs.readFileSync(file, "utf8");
		} catch (err) {
			console.warn("[m7a-test] unreadable file skipped", path.relative(REPO_ROOT, file), err instanceof Error ? err.message : String(err));
			continue;
		}
		if (text.length > 2_000_000) continue;
		const lower = text.toLowerCase();
		if (bannedTokens.some((token) => lower.includes(token))) leaked.push(path.relative(REPO_ROOT, file));
	}
	assert.deepEqual(leaked, [], `copyleft references must not be copied into the repo: ${leaked.join(", ")}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard H: anti-spaghetti red lines stay green (7 guards)
// ═══════════════════════════════════════════════════════════════════════════

test("Guard H: tests/m4_5-anti-spaghetti.test.ts (all 7 guards) still passes", () => {
	const antiSpaghetti = path.join(REPO_ROOT, "tests", "m4_5-anti-spaghetti.test.ts");
	assert.equal(fs.existsSync(antiSpaghetti), true);
	const childEnv: Record<string, string | undefined> = { ...process.env, WORKBENCH_DATA_DIR: dataDir, PI_CODING_AGENT_DIR: piDir };
	// Strip the parent's node:test context so the child runner executes the file instead of skipping it.
	for (const key of Object.keys(childEnv)) {
		if (key.startsWith("NODE_TEST")) delete childEnv[key];
	}
	const res = spawnSync(process.execPath, ["--import", "tsx/esm", "--test", antiSpaghetti], {
		cwd: REPO_ROOT,
		encoding: "utf8",
		env: childEnv as NodeJS.ProcessEnv,
		timeout: 120_000,
	});
	const output = `${res.stdout || ""}\n${res.stderr || ""}`;
	assert.equal(res.status, 0, `anti-spaghetti guards must pass:\n${output.slice(-3000)}`);
	assert.match(output, /guard 1:/);
	assert.match(output, /guard 7:/);
	assert.equal(/✖/.test(output), false, `anti-spaghetti reported a failing guard:\n${output.slice(-3000)}`);
});
