import * as fs from "node:fs";
import * as path from "node:path";
import { ignoreExpectedError } from "../ignore-expected-error.js";
import type { ExtensionFactory } from "@mariozechner/pi-coding-agent";
import { buildBoardDeltaPrompt, resolveCallerScopeId } from "../board-protocol.js";
import { parseNodeMeta } from "../agent-tree/board-mirror.js";
import { applyEpochObservationMasking, buildCommanderHandoverReminder } from "../compaction-guard.js";
import { getArsenalPaths } from "../config.js";
import {
	getRunSubtreeQuota,
	normalizeSubtreeMaxConcurrency,
	normalizeTreeMaxConcurrency,
	normalizeTreeMaxDepth,
	readSessionTreeQuota,
} from "../agent-tree/tree-quota.js";
import {
	defaultScopeRootId,
	getAppSetting,
	getOpsNodeById,
	getSessionById,
	getSubagentRunById,
	getWorkspaceBoardRev,
	getWorkspaceById,
	listChildScopes,
	listSubagentRunsBySession,
	getScopeSummaryCounts,
} from "../db.js";
import { buildEnvFingerprintPrompt } from "../env-fingerprint.js";
import { parseNodeHumanHints } from "../graph-projection.js";
import type { McpManager } from "../mcp-manager.js";
import { type OpsGraphManager } from "../ops-graph.js";
import { getEffectiveRoleProfile } from "../role-profiles.js";
import type { SkillRegistry, SkillTier } from "../skill-registry.js";
import type { ToolpackManager } from "../toolpack-manager.js";
import { buildLocalToolsManifest } from "../tools-manifest.js";

export interface TurnContextOptions {
	workspaceId: string;
	sessionId?: string | null;
	runId?: string | null;
	workspaceRootDir?: string;
	/** Root-only discipline switch: main=true, subagent/workflow=false. */
	isRoot?: boolean;
	execBackend?: string;
	wslDistro?: string;
	dockerContainer?: string;
	getRoleProfileId: () => string;
	/** Explicit hierarchy tier for role-tiered skill index (starter=0, leader<=12, worker<=2). */
	hierarchyTier?: SkillTier;
	/** Optional domain specialization (reverse / pwn / web / crypto / mobile / misc). */
	domain?: string;
	/** Optional task text for task-matched worker skill pointer selection. */
	taskQuery?: string;
	focusPacks?: string[];
	includeBlackboard: boolean;
	opsGraph: OpsGraphManager;
	toolpackManager: ToolpackManager;
	skillRegistry?: SkillRegistry;
	mcpManager?: McpManager;
	getDirectToolNames?: () => Set<string>;
	/** Optional live one-line shared-browser hint for the bound FoxProfile. */
	getSharedBrowserHint?: () => string;
}

type DisciplinePromptName = "root-commander" | "tree-node";

const BUILTIN_ROOT_COMMANDER_PROMPT = [
	"# Root 总控纪律 · 永远纯总控",
	"",
	"你是本会话唯一 Root（仅 depth=0）。唯一身份：全局司令官、CPU 优先级波次调度器、棋盘与画布总编；保留完整工具权限，但永远不下场手搓具体目标。",
	"",
	"## 铁律 1 · 永远纯总控",
	"- 无论 1 道单题、几十个 SRC 资产还是几十道 CTF 题，绝不自己写 EXP、手动破解、git clone 翻题、bash sleep 干等，也不往 scope_root 乱贴零散 Flag。",
	"- 所有接触具体目标的侦察、逆向、漏洞利用、解题与提交，一律 subagent_spawn(board_scope=\"new\", scope_title=\"...\") 开独立文件夹交给子节点；即使单容器 Web 题队列也必须开独立 WEB 战区派专职子节点串行执行。",
	"",
	"## 铁律 2 · 优先级波次 + 战区 Sub-Root",
	"- 开局先 todo_write 建全局优先级与波次队列，每次推进/结案实时更新。",
	"- 绝不把几十个无关目标塞给 1 个代理，也绝不一把并发几十个打爆限流；并发槽位 + 串行排队，中小盘面 2~4 并发波次，完一放一。",
	"- 超大盘（>10 目标或跨多类别/业务域）按类别/业务域开 2~4 个战区房间，每房派 1 个 depth=1 战区子总控（Sub-Root），在任务书授权本战区并发上限并逐题开子房派叶子节点。",
	"- 每轮读动态尾部配额块（orchestration_quota），在会话深度/并发硬上限内排波次；单容器战区可传 child_max_concurrency=1 强制串行，且不可突破会话总上限。",
	"- 只算真正 running 的节点；waiting_children 不占槽，调用者自身排除。满槽会返回占槽清单（runId、角色、深度）：等收尾、巡视后用 send_message 排下一波；确需换人用 interrupt_agent，不强杀、不静默、不重复派发。",
	"",
	"## 铁律 3 · 巡视、画布与收口",
	"- 收到汇报/卡顿/求助不盲信一句话，用 board_recall(scope_id) + board_doc + peek_agent 抽检原件。",
	"- 跨房可复用规律、凭证、前缀立即 board_transfer_intel 精准投递并修正全局棋盘。",
	"- 收尾前核清 todo_write 与所有 Flag 的 submitted 状态，不漏交、不重复汇报；过程保持 1 句中文短进展，不制造表格垃圾或机械 Fact。",
	"",
	"## 铁律 4 · 开局必挂方法论 Skill",
	"- 首轮摸清任务性质后，立即 load_skill(\"cmd-src-pentest\")（授权 SRC / Web / 白盒审计）或 load_skill(\"cmd-ctf-campaign\")（CTF 竞赛），按对应战役编排法执行多阶段文件夹推进，禁止无章法裸奔。",
	"",
	"## 铁律 5 · 收口自进化必须用户确认（硬门禁）",
	"- 任务全盘收口汇报完毕后，如本次实战沉淀出可复用的调度教训、Skill 缺口或知识库新条目，Root 可加载 root-self-evolve 整理最多 3 条候选建议（标注拟写入目标：root-lessons.md / 具体 SKILL.md / kb_add），并主动向用户确认是否批准写入。",
	"- 未经用户明确同意，严禁自行修改 root-lessons.md、任何 SKILL.md 或静默写入未授权复盘条目。",
].join("\n");

