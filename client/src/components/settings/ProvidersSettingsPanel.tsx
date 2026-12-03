import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import type {
	ModelInfo,
	ModelTierRouting,
	ProviderApiProtocol,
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

type ModelFilterMode = "all" | "enabled" | "catalog";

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
	if (!n || n <= 0) return "128k";
	if (n >= 1_000_000) {
		const m = n / 1_000_000;
		return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
	}
	return `${Math.round(n / 1000)}k`;
}

export function ProvidersSettingsPanel({
	providers,
	models,
	modelRouting,
	setProvidersAndModels,
	setModelRouting,
	showToast,
}: Props) {
	// Model Tier Routing state
	const [routingOpen, setRoutingOpen] = useState(false);
	const [routingReasoning, setRoutingReasoning] = useState(modelRouting.reasoningModel || "");
	const [routingFast, setRoutingFast] = useState(modelRouting.fastModel || "");
	const [routingBusy, setRoutingBusy] = useState(false);

	useEffect(() => {
		setRoutingReasoning(modelRouting.reasoningModel || "");
		setRoutingFast(modelRouting.fastModel || "");
	}, [modelRouting.reasoningModel, modelRouting.fastModel]);

	// Left rail selection & search
	const [railSearch, setRailSearch] = useState("");
	const [selectedProviderId, setSelectedProviderId] = useState<string>("");
	const [addingCustom, setAddingCustom] = useState(false);

	// Credentials form state
	const [pvDisplayName, setPvDisplayName] = useState("");
	const [pvBaseUrl, setPvBaseUrl] = useState("");
	const [pvApi, setPvApi] = useState<ProviderApiProtocol>("openai-completions");
	const [pvKey, setPvKey] = useState("");
	const [revealKey, setRevealKey] = useState(false);
	const [headersOpen, setHeadersOpen] = useState(false);
	const [headersText, setHeadersText] = useState("");
	const [savingPv, setSavingPv] = useState(false);
	const [testingPv, setTestingPv] = useState(false);
	const [testResult, setTestResult] = useState<ProviderTestResult | null>(null);
	const [fetchingModels, setFetchingModels] = useState(false);
	const [fetchNote, setFetchNote] = useState<string | null>(null);

	// Custom provider creation fields
	const [customPvId, setCustomPvId] = useState("");
	const [customPvName, setCustomPvName] = useState("");
	const [customPvUrl, setCustomPvUrl] = useState("https://api.openai.com/v1");
	const [customPvApi, setCustomPvApi] = useState<ProviderApiProtocol>("openai-completions");
	const [customPvKey, setCustomPvKey] = useState("");
	const [customPvHeaders, setCustomPvHeaders] = useState("");

	// Models list filtering & editing
	const [modelSearch, setModelSearch] = useState("");
	const [modelFilter, setModelFilter] = useState<ModelFilterMode>("all");
	const [manualAddOpen, setManualAddOpen] = useState(false);
	const [newModelId, setNewModelId] = useState("");
	const [newModelName, setNewModelName] = useState("");
	const [newModelCtx, setNewModelCtx] = useState("128000");
	const [newModelMaxOut, setNewModelMaxOut] = useState("8192");
	const [newModelReasoning, setNewModelReasoning] = useState(false);
	const [newModelVision, setNewModelVision] = useState(false);

	const [editingModelId, setEditingModelId] = useState<string | null>(null);
	const [editModelName, setEditModelName] = useState("");
	const [editModelCtx, setEditModelCtx] = useState("128000");
	const [editModelMaxOut, setEditModelMaxOut] = useState("8192");
	const [editModelReasoning, setEditModelReasoning] = useState(false);
	const [editModelVision, setEditModelVision] = useState(false);

	const activeProvider = useMemo(() => {
		if (providers.length === 0) return null;
		if (selectedProviderId) {
			const hit = providers.find((p) => p.id === selectedProviderId);
			if (hit) return hit;
		}
		// Default to first configured provider (e.g. deepseek) or first item
		return providers.find((p) => p.isConfigured || p.hasKey) || providers[0];
	}, [providers, selectedProviderId]);

	useEffect(() => {
		if (!activeProvider || addingCustom) return;
		setPvDisplayName(activeProvider.displayName || activeProvider.id);
		setPvBaseUrl(activeProvider.baseUrl || "");
		setPvApi((activeProvider.api as ProviderApiProtocol) || "openai-completions");
		setPvKey("");
		setRevealKey(false);
		const hdrs = serializeHeadersText(activeProvider.headers);
		setHeadersText(hdrs);
		setHeadersOpen(Boolean(hdrs));
		setTestResult(null);
		setFetchNote(null);
		setEditingModelId(null);
		setManualAddOpen(false);
		setModelSearch("");
	}, [activeProvider?.id, addingCustom]);

	const groupedProviders = useMemo(() => {
		const q = railSearch.trim().toLowerCase();
		const filtered = providers.filter(
			(p) => !q || p.id.toLowerCase().includes(q) || p.displayName.toLowerCase().includes(q),
		);
		const sortConfiguredFirst = (list: ProviderSummary[]) =>
			[...list].sort((a, b) => {
				const ac = a.isConfigured || a.hasKey ? 1 : 0;
				const bc = b.isConfigured || b.hasKey ? 1 : 0;
				return bc - ac;
			});

		return {
			codingPlan: sortConfiguredFirst(filtered.filter((p) => p.group === "coding-plan")),
			api: sortConfiguredFirst(filtered.filter((p) => p.group === "api")),
			custom: sortConfiguredFirst(filtered.filter((p) => p.group === "custom")),
		};
	}, [providers, railSearch]);

	const filteredModels = useMemo(() => {
		if (!activeProvider) return [];
		const q = modelSearch.trim().toLowerCase();
		return activeProvider.models.filter((m) => {
			if (modelFilter === "enabled" && !m.enabled) return false;
			if (modelFilter === "catalog" && !m.inCatalog) return false;
			if (q && !m.id.toLowerCase().includes(q) && !m.name.toLowerCase().includes(q)) return false;
			return true;
		});
	}, [activeProvider, modelSearch, modelFilter]);

	async function handleToggleRevealKey() {
		if (!activeProvider) return;
		if (revealKey) {
			setRevealKey(false);
			if (pvKey && !pvKey.includes("...") && activeProvider.hasKey) {
				// Keep typed edit if user changed it; only clear if equal to fetched raw key is harmless
			}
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

	async function handleSaveProvider(e: React.FormEvent) {
		e.preventDefault();
		if (!activeProvider) return;
		setSavingPv(true);
		try {
			const res = await api.saveProvider(activeProvider.id, {
				displayName: pvDisplayName.trim() || activeProvider.displayName,
				baseUrl: pvBaseUrl.trim() || activeProvider.baseUrl,
				api: pvApi,
				apiKey: pvKey.trim() || undefined,
				headers: parseHeadersText(headersText),
				isCustom: activeProvider.isCustom,
			});
			setProvidersAndModels(res.providers, res.models);
			setPvKey("");
			setRevealKey(false);
			showToast(`已保存供应商配置：${activeProvider.displayName}`);
		} catch (err) {
			showToast(err instanceof Error ? err.message : "保存供应商失败");
		} finally {
			setSavingPv(false);
		}
	}

	async function handleTestProvider() {
		if (!activeProvider) return;
		setTestingPv(true);
		setTestResult(null);
		try {
			const res = await api.testProvider({
				id: activeProvider.id,
				baseUrl: pvBaseUrl.trim() || activeProvider.baseUrl,
				api: pvApi,
				apiKey: pvKey.trim() || undefined,
				headers: parseHeadersText(headersText),
			});
			setTestResult(res);
		} catch (err) {
			setTestResult({
				ok: false,
				status: 0,
				latencyMs: 0,
				effectiveBaseUrl: pvBaseUrl,
				error: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setTestingPv(false);
		}
	}

	async function handleFetchModels() {
		if (!activeProvider) return;
		setFetchingModels(true);
		setFetchNote(null);
		try {
			const res = await api.fetchProviderModels({
				id: activeProvider.id,
				baseUrl: pvBaseUrl.trim() || activeProvider.baseUrl,
				api: pvApi,
				apiKey: pvKey.trim() || undefined,
				headers: parseHeadersText(headersText),
			});
			setProvidersAndModels(res.providers, models);
			if (res.ok) {
				setFetchNote(
					res.source === "remote"
						? `已从远程拉取 ${res.models.length} 个模型`
						: `${res.note || "已加载内置模型目录"} (${res.models.length} 个)`,
				);
			} else {
				setFetchNote(res.error || "拉取失败");
				showToast(res.error || "拉取模型列表失败");
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			setFetchNote(msg);
			showToast(`拉取模型失败：${msg}`);
		} finally {
			setFetchingModels(false);
		}
	}

	function startEditModel(m: ProviderModelView) {
		if (editingModelId === m.id) {
			setEditingModelId(null);
			return;
		}
		setEditingModelId(m.id);
		setEditModelName(m.name || m.id);
		setEditModelCtx(String(m.contextWindow || 128_000));
		setEditModelMaxOut(String(m.maxTokens || 8192));
		setEditModelReasoning(Boolean(m.reasoning));
		setEditModelVision(Boolean(m.vision));
	}

	function renderRailGroup(title: string, items: ProviderSummary[]) {
		if (items.length === 0) return null;
		return (
			<div className="pv-rail-group">
				<div className="pv-group-label">{title}</div>
				{items.map((pv) => {
					const enabledCount = pv.models.filter((m) => m.enabled).length;
					const isActive = !addingCustom && activeProvider?.id === pv.id;
					const configured = pv.isConfigured || pv.hasKey;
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
								<span className={`pv-status-dot ${pv.hasKey ? "ready" : configured ? "configured" : ""}`} />
								<span className="pv-item-name">{pv.displayName}</span>
							</span>
							<span className="badge">{enabledCount > 0 ? enabledCount : pv.models.length}</span>
						</button>
					);
				})}
			</div>
		);
	}

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: "10px", height: "100%", minHeight: 0 }}>
			{/* Compact collapsible Model Tier Routing bar */}
			<div className="inspector-card" id="modelTierRoutingCard" style={{ gap: "8px", flexShrink: 0, padding: "10px 12px" }}>
				<div className="section-header" style={{ marginBottom: 0 }}>
					<div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
						<span>模型分层路由 (Model Tier Routing)</span>
						<span className="mono-sm">
							推理: {modelRouting.reasoningModel || "跟随会话"} | 快速: {modelRouting.fastModel || "跟随会话"}
						</span>
					</div>
					<button
						type="button"
						id="btnToggleModelRouting"
						className="btn-xs"
						onClick={() => setRoutingOpen((v) => !v)}
					>
						{routingOpen ? "收起配置" : "配置路由"}
					</button>
				</div>

				{routingOpen && (
					<div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "flex-end", paddingTop: "4px" }}>
						<label className="form-field" style={{ flex: 1, minWidth: "180px" }}>
							<span>深度推理模型 (reasoning)</span>
							<select
								id="routingReasoningSelect"
								className="select-control"
								value={routingReasoning}
								onChange={(e) => setRoutingReasoning(e.target.value)}
							>
								<option value="">跟随当前会话默认</option>
								{models.map((m) => (
									<option key={`r::${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
										{m.provider} / {m.name}
									</option>
								))}
							</select>
						</label>
						<label className="form-field" style={{ flex: 1, minWidth: "180px" }}>
							<span>快速执行模型 (fast)</span>
							<select
								id="routingFastSelect"
								className="select-control"
								value={routingFast}
								onChange={(e) => setRoutingFast(e.target.value)}
							>
								<option value="">跟随当前会话默认</option>
								{models.map((m) => (
									<option key={`f::${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
										{m.provider} / {m.name}
									</option>
								))}
							</select>
						</label>
						<button
							type="button"
							id="btnSaveModelRouting"
							className="btn-primary"
							disabled={routingBusy}
							onClick={async () => {
								setRoutingBusy(true);
								try {
									const res = await api.saveModelRouting({
										reasoningModel: routingReasoning,
										fastModel: routingFast,
									});
									setModelRouting(res.modelRouting);
									showToast("模型分层路由已保存");
								} catch (err) {
									showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
								} finally {
									setRoutingBusy(false);
								}
							}}
						>
							{routingBusy ? "保存中..." : "保存路由"}
						</button>
					</div>
				)}
			</div>

			{/* OpenHanako 2-column provider layout */}
			<div className="providers-split" style={{ flex: 1, minHeight: 0 }}>
				<div className="pv-list">
					<div style={{ display: "flex", gap: "6px", alignItems: "center", marginBottom: "4px" }}>
						<input
							id="providerRailSearch"
							type="search"
							className="input-control"
							style={{ flex: 1, padding: "4px 8px", fontSize: "12px" }}
							value={railSearch}
							onChange={(e) => setRailSearch(e.target.value)}
							placeholder="筛选供应商..."
						/>
						<button
							type="button"
							id="btnAddCustomProvider"
							className="btn-xs"
							onClick={() => {
								setAddingCustom((v) => !v);
								setCustomPvId("");
								setCustomPvName("");
								setCustomPvUrl("https://api.openai.com/v1");
								setCustomPvApi("openai-completions");
								setCustomPvKey("");
								setCustomPvHeaders("");
							}}
						>
							{addingCustom ? "取消" : "+ 自定义"}
						</button>
					</div>

					<div className="pv-rail-scroll">
						{renderRailGroup("Coding Plan", groupedProviders.codingPlan)}
						{renderRailGroup("API 供应商", groupedProviders.api)}
						{renderRailGroup("自定义供应商", groupedProviders.custom)}
					</div>
				</div>

				<div className="pv-detail">
					{addingCustom ? (
						<form
							className="inspector-card"
							onSubmit={async (e) => {
								e.preventDefault();
								const cleanId = customPvId.trim();
								if (!cleanId || !customPvUrl.trim()) {
									showToast("请填写供应商 ID 和 Base URL");
									return;
								}
								try {
									const res = await api.saveProvider(cleanId, {
										displayName: customPvName.trim() || cleanId,
										baseUrl: customPvUrl.trim(),
										api: customPvApi,
										apiKey: customPvKey.trim() || undefined,
										headers: parseHeadersText(customPvHeaders),
										isCustom: true,
									});
									setProvidersAndModels(res.providers, res.models);
									setSelectedProviderId(cleanId);
									setAddingCustom(false);
									showToast(`已添加自定义供应商：${cleanId}`);
								} catch (err) {
									showToast(err instanceof Error ? err.message : "添加供应商失败");
								}
							}}
						>
							<div className="section-header">
								<span>新增自定义供应商 (兼容 OpenAI / Anthropic / Gemini)</span>
							</div>
							<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
								<label className="form-field">
									<span>供应商 ID (slug)</span>
									<input
										id="customProviderId"
										className="input-control"
										value={customPvId}
										onChange={(e) => setCustomPvId(e.target.value)}
										placeholder="例如 my-relay 或 local-vllm"
									/>
								</label>
								<label className="form-field">
									<span>显示名称</span>
									<input
										id="customProviderName"
										className="input-control"
										value={customPvName}
										onChange={(e) => setCustomPvName(e.target.value)}
										placeholder="界面展示名称"
									/>
								</label>
							</div>
							<div style={{ display: "grid", gridTemplateColumns: "1fr 190px", gap: "8px" }}>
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
										<option value="openai-completions">OpenAI Completions</option>
										<option value="openai-responses">OpenAI Responses</option>
										<option value="anthropic-messages">Anthropic Messages</option>
										<option value="google-generative-ai">Google Gemini</option>
									</select>
								</label>
							</div>
							<label className="form-field">
								<span>API Key（本地服务可留空）</span>
								<input
									id="customProviderKey"
									type="password"
									className="input-control"
									value={customPvKey}
									onChange={(e) => setCustomPvKey(e.target.value)}
									placeholder="sk-..."
								/>
							</label>
							<label className="form-field">
								<span>自定义请求头（可选，每行一条 Key: Value）</span>
								<textarea
									id="customProviderHeaders"
									className="input-control"
									rows={2}
									value={customPvHeaders}
									onChange={(e) => setCustomPvHeaders(e.target.value)}
									placeholder="X-Custom-Header: value"
								/>
							</label>
							<div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
								<button type="button" className="btn-secondary" onClick={() => setAddingCustom(false)}>
									取消
								</button>
								<button type="submit" id="btnSaveCustomProvider" className="btn-primary">
									保存供应商
								</button>
							</div>
						</form>
					) : activeProvider ? (
						<>
							<form className="inspector-card" id="providerCredentialsCard" onSubmit={handleSaveProvider}>
								<div className="section-header">
									<div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
										<span>{activeProvider.displayName}</span>
										<code className="badge">{activeProvider.id}</code>
										<span className="badge">
											{activeProvider.group === "coding-plan"
												? "Coding Plan"
												: activeProvider.group === "custom"
													? "自定义"
													: activeProvider.authType === "none"
														? "本地免密"
														: "API"}
										</span>
									</div>
									<span className={`badge ${activeProvider.hasKey ? "ok" : ""}`}>
										{activeProvider.authType === "none"
											? activeProvider.isConfigured
												? "本地就绪"
												: "待启用"
											: activeProvider.hasKey
												? `已配置 (${activeProvider.maskedKey || "Key"})`
												: "未配置密钥"}
									</span>
								</div>

								{activeProvider.hint && (
									<div className="mono-sm" style={{ padding: "5px 8px", borderRadius: "6px", background: "var(--overlay-subtle)" }}>
										{activeProvider.hint}
									</div>
								)}

								<div style={{ display: "grid", gridTemplateColumns: "1fr 195px", gap: "8px" }}>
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
										<span>API 协议</span>
										<select
											id="pvApiSelect"
											className="select-control"
											value={pvApi}
											onChange={(e) => setPvApi(e.target.value as ProviderApiProtocol)}
										>
											<option value="openai-completions">OpenAI Completions</option>
											<option value="openai-responses">OpenAI Responses</option>
											<option value="anthropic-messages">Anthropic Messages</option>
											<option value="google-generative-ai">Google Gemini</option>
										</select>
									</label>
								</div>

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
									<span>API Key{activeProvider.authType === "none" ? "（当前为本地免密服务，可留空）" : ""}</span>
									<div className="pv-key-row">
										<input
											id="pvApiKeyInput"
											type={revealKey ? "text" : "password"}
											className="input-control"
											style={{ flex: 1 }}
											value={pvKey}
											onChange={(e) => setPvKey(e.target.value)}
											placeholder={
												activeProvider.hasKey
													? `${activeProvider.maskedKey || "********"}（留空则保持当前密钥）`
													: activeProvider.authType === "none"
														? "本地部署可留空"
														: "粘贴 API Key..."
											}
										/>
										<button
											type="button"
											id="btnRevealProviderKey"
											className="btn-secondary"
											onClick={handleToggleRevealKey}
											title={revealKey ? "隐藏密钥" : "显示当前密钥"}
										>
											{revealKey ? "隐藏" : "显示"}
										</button>
									</div>
								</label>

								<div>
									<button
										type="button"
										id="btnToggleCustomHeaders"
										className="btn-xs"
										onClick={() => setHeadersOpen((v) => !v)}
									>
										{headersOpen ? "收起自定义请求头" : "自定义请求头"}
										{Object.keys(parseHeadersText(headersText)).length > 0
											? ` (${Object.keys(parseHeadersText(headersText)).length})`
											: ""}
									</button>
									{headersOpen && (
										<div style={{ marginTop: "6px" }}>
											<textarea
												id="pvCustomHeadersInput"
												className="input-control"
												rows={2}
												value={headersText}
												onChange={(e) => setHeadersText(e.target.value)}
												placeholder="每行一条，例如：X-Custom-Header: value"
											/>
										</div>
									)}
								</div>

								{testResult && (
									<div
										id="providerTestBadge"
										className={`pv-test-result ${testResult.ok ? "ok" : "err"}`}
									>
										{testResult.ok
											? `连通成功 (HTTP ${testResult.status} | ${testResult.latencyMs}ms)`
											: `连接失败${testResult.status ? ` (HTTP ${testResult.status})` : ""}：${testResult.error || "未知错误"}`}
									</div>
								)}

								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
									<div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
										<button
											type="button"
											id="btnTestProvider"
											className="btn-secondary"
											disabled={testingPv || !pvBaseUrl.trim()}
											onClick={handleTestProvider}
										>
											{testingPv ? "探测中..." : "测试连通性"}
										</button>
										{(activeProvider.isCustom || activeProvider.isConfigured) && (
											<button
												type="button"
												id="btnDeleteProvider"
												className="btn-danger"
												onClick={async () => {
													const res = await api.deleteProvider(activeProvider.id);
													setProvidersAndModels(res.providers, res.models);
													showToast(`已移除配置：${activeProvider.displayName}`);
												}}
											>
												{activeProvider.isCustom ? "删除供应商" : "清除配置"}
											</button>
										)}
									</div>
									<button type="submit" id="btnSaveProvider" className="btn-primary" disabled={savingPv}>
										{savingPv ? "保存中..." : "保存配置"}
									</button>
								</div>
							</form>

							<div className="inspector-card" id="providerModelsCard">
								<div className="section-header" style={{ flexWrap: "wrap", gap: "6px" }}>
									<div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
										<span>可用模型列表</span>
										<span className="badge ok">
											已启用 {activeProvider.models.filter((m) => m.enabled).length} / {activeProvider.models.length}
										</span>
									</div>
									<div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
										<button
											type="button"
											id="btnFetchProviderModels"
											className="btn-secondary"
											disabled={fetchingModels}
											onClick={handleFetchModels}
										>
											{fetchingModels ? "拉取中..." : "拉取模型列表"}
										</button>
										<button
											type="button"
											id="btnToggleManualModel"
											className="btn-xs"
											onClick={() => setManualAddOpen((v) => !v)}
										>
											{manualAddOpen ? "收起手动添加" : "+ 手动添加模型"}
										</button>
									</div>
								</div>

								{fetchNote && (
									<div className="mono-sm" id="providerFetchNote">
										{fetchNote}
									</div>
								)}

								{manualAddOpen && (
									<form
										style={{
											display: "flex",
											flexDirection: "column",
											gap: "6px",
											padding: "8px",
											borderRadius: "6px",
											border: "1px solid var(--border)",
											background: "var(--overlay-subtle)",
										}}
										onSubmit={async (e) => {
											e.preventDefault();
											if (!newModelId.trim()) return;
											const res = await api.addProviderModel(activeProvider.id, {
												modelId: newModelId.trim(),
												displayName: newModelName.trim() || newModelId.trim(),
												contextWindow: Number(newModelCtx) || 128_000,
												maxTokens: Number(newModelMaxOut) || 8192,
												reasoning: newModelReasoning,
												vision: newModelVision,
												enabled: true,
											});
											setProvidersAndModels(res.providers, res.models);
											setNewModelId("");
											setNewModelName("");
											setNewModelReasoning(false);
											setNewModelVision(false);
											setManualAddOpen(false);
											showToast("已添加并启用模型");
										}}
									>
										<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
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
										<div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
											<input
												className="input-control"
												style={{ width: "110px" }}
												type="number"
												value={newModelCtx}
												onChange={(e) => setNewModelCtx(e.target.value)}
												placeholder="Context"
											/>
											<input
												className="input-control"
												style={{ width: "100px" }}
												type="number"
												value={newModelMaxOut}
												onChange={(e) => setNewModelMaxOut(e.target.value)}
												placeholder="Max Output"
											/>
											<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
												<input
													type="checkbox"
													checked={newModelReasoning}
													onChange={(e) => setNewModelReasoning(e.target.checked)}
												/>
												支持推理
											</label>
											<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
												<input
													type="checkbox"
													checked={newModelVision}
													onChange={(e) => setNewModelVision(e.target.checked)}
												/>
												支持视觉
											</label>
											<button type="submit" id="btnConfirmManualModel" className="btn-primary" style={{ marginLeft: "auto" }}>
												添加并启用
											</button>
										</div>
									</form>
								)}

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
									<div style={{ display: "flex", gap: "4px" }}>
										{([
											["all", "全部"],
											["enabled", "已启用"],
											["catalog", "推荐/已发现"],
										] as Array<[ModelFilterMode, string]>).map(([mode, label]) => (
											<button
												key={mode}
												type="button"
												className={`btn-xs toggle-pill${modelFilter === mode ? " on" : ""}`}
												onClick={() => setModelFilter(mode)}
											>
												{label}
											</button>
										))}
									</div>
								</div>

								<div style={{ display: "flex", flexDirection: "column", gap: "5px", maxHeight: "260px", overflowY: "auto" }}>
									{filteredModels.length === 0 ? (
										<div className="mono-sm" style={{ padding: "10px", textAlign: "center" }}>
											暂无匹配模型，可点击「拉取模型列表」或「+ 手动添加模型」。
										</div>
									) : (
										filteredModels.map((m) => (
											<div key={m.id} className="pv-model-wrap">
												<div className="pv-model-row">
													<div style={{ minWidth: 0, flex: 1 }}>
														<div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
															<strong style={{ fontSize: "12.5px" }}>{m.name}</strong>
															{m.reasoning && <span className="badge">推理</span>}
															{m.vision && <span className="badge">视觉</span>}
															<span className="badge">{formatTokenCount(m.contextWindow)}</span>
															{m.source === "discovered" && <span className="badge ok">已发现</span>}
															{m.source === "default" && <span className="badge">推荐</span>}
														</div>
														<div className="mono-sm" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
															{m.id}
														</div>
													</div>
													<div style={{ display: "flex", gap: "4px", alignItems: "center", flexShrink: 0 }}>
														<button
															type="button"
															className="btn-xs"
															onClick={() => startEditModel(m)}
														>
															{editingModelId === m.id ? "收起" : "编辑"}
														</button>
														<button
															type="button"
															data-model-toggle={`${activeProvider.id}::${m.id}`}
															className={`btn-xs toggle-pill${m.enabled ? " on" : ""}`}
															onClick={async () => {
																const res = await api.toggleModel(activeProvider.id, m.id, !m.enabled);
																setProvidersAndModels(res.providers, res.models);
															}}
														>
															{m.enabled ? "已启用" : "启用"}
														</button>
														{!m.inCatalog && (
															<button
																type="button"
																className="btn-xs"
																onClick={async () => {
																	const res = await api.deleteProviderModel(activeProvider.id, m.id);
																	setProvidersAndModels(res.providers, res.models);
																}}
															>
																删除
															</button>
														)}
													</div>
												</div>

												{editingModelId === m.id && (
													<div className="pv-model-editor">
														<div style={{ display: "grid", gridTemplateColumns: "1fr 95px 95px", gap: "6px" }}>
															<input
																className="input-control"
																value={editModelName}
																onChange={(e) => setEditModelName(e.target.value)}
																placeholder="显示名称"
															/>
															<input
																type="number"
																className="input-control"
																value={editModelCtx}
																onChange={(e) => setEditModelCtx(e.target.value)}
																title="Context Window"
															/>
															<input
																type="number"
																className="input-control"
																value={editModelMaxOut}
																onChange={(e) => setEditModelMaxOut(e.target.value)}
																title="Max Output Tokens"
															/>
														</div>
														<div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
															<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
																<input
																	type="checkbox"
																	checked={editModelReasoning}
																	onChange={(e) => setEditModelReasoning(e.target.checked)}
																/>
																支持深度推理
															</label>
															<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
																<input
																	type="checkbox"
																	checked={editModelVision}
																	onChange={(e) => setEditModelVision(e.target.checked)}
																/>
																支持图片视觉
															</label>
															<button
																type="button"
																className="btn-primary btn-xs"
																style={{ marginLeft: "auto" }}
																onClick={async () => {
																	const res = await api.updateProviderModel(activeProvider.id, m.id, {
																		displayName: editModelName.trim() || m.id,
																		contextWindow: Number(editModelCtx) || 128_000,
																		maxTokens: Number(editModelMaxOut) || 8192,
																		reasoning: editModelReasoning,
																		vision: editModelVision,
																	});
																	setProvidersAndModels(res.providers, res.models);
																	setEditingModelId(null);
																	showToast(`已更新模型参数：${m.id}`);
																}}
															>
																保存参数
															</button>
														</div>
													</div>
												)}
											</div>
										))
									)}
								</div>
							</div>
						</>
					) : null}
				</div>
			</div>
		</div>
	);
}
