import { useEffect, type CSSProperties } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";

const PANEL_TITLES = {
	activity: "活动与审计记录",
	workflows: "子代理与后台任务",
} as const;

const PANEL_TABS = [
	["workflows", "子代理运行"],
	["activity", "审计活动"],
] as const;

const sectionItemStyle: CSSProperties = {
	display: "flex",
	flexDirection: "column",
	gap: "8px",
	paddingBottom: "10px",
	borderBottom: "1px solid var(--border)",
};

const codePreviewStyle: CSSProperties = {
	margin: 0,
	maxHeight: "96px",
	overflow: "auto",
	padding: "8px 10px",
	borderRadius: "var(--radius-sm)",
	border: "1px solid var(--border)",
	background: "var(--code-bg)",
	color: "var(--text-secondary)",
	fontFamily: "var(--font-mono)",
	fontSize: "11px",
	lineHeight: 1.5,
	whiteSpace: "pre-wrap",
	wordBreak: "break-word",
};

const compactDangerStyle: CSSProperties = {
	height: "24px",
	padding: "0 8px",
	fontSize: "11px",
};

function itemStyle(isLast: boolean): CSSProperties {
	return isLast
		? { ...sectionItemStyle, borderBottom: "none", paddingBottom: 0 }
		: sectionItemStyle;
}

function runStatusPill(status: string): string {
	if (status === "completed" || status === "resolved") return "is-ok";
	if (status === "running") return "is-warn";
	if (status === "pending") return "";
	return "is-danger";
}

