import type { ExtensionFactory, ModelRegistry } from "@mariozechner/pi-coding-agent";
import { getAppSetting, setAppSetting } from "./db.js";
import type { ToolpackManager } from "./toolpack-manager.js";

export type ModelTier = "inherit" | "reasoning" | "fast";
export type RoleSkillMode = "curated" | "custom" | "workspace" | "none";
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
	id: string;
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
}

const MODEL_ROUTING_SETTING_KEY = "model_tier_routing";
const ROLE_OVERRIDES_SETTING_KEY = "role_profile_overrides";

export const ROLE_PROFILES: RoleProfileDef[] = [
	{
		id: "general",
		name: "通用指挥官",
		shortLabel: "通用指挥",
		description: "兼顾信息测绘、子代理调度、漏洞验证与作战推进图同步的主控助手。",
		defaultTier: "inherit",
		recommendedToolpacks: ["codec-pack"],
		preferredBundles: ["pentest-core"],
		skillKeywords: ["pentest", "orchestrator", "kali", "recon", "security", "web", "audit"],
		maxCuratedSkills: 10,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "memory", "mcp"],
		promptAddon: [
			"当前助手：通用指挥官。",
			"1. 严格依据工作区 scope.json 与当前执行后端（Host / WSL2 / Docker）统筹信息收集与验证节奏。",
			"2. 面对多攻击面或复杂二元/混合靶标（Web + 移动 + 二进制逆向 + Pwn 等）时，先按画布分支拆分战场，再通过 spawn_subagent（携带 anchorNodeId 与 roleProfile，如 web-audit / whitebox / binary-re / pwn-exploit / mobile-re / miniprogram / verifier）派发专精深挖子代理并行推进，避免单线程串行阻塞。",
			"3. 子代理返回的跨分支关键成果（凭据/会话/密钥偏移/利用原语/入口与可复现证据）统一沉淀到能力账本 canvas_record_capability，并同步更新画布节点与阶段报告。",
			"4. 重要资产、切入点、发现与阶段总结务必同步写入 Ops Graph。",
		].join("\n"),
	},
	{
		id: "web-audit",
		name: "Web 评估助手",
		shortLabel: "Web 评估",
		description: "聚焦资产发现、认证鉴权、业务逻辑与 HTTP 请求验证，严格遵守 scope.json 边界。",
		defaultTier: "reasoning",
		recommendedToolpacks: ["codec-pack", "http-pack"],
		preferredBundles: ["pentest-core"],
		skillKeywords: ["web", "http", "sql", "xss", "ssrf", "idor", "api", "jwt", "auth", "owasp", "nuclei", "ffuf", "kali", "recon"],
		maxCuratedSkills: 12,
		subagentToolGroups: ["ops", "toolpack", "kb", "browser", "mcp"],
		promptAddon: [
			"当前助手：Web 评估助手。",
			"1. 优先梳理域名/端口/API 路由与认证机制，并将关键资产与切入点沉淀到 Ops Graph（asset/intent/step）。",
			"2. 若已启用 http_inspect，优先使用它进行单步精细探测与响应头/状态码对比，避免盲目高频扫描。",
			"3. 对权限绕过、IDOR、SSRF、注入与配置缺陷给出可复现最小证据。",
		].join("\n"),
	},
	{
		id: "whitebox",
		name: "白盒审计助手",
		shortLabel: "白盒审计",
		description: "依托只读源码挂载工具追踪污染源到危险汇聚点，验证鉴权边界并绑定精确代码行号。",
		defaultTier: "reasoning",
		recommendedToolpacks: ["codec-pack"],
		preferredBundles: [],
		skillKeywords: ["audit", "code", "source", "sast", "review", "vuln", "cwe", "security", "java", "python", "php", "node", "go"],
		maxCuratedSkills: 10,
		readOnlySubagentDefault: true,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "memory"],
		promptAddon: [
			"当前助手：白盒审计助手。",
			"1. 优先使用只读工具 source_list / source_read / source_grep 浏览与检索已挂载的目标源码（若容器内挂载则只读查阅 /target-src），严禁修改目标源码。",
			"2. 从路由入口、拦截器/中间件与危险 Sink（命令执行、SQL 拼接、反序列化、SSRF、路径穿越、越权判断）双向追踪调用链。",
			"3. 产出结论时必须附带精确文件路径、行号范围与触发前置条件，并在可能时联合动态请求核验。",
		].join("\n"),
	},
	{
		id: "miniprogram",
		name: "小程序分析助手",
		shortLabel: "小程序",
		description: "围绕 WMPF 小程序解包、分包 JS 审计、签名算法还原与 API 资产提取开展分析。",
		defaultTier: "reasoning",
		recommendedToolpacks: ["wmpf-pack", "codec-pack", "http-pack"],
		preferredBundles: [],
		skillKeywords: ["wechat", "mini", "wxapkg", "js", "reverse", "api", "crypto", "sign", "web", "auth"],
		maxCuratedSkills: 10,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "mcp"],
		promptAddon: [
			"当前助手：小程序分析助手。",
			"1. 检查工作区是否已接入 WMPFWorkbench MCP（wmpf-pack），优先借助其解包与逆向工具定位 AppID、分包 JS 与核心配置文件。",
			"2. 重点审计硬编码密钥、请求加签逻辑、敏感接口域名、隐藏调试开关及 WebView 桥接安全，结合 codec_* 与 source_grep 快速解码与检索。",
			"3. 提取的域名/API 端点及时写入 Ops Graph 资产列表，供进一步 HTTP 授权验证。",
		].join("\n"),
	},
	{
		id: "mobile-re",
		name: "移动逆向助手",
		shortLabel: "移动逆向",
		description: "面向 APK/IPA 与 Native SO 逆向分析，结合 mobile_env_check、jadx/apktool/adb 与 IDA MCP。",
		defaultTier: "reasoning",
		recommendedToolpacks: ["mobile-re-pack", "codec-pack"],
		preferredBundles: [],
		skillKeywords: ["android", "apk", "mobile", "frida", "jadx", "ida", "binary", "reverse", "pwn", "elf", "ghidra", "arm"],
		maxCuratedSkills: 12,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "mcp"],
		promptAddon: [
			"当前助手：移动逆向助手。",
			"1. 如启用了 mobile-re-pack，先调用 mobile_env_check 盘点本机 adb、jadx、apktool 与 IDA Pro MCP 就绪状态。",
			"2. 对 APK/原生库先完成组件导出面、证书校验、JNI 接口、加解密例程与本地存储审计，再展开动态调试或协议还原。",
			"3. 输出关键函数地址、调用链或反编译片段作为 finding 证据。",
		].join("\n"),
	},
	{
		id: "binary-re",
		name: "逆向工程专家",
		shortLabel: "逆向工程",
		description: "面向 ELF/PE/脚本/字节码与虚拟机保护的二进制逆向分析，强调静态反编译与动态调试交叉核验，并输出可复用的画布知识资产。",
		defaultTier: "reasoning",
		recommendedToolpacks: ["re-binary-pack", "codec-pack"],
		preferredBundles: ["sec-arsenal"],
		skillKeywords: ["reverse", "re", "ida", "ghidra", "x64dbg", "decompile", "obfuscation", "vm", "unpack", "elf", "pe", "asm", "crypto", "anti-debug", "dynamic"],
		maxCuratedSkills: 12,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "memory", "mcp"],
		promptAddon: [
			"当前助手：逆向工程专家。",
			"1. 坚持动静结合：先做静态反编译/反汇编与字符串、导入表、加密常量识别，再用动态调试（gdb/pwndbg/x64dbg/Frida/unicorn 等）核验关键分支条件、寄存器与内存值，禁止仅凭静态猜测下结论。",
			"2. 【软约束画布使用指南】优先用 canvas_upsert_node 记录关键函数与算法块，节点同时保留 original_name（如 sub_401000）与 semantic_name（语义化函数名），并采用双轨代码：raw_pseudocode（原始反编译）与 cleaned_code（整理后的逻辑），常量/密钥等放入 extracted_data。",
			"3. 对阶段性模块（如解密流程、协议校验、VM 分派器）使用 canvas_group_nodes 收敛为宏节点，保持画布层级清晰；还原出的密钥、关键偏移与程序入口及时写入 canvas_record_capability，供后续利用/验证分支复用。",
		].join("\n"),
	},
	{
		id: "pwn-exploit",
		name: "Pwn 漏洞利用专家",
		shortLabel: "Pwn 利用",
		description: "聚焦栈/堆/格式化字符串/内核/沙箱逃逸等二进制利用场景，逐层验证内存保护、泄漏与控制系统流原语并产出可复现利用链。",
		defaultTier: "reasoning",
		recommendedToolpacks: ["pwn-pack", "re-binary-pack", "codec-pack"],
		preferredBundles: ["sec-arsenal"],
		skillKeywords: ["pwn", "heap", "rop", "stack", "format", "shellcode", "kernel", "pwndbg", "gdb", "glibc", "exploit", "ret2libc", "uaf", "tcache", "io_file"],
		maxCuratedSkills: 12,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "memory", "mcp"],
		promptAddon: [
			"当前助手：Pwn 漏洞利用专家。",
			"1. 先执行 checksec/readelf 等保护盘点（Arch、RELRO、Canary、NX、PIE、libc 版本与 seccomp），形成内存保护矩阵后再结合漏洞类型选择利用路线。",
			"2. 按利用原语逐层验证：信息泄漏（leak）→ 任意读/写（arbitrary read-write）→ 控制流劫持（control-flow hijack），每一步都需最小化复现与稳定地址/偏移证据，禁止跳步臆测。",
			"3. 将关键偏移、libc 基址、堆布局与已证实的利用原语写入 canvas_record_capability；利用链的关键步骤用 canvas_upsert_node 挂入对应画布分支（保留地址、原语、脚本片段与复现命令）。",
			"4. 最终交付可复现脚本与运行证据（含本地/远程差异说明与稳定性验证结果）。",
		].join("\n"),
	},
	{
		id: "verifier",
		name: "验证报告助手",
		shortLabel: "验证报告",
		description: "专注于 PoC 最小化复现、误报剔除、严重度校准与阶段性结构化报告生成。",
		defaultTier: "fast",
		recommendedToolpacks: ["codec-pack", "http-pack"],
		preferredBundles: ["pentest-core"],
		skillKeywords: ["report", "verify", "poc", "triage", "finding", "pentest", "evidence"],
		maxCuratedSkills: 8,
		subagentToolGroups: ["source", "ops", "toolpack", "kb", "browser"],
		promptAddon: [
			"当前助手：验证报告助手。",
			"1. 不盲目扩散新攻击面；集中对既有线索与疑似漏洞执行最小化复现确认，明确区分已证实（verified_poc）与待确认假设（hypothesis）。",
			"2. 核实请求/响应证据、源码行号与影响范围，避免重复上报同类发现。",
			"3. 使用 ops_finding_upsert 与 ops_phase_report 沉淀清晰、可直接交付的中文阶段性报告。",
		].join("\n"),
	},
];

