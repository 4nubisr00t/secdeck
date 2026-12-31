import { useCallback, useEffect, useState } from "react";
import {
	Activity,
	Cpu,
	Gauge,
	GitBranch,
	RefreshCw,
	Save,
	ShieldAlert,
	Terminal,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";

type SchedulerData = Awaited<ReturnType<typeof api.getRuntimeScheduler>>;
type TraceItem = Awaited<ReturnType<typeof api.listWorkspaceTraces>>["traces"][number];

function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "0ms";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function RuntimeTelemetryTab() {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const models = useWorkbenchStore((s) => s.models);
	const modelRouting = useWorkbenchStore((s) => s.modelRouting);
	const setModelRouting = useWorkbenchStore((s) => s.setModelRouting);
	const setOpsGraph = useWorkbenchStore((s) => s.setOpsGraph);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [data, setData] = useState<SchedulerData | null>(null);
	const [traces, setTraces] = useState<TraceItem[]>([]);
	const [loading, setLoading] = useState(false);

	// Editable scheduler caps (global + default per-provider + per-provider overrides)
	const [globalLimit, setGlobalLimit] = useState(12);
	const [providerLimit, setProviderLimit] = useState(5);
	const [wsLimit, setWsLimit] = useState(8);
	const [providerOverrides, setProviderOverrides] = useState<Record<string, number>>({});
	const [savingSched, setSavingSched] = useState(false);

	// 3-tier heterogeneous model routing + multi-provider overflow fallback pools
	const [reasoningModel, setReasoningModel] = useState(modelRouting.reasoningModel || "");
	const [fastModel, setFastModel] = useState(modelRouting.fastModel || "");
	const [criticModel, setCriticModel] = useState(modelRouting.criticModel || "");
	const [reasoningFallbacks, setReasoningFallbacks] = useState<string[]>(modelRouting.reasoningFallbacks || []);
	const [fastFallbacks, setFastFallbacks] = useState<string[]>(modelRouting.fastFallbacks || []);
	const [criticFallbacks, setCriticFallbacks] = useState<string[]>(modelRouting.criticFallbacks || []);
	const [savingRouting, setSavingRouting] = useState(false);

	// Workspace budget circuit breaker
	const [maxTokensStr, setMaxTokensStr] = useState("");
	const [maxCostStr, setMaxCostStr] = useState("");
	const [savingBudget, setSavingBudget] = useState(false);

	// Deterministic CLI output parser
	const [cliToolHint, setCliToolHint] = useState("auto");
	const [cliRawOutput, setCliRawOutput] = useState("");
	const [ingesting, setIngesting] = useState(false);

	useEffect(() => {
		setReasoningModel(modelRouting.reasoningModel || "");
		setFastModel(modelRouting.fastModel || "");
		setCriticModel(modelRouting.criticModel || "");
		setReasoningFallbacks(Array.isArray(modelRouting.reasoningFallbacks) ? modelRouting.reasoningFallbacks : []);
		setFastFallbacks(Array.isArray(modelRouting.fastFallbacks) ? modelRouting.fastFallbacks : []);
		setCriticFallbacks(Array.isArray(modelRouting.criticFallbacks) ? modelRouting.criticFallbacks : []);
	}, [
		modelRouting.reasoningModel,
		modelRouting.fastModel,
		modelRouting.criticModel,
		modelRouting.reasoningFallbacks,
		modelRouting.fastFallbacks,
		modelRouting.criticFallbacks,
	]);

	const refresh = useCallback(async () => {
		setLoading(true);
		try {
			const [schedRes, tracesRes] = await Promise.all([
				api.getRuntimeScheduler(),
				activeWsId ? api.listWorkspaceTraces(activeWsId, 20).catch(() => ({ traces: [] })) : Promise.resolve({ traces: [] }),
			]);
			setData(schedRes);
			setTraces(tracesRes.traces);
			setGlobalLimit(schedRes.scheduler.globalLimit);
			setProviderLimit(schedRes.scheduler.defaultPerProviderLimit);
			setWsLimit(schedRes.scheduler.maxPerWorkspaceLimit);
			const nextOverrides: Record<string, number> = {};
			for (const p of schedRes.scheduler.providers) {
				nextOverrides[p.provider] = p.limit;
			}
			setProviderOverrides(nextOverrides);
			if (activeWsId) {
				const wsBudget = schedRes.scheduler.workspaces[activeWsId]?.budget;
				setMaxTokensStr(wsBudget?.maxTokens ? String(wsBudget.maxTokens) : "");
				setMaxCostStr(wsBudget?.maxCostUsd ? String(wsBudget.maxCostUsd) : "");
			}
		} catch (err) {
			showToast(`刷新运行时状态失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setLoading(false);
		}
	}, [activeWsId, showToast]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const wsStats = activeWsId ? data?.scheduler.workspaces[activeWsId] : undefined;
	const activePct =
		data && data.scheduler.globalLimit > 0
			? Math.min(100, Math.round((data.scheduler.globalActive / data.scheduler.globalLimit) * 100))
			: 0;
	const avgCacheHit =
		traces.length > 0
			? Math.round((traces.reduce((acc, t) => acc + t.cacheHitRatio, 0) / traces.length) * 100)
			: 0;

	async function handleSaveScheduler() {
		setSavingSched(true);
		try {
			await api.updateSchedulerConfig({
				maxGlobalConcurrent: globalLimit,
				defaultPerProviderConcurrent: providerLimit,
				maxPerWorkspaceConcurrent: wsLimit,
				providerLimits: providerOverrides,
			});
			await refresh();
			showToast("并发调度上限与单供应商限额已持久化生效");
		} catch (err) {
			showToast(`保存调度配置失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSavingSched(false);
		}
	}

	async function handleSaveRouting() {
		setSavingRouting(true);
		try {
			const res = await api.saveModelRouting({
				reasoningModel,
				fastModel,
				criticModel,
				reasoningFallbacks,
				fastFallbacks,
				criticFallbacks,
			});
			setModelRouting(res.modelRouting);
			showToast("三档异构模型路由与备选溢出池已保存");
		} catch (err) {
			showToast(`保存模型路由失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSavingRouting(false);
		}
	}

	const configuredProviders = Array.from(
		new Set([
			...models.filter((m) => m.hasAuth).map((m) => m.provider.toLowerCase()),
			...(data?.scheduler.providers.map((p) => p.provider.toLowerCase()) ?? []),
			...Object.keys(providerOverrides),
		]),
	).sort();

	function addFallback(
		current: string[],
		setter: (next: string[]) => void,
		primary: string,
		value: string,
	) {
		const trimmed = value.trim();
		if (!trimmed || trimmed === primary || current.includes(trimmed) || current.length >= 4) return;
		setter([...current, trimmed]);
	}

	function removeFallback(current: string[], setter: (next: string[]) => void, value: string) {
		setter(current.filter((item) => item !== value));
	}

	async function handleSaveBudget() {
		if (!activeWsId) return;
		setSavingBudget(true);
		try {
			const parsedTokens = maxTokensStr.trim() ? Number(maxTokensStr.trim()) : null;
			const parsedCost = maxCostStr.trim() ? Number(maxCostStr.trim()) : null;
			await api.setWorkspaceBudget(activeWsId, {
				maxTokens: parsedTokens && Number.isFinite(parsedTokens) ? parsedTokens : null,
				maxCostUsd: parsedCost && Number.isFinite(parsedCost) ? parsedCost : null,
			});
			await refresh();
			showToast("工作区预算熔断阈值已更新");
		} catch (err) {
			showToast(`保存预算失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSavingBudget(false);
		}
	}

	async function handleIngestOutput() {
		if (!activeWsId || !cliRawOutput.trim()) return;
		setIngesting(true);
		try {
			const res = await api.ingestCliOutput(activeWsId, {
				toolHint: cliToolHint === "auto" ? undefined : cliToolHint,
				stdout: cliRawOutput,
				sessionId: activeSessionId,
			});
			if (res.graph) setOpsGraph(res.graph);
			if (res.summary.nodesUpserted === 0) {
				showToast("未识别到 checksec / nmap / httpx / nuclei 结构化输出");
			} else {
				showToast(
					`[${res.summary.parser}] 自动入图 ${res.summary.nodesUpserted} 个节点、${res.summary.frontierUpserted} 条前沿覆盖`,
				);
				setCliRawOutput("");
			}
		} catch (err) {
			showToast(`解析入图失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setIngesting(false);
		}
	}

	const modelOptions = models.map((m) => ({
		value: `${m.provider}::${m.id}`,
		label: `${m.provider} / ${m.name || m.id}${m.hasAuth ? "" : " (未鉴权)"}`,
	}));

	return (
		<div id="runtimeTelemetryPanel" style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
			{/* ── 1. Live Concurrency & Scheduler Telemetry ── */}
			<section className="settings-section-card">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<span className="settings-section-icon">
							<Cpu size={14} strokeWidth={1.65} aria-hidden="true" />
						</span>
						<span>并发调度器与内核遥测</span>
					</div>
					<div className="settings-section-actions">
						<span className="badge ok">
							Engine: {data?.engine.id || "pi-sdk"}
						</span>
						<button type="button" className="btn-xs" onClick={() => void refresh()} disabled={loading}>
							<RefreshCw size={12} strokeWidth={1.65} aria-hidden="true" />
							{loading ? "刷新中" : "刷新"}
						</button>
					</div>
				</div>

				<div className="rt-kpi-grid">
					<div className="rt-kpi-box">
						<span className="rt-kpi-label">全局并发槽位</span>
						<span className="rt-kpi-value">
							{data ? `${data.scheduler.globalActive} / ${data.scheduler.globalLimit}` : "0 / 8"}
						</span>
						<div className="rt-bar-track">
							<div className="rt-bar-fill" style={{ width: `${activePct}%` }} />
						</div>
					</div>
					<div className="rt-kpi-box">
						<span className="rt-kpi-label">排队等待任务</span>
						<span className="rt-kpi-value">{data?.scheduler.queuedCount ?? 0}</span>
						<span className="rt-kpi-sub">独立浏览器槽位：{data?.activeBrowsers.length ?? 0}</span>
					</div>
					<div className="rt-kpi-box">
						<span className="rt-kpi-label">当前工作区消耗</span>
						<span className="rt-kpi-value">
							{wsStats ? `${Math.round(wsStats.usage.totalTokens / 1000)}k` : "0k"}
						</span>
						<span className="rt-kpi-sub">
							USD ${wsStats ? wsStats.usage.totalCostUsd.toFixed(4) : "0.0000"} · 完成 {wsStats?.usage.completedRuns ?? 0}
						</span>
					</div>
					<div className="rt-kpi-box">
						<span className="rt-kpi-label">平均 Prompt Cache 命中</span>
						<span className="rt-kpi-value" style={{ color: avgCacheHit >= 50 ? "var(--accent)" : undefined }}>
							{traces.length > 0 ? `${avgCacheHit}%` : "--"}
						</span>
						<span className="rt-kpi-sub">基于最近 {traces.length} 条执行 Trace</span>
					</div>
				</div>

				{data && data.scheduler.providers.length > 0 && (
					<div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
						{data.scheduler.providers.map((p) => (
							<span
								key={p.provider}
								className={`badge ${p.cooldownRemainingMs > 0 ? "warn" : p.active > 0 ? "ok" : ""}`}
							>
								{p.provider}: {p.active}/{p.limit}
								{p.queued > 0 ? ` · 排队 ${p.queued}` : ""}
								{p.cooldownRemainingMs > 0 ? ` · 429冷却 ${Math.ceil(p.cooldownRemainingMs / 1000)}s` : ""}
							</span>
						))}
					</div>
				)}

				<div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "10px" }}>
					<label className="form-field">
						<span>全局并发上限 (1-32)</span>
						<input
							type="number"
							min={1}
							max={32}
							className="input-control tabular-nums"
							value={globalLimit}
							onChange={(e) => setGlobalLimit(Number(e.target.value) || 12)}
						/>
					</label>
					<label className="form-field">
						<span>单供应商默认并发 (1-16)</span>
						<input
							type="number"
							min={1}
							max={16}
							className="input-control tabular-nums"
							value={providerLimit}
							onChange={(e) => setProviderLimit(Number(e.target.value) || 5)}
						/>
					</label>
					<label className="form-field">
						<span>单工作区公平上限 (1-32)</span>
						<input
							type="number"
							min={1}
							max={32}
							className="input-control tabular-nums"
							value={wsLimit}
							onChange={(e) => setWsLimit(Number(e.target.value) || 8)}
						/>
					</label>
				</div>

				{configuredProviders.length > 0 && (
					<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
						<span className="mono-sm" style={{ color: "var(--text-muted)" }}>
							按供应商独立并发上限（主渠道满载或 429 冷却时自动触发下方备选池溢出）
						</span>
						<div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: "8px" }}>
							{configuredProviders.map((prov) => (
								<label
									key={prov}
									style={{
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										gap: "8px",
										padding: "5px 8px",
										borderRadius: "6px",
										border: "1px solid var(--border)",
										background: "var(--bg-inset)",
										fontSize: "11.5px",
									}}
								>
									<span className="mono-sm" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
										{prov}
									</span>
									<input
										type="number"
										min={1}
										max={16}
										aria-label={`${prov} 并发上限`}
										className="input-control tabular-nums"
										style={{ width: 58, height: 24, padding: "0 6px", fontSize: 11.5 }}
										value={providerOverrides[prov] ?? providerLimit}
										onChange={(e) => {
											const val = Math.max(1, Math.min(16, Number(e.target.value) || providerLimit));
											setProviderOverrides((prev) => ({ ...prev, [prov]: val }));
										}}
									/>
								</label>
							))}
						</div>
					</div>
				)}
				<div style={{ display: "flex", justifyContent: "flex-end" }}>
					<button type="button" className="btn-primary btn-xs" onClick={() => void handleSaveScheduler()} disabled={savingSched}>
						<Save size={12} strokeWidth={1.65} aria-hidden="true" />
						{savingSched ? "保存中..." : "应用调度上限"}
					</button>
				</div>
			</section>

			{/* ── 2. 3-Tier Heterogeneous Model Routing (Reasoning / Fast / Critic) ── */}
			<section className="settings-section-card">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<span className="settings-section-icon">
							<GitBranch size={14} strokeWidth={1.65} aria-hidden="true" />
						</span>
						<span>三档异构模型路由（对齐 3 正交子代理模式）</span>
					</div>
					<button type="button" className="btn-primary btn-xs" onClick={() => void handleSaveRouting()} disabled={savingRouting}>
						<Save size={12} strokeWidth={1.65} aria-hidden="true" />
						{savingRouting ? "保存中..." : "保存路由"}
					</button>
				</div>

				<div className="rt-tier-grid">
					<div className="rt-tier-card">
						<div className="rt-tier-title">
							<span>深挖利用 (Worker)</span>
							<span className="rt-tier-badge">reasoning</span>
						</div>
						<span className="settings-row-desc">隔离 scratch + 浏览器上下文，负责复杂逆向、Pwn 与 PoC 开发。</span>
						<select className="select-control" value={reasoningModel} onChange={(e) => setReasoningModel(e.target.value)}>
							<option value="">沿用工作区默认模型</option>
							{modelOptions.map((opt) => (
								<option key={`r-${opt.value}`} value={opt.value}>{opt.label}</option>
							))}
						</select>
						<div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 4 }}>
							<span className="mono-sm" style={{ color: "var(--text-muted)", fontSize: 10.5 }}>
								备选溢出池（429/满载自动切备，最多 4 个）
							</span>
							{reasoningFallbacks.length > 0 && (
								<div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
									{reasoningFallbacks.map((fb, idx) => (
										<span key={`rfb-${fb}`} className="badge" style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10.5 }}>
											<span>#{idx + 1} {fb.replace("::", "/")}</span>
											<button
												type="button"
												aria-label={`移除备选 ${fb}`}
												style={{ border: "none", background: "transparent", color: "inherit", cursor: "pointer", padding: 0, lineHeight: 1 }}
												onClick={() => removeFallback(reasoningFallbacks, setReasoningFallbacks, fb)}
											>
												×
											</button>
										</span>
									))}
								</div>
							)}
							<select
								className="select-control"
								aria-label="添加深挖备选溢出通道"
								style={{ height: 26, fontSize: 11 }}
								value=""
								onChange={(e) => addFallback(reasoningFallbacks, setReasoningFallbacks, reasoningModel, e.target.value)}
							>
								<option value="">+ 添加备选溢出模型…</option>
								{modelOptions
									.filter((opt) => opt.value !== reasoningModel && !reasoningFallbacks.includes(opt.value))
									.map((opt) => (
										<option key={`rfb-opt-${opt.value}`} value={opt.value}>{opt.label}</option>
									))}
							</select>
						</div>
					</div>

					<div className="rt-tier-card">
						<div className="rt-tier-title">
							<span>只读探索 (Explore)</span>
							<span className="rt-tier-badge">fast</span>
						</div>
						<span className="settings-row-desc">硬只读低延迟模型，负责源码遍历、资产测绘与静态初筛。</span>
						<select className="select-control" value={fastModel} onChange={(e) => setFastModel(e.target.value)}>
							<option value="">沿用工作区默认模型</option>
							{modelOptions.map((opt) => (
								<option key={`f-${opt.value}`} value={opt.value}>{opt.label}</option>
							))}
						</select>
						<div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 4 }}>
							<span className="mono-sm" style={{ color: "var(--text-muted)", fontSize: 10.5 }}>
								备选溢出池（429/满载自动切备）
							</span>
							{fastFallbacks.length > 0 && (
								<div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
									{fastFallbacks.map((fb, idx) => (
										<span key={`ffb-${fb}`} className="badge" style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10.5 }}>
											<span>#{idx + 1} {fb.replace("::", "/")}</span>
											<button
												type="button"
												aria-label={`移除备选 ${fb}`}
												style={{ border: "none", background: "transparent", color: "inherit", cursor: "pointer", padding: 0, lineHeight: 1 }}
												onClick={() => removeFallback(fastFallbacks, setFastFallbacks, fb)}
											>
												×
											</button>
										</span>
									))}
								</div>
							)}
							<select
								className="select-control"
								aria-label="添加探索备选溢出通道"
								style={{ height: 26, fontSize: 11 }}
								value=""
								onChange={(e) => addFallback(fastFallbacks, setFastFallbacks, fastModel, e.target.value)}
							>
								<option value="">+ 添加备选溢出模型…</option>
								{modelOptions
									.filter((opt) => opt.value !== fastModel && !fastFallbacks.includes(opt.value))
									.map((opt) => (
										<option key={`ffb-opt-${opt.value}`} value={opt.value}>{opt.label}</option>
									))}
							</select>
						</div>
					</div>

					<div className="rt-tier-card is-critic">
						<div className="rt-tier-title">
							<span>独立复核官 (Verify)</span>
							<span className="rt-tier-badge">critic · 异构</span>
						</div>
						<span className="settings-row-desc">建议选与主推理不同的模型家族，专门独立证伪并拦截幻觉。</span>
						<select className="select-control" value={criticModel} onChange={(e) => setCriticModel(e.target.value)}>
							<option value="">自动异构回退（优先不同供应商）</option>
							{modelOptions.map((opt) => (
								<option key={`c-${opt.value}`} value={opt.value}>{opt.label}</option>
							))}
						</select>
						<div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 4 }}>
							<span className="mono-sm" style={{ color: "var(--text-muted)", fontSize: 10.5 }}>
								备选溢出池（429/满载自动切备）
							</span>
							{criticFallbacks.length > 0 && (
								<div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
									{criticFallbacks.map((fb, idx) => (
										<span key={`cfb-${fb}`} className="badge" style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10.5 }}>
											<span>#{idx + 1} {fb.replace("::", "/")}</span>
											<button
												type="button"
												aria-label={`移除备选 ${fb}`}
												style={{ border: "none", background: "transparent", color: "inherit", cursor: "pointer", padding: 0, lineHeight: 1 }}
												onClick={() => removeFallback(criticFallbacks, setCriticFallbacks, fb)}
											>
												×
											</button>
										</span>
									))}
								</div>
							)}
							<select
								className="select-control"
								aria-label="添加复核备选溢出通道"
								style={{ height: 26, fontSize: 11 }}
								value=""
								onChange={(e) => addFallback(criticFallbacks, setCriticFallbacks, criticModel, e.target.value)}
							>
								<option value="">+ 添加备选溢出模型…</option>
								{modelOptions
									.filter((opt) => opt.value !== criticModel && !criticFallbacks.includes(opt.value))
									.map((opt) => (
										<option key={`cfb-opt-${opt.value}`} value={opt.value}>{opt.label}</option>
									))}
							</select>
						</div>
					</div>
				</div>
			</section>

			{/* ── 3. Per-Workspace Budget Guard ── */}
			<section className="settings-section-card">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<span className="settings-section-icon">
							<Gauge size={14} strokeWidth={1.65} aria-hidden="true" />
						</span>
						<span>当前工作区预算熔断</span>
					</div>
					<button
						type="button"
						className="btn-xs"
						onClick={() => void handleSaveBudget()}
						disabled={!activeWsId || savingBudget}
					>
						<Save size={12} strokeWidth={1.65} aria-hidden="true" />
						{savingBudget ? "保存中..." : "更新熔断上限"}
					</button>
				</div>
				<div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "10px" }}>
					<label className="form-field">
						<span>Token 硬上限（留空不限）</span>
						<input
							type="number"
							min={1000}
							step={10000}
							className="input-control tabular-nums"
							placeholder="例如：500000"
							value={maxTokensStr}
							onChange={(e) => setMaxTokensStr(e.target.value)}
						/>
					</label>
					<label className="form-field">
						<span>成本硬上限 USD（留空不限）</span>
						<input
							type="number"
							min={0.05}
							step={0.5}
							className="input-control tabular-nums"
							placeholder="例如：5.00"
							value={maxCostStr}
							onChange={(e) => setMaxCostStr(e.target.value)}
						/>
					</label>
				</div>
			</section>

			{/* ── 4. Deterministic CLI Output Quick-Ingest ── */}
			<section className="settings-section-card">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<span className="settings-section-icon">
							<Terminal size={14} strokeWidth={1.65} aria-hidden="true" />
						</span>
						<span>确定性安全工具输出解析入图（代码驱动）</span>
					</div>
					<div className="settings-section-actions">
						<select
							className="select-control"
							style={{ height: 26, fontSize: 11 }}
							value={cliToolHint}
							onChange={(e) => setCliToolHint(e.target.value)}
						>
							<option value="auto">自动识别 (checksec / nmap / nuclei)</option>
							<option value="checksec">checksec 保护矩阵</option>
							<option value="nmap">nmap 端口服务</option>
							<option value="httpx">httpx 存活资产</option>
							<option value="nuclei">nuclei 线索信号</option>
						</select>
						<button
							type="button"
							className="btn-primary btn-xs"
							onClick={() => void handleIngestOutput()}
							disabled={!activeWsId || !cliRawOutput.trim() || ingesting}
						>
							{ingesting ? "解析中..." : "代码解析并入图"}
						</button>
					</div>
				</div>
				<textarea
					className="input-control"
					rows={4}
					style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, resize: "vertical" }}
					placeholder="粘贴 nmap / checksec / httpx / nuclei 原始输出，无需消耗 LLM Token，直接确定性写入画布节点与覆盖面矩阵..."
					value={cliRawOutput}
					onChange={(e) => setCliRawOutput(e.target.value)}
				/>
			</section>

			{/* ── 5. Run Traces & Prompt Cache Telemetry ── */}
			<section className="settings-section-card">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<span className="settings-section-icon">
							<Activity size={14} strokeWidth={1.65} aria-hidden="true" />
						</span>
						<span>子代理执行 Trace 与评测遥测</span>
					</div>
					<span className="mono-sm">最近 {traces.length} 条记录</span>
				</div>

				{traces.length === 0 ? (
					<div className="mono-sm" style={{ padding: "10px 0", color: "var(--text-muted)" }}>
						暂无子代理运行 Trace。派发一次子代理任务后，这里将自动统计工具错误率、证据门禁拦截数与 Prompt Cache 命中率。
					</div>
				) : (
					<div style={{ overflowX: "auto" }}>
						<table className="rt-trace-table">
							<thead>
								<tr>
									<th>Run ID</th>
									<th>耗时</th>
									<th>工具调用</th>
									<th>错误率</th>
									<th>证据门禁拦截</th>
									<th>自动入图</th>
									<th>Cache 命中</th>
								</tr>
							</thead>
							<tbody>
								{traces.map((t) => {
									const hitPct = Math.round(t.cacheHitRatio * 100);
									const pillCls = hitPct >= 60 ? "is-high" : hitPct >= 25 ? "is-mid" : "is-low";
									return (
										<tr key={t.runId}>
											<td style={{ color: "var(--text)" }}>{t.runId}</td>
											<td>{formatDuration(t.durationMs)}</td>
											<td>{t.totalToolCalls}</td>
											<td style={{ color: t.toolErrors > 0 ? "var(--danger)" : undefined }}>
												{Math.round(t.toolErrorRate * 100)}% ({t.toolErrors})
											</td>
											<td>
												{t.evidenceGateBlocks > 0 ? (
													<span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--amber)" }}>
														<ShieldAlert size={11} aria-hidden="true" />
														{t.evidenceGateBlocks}
													</span>
												) : (
													"0"
												)}
											</td>
											<td>{t.autoIngestedNodes}</td>
											<td>
												<span className={`rt-cache-pill ${pillCls}`}>{hitPct}%</span>
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
				)}
			</section>
		</div>
	);
}