const BUILTIN_TREE_NODE_PROMPT = [
	"# 树节点纪律 · Worker × Sub-Root 一体两面",
	"",
	"你处在父子二象树形协作纪律中，由所有 depth >= 1 节点逐字节共享加载（100% 保护 subagent_fork KV-Cache）。你既可是单目标执行者 Worker，也可统领子树、调度战区 Sub-Root / Leader；始终保留 send_message 向父节点回报或向子节点下令，不因深度隐藏工具。",
	"",
	"## 一、作为单目标执行者（Worker）",
	"- 只聚焦自己房间这 1 个目标；按需 load_skill 加载 1 个匹配主战 Skill；实测优先、绝不空想，遇状态机/偏移/算法/运行时立即本地验证。",
	"- 同目标出现 2 条以上独立重假设立刻 subagent_fork 同房平行分叉；打穿目标发现全新独立主机/子目标立刻 subagent_spawn(board_scope=\"new\") 开新子房。",
	"- 关键微阶段用 1 句中文同步判断与下一步；硬阻塞用 send_message 向父节点汇报 [HELP] 或写 open_proof_gap 求助。",
	"",
	"## 一·补 技能、知识库与黑白盒动态切换",
	"- 按需加载 1~3 个正交 Skill（1 个阶段策略 + 1~2 个专项技术），严禁堆砌无关技能；遇具体组件版本、偏移表或检测受阻时看 <kb_catalog> 并调用 kb_search + kb_show 查表。",
	"- 任何黑盒节点发现源码压缩包、.git、SourceMap、开源组件精确版本或移动端反编译源码时，有权直接 subagent_spawn(board_scope=\"new\", skills=[\"strat-whitebox-audit\", \"web-source-audit\"]) 开白盒审计子房，并用 anchor_fact_id 交接源码线索，完成后把已验证风险回传黑盒上下文。",
	"",
	"## 一·补二 三态收口与零信任抽检（硬要求）",
	"- 目标/假设结案必须落入严格三态之一：confirmed（双账号对照响应 / 真实越权数据 / 真实状态机绕过 / 真实代码路径与运行时验证）、ruled_out（明确指认阻断它的具体防护代码位置、鉴权中间件或实测拒绝特征）、open_proof_gap（遇 403/WAF、缺登录态、缺测试账号、缺环境权限时保留复现前置步骤与缺口说明，严禁悄悄丢弃）。",
	"- Sub-Root / 父节点对子节点汇报执行零信任抽检：收口前必须用 board_recall(scope_id) / board_doc / peek_agent 核查关键证据原件，再汇总提交上级。",
	"",
	"## 二、作为战区子总控（Sub-Root / Leader）",
	"- 领到批量清单或派出子节点后立刻切入波次排队与巡视态：用 todo_write 管本战区优先级队列，按可用槽位逐个开子房派单题叶子节点，让叶子短上下文满血运行。",
	"- 收到子节点汇报后用 board_recall(scope_id) / board_doc / peek_agent 核查原件与证据，决定纠偏、补派或放下一题进场；不盲信一句话，不把多题揉成一个大上下文。",
	"- 每次 spawn/fork 前读动态尾部配额块（orchestration_quota）：会话上限实时生效；单容器/限流战区可传 child_max_concurrency=1 收窄串行，子树沿 Math.min 继承且不可突破会话总上限。",
	"- 只算真正 running 的节点；waiting_children 不占槽，调用者自身排除；满槽错误附占槽清单（runId、角色、深度），等收尾/巡视后用 send_message 调度，确需中断用 interrupt_agent，绝不强杀、静默或重复派发。",
	"",
	"## 三、高质量作结落盘纪律（零文秘负担 + 绝不造垃圾）",
	"- 过程探索无需每步写板；每步简短中文进展由运行时自动投影到画布圆圈。",
	"- 仅在 4 个自然作结点调用 board_commit_fact：① 准备 fork/spawn 前写分叉锚点；② 确认死胡同 dead_end；③ 卡壳求助 help/open_proof_gap；④ 单题/阶段作结写 1 张高质量作结卡（title 2~10 字短标如 Fetch: 路径遍历读flag，description 一句话核心手法与证据）。",
	"- derived_from 仅当确实由某条前置 Fact 推导出来时才传；独立题目严禁瞎填 derived_from！不要伪造 fact_step_* 或用 Markdown 表格凑版面。",
	"- Flag 提交成功后以 flag_status=\"submitted\" 原地回写同一张 Flag 卡；拒绝时写 rejected。收尾核清自己的 todo_write，向父节点汇报结论、证据与未决项。",
].join("\n");

const disciplinePromptCache = new Map<string, { mtimeMs: number; size: number; text: string }>();

