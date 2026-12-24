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
		name: "主控编排",
		shortLabel: "主控",
		description: "主会话默认执行原型：统筹作战黑板、按目标能力栈派发子代理并汇总已证实原语。",
		defaultTier: "inherit",
		recommendedToolpacks: ["codec-pack"],
		preferredBundles: ["pentest-core", "sec-arsenal"],
		skillKeywords: ["pentest", "orchestrator", "recon", "security", "audit", "reverse", "pwn", "web"],
		maxCuratedSkills: 10,
		readOnlySubagentDefault: false,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "memory", "mcp"],
		promptAddon: [
			"执行原型：主控编排 (general)。",
			"1. 遵循工作区 scope.json 与已启用的能力包（Toolpacks）；需要领域专用工具或 MCP 时优先调用 tool_search 按需发现。",
			"2. 面对多攻击面或复杂分支时，先在画布锚定节点，再调用 spawn_subagent 按正交模式派发子代理：只读侦察/审计用 mode=explore、隔离深挖/写利用用 mode=worker、独立证伪复核用 mode=verify，并传入 packs 裁剪子代理上下文。",
			"3. 关键凭据、会话、密钥、偏移与利用原语写入 canvas_record_capability；攻击面覆盖状态同步到 canvas_update_frontier。",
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
			"1. 严格只读：仅检索源码、静态特征、资产信息与知识库，不修改工作区文件、不发起破坏性操作。",
			"2. 高信噪比输出：优先列出精确文件路径/行号/函数地址/入口参数，并将发现写入 canvas_upsert_node 与 canvas_update_frontier。",
		].join("\n"),
	},
	{
		id: "worker",
		name: "隔离深挖",
		shortLabel: "深挖",
		description: "全读写隔离原型：在独立运行目录与独立浏览器上下文中开展动态调试、漏洞验证与利用开发。",
		defaultTier: "reasoning",
		recommendedToolpacks: [],
		preferredBundles: ["sec-arsenal", "pentest-core"],
		skillKeywords: ["exploit", "pwn", "reverse", "dynamic", "web", "http", "bypass", "debug", "frida", "gdb"],
		maxCuratedSkills: 10,
		readOnlySubagentDefault: false,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "browser", "mcp"],
		promptAddon: [
			"执行原型：隔离深挖 (worker / isolated execution)。",
			"1. 临时脚本与实验产物写入本次专属隔离目录（scratch dir），避免与并发分支互踩；动静结合验证假设，禁止臆测。",
			"2. 成功拿到凭据/偏移/原语/关键函数逻辑时，立即调用 canvas_record_capability 与 canvas_upsert_node 沉淀结构化证据（含原始命令或双轨逆向代码）。",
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
			"1. 默认怀疑一切未经独立复现的结论：不盲目扩散新攻击面，只针对目标假设执行最小化复现并核查前置条件、边界与影响面。",
			"2. 只有当具备可复现证据（命令输出/HTTP 回包/调试寄存器/源码精确行号）时才允许标记为 confirmed；否则标记为 dead_end 或 false_positive 并说明证伪原因。",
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
	"pwn-exploit": { archetypeId: "worker", impliedPacks: ["pwn-pack", "re-binary-pack"] },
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

export function getModelTierRouting(): ModelTierRouting {
	const saved = getAppSetting<Partial<ModelTierRouting>>(MODEL_ROUTING_SETTING_KEY);
	return {
		reasoningModel: typeof saved?.reasoningModel === "string" ? saved.reasoningModel : "",
		fastModel: typeof saved?.fastModel === "string" ? saved.fastModel : "",
		criticModel: typeof saved?.criticModel === "string" ? saved.criticModel : "",
	};
}

export function saveModelTierRouting(input: Partial<ModelTierRouting>): ModelTierRouting {
	const prev = getModelTierRouting();
	const next: ModelTierRouting = {
		reasoningModel:
			input.reasoningModel !== undefined ? String(input.reasoningModel).trim() : prev.reasoningModel,
		fastModel: input.fastModel !== undefined ? String(input.fastModel).trim() : prev.fastModel,
		criticModel: input.criticModel !== undefined ? String(input.criticModel).trim() : prev.criticModel,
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
		// Heterogeneous fallback: pick an authenticated model from a different provider than reasoningModel
		const reasoningSpec = parseModelSpec(routing.reasoningModel);
		if (reasoningSpec) {
			const heterogeneous = modelRegistry
				.getAvailable()
				.find(
					(m) =>
						m.provider !== reasoningSpec.provider &&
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
