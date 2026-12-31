import type { ExtensionFactory, ModelRegistry } from "@mariozechner/pi-coding-agent";
import { getAppSetting, setAppSetting } from "./db.js";
import type { ToolpackManager } from "./toolpack-manager.js";

export type ModelTier = "inherit" | "reasoning" | "fast" | "critic";
export type RoleSkillMode = "curated" | "custom" | "workspace" | "none";
export type ExecutionArchetypeId = "general" | "explore" | "worker" | "verify";
export type ToolGroup =
	| "source"
	| "ops"
	| "toolpack"
	| "kb"
	| "memory"
	| "browser"
	| "mcp"
	| "todo";

export interface RoleProfileDef {
	id: ExecutionArchetypeId;
	name: string;
	shortLabel: string;
	description: string;
	defaultTier: ModelTier;
	recommendedToolpacks: string[];
	preferredBundles: string[];
	skillKeywords: string[];
	maxCuratedSkills: number;
	readOnlySubagentDefault?: boolean;
	subagentToolGroups: ToolGroup[];
	promptAddon: string;
}

export interface RoleProfileOverride {
	skillMode?: RoleSkillMode;
	customSkills?: string[];
	promptAddon?: string;
}

export interface EffectiveRoleProfile extends RoleProfileDef {
	skillMode: RoleSkillMode;
	customSkills: string[];
}

export interface ModelTierRouting {
	reasoningModel: string;
	fastModel: string;
	criticModel: string;
	/** Optional ordered fallback pools ("provider::modelId") used when primary provider is saturated or in 429 cooldown. */
	reasoningFallbacks?: string[];
	fastFallbacks?: string[];
	criticFallbacks?: string[];
}

export interface ResolvedArchetypeAndPacks {
	archetypeId: ExecutionArchetypeId;
	profile: EffectiveRoleProfile;
	focusPacks: string[];
	legacyAlias: string | null;
}

const MODEL_ROUTING_SETTING_KEY = "model_tier_routing";
const ROLE_OVERRIDES_SETTING_KEY = "role_profile_overrides";

/**
 * Four orthogonal execution archetypes replacing legacy domain personas.
 * Domain expertise (Web, Reverse Engineering, Pwn, Mobile, Miniprogram, Code Audit)
 * is owned strictly by composable `Toolpacks` (sec-arsenal), while these archetypes
 * govern ONLY execution permissions, context isolation, and heterogeneous model tiering.
 */
