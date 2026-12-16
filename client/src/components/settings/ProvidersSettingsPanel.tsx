import { useEffect, useMemo, useState } from "react";
import type * as React from "react";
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
} from "../../types";

interface Props {
	providers: ProviderSummary[];
	models: ModelInfo[];
	modelRouting: ModelTierRouting;
	setProvidersAndModels: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	setModelRouting: (routing: ModelTierRouting) => void;
	showToast: (msg: string) => void;
}

type ModelFilterMode = "all" | "enabled" | "reasoning" | "vision";

type ProbeResultView = ProviderTestResult & {
	diagnosisCode?: string;
	actionableHint?: string;
};

interface QuickSetupPayload {
	displayName?: string;
	baseUrl?: string;
	api?: string;
	apiKey?: string;
	headers?: Record<string, string>;
	autoEnableCount?: number;
}

interface QuickSetupResultView {
	ok?: boolean;
	probe?: ProbeResultView;
	fetchResult?: ProviderFetchModelsResult;
	autoEnabledIds?: string[];
	provider?: ProviderSummary | null;
	providers?: ProviderSummary[];
	models?: ModelInfo[];
}

const EMPTY_PINNED_MODELS: string[] = [];
const DEFAULT_CUSTOM_BASE_URL = "https://api.openai.com/v1";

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
			.slice(0, 32) || "custom";
	const ids = new Set(existing.map((p) => p.id));
	let candidate = `custom-${slug}`;
	let n = 2;
	while (ids.has(candidate)) {
		candidate = `custom-${slug}-${n}`;
		n += 1;
	}
	return candidate;
}

function buildFetchNote(fetchResult?: ProviderFetchModelsResult): string | null {
	if (!fetchResult) return null;
	if (fetchResult.ok) {
		const count = fetchResult.models?.length ?? 0;
		return fetchResult.source === "remote"
			? `已从远程拉取 ${count} 个模型`
			: `${fetchResult.note || "已加载内置模型目录"}（${count} 个）`;
	}
	return fetchResult.error || "拉取模型列表失败";
}

function normalizeProbeResult(probe: ProbeResultView, fallbackBaseUrl: string): ProbeResultView {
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

function StarIcon({ filled }: { filled: boolean }) {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill={filled ? "currentColor" : "none"}
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.3 6.2 20.5l1.1-6.5L2.6 9.4l6.5-.9z" />
		</svg>
	);
}

function EyeIcon({ open }: { open: boolean }) {
	return (
		<svg
			width="16"
			height="16"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.7"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{open ? (
				<>
					<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
					<path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
					<path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
					<path d="M1 1l22 22" />
				</>
			) : (
				<>
					<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
					<circle cx="12" cy="12" r="3" />
				</>
			)}
		</svg>
	);
}

function PencilIcon() {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M12 20h9" />
			<path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
		</svg>
	);
}

function CheckIcon() {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<circle cx="12" cy="12" r="9" />
			<path d="M8.5 12.5l2.5 2.5 4.5-5" />
		</svg>
	);
}

function AlertIcon() {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<circle cx="12" cy="12" r="9" />
			<path d="M12 8v5" />
			<path d="M12 16.5h.01" />
		</svg>
	);
}