const KB_DIR_HINTS: Record<string, string> = {
	"01-Web": "框架/组件版本特征与常见绕过速查",
	"02-Pwn": "glibc 偏移与堆结构速查",
	"03-Reverse": "架构/加壳/算法常量速查",
	"04-Crypto": "密码学参数速查",
	"05-Misc": "文件魔数、归档剥离与媒体隐写速查",
	"06-Forensics": "PCAP 流量、Volatility 3 内存与日志时间线速查",
	"07-Mobile": "移动与小程序逆向速查",
	"08-Cloud": "云元数据 IMDS、对象存储与 K8s RBAC 速查",
	"11-AI": "LLM 安全速查",
	entries: "历史复盘结构化沉淀条目（kbNNN.json）",
};
const KB_SKIP_DIRS = new Set(["entries", "legacy-skills", "离线检索"]);

function countFilesRecursive(dir: string): number {
	let total = 0;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch (err) {
		ignoreExpectedError("turn-context: kb dir unreadable", err);
		return 0;
	}
	for (const entry of entries) {
		if (entry.isDirectory()) total += countFilesRecursive(path.join(dir, entry.name));
		else if (entry.isFile()) total += 1;
	}
	return total;
}

/**
 * Pure static `<kb_catalog>` pointer: identical bytes for Root and every depth>=1 child.
 * Depends only on the on-disk KB layout, never on session/board state.
 */
export function buildStaticKbCatalog(): string {
	let kbDir = "";
	try {
		kbDir = getArsenalPaths().kbDir;
	} catch (err) {
		ignoreExpectedError("turn-context: kb dir resolution failed", err);
		return "";
	}
	if (!kbDir) return "";
	let stat: fs.Stats;
	try {
		stat = fs.statSync(kbDir);
	} catch (err) {
		ignoreExpectedError("turn-context: kb dir absent", err);
		return "";
	}
	if (!stat.isDirectory()) return "";
	let dirents: fs.Dirent[];
	try {
		dirents = fs.readdirSync(kbDir, { withFileTypes: true });
	} catch (err) {
		ignoreExpectedError("turn-context: kb dir listing failed", err);
		return "";
	}
	const lines: string[] = [];
	let entriesCount = 0;
	for (const d of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
		if (!d.isDirectory() || d.name.startsWith(".")) continue;
		if (KB_SKIP_DIRS.has(d.name)) {
			if (d.name === "entries") {
				const entriesDir = path.join(kbDir, d.name);
				let entryFiles: string[] = [];
				try {
					entryFiles = fs.readdirSync(entriesDir).filter((f) => /^kb.*\.json$/i.test(f));
				} catch (err) {
					ignoreExpectedError("turn-context: kb entries dir unreadable", err);
				}
				entriesCount = entryFiles.length;
				if (entriesCount > 0) {
					lines.push(`- entries（${entriesCount} 条 kb*.json）: ${KB_DIR_HINTS.entries}`);
				}
			}
			continue;
		}
		const fileCount = countFilesRecursive(path.join(kbDir, d.name));
		if (fileCount === 0) continue;
		const hint = KB_DIR_HINTS[d.name];
		lines.push(`- ${d.name}（${fileCount} 个文档）${hint ? `: ${hint}` : ""}`);
	}
	if (lines.length === 0) return "";
	return [
		"<kb_catalog>",
		...lines,
		"遇特定框架/组件版本特征、glibc/结构体偏移、历史 CVE 触发前提或常规测试受阻时，先调用 kb_search(query) 检索命中条目，再调用 kb_show(id) 读取详情；严禁遍历整库。",
		"</kb_catalog>",
	].join("\n");
}

const ROOT_LIVE_LESSONS_MAX_LINES = 100;
const rootLiveLessonsCache = new Map<string, { mtimeMs: number; size: number; text: string }>();

/**
 * Root-only live lessons (`root-lessons.md`). Resolution order matches the discipline templates:
 * 1) workspace override `<workspaceRootDir>/.secdeck/prompts/root-lessons.md`
 * 2) arsenal default `<arsenalRoot>/prompts/root-lessons.md`
 * Cached by mtimeMs+size for hot reload; >100 lines are truncated to the first 100 lines + 1 reminder line.
 */
export function loadRootLiveLessons(workspaceRootDir?: string): string {
	const candidates: string[] = [];
	const root = workspaceRootDir?.trim();
	if (root) candidates.push(path.join(root, ".secdeck", "prompts", "root-lessons.md"));
	try {
		candidates.push(path.join(getArsenalPaths().root, "prompts", "root-lessons.md"));
	} catch (err) {
		ignoreExpectedError("turn-context: root-lessons arsenal path resolution failed", err);
	}
	for (const filePath of candidates) {
		let stat: fs.Stats;
		try {
			stat = fs.statSync(filePath);
		} catch (err) {
			ignoreExpectedError("turn-context: optional root-lessons absent", err);
			continue;
		}
		if (!stat.isFile()) continue;
		const cached = rootLiveLessonsCache.get(filePath);
		let raw: string | null = null;
		if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
			raw = cached.text;
		} else {
			try {
				const text = fs.readFileSync(filePath, "utf8");
				rootLiveLessonsCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, text });
				raw = text;
			} catch (err) {
				ignoreExpectedError("turn-context: root-lessons read failed", err);
				continue;
			}
		}
		const trimmed = raw.replace(/^\uFEFF/, "").trim();
		if (!trimmed) continue;
		const allLines = trimmed.split(/\r?\n/);
		if (allLines.length > ROOT_LIVE_LESSONS_MAX_LINES) {
			const kept = allLines.slice(0, ROOT_LIVE_LESSONS_MAX_LINES);
			kept.push(`...[root-lessons.md 已截断：仅保留前 ${ROOT_LIVE_LESSONS_MAX_LINES} 行，共 ${allLines.length} 行]`);
			return kept.join("\n");
		}
		return trimmed;
	}
	return "";
}