export const EXECUTION_ARCHETYPES: RoleProfileDef[] = [
	{
		id: "general",
		name: "集群 · 大管家",
		shortLabel: "集群",
		description: "树形编排大管家：拥有完整执行与递归派工能力，与子代理是一体两面的树形自组织结构，由旁路观察者协同把控全局。",
		defaultTier: "inherit",
		recommendedToolpacks: ["codec-pack"],
		preferredBundles: ["pentest-core", "sec-arsenal"],
		skillKeywords: ["pentest", "orchestrator", "recon", "security", "audit", "reverse", "pwn", "web"],
		maxCuratedSkills: 10,
		readOnlySubagentDefault: false,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "memory", "mcp"],
		promptAddon: [
			"执行原型：树形集群总控 (general Coordinator)。",
			"1. **一体两面的递归树形编排**：你和每个子代理都是完整能力的树节点——你保留 `bash` / `bg_exec` / `write` / `edit` 用于轻量验证、提交 Flag、拉起后台守护，但遇到多目标、多假设或耗时深挖时，主动用 `spawn_subagent`（mode=explore 只读快扫 / mode=worker 满血隔离单兵 / mode=verify 独立复核；多方向设 `async: true` 并行分叉）让树形舰队并行推进；你的子代理在发现多个独立方向时也会自主继续向下分叉子代理。",
			"2. **全局协同与旁路观察者**：善用 `monitor_start` 挂载零空耗巡检、`list_subagents` 查看整棵子代理树进展、`steer_subagent` 跨分支共享新情报、`abort_subagent` 砍掉死胡同；若收到异步观察者发来的 `<observer_advisory>`（基于全局画布与多分支进展的策略提醒），请结合当前战况自主决定是否拆分支、转向或复用其他分支的发现。",
			"3. **内置 Playwright 浏览器与平台登录**：本工作台已内置浏览器工具（`browser_navigate`/`browser_snapshot`/`browser_type`/`browser_click`/`browser_get_cookies`/`browser_screenshot`）。若收到比赛网址与账号密码，**不要去本地工作目录翻旧文件或 grep playwright**——直接派 1 个 `spawn_subagent(mode='worker', role='platform-login')` 用内置浏览器（或 `tool_search('browser')` 调 `tool_invoke`）登录平台、导出 Cookie/Token 写入 `.scratch/auth.json` 并抓回题目清单后立刻并行分派。",
		].join("\n"),
	},
	{
		id: "explore",
		name: "只读探索",
		shortLabel: "探索",
		description: "硬只读原型：低成本快模型用于代码审计、二进制静态初筛与攻击面测绘，绝不改动环境。",
		defaultTier: "fast",
		recommendedToolpacks: [],
		preferredBundles: ["sec-arsenal", "pentest-core"],
		skillKeywords: ["recon", "audit", "source", "sast", "reverse", "enum", "triage"],
		maxCuratedSkills: 8,
		readOnlySubagentDefault: true,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "mcp"],
		promptAddon: [
			"执行原型：只读探索 (explore / read-only)。",
			"严格只读，高信噪比快扫：快速定位关键文件路径、行号、函数地址、入口参数或字符串线索，直接返回精炼结论（不要输出大段无关日志）。",
		].join("\n"),
	},
	{
		id: "worker",
		name: "单兵深挖",
		shortLabel: "单兵",
		description: "单目标满血主力模式：全武器直接推进到底，同时可随手派轻量子代理（探索/并行/复核）与 bg_exec 分担高噪和耗时活。",
		defaultTier: "reasoning",
		recommendedToolpacks: [],
		preferredBundles: ["sec-arsenal", "pentest-core"],
		skillKeywords: ["exploit", "pwn", "reverse", "dynamic", "web", "http", "bypass", "debug", "frida", "gdb"],
		maxCuratedSkills: 10,
		readOnlySubagentDefault: false,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "browser", "mcp"],
		promptAddon: [
			"执行原型：单兵深挖 / 树形自组织节点 (worker)。",
			"Leader 与 Worker 一体两面：单线清晰时直接握全武器动静结合推进到底；一旦发现多个互不依赖的假设/方向（如多隐写通道、多服务入口、并行爆破/取证）或高噪耗时支线，主动调用 `spawn_subagent(async: true)` 在当前分支下并行分叉子代理分头突破并汇总，长耗时命令用 `bg_exec` 挂后台跑，保持上下文精炼高效。",
		].join("\n"),
	},
	{
		id: "verify",
		name: "独立复核",
		shortLabel: "复核",
		description: "对抗性独立复核原型：脱离主线确认偏误、默认路由至异构 Critic 模型，专注最小化复现与误报剔除。",
		defaultTier: "critic",
		recommendedToolpacks: ["http-pack"],
		preferredBundles: ["pentest-core"],
		skillKeywords: ["verify", "poc", "triage", "report", "evidence"],
		maxCuratedSkills: 6,
		readOnlySubagentDefault: false,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "browser", "mcp"],
		promptAddon: [
			"执行原型：独立复核官 (verify / adversarial critic)。",
			"默认怀疑未经独立复现的结论：用最小化脚本或命令独立实测复现，只给可复现的硬证据结论，直接指出任何边界漏洞或证伪原因。",
		].join("\n"),
	},
];

/** Backward-compatible export pointing at the 4 canonical execution archetypes. */
export const ROLE_PROFILES: RoleProfileDef[] = EXECUTION_ARCHETYPES;

/**
 * Legacy domain role aliases mapped seamlessly to (archetype + implied Toolpacks)
 * so pre-existing DB rows, saved sessions, and callers never break.
 */
