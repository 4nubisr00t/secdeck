import type {
	ModelInfo,
	ProviderApiProtocol,
	ProviderModelView,
	ProviderSummary,
	ProviderTestResult,
} from "../../../types";

export type ModelFilterMode = "all" | "enabled" | "reasoning" | "vision";

export type ProbeResultView = ProviderTestResult & {
	diagnosisCode?: string;
	actionableHint?: string;
};

export interface QuickSetupPayload {
	displayName?: string;
	baseUrl?: string;
	api?: ProviderApiProtocol;
	apiKey?: string;
	headers?: Record<string, string>;
	autoEnableCount?: number;
}

export interface FetchNoteLike {
	ok?: boolean;
	source?: string;
	note?: string;
	error?: string;
	models?: unknown[];
}

export interface AddProviderCardDef {
	id: string;
	name: string;
	desc: string;
}

export const CUSTOM_DRAFT_ID = "__custom__";
export const DEFAULT_CUSTOM_BASE_URL = "https://api.openai.com/v1";
export const EMPTY_MODELS: ProviderModelView[] = [];

export const FEATURED_ADD_CARDS: AddProviderCardDef[] = [
	{ id: "opencode-go", name: "OpenCode Go", desc: "多模型代码订阅端点" },
	{ id: "deepseek", name: "DeepSeek", desc: "官方 API · 推理与对话" },
	{ id: "anthropic", name: "Anthropic", desc: "Claude Messages 协议" },
	{ id: "openai", name: "OpenAI", desc: "GPT 系列官方接口" },
	{ id: "gemini", name: "Google Gemini", desc: "原生 Generative AI" },
	{ id: "openrouter", name: "OpenRouter", desc: "一个 Key 聚合多模型" },
	{ id: "ollama", name: "Ollama 本地", desc: "localhost 免密接入" },
	{ id: CUSTOM_DRAFT_ID, name: "自定义", desc: "OpenAI / Anthropic 兼容" },
];

export function serializeHeadersText(headers?: Record<string, string>): string {
	if (!headers) return "";
	return Object.entries(headers)
		.filter(([k, v]) => k.trim() && v.trim())
		.map(([k, v]) => `${k}: ${v}`)
		.join("\n");
}

export function parseHeadersText(raw: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const sep = trimmed.indexOf(":");
		if (sep <= 0) continue;
		const k = trimmed.slice(0, sep).trim();
		const v = trimmed.slice(sep + 1).trim();
		if (k && v) out[k] = v;
	}
	return out;
}

export function formatTokenCount(n: number): string {
	if (!n || n <= 0) return "自动";
	if (n >= 1_000_000) {
		const m = n / 1_000_000;
		return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
	}
	return `${Math.round(n / 1000)}k`;
}

export function makeCustomProviderId(name: string, existing: ProviderSummary[]): string {
	const slug =
		name
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 32) || "provider";
	const ids = new Set(existing.map((p) => p.id));
	let candidate = `custom-${slug}`;
	let n = 2;
	while (ids.has(candidate)) {
		candidate = `custom-${slug}-${n}`;
		n += 1;
	}
	return candidate;
}

export function removeRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
	if (!(key in record)) return record;
	const next = { ...record };
	delete next[key];
	return next;
}

export function buildFetchNote(fetchResult?: FetchNoteLike | null): string | null {
	if (!fetchResult) return null;
	if (fetchResult.ok) {
		const count = fetchResult.models?.length ?? 0;
		if (fetchResult.source === "remote") {
			return `已从远程拉取 ${count} 个模型`;
		}
		return `${fetchResult.note || "已加载内置模型目录"}（${count} 个）`;
	}
	return fetchResult.error || "拉取模型列表失败";
}

export function normalizeProbeResult(
	probe: ProbeResultView | null | undefined,
	fallbackBaseUrl: string,
): ProbeResultView {
	if (probe && typeof probe.ok === "boolean") {
		return {
			...probe,
			latencyMs: Number.isFinite(probe.latencyMs) ? probe.latencyMs : 0,
			status: Number.isFinite(probe.status) ? probe.status : 0,
			effectiveBaseUrl: probe.effectiveBaseUrl || fallbackBaseUrl,
		};
	}
	return {
		ok: false,
		status: 0,
		latencyMs: 0,
		effectiveBaseUrl: fallbackBaseUrl,
		error: "未返回连接探测结果",
		actionableHint: "连接探测未返回结果，请重试「仅测速」或检查本地服务状态。",
	};
}

