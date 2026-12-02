import type { ModelRegistry } from "@mariozechner/pi-coding-agent";
import type { ExtensionFactory } from "@mariozechner/pi-coding-agent";
import { getAppSetting, setAppSetting } from "./db.js";
import type { ToolpackManager } from "./toolpack-manager.js";

export type ModelTier = "inherit" | "reasoning" | "fast";

export interface RoleProfileDef {
	id: string;
	name: string;
	shortLabel: string;
	description: string;
	defaultTier: ModelTier;
	recommendedToolpacks: string[];
	promptAddon: string;
}

export interface ModelTierRouting {
	reasoningModel: string;
	fastModel: string;
}

const MODEL_ROUTING_SETTING_KEY = "model_tier_routing";

export const ROLE_PROFILES: RoleProfileDef[] = [
	{
		id: "general",
		name: "通用全能",
		shortLabel: "通用",
		description: "兼顾信息测绘、漏洞验证、源码辅助与作战推进图同步的标准执行角色。",
		defaultTier: "inherit",
		recommendedToolpacks: ["codec-pack"],
		promptAddon:
			"当前角色：通用全能。结合目标范围（scope.json）、可用工具包与 MCP 服务稳健推进；重要发现与阶段结论应同步写入 Ops Graph。",
	},
	{
		id: "web-audit",
		name: "Web 评估与测绘",
		shortLabel: "Web 评估",
		description: "聚焦资产发现、认证鉴权、业务逻辑与 HTTP 请求验证，严格遵守 scope.json 边界。",
		defaultTier: "reasoning",
		recommendedToolpacks: ["codec-pack", "http-pack"],
		promptAddon: [
			"当前角色：Web 评估与测绘。",
			"1. 优先梳理域名/端口/API 路由与认证机制，并将关键资产与切入点沉淀到 Ops Graph（asset/intent/step）。",
			"2. 若已启用 http_inspect，优先使用它进行单步精细探测与响应头/状态码对比，避免盲目高频扫描。",
			"3. 对权限绕过、IDOR、SSRF、注入与配置缺陷给出可复现最小证据。",
		].join("\n"),
	},
	{
		id: "whitebox",
		name: "白盒源码审计",
		shortLabel: "白盒审计",
		description: "依托只读源码挂载工具追踪污染源到危险汇聚点，验证鉴权边界并绑定精确代码行号。",
		defaultTier: "reasoning",
		recommendedToolpacks: ["codec-pack"],
		promptAddon: [
			"当前角色：白盒源码审计。",
			"1. 优先使用只读工具 source_list / source_read / source_grep 浏览与检索已挂载的目标源码，禁止修改目标源码。",
			"2. 从路由入口、拦截器/中间件与危险 Sink（命令执行、SQL 拼接、反序列化、SSRF、路径穿越、越权判断）双向追踪调用链。",
			"3. 产出结论时必须附带精确文件路径、行号范围与触发前置条件，并在可能时联合动态请求核验。",
		].join("\n"),
	},
	{
		id: "miniprogram",
		name: "小程序分析",
		shortLabel: "小程序分析",
		description: "围绕 WMPF 小程序解包、分包 JS 审计、签名算法还原与 API 资产提取开展分析。",
		defaultTier: "reasoning",
		recommendedToolpacks: ["wmpf-pack", "codec-pack", "http-pack"],
		promptAddon: [
			"当前角色：小程序分析。",
			"1. 检查工作区是否已接入 WMPFWorkbench MCP（wmpf-pack），优先借助其解包与逆向工具定位 AppID、分包 JS 与核心配置文件。",
			"2. 重点审计硬编码密钥、请求加签逻辑、敏感接口域名、隐藏调试开关及 WebView 桥接安全，可结合 codec_* 与 source_grep 快速解码与检索。",
			"3. 提取的域名/API 端点及时写入 Ops Graph 资产列表，供进一步 HTTP 授权验证。",
		].join("\n"),
	},
	{
		id: "mobile-re",
		name: "移动与逆向分析",
		shortLabel: "移动逆向",
		description: "面向 APK/IPA 与 Native SO 逆向分析，结合 mobile_env_check、jadx/apktool/adb 与 IDA MCP。",
		defaultTier: "reasoning",
		recommendedToolpacks: ["mobile-re-pack", "codec-pack"],
		promptAddon: [
			"当前角色：移动与逆向分析。",
			"1. 如启用了 mobile-re-pack，先调用 mobile_env_check 盘点本机 adb、jadx、apktool 与 IDA Pro MCP 就绪状态。",
			"2. 对 APK/原生库先完成组件导出面、证书校验、JNI 接口、加解密例程与本地存储审计，再展开动态调试或协议还原。",
			"3. 输出关键函数地址、调用链或反编译片段作为 finding 证据。",
		].join("\n"),
	},
	{
		id: "verifier",
		name: "证据验证与报告",
		shortLabel: "验证报告",
		description: "专注于 PoC 最小化复现、误报剔除、严重度校准与阶段性结构化报告生成。",
		defaultTier: "fast",
		recommendedToolpacks: ["codec-pack", "http-pack"],
		promptAddon: [
			"当前角色：证据验证与报告。",
			"1. 不盲目扩散新攻击面；集中对既有线索与疑似漏洞执行最小化复现确认，明确区分已证实（verified）与待确认假设。",
			"2. 核实请求/响应证据、源码行号与影响范围，避免重复上报同类发现。",
			"3. 使用 ops_finding_upsert 与 ops_phase_report 沉淀清晰、可直接交付的中文阶段性报告。",
		].join("\n"),
	},
];

export function listRoleProfiles(): RoleProfileDef[] {
	return ROLE_PROFILES;
}

export function getRoleProfileById(id?: string | null): RoleProfileDef {
	return ROLE_PROFILES.find((p) => p.id === id) ?? ROLE_PROFILES[0];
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
			const profile = getRoleProfileById(deps.getRoleProfileId());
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