export const LEGACY_ROLE_MIGRATION_MAP: Record<
	string,
	{ archetypeId: ExecutionArchetypeId; impliedPacks: string[] }
> = {
	verifier: { archetypeId: "verify", impliedPacks: ["http-pack"] },
	whitebox: { archetypeId: "explore", impliedPacks: ["code-audit-pack"] },
	"web-audit": { archetypeId: "worker", impliedPacks: ["web-pentest-pack", "http-pack"] },
	miniprogram: { archetypeId: "worker", impliedPacks: ["wmpf-pack", "http-pack"] },
	"mobile-re": { archetypeId: "worker", impliedPacks: ["mobile-re-pack"] },
	"binary-re": { archetypeId: "worker", impliedPacks: ["re-binary-pack"] },
	"re-binary": { archetypeId: "worker", impliedPacks: ["re-binary-pack"] },
	"pwn-exploit": { archetypeId: "worker", impliedPacks: ["pwn-pack", "re-binary-pack"] },
	pwn: { archetypeId: "worker", impliedPacks: ["pwn-pack", "re-binary-pack"] },
};

export function normalizeExecutionArchetypeId(rawId?: string | null): ExecutionArchetypeId {
	const clean = String(rawId || "").trim().toLowerCase();
	if (clean === "general" || clean === "explore" || clean === "worker" || clean === "verify") {
		return clean;
	}
	const mapped = LEGACY_ROLE_MIGRATION_MAP[clean];
	if (mapped) return mapped.archetypeId;
	return "general";
}

export function resolveArchetypeAndPacks(
	rawId?: string | null,
	explicitPacks?: string[],
): ResolvedArchetypeAndPacks {
	const clean = String(rawId || "").trim().toLowerCase();
	const legacy = LEGACY_ROLE_MIGRATION_MAP[clean];
	const archetypeId = normalizeExecutionArchetypeId(clean);
	const profile = getEffectiveRoleProfile(archetypeId);
	const mergedPacks = Array.from(
		new Set([
			...(legacy?.impliedPacks ?? []),
			...(explicitPacks ?? []).map((p) => String(p).trim()).filter(Boolean),
		]),
	);
	return {
		archetypeId,
		profile,
		focusPacks: mergedPacks,
		legacyAlias: legacy ? clean : null,
	};
}

export function isRoleProfileId(id?: string | null): boolean {
	if (!id) return false;
	const clean = String(id).trim().toLowerCase();
	return (
		EXECUTION_ARCHETYPES.some((p) => p.id === clean) ||
		clean in LEGACY_ROLE_MIGRATION_MAP
	);
}

export function listExecutionArchetypes(): RoleProfileDef[] {
	return EXECUTION_ARCHETYPES;
}

export function listRoleProfiles(): RoleProfileDef[] {
	return EXECUTION_ARCHETYPES;
}

export function getRoleProfileOverrides(): Record<string, RoleProfileOverride> {
	const raw = getAppSetting<Record<string, RoleProfileOverride>>(ROLE_OVERRIDES_SETTING_KEY);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	return raw;
}

export function getEffectiveRoleProfile(id?: string | null): EffectiveRoleProfile {
	const canonicalId = normalizeExecutionArchetypeId(id);
	const base = EXECUTION_ARCHETYPES.find((p) => p.id === canonicalId) ?? EXECUTION_ARCHETYPES[0];
	const ov = getRoleProfileOverrides()[base.id];
	const skillMode: RoleSkillMode =
		ov?.skillMode === "custom" ||
		ov?.skillMode === "workspace" ||
		ov?.skillMode === "none" ||
		ov?.skillMode === "curated"
			? ov.skillMode
			: "curated";
	const customSkills = Array.isArray(ov?.customSkills)
		? Array.from(new Set(ov.customSkills.map((s) => String(s).trim()).filter(Boolean)))
		: [];
	const promptAddon =
		typeof ov?.promptAddon === "string" && ov.promptAddon.trim()
			? ov.promptAddon.trim()
			: base.promptAddon;
	return {
		...base,
		skillMode,
		customSkills,
		promptAddon,
	};
}

