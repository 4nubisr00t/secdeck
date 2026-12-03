/**
 * OpenHanako-compatible Provider Presets, 2026 Curated Default Models Catalog,
 * Protocol URL Normalization, Request Header Builders, Live Probing, and
 * Remote Model Normalization.
 */

export type ProviderGroup = "coding-plan" | "api" | "custom";
export type ProviderAuthType = "api-key" | "none";
export type ProviderApiProtocol =
	| "openai-completions"
	| "openai-responses"
	| "anthropic-messages"
	| "google-generative-ai";

export interface ProviderPreset {
	id: string;
	displayName: string;
	group: "coding-plan" | "api";
	authType: ProviderAuthType;
	baseUrl: string;
	api: ProviderApiProtocol;
	hint?: string;
}

export interface CatalogModelDef {
	id: string;
	name?: string;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
	vision?: boolean;
}

export interface ProbeProviderResult {
	ok: boolean;
	status: number;
	latencyMs: number;
	skipped?: string;
	error?: string;
	effectiveBaseUrl: string;
}

const DEFAULT_ANTHROPIC_PROBE_MODEL = "claude-haiku-4-5-20251001";

export const PROVIDER_PRESETS: ProviderPreset[] = [
	// ── Coding Plan ──
	{
		id: "dashscope-coding",
		displayName: "百炼 Coding Plan",
		group: "coding-plan",
		authType: "api-key",
		baseUrl: "https://coding.dashscope.aliyuncs.com/v1",
		api: "openai-completions",
		hint: "阿里云百炼 Coding Plan 订阅（API Key 通常以 sk-sp- 开头）",
	},
	{
		id: "zhipu-coding",
		displayName: "智谱 GLM Coding Plan",
		group: "coding-plan",
		authType: "api-key",
		baseUrl: "https://api.z.ai/api/coding/paas/v4",
		api: "openai-completions",
		hint: "Z.AI / 智谱 GLM DevPack Coding Plan 专用端点",
	},
	{
		id: "kimi-coding",
		displayName: "Kimi Coding Plan",
		group: "coding-plan",
		authType: "api-key",
		baseUrl: "https://api.kimi.com/coding/v1",
		api: "openai-completions",
		hint: "Moonshot Kimi Code 专用端点（支持 kimi-for-coding）",
	},
	{
		id: "volcengine-coding",
		displayName: "火山引擎 Coding Plan",
		group: "coding-plan",
		authType: "api-key",
		baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
		api: "openai-completions",
		hint: "火山方舟 Coding Plan 专用端点（Doubao Seed Code / DeepSeek / GLM / Kimi）",
	},
	{
		id: "minimax-token-plan",
		displayName: "MiniMax Token Plan",
		group: "coding-plan",
		authType: "api-key",
		baseUrl: "https://api.minimaxi.com/anthropic",
		api: "anthropic-messages",
		hint: "MiniMax Token Plan（Anthropic 协议兼容端点）",
	},
	{
		id: "mimo-token-plan",
		displayName: "小米 MiMo Token Plan",
		group: "coding-plan",
		authType: "api-key",
		baseUrl: "https://token-plan-cn.xiaomimimo.com/v1",
		api: "openai-completions",
		hint: "小米 MiMo Token Plan 国内专用端点",
	},
	{
		id: "opencode-go",
		displayName: "OpenCode Go",
		group: "coding-plan",
		authType: "api-key",
		baseUrl: "https://opencode.ai/zen/go/v1",
		api: "openai-completions",
		hint: "OpenCode Go 多模型代码订阅端点",
	},

	// ── API Providers ──
	{
		id: "anthropic",
		displayName: "Anthropic",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.anthropic.com",
		api: "anthropic-messages",
	},
	{
		id: "openai",
		displayName: "OpenAI",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.openai.com/v1",
		api: "openai-completions",
	},
	{
		id: "gemini",
		displayName: "Google Gemini",
		group: "api",
		authType: "api-key",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		api: "google-generative-ai",
	},
	{
		id: "deepseek",
		displayName: "DeepSeek",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.deepseek.com",
		api: "openai-completions",
	},
	{
		id: "deepseek-responses",
		displayName: "DeepSeek (Responses)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.deepseek.com",
		api: "openai-responses",
	},
	{
		id: "dashscope",
		displayName: "阿里云百炼 (DashScope)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
		api: "openai-completions",
	},
	{
		id: "volcengine",
		displayName: "火山引擎 (豆包)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
		api: "openai-completions",
	},
	{
		id: "moonshot",
		displayName: "Moonshot (Kimi)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.moonshot.cn/v1",
		api: "openai-completions",
	},
	{
		id: "zhipu",
		displayName: "智谱 AI (GLM)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://open.bigmodel.cn/api/paas/v4",
		api: "openai-completions",
	},
	{
		id: "siliconflow",
		displayName: "SiliconFlow (硅基流动)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.siliconflow.cn/v1",
		api: "openai-completions",
	},
	{
		id: "minimax",
		displayName: "MiniMax",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.minimaxi.com/anthropic",
		api: "anthropic-messages",
	},
	{
		id: "mimo",
		displayName: "小米 (MiMo)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.xiaomimimo.com/v1",
		api: "openai-completions",
	},
	{
		id: "xai",
		displayName: "xAI (Grok)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.x.ai/v1",
		api: "openai-completions",
	},
	{
		id: "openrouter",
		displayName: "OpenRouter",
		group: "api",
		authType: "api-key",
		baseUrl: "https://openrouter.ai/api/v1",
		api: "openai-completions",
	},
	{
		id: "groq",
		displayName: "Groq",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.groq.com/openai/v1",
		api: "openai-completions",
	},
	{
		id: "mistral",
		displayName: "Mistral AI",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.mistral.ai/v1",
		api: "openai-completions",
	},
	{
		id: "modelscope",
		displayName: "魔搭 (ModelScope)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api-inference.modelscope.cn/v1",
		api: "openai-completions",
	},
	{
		id: "hunyuan",
		displayName: "腾讯混元",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
		api: "openai-completions",
	},
	{
		id: "stepfun",
		displayName: "阶跃星辰 (StepFun)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.stepfun.com/v1",
		api: "openai-completions",
	},
	{
		id: "baichuan",
		displayName: "百川智能",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.baichuan-ai.com/v1",
		api: "openai-completions",
	},
	{
		id: "baidu-cloud",
		displayName: "百度智能云 (文心)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://qianfan.baidubce.com/v2",
		api: "openai-completions",
	},
	{
		id: "infini",
		displayName: "无问芯穹 (Infini)",
		group: "api",
		authType: "api-key",
		baseUrl: "https://cloud.infini-ai.com/maas/v1",
		api: "openai-completions",
	},
	{
		id: "together",
		displayName: "Together AI",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.together.xyz/v1",
		api: "openai-completions",
	},
	{
		id: "fireworks",
		displayName: "Fireworks AI",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.fireworks.ai/inference/v1",
		api: "openai-completions",
	},
	{
		id: "perplexity",
		displayName: "Perplexity",
		group: "api",
		authType: "api-key",
		baseUrl: "https://api.perplexity.ai",
		api: "openai-completions",
	},
	{
		id: "ollama",
		displayName: "Ollama (本地)",
		group: "api",
		authType: "none",
		baseUrl: "http://localhost:11434/v1",
		api: "openai-completions",
		hint: "本地 Ollama 服务免 API Key 直接接入，可直接拉取本地已下载模型",
	},
];

