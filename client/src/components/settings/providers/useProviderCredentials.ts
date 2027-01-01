import { useEffect, useMemo, useState } from "react";
import type * as React from "react";
import type { Dispatch, SetStateAction } from "react";
import { api } from "../../../api";
import type {
	ModelInfo,
	ProviderApiProtocol,
	ProviderFetchModelsResult,
	ProviderSummary,
	QuickSetupProviderResult,
} from "../../../types";
import {
	buildFetchNote,
	CUSTOM_DRAFT_ID,
	DEFAULT_CUSTOM_BASE_URL,
	makeCustomProviderId,
	normalizeProbeResult,
	parseHeadersText,
	removeRecordKey,
	resolveProviderStatus,
	serializeHeadersText,
} from "./provider-helpers";
import type { ProbeResultView, QuickSetupPayload } from "./provider-helpers";

interface UseProviderCredentialsArgs {
	providers: ProviderSummary[];
	models: ModelInfo[];
	activeProvider: ProviderSummary | null;
	expandedProviderId: string | null;
	setProvidersAndModels: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	showToast: (msg: string) => void;
	onDirtyChange?: (dirty: boolean) => void;
	resetModelEditing: () => void;
	setPendingCustom: Dispatch<SetStateAction<boolean>>;
	setPendingProviderId: Dispatch<SetStateAction<string | null>>;
	setExpandedProviderId: Dispatch<SetStateAction<string | null>>;
	setScrollTarget: Dispatch<SetStateAction<{ id: string; nonce: number } | null>>;
	setConfirmDeleteProviderId: Dispatch<SetStateAction<string | null>>;
}

export function useProviderCredentials({
	providers,
	models,
	activeProvider,
	expandedProviderId,
	setProvidersAndModels,
	showToast,
	onDirtyChange,
	resetModelEditing,
	setPendingCustom,
	setPendingProviderId,
	setExpandedProviderId,
	setScrollTarget,
	setConfirmDeleteProviderId,
}: UseProviderCredentialsArgs) {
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
	const [deletingProviderId, setDeletingProviderId] = useState<string | null>(null);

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
		resetModelEditing();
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

	const activeProbe = activeProvider ? probeByProvider[activeProvider.id] : undefined;
	const activeFetchNote = activeProvider ? fetchNoteByProvider[activeProvider.id] : undefined;
	const activeIsDraft = activeProvider?.id === CUSTOM_DRAFT_ID;
	const activeProviderStatus = activeProvider
		? resolveProviderStatus(activeProvider, activeProbe)
		: null;

	const probeMetaParts: string[] = [];
	if (activeProbe) {
		if (activeProbe.status) probeMetaParts.push(`HTTP ${activeProbe.status}`);
		if (activeProbe.latencyMs > 0) probeMetaParts.push(`${activeProbe.latencyMs}ms`);
	}

	function clearProviderProbeState(providerId: string) {
		setProbeByProvider((prev) => removeRecordKey(prev, providerId));
		setFetchNoteByProvider((prev) => removeRecordKey(prev, providerId));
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

	return {
		activeProbe,
		activeFetchNote,
		activeIsDraft,
		activeProviderStatus,
		probeMetaParts,
		pvDisplayName,
		setPvDisplayName,
		pvBaseUrl,
		setPvBaseUrl,
		pvApi,
		setPvApi,
		pvKey,
		setPvKey,
		setKeyEdited,
		revealKey,
		advancedOpen,
		setAdvancedOpen,
		headersText,
		setHeadersText,
		savingPv,
		testingProviderId,
		fetchingModels,
		probeByProvider,
		fetchNoteByProvider,
		deletingProviderId,
		clearProviderProbeState,
		handleToggleRevealKey,
		handleQuickSetup,
		handleTestProvider,
		handleFetchModels,
		handleDeleteProvider,
	};
}

export type ProviderCredentialsController = ReturnType<typeof useProviderCredentials>;