export function getRoleProfileById(id?: string | null): EffectiveRoleProfile {
	return getEffectiveRoleProfile(id);
}

export function saveRoleProfileOverride(profileId: string, patch: RoleProfileOverride): EffectiveRoleProfile {
	const canonicalId = normalizeExecutionArchetypeId(profileId);
	const base = EXECUTION_ARCHETYPES.find((p) => p.id === canonicalId);
	if (!base || !isRoleProfileId(profileId)) {
		throw new Error(`Execution archetype not found: ${profileId}`);
	}
	const all = getRoleProfileOverrides();
	const cur = all[base.id] ?? {};
	const nextEntry: RoleProfileOverride = { ...cur };
	if (patch.skillMode !== undefined) {
		nextEntry.skillMode =
			patch.skillMode === "custom" ||
			patch.skillMode === "workspace" ||
			patch.skillMode === "none"
				? patch.skillMode
				: "curated";
	}
	if (patch.customSkills !== undefined) {
		nextEntry.customSkills = Array.from(
			new Set((patch.customSkills || []).map((s) => String(s).trim()).filter(Boolean)),
		);
	}
	if (patch.promptAddon !== undefined) {
		nextEntry.promptAddon = String(patch.promptAddon).trim() || undefined;
	}
	all[base.id] = nextEntry;
	setAppSetting(ROLE_OVERRIDES_SETTING_KEY, all);
	return getEffectiveRoleProfile(base.id);
}

function normalizeFallbackList(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return [...new Set(raw.map((x) => String(x || "").trim()).filter(Boolean))].slice(0, 8);
}

export function getModelTierRouting(): ModelTierRouting {
	const saved = getAppSetting<Partial<ModelTierRouting>>(MODEL_ROUTING_SETTING_KEY);
	return {
		reasoningModel: typeof saved?.reasoningModel === "string" ? saved.reasoningModel : "",
		fastModel: typeof saved?.fastModel === "string" ? saved.fastModel : "",
		criticModel: typeof saved?.criticModel === "string" ? saved.criticModel : "",
		reasoningFallbacks: normalizeFallbackList(saved?.reasoningFallbacks),
		fastFallbacks: normalizeFallbackList(saved?.fastFallbacks),
		criticFallbacks: normalizeFallbackList(saved?.criticFallbacks),
	};
}

export function saveModelTierRouting(input: Partial<ModelTierRouting>): ModelTierRouting {
	const prev = getModelTierRouting();
	const next: ModelTierRouting = {
		reasoningModel:
			input.reasoningModel !== undefined ? String(input.reasoningModel).trim() : prev.reasoningModel,
		fastModel: input.fastModel !== undefined ? String(input.fastModel).trim() : prev.fastModel,
		criticModel: input.criticModel !== undefined ? String(input.criticModel).trim() : prev.criticModel,
		reasoningFallbacks:
			input.reasoningFallbacks !== undefined
				? normalizeFallbackList(input.reasoningFallbacks)
				: prev.reasoningFallbacks ?? [],
		fastFallbacks:
			input.fastFallbacks !== undefined ? normalizeFallbackList(input.fastFallbacks) : prev.fastFallbacks ?? [],
		criticFallbacks:
			input.criticFallbacks !== undefined
				? normalizeFallbackList(input.criticFallbacks)
				: prev.criticFallbacks ?? [],
	};
	setAppSetting(MODEL_ROUTING_SETTING_KEY, next);
	return next;
}

export function parseModelSpec(spec: string): { provider: string; modelId: string } | null {
	const clean = spec.trim();
	if (!clean) return null;
	const idx = clean.indexOf("::");
	if (idx <= 0) return null;
	const provider = clean.slice(0, idx).trim();
	const modelId = clean.slice(idx + 2).trim();
	if (!provider || !modelId) return null;
	return { provider, modelId };
}