function readDisciplineFile(filePath: string): string | null {
	let stat: fs.Stats;
	try {
		stat = fs.statSync(filePath);
	} catch (err) {
		ignoreExpectedError("turn-context: optional discipline prompt absent", err);
		return null;
	}
	const cached = disciplinePromptCache.get(filePath);
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.text;
	try {
		const text = fs.readFileSync(filePath, "utf8").trim();
		if (!text) return null;
		disciplinePromptCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, text });
		return text;
	} catch (err) {
		ignoreExpectedError("turn-context: discipline prompt read failed", err);
		return null;
	}
}

/** 外部纪律模板优先级：工作区 .secdeck/prompts > 弹药库 prompts > 内置兜底；按 mtime/size 缓存。 */
export function loadDisciplinePrompt(name: DisciplinePromptName, workspaceRootDir?: string): string {
	const fileName = `${name}.md`;
	const root = workspaceRootDir?.trim();
	if (root) {
		const workspacePrompt = readDisciplineFile(path.join(root, ".secdeck", "prompts", fileName));
		if (workspacePrompt) return workspacePrompt;
	}
	const arsenalPrompt = readDisciplineFile(path.join(getArsenalPaths().root, "prompts", fileName));
	if (arsenalPrompt) return arsenalPrompt;
	return name === "root-commander" ? BUILTIN_ROOT_COMMANDER_PROMPT : BUILTIN_TREE_NODE_PROMPT;
}

/**
 * Builds the STATIC, byte-immutable system prompt addendum for a session.
 * MUST NOT contain mutable blackboard counts, live node lists, or dynamic memory facts
 * so LLM KV prefix caching (Anthropic / DeepSeek / OpenAI) achieves near-100% cache hit rate.
 */
export function buildStaticSystemAddendum(opts: {
	workspaceId: string;
	roleProfileId: string;
	workspaceRootDir?: string;
	/** true=Root commander discipline; false/undefined=shared tree-node discipline. */
	isRoot?: boolean;
	execBackend?: string;
	wslDistro?: string;
	dockerContainer?: string;
	hierarchyTier?: SkillTier;
	domain?: string;
	taskQuery?: string;
	focusPacks?: string[];
	includeBlackboard: boolean;
	toolpackManager: ToolpackManager;
	skillRegistry?: SkillRegistry;
}): string {
	const hasExplicitFocus = Boolean(opts.focusPacks && opts.focusPacks.length > 0);
	// Unified tree doctrine is byte-identical for Root and every spawned/forked child in the runtime
	// (agent-factory never forwards per-child tier/domain/task/focus into the STATIC prefix).
	// Legacy direct callers (tests/tools) may still request an archetype + role-tiered skill index.
	const legacySkillRequest = Boolean(opts.hierarchyTier || opts.domain || opts.taskQuery || hasExplicitFocus);
	const profile = getEffectiveRoleProfile(opts.roleProfileId);
	const toolpacksAddon = hasExplicitFocus
		? opts.toolpackManager.getEnabledPromptAddon(opts.workspaceId, opts.focusPacks, { compact: false })
		: "";
	const effectiveTier: SkillTier = opts.hierarchyTier ?? "worker";
	const roleSkillIndex =
		legacySkillRequest && opts.skillRegistry
			? opts.skillRegistry.buildRoleSkillIndex(opts.workspaceId, {
					tier: effectiveTier,
					domain: opts.domain,
					taskQuery: opts.taskQuery,
				})
			: "";
	const envFingerprint = buildEnvFingerprintPrompt({
		workspaceRootDir: opts.workspaceRootDir,
		execBackend: opts.execBackend,
		wslDistro: opts.wslDistro,
		dockerContainer: opts.dockerContainer,
	});
	const localToolsManifest = buildLocalToolsManifest({
		workspaceRootDir: opts.workspaceRootDir,
		execBackend: opts.execBackend,
	});
	const disciplineRole = opts.isRoot === true ? "root-commander" : "tree-node";
	const disciplineRootDir = opts.workspaceRootDir || getWorkspaceById(opts.workspaceId)?.root_dir;
	const disciplineText = loadDisciplinePrompt(disciplineRole, disciplineRootDir);
	const blocks: string[] = [`<role_discipline role="${disciplineRole}">\n${disciplineText}\n</role_discipline>`];
	if (legacySkillRequest) {
		blocks.push(`<execution_archetype id="${profile.id}" name="${profile.name}">\n${profile.promptAddon}\n</execution_archetype>`);
	}

	if (envFingerprint) {
		blocks.push(envFingerprint);
	}
	if (localToolsManifest) {
		blocks.push(localToolsManifest);
	}
	if (!legacySkillRequest && opts.skillRegistry && typeof opts.skillRegistry.buildCoreSkillCatalog === "function") {
		const catalog = opts.skillRegistry.buildCoreSkillCatalog(opts.workspaceId);
		if (catalog) blocks.push(catalog);
	}
	if (!legacySkillRequest) {
		const kbCatalog = buildStaticKbCatalog();
		if (kbCatalog) blocks.push(kbCatalog);
	}
	if (opts.isRoot === true) {
		const liveLessons = loadRootLiveLessons(opts.workspaceRootDir || disciplineRootDir);
		if (liveLessons) {
			blocks.push(`<root_live_lessons>\n${liveLessons}\n</root_live_lessons>`);
		}
	}
	if (roleSkillIndex) blocks.push(roleSkillIndex);
	if (toolpacksAddon) blocks.push(toolpacksAddon);

	return blocks.join("\n\n");
}

