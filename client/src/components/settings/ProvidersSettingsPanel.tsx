import { useEffect, useMemo, useState } from "react";
import type * as React from "react";
import {
	Aperture,
	BadgeCheck,
	Bot,
	Boxes,
	Brain,
	Check,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	CircleCheck,
	CircleX,
	Cloud,
	Eye,
	EyeOff,
	Gauge,
	HardDrive,
	Info,
	KeyRound,
	Layers,
	LoaderCircle,
	Plug,
	Plus,
	RefreshCw,
	Route,
	Search,
	Settings2,
	SlidersHorizontal,
	Sparkles,
	Star,
	Terminal,
	Trash,
	WandSparkles,
	Zap,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type {
	ModelInfo,
	ModelTierRouting,
	ProviderApiProtocol,
	ProviderFetchModelsResult,
	ProviderModelView,
	ProviderSummary,
	ProviderTestResult,
	QuickSetupProviderResult,
} from "../../types";

interface Props {
	providers: ProviderSummary[];
	models: ModelInfo[];
	modelRouting: ModelTierRouting;
	setProvidersAndModels: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	setModelRouting: (routing: ModelTierRouting) => void;
	showToast: (msg: string) => void;
	onDirtyChange?: (dirty: boolean) => void;
}

type ModelFilterMode = "all" | "enabled" | "reasoning" | "vision";

type ProbeResultView = ProviderTestResult & {
	diagnosisCode?: string;
	actionableHint?: string;
};

interface QuickSetupPayload {
	displayName?: string;
	baseUrl?: string;
	api?: ProviderApiProtocol;
	apiKey?: string;
	headers?: Record<string, string>;
	autoEnableCount?: number;
}

interface FetchNoteLike {
	ok?: boolean;
	source?: string;
	note?: string;
	error?: string;
	models?: unknown[];
}

interface AddProviderCardDef {
	id: string;
	name: string;
	desc: string;
}

const CUSTOM_DRAFT_ID = "__custom__";
const DEFAULT_CUSTOM_BASE_URL = "https://api.openai.com/v1";
const EMPTY_MODELS: ProviderModelView[] = [];

const FEATURED_ADD_CARDS: AddProviderCardDef[] = [
	{ id: "opencode-go", name: "OpenCode Go", desc: "多模型代码订阅端点" },
	{ id: "deepseek", name: "DeepSeek", desc: "官方 API · 推理与对话" },
	{ id: "anthropic", name: "Anthropic", desc: "Claude Messages 协议" },
	{ id: "openai", name: "OpenAI", desc: "GPT 系列官方接口" },
	{ id: "gemini", name: "Google Gemini", desc: "原生 Generative AI" },
	{ id: "openrouter", name: "OpenRouter", desc: "一个 Key 聚合多模型" },
	{ id: "ollama", name: "Ollama 本地", desc: "localhost 免密接入" },
	{ id: CUSTOM_DRAFT_ID, name: "自定义", desc: "OpenAI / Anthropic 兼容" },
];







function serializeHeadersText(headers?: Record<string, string>): string {
	if (!headers) return "";
	return Object.entries(headers)
		.filter(([k, v]) => k.trim() && v.trim())
		.map(([k, v]) => `${k}: ${v}`)
		.join("\n");
}

function parseHeadersText(raw: string): Record<string, string> {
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

function formatTokenCount(n: number): string {
	if (!n || n <= 0) return "自动";
	if (n >= 1_000_000) {
		const m = n / 1_000_000;
		return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
	}
	return `${Math.round(n / 1000)}k`;
}

function makeCustomProviderId(name: string, existing: ProviderSummary[]): string {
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

function removeRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
	if (!(key in record)) return record;
	const next = { ...record };
	delete next[key];
	return next;
}

function buildFetchNote(fetchResult?: FetchNoteLike | null): string | null {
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

function normalizeProbeResult(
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

function isProviderConfigured(p: ProviderSummary): boolean {
	return Boolean(p.isConfigured || p.hasKey || p.models.some((m) => m.enabled));
}

type ProviderStatusKind = "verified" | "failed" | "untested" | "unconfigured";

interface ProviderStatusInfo {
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

function resolveProviderStatus(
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

function providerStatusText(status: ProviderStatusInfo): string {
	if (status.kind === "verified" && status.latencyMs && status.latencyMs > 0) {
		return `${status.label} · ${status.latencyMs}ms`;
	}
	return status.label;
}

function conciseErrorMessage(message?: string, maxLen = 72): string {
	const trimmed = (message || "").replace(/\s+/g, " ").trim();
	if (!trimmed) return "";
	return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function formatRouteCapability(m: ModelInfo): string {
	const parts = [m.reasoning ? "推理" : "通用"];
	const context = formatTokenCount(m.contextWindow);
	if (context && context !== "自动") parts.push(context);
	return parts.join(" · ");
}

function providerBrandTone(providerId: string): string {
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

function ProviderBrandGlyph({ providerId, size = 16 }: { providerId: string; size?: number }) {
	const common = { size, strokeWidth: 1.65, "aria-hidden": true } as const;
	switch (providerId) {
		case "opencode-go":
			return <Terminal {...common} />;
		case "deepseek":
		case "deepseek-responses":
			return <Brain {...common} />;
		case "anthropic":
			return <Aperture {...common} />;
		case "openai":
			return <Bot {...common} />;
		case "gemini":
		case "google":
			return <Sparkles {...common} />;
		case "openrouter":
			return <Route {...common} />;
		case "ollama":
			return <HardDrive {...common} />;
		default:
			if (providerId === CUSTOM_DRAFT_ID || providerId.startsWith("custom-")) {
				return <Plug {...common} />;
			}
			return <Cloud {...common} />;
	}
}

function makeDraftCustomProvider(): ProviderSummary {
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

export function ProvidersSettingsPanel({
	providers,
	models,
	modelRouting,
	setProvidersAndModels,
	setModelRouting,
	showToast,
	onDirtyChange,
}: Props) {
	// Pinned models live in the global workbench store (parallel W1-A contract).
	const pinnedModels = useWorkbenchStore((s) => s.pinnedModels);
	const togglePinnedModel = useWorkbenchStore((s) => s.togglePinnedModel);

	const pinnedSet = useMemo(
		() => new Set(Array.isArray(pinnedModels) ? pinnedModels : []),
		[pinnedModels],
	);

	// ── Top compact routing strip (auto-save) ──────────────────────────────
	const [routingReasoning, setRoutingReasoning] = useState(modelRouting.reasoningModel || "");
	const [routingFast, setRoutingFast] = useState(modelRouting.fastModel || "");
	const [routingBusy, setRoutingBusy] = useState(false);
	const [routingNote, setRoutingNote] = useState("自动保存");

	useEffect(() => {
		setRoutingReasoning(modelRouting.reasoningModel || "");
		setRoutingFast(modelRouting.fastModel || "");
	}, [modelRouting.reasoningModel, modelRouting.fastModel]);

	const authenticatedModels = useMemo(
		() => models.filter((m) => m.hasAuth === true),
		[models],
	);

	const reasoningRouteModels = useMemo(
		() => authenticatedModels.filter((m) => m.reasoning === true),
		[authenticatedModels],
	);

	const routingReasoningCurrent = useMemo(
		() => models.find((m) => `${m.provider}::${m.id}` === routingReasoning) || null,
		[models, routingReasoning],
	);
	const routingFastCurrent = useMemo(
		() => models.find((m) => `${m.provider}::${m.id}` === routingFast) || null,
		[models, routingFast],
	);

	const reasoningRouteInOptions = reasoningRouteModels.some(
		(m) => `${m.provider}::${m.id}` === routingReasoning,
	);
	const showLegacyReasoningOption = Boolean(routingReasoning && !reasoningRouteInOptions);
	const reasoningRouteInvalid = Boolean(routingReasoning && !reasoningRouteInOptions);
	const legacyReasoningName = routingReasoningCurrent
		? `${routingReasoningCurrent.name || routingReasoningCurrent.id}（${routingReasoningCurrent.provider}）`
		: routingReasoning;
	const legacyReasoningOptionLabel =
		routingReasoningCurrent && routingReasoningCurrent.reasoning !== true
			? `[当前·不支持推理] ${routingReasoningCurrent.name || routingReasoningCurrent.id}（${routingReasoningCurrent.provider}）`
			: `[当前·不可用] ${legacyReasoningName}`;

	// ── Accordion & add grid state ─────────────────────────────────────────
	const [expandedProviderId, setExpandedProviderId] = useState<string | null>(null);
	const [pendingProviderId, setPendingProviderId] = useState<string | null>(null);
	const [pendingCustom, setPendingCustom] = useState(false);
	const [confirmDeleteProviderId, setConfirmDeleteProviderId] = useState<string | null>(null);
	const [deletingProviderId, setDeletingProviderId] = useState<string | null>(null);
	const [scrollTarget, setScrollTarget] = useState<{ id: string; nonce: number } | null>(null);
	const [showMorePresets, setShowMorePresets] = useState(false);

	const draftCustomProvider = useMemo<ProviderSummary | null>(
		() => (pendingCustom ? makeDraftCustomProvider() : null),
		[pendingCustom],
	);

	const visibleProviders = useMemo(() => {
		const ordered = providers.filter((p) =>
			Boolean(
				isProviderConfigured(p) ||
					(p.id === pendingProviderId && !pendingCustom),
			),
		);
		return draftCustomProvider ? [draftCustomProvider, ...ordered] : ordered;
	}, [providers, pendingProviderId, pendingCustom, draftCustomProvider]);

	const activeProvider = useMemo<ProviderSummary | null>(() => {
		if (!expandedProviderId) return null;
		if (expandedProviderId === CUSTOM_DRAFT_ID) {
			return pendingCustom ? draftCustomProvider : null;
		}
		return providers.find((p) => p.id === expandedProviderId) || null;
	}, [expandedProviderId, providers, pendingCustom, draftCustomProvider]);

	// ── Credentials form state ─────────────────────────────────────────────
	const [pvDisplayName, setPvDisplayName] = useState("");
	const [pvBaseUrl, setPvBaseUrl] = useState("");
	const [pvApi, setPvApi] = useState<ProviderApiProtocol>("openai-completions");
	const [pvKey, setPvKey] = useState("");
	const [keyEdited, setKeyEdited] = useState(false);
	const [formProviderId, setFormProviderId] = useState<string | null>(null);
	const [revealKey, setRevealKey] = useState(false);
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const [headersText, setHeadersText] = useState("");
	const [savingPv, setSavingPv] = useState(false);
	const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
	const [fetchingModels, setFetchingModels] = useState(false);
	const [probeByProvider, setProbeByProvider] = useState<Record<string, ProbeResultView>>({});
	const [fetchNoteByProvider, setFetchNoteByProvider] = useState<Record<string, string>>({});

	// Sync form fields only when switching the expanded provider card.
	useEffect(() => {
		if (!activeProvider) {
			setFormProviderId(null);
			setKeyEdited(false);
			return;
		}
		const isDraft = activeProvider.id === CUSTOM_DRAFT_ID;
		setPvDisplayName(
			isDraft ? "自定义兼容端点" : activeProvider.displayName || activeProvider.id,
		);
		setPvBaseUrl(isDraft ? DEFAULT_CUSTOM_BASE_URL : activeProvider.baseUrl || "");
		setPvApi(
			isDraft
				? "openai-completions"
				: (activeProvider.api as ProviderApiProtocol) || "openai-completions",
		);
		setPvKey("");
		setKeyEdited(false);
		setRevealKey(false);
		const hdrs = serializeHeadersText(isDraft ? undefined : activeProvider.headers);
		setHeadersText(hdrs);
		setAdvancedOpen(
			isDraft || Boolean(activeProvider.isCustom || activeProvider.group === "custom" || hdrs),
		);
		setEditingModelId(null);
		setManualAddOpen(false);
		setModelSearch("");
		setModelFilter("all");
		setFormProviderId(activeProvider.id);
	}, [activeProvider?.id]);

	// Report unsaved credential / endpoint edits to the settings shell.
	const isFormDirty = useMemo(() => {
		if (!activeProvider || formProviderId !== activeProvider.id) return false;
		const isDraft = activeProvider.id === CUSTOM_DRAFT_ID;
		const baselineName = isDraft
			? "自定义兼容端点"
			: activeProvider.displayName || activeProvider.id;
		const baselineBaseUrl = isDraft ? DEFAULT_CUSTOM_BASE_URL : activeProvider.baseUrl || "";
		const baselineApi = isDraft
			? "openai-completions"
			: (activeProvider.api as ProviderApiProtocol) || "openai-completions";
		const baselineHeaders = serializeHeadersText(
			isDraft ? undefined : activeProvider.headers,
		);
		return (
			(keyEdited && pvKey.trim().length > 0) ||
			pvDisplayName !== baselineName ||
			pvBaseUrl !== baselineBaseUrl ||
			pvApi !== baselineApi ||
			headersText !== baselineHeaders
		);
	}, [
		activeProvider,
		formProviderId,
		keyEdited,
		pvKey,
		pvDisplayName,
		pvBaseUrl,
		pvApi,
		headersText,
	]);

	useEffect(() => {
		onDirtyChange?.(isFormDirty);
	}, [isFormDirty, onDirtyChange]);

	useEffect(() => {
		return () => {
			onDirtyChange?.(false);
		};
	}, [onDirtyChange]);

	// Scroll the freshly selected provider card into view.
	useEffect(() => {
		if (!scrollTarget) return;
		const timer = window.setTimeout(() => {
			const el = document.getElementById(`pv-accordion-${scrollTarget.id}`);
			if (el && typeof el.scrollIntoView === "function") {
				el.scrollIntoView({ block: "nearest", behavior: "smooth" });
			}
		}, 0);
		return () => window.clearTimeout(timer);
	}, [scrollTarget]);

	// ── Models list filtering & editing ────────────────────────────────────
	const [modelSearch, setModelSearch] = useState("");
	const [modelFilter, setModelFilter] = useState<ModelFilterMode>("all");
	const [manualAddOpen, setManualAddOpen] = useState(false);
	const [newModelId, setNewModelId] = useState("");
	const [newModelName, setNewModelName] = useState("");
	const [newModelCtx, setNewModelCtx] = useState("0");
	const [newModelMaxOut, setNewModelMaxOut] = useState("0");
	const [newModelReasoning, setNewModelReasoning] = useState(false);
	const [newModelVision, setNewModelVision] = useState(false);
	const [addingModel, setAddingModel] = useState(false);

	const [editingModelId, setEditingModelId] = useState<string | null>(null);
	const [editModelName, setEditModelName] = useState("");
	const [editModelCtx, setEditModelCtx] = useState("0");
	const [editModelMaxOut, setEditModelMaxOut] = useState("0");
	const [editModelReasoning, setEditModelReasoning] = useState(false);
	const [editModelVision, setEditModelVision] = useState(false);
	const [savingModelId, setSavingModelId] = useState<string | null>(null);
	const [togglingModelId, setTogglingModelId] = useState<string | null>(null);

	const activeProbe = activeProvider ? probeByProvider[activeProvider.id] : undefined;
	const activeFetchNote = activeProvider ? fetchNoteByProvider[activeProvider.id] : undefined;
	const activeIsDraft = activeProvider?.id === CUSTOM_DRAFT_ID;

	const providerModels = activeProvider?.models ?? EMPTY_MODELS;

	const filteredModels = useMemo(() => {
		const q = modelSearch.trim().toLowerCase();
		return providerModels.filter((m) => {
			if (modelFilter === "enabled" && !m.enabled) return false;
			if (modelFilter === "reasoning" && !m.reasoning) return false;
			if (modelFilter === "vision" && !m.vision) return false;
			if (q && !m.id.toLowerCase().includes(q) && !m.name.toLowerCase().includes(q)) return false;
			return true;
		});
	}, [providerModels, modelSearch, modelFilter]);

	const otherCodingPlans = useMemo(
		() => providers.filter((p) => p.group === "coding-plan" && p.id !== "opencode-go"),
		[providers],
	);

	const enabledModelCount = providerModels.filter((m) => m.enabled).length;
	const activeProviderStatus = activeProvider
		? resolveProviderStatus(activeProvider, activeProbe)
		: null;

	function providerDisplayLabel(providerId: string): string {
		const hit = providers.find((p) => p.id === providerId);
		return hit?.displayName || providerId;
	}

	function modelRouteLabel(model: ModelInfo | null, value: string): string {
		if (!value) return "跟随当前会话默认";
		if (!model) return value;
		return `${model.name || model.id}（${providerDisplayLabel(model.provider)}）`;
	}

	function modelRouteSubtitle(model: ModelInfo | null, value: string): string {
		if (!value) return "未指定，跟随当前会话默认模型";
		if (!model) return "当前保存值不在可用模型列表中，请重新选择";
		return `${providerDisplayLabel(model.provider)} · ${formatRouteCapability(model)}`;
	}

	// ── Routing auto-save ──────────────────────────────────────────────────
	async function handleRoutingChange(kind: "reasoning" | "fast", value: string) {
		if (routingBusy) return;
		const prevReasoning = routingReasoning;
		const prevFast = routingFast;
		const nextReasoning = kind === "reasoning" ? value : prevReasoning;
		const nextFast = kind === "fast" ? value : prevFast;
		if (kind === "reasoning") setRoutingReasoning(value);
		else setRoutingFast(value);

		const picked = authenticatedModels.find((m) => `${m.provider}::${m.id}` === value);
		const pickedLabel = value
			? picked
				? `${picked.name || picked.id}（${providerDisplayLabel(picked.provider)}）`
				: value
			: "跟随当前会话默认";

		setRoutingBusy(true);
		setRoutingNote("保存中...");
		try {
			const res = await api.saveModelRouting({
				...modelRouting,
				reasoningModel: nextReasoning,
				fastModel: nextFast,
			});
			setModelRouting(res.modelRouting);
			setRoutingNote("已自动保存");
			showToast(
				`${kind === "reasoning" ? "深度推理模型" : "快速轻量模型"}已切换：${pickedLabel}`,
			);
		} catch (err) {
			setRoutingReasoning(prevReasoning);
			setRoutingFast(prevFast);
			setRoutingNote("保存失败");
			showToast(`保存路由失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setRoutingBusy(false);
		}
	}

	// ── Provider selection / accordion ─────────────────────────────────────
	function handleToggleExpand(providerId: string) {
		setConfirmDeleteProviderId(null);
		setExpandedProviderId((prev) => (prev === providerId ? null : providerId));
	}

	function handlePickProvider(providerId: string) {
		setConfirmDeleteProviderId(null);
		if (providerId === CUSTOM_DRAFT_ID) {
			setPendingProviderId(null);
			setPendingCustom(true);
			setExpandedProviderId(CUSTOM_DRAFT_ID);
			setProbeByProvider((prev) => removeRecordKey(prev, CUSTOM_DRAFT_ID));
			setFetchNoteByProvider((prev) => removeRecordKey(prev, CUSTOM_DRAFT_ID));
			setScrollTarget({ id: CUSTOM_DRAFT_ID, nonce: Date.now() });
			return;
		}
		const target = providers.find((p) => p.id === providerId);
		if (!target) {
			showToast("未找到该提供商预设");
			return;
		}
		setPendingCustom(false);
		setPendingProviderId(providerId);
		setExpandedProviderId(providerId);
		if (!isProviderConfigured(target)) {
			setProbeByProvider((prev) => removeRecordKey(prev, providerId));
			setFetchNoteByProvider((prev) => removeRecordKey(prev, providerId));
		}
		setScrollTarget({ id: providerId, nonce: Date.now() });
	}

	// ── Provider credential actions ────────────────────────────────────────
	async function handleToggleRevealKey() {
		if (!activeProvider) return;
		if (revealKey) {
			setRevealKey(false);
			return;
		}
		if (!pvKey && activeProvider.hasKey && activeProvider.id !== CUSTOM_DRAFT_ID) {
			try {
				const res = await api.revealProviderApiKey(activeProvider.id);
				if (res.apiKey) setPvKey(res.apiKey);
			} catch (err) {
				showToast(err instanceof Error ? err.message : "读取密钥失败");
			}
		}
		setRevealKey(true);
	}

	async function resolveQuickSetupState(res: QuickSetupProviderResult): Promise<{
		providers: ProviderSummary[];
		models: ModelInfo[];
	}> {
		let nextProviders = providers;
		if (Array.isArray(res.providers)) {
			nextProviders = res.providers;
		} else if (res.provider) {
			const updated = res.provider;
			nextProviders = providers.some((p) => p.id === updated.id)
				? providers.map((p) => (p.id === updated.id ? updated : p))
				: [...providers, updated];
		}

		let nextModels = models;
		if (Array.isArray(res.models)) {
			nextModels = res.models;
		} else {
			try {
				const modelsRes = await api.listModels();
				nextModels = Array.isArray(modelsRes?.models) ? modelsRes.models : models;
			} catch {
				nextModels = models;
			}
		}
		return { providers: nextProviders, models: nextModels };
	}

	async function handleQuickSetup(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (!activeProvider || savingPv) return;
		const isDraft = activeProvider.id === CUSTOM_DRAFT_ID;
		if (isDraft) {
			if (!pvDisplayName.trim()) {
				showToast("请填写供应商名称");
				return;
			}
			if (!pvBaseUrl.trim()) {
				showToast("请填写 Base URL");
				return;
			}
		}

		const displayKey = activeProvider.id;
		const providerId = isDraft
			? makeCustomProviderId(pvDisplayName, providers)
			: activeProvider.id;
		const fallbackBase = isDraft ? DEFAULT_CUSTOM_BASE_URL : activeProvider.baseUrl;
		const baseUrl = pvBaseUrl.trim() || fallbackBase;
		const displayName =
			pvDisplayName.trim() || (isDraft ? "自定义兼容端点" : activeProvider.displayName);

		const payload: QuickSetupPayload = {
			displayName,
			baseUrl,
			api: pvApi,
			apiKey: pvKey.trim() || undefined,
			headers: parseHeadersText(headersText),
			autoEnableCount: 4,
		};

		setSavingPv(true);
		try {
			const res = await api.quickSetupProvider(providerId, payload);
			const probe = normalizeProbeResult(res?.probe, baseUrl);
			setProbeByProvider((prev) => {
				const next = { ...prev, [displayKey]: probe };
				if (displayKey !== providerId) next[providerId] = probe;
				return next;
			});

			const next = await resolveQuickSetupState(res);
			setProvidersAndModels(next.providers, next.models);

			const savedProvider = next.providers.find((p) => p.id === providerId);
			if (savedProvider) {
				setPvDisplayName(savedProvider.displayName || displayName);
				setPvBaseUrl(savedProvider.baseUrl || baseUrl);
				setPvApi((savedProvider.api as ProviderApiProtocol) || pvApi);
				setHeadersText(serializeHeadersText(savedProvider.headers));
			}

			const fetchNote = buildFetchNote(res?.fetchResult);
			if (fetchNote) {
				setFetchNoteByProvider((prev) => {
					const nextNotes = { ...prev, [displayKey]: fetchNote };
					if (displayKey !== providerId) nextNotes[providerId] = fetchNote;
					return nextNotes;
				});
			}

			setPvKey("");
			setKeyEdited(false);
			setRevealKey(false);

			if (isDraft) {
				setPendingCustom(false);
				setPendingProviderId(providerId);
				setExpandedProviderId(providerId);
				setScrollTarget({ id: providerId, nonce: Date.now() });
				setProbeByProvider((prev) => removeRecordKey(prev, CUSTOM_DRAFT_ID));
				setFetchNoteByProvider((prev) => removeRecordKey(prev, CUSTOM_DRAFT_ID));
			}

			if (probe.ok) {
				const autoCount = res?.autoEnabledIds?.length ?? 0;
				showToast(
					autoCount > 0
						? `连接成功 · ${probe.latencyMs}ms，已自动启用 ${autoCount} 个推荐模型`
						: `连接成功 · ${probe.latencyMs}ms`,
				);
			} else {
				showToast(
					`配置已保存，但连接验证未通过：${
						probe.actionableHint || probe.error || "请检查配置"
					}`,
				);
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			const failed: ProbeResultView = {
				ok: false,
				status: 0,
				latencyMs: 0,
				effectiveBaseUrl: baseUrl,
				error: msg,
				actionableHint: msg,
			};
			setProbeByProvider((prev) => ({ ...prev, [displayKey]: failed }));
			showToast(`保存并拉取模型失败：${msg}`);
		} finally {
			setSavingPv(false);
		}
	}

	async function handleTestProvider(p: ProviderSummary) {
		if (testingProviderId) return;
		const isExpanded = expandedProviderId === p.id;
		const isDraft = p.id === CUSTOM_DRAFT_ID;
		const baseUrl = isExpanded
			? pvBaseUrl.trim() || (isDraft ? DEFAULT_CUSTOM_BASE_URL : p.baseUrl)
			: p.baseUrl;
		const protocol = isExpanded
			? pvApi
			: (p.api as ProviderApiProtocol) || "openai-completions";
		const apiKey = isExpanded ? pvKey.trim() || undefined : undefined;
		const headers = isExpanded ? parseHeadersText(headersText) : p.headers;
		setTestingProviderId(p.id);
		try {
			const res = await api.testProvider({
				id: isDraft ? undefined : p.id,
				baseUrl,
				api: protocol,
				apiKey,
				headers,
			});
			const normalized = normalizeProbeResult(res as ProbeResultView, baseUrl);
			setProbeByProvider((prev) => ({ ...prev, [p.id]: normalized }));
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			const failed: ProbeResultView = {
				ok: false,
				status: 0,
				latencyMs: 0,
				effectiveBaseUrl: baseUrl,
				error: msg,
				actionableHint: msg,
			};
			setProbeByProvider((prev) => ({ ...prev, [p.id]: failed }));
		} finally {
			setTestingProviderId(null);
		}
	}

	async function handleFetchModels() {
		if (!activeProvider || fetchingModels || activeProvider.id === CUSTOM_DRAFT_ID) return;
		const providerId = activeProvider.id;
		const baseUrl = pvBaseUrl.trim() || activeProvider.baseUrl;
		setFetchingModels(true);
		try {
			const res: ProviderFetchModelsResult = await api.fetchProviderModels({
				id: providerId,
				baseUrl,
				api: pvApi,
				apiKey: pvKey.trim() || undefined,
				headers: parseHeadersText(headersText),
			});
			let nextModels = models;
			try {
				const fresh = await api.listModels();
				if (Array.isArray(fresh?.models)) nextModels = fresh.models;
			} catch {
				nextModels = models;
			}
			setProvidersAndModels(res.providers, nextModels);
			const note = buildFetchNote(res);
			if (note) {
				setFetchNoteByProvider((prev) => ({ ...prev, [providerId]: note }));
			}
			if (res.ok) {
				showToast(note || "模型列表已刷新");
			} else {
				showToast(res.error || "拉取模型列表失败");
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			setFetchNoteByProvider((prev) => ({ ...prev, [providerId]: msg }));
			showToast(`刷新模型列表失败：${msg}`);
		} finally {
			setFetchingModels(false);
		}
	}

	async function handleDeleteProvider(p: ProviderSummary) {
		if (p.id === CUSTOM_DRAFT_ID) {
			setConfirmDeleteProviderId(null);
			setPendingCustom(false);
			setExpandedProviderId((prev) => (prev === CUSTOM_DRAFT_ID ? null : prev));
			setPvDisplayName("自定义兼容端点");
			setPvBaseUrl(DEFAULT_CUSTOM_BASE_URL);
			setPvApi("openai-completions");
			setPvKey("");
			setKeyEdited(false);
			setRevealKey(false);
			setHeadersText("");
			setAdvancedOpen(false);
			setFormProviderId(null);
			setProbeByProvider((prev) => removeRecordKey(prev, CUSTOM_DRAFT_ID));
			setFetchNoteByProvider((prev) => removeRecordKey(prev, CUSTOM_DRAFT_ID));
			showToast("已取消添加自定义提供商");
			return;
		}
		const providerId = p.id;
		if (deletingProviderId) return;
		setDeletingProviderId(providerId);
		try {
			const res = await api.deleteProvider(providerId);
			setProvidersAndModels(res.providers, res.models);
			setProbeByProvider((prev) => removeRecordKey(prev, providerId));
			setFetchNoteByProvider((prev) => removeRecordKey(prev, providerId));
			setExpandedProviderId((prev) => (prev === providerId ? null : prev));
			setPendingProviderId((prev) => (prev === providerId ? null : prev));
			setConfirmDeleteProviderId(null);
			showToast(
				p.isCustom
					? `已删除供应商：${p.displayName}`
					: `已清除配置：${p.displayName}`,
			);
		} catch (err) {
			showToast(err instanceof Error ? err.message : "删除供应商失败");
		} finally {
			setDeletingProviderId(null);
		}
	}

	// ── Model actions ──────────────────────────────────────────────────────
	async function handleToggleModel(m: ProviderModelView) {
		if (!activeProvider || togglingModelId) return;
		const providerId = activeProvider.id;
		const toggleKey = `${providerId}/${m.id}`;
		setTogglingModelId(toggleKey);
		try {
			const res = await api.toggleModel(providerId, m.id, !m.enabled);
			setProvidersAndModels(res.providers, res.models);
		} catch (err) {
			showToast(err instanceof Error ? err.message : "切换模型失败");
		} finally {
			setTogglingModelId(null);
		}
	}

	function startEditModel(m: ProviderModelView) {
		if (editingModelId === m.id) {
			setEditingModelId(null);
			return;
		}
		setEditingModelId(m.id);
		setEditModelName(m.name || m.id);
		setEditModelCtx(String(m.contextWindow ?? 0));
		setEditModelMaxOut(String(m.maxTokens ?? 0));
		setEditModelReasoning(Boolean(m.reasoning));
		setEditModelVision(Boolean(m.vision));
	}

	async function handleSaveModelEdit(m: ProviderModelView) {
		if (!activeProvider) return;
		const parsedCtx = Math.floor(Number(editModelCtx));
		const parsedMax = Math.floor(Number(editModelMaxOut));
		const contextWindow = Number.isFinite(parsedCtx) ? Math.max(0, parsedCtx) : 0;
		const maxTokens = Number.isFinite(parsedMax) ? Math.max(0, parsedMax) : 0;
		setSavingModelId(m.id);
		try {
			const res = await api.updateProviderModel(activeProvider.id, m.id, {
				displayName: editModelName.trim() || m.id,
				contextWindow,
				maxTokens,
				reasoning: editModelReasoning,
				vision: editModelVision,
			});
			setProvidersAndModels(res.providers, res.models);
			setEditingModelId(null);
			showToast(`已更新模型参数：${m.id}`);
		} catch (err) {
			showToast(`保存模型参数失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSavingModelId(null);
		}
	}

	async function handleDeleteModel(m: ProviderModelView) {
		if (!activeProvider) return;
		try {
			const res = await api.deleteProviderModel(activeProvider.id, m.id);
			setProvidersAndModels(res.providers, res.models);
			setEditingModelId(null);
			showToast(`已移除模型：${m.id}`);
		} catch (err) {
			showToast(`移除模型失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleAddManualModel(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (!activeProvider || addingModel) return;
		const id = newModelId.trim();
		if (!id) {
			showToast("请填写模型 ID");
			return;
		}
		const parsedCtx = Math.floor(Number(newModelCtx));
		const parsedMax = Math.floor(Number(newModelMaxOut));
		setAddingModel(true);
		try {
			const res = await api.addProviderModel(activeProvider.id, {
				modelId: id,
				displayName: newModelName.trim() || id,
				contextWindow: Number.isFinite(parsedCtx) ? Math.max(0, parsedCtx) : 0,
				maxTokens: Number.isFinite(parsedMax) ? Math.max(0, parsedMax) : 0,
				reasoning: newModelReasoning,
				vision: newModelVision,
				enabled: true,
			});
			setProvidersAndModels(res.providers, res.models);
			setNewModelId("");
			setNewModelName("");
			setNewModelCtx("0");
			setNewModelMaxOut("0");
			setNewModelReasoning(false);
			setNewModelVision(false);
			setManualAddOpen(false);
			showToast("已添加并启用模型");
		} catch (err) {
			showToast(`添加模型失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setAddingModel(false);
		}
	}

	function handleTogglePin(modelKey: string) {
		if (typeof togglePinnedModel === "function") {
			togglePinnedModel(modelKey);
		} else {
			showToast("置顶功能暂不可用");
		}
	}

	const probeMetaParts: string[] = [];
	if (activeProbe) {
		if (activeProbe.status) probeMetaParts.push(`HTTP ${activeProbe.status}`);
		if (activeProbe.latencyMs > 0) probeMetaParts.push(`${activeProbe.latencyMs}ms`);
	}

	return (
		<div className="secdeck-provider-panel">
			{/* ── Compact routing strip (auto-save) ─────────────────────────── */}
			<div className="pv-section-head">
				<div className="pv-section-title">
					<Route size={14} strokeWidth={1.65} aria-hidden="true" />
					<span>智能模型路由</span>
				</div>
				<span className="pv-routing-note" role="status" aria-live="polite">
					{routingBusy ? "保存中..." : routingNote}
				</span>
			</div>

			<section
				className="pv-routing-strip"
				id="modelTierRoutingCard"
				aria-label="智能模型路由"
			>
				<label className="pv-routing-field">
					<span className="pv-routing-label">
						<Brain size={12} strokeWidth={1.65} aria-hidden="true" />
						深度推理模型
					</span>
					<select
						id="routingReasoningSelect"
						className="pv-routing-select"
						value={routingReasoning}
						disabled={routingBusy}
						aria-label="深度推理模型"
						title={modelRouteLabel(routingReasoningCurrent, routingReasoning)}
						onChange={(e) => {
							void handleRoutingChange("reasoning", e.target.value);
						}}
					>
						<option value="">跟随当前会话默认</option>
						{showLegacyReasoningOption && (
							<option value={routingReasoning}>
								{legacyReasoningOptionLabel}
							</option>
						)}
						{reasoningRouteModels.map((m) => (
							<option
								key={`r::${m.provider}::${m.id}`}
								value={`${m.provider}::${m.id}`}
							>
								{m.name || m.id}
							</option>
						))}
					</select>
					<span
						className="pv-routing-sub"
						title={modelRouteLabel(routingReasoningCurrent, routingReasoning)}
					>
						{modelRouteSubtitle(routingReasoningCurrent, routingReasoning)}
					</span>
					{reasoningRouteInvalid && (
						<span
							className="pv-routing-warning"
							role="alert"
							style={{ color: "var(--amber)" }}
						>
							当前深度推理路由指向
							{routingReasoningCurrent &&
							routingReasoningCurrent.reasoning !== true
								? "不支持推理"
								: "不可用"}
							的模型，请改选支持推理的模型。
						</span>
					)}
				</label>

				<label className="pv-routing-field">
					<span className="pv-routing-label">
						<Zap size={12} strokeWidth={1.65} aria-hidden="true" />
						快速轻量模型
					</span>
					<select
						id="routingFastSelect"
						className="pv-routing-select"
						value={routingFast}
						disabled={routingBusy}
						aria-label="快速轻量模型"
						title={modelRouteLabel(routingFastCurrent, routingFast)}
						onChange={(e) => {
							void handleRoutingChange("fast", e.target.value);
						}}
					>
						<option value="">跟随当前会话默认</option>
						{routingFast &&
							!authenticatedModels.some(
								(m) => `${m.provider}::${m.id}` === routingFast,
							) && (
								<option value={routingFast}>
									{`[当前·不可用] ${routingFast}`}
								</option>
							)}
						{authenticatedModels.map((m) => (
							<option
								key={`f::${m.provider}::${m.id}`}
								value={`${m.provider}::${m.id}`}
							>
								{m.name || m.id}
							</option>
						))}
					</select>
					<span
						className="pv-routing-sub"
						title={modelRouteLabel(routingFastCurrent, routingFast)}
					>
						{modelRouteSubtitle(routingFastCurrent, routingFast)}
					</span>
				</label>
			</section>

			{/* ── Configured providers: single-column accordion ─────────────── */}
			<section aria-label="已配置提供商">
				<div className="pv-section-head">
					<div>
						<div className="pv-section-title">
							<Layers size={14} strokeWidth={1.65} aria-hidden="true" />
							<span>已配置提供商</span>
							<span className="pv-section-count">{visibleProviders.length}</span>
						</div>
						<div className="pv-section-sub">
							点击「配置」展开连接与模型管理，一次仅展开一张卡片。
						</div>
					</div>
				</div>

				{visibleProviders.length === 0 ? (
					<div className="pv-empty-card">
						<span className="pv-empty-icon" aria-hidden="true">
							<Plug size={16} strokeWidth={1.65} />
						</span>
						<div>
							<div className="pv-empty-title">还没有配置任何提供商</div>
							<div className="pv-empty-desc">
								从下方精选入口选择一家，粘贴 API Key 即可一键完成连接、测速与模型拉取。
							</div>
						</div>
					</div>
				) : (
					<div className="pv-accordion-list">
						{visibleProviders.map((p) => {
							const isDraftCard = p.id === CUSTOM_DRAFT_ID;
							const isExpanded = expandedProviderId === p.id;
							const enabledCount = p.models.filter((m) => m.enabled).length;
							const title = isDraftCard
								? pvDisplayName.trim() || "自定义兼容端点"
								: p.displayName;
							const status = resolveProviderStatus(p, probeByProvider[p.id]);
							const probeBusy = testingProviderId === p.id;
							const deleteBusy = deletingProviderId === p.id;
							const confirmingDelete = confirmDeleteProviderId === p.id;
							const canDelete = isDraftCard || Boolean(p.isCustom || p.isConfigured || p.hasKey);
							return (
								<div
									key={p.id}
									id={`pv-accordion-${p.id}`}
									className={`pv-accordion-row${isExpanded ? " is-expanded" : ""}`}
									data-provider-id={p.id === CUSTOM_DRAFT_ID ? undefined : p.id}
								>
									<div className="pv-accordion-row-head">
										<div className="pv-accordion-row-left">
											<span
												className="pv-brand-icon"
												style={{ color: providerBrandTone(p.id) }}
												aria-hidden="true"
											>
												<ProviderBrandGlyph providerId={p.id} size={17} />
											</span>
											<div className="pv-accordion-row-info">
												<div className="pv-accordion-row-titleline">
													<span
														className="pv-accordion-row-name"
														title={title}
													>
														{title}
													</span>
													<span
														className={`pv-status-badge is-${status.kind}`}
														title={status.title}
														data-provider-status={status.kind}
													>
														{providerStatusText(status)}
													</span>
													{status.kind === "failed" && (
														<button
															type="button"
															id={`pvRowRetry-${p.id}`}
															className="btn-xs pv-status-retry"
															disabled={testingProviderId !== null}
															title={status.title}
															onClick={() => {
																void handleTestProvider(p);
															}}
														>
															重试测速
														</button>
													)}
												</div>
												<div className="pv-accordion-row-sub">
													<span className="pv-enabled-label">
														<Boxes
															size={11}
															strokeWidth={1.65}
															aria-hidden="true"
														/>
														已启用 {enabledCount} 个模型
													</span>
													{status.kind === "failed" && status.detail && (
														<span
															className="pv-status-reason"
															title={status.title}
														>
															{conciseErrorMessage(status.detail)}
														</span>
													)}
													{!isDraftCard && (
														<span
															className="pv-provider-id"
															title={`供应商 ID：${p.id}`}
														>
															{p.id}
														</span>
													)}
												</div>
											</div>
										</div>

										<div className="pv-accordion-row-actions">
											<button
												type="button"
												id={`pvRowTest-${p.id}`}
												className="btn-xs"
												disabled={testingProviderId !== null}
												title="测试当前连接并返回延迟"
												onClick={() => {
													void handleTestProvider(p);
												}}
											>
												{probeBusy ? (
													<LoaderCircle
														className="pv-spin"
														size={12}
														strokeWidth={1.65}
														aria-hidden="true"
													/>
												) : (
													<Gauge
														size={12}
														strokeWidth={1.65}
														aria-hidden="true"
													/>
												)}
												<span>测速</span>
											</button>
											<button
												type="button"
												id={`pvRowConfig-${p.id}`}
												className={`btn-xs${isExpanded ? " active" : ""}`}
												aria-expanded={isExpanded}
												aria-controls={`pv-accordion-body-${p.id}`}
												onClick={() => handleToggleExpand(p.id)}
											>
												{isExpanded ? (
													<ChevronUp
														size={12}
														strokeWidth={1.65}
														aria-hidden="true"
													/>
												) : (
													<Settings2
														size={12}
														strokeWidth={1.65}
														aria-hidden="true"
													/>
												)}
												<span>{isExpanded ? "收起" : "配置"}</span>
											</button>
											{canDelete && (
												<button
													type="button"
													id={`pvRowDelete-${p.id}`}
													className="btn-xs pv-row-delete"
													title={
														isDraftCard
															? "取消添加自定义提供商"
															: p.isCustom
																? "删除自定义供应商（需二次确认）"
																: "清除该供应商配置（需二次确认）"
													}
													aria-expanded={
														isDraftCard ? undefined : confirmingDelete
													}
													onClick={() => {
														if (isDraftCard) {
															void handleDeleteProvider(p);
															return;
														}
														setConfirmDeleteProviderId((prev) =>
															prev === p.id ? null : p.id,
														);
													}}
												>
													<Trash
														size={12}
														strokeWidth={1.65}
														aria-hidden="true"
													/>
													<span>{isDraftCard ? "取消" : "删除"}</span>
												</button>
											)}
										</div>
									</div>

									{confirmingDelete && !isDraftCard && (
										<div
											className="pv-confirm-delete-row"
											id={`pvConfirmDelete-${p.id}`}
											role="alertdialog"
											aria-label={`确认删除 ${p.displayName}`}
										>
											<span className="pv-confirm-delete-text">
												确认删除 {p.displayName}？将清除本机保存的 API Key
												与模型配置。
											</span>
											<div className="pv-confirm-delete-actions">
												<button
													type="button"
													id={`pvConfirmDeleteBtn-${p.id}`}
													className="btn-danger btn-xs"
													disabled={deleteBusy}
													onClick={() => {
														void handleDeleteProvider(p);
													}}
												>
													{deleteBusy ? "删除中..." : "确认删除"}
												</button>
												<button
													type="button"
													id={`pvCancelDeleteBtn-${p.id}`}
													className="btn-xs"
													disabled={deleteBusy}
													onClick={() =>
														setConfirmDeleteProviderId(null)
													}
												>
													取消
												</button>
											</div>
										</div>
									)}

									{isExpanded && activeProvider && activeProvider.id === p.id && (
										<div
											className="pv-accordion-body"
											id={`pv-accordion-body-${p.id}`}
										>
											{/* Connection credentials */}
											<form
												className="pv-cred-block"
												id="providerCredentialsCard"
												onSubmit={handleQuickSetup}
											>
												<div className="pv-cred-head">
													<div style={{ minWidth: 0, flex: 1 }}>
														<div className="pv-cred-title">
															<KeyRound
																size={13}
																strokeWidth={1.65}
																aria-hidden="true"
															/>
															<span>连接凭证</span>
														</div>
														<div className="pv-cred-desc">
															{activeProvider.hint ||
																(activeProvider.authType === "none"
																	? "本地服务免 API Key，保存后即可探测连通并拉取模型。"
																	: "粘贴 API Key 后点击「保存并拉取模型」，一步完成保存、测速、拉取远端模型与启用推荐模型。")}
														</div>
													</div>
													{activeProviderStatus && (
														<span
															className={`pv-status-badge is-${activeProviderStatus.kind}`}
															title={activeProviderStatus.title}
															data-provider-status={
																activeProviderStatus.kind
															}
														>
															{providerStatusText(
																activeProviderStatus,
															)}
														</span>
													)}
												</div>

												<label className="form-field">
													<span>
														API Key
														{activeProvider.authType === "none"
															? "（本地免密服务，可留空）"
															: ""}
													</span>
													<div className="pv-key-row">
														<input
															id="pvApiKeyInput"
															type={revealKey ? "text" : "password"}
															className="input-control"
															value={pvKey}
															onChange={(e) => {
																setPvKey(e.target.value);
																setKeyEdited(true);
															}}
															placeholder={
																activeProvider.hasKey
																	? `${
																			activeProvider.maskedKey ||
																			"********"
																		}（已保存，留空保持不变）`
																	: activeProvider.authType === "none"
																		? "本地部署可留空"
																		: "粘贴 API Key..."
															}
															autoComplete="new-password"
															spellCheck={false}
														/>
														<button
															type="button"
															id="btnRevealProviderKey"
															className="btn-icon"
															onClick={() => {
																void handleToggleRevealKey();
															}}
															title={
																revealKey
																	? "隐藏密钥"
																	: "显示当前密钥"
															}
															aria-label={
																revealKey
																	? "隐藏密钥"
																	: "显示当前密钥"
															}
														>
															{revealKey ? (
																<EyeOff
																	size={16}
																	strokeWidth={1.65}
																	aria-hidden="true"
																/>
															) : (
																<Eye
																	size={16}
																	strokeWidth={1.65}
																	aria-hidden="true"
																/>
															)}
														</button>
													</div>
												</label>

												<div className="pv-cred-actions">
													<button
														type="submit"
														id="btnSaveProvider"
														className="btn-primary btn-sm"
														disabled={savingPv}
													>
														{savingPv ? (
															<LoaderCircle
																className="pv-spin"
																size={14}
																strokeWidth={1.65}
																aria-hidden="true"
															/>
														) : (
															<WandSparkles
																size={14}
																strokeWidth={1.65}
																aria-hidden="true"
															/>
														)}
														<span>
															{savingPv
																? "保存并拉取模型中..."
																: "保存并拉取模型"}
														</span>
													</button>
													<button
														type="button"
														id="btnTestProvider"
														className="btn-secondary btn-sm"
														disabled={
															testingProviderId !== null ||
															(!activeIsDraft && !pvBaseUrl.trim())
														}
														onClick={() => {
															void handleTestProvider(activeProvider);
														}}
													>
														{testingProviderId === activeProvider.id ? (
															<LoaderCircle
																className="pv-spin"
																size={14}
																strokeWidth={1.65}
																aria-hidden="true"
															/>
														) : (
															<Gauge
																size={14}
																strokeWidth={1.65}
																aria-hidden="true"
															/>
														)}
														<span>
															{testingProviderId === activeProvider.id
																? "测速中..."
																: "仅测速"}
														</span>
													</button>
												</div>

												{activeProbe && (
													<div
														id="providerTestBadge"
														className={`pv-probe-banner ${
															activeProbe.ok ? "ok" : "error"
														}`}
														role="status"
														title={
															activeProbe.effectiveBaseUrl ||
															undefined
														}
														data-effective-url={
															activeProbe.effectiveBaseUrl || undefined
														}
													>
														<span className="pv-probe-banner-icon">
															{activeProbe.ok ? (
																<CircleCheck
																	size={15}
																	strokeWidth={1.65}
																	aria-hidden="true"
																/>
															) : (
																<CircleX
																	size={15}
																	strokeWidth={1.65}
																	aria-hidden="true"
																/>
															)}
														</span>
														<span className="pv-probe-banner-text">
															{activeProbe.ok
																? `连接成功 · ${activeProbe.latencyMs}ms${
																		activeProbe.skipped
																			? `（${activeProbe.skipped}）`
																			: ""
																	}`
																: activeProbe.actionableHint ||
																	activeProbe.error ||
																	"连接失败，请检查配置"}
															{!activeProbe.ok &&
																activeProbe.error &&
																activeProbe.actionableHint &&
																activeProbe.error !==
																	activeProbe.actionableHint && (
																	<span style={{ opacity: 0.72 }}>
																		{" "}
																		（{activeProbe.error}）
																	</span>
																)}
														</span>
														{probeMetaParts.length > 0 && (
															<span className="pv-probe-banner-meta">
																{probeMetaParts.join(" · ")}
															</span>
														)}
													</div>
												)}
												{activeFetchNote && (
													<div
														className="pv-fetch-note"
														id="providerFetchNote"
													>
														<RefreshCw
															size={12}
															strokeWidth={1.65}
															aria-hidden="true"
														/>
														<span>{activeFetchNote}</span>
													</div>
												)}
											</form>

											{/* Advanced connection settings (collapsed by default) */}
											<div
												className={`pv-advanced-accordion${
													advancedOpen ? " is-open" : ""
												}`}
											>
												<button
													type="button"
													className="pv-advanced-toggle"
													aria-expanded={advancedOpen}
													onClick={() =>
														setAdvancedOpen((v) => !v)
													}
												>
													<Settings2
														size={14}
														strokeWidth={1.65}
														aria-hidden="true"
													/>
													<span>
														高级连接设置（端点 URL / 协议 / 自定义 Header）
													</span>
													<ChevronDown
														className="pv-advanced-chevron"
														size={14}
														strokeWidth={1.65}
														aria-hidden="true"
													/>
												</button>
												{advancedOpen && (
													<div className="pv-advanced-body">
														<label className="form-field">
															<span>显示名称</span>
															<input
																id="pvDisplayNameInput"
																className="input-control"
																value={pvDisplayName}
																onChange={(e) =>
																	setPvDisplayName(
																		e.target.value,
																	)
																}
																placeholder="例如：我的中转 API / 本地 vLLM"
															/>
														</label>
														<label className="form-field">
															<span>Base URL</span>
															<input
																id="pvBaseUrlInput"
																className="input-control"
																value={pvBaseUrl}
																onChange={(e) =>
																	setPvBaseUrl(
																		e.target.value,
																	)
																}
																placeholder="https://api.example.com/v1"
																spellCheck={false}
															/>
														</label>
														<label className="form-field">
															<span>API 协议</span>
															<select
																id="pvApiSelect"
																className="select-control"
																value={pvApi}
																onChange={(e) =>
																	setPvApi(
																		e.target
																			.value as ProviderApiProtocol,
																	)
																}
															>
																<option value="openai-completions">
																	OpenAI Completions
																</option>
																<option value="openai-responses">
																	OpenAI Responses
																</option>
																<option value="anthropic-messages">
																	Anthropic Messages
																</option>
																<option value="google-generative-ai">
																	Google Gemini
																</option>
															</select>
														</label>
														<label className="form-field">
															<span>
																自定义请求头（每行一条 Key: Value，可选）
															</span>
															<textarea
																id="pvCustomHeadersInput"
																className="input-control"
																rows={2}
																value={headersText}
																onChange={(e) =>
																	setHeadersText(
																		e.target.value,
																	)
																}
																placeholder="X-Custom-Header: value"
															/>
														</label>
														<div className="pv-advanced-foot">
															<span className="mono-sm">
																{activeIsDraft
																	? "保存后自动生成供应商 ID（如 custom-xxx）"
																	: `供应商 ID：${activeProvider.id}`}
															</span>
														</div>
													</div>
												)}
											</div>

											{/* Model management */}
											<div
												className="pv-models-section"
												id="providerModelsCard"
											>
												<div className="pv-models-head">
													<div style={{ minWidth: 0, flex: 1 }}>
														<div className="pv-models-title">
															<Layers
																size={14}
																strokeWidth={1.65}
																aria-hidden="true"
															/>
															<span>模型管理</span>
															<span className="badge ok">
																已启用 {enabledModelCount} /{" "}
																{providerModels.length}
															</span>
														</div>
														<div className="pv-models-sub">
															星标模型会置顶在输入框的模型选择器中；上下文与输出上限填
															0 表示跟随服务端默认。
														</div>
													</div>
													{!activeIsDraft && (
														<button
															type="button"
															id="btnFetchProviderModels"
															className="btn-xs"
															disabled={fetchingModels}
															title="从远端重新拉取模型列表"
															onClick={() => {
																void handleFetchModels();
															}}
														>
															{fetchingModels ? (
																<LoaderCircle
																	className="pv-spin"
																	size={12}
																	strokeWidth={1.65}
																	aria-hidden="true"
																/>
															) : (
																<RefreshCw
																	size={12}
																	strokeWidth={1.65}
																	aria-hidden="true"
																/>
															)}
															<span>
																{fetchingModels
																	? "刷新中..."
																	: "刷新模型"}
															</span>
														</button>
													)}
												</div>

												{activeIsDraft ? (
													<div className="pv-model-list-empty">
														<Info
															size={14}
															strokeWidth={1.65}
															aria-hidden="true"
														/>
														<span>
															保存并拉取模型后，这里会列出可用模型并自动启用推荐模型。
														</span>
													</div>
												) : (
													<>
														<div className="pv-filter-row">
															<div className="pv-model-search">
																<Search
																	className="pv-model-search-icon"
																	size={13}
																	strokeWidth={1.65}
																	aria-hidden="true"
																/>
																<input
																	id="providerModelSearch"
																	type="search"
																	className="input-control"
																	value={modelSearch}
																	onChange={(e) =>
																		setModelSearch(
																			e.target.value,
																		)
																	}
																	placeholder="搜索模型 ID 或名称..."
																	aria-label="搜索模型"
																/>
															</div>
															<div
																className="pv-filter-tabs"
																role="group"
																aria-label="筛选模型"
															>
																{(
																	[
																		["all", "全部"],
																		["enabled", "已启用"],
																		["reasoning", "推理"],
																		["vision", "视觉"],
																	] as Array<
																		[ModelFilterMode, string]
																	>
																).map(([mode, label]) => (
																	<button
																		key={mode}
																		type="button"
																		className="btn-xs"
																		aria-pressed={
																			modelFilter === mode
																		}
																		onClick={() =>
																			setModelFilter(mode)
																		}
																	>
																		{label}
																	</button>
																))}
															</div>
															<button
																type="button"
																id="btnToggleManualModel"
																className="btn-xs"
																aria-expanded={manualAddOpen}
																onClick={() =>
																	setManualAddOpen((v) => !v)
																}
															>
																<Plus
																	size={12}
																	strokeWidth={1.65}
																	aria-hidden="true"
																/>
																<span>
																	{manualAddOpen
																		? "收起"
																		: "添加 Model ID"}
																</span>
															</button>
														</div>

														{manualAddOpen && (
															<form
																className="pv-model-editor"
																onSubmit={handleAddManualModel}
															>
																<div className="pv-model-editor-grid">
																	<input
																		id="newModelIdInput"
																		className="input-control"
																		value={newModelId}
																		onChange={(e) =>
																			setNewModelId(
																				e.target.value,
																			)
																		}
																		placeholder="模型 ID（如 deepseek-chat）"
																	/>
																	<input
																		id="newModelNameInput"
																		className="input-control"
																		value={newModelName}
																		onChange={(e) =>
																			setNewModelName(
																				e.target.value,
																			)
																		}
																		placeholder="显示名称（可选）"
																	/>
																	<input
																		id="newModelCtxInput"
																		className="input-control"
																		type="number"
																		min={0}
																		value={newModelCtx}
																		onChange={(e) =>
																			setNewModelCtx(
																				e.target.value,
																			)
																		}
																		placeholder="上下文（0=自动）"
																		title="上下文窗口，填 0 跟随服务端动态默认"
																	/>
																	<input
																		id="newModelMaxOutInput"
																		className="input-control"
																		type="number"
																		min={0}
																		value={newModelMaxOut}
																		onChange={(e) =>
																			setNewModelMaxOut(
																				e.target.value,
																			)
																		}
																		placeholder="输出（0=自动）"
																		title="最大输出 Token，填 0 跟随服务端动态默认"
																	/>
																</div>
																<div className="pv-model-editor-foot">
																	<label className="pv-model-editor-check">
																		<input
																			type="checkbox"
																			checked={
																				newModelReasoning
																			}
																			onChange={(e) =>
																				setNewModelReasoning(
																					e.target
																						.checked,
																				)
																			}
																		/>
																		支持推理
																	</label>
																	<label className="pv-model-editor-check">
																		<input
																			type="checkbox"
																			checked={
																				newModelVision
																			}
																			onChange={(e) =>
																				setNewModelVision(
																					e.target
																						.checked,
																				)
																			}
																		/>
																		支持视觉
																	</label>
																	<button
																		type="submit"
																		id="btnConfirmManualModel"
																		className="btn-primary btn-xs"
																		disabled={addingModel}
																	>
																		{addingModel
																			? "添加中..."
																			: "添加并启用"}
																	</button>
																</div>
																<div className="mono-sm">
																	上下文窗口与最大输出填 0
																	表示跟随服务端动态默认。
																</div>
															</form>
														)}

														<div className="pv-model-list">
															{filteredModels.length === 0 ? (
																<div className="pv-model-list-empty">
																	<Info
																		size={14}
																		strokeWidth={1.65}
																		aria-hidden="true"
																	/>
																	<span>
																		{providerModels.length === 0
																			? "暂无模型，点击「保存并拉取模型」或「添加 Model ID」。"
																			: "没有符合筛选条件的模型，可调整搜索词或筛选。"}
																	</span>
																</div>
															) : (
																filteredModels.map((m) => {
																	const modelKey = `${activeProvider.id}/${m.id}`;
																	const pinned = pinnedSet.has(modelKey);
																	const isEditing =
																		editingModelId === m.id;
																	const toggleKey = `${activeProvider.id}/${m.id}`;
																	return (
																		<div
																			key={m.id}
																			className="pv-model-wrap"
																		>
																			<div
																				className={`pv-model-row${
																					m.enabled
																						? " is-enabled"
																						: ""
																				}`}
																			>
																				<div className="pv-model-row-main">
																					<div className="pv-model-row-titleline">
																						<span
																							className="pv-model-row-name"
																							title={
																								m.name ||
																								m.id
																							}
																						>
																							{m.name || m.id}
																						</span>
																						<span className="pv-model-row-badges">
																							{m.reasoning && (
																								<span className="model-cap-badge is-reasoning">
																									<Sparkles
																										size={10}
																										strokeWidth={
																											1.65
																										}
																										aria-hidden="true"
																									/>
																									推理
																								</span>
																							)}
																							{m.vision && (
																								<span className="model-cap-badge is-vision">
																									<Eye
																										size={10}
																										strokeWidth={
																											1.65
																										}
																										aria-hidden="true"
																									/>
																									视觉
																								</span>
																							)}
																							<span
																								className="model-cap-badge is-context"
																								title="上下文窗口"
																							>
																								{formatTokenCount(
																									m.contextWindow,
																								)}
																							</span>
																							{m.source ===
																								"discovered" && (
																								<span className="model-cap-badge is-ok">
																									已发现
																								</span>
																							)}
																							{m.source ===
																								"default" && (
																								<span className="model-cap-badge">
																									推荐
																								</span>
																							)}
																						</span>
																					</div>
																					<span className="pv-model-row-meta">
																						{m.id}
																					</span>
																				</div>
																				<div className="pv-model-row-actions">
																					<button
																						type="button"
																						className={`pv-star-btn${
																							pinned
																								? " is-starred"
																								: ""
																						}`}
																						aria-pressed={pinned}
																						aria-label={
																							pinned
																								? `取消置顶 ${
																										m.name ||
																										m.id
																									}`
																								: `置顶 ${
																										m.name ||
																										m.id
																									}`
																						}
																						title={
																							pinned
																								? "取消置顶"
																								: "置顶到输入框模型选择器"
																						}
																						onClick={() =>
																							handleTogglePin(
																								modelKey,
																							)
																						}
																					>
																						<Star
																							size={14}
																							strokeWidth={
																								1.65
																							}
																							fill={
																								pinned
																									? "currentColor"
																									: "none"
																							}
																							aria-hidden="true"
																						/>
																					</button>
																					<button
																						type="button"
																						className="btn-icon pv-model-icon-btn"
																						title="调整上下文 / 输出上限与能力"
																						aria-label={`调整模型 ${m.name || m.id} 参数`}
																						aria-expanded={
																							isEditing
																						}
																						onClick={() =>
																							startEditModel(
																								m,
																							)
																						}
																					>
																						<SlidersHorizontal
																							size={14}
																							strokeWidth={
																								1.65
																							}
																							aria-hidden="true"
																						/>
																					</button>
																					<button
																						type="button"
																						role="switch"
																						aria-checked={
																							m.enabled
																						}
																						aria-label={`${
																							m.enabled
																								? "停用"
																								: "启用"
																						}模型 ${
																							m.name ||
																							m.id
																						}`}
																						className={`ui-switch ui-switch-sm${
																							m.enabled
																								? " on"
																								: ""
																						}`}
																						data-model-toggle={`${activeProvider.id}::${m.id}`}
																						disabled={
																							togglingModelId ===
																							toggleKey
																						}
																						onClick={() => {
																							void handleToggleModel(
																								m,
																							);
																						}}
																					/>
																				</div>
																			</div>

																			{isEditing && (
																				<div className="pv-model-editor">
																					<div className="pv-model-editor-grid">
																						<label className="form-field">
																							<span>
																								显示名称
																							</span>
																							<input
																								className="input-control"
																								value={
																									editModelName
																								}
																								onChange={(e) =>
																									setEditModelName(
																										e
																											.target
																											.value,
																									)
																								}
																								placeholder="显示名称"
																							/>
																						</label>
																						<label className="form-field">
																							<span>
																								上下文窗口（0=默认）
																							</span>
																							<input
																								type="number"
																								min={0}
																								className="input-control"
																								value={
																									editModelCtx
																								}
																								onChange={(e) =>
																									setEditModelCtx(
																										e
																											.target
																											.value,
																									)
																								}
																								title="上下文窗口，填 0 跟随服务端动态默认"
																							/>
																						</label>
																						<label className="form-field">
																							<span>
																								输出上限（0=默认）
																							</span>
																							<input
																								type="number"
																								min={0}
																								className="input-control"
																								value={
																									editModelMaxOut
																								}
																								onChange={(e) =>
																									setEditModelMaxOut(
																										e
																											.target
																											.value,
																									)
																								}
																								title="最大输出 Token，填 0 跟随服务端动态默认"
																							/>
																						</label>
																						<div className="form-field">
																							<span>
																								能力标记
																							</span>
																							<span
																								style={{
																									display:
																										"flex",
																									alignItems:
																										"center",
																									gap: 10,
																									minHeight: 32,
																								}}
																							>
																								<label className="pv-model-editor-check">
																									<input
																										type="checkbox"
																										checked={
																											editModelReasoning
																										}
																										onChange={(
																											e,
																										) =>
																											setEditModelReasoning(
																												e
																													.target
																													.checked,
																											)
																										}
																									/>
																									推理
																								</label>
																								<label className="pv-model-editor-check">
																									<input
																										type="checkbox"
																										checked={
																											editModelVision
																										}
																										onChange={(
																											e,
																										) =>
																											setEditModelVision(
																												e
																													.target
																													.checked,
																											)
																										}
																									/>
																									视觉
																								</label>
																							</span>
																						</div>
																					</div>
																					<div className="mono-sm">
																						提示：上下文窗口或最大输出填
																						0
																						表示跟随服务端动态默认。
																					</div>
																					<div className="pv-model-editor-actions">
																						{!m.inCatalog && (
																							<button
																								type="button"
																								className="btn-xs"
																								onClick={() => {
																									void handleDeleteModel(
																										m,
																									);
																								}}
																							>
																								移除自定义模型
																							</button>
																						)}
																						<button
																							type="button"
																							className="btn-secondary btn-xs"
																							onClick={() =>
																								setEditingModelId(
																									null,
																								)
																							}
																						>
																							取消
																						</button>
																						<button
																							type="button"
																							className="btn-primary btn-xs"
																							disabled={
																								savingModelId ===
																								m.id
																							}
																							onClick={() => {
																								void handleSaveModelEdit(
																									m,
																								);
																							}}
																						>
																							{savingModelId ===
																							m.id
																								? "保存中..."
																								: "保存参数"}
																						</button>
																					</div>
																				</div>
																			)}
																		</div>
																	);
																})
															)}
														</div>
													</>
												)}
											</div>
										</div>
									)}
								</div>
							);
						})}
					</div>
				)}
			</section>

			{/* ── Featured add-provider grid ────────────────────────────────── */}
			<section className="pv-add-section" aria-label="添加提供商">
				<div className="pv-section-head">
					<div>
						<div className="pv-section-title">
							<Plus size={14} strokeWidth={1.65} aria-hidden="true" />
							<span>添加提供商</span>
						</div>
						<div className="pv-section-sub">
							精选常用模型服务，点击卡片立即在上方展开配置。
						</div>
					</div>
				</div>

				<div className="pv-add-grid">
					{FEATURED_ADD_CARDS.map((card) => {
						const isCustomCard = card.id === CUSTOM_DRAFT_ID;
						const preset = isCustomCard
							? null
							: providers.find((p) => p.id === card.id) || null;
						const configured = preset ? isProviderConfigured(preset) : false;
						const isActive = isCustomCard
							? pendingCustom && expandedProviderId === CUSTOM_DRAFT_ID
							: expandedProviderId === card.id;
						return (
							<button
								key={card.id}
								type="button"
								id={`pvAddCard-${card.id}`}
								className={`pv-add-card${configured ? " is-configured" : ""}${
									isActive ? " is-active" : ""
								}`}
								aria-label={
									isCustomCard
										? "添加 自定义 OpenAI/Anthropic 兼容提供商"
										: `添加或配置 ${card.name}`
								}
								title={
									isCustomCard
										? "自定义 OpenAI/Anthropic 兼容端点"
										: `${card.name} · ${card.desc}`
								}
								onClick={() => handlePickProvider(card.id)}
							>
								<span
									className="pv-add-card-icon"
									style={{ color: providerBrandTone(card.id) }}
									aria-hidden="true"
								>
									<ProviderBrandGlyph providerId={card.id} size={16} />
								</span>
								<span className="pv-add-card-body">
									<span className="pv-add-card-name">{card.name}</span>
									<span className="pv-add-card-desc">{card.desc}</span>
								</span>
								{configured && (
									<span className="pv-add-card-mark" title="已配置">
										<Check
											size={14}
											strokeWidth={1.9}
											aria-hidden="true"
										/>
									</span>
								)}
							</button>
						);
					})}
				</div>

				<div className="pv-more-presets">
					<button
						type="button"
						className="pv-more-toggle"
						aria-expanded={showMorePresets}
						onClick={() => setShowMorePresets((v) => !v)}
					>
						{showMorePresets ? (
							<ChevronDown size={13} strokeWidth={1.65} aria-hidden="true" />
						) : (
							<ChevronRight size={13} strokeWidth={1.65} aria-hidden="true" />
						)}
						<span>
							查看其他内置 Coding Plan 预设（百炼 / 智谱 / Kimi / 火山 /
							MiniMax 等）
						</span>
					</button>
					{showMorePresets && (
						<div className="pv-more-grid">
							{otherCodingPlans.length === 0 ? (
								<span className="mono-sm">暂无其他内置 Coding Plan 预设</span>
							) : (
								otherCodingPlans.map((p) => {
									const configured = isProviderConfigured(p);
									return (
										<button
											key={p.id}
											type="button"
											className={`pv-more-chip${
												configured ? " is-configured" : ""
											}`}
											title={p.hint || p.displayName}
											onClick={() => handlePickProvider(p.id)}
										>
											<span
												style={{
													color: providerBrandTone(p.id),
													display: "inline-flex",
												}}
												aria-hidden="true"
											>
												<ProviderBrandGlyph
													providerId={p.id}
													size={13}
												/>
											</span>
											<span>{p.displayName}</span>
											{configured && (
												<BadgeCheck
													size={12}
													strokeWidth={1.65}
													color="var(--green)"
													aria-hidden="true"
												/>
											)}
										</button>
									);
								})
							)}
						</div>
					)}
				</div>
			</section>
		</div>
	);
}