const LOCAL_ONLY_PROVIDER_RE = /^(?:local-fast|ollama|lmstudio|lm-studio|vllm-local)$/i;

export function isLocalOnlyProvider(provider?: string | null): boolean {
	return LOCAL_ONLY_PROVIDER_RE.test(String(provider || "").trim());
}

export function resolveModelForTier(modelRegistry: ModelRegistry, tier: ModelTier) {
	if (tier === "inherit") return undefined;
	const routing = getModelTierRouting();

	const findSpec = (rawSpec: string) => {
		const parsed = parseModelSpec(rawSpec);
		if (!parsed) return undefined;
		return modelRegistry.find(parsed.provider, parsed.modelId);
	};

	if (tier === "critic") {
		const explicitCritic = findSpec(routing.criticModel);
		if (explicitCritic) return explicitCritic;
		// Heterogeneous fallback: pick an authenticated cloud model from a different provider than reasoningModel
		const reasoningSpec = parseModelSpec(routing.reasoningModel);
		if (reasoningSpec) {
			const heterogeneous = modelRegistry
				.getAvailable()
				.find(
					(m) =>
						m.provider !== reasoningSpec.provider &&
						!isLocalOnlyProvider(m.provider) &&
						modelRegistry.hasConfiguredAuth(m),
				);
			if (heterogeneous) return heterogeneous;
		}
		return findSpec(routing.reasoningModel) ?? findSpec(routing.fastModel);
	}

	const rawSpec = tier === "reasoning" ? routing.reasoningModel : routing.fastModel;
	return findSpec(rawSpec);
}

/**
 * Concurrency-aware model resolver: returns the primary tier model when healthy, or
 * smoothly overflows to the first healthy authenticated model in the tier's fallback pool
 * whenever the primary provider is saturated or in 429 cooldown.
 */
export function resolveModelWithOverflow(
	modelRegistry: ModelRegistry,
	tier: ModelTier,
	isProviderBusy?: (provider: string) => boolean,
) {
	if (tier === "inherit") return undefined;
	const primary = resolveModelForTier(modelRegistry, tier);
	const isHealthy = (m: ReturnType<typeof resolveModelForTier>) =>
		Boolean(m) &&
		modelRegistry.hasConfiguredAuth(m!) &&
		(!isProviderBusy || !isProviderBusy(m!.provider));

	if (isHealthy(primary)) return primary;

	const routing = getModelTierRouting();
	const fallbackSpecs =
		tier === "reasoning"
			? routing.reasoningFallbacks ?? []
			: tier === "fast"
				? routing.fastFallbacks ?? []
				: routing.criticFallbacks ?? [];

	for (const spec of fallbackSpecs) {
		const parsed = parseModelSpec(spec);
		if (!parsed) continue;
		const candidate = modelRegistry.find(parsed.provider, parsed.modelId);
		if (isHealthy(candidate)) return candidate;
	}

	// If primary exists and is authenticated (just temporarily busy) and no explicit healthy fallback matched,
	// return primary so RunScheduler queues it cleanly rather than silently downgrading to an unrelated model.
	return primary;
}

/**
 * Legacy helper retained for compatibility; AgentSessionFactory now delegates
 * static prompt assembly + ephemeral blackboard injection to `runtime/turn-context.ts`.
 */
export function createRoleProfileExtensionFactory(deps: {
	workspaceId: string;
	getRoleProfileId: () => string;
	toolpackManager: ToolpackManager;
}): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", (event) => {
			const profile = getEffectiveRoleProfile(deps.getRoleProfileId());
			const toolpacksAddon = deps.toolpackManager.getEnabledPromptAddon(deps.workspaceId);
			const blocks = [
				`<execution_archetype id="${profile.id}" name="${profile.name}">\n${profile.promptAddon}\n</execution_archetype>`,
			];
			if (toolpacksAddon) blocks.push(toolpacksAddon);
			return {
				systemPrompt: `${event.systemPrompt}\n\n${blocks.join("\n\n")}`,
			};
		});
	};
}