export function ProvidersSettingsPanel({
	providers,
	models,
	modelRouting,
	setProvidersAndModels,
	setModelRouting,
	showToast,
}: Props) {
	// Pinned models live in the global workbench store (parallel W1-A contract).
	const pinnedModels = useWorkbenchStore((s) => {
		const state = s as unknown as { pinnedModels?: string[] };
		return Array.isArray(state.pinnedModels) ? state.pinnedModels : EMPTY_PINNED_MODELS;
	});
	const togglePinnedModel = useWorkbenchStore(
		(s) => (s as unknown as { togglePinnedModel?: (modelKey: string) => void }).togglePinnedModel,
	);

	// ── Top compact routing summary (auto-save) ────────────────────────────
	const [routingReasoning, setRoutingReasoning] = useState(modelRouting.reasoningModel || "");
	const [routingFast, setRoutingFast] = useState(modelRouting.fastModel || "");
	const [routingBusy, setRoutingBusy] = useState(false);
	const [routingNote, setRoutingNote] = useState("自动保存");

	useEffect(() => {
		setRoutingReasoning(modelRouting.reasoningModel || "");
		setRoutingFast(modelRouting.fastModel || "");
	}, [modelRouting.reasoningModel, modelRouting.fastModel]);

	// ── Left rail selection & search ───────────────────────────────────────
	const [railSearch, setRailSearch] = useState("");
	const [selectedProviderId, setSelectedProviderId] = useState<string>("");
	const [addingCustom, setAddingCustom] = useState(false);

	// ── Credentials form state ─────────────────────────────────────────────
	const [pvDisplayName, setPvDisplayName] = useState("");
	const [pvBaseUrl, setPvBaseUrl] = useState("");
	const [pvApi, setPvApi] = useState<ProviderApiProtocol>("openai-completions");
	const [pvKey, setPvKey] = useState("");
	const [revealKey, setRevealKey] = useState(false);
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const [headersText, setHeadersText] = useState("");
	const [savingPv, setSavingPv] = useState(false);
	const [testingPv, setTestingPv] = useState(false);
	const [fetchingModels, setFetchingModels] = useState(false);
	const [probeState, setProbeState] = useState<{ providerId: string; result: ProbeResultView } | null>(null);
	const [fetchNoteState, setFetchNoteState] = useState<{ providerId: string; note: string } | null>(null);

	// ── Custom provider creation fields ────────────────────────────────────
	const [customPvName, setCustomPvName] = useState("");
	const [customPvUrl, setCustomPvUrl] = useState(DEFAULT_CUSTOM_BASE_URL);
	const [customPvApi, setCustomPvApi] = useState<ProviderApiProtocol>("openai-completions");
	const [customPvKey, setCustomPvKey] = useState("");
	const [revealCustomKey, setRevealCustomKey] = useState(false);
	const [customBusy, setCustomBusy] = useState(false);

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

	const activeProvider = useMemo(() => {
		if (providers.length === 0) return null;
		if (selectedProviderId) {
			const hit = providers.find((p) => p.id === selectedProviderId);
			if (hit) return hit;
		}
		return providers.find((p) => p.isConfigured || p.hasKey) || providers[0];
	}, [providers, selectedProviderId]);

	// Sync form fields only when switching provider / leaving custom mode.
	useEffect(() => {
		if (!activeProvider || addingCustom) return;
		setPvDisplayName(activeProvider.displayName || activeProvider.id);
		setPvBaseUrl(activeProvider.baseUrl || "");
		setPvApi((activeProvider.api as ProviderApiProtocol) || "openai-completions");
		setPvKey("");
		setRevealKey(false);
		const hdrs = serializeHeadersText(activeProvider.headers);
		setHeadersText(hdrs);
		setAdvancedOpen(Boolean(activeProvider.isCustom || activeProvider.group === "custom" || hdrs));
		setEditingModelId(null);
		setManualAddOpen(false);
		setModelSearch("");
		setModelFilter("all");
	}, [activeProvider?.id, addingCustom]);

	const activeProbe =
		activeProvider && probeState && probeState.providerId === activeProvider.id ? probeState.result : null;
	const activeFetchNote =
		activeProvider && fetchNoteState && fetchNoteState.providerId === activeProvider.id
			? fetchNoteState.note
			: null;

	const groupedProviders = useMemo(() => {
		const q = railSearch.trim().toLowerCase();
		const filtered = providers.filter(
			(p) => !q || p.id.toLowerCase().includes(q) || p.displayName.toLowerCase().includes(q),
		);
		const ready: ProviderSummary[] = [];
		const apiProviders: ProviderSummary[] = [];
		const codingPlan: ProviderSummary[] = [];
		const custom: ProviderSummary[] = [];
		for (const p of filtered) {
			const configured = Boolean(p.isConfigured || p.hasKey);
			if (configured) ready.push(p);
			else if (p.group === "coding-plan") codingPlan.push(p);
			else if (p.group === "custom" || p.isCustom) custom.push(p);
			else apiProviders.push(p);
		}
		return { ready, api: apiProviders, codingPlan, custom };
	}, [providers, railSearch]);

	const totalRailItems =
		groupedProviders.ready.length +
		groupedProviders.api.length +
		groupedProviders.codingPlan.length +
		groupedProviders.custom.length;

	const filteredModels = useMemo(() => {
		if (!activeProvider) return [];
		const q = modelSearch.trim().toLowerCase();
		return activeProvider.models.filter((m) => {
			if (modelFilter === "enabled" && !m.enabled) return false;
			if (modelFilter === "reasoning" && !m.reasoning) return false;
			if (modelFilter === "vision" && !m.vision) return false;
			if (q && !m.id.toLowerCase().includes(q) && !m.name.toLowerCase().includes(q)) return false;
			return true;
		});
	}, [activeProvider, modelSearch, modelFilter]);

	// ── Routing auto-save ──────────────────────────────────────────────────
	async function handleRoutingChange(kind: "reasoning" | "fast", value: string) {
		if (routingBusy) return;
		const nextReasoning = kind === "reasoning" ? value : routingReasoning;
		const nextFast = kind === "fast" ? value : routingFast;
		if (kind === "reasoning") setRoutingReasoning(value);
		else setRoutingFast(value);
		setRoutingBusy(true);
		setRoutingNote("保存中...");
		try {
			const res = await api.saveModelRouting({
				reasoningModel: nextReasoning,
				fastModel: nextFast,
			});
			setModelRouting(res.modelRouting);
			setRoutingNote("已自动保存");
		} catch (err) {
			setRoutingNote("保存失败");
			showToast(`保存路由失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setRoutingBusy(false);
		}
	}

	// ── Provider credential actions ────────────────────────────────────────
	async function handleToggleRevealKey() {
		if (!activeProvider) return;
		if (revealKey) {
			setRevealKey(false);
			return;
		}
		if (!pvKey && activeProvider.hasKey) {
			try {
				const res = await api.revealProviderApiKey(activeProvider.id);
				if (res.apiKey) setPvKey(res.apiKey);
			} catch (err) {
				showToast(err instanceof Error ? err.message : "读取密钥失败");
			}
		}
		setRevealKey(true);
	}

	async function resolveQuickSetupState(res: QuickSetupResultView): Promise<{
		providers: ProviderSummary[];
		models: ModelInfo[];
	}> {
		let nextProviders: ProviderSummary[];
		if (Array.isArray(res.providers)) {
			nextProviders = res.providers;
		} else if (res.provider) {
			const updated = res.provider;
			nextProviders = providers.some((p) => p.id === updated.id)
				? providers.map((p) => (p.id === updated.id ? updated : p))
				: [...providers, updated];
		} else {
			nextProviders = providers;
		}

		let nextModels: ModelInfo[];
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

	async function handleQuickSetup(e: React.FormEvent) {
		e.preventDefault();
		if (!activeProvider || savingPv) return;
		const providerId = activeProvider.id;
		const payload: QuickSetupPayload = {
			displayName: pvDisplayName.trim() || activeProvider.displayName,
			baseUrl: pvBaseUrl.trim() || activeProvider.baseUrl,
			api: pvApi,
			apiKey: pvKey.trim() || undefined,
			headers: parseHeadersText(headersText),
			autoEnableCount: 4,
		};
		setSavingPv(true);
		setFetchNoteState(null);
		try {
			const raw = await api.quickSetupProvider(providerId, payload);
			const res = raw as unknown as QuickSetupResultView;
			const probe = normalizeProbeResult(
				res?.probe ?? {
					ok: false,
					status: 0,
					latencyMs: 0,
					effectiveBaseUrl: payload.baseUrl || activeProvider.baseUrl,
				},
				payload.baseUrl || activeProvider.baseUrl,
			);
			setProbeState({ providerId, result: probe });
			const next = await resolveQuickSetupState(res);
			setProvidersAndModels(next.providers, next.models);
			const fetchNote = buildFetchNote(res?.fetchResult);
			if (fetchNote) setFetchNoteState({ providerId, note: fetchNote });
			setPvKey("");
			setRevealKey(false);
			if (probe.ok) {
				const autoCount = res?.autoEnabledIds?.length ?? 0;
				showToast(
					autoCount > 0
						? `连接成功 · ${probe.latencyMs}ms，已自动启用 ${autoCount} 个推荐模型`
						: `连接成功 · ${probe.latencyMs}ms`,
				);
			} else {
				showToast(`配置已保存，但连接验证未通过：${probe.actionableHint || probe.error || "请检查配置"}`);
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			setProbeState({
				providerId,
				result: {
					ok: false,
					status: 0,
					latencyMs: 0,
					effectiveBaseUrl: payload.baseUrl || activeProvider.baseUrl,
					error: msg,
					actionableHint: msg,
				},
			});
			showToast(`保存并验证失败：${msg}`);
		} finally {
			setSavingPv(false);
		}
	}

	async function handleTestProvider() {
		if (!activeProvider || testingPv) return;
		const providerId = activeProvider.id;
		const baseUrl = pvBaseUrl.trim() || activeProvider.baseUrl;
		setTestingPv(true);
		try {
			const res = await api.testProvider({
				id: providerId,
				baseUrl,
				api: pvApi,
				apiKey: pvKey.trim() || undefined,
				headers: parseHeadersText(headersText),
			});
			setProbeState({ providerId, result: normalizeProbeResult(res as ProbeResultView, baseUrl) });
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			setProbeState({
				providerId,
				result: {
					ok: false,
					status: 0,
					latencyMs: 0,
					effectiveBaseUrl: baseUrl,
					error: msg,
					actionableHint: msg,
				},
			});
		} finally {
			setTestingPv(false);
		}
	}

	async function handleFetchModels() {
		if (!activeProvider || fetchingModels) return;
		const providerId = activeProvider.id;
		setFetchingModels(true);
		try {
			const res = await api.fetchProviderModels({
				id: providerId,
				baseUrl: pvBaseUrl.trim() || activeProvider.baseUrl,
				api: pvApi,
				apiKey: pvKey.trim() || undefined,
				headers: parseHeadersText(headersText),
			});
			setProvidersAndModels(res.providers, models);
			if (res.ok) {
				const note = buildFetchNote(res);
				if (note) setFetchNoteState({ providerId, note });
				showToast(note || "模型列表已刷新");
			} else {
				setFetchNoteState({ providerId, note: res.error || "拉取失败" });
				showToast(res.error || "拉取模型列表失败");
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			setFetchNoteState({ providerId, note: msg });
			showToast(`刷新模型列表失败：${msg}`);
		} finally {
			setFetchingModels(false);
		}
	}

	async function handleDeleteProvider() {
		if (!activeProvider) return;
		const providerId = activeProvider.id;
		try {
			const res = await api.deleteProvider(providerId);
			setProvidersAndModels(res.providers, res.models);
			setProbeState((prev) => (prev?.providerId === providerId ? null : prev));
			setFetchNoteState((prev) => (prev?.providerId === providerId ? null : prev));
			showToast(
				activeProvider.isCustom ? `已删除供应商：${activeProvider.displayName}` : `已清除配置：${activeProvider.displayName}`,
			);
		} catch (err) {
			showToast(err instanceof Error ? err.message : "删除供应商失败");
		}
	}

	// ── Custom provider creation ───────────────────────────────────────────
	function startAddingCustom() {
		setAddingCustom(true);
		setCustomPvName("");
		setCustomPvUrl(DEFAULT_CUSTOM_BASE_URL);
		setCustomPvApi("openai-completions");
		setCustomPvKey("");
		setRevealCustomKey(false);
	}

	async function handleCreateCustomProvider(e: React.FormEvent) {
		e.preventDefault();
		if (customBusy) return;
		const name = customPvName.trim();
		const baseUrl = customPvUrl.trim();
		if (!name) {
			showToast("请填写供应商名称");
			return;
		}
		if (!baseUrl) {
			showToast("请填写 Base URL");
			return;
		}
		const providerId = makeCustomProviderId(name, providers);
		setCustomBusy(true);
		try {
			const raw = await api.quickSetupProvider(providerId, {
				displayName: name,
				baseUrl,
				api: customPvApi,
				apiKey: customPvKey.trim() || undefined,
				autoEnableCount: 4,
			});
			const res = raw as unknown as QuickSetupResultView;
			const probe = normalizeProbeResult(
				res?.probe ?? {
					ok: false,
					status: 0,
					latencyMs: 0,
					effectiveBaseUrl: baseUrl,
				},
				baseUrl,
			);
			setProbeState({ providerId, result: probe });
			const next = await resolveQuickSetupState(res);
			setProvidersAndModels(next.providers, next.models);
			const fetchNote = buildFetchNote(res?.fetchResult);
			if (fetchNote) setFetchNoteState({ providerId, note: fetchNote });
			setAddingCustom(false);
			setSelectedProviderId(providerId);
			setCustomPvName("");
			setCustomPvUrl(DEFAULT_CUSTOM_BASE_URL);
			setCustomPvApi("openai-completions");
			setCustomPvKey("");
			setRevealCustomKey(false);
			if (probe.ok) {
				showToast(`已添加并验证供应商：${name}`);
			} else {
				showToast(`供应商已保存，但连接验证未通过：${probe.actionableHint || probe.error || "请检查配置"}`);
			}
		} catch (err) {
			showToast(`添加供应商失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setCustomBusy(false);
		}
	}

	// ── Model actions ──────────────────────────────────────────────────────
	async function handleToggleModel(m: ProviderModelView) {
		if (!activeProvider || togglingModelId) return;
		const providerId = activeProvider.id;
		setTogglingModelId(m.id);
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

	async function handleAddManualModel(e: React.FormEvent) {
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

	function togglePin(modelKey: string) {
		if (typeof togglePinnedModel === "function") {
			togglePinnedModel(modelKey);
		} else {
			showToast("置顶功能暂不可用");
		}
	}

	function renderRailGroup(title: string, items: ProviderSummary[], fixedDotClass?: string) {
		if (items.length === 0) return null;
		return (
			<div className="pv-rail-group" key={title}>
				<div className="pv-group-label">{title}</div>
				{items.map((pv) => {
					const enabledCount = pv.models.filter((m) => m.enabled).length;
					const isActive = !addingCustom && activeProvider?.id === pv.id;
					const configured = Boolean(pv.isConfigured || pv.hasKey);
					const probeFailed = Boolean(
						probeState && probeState.providerId === pv.id && !probeState.result.ok,
					);
					let dotClass = fixedDotClass || "";
					if (probeFailed) {
						dotClass = "error";
					} else if (!dotClass && configured) {
						dotClass = pv.authType === "none" || pv.hasKey ? "ready" : "configured";
					}
					return (
						<button
							key={pv.id}
							type="button"
							data-provider-id={pv.id}
							className={`pv-item${isActive ? " active" : ""}${configured ? "" : " unconfigured"}`}
							onClick={() => {
								setAddingCustom(false);
								setSelectedProviderId(pv.id);
							}}
						>
							<span className="pv-item-left">
								<span className={`pv-status-dot${dotClass ? ` ${dotClass}` : ""}`} />
								<span className="pv-item-name">{pv.displayName}</span>
							</span>
							<span className="badge" title={`已启用 ${enabledCount} 个模型`}>
								{enabledCount}
							</span>
						</button>
					);
				})}
			</div>
		);
	}

	const enabledModelCount = activeProvider?.models.filter((m) => m.enabled).length ?? 0;
	const probeMetaParts: string[] = [];
	if (activeProbe) {
		if (activeProbe.status) probeMetaParts.push(`HTTP ${activeProbe.status}`);
		if (activeProbe.latencyMs > 0) probeMetaParts.push(`${activeProbe.latencyMs}ms`);
	}

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: "10px", height: "100%", minHeight: 0 }}>
			{/* Compact single-line routing summary with auto-save */}
			<div
				className="inspector-card"
				id="modelTierRoutingCard"
				style={{ flexShrink: 0, padding: "9px 12px", gap: "8px" }}
			>
				<div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
					<span className="pv-rail-title" style={{ whiteSpace: "nowrap" }}>
						模型路由
					</span>
					<label style={{ display: "flex", alignItems: "center", gap: "6px", flex: 1, minWidth: "190px" }}>
						<span className="mono-sm" style={{ whiteSpace: "nowrap" }}>
							推理优先模型 (Reasoning)
						</span>
						<select
							id="routingReasoningSelect"
							className="select-control"
							style={{ flex: 1, minWidth: "120px", height: "28px" }}
							value={routingReasoning}
							disabled={routingBusy}
							onChange={(e) => {
								void handleRoutingChange("reasoning", e.target.value);
							}}
						>
							<option value="">跟随当前会话默认</option>
							{routingReasoning && !models.some((m) => `${m.provider}::${m.id}` === routingReasoning) && (
								<option value={routingReasoning}>{routingReasoning}（当前配置）</option>
							)}
							{models.map((m) => (
								<option key={`r::${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
									{m.name}（{m.provider}）
								</option>
							))}
						</select>
					</label>
					<label style={{ display: "flex", alignItems: "center", gap: "6px", flex: 1, minWidth: "190px" }}>
						<span className="mono-sm" style={{ whiteSpace: "nowrap" }}>
							快速轻量模型 (Fast)
						</span>
						<select
							id="routingFastSelect"
							className="select-control"
							style={{ flex: 1, minWidth: "120px", height: "28px" }}
							value={routingFast}
							disabled={routingBusy}
							onChange={(e) => {
								void handleRoutingChange("fast", e.target.value);
							}}
						>
							<option value="">跟随当前会话默认</option>
							{routingFast && !models.some((m) => `${m.provider}::${m.id}` === routingFast) && (
								<option value={routingFast}>{routingFast}（当前配置）</option>
							)}
							{models.map((m) => (
								<option key={`f::${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
									{m.name}（{m.provider}）
								</option>
							))}
						</select>
					</label>
					<span className="mono-sm" style={{ whiteSpace: "nowrap" }}>
						{routingNote}
					</span>
				</div>
			</div>

			<div className="pv-layout">
				<aside className="pv-rail">
					<div className="pv-rail-head">
						<span className="pv-rail-title">供应商</span>
						<span className="mono-sm">{providers.length}</span>
					</div>
					<input
						id="providerRailSearch"
						type="search"
						className="input-control"
						style={{ padding: "5px 8px", fontSize: "12px", flexShrink: 0 }}
						value={railSearch}
						onChange={(e) => setRailSearch(e.target.value)}
						placeholder="搜索供应商..."
					/>
					<div className="pv-rail-scroll">
						{renderRailGroup("已就绪", groupedProviders.ready, "ready")}
						{renderRailGroup("常用直连 API", groupedProviders.api)}
						{renderRailGroup("Coding 订阅计划", groupedProviders.codingPlan)}
						{renderRailGroup("自定义端点", groupedProviders.custom)}
						{totalRailItems === 0 && (
							<div className="mono-sm" style={{ padding: "8px 6px" }}>
								无匹配供应商
							</div>
						)}
					</div>
					<button
						type="button"
						id="btnAddCustomProvider"
						className={`btn-secondary btn-sm${addingCustom ? " active" : ""}`}
						style={{ width: "100%", flexShrink: 0 }}
						onClick={startAddingCustom}
					>
						+ 添加自定义供应商
					</button>
				</aside>

				<div className="pv-detail">
					{addingCustom ? (
						<form className="pv-card" id="customProviderCard" onSubmit={handleCreateCustomProvider}>
							<div className="pv-card-head">
								<span className="pv-card-index">1</span>
								<div style={{ minWidth: 0, flex: 1 }}>
									<div className="pv-card-title">添加自定义供应商</div>
									<div className="pv-card-desc">
										只需名称、Base URL、协议与 API Key；保存后自动探测连通并拉取模型。
									</div>
								</div>
							</div>
							<div className="pv-card-body">
								<label className="form-field">
									<span>显示名称</span>
									<input
										id="customProviderName"
										className="input-control"
										value={customPvName}
										onChange={(e) => setCustomPvName(e.target.value)}
										placeholder="例如：我的中转 API / 本地 vLLM"
										autoFocus
									/>
								</label>
								<label className="form-field">
									<span>Base URL</span>
									<input
										id="customProviderBaseUrl"
										className="input-control"
										value={customPvUrl}
										onChange={(e) => setCustomPvUrl(e.target.value)}
										placeholder="https://api.example.com/v1"
									/>
								</label>
								<label className="form-field">
									<span>API 协议</span>
									<select
										id="customProviderApi"
										className="select-control"
										value={customPvApi}
										onChange={(e) => setCustomPvApi(e.target.value as ProviderApiProtocol)}
									>
										<option value="openai-completions">OpenAI 兼容（默认）</option>
										<option value="openai-responses">OpenAI Responses</option>
										<option value="anthropic-messages">Anthropic Messages</option>
										<option value="google-generative-ai">Google Gemini</option>
									</select>
								</label>
								<label className="form-field">
									<span>API Key（本地服务可留空）</span>
									<div className="pv-key-row">
										<input
											id="customProviderKey"
											type={revealCustomKey ? "text" : "password"}
											className="input-control"
											value={customPvKey}
											onChange={(e) => setCustomPvKey(e.target.value)}
											placeholder="sk-..."
											autoComplete="off"
										/>
										<button
											type="button"
											className="btn-icon"
											onClick={() => setRevealCustomKey((v) => !v)}
											title={revealCustomKey ? "隐藏密钥" : "显示密钥"}
											aria-label={revealCustomKey ? "隐藏密钥" : "显示密钥"}
										>
											<EyeIcon open={revealCustomKey} />
										</button>
									</div>
								</label>
								<div className="mono-sm">
									将自动生成供应商 ID（如 custom-xxx），保存后自动开启前 4 个推荐模型。
								</div>
								<div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
									<button
										type="button"
										id="btnCancelCustomProvider"
										className="btn-secondary"
										disabled={customBusy}
										onClick={() => setAddingCustom(false)}
									>
										取消
									</button>
									<button
										type="submit"
										id="btnSaveCustomProvider"
										className="btn-primary"
										disabled={customBusy}
									>
										{customBusy ? "保存并验证中..." : "保存并验证连接"}
									</button>
								</div>
							</div>
						</form>
					) : activeProvider ? (
						<>
							{/* Step 1: credentials + probe */}
							<form className="pv-card" id="providerCredentialsCard" onSubmit={handleQuickSetup}>
								<div className="pv-card-head">
									<span className="pv-card-index">1</span>
									<div style={{ minWidth: 0, flex: 1 }}>
										<div className="pv-card-title">{activeProvider.displayName}</div>
										<div className="pv-card-desc">
											{activeProvider.hint ||
												(activeProvider.authType === "none"
													? "本地服务无需 API Key，保存后即可探测连通并拉取模型。"
													: "填入 API Key 后点击「保存并验证连接」，一步完成保存、测速、拉取模型与启用推荐模型。")}
										</div>
									</div>
									<span
										className={`badge ${
											activeProvider.isConfigured || activeProvider.hasKey ? "ok" : ""
										}`}
									>
										{activeProvider.authType === "none"
											? activeProvider.isConfigured
												? "本地就绪"
												: "待启用"
											: activeProvider.hasKey
												? "已配置密钥"
												: "未配置密钥"}
									</span>
								</div>
								<div className="pv-card-body">
									<label className="form-field">
										<span>
											API Key
											{activeProvider.authType === "none" ? "（当前为本地免密服务，可留空）" : ""}
										</span>
										<div className="pv-key-row">
											<input
												id="pvApiKeyInput"
												type={revealKey ? "text" : "password"}
												className="input-control"
												value={pvKey}
												onChange={(e) => setPvKey(e.target.value)}
												placeholder={
													activeProvider.hasKey
														? `${activeProvider.maskedKey || "********"}（已保存，留空不修改）`
														: activeProvider.authType === "none"
															? "本地部署可留空"
															: "粘贴 API Key..."
												}
												autoComplete="off"
											/>
											<button
												type="button"
												id="btnRevealProviderKey"
												className="btn-icon"
												onClick={handleToggleRevealKey}
												title={revealKey ? "隐藏密钥" : "显示当前密钥"}
												aria-label={revealKey ? "隐藏密钥" : "显示当前密钥"}
											>
												<EyeIcon open={revealKey} />
											</button>
										</div>
									</label>

									<div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
										<button
											type="submit"
											id="btnSaveProvider"
											className="btn-primary"
											disabled={savingPv}
										>
											{savingPv ? "保存并验证中..." : "保存并验证连接"}
										</button>
										<button
											type="button"
											id="btnTestProvider"
											className="btn-secondary"
											disabled={testingPv || !pvBaseUrl.trim()}
											onClick={handleTestProvider}
										>
											{testingPv ? "测速中..." : "仅测速"}
										</button>
										<button
											type="button"
											id="btnFetchProviderModels"
											className="btn-secondary"
											disabled={fetchingModels}
											onClick={handleFetchModels}
										>
											{fetchingModels ? "刷新中..." : "刷新列表"}
										</button>
									</div>

									{activeProbe && (
										<div
											id="providerTestBadge"
											className={`pv-probe-banner ${activeProbe.ok ? "ok" : "error"}`}
											title={activeProbe.effectiveBaseUrl || undefined}
										>
											<span className="pv-probe-banner-icon">
												{activeProbe.ok ? <CheckIcon /> : <AlertIcon />}
											</span>
											<span className="pv-probe-banner-text">
												{activeProbe.ok
													? `连接成功 · ${activeProbe.latencyMs}ms${
															activeProbe.skipped ? `（${activeProbe.skipped}）` : ""
														}`
													: activeProbe.actionableHint ||
														activeProbe.error ||
														"连接失败，请检查配置"}
												{!activeProbe.ok &&
													activeProbe.error &&
													activeProbe.actionableHint &&
													activeProbe.error !== activeProbe.actionableHint && (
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
										<div className="mono-sm" id="providerFetchNote">
											{activeFetchNote}
										</div>
									)}

									<div className={`pv-advanced-accordion${advancedOpen ? " is-open" : ""}`}>
										<button
											type="button"
											className="pv-advanced-toggle"
											aria-expanded={advancedOpen}
											onClick={() => setAdvancedOpen((v) => !v)}
										>
											<span>高级连接设置（端点 URL / 协议 / 自定义 Header）</span>
											<svg
												className="pv-advanced-chevron"
												width="14"
												height="14"
												viewBox="0 0 24 24"
												fill="none"
												stroke="currentColor"
												strokeWidth="1.8"
												strokeLinecap="round"
												strokeLinejoin="round"
												aria-hidden="true"
											>
												<path d="M6 9l6 6 6-6" />
											</svg>
										</button>
										{advancedOpen && (
											<div className="pv-advanced-body">
												<label className="form-field">
													<span>显示名称</span>
													<input
														id="pvDisplayNameInput"
														className="input-control"
														value={pvDisplayName}
														onChange={(e) => setPvDisplayName(e.target.value)}
													/>
												</label>
												<label className="form-field">
													<span>Base URL</span>
													<input
														id="pvBaseUrlInput"
														className="input-control"
														value={pvBaseUrl}
														onChange={(e) => setPvBaseUrl(e.target.value)}
														placeholder="https://api.example.com/v1"
													/>
												</label>
												<label className="form-field">
													<span>API 协议</span>
													<select
														id="pvApiSelect"
														className="select-control"
														value={pvApi}
														onChange={(e) =>
															setPvApi(e.target.value as ProviderApiProtocol)
														}
													>
														<option value="openai-completions">OpenAI Completions</option>
														<option value="openai-responses">OpenAI Responses</option>
														<option value="anthropic-messages">Anthropic Messages</option>
														<option value="google-generative-ai">Google Gemini</option>
													</select>
												</label>
												<label className="form-field">
													<span>自定义请求头（每行一条 Key: Value，可选）</span>
													<textarea
														id="pvCustomHeadersInput"
														className="input-control"
														rows={2}
														value={headersText}
														onChange={(e) => setHeadersText(e.target.value)}
														placeholder="X-Custom-Header: value"
													/>
												</label>
												<div
													style={{
														display: "flex",
														alignItems: "center",
														justifyContent: "space-between",
														gap: "8px",
														flexWrap: "wrap",
													}}
												>
													<span className="mono-sm">供应商 ID：{activeProvider.id}</span>
													{(activeProvider.isCustom || activeProvider.isConfigured) && (
														<button
															type="button"
															id="btnDeleteProvider"
															className="btn-danger"
															onClick={handleDeleteProvider}
														>
															{activeProvider.isCustom ? "删除供应商" : "清除配置"}
														</button>
													)}
												</div>
											</div>
										)}
									</div>
								</div>
							</form>

							{/* Step 2: model toggles */}
							<div className="pv-card" id="providerModelsCard">
								<div className="pv-card-head">
									<span className="pv-card-index">2</span>
									<div style={{ minWidth: 0, flex: 1 }}>
										<div className="pv-card-title">模型开关</div>
										<div className="pv-card-desc">
											点击开关即可启用 / 停用模型；星标模型会置顶显示在输入框的模型选择器中。
										</div>
									</div>
									<span className="badge ok">
										已启用 {enabledModelCount} / {activeProvider.models.length}
									</span>
								</div>
								<div className="pv-card-body">
									<div className="pv-filter-row">
										<input
											id="providerModelSearch"
											type="search"
											className="input-control"
											style={{ flex: 1, minWidth: "160px" }}
											value={modelSearch}
											onChange={(e) => setModelSearch(e.target.value)}
											placeholder="搜索模型 ID 或名称..."
										/>
										<div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
											{(
												[
													["all", "全部"],
													["enabled", "已启用"],
													["reasoning", "推理"],
													["vision", "视觉"],
												] as Array<[ModelFilterMode, string]>
											).map(([mode, label]) => (
												<button
													key={mode}
													type="button"
													className={`btn-xs toggle-pill${
														modelFilter === mode ? " on active" : ""
													}`}
													aria-pressed={modelFilter === mode}
													onClick={() => setModelFilter(mode)}
												>
													{label}
												</button>
											))}
										</div>
										<button
											type="button"
											id="btnToggleManualModel"
											className="btn-xs"
											onClick={() => setManualAddOpen((v) => !v)}
										>
											{manualAddOpen ? "收起" : "+ 手动添加 Model ID"}
										</button>
									</div>

									{manualAddOpen && (
										<form className="pv-model-editor" onSubmit={handleAddManualModel}>
											<div
												style={{
													display: "grid",
													gridTemplateColumns: "1fr 1fr",
													gap: "6px",
												}}
											>
												<input
													id="newModelIdInput"
													className="input-control"
													value={newModelId}
													onChange={(e) => setNewModelId(e.target.value)}
													placeholder="模型 ID（如 qwen3.5-plus）"
												/>
												<input
													id="newModelNameInput"
													className="input-control"
													value={newModelName}
													onChange={(e) => setNewModelName(e.target.value)}
													placeholder="显示名称（可选）"
												/>
											</div>
											<div
												style={{
													display: "flex",
													gap: "8px",
													alignItems: "center",
													flexWrap: "wrap",
												}}
											>
												<input
													className="input-control"
													style={{ width: "110px" }}
													type="number"
													min={0}
													value={newModelCtx}
													onChange={(e) => setNewModelCtx(e.target.value)}
													placeholder="上下文（0=自动）"
													title="上下文窗口，填 0 跟随服务端动态默认"
												/>
												<input
													className="input-control"
													style={{ width: "110px" }}
													type="number"
													min={0}
													value={newModelMaxOut}
													onChange={(e) => setNewModelMaxOut(e.target.value)}
													placeholder="输出（0=自动）"
													title="最大输出 Token，填 0 跟随服务端动态默认"
												/>
												<label
													className="mono-sm"
													style={{ display: "flex", alignItems: "center", gap: "4px" }}
												>
													<input
														type="checkbox"
														checked={newModelReasoning}
														onChange={(e) => setNewModelReasoning(e.target.checked)}
													/>
													支持推理
												</label>
												<label
													className="mono-sm"
													style={{ display: "flex", alignItems: "center", gap: "4px" }}
												>
													<input
														type="checkbox"
														checked={newModelVision}
														onChange={(e) => setNewModelVision(e.target.checked)}
													/>
													支持视觉
												</label>
												<button
													type="submit"
													id="btnConfirmManualModel"
													className="btn-primary btn-xs"
													style={{ marginLeft: "auto" }}
													disabled={addingModel}
												>
													{addingModel ? "添加中..." : "添加并启用"}
												</button>
											</div>
											<div className="mono-sm">
												上下文窗口与最大输出填 0 表示跟随服务端动态默认。
											</div>
										</form>
									)}

									<div
										style={{
											display: "flex",
											flexDirection: "column",
											gap: "5px",
											maxHeight: "360px",
											overflowY: "auto",
										}}
									>
										{filteredModels.length === 0 ? (
											<div
												className="mono-sm"
												style={{ padding: "12px 8px", textAlign: "center" }}
											>
												暂无匹配模型，可点击「刷新列表」或「+ 手动添加 Model ID」。
											</div>
										) : (
											filteredModels.map((m) => {
												const modelKey = `${activeProvider.id}/${m.id}`;
												const pinned = pinnedModels.includes(modelKey);
												const isEditing = editingModelId === m.id;
												return (
													<div key={m.id} className="pv-model-wrap">
														<div
															className={`pv-model-row${
																m.enabled ? " is-enabled" : ""
															}`}
														>
															<div className="pv-model-row-main">
																<div
																	style={{
																		display: "flex",
																		alignItems: "center",
																		gap: "6px",
																		flexWrap: "wrap",
																	}}
																>
																	<span className="pv-model-row-name">
																		{m.name}
																	</span>
																	<span className="pv-model-row-badges">
																		{m.reasoning && (
																			<span className="model-cap-badge is-reasoning">
																				推理
																			</span>
																		)}
																		{m.vision && (
																			<span className="model-cap-badge is-vision">
																				视觉
																			</span>
																		)}
																		<span className="model-cap-badge is-context">
																			{formatTokenCount(m.contextWindow)}
																		</span>
																		{m.source === "discovered" && (
																			<span className="model-cap-badge is-ok">
																				已发现
																			</span>
																		)}
																		{m.source === "default" && (
																			<span className="model-cap-badge">
																				推荐
																			</span>
																		)}
																	</span>
																</div>
																<span className="pv-model-row-meta">{m.id}</span>
															</div>
															<div className="pv-model-row-actions">
																<button
																	type="button"
																	className={`model-popover-star${
																		pinned ? " is-starred" : ""
																	}`}
																	aria-pressed={pinned}
																	aria-label={
																		pinned
																			? `取消置顶 ${m.name}`
																			: `置顶 ${m.name}`
																	}
																	title={
																		pinned
																			? "取消置顶"
																			: "置顶到输入框模型选择器"
																	}
																	onClick={() => togglePin(modelKey)}
																>
																	<StarIcon filled={pinned} />
																</button>
																<button
																	type="button"
																	className="btn-icon"
																	style={{ width: "26px", height: "26px" }}
																	title="编辑模型参数"
																	aria-label={`编辑模型 ${m.name}`}
																	aria-expanded={isEditing}
																	onClick={() => startEditModel(m)}
																>
																	<PencilIcon />
																</button>
																<button
																	type="button"
																	role="switch"
																	aria-checked={m.enabled}
																	aria-label={`${
																		m.enabled ? "停用" : "启用"
																	}模型 ${m.name}`}
																	className="ui-switch ui-switch-sm"
																	data-model-toggle={`${activeProvider.id}::${m.id}`}
																	disabled={togglingModelId === m.id}
																	onClick={() => {
																		void handleToggleModel(m);
																	}}
																/>
															</div>
														</div>

														{isEditing && (
															<div className="pv-model-editor">
																<div
																	style={{
																		display: "grid",
																		gridTemplateColumns: "1fr 96px 96px",
																		gap: "6px",
																	}}
																>
																	<label className="form-field">
																		<span>显示名称</span>
																		<input
																			className="input-control"
																			value={editModelName}
																			onChange={(e) =>
																				setEditModelName(
																					e.target.value,
																				)
																			}
																			placeholder="显示名称"
																		/>
																	</label>
																	<label className="form-field">
																		<span>上下文窗口</span>
																		<input
																			type="number"
																			min={0}
																			className="input-control"
																			value={editModelCtx}
																			onChange={(e) =>
																				setEditModelCtx(
																					e.target.value,
																				)
																			}
																			title="上下文窗口，填 0 跟随服务端动态默认"
																		/>
																	</label>
																	<label className="form-field">
																		<span>最大输出</span>
																		<input
																			type="number"
																			min={0}
																			className="input-control"
																			value={editModelMaxOut}
																			onChange={(e) =>
																				setEditModelMaxOut(
																					e.target.value,
																				)
																			}
																			title="最大输出 Token，填 0 跟随服务端动态默认"
																		/>
																	</label>
																</div>
																<div className="mono-sm">
																	提示：上下文窗口或最大输出填 0 表示跟随服务端动态默认。
																</div>
																<div
																	style={{
																		display: "flex",
																		gap: "10px",
																		alignItems: "center",
																		flexWrap: "wrap",
																	}}
																>
																	<label
																		className="mono-sm"
																		style={{
																			display: "flex",
																			alignItems: "center",
																			gap: "4px",
																		}}
																	>
																		<input
																			type="checkbox"
																			checked={editModelReasoning}
																			onChange={(e) =>
																				setEditModelReasoning(
																					e.target.checked,
																				)
																			}
																		/>
																		支持深度推理
																	</label>
																	<label
																		className="mono-sm"
																		style={{
																			display: "flex",
																			alignItems: "center",
																			gap: "4px",
																		}}
																	>
																		<input
																			type="checkbox"
																			checked={editModelVision}
																			onChange={(e) =>
																				setEditModelVision(
																					e.target.checked,
																				)
																			}
																		/>
																		支持图片视觉
																	</label>
																	{!m.inCatalog && (
																		<button
																			type="button"
																			className="btn-xs"
																			onClick={() => {
																				void handleDeleteModel(m);
																			}}
																		>
																			移除自定义模型
																		</button>
																	)}
																	<button
																		type="button"
																		className="btn-primary btn-xs"
																		style={{ marginLeft: "auto" }}
																		disabled={savingModelId === m.id}
																		onClick={() => {
																			void handleSaveModelEdit(m);
																		}}
																	>
																		{savingModelId === m.id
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
								</div>
							</div>
						</>
					) : (
						<div className="pv-card">
							<div className="pv-card-desc">
								暂无可用供应商，点击左侧「+ 添加自定义供应商」开始配置。
							</div>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