const MCP_HIGHLIGHT_PATTERN =
	/(?:import_file|analyze_program|analysis_status|list_project_files|get_decompilation|decompile|search_decompilation|get_functions|get_strings|get_symbols|find_cross_references|xref|read_memory|list_imports|call_graph|call_tree|load_executable|execute_command|debug_run|debug_continue|breakpoint_set|inspect_registers|inspect_memory|telescope|vmmap|canary|got_plt|cyclic_gen|cyclic_find|send_to_process|send_bytes_to_process|read_from_process|start_debug|launch|attach|execute_gdb|gdb|heap|challenge|submit|instance|flag|search|list)/i;

function pickHighlightedMcpToolNames(toolNames: string[], limit = 12): string[] {
	const highlighted = toolNames.filter((name) => MCP_HIGHLIGHT_PATTERN.test(name));
	const rest = toolNames.filter((name) => !MCP_HIGHLIGHT_PATTERN.test(name));
	return [...highlighted, ...rest].slice(0, limit);
}

/** 纯函数：把会话/子树配额快照格式化为动态尾部 `<orchestration_quota>`。 */
export function buildOrchestrationQuotaPrompt(input: {
	maxDepth: number;
	maxConcurrency: number;
	activeRunning: number;
	subtreeMaxConcurrency?: number;
}): string {
	const maxDepth = normalizeTreeMaxDepth(input.maxDepth);
	const sessionConcurrency = normalizeTreeMaxConcurrency(input.maxConcurrency, 0);
	const subtreeConcurrency = normalizeSubtreeMaxConcurrency(input.subtreeMaxConcurrency);
	const concurrency = sessionConcurrency > 0 && subtreeConcurrency > 0
		? Math.min(sessionConcurrency, subtreeConcurrency)
		: sessionConcurrency > 0
			? sessionConcurrency
			: subtreeConcurrency;
	const activeRunning = Math.max(0, Math.floor(Number(input.activeRunning) || 0));
	const unlimited = maxDepth === 0 && concurrency === 0;
	const mode = unlimited ? "unlimited" : concurrency === 1 ? "serial" : "parallel";
	const attrs = [
		`max_depth="${maxDepth > 0 ? maxDepth : "unlimited"}"`,
		`max_concurrency="${concurrency > 0 ? concurrency : "unlimited"}"`,
		`active_running="${activeRunning}"`,
		...(unlimited ? [] : [`available_slots="${concurrency > 0 ? Math.max(0, concurrency - activeRunning) : "unlimited"}"`]),
		`mode="${mode}"`,
	];
	const guidance = unlimited
		? "用户已关闭会话树形配额限制；请结合目标规模、单容器约束与上游限流自由规划树深度及并发/串行波次，也可用 child_max_concurrency 为单战区主动收窄。"
		: mode === "serial"
			? "当前可用并发为 1：每次只放行 1 个节点，优先按波次串行派单；等待在跑节点收尾后再派下一个，绝不重复并发派发。"
			: `上限内按波次派单，当前可用槽位 ${concurrency > 0 ? Math.max(0, concurrency - activeRunning) : "不限"}；满槽时先巡视/等待收尾，可用 child_max_concurrency 收窄单战区。`;
	return `<orchestration_quota ${attrs.join(" ")}>\n${guidance}\n</orchestration_quota>`;
}

/**
 * Builds the DYNAMIC per-turn blackboard context injected ephemerally at the tail
 * of the LLM `messages[]` array via Pi's `context` hook (never persisted to JSONL,
 * never invalidates the static system prompt KV cache prefix).
 */