export function isProviderConfigured(p: ProviderSummary): boolean {
	return Boolean(p.isConfigured || p.hasKey || p.models.some((m) => m.enabled));
}

export type ProviderStatusKind = "verified" | "failed" | "untested" | "unconfigured";

export interface ProviderStatusInfo {
	kind: ProviderStatusKind;
	label: string;
	latencyMs?: number;
	detail?: string;
	title: string;
}

type StatusProbeLike = Pick<
	ProviderTestResult,
	"ok" | "status" | "latencyMs" | "error" | "actionableHint"
>;

export function resolveProviderStatus(
	p: ProviderSummary,
	liveProbe?: ProbeResultView,
): ProviderStatusInfo {
	const configured = isProviderConfigured(p) || p.authType === "none";
	const persisted: StatusProbeLike | null =
		p.probeStatus && typeof p.probeStatus.ok === "boolean"
			? {
					ok: p.probeStatus.ok,
					status: p.probeStatus.status ?? 0,
					latencyMs: p.probeStatus.latencyMs ?? 0,
					error: p.probeStatus.error,
					actionableHint: p.probeStatus.actionableHint,
				}
			: null;
	const probe = liveProbe ?? persisted;
	if (probe && probe.ok === true) {
		const latency = Number.isFinite(probe.latencyMs) ? probe.latencyMs : 0;
		return {
			kind: "verified",
			label: "已连通",
			latencyMs: latency,
			detail: latency > 0 ? `${latency}ms` : undefined,
			title: `最近连接验证通过${latency > 0 ? ` · ${latency}ms` : ""}`,
		};
	}
	if (probe && probe.ok === false) {
		const detail = probe.actionableHint || probe.error || "连接验证未通过";
		return {
			kind: "failed",
			label: "验证失败",
			detail,
			title:
				[probe.error, probe.actionableHint].filter(Boolean).join(" · ") || detail,
		};
	}
	if (configured) {
		return {
			kind: "untested",
			label: "待验证",
			title: "配置已保存，但尚未完成连通性验证；点击「测速」验证连接。",
		};
	}
	return {
		kind: "unconfigured",
		label: "未配置",
		title: "尚未填写 API Key 或启用模型",
	};
}

export function providerStatusText(status: ProviderStatusInfo): string {
	if (status.kind === "verified" && status.latencyMs && status.latencyMs > 0) {
		return `${status.label} · ${status.latencyMs}ms`;
	}
	return status.label;
}

export function conciseErrorMessage(message?: string, maxLen = 72): string {
	const trimmed = (message || "").replace(/\s+/g, " ").trim();
	if (!trimmed) return "";
	return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

export function formatRouteCapability(m: ModelInfo): string {
	const parts = [m.reasoning ? "推理" : "通用"];
	const context = formatTokenCount(m.contextWindow);
	if (context && context !== "自动") parts.push(context);
	return parts.join(" · ");
}

export function providerBrandTone(providerId: string): string {
	let tone = "var(--accent)";
	switch (providerId) {
		case "opencode-go":
			tone = "var(--cyan)";
			break;
		case "deepseek":
		case "deepseek-responses":
			tone = "var(--violet)";
			break;
		case "anthropic":
			tone = "var(--amber)";
			break;
		case "openai":
			tone = "var(--green)";
			break;
		case "gemini":
		case "google":
			tone = "var(--accent)";
			break;
		case "openrouter":
			tone = "var(--violet)";
			break;
		case "ollama":
			tone = "var(--cyan)";
			break;
		default:
			if (providerId === CUSTOM_DRAFT_ID || providerId.startsWith("custom-")) {
				tone = "var(--text-secondary)";
			}
			break;
	}
	return tone;
}

export function makeDraftCustomProvider(): ProviderSummary {
	return {
		id: CUSTOM_DRAFT_ID,
		displayName: "自定义兼容端点",
		group: "custom",
		authType: "api-key",
		baseUrl: DEFAULT_CUSTOM_BASE_URL,
		api: "openai-completions",
		hasKey: false,
		maskedKey: "",
		headers: {},
		isConfigured: false,
		isCustom: true,
		hint: "使用 OpenAI / Anthropic 兼容协议接入任意中转或自托管端点。",
		discoveredAt: null,
		models: [],
	};
}