export function FloatingPanelHost() {
	const activePanel = useWorkbenchStore((s) => s.activePanel);
	const settingsOpen = useWorkbenchStore((s) => s.settingsOpen);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const auditLogs = useWorkbenchStore((s) => s.auditLogs);
	const workflows = useWorkbenchStore((s) => s.workflows);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const deferredTasks = useWorkbenchStore((s) => s.deferredTasks);

	const closePanel = useWorkbenchStore((s) => s.closePanel);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const setAuditLogs = useWorkbenchStore((s) => s.setAuditLogs);
	const setWorkflows = useWorkbenchStore((s) => s.setWorkflows);
	const setSubagents = useWorkbenchStore((s) => s.setSubagents);
	const setActiveSubagentRunId = useWorkbenchStore((s) => s.setActiveSubagentRunId);
	const showToast = useWorkbenchStore((s) => s.showToast);

	// Redirect legacy config floating panels directly into the single unified Settings -> Capabilities Center
	useEffect(() => {
		if (activePanel === "toolpacks") {
			closePanel();
			openSettings("assistants");
		} else if (activePanel === "mcp") {
			closePanel();
			openSettings("mcp");
		} else if (activePanel === "skills" || activePanel === "kb") {
			closePanel();
			openSettings("kb");
		}
	}, [activePanel, closePanel, openSettings]);

	useEffect(() => {
		if (!activePanel || settingsOpen) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") closePanel();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [activePanel, settingsOpen, closePanel]);

	if (activePanel !== "activity" && activePanel !== "workflows") {
		return null;
	}

	return (
		<div className="floating-panel" id="floatingPanel" data-panel={activePanel}>
			<div className="floating-panel-card" role="region" aria-label={PANEL_TITLES[activePanel]}>
				<div className="floating-panel-header">
					<h3 className="floating-panel-title">{PANEL_TITLES[activePanel]}</h3>
					<div className="settings-section-actions">
						{activePanel === "activity" && activeWsId && (
							<button
								type="button"
								className="btn-xs"
								onClick={() => api.listAuditLogs(activeWsId).then((r) => setAuditLogs(r.logs))}
							>
								刷新
							</button>
						)}
						<button
							type="button"
							id="btnCloseFloatingPanel"
							className="btn-ghost"
							style={{ height: "24px", padding: "0 8px", fontSize: "11px" }}
							title="关闭 (Esc)"
							aria-label="关闭面板"
							onClick={closePanel}
						>
							关闭
						</button>
					</div>
				</div>

				<div className="utility-drawer-tabs" role="tablist" aria-label="运行监控面板">
					{PANEL_TABS.map(([id, label]) => (
						<button
							key={id}
							type="button"
							role="tab"
							aria-selected={activePanel === id}
							className={`utility-drawer-tab${activePanel === id ? " active" : ""}`}
							onClick={() => {
								if (activePanel !== id) togglePanel(id);
							}}
						>
							{label}
						</button>
					))}
				</div>

				<div className="floating-panel-body">
					{activePanel === "activity" && (
						<div className="settings-section-card">
							<div className="settings-section-head">
								<span className="settings-section-title">执行与安全审计</span>
								<span className="ui-pill is-accent">{auditLogs.length} 条</span>
							</div>
							{auditLogs.length === 0 ? (
								<div className="settings-section-desc">当前工作区暂无工具执行或安全审计记录。</div>
							) : (
								<div className="settings-section-body">
									{auditLogs.slice(0, 80).map((log, idx, list) => (
										<div key={log.id} style={itemStyle(idx === list.length - 1)}>
											<div className="settings-section-head">
												<span className="settings-row-title">{log.tool_name}</span>
												<span
													className={`ui-pill ${log.decision === "blocked" || log.decision === "denied" ? "is-danger" : "is-ok"}`}
												>
													{log.decision === "blocked" ? "已拦截" : log.decision === "denied" ? "已拒绝" : "已放行"}
												</span>
											</div>
											<div className="mono-sm">
												{new Date(log.created_at).toLocaleTimeString()}
												{log.duration_ms != null ? ` | ${log.duration_ms}ms` : ""}
												{log.subagent_run_id ? ` | ${log.subagent_run_id}` : ""}
											</div>
											<pre className="mono-sm" style={codePreviewStyle}>{log.args_preview}</pre>
											{log.reason && <div className="settings-row-desc">{log.reason}</div>}
										</div>
									))}
								</div>
							)}
						</div>
					)}

					{activePanel === "workflows" && (
						<>
							<div className="settings-section-card">
								<div className="settings-section-head">
									<span className="settings-section-title">子代理与异步任务</span>
									<span className="ui-pill">{subagents.length} / {deferredTasks.length}</span>
								</div>
								{subagents.length === 0 && deferredTasks.length === 0 ? (
									<div className="settings-section-desc">当前会话暂无正在运行或历史子代理任务。</div>
								) : (
									<div className="settings-section-body">
										{subagents.map((run) => (
											<div key={run.id} style={sectionItemStyle}>
												<div className="settings-section-head">
													<span className="settings-row-title">{run.role}</span>
													<div className="settings-section-actions">
														<span className={`ui-pill ${runStatusPill(run.status)}`}>{run.status}</span>
														<button
															type="button"
															className="btn-xs"
															onClick={() => {
																closePanel();
																setActiveSubagentRunId(run.id);
															}}
														>
															查看窗口 →
														</button>
														{run.status === "running" && (
															<button
																type="button"
																className="btn-danger"
																style={compactDangerStyle}
																onClick={async () => {
																	try {
																		await api.abortSubagent(run.id);
																		if (activeSessionId) {
																			const r = await api.listSubagents(activeSessionId);
																			setSubagents(() => r.runs);
																		}
																		showToast(`已中止子代理：${run.role}`);
																	} catch (err) {
																		showToast(`中止失败：${err instanceof Error ? err.message : String(err)}`);
																	}
																}}
															>
																中止
															</button>
														)}
													</div>
												</div>
												<div className="settings-row-desc">{run.task.slice(0, 140)}</div>
												{run.error && (
													<div className="settings-row-desc" style={{ color: "var(--danger)" }}>{run.error}</div>
												)}
												{run.summary && (
													<div className="settings-row-desc">{run.summary.slice(0, 240)}</div>
												)}
											</div>
										))}
										{deferredTasks.length > 0 && (
											<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
												<div className="settings-row-desc" style={{ fontWeight: 600 }}>
													后台回调队列 ({deferredTasks.length})
												</div>
												{deferredTasks.slice(0, 12).map((dt) => (
													<div
														key={dt.id}
														className="mono-sm"
														style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}
													>
														<span>[{dt.kind}] {dt.label}</span>
														<span className={`ui-pill ${runStatusPill(dt.status)}`}>
															{dt.status}{dt.delivered ? " · 已唤醒" : ""}
														</span>
													</div>
												))}
											</div>
										)}
									</div>
								)}
							</div>

							{workflows.length > 0 && (
								<div className="settings-section-card">
									<div className="settings-section-head">
										<span className="settings-section-title">历史工作流记录</span>
										<span className="ui-pill">{workflows.length}</span>
									</div>
									<div className="settings-section-body">
										{workflows.map((wf, idx, list) => (
											<div key={wf.id} style={itemStyle(idx === list.length - 1)}>
												<div className="settings-section-head">
													<span className="settings-row-title">{wf.name}</span>
													<div className="settings-section-actions">
														<span className={`ui-pill ${runStatusPill(wf.status)}`}>{wf.status}</span>
														{wf.status === "running" && (
															<button
																type="button"
																className="btn-danger"
																style={compactDangerStyle}
																onClick={async () => {
																	try {
																		await api.abortWorkflow(wf.id);
																		if (activeWsId) {
																			const r = await api.listWorkflows(activeWsId);
																			setWorkflows(() => r.runs);
																		}
																		showToast(`已中止：${wf.name}`);
																	} catch (err) {
																		showToast(`中止失败：${err instanceof Error ? err.message : String(err)}`);
																	}
																}}
															>
																中止
															</button>
														)}
													</div>
												</div>
												{wf.error && (
													<div className="settings-row-desc" style={{ color: "var(--danger)" }}>{wf.error}</div>
												)}
											</div>
										))}
									</div>
								</div>
							)}
						</>
					)}
				</div>
			</div>
		</div>
	);
}