const GEMINI_DEFAULT_MODELS: CatalogModelDef[] = [
	{ id: "gemini-3-pro-preview", name: "Gemini 3 Pro Preview", contextWindow: 1_000_000, maxTokens: 65536, reasoning: true, vision: true },
	{ id: "gemini-3-flash-preview", name: "Gemini 3 Flash Preview", contextWindow: 1_000_000, maxTokens: 65536, reasoning: true, vision: true },
	{ id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", contextWindow: 1_000_000, maxTokens: 65536, reasoning: true, vision: true },
	{ id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", contextWindow: 1_000_000, maxTokens: 65536, reasoning: true, vision: true },
];

export const DEFAULT_PROVIDER_MODELS: Record<string, CatalogModelDef[]> = {
	anthropic: [
		{ id: "claude-opus-4-6", name: "Claude Opus 4.6", contextWindow: 200_000, maxTokens: 32_000, reasoning: true, vision: true },
		{ id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", contextWindow: 200_000, maxTokens: 32_000, reasoning: true, vision: true },
		{ id: "claude-haiku-4-5-20251001", name: "Claude Haiku 4.5", contextWindow: 200_000, maxTokens: 16_384, reasoning: false, vision: true },
	],
	openai: [
		{ id: "gpt-5.6", name: "GPT-5.6", contextWindow: 256_000, maxTokens: 32_000, reasoning: true, vision: true },
		{ id: "gpt-5.4", name: "GPT-5.4", contextWindow: 256_000, maxTokens: 32_000, reasoning: true, vision: true },
		{ id: "gpt-5.4-mini", name: "GPT-5.4 Mini", contextWindow: 256_000, maxTokens: 16_384, reasoning: false, vision: true },
		{ id: "gpt-4.1", name: "GPT-4.1", contextWindow: 1_000_000, maxTokens: 32_768, reasoning: false, vision: true },
	],
	gemini: GEMINI_DEFAULT_MODELS,
	google: GEMINI_DEFAULT_MODELS,
	deepseek: [
		{ id: "deepseek-chat", name: "DeepSeek Chat", contextWindow: 128_000, maxTokens: 8192, reasoning: false, vision: false },
		{ id: "deepseek-reasoner", name: "DeepSeek Reasoner", contextWindow: 128_000, maxTokens: 65_536, reasoning: true, vision: false },
		{ id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 128_000, maxTokens: 65_536, reasoning: true, vision: false },
		{ id: "deepseek-v4-flash", name: "DeepSeek V4 Flash", contextWindow: 128_000, maxTokens: 16_384, reasoning: false, vision: false },
	],
	"deepseek-responses": [
		{ id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 128_000, maxTokens: 65_536, reasoning: true, vision: false },
		{ id: "deepseek-v4-flash", name: "DeepSeek V4 Flash", contextWindow: 128_000, maxTokens: 16_384, reasoning: false, vision: false },
	],
	dashscope: [
		{ id: "qwen3.6-plus", name: "Qwen 3.6 Plus", contextWindow: 1_000_000, maxTokens: 65_536, reasoning: true, vision: true },
		{ id: "qwen3.5-plus", name: "Qwen 3.5 Plus", contextWindow: 1_000_000, maxTokens: 65_536, reasoning: true, vision: true },
		{ id: "qwen3-max", name: "Qwen 3 Max", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: false },
		{ id: "qwen3-coder-plus", name: "Qwen 3 Coder Plus", contextWindow: 1_000_000, maxTokens: 65_536, reasoning: false, vision: false },
	],
	"dashscope-coding": [
		{ id: "qwen3.5-plus", name: "Qwen 3.5 Plus", contextWindow: 1_000_000, maxTokens: 65_536, reasoning: true, vision: true },
		{ id: "qwen3-coder-next", name: "Qwen 3 Coder Next", contextWindow: 256_000, maxTokens: 65_536, reasoning: false, vision: false },
		{ id: "qwen3-coder-plus", name: "Qwen 3 Coder Plus", contextWindow: 1_000_000, maxTokens: 65_536, reasoning: false, vision: false },
		{ id: "glm-5", name: "GLM-5", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "kimi-k2.5", name: "Kimi K2.5", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: true },
		{ id: "MiniMax-M2.5", name: "MiniMax M2.5", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	zhipu: [
		{ id: "glm-5.2", name: "GLM-5.2", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "glm-5", name: "GLM-5", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "glm-4.7", name: "GLM-4.7", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "glm-4.6v", name: "GLM-4.6V", contextWindow: 128_000, maxTokens: 16_384, reasoning: false, vision: true },
	],
	"zhipu-coding": [
		{ id: "glm-5.2", name: "GLM-5.2", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "glm-5", name: "GLM-5", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "glm-4.7", name: "GLM-4.7", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	moonshot: [
		{ id: "kimi-k2.5", name: "Kimi K2.5", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: true },
		{ id: "kimi-k2-thinking", name: "Kimi K2 Thinking", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: false },
		{ id: "moonshot-v1-128k", name: "Moonshot v1 128K", contextWindow: 128_000, maxTokens: 16_384, reasoning: false, vision: false },
	],
	"kimi-coding": [
		{ id: "kimi-for-coding", name: "Kimi for Coding", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: true },
	],
	volcengine: [
		{ id: "doubao-seed-2-0-pro-260215", name: "Doubao Seed 2.0 Pro", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: true },
		{ id: "doubao-seed-2-0-lite-260215", name: "Doubao Seed 2.0 Lite", contextWindow: 256_000, maxTokens: 16_384, reasoning: false, vision: true },
		{ id: "deepseek-v3-2-251201", name: "DeepSeek V3.2 (Volc)", contextWindow: 128_000, maxTokens: 16_384, reasoning: false, vision: false },
	],
	"volcengine-coding": [
		{ id: "doubao-seed-code", name: "Doubao Seed Code", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: true },
		{ id: "ark-code-latest", name: "Ark Code Latest", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: false },
		{ id: "glm-4.7", name: "GLM-4.7", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "deepseek-v3.2", name: "DeepSeek V3.2", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "kimi-k2.5", name: "Kimi K2.5", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: true },
	],
	minimax: [
		{ id: "MiniMax-M3", name: "MiniMax M3", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "MiniMax-M2.7", name: "MiniMax M2.7", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "MiniMax-M2.5", name: "MiniMax M2.5", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	"minimax-token-plan": [
		{ id: "MiniMax-M3", name: "MiniMax M3", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "MiniMax-M2.7", name: "MiniMax M2.7", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "MiniMax-M2.5", name: "MiniMax M2.5", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	mimo: [
		{ id: "mimo-v2.5-pro", name: "MiMo V2.5 Pro", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: false },
		{ id: "mimo-v2-pro", name: "MiMo V2 Pro", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: false },
		{ id: "mimo-v2-omni", name: "MiMo V2 Omni", contextWindow: 256_000, maxTokens: 16_384, reasoning: true, vision: true },
		{ id: "mimo-v2-flash", name: "MiMo V2 Flash", contextWindow: 256_000, maxTokens: 16_384, reasoning: false, vision: false },
	],
	"mimo-token-plan": [
		{ id: "mimo-v2.5-pro", name: "MiMo V2.5 Pro", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: false },
		{ id: "mimo-v2-pro", name: "MiMo V2 Pro", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: false },
		{ id: "mimo-v2-omni", name: "MiMo V2 Omni", contextWindow: 256_000, maxTokens: 16_384, reasoning: true, vision: true },
		{ id: "mimo-v2-flash", name: "MiMo V2 Flash", contextWindow: 256_000, maxTokens: 16_384, reasoning: false, vision: false },
	],
	siliconflow: [
		{ id: "deepseek-ai/DeepSeek-V3.2", name: "DeepSeek V3.2", contextWindow: 128_000, maxTokens: 16_384, reasoning: false, vision: false },
		{ id: "deepseek-ai/DeepSeek-R1", name: "DeepSeek R1", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "Qwen/Qwen3-Coder-480B-A35B-Instruct", name: "Qwen3 Coder 480B", contextWindow: 256_000, maxTokens: 32_768, reasoning: false, vision: false },
		{ id: "zai-org/GLM-5", name: "GLM-5", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	xai: [
		{ id: "grok-4.5", name: "Grok 4.5", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: true },
		{ id: "grok-4", name: "Grok 4", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: true },
		{ id: "grok-3", name: "Grok 3", contextWindow: 131_072, maxTokens: 16_384, reasoning: false, vision: false },
	],
	openrouter: [
		{ id: "anthropic/claude-opus-4.6", name: "Claude Opus 4.6", contextWindow: 200_000, maxTokens: 32_000, reasoning: true, vision: true },
		{ id: "anthropic/claude-sonnet-4.6", name: "Claude Sonnet 4.6", contextWindow: 200_000, maxTokens: 32_000, reasoning: true, vision: true },
		{ id: "openai/gpt-5.4", name: "GPT-5.4", contextWindow: 256_000, maxTokens: 32_000, reasoning: true, vision: true },
		{ id: "google/gemini-3-pro-preview", name: "Gemini 3 Pro Preview", contextWindow: 1_000_000, maxTokens: 65_536, reasoning: true, vision: true },
		{ id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 128_000, maxTokens: 65_536, reasoning: true, vision: false },
	],
	groq: [
		{ id: "llama-3.3-70b-versatile", name: "Llama 3.3 70B Versatile", contextWindow: 128_000, maxTokens: 8192, reasoning: false, vision: false },
		{ id: "qwen/qwen3-32b", name: "Qwen3 32B", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	mistral: [
		{ id: "mistral-large-latest", name: "Mistral Large Latest", contextWindow: 128_000, maxTokens: 16_384, reasoning: false, vision: true },
		{ id: "codestral-latest", name: "Codestral Latest", contextWindow: 256_000, maxTokens: 16_384, reasoning: false, vision: false },
	],
	modelscope: [
		{ id: "Qwen/Qwen3-Coder-480B-A35B-Instruct", name: "Qwen3 Coder 480B", contextWindow: 256_000, maxTokens: 32_768, reasoning: false, vision: false },
		{ id: "deepseek-ai/DeepSeek-R1-0528", name: "DeepSeek R1 0528", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	hunyuan: [
		{ id: "hunyuan-turbos-latest", name: "Hunyuan TurboS", contextWindow: 128_000, maxTokens: 16_384, reasoning: false, vision: false },
		{ id: "hunyuan-t1-latest", name: "Hunyuan T1", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	stepfun: [
		{ id: "step-2-16k", name: "Step-2 16K", contextWindow: 16_384, maxTokens: 8192, reasoning: false, vision: false },
		{ id: "step-r1-v-mini", name: "Step R1-V Mini", contextWindow: 64_000, maxTokens: 8192, reasoning: true, vision: true },
	],
	baichuan: [
		{ id: "Baichuan4-Turbo", name: "Baichuan4 Turbo", contextWindow: 128_000, maxTokens: 8192, reasoning: false, vision: false },
	],
	"baidu-cloud": [
		{ id: "ernie-4.5-turbo-128k", name: "ERNIE 4.5 Turbo 128K", contextWindow: 128_000, maxTokens: 16_384, reasoning: false, vision: false },
		{ id: "ernie-x1-turbo-32k", name: "ERNIE X1 Turbo", contextWindow: 32_768, maxTokens: 16_384, reasoning: true, vision: false },
	],
	infini: [
		{ id: "deepseek-r1", name: "DeepSeek R1", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "qwen3-235b-a22b", name: "Qwen3 235B", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	together: [
		{ id: "deepseek-ai/DeepSeek-R1", name: "DeepSeek R1", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "Qwen/Qwen3-235B-A22B-fp8-tput", name: "Qwen3 235B A22B", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	fireworks: [
		{ id: "accounts/fireworks/models/deepseek-r1", name: "DeepSeek R1", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "accounts/fireworks/models/qwen3-235b-a22b", name: "Qwen3 235B A22B", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	perplexity: [
		{ id: "sonar-pro", name: "Sonar Pro", contextWindow: 200_000, maxTokens: 8192, reasoning: false, vision: false },
		{ id: "sonar-reasoning-pro", name: "Sonar Reasoning Pro", contextWindow: 128_000, maxTokens: 8192, reasoning: true, vision: false },
	],
	"opencode-go": [
		{ id: "glm-5", name: "GLM-5", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "kimi-k2.5", name: "Kimi K2.5", contextWindow: 256_000, maxTokens: 32_768, reasoning: true, vision: true },
		{ id: "minimax-m2.5", name: "MiniMax M2.5", contextWindow: 200_000, maxTokens: 16_384, reasoning: true, vision: false },
	],
	ollama: [
		{ id: "qwen3:14b", name: "Qwen3 14B", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "deepseek-r1:14b", name: "DeepSeek R1 14B", contextWindow: 128_000, maxTokens: 16_384, reasoning: true, vision: false },
		{ id: "qwen2.5-coder:14b", name: "Qwen2.5 Coder 14B", contextWindow: 128_000, maxTokens: 8192, reasoning: false, vision: false },
	],
};

export function findPreset(id: string): ProviderPreset | undefined {
	const norm = id === "google" ? "gemini" : id;
	return PROVIDER_PRESETS.find((p) => p.id === id || p.id === norm);
}

/** Mask an API key for safe display without leaking secrets. */
export function maskApiKey(key: string): string {
	const s = (key || "").trim();
	if (!s) return "";
	if (s.length <= 12) return "****";
	return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

/** Detect masked placeholders so partial edits never overwrite a saved secret. */
export function isMaskedSecretValue(val: string | undefined): boolean {
	if (!val) return false;
	const s = val.trim();
	return s === "****" || s === "********" || /^[^\s]{2,10}\.\.\.[^\s]{2,8}$/.test(s);
}

/** Strip non-ASCII chars introduced by IME when pasting keys. */
export function sanitizeApiKey(raw: string | undefined): string {
	if (!raw) return "";
	return raw.replace(/[^\x20-\x7E]/g, "").trim();
}

export function normalizeCustomHeaders(input?: Record<string, string>): Record<string, string> {
	if (!input || typeof input !== "object") return {};
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(input)) {
		const key = String(k || "").trim();
		const val = String(v ?? "").trim();
		if (key && val) out[key] = val;
	}
	return out;
}

export function parseHeadersJson(raw?: string): Record<string, string> {
	if (!raw || !raw.trim()) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return normalizeCustomHeaders(parsed as Record<string, string>);
	} catch {
		return {};
	}
}

export function appendProviderApiPath(baseUrl: string, suffixPath: string): string {
	const base = String(baseUrl || "").trim().replace(/\/+$/, "");
	const suffix = suffixPath.startsWith("/") ? suffixPath : `/${suffixPath}`;
	if (!base) return suffix;
	if (suffix.startsWith("/v1/") && /\/v1$/i.test(base)) {
		return `${base}${suffix.slice(3)}`;
	}
	return `${base}${suffix}`;
}

function stripTerminalEndpointSuffix(baseUrl: string): string {
	return baseUrl
		.trim()
		.replace(/\/+$/, "")
		.replace(/\/chat\/completions$/i, "")
		.replace(/\/responses$/i, "")
		.replace(/\/v1\/messages$/i, "")
		.replace(/\/messages$/i, "")
		.replace(/\/+$/, "");
}

/**
 * Normalize provider baseUrl to the shape expected by Pi SDK & probe endpoints
 * (ported from OpenHanako `normalizeProviderBaseUrlForApi`).
 */
export function normalizeProviderBaseUrlForApi(params: {
	provider?: string;
	baseUrl: string;
	api: string;
}): string {
	const provider = String(params.provider || "").trim();
	const api = String(params.api || "openai-completions").trim();
	let base = stripTerminalEndpointSuffix(params.baseUrl || "");
	if (!base) return "";

	if (api === "anthropic-messages") {
		base = base.replace(/\/v1$/i, "");
		if ((provider === "minimax" || provider === "minimax-token-plan") && /minimaxi\.com|minimax\.io/i.test(base)) {
			try {
				const parsed = new URL(base);
				const parts = parsed.pathname.split("/").filter(Boolean);
				if (parts.length === 0 || (parts.length === 1 && parts[0] === "v1")) {
					parsed.pathname = "/anthropic";
					parsed.search = "";
					parsed.hash = "";
					return parsed.toString().replace(/\/+$/, "");
				}
			} catch {
				/* keep cleaned base */
			}
		}
		return base;
	}

	if (provider === "kimi-coding") {
		try {
			const parsed = new URL(base);
			const pathname = parsed.pathname.replace(/\/+$/, "");
			if (!/\/v1$/i.test(pathname)) {
				parsed.pathname = `${pathname}/v1`;
				parsed.search = "";
				parsed.hash = "";
				return parsed.toString().replace(/\/+$/, "");
			}
			return parsed.toString().replace(/\/+$/, "");
		} catch {
			return /\/v1$/i.test(base) ? base : `${base}/v1`;
		}
	}

	if (provider === "ollama" && !/\/v1$/i.test(base)) {
		return `${base}/v1`;
	}

	return base;
}

export function isZhipuCompatProvider(provider: string, baseUrl: string, api: string): boolean {
	if (api !== "openai-completions") return false;
	return (
		provider === "zhipu" ||
		provider === "zhipu-coding" ||
		/open\.bigmodel\.cn|api\.z\.ai|\/api\/(?:coding\/)?paas\/v4/i.test(baseUrl)
	);
}

/**
 * Build auth + content headers appropriate for each wire protocol
 * (ported from OpenHanako `buildProviderRequestHeaders`).
 */
export function buildProviderRequestHeaders(params: {
	api: string;
	apiKey?: string;
	headers?: Record<string, string>;
	allowMissingApiKey?: boolean;
}): Record<string, string> {
	const out: Record<string, string> = {};
	const key = sanitizeApiKey(params.apiKey);

	if (params.api === "anthropic-messages") {
		out["Content-Type"] = "application/json";
		out["anthropic-version"] = "2023-06-01";
		if (key) out["x-api-key"] = key;
	} else if (params.api === "google-generative-ai") {
		if (key) out["x-goog-api-key"] = key;
	} else {
		if (key) out.Authorization = `Bearer ${key}`;
	}

	if (!key && !params.allowMissingApiKey && params.api !== "anthropic-messages") {
		// Leave headers minimal when keyless local endpoint is called
	}

	if (params.headers) {
		for (const [k, v] of Object.entries(params.headers)) {
			if (k && v) out[k] = v;
		}
	}
	return out;
}

export function buildProbeUrl(baseUrl: string, api: string): { url: string; method: "GET" | "POST" } {
	if (api === "anthropic-messages") {
		return { url: appendProviderApiPath(baseUrl, "/v1/messages"), method: "POST" };
	}
	const clean = String(baseUrl || "").replace(/\/+$/, "");
	return { url: `${clean}/models`, method: "GET" };
}

async function parseErrorResponse(res: Response): Promise<string> {
	const fallback = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`;
	const ct = res.headers.get("content-type") || "";
	try {
		if (ct.includes("application/json")) {
			const data = (await res.json()) as { error?: { message?: string } | string; message?: string };
			const msg =
				typeof data?.error === "string"
					? data.error
					: data?.error?.message || data?.message;
			if (typeof msg === "string" && msg.trim()) {
				return msg.trim().slice(0, 400);
			}
		} else if (ct.startsWith("text/") && !ct.includes("html")) {
			const text = (await res.text()).trim();
			if (text) return text.slice(0, 400);
		}
	} catch {
		/* fallback below */
	}
	return fallback;
}

/**
 * Live connection probe matching OpenHanako `probeProvider`.
 */
export async function probeProvider(params: {
	provider?: string;
	baseUrl: string;
	api: string;
	apiKey?: string;
	modelId?: string;
	headers?: Record<string, string>;
}): Promise<ProbeProviderResult> {
	const effectiveBaseUrl = normalizeProviderBaseUrlForApi({
		provider: params.provider,
		baseUrl: params.baseUrl,
		api: params.api,
	});
	if (!effectiveBaseUrl) {
		return { ok: false, status: 0, latencyMs: 0, error: "Base URL 不能为空", effectiveBaseUrl };
	}

	const probe = buildProbeUrl(effectiveBaseUrl, params.api);
	const headers = buildProviderRequestHeaders({
		api: params.api,
		apiKey: params.apiKey,
		headers: params.headers,
		allowMissingApiKey: true,
	});

	const started = Date.now();
	try {
		const res =
			params.api === "anthropic-messages"
				? await fetch(probe.url, {
						method: "POST",
						headers,
						body: JSON.stringify({
							model: params.modelId || DEFAULT_ANTHROPIC_PROBE_MODEL,
							max_tokens: 1,
							messages: [{ role: "user", content: "." }],
						}),
						signal: AbortSignal.timeout(10000),
					})
				: await fetch(probe.url, {
						method: "GET",
						headers,
						signal: AbortSignal.timeout(10000),
					});

		const latencyMs = Date.now() - started;
		if (res.ok) {
			return { ok: true, status: res.status, latencyMs, effectiveBaseUrl };
		}
		return {
			ok: false,
			status: res.status,
			latencyMs,
			error: await parseErrorResponse(res),
			effectiveBaseUrl,
		};
	} catch (err) {
		return {
			ok: false,
			status: 0,
			latencyMs: Date.now() - started,
			error: err instanceof Error ? err.message : String(err),
			effectiveBaseUrl,
		};
	}
}

const NON_CHAT_MODEL_RE = /(?:^|\/|-)(?:embedding|embed|bge-|rerank|whisper|tts|audio-preview|transcribe|dall-e|image-gen|moderation|omni-moderation)(?:-|$)/i;

/**
 * Normalize remote `/models` response payloads across OpenAI, Anthropic, and Gemini wire formats,
 * then enrich with known 2026 catalog defaults.
 */
export function normalizeRemoteModels(provider: string, payload: unknown, api: string): CatalogModelDef[] {
	const knownMap = new Map(
		(DEFAULT_PROVIDER_MODELS[provider] || []).map((m) => [m.id.toLowerCase(), m]),
	);
	const rawList: CatalogModelDef[] = [];

	if (api === "google-generative-ai" && payload && typeof payload === "object" && Array.isArray((payload as { models?: unknown[] }).models)) {
		const models = (payload as {
			models: Array<{
				name?: string;
				displayName?: string;
				inputTokenLimit?: number;
				outputTokenLimit?: number;
				supportedGenerationMethods?: string[];
				thinking?: boolean;
			}>;
		}).models;
		for (const item of models) {
			const methods = item.supportedGenerationMethods || [];
			if (methods.length > 0 && !methods.includes("generateContent")) continue;
			const id = String(item.name || "").replace(/^models\//, "").trim();
			if (!id || NON_CHAT_MODEL_RE.test(id)) continue;
			rawList.push({
				id,
				name: item.displayName || id,
				contextWindow: item.inputTokenLimit || undefined,
				maxTokens: item.outputTokenLimit || undefined,
				reasoning: Boolean(item.thinking || /gemini-2\.5|gemini-3|thinking/i.test(id)),
				vision: true,
			});
		}
	} else {
		const arr = Array.isArray(payload)
			? payload
			: payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown[] }).data)
				? (payload as { data: unknown[] }).data
				: payload && typeof payload === "object" && Array.isArray((payload as { models?: unknown[] }).models)
					? (payload as { models: unknown[] }).models
					: [];

		for (const item of arr) {
			if (typeof item === "string") {
				const id = item.trim();
				if (id && !NON_CHAT_MODEL_RE.test(id)) rawList.push({ id, name: id });
				continue;
			}
			if (!item || typeof item !== "object") continue;
			const rec = item as {
				id?: string;
				model?: string;
				name?: string;
				display_name?: string;
				context_length?: number;
				contextWindow?: number;
				max_tokens?: number;
				maxTokens?: number;
				max_output_tokens?: number;
				reasoning?: boolean;
				vision?: boolean;
				architecture?: { modality?: string; input_modalities?: string[] };
			};
			const id = String(rec.id || rec.model || rec.name || "").trim();
			if (!id || NON_CHAT_MODEL_RE.test(id)) continue;
			const hasImageModality =
				Boolean(rec.vision) ||
				Boolean(rec.architecture?.input_modalities?.includes("image")) ||
				/vl|vision|omni|4o|4\.1|gpt-5|claude-|gemini-|kimi-k2\.5/i.test(id);
			const isReasoning =
				Boolean(rec.reasoning) ||
				/(?:reasoner|thinking|-r1\b|\bo[134]\b|gpt-5|claude-(?:opus|sonnet)-4|glm-5|glm-4\.7|minimax-m|qwen3\.[56]|grok-4)/i.test(id);

			rawList.push({
				id,
				name: rec.display_name || (rec.name && rec.name !== id ? rec.name : id),
				contextWindow: rec.contextWindow || rec.context_length || undefined,
				maxTokens: rec.maxTokens || rec.max_output_tokens || rec.max_tokens || undefined,
				reasoning: isReasoning,
				vision: hasImageModality,
			});
		}
	}

	const deduped = new Map<string, CatalogModelDef>();
	for (const item of rawList) {
		const known = knownMap.get(item.id.toLowerCase());
		deduped.set(item.id, {
			id: item.id,
			name: item.name && item.name !== item.id ? item.name : (known?.name || item.id),
			contextWindow: item.contextWindow || known?.contextWindow || 128_000,
			maxTokens: item.maxTokens || known?.maxTokens || 8192,
			reasoning: item.reasoning ?? known?.reasoning ?? false,
			vision: item.vision ?? known?.vision ?? false,
		});
	}

	// Merge any curated defaults not returned by remote endpoint (e.g. coding-plan aliases)
	for (const def of DEFAULT_PROVIDER_MODELS[provider] || []) {
		if (!deduped.has(def.id)) {
			deduped.set(def.id, { ...def });
		}
	}

	return Array.from(deduped.values());
}
