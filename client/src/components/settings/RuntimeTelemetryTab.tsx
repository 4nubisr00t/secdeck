import { useCallback, useEffect, useState } from "react";
import {
	Activity,
	Cpu,
	Gauge,
	RefreshCw,
	Save,
	ShieldAlert,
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
	const models = useWorkbenchStore((s) => s.models);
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

	// Workspace budget circuit breaker
	const [maxTokensStr, setMaxTokensStr] = useState("");
	const [maxCostStr, setMaxCostStr] = useState("");
	const [savingBudget, setSavingBudget] = useState(false);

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

	const configuredProviders = Array.from(
		new Set([
			...models.filter((m) => m.hasAuth).map((m) => m.provider.toLowerCase()),
			...(data?.scheduler.providers.map((p) => p.provider.toLowerCase()) ?? []),
			...Object.keys(providerOverrides),
		]),
	).sort();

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