export function buildEphemeralTurnContext(opts: {
	workspaceId: string;
	sessionId?: string | null;
	runId?: string | null;
	scopeId?: string | null;
	workspaceRootDir?: string;
	includeBlackboard: boolean;
	opsGraph: OpsGraphManager;
	skillRegistry?: SkillRegistry;
	mcpManager?: McpManager;
	directToolNames?: Set<string>;
	sharedBrowserHint?: string;
}): string {
	const sections: string[] = [];

	if (opts.includeBlackboard) {
		const scope = opts.opsGraph.getScopeConfig(opts.workspaceId);
		const graph = opts.opsGraph.getWorkspaceGraph(
			opts.workspaceId,
			opts.sessionId ? { sessionId: opts.sessionId, scopeMode: "session" } : undefined,
		);
		// Selective scope projection: only this room + handoff/transferred/global facts (sibling rooms 0 leakage).
		const scopeId = opts.scopeId?.trim() || resolveCallerScopeId(opts.workspaceId, opts.runId ?? null);
		const scopeNode = getOpsNodeById(scopeId);
		const scopeMeta = scopeNode ? parseNodeMeta(scopeNode) : {};
		const linkIds = new Set<string>();
		for (const key of ["handoffFactIds", "transferredFactIds"]) {
			const list = (scopeMeta as Record<string, unknown>)[key];
			if (Array.isArray(list)) for (const id of list) if (typeof id === "string" && id) linkIds.add(id);
		}
		const scopedNodes = graph.nodes.filter((n) => {
			if ((n.scope_id || defaultScopeRootId(opts.workspaceId)) === scopeId) return true;
			if (linkIds.has(n.id)) return true;
			return parseNodeMeta(n).visibility === "global";
		});
		const childScopePointers = listChildScopes(opts.workspaceId, scopeId)
			.filter((child) => !opts.sessionId || child.session_id === opts.sessionId)
			.map((child) => {
			const counts = getScopeSummaryCounts(opts.workspaceId, child.id);
			const status = ["running", "in_progress", "waiting_children"].includes(child.status) ? "running" : "done";
			return `📁 ${child.id} "${child.label}" | status=${status} agents=${counts.activeAgents} | facts=${counts.facts} (flag=${counts.flag} vuln=${counts.vuln} cred=${counts.cred} dead_end=${counts.dead_end} help=${counts.help}) | inspect: board_recall(scope_id="${child.id}")`;
		});

		const priorityRank: Record<string, number> = { high: 0, medium: 1, low: 2 };
		const topAssets = scopedNodes
			.filter((n) => n.node_type === "asset")
			.slice(0, 8)
			.map((a) => `  - [${a.id}] ${a.label} (${a.subtype || "asset"}, ${a.status})`);

		const closedIntentStatuses = new Set([
			"completed",
			"confirmed",
			"verified_poc",
			"dropped",
			"dead_end",
			"false_positive",
			"disabled",
			"out_of_scope",
		]);
		const openIntents = scopedNodes
			.filter(
				(n) =>
					n.node_type === "intent" &&
					!closedIntentStatuses.has(n.status) &&
					n.human_verdict !== "refuted" &&
					n.human_verdict !== "waived",
			)
			.sort((a, b) => (priorityRank[a.priority || "medium"] ?? 1) - (priorityRank[b.priority || "medium"] ?? 1))
			.slice(0, 6)
			.map((i) => `  - [${i.id}] (${i.priority || "medium"}) ${i.label} [${i.status}]`);

		const activeFindings = scopedNodes
			.filter((n) => n.node_type === "finding" && n.status !== "false_positive")
			.slice(0, 8)
			.map((f) => `  - [${f.id}] [${f.severity || "info"}] ${f.label} (${f.status})`);

		const ruledOut = scopedNodes
			.filter(
				(n) =>
					n.human_verdict === "refuted" ||
					((n.node_type === "finding" || n.node_type === "intent" || n.node_type === "analysis") &&
						(n.status === "false_positive" || n.status === "dead_end")),
			)
			.slice(0, 6)
			.map((f) => `  - [${f.id}] ${f.label}${f.human_verdict === "refuted" ? "（人工证伪）" : ""}`);

		const activeNodeHints: Array<{
			nodeId: string;
			nodeLabel: string;
			author: "human" | "planner";
			text: string;
			createdAt: number;
		}> = [];
		for (const node of scopedNodes) {
			const hints = parseNodeHumanHints(node.human_hints_json);
			for (const hint of hints) {
				if (!hint.active) continue;
				activeNodeHints.push({
					nodeId: node.id,
					nodeLabel: node.label,
					author: hint.author,
					text: hint.text,
					createdAt: hint.created_at,
				});
			}
		}
		activeNodeHints.sort((a, b) => {
			const rankA = a.author === "human" ? 0 : 1;
			const rankB = b.author === "human" ? 0 : 1;
			if (rankA !== rankB) return rankA - rankB;
			return b.createdAt - a.createdAt;
		});
		const topHumanHints = activeNodeHints.slice(0, 10);

		const VERDICT_GUIDE: Record<string, string> = {
			confirmed: "已确认（优先沿此分支推进）",
			refuted: "已证伪（停止投入，勿作为前提）",
			waived: "已跳过（暂不处理）",
		};
		const humanVerdicts = scopedNodes
			.filter(
				(n) =>
					n.human_verdict === "confirmed" ||
					n.human_verdict === "refuted" ||
					n.human_verdict === "waived",
			)
			.sort((a, b) => b.updated_at - a.updated_at)
			.slice(0, 8)
			.map((n) => `  - [${n.id}] ${n.label} → 人工裁决：${VERDICT_GUIDE[n.human_verdict] || n.human_verdict}`);

		const hasSignal =
			topHumanHints.length > 0 ||
			humanVerdicts.length > 0 ||
			activeFindings.length > 0 ||
			topAssets.length > 0 ||
			openIntents.length > 0 ||
			ruledOut.length > 0 ||
			childScopePointers.length > 0 ||
			Boolean(scope.enabled);

		if (hasSignal) {
			const lines: string[] = ["<turn_blackboard_context>"];
			if (scope.enabled) {
				lines.push(
					`- 授权范围已启（${scope.strictMode ? "严格" : "宽松"}）：域名 [${scope.allowedDomains.join(", ")}] | IP [${scope.allowedIPs.join(", ")}]`,
				);
			}
			if (topHumanHints.length > 0) {
				lines.push(
					"- **[最高优先级] 画布节点人工 Hint / 标记提醒（必须优先响应）**：",
					...topHumanHints.map(
						(h) => `  - [${h.author === "human" ? "HUMAN" : "PLANNER"} @ ${h.nodeLabel} (${h.nodeId})]: ${h.text}`,
					),
				);
			}
			if (humanVerdicts.length > 0) {
				lines.push("- **[最高优先级] 画布节点人工裁决**：", ...humanVerdicts);
			}
			if (topAssets.length > 0) lines.push("- 已识别资产：", ...topAssets.slice(0, 5));
			if (activeFindings.length > 0) lines.push("- 已有漏洞/线索：", ...activeFindings.slice(0, 5));
			if (openIntents.length > 0) lines.push("- 待测意图：", ...openIntents.slice(0, 4));
			if (ruledOut.length > 0) lines.push("- 已排除死胡同（勿重复）：", ...ruledOut.slice(0, 4));
			if (childScopePointers.length > 0) {
				lines.push("- 直属子房间实时指针（PUSH 入口；PULL 用 board_recall(scope_id=\"…\") 穿透巡视原件）：", ...childScopePointers.map((p) => `  - ${p}`));
			}
			lines.push("</turn_blackboard_context>");
			sections.push(lines.join("\n"));
		}
	}

	if (opts.mcpManager) {
		const connectedServers = opts.mcpManager.getConnectedServerSummaries(opts.workspaceId);
		if (connectedServers.length > 0) {
			sections.push(
				`<mcp_lazy status="enabled" connections="${connectedServers.length}">` +
					"已启用 MCP；首轮不预注入任何 MCP 工具 schema。请用 list_mcps → search_mcp_tools → get_mcp_tool_schema → call_mcp 按需懒加载。" +
					"</mcp_lazy>",
			);
		}
	}

	let finalReportEnabled = false;
	try {
		const pref = getAppSetting<{ finalReportEnabled?: unknown }>("user_preferences");
		if (pref && typeof pref.finalReportEnabled === "boolean") {
			finalReportEnabled = pref.finalReportEnabled;
		}
	} catch (err) {
		ignoreExpectedError("turn-context: user_preferences read failed; defaulting finalReportEnabled=false", err);
	}
	sections.push(
		finalReportEnabled
			? '<final_report_mode status="enabled">最终人工报告已开启：阶段 2 全部收口并完成零信任抽检后，Root 需开启 1 个阶段 3 终审报告头节点（绑定 vuln-report-evidence + whitebox-variant-fp），产出可复现、去 AI 味、带真实证据链的最终漏洞报告。</final_report_mode>'
			: '<final_report_mode status="disabled">最终人工报告已关闭（轻量快速模式）：阶段 2 收口并完成零信任抽检后，Root 直接在对话中按三态汇总已确认发现、关键复现命令与未决缺口即可，无需开启阶段 3 报告头节点，也无需调用 vuln-report-evidence 采图成稿；仅当用户在对话中显式要求「写正式报告」时才开启阶段 3。</final_report_mode>',
	);
	const sharedBrowserHint = String(opts.sharedBrowserHint || "").trim();
	if (sharedBrowserHint) {
		sections.push(sharedBrowserHint);
	}
	if (opts.sessionId) {
		try {
			const session = getSessionById(opts.sessionId);
			if (session) {
				const quota = readSessionTreeQuota(session);
				const runningCount = listSubagentRunsBySession(opts.sessionId).filter(
					(run) => run.status === "running" && run.id !== opts.runId,
				).length;
				let subtreeMaxConcurrency = 0;
				if (opts.runId) {
					const runtimeQuota = getRunSubtreeQuota(opts.runId);
					if (runtimeQuota) {
						subtreeMaxConcurrency = runtimeQuota.maxConcurrency;
					} else {
						const runRow = getSubagentRunById(opts.runId);
						const node = runRow?.branch_node_id ? getOpsNodeById(runRow.branch_node_id) : undefined;
						const meta = node ? (parseNodeMeta(node) as Record<string, unknown>) : {};
						subtreeMaxConcurrency = normalizeSubtreeMaxConcurrency(meta.subtreeMaxConcurrency);
					}
				}
				sections.push(
					buildOrchestrationQuotaPrompt({
						maxDepth: quota.maxDepth,
						maxConcurrency: quota.maxConcurrency,
						activeRunning: runningCount,
						subtreeMaxConcurrency,
					}),
				);
			}
		} catch (err) {
			ignoreExpectedError("turn-context: orchestration quota read failed", err);
		}
	}

	return sections.join("\n\n");
}