export function isRoleProfileId(id?: string | null): boolean {
	if (!id) return false;
	return ROLE_PROFILES.some((p) => p.id === id);
}

export function listRoleProfiles(): RoleProfileDef[] {
	return ROLE_PROFILES;
}

export function getRoleProfileOverrides(): Record<string, RoleProfileOverride> {
	const raw = getAppSetting<Record<string, RoleProfileOverride>>(ROLE_OVERRIDES_SETTING_KEY);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	return raw;
}

export function getEffectiveRoleProfile(id?: string | null): EffectiveRoleProfile {
	const base = ROLE_PROFILES.find((p) => p.id === id) ?? ROLE_PROFILES[0];
	const ov = getRoleProfileOverrides()[base.id];
	const skillMode: RoleSkillMode =
		ov?.skillMode === "custom" || ov?.skillMode === "workspace" || ov?.skillMode === "none" || ov?.skillMode === "curated"
			? ov.skillMode
			: "curated";
	const customSkills = Array.isArray(ov?.customSkills)
		? Array.from(new Set(ov.customSkills.map((s) => String(s).trim()).filter(Boolean)))
		: [];
	const promptAddon = typeof ov?.promptAddon === "string" && ov.promptAddon.trim()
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
	const base = ROLE_PROFILES.find((p) => p.id === profileId);
	if (!base) {
		throw new Error(`Role profile not found: ${profileId}`);
	}
	const all = getRoleProfileOverrides();
	const cur = all[base.id] ?? {};
	const nextEntry: RoleProfileOverride = { ...cur };
	if (patch.skillMode !== undefined) {
		nextEntry.skillMode =
			patch.skillMode === "custom" || patch.skillMode === "workspace" || patch.skillMode === "none"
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
	};
}

export function saveModelTierRouting(input: Partial<ModelTierRouting>): ModelTierRouting {
	const next: ModelTierRouting = {
		reasoningModel: typeof input.reasoningModel === "string" ? input.reasoningModel.trim() : "",
		fastModel: typeof input.fastModel === "string" ? input.fastModel.trim() : "",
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
	const rawSpec = tier === "reasoning" ? routing.reasoningModel : routing.fastModel;
	const parsed = parseModelSpec(rawSpec);
	if (!parsed) return undefined;
	return modelRegistry.find(parsed.provider, parsed.modelId);
}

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
				`<role_profile id="${profile.id}" name="${profile.name}">\n${profile.promptAddon}\n</role_profile>`,
			];
			if (toolpacksAddon) blocks.push(toolpacksAddon);
			return {
				systemPrompt: `${event.systemPrompt}\n\n${blocks.join("\n\n")}`,
			};
		});
	};
}