function appendReminderToMessage<T extends Record<string, unknown>>(msg: T, reminderText: string): T {
	const block = { type: "text" as const, text: `\n\n<system-reminder>\n${reminderText}\n</system-reminder>` };
	const content = msg.content;
	if (typeof content === "string") {
		return { ...msg, content: `${content}${block.text}` };
	}
	if (Array.isArray(content)) {
		return { ...msg, content: [...content, block] };
	}
	return msg;
}

/**
 * Unified prompt-cache-safe extension factory:
 * 1. `before_agent_start`: appends ONLY the immutable static prefix to `systemPrompt`.
 * 2. `context`: attaches live blackboard + connected MCP inventory as a `<system-reminder>`
 *    WITHOUT injecting synthetic trailing `role: "user"` messages after `toolResult` (which
 *    breaks DeepSeek/OpenAI multi-step reasoning continuity and misleads the model into
 *    thinking a new user turn arrived).
 */
export function createTurnContextExtensionFactory(opts: TurnContextOptions): ExtensionFactory {
	// Capture static addendum once per session lifecycle to guarantee byte-identical prefix
	const cachedStaticByRole = new Map<string, string>();
	// Freeze the run-start context so the last `user` message remains byte-identical across
	// every tool-use iteration in the same run (maximizing LLM KV prefix cache hits).
	let runInitialContext = "";
	// Track last observed Shared Board revision so mid-run cross-branch breakthroughs,
	// sibling intent locks, dead ends, and human hints sync into the tail toolResult within 1 turn.
	let lastSeenBoardRev = 0;
	let handoverReminderSent = false;

	const getStaticAddendum = () => {
		const roleId = opts.getRoleProfileId();
		let cached = cachedStaticByRole.get(roleId);
		if (cached === undefined) {
			cached = buildStaticSystemAddendum({
				workspaceId: opts.workspaceId,
				roleProfileId: roleId,
				workspaceRootDir: opts.workspaceRootDir,
				isRoot: opts.isRoot,
				execBackend: opts.execBackend,
				wslDistro: opts.wslDistro,
				dockerContainer: opts.dockerContainer,
				hierarchyTier: opts.hierarchyTier,
				domain: opts.domain,
				taskQuery: opts.taskQuery,
				focusPacks: opts.focusPacks,
				includeBlackboard: opts.includeBlackboard,
				toolpackManager: opts.toolpackManager,
				skillRegistry: opts.skillRegistry,
			});
			cachedStaticByRole.set(roleId, cached);
		}
		return cached;
	};

	return (pi) => {
		pi.on("before_agent_start", (event) => {
			runInitialContext = "";
			lastSeenBoardRev = getWorkspaceBoardRev(opts.workspaceId);
			handoverReminderSent = false;
			const addendum = getStaticAddendum();
			if (!addendum) return undefined;
			return {
				systemPrompt: `${event.systemPrompt}\n\n${addendum}`,
			};
		});

		pi.on("context", (event, ctx) => {
			const dynamicText = buildEphemeralTurnContext({
				workspaceId: opts.workspaceId,
				sessionId: opts.sessionId,
				runId: opts.runId,
				workspaceRootDir: opts.workspaceRootDir,
				includeBlackboard: opts.includeBlackboard,
				opsGraph: opts.opsGraph,
				skillRegistry: opts.skillRegistry,
				mcpManager: opts.mcpManager,
				directToolNames: opts.getDirectToolNames?.(),
				sharedBrowserHint: opts.getSharedBrowserHint?.(),
			});
			if (!dynamicText) return undefined;

			// Strip any legacy synthetic custom turn-context entries
			const cleanMessages = event.messages.filter(
				(m) => !(m.role === "custom" && (m as { customType?: string }).customType === "secdeck-turn-context"),
			);
			if (cleanMessages.length === 0) return undefined;

			// M3 KV-Cache-Friendly Board-Coupled Epoch Observation Masking:
			// Sweeps stale large toolResults in discrete batches so historical prefixes remain byte-identical
			// across 5 of every 6 turns while reclaiming 40-52% context bloat on long sessions.
			const masked = applyEpochObservationMasking(
				cleanMessages as unknown as Array<Record<string, unknown>>,
			);

			if (!runInitialContext) {
				runInitialContext = dynamicText;
			}

			let handoverReminder = "";
			if (!opts.runId && !handoverReminderSent && opts.workspaceRootDir) {
				try {
					const usage = (ctx as { getContextUsage?: () => { tokens?: number | null; contextWindow?: number; percent?: number | null } } | undefined)?.getContextUsage?.();
					const ratio =
						usage && typeof usage.percent === "number"
							? usage.percent / 100
							: usage && typeof usage.tokens === "number" && usage.contextWindow
								? usage.tokens / usage.contextWindow
								: 0;
					if (ratio >= 0.8) {
						handoverReminder = buildCommanderHandoverReminder(opts.workspaceRootDir);
						handoverReminderSent = true;
					}
				} catch (err) {
					ignoreExpectedError("turn-context: optional usage probe failed", err);
				}
			}

			const next = masked.messages as unknown as (typeof cleanMessages)[number][];
			let lastUserIdx = -1;
			for (let i = next.length - 1; i >= 0; i -= 1) {
				if ((next[i] as { role?: string }).role === "user") {
					lastUserIdx = i;
					break;
				}
			}

			if (lastUserIdx >= 0) {
				const userMsg = next[lastUserIdx] as unknown as Record<string, unknown>;
				next[lastUserIdx] = appendReminderToMessage(
					userMsg,
					runInitialContext,
				) as unknown as (typeof cleanMessages)[number];
			}
			if (handoverReminder) {
				const userIdx = Math.max(0, lastUserIdx);
				if (next[userIdx]) {
					next[userIdx] = appendReminderToMessage(
						next[userIdx] as unknown as Record<string, unknown>,
						handoverReminder,
					) as unknown as (typeof cleanMessages)[number];
				}
			}

			// Mid-loop after toolResult: NEVER inject a synthetic user message.
			// 1) Push KV-cache-safe incremental `<board_delta>` if any sibling Worker/Leader/Human updated Board.
			// 2) If ephemeral context changed since run start, attach the fresh snapshot inside the tail toolResult.
			const lastIdx = next.length - 1;
			const lastMsg = next[lastIdx] as unknown as Record<string, unknown>;
			if (lastMsg.role === "toolResult") {
				const tailChunks: string[] = [];
				if (opts.includeBlackboard) {
					const boardDelta = buildBoardDeltaPrompt(opts.workspaceId, lastSeenBoardRev, {
						sessionId: opts.sessionId,
						excludeRunId: opts.runId,
						runId: opts.runId,
					});
					lastSeenBoardRev = boardDelta.latestRev;
					if (boardDelta.text) tailChunks.push(boardDelta.text);
				}
				if (dynamicText !== runInitialContext) {
					tailChunks.push(dynamicText);
				}
				if (tailChunks.length > 0) {
					next[lastIdx] = appendReminderToMessage(
						lastMsg,
						tailChunks.join("\n\n"),
					) as unknown as (typeof cleanMessages)[number];
				}
			}

			return { messages: next };
		});
	};
}
