import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";

const PANEL_TITLES = {
	activity: "活动与审计记录",
	workflows: "工作流与子代理运行",
	toolpacks: "能力包中心 (Toolpacks)",
	skills: "技能与扩展包",
	mcp: "MCP 服务（运行时）",
	kb: "工作区知识库",
} as const;

export function FloatingPanelHost() {
	const activePanel = useWorkbenchStore((s) => s.activePanel);
	const settingsOpen = useWorkbenchStore((s) => s.settingsOpen);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const auditLogs = useWorkbenchStore((s) => s.auditLogs);
	const workflows = useWorkbenchStore((s) => s.workflows);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const deferredTasks = useWorkbenchStore((s) => s.deferredTasks);
	const skills = useWorkbenchStore((s) => s.skills);
	const skillBundles = useWorkbenchStore((s) => s.skillBundles);
	const skillSources = useWorkbenchStore((s) => s.skillSources);
	const mcpServers = useWorkbenchStore((s) => s.mcpServers);
	const kbSources = useWorkbenchStore((s) => s.kbSources);
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);

	const closePanel = useWorkbenchStore((s) => s.closePanel);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const setAuditLogs = useWorkbenchStore((s) => s.setAuditLogs);
	const setWorkflows = useWorkbenchStore((s) => s.setWorkflows);
	const setSubagents = useWorkbenchStore((s) => s.setSubagents);
	const setMcpServers = useWorkbenchStore((s) => s.setMcpServers);
	const setSkillBundlePayload = useWorkbenchStore((s) => s.setSkillBundlePayload);
	const refreshSkills = useWorkbenchStore((s) => s.refreshSkills);
	const setKbSources = useWorkbenchStore((s) => s.setKbSources);
	const setToolpacks = useWorkbenchStore((s) => s.setToolpacks);
	const refreshToolpacks = useWorkbenchStore((s) => s.refreshToolpacks);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [skillQuery, setSkillQuery] = useState("");
	const [expandedBundles, setExpandedBundles] = useState<Record<string, boolean>>({
		"pentest-core": true,
		"oh-core-skills": true,
	});
	const [importOpen, setImportOpen] = useState(false);
	const [importPath, setImportPath] = useState("");
	const [importBundle, setImportBundle] = useState("custom-imported");
	const [importMode, setImportMode] = useState<"reference" | "copy">("reference");
	const [importBusy, setImportBusy] = useState(false);

	const [kbQuery, setKbQuery] = useState("");
	const [kbHits, setKbHits] = useState<Array<{
		sourceId: string;
		sourceName: string;
		relPath: string;
		title: string;
		tags: string[];
		score: number;
		snippet: string;
	}>>([]);
	const [kbSearching, setKbSearching] = useState(false);
	const [kbPreview, setKbPreview] = useState<{
		sourceName: string;
		relPath: string;
		content: string;
		totalLines: number;
	} | null>(null);

	const [packDrafts, setPackDrafts] = useState<Record<string, Record<string, unknown>>>({});
	const [packBusyId, setPackBusyId] = useState<string | null>(null);

	useEffect(() => {
		const next: Record<string, Record<string, unknown>> = {};
		for (const tp of toolpacks) {
			next[tp.id] = { ...(tp.config || {}) };
		}
		setPackDrafts(next);
	}, [toolpacks]);

	useEffect(() => {
		if (!activePanel || settingsOpen) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				closePanel();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [activePanel, settingsOpen, closePanel]);

	const filteredSkills = useMemo(() => {
		const q = skillQuery.trim().toLowerCase();
		if (!q) return skills;
		return skills.filter(
			(s) =>
				s.name.toLowerCase().includes(q) ||
				s.description.toLowerCase().includes(q) ||
				(s.sourceLabel || s.source || "").toLowerCase().includes(q),
		);
	}, [skills, skillQuery]);

	const skillsByBundle = useMemo(() => {
		const map = new Map<string, typeof filteredSkills>();
		for (const skill of filteredSkills) {
			const bid = skill.bundleId || "default";
			const arr = map.get(bid) || [];
			arr.push(skill);
			map.set(bid, arr);
		}
		return map;
	}, [filteredSkills]);

	if (!activePanel) return null;

	const enabledSkillsCount = skills.filter((s) => s.enabled !== false).length;
	const enabledKbCount = kbSources.filter((k) => k.enabled === 1).length;

	async function handleImportPath(e: FormEvent) {
		e.preventDefault();
		if (!importPath.trim()) return;
		setImportBusy(true);
		try {
			await api.importSkillPath({
				workspaceId: activeWsId || undefined,
				rootPath: importPath.trim(),
				bundleName: importBundle.trim() || "custom-imported",
				mode: importMode,
				defaultEnabled: true,
			});
			await refreshSkills();
			setImportPath("");
			setImportOpen(false);
			showToast("技能目录已导入");
		} catch (err) {
			showToast(err instanceof Error ? err.message : "技能目录导入失败");
		} finally {
			setImportBusy(false);
		}
	}

	async function handleImportArchive(e: ChangeEvent<HTMLInputElement>) {
		const file = e.target.files?.[0];
		e.target.value = "";
		if (!file) return;
		setImportBusy(true);
		try {
			const buf = await file.arrayBuffer();
			const bytes = new Uint8Array(buf);
			let binary = "";
			const chunk = 0x8000;
			for (let i = 0; i < bytes.length; i += chunk) {
				binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
			}
			const base64Data = btoa(binary);
			await api.importSkillArchive({
				workspaceId: activeWsId || undefined,
				filename: file.name,
				base64Data,
				bundleName: importBundle.trim() || file.name.replace(/\.(zip|skill)$/i, ""),
				defaultEnabled: true,
			});
			await refreshSkills();
			setImportOpen(false);
			showToast(`已导入扩展包：${file.name}`);
		} catch (err) {
			showToast(err instanceof Error ? err.message : "压缩包导入失败");
		} finally {
			setImportBusy(false);
		}
	}

	async function handleKbSearch(e?: FormEvent) {
		if (e) e.preventDefault();
		if (!activeWsId) return;
		setKbSearching(true);
		try {
			const res = await api.searchKb(activeWsId, kbQuery.trim());
			setKbHits(res.hits);
			setKbPreview(null);
		} catch (err) {
			showToast(err instanceof Error ? err.message : "知识库检索失败");
		} finally {
			setKbSearching(false);
		}
	}

	return (
		<div className="floating-panel" id="floatingPanel" data-panel={activePanel}>
			<div className="floating-panel-card" role="region" aria-label={PANEL_TITLES[activePanel]}>
				<div className="floating-panel-header">
					<h3 className="floating-panel-title">{PANEL_TITLES[activePanel]}</h3>
					<div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
						{activePanel === "activity" && activeWsId && (
							<button
								type="button"
								className="btn-xs"
								onClick={() => api.listAuditLogs(activeWsId).then((r) => setAuditLogs(r.logs))}
							>
								刷新
							</button>
						)}
						{activePanel === "skills" && (
							<>
								<button
									type="button"
									id="btnToggleSkillImport"
									className={`btn-xs${importOpen ? " active" : ""}`}
									onClick={() => setImportOpen((v) => !v)}
								>
									{importOpen ? "收起导入" : "+ 导入"}
								</button>
								<button
									type="button"
									id="btnRefreshSkills"
									className="btn-xs"
									onClick={() => refreshSkills()}
								>
									刷新
								</button>
							</>
						)}
						{activePanel === "mcp" && (
							<button
								type="button"
								className="btn-xs"
								onClick={() => openSettings("mcp")}
							>
								在设置中配置
							</button>
						)}
						{activePanel === "kb" && (
							<button
								type="button"
								className="btn-xs"
								onClick={() => openSettings("kb")}
							>
								在设置中配置
							</button>
						)}
						{activePanel === "toolpacks" && (
							<button
								type="button"
								id="btnRefreshToolpacks"
								className="btn-xs"
								onClick={() => refreshToolpacks()}
							>
								重新探测
							</button>
						)}
						<button
							type="button"
							id="btnCloseFloatingPanel"
							className="btn-xs"
							onClick={closePanel}
						>
							关闭
						</button>
					</div>
				</div>

				<div style={{ display: "flex", gap: "4px", padding: "6px 12px", borderBottom: "1px solid var(--border)", flexWrap: "wrap" }}>
					{(
						[
							["toolpacks", "能力包"],
							["workflows", "工作流/子代理"],
							["activity", "审计活动"],
							["skills", "技能包"],
							["mcp", "MCP"],
							["kb", "知识库"],
						] as const
					).map(([id, label]) => (
						<button
							key={id}
							type="button"
							className={`btn-xs${activePanel === id ? " active" : ""}`}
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
						auditLogs.length === 0 ? (
							<span className="mono-sm">当前工作区暂无工具执行或安全审计记录。</span>
						) : (
							auditLogs.slice(0, 80).map((log) => (
								<div key={log.id} className="inspector-card">
									<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
										<strong style={{ fontSize: "12px" }}>{log.tool_name}</strong>
										<span className={`badge ${log.decision === "blocked" || log.decision === "denied" ? "danger" : "ok"}`}>
											{log.decision === "blocked" ? "已拦截" : log.decision === "denied" ? "已拒绝" : "已放行"}
										</span>
									</div>
									<div className="mono-sm">
										{new Date(log.created_at).toLocaleTimeString()}
										{log.duration_ms != null ? ` | ${log.duration_ms}ms` : ""}
										{log.subagent_run_id ? ` | ${log.subagent_run_id}` : ""}
									</div>
									<pre className="box-body" style={{ maxHeight: "90px", margin: 0 }}>{log.args_preview}</pre>
									{log.reason && <div className="mono-sm">{log.reason}</div>}
								</div>
							))
						)
					)}

					{activePanel === "workflows" && (
						<>
							<div className="section-header">
								<span>DAG 工作流运行</span>
								<span>{workflows.length}</span>
							</div>
							{workflows.length === 0 ? (
								<div className="inspector-card">
									<span className="mono-sm">暂无工作流记录。智能体通过 run_workflow 发起的 DAG 多步编排会显示在此处。</span>
								</div>
							) : (
								workflows.map((wf) => {
									let parsedSteps: Array<{
										id: string;
										role: string;
										status: string;
										dependsOn?: string[];
										replayed?: boolean;
										attempts?: number;
										durationMs?: number;
										error?: string;
									}> = [];
									try {
										const raw = JSON.parse(wf.steps_json);
										if (Array.isArray(raw)) parsedSteps = raw;
									} catch {
										/* ignore malformed steps_json */
									}
									return (
										<div key={wf.id} className="inspector-card" style={{ gap: "6px" }}>
											<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
												<strong>{wf.name}</strong>
												<span className={`badge ${wf.status === "completed" ? "ok" : wf.status === "running" ? "warn" : "danger"}`}>
													{wf.status}
												</span>
											</div>
											<div className="mono-sm">
												进度：{wf.current_step} / {parsedSteps.length || "?"} 步
											</div>
											{parsedSteps.length > 0 && (
												<div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
													{parsedSteps.map((st) => (
														<div
															key={st.id}
															className="mono-sm"
															style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}
														>
															<span>
																<strong>{st.id}</strong> ({st.role})
																{st.dependsOn && st.dependsOn.length > 0 ? ` <- [${st.dependsOn.join(", ")}]` : ""}
																{st.replayed ? " [缓存回放]" : ""}
															</span>
															<span className={`badge ${st.status === "completed" ? "ok" : st.status === "running" ? "warn" : st.status === "pending" ? "" : "danger"}`}>
																{st.status}
																{st.durationMs != null ? ` ${(st.durationMs / 1000).toFixed(1)}s` : ""}
															</span>
														</div>
													))}
												</div>
											)}
											{wf.error && <div className="mono-sm" style={{ color: "var(--danger)" }}>{wf.error}</div>}
											<div style={{ display: "flex", justifyContent: "flex-end", gap: "6px" }}>
												{wf.status === "running" && (
													<button
														type="button"
														className="btn-danger"
														onClick={async () => {
															try {
																await api.abortWorkflow(wf.id);
																if (activeWsId) {
																	const r = await api.listWorkflows(activeWsId);
																	setWorkflows(() => r.runs);
																}
																showToast(`已中止工作流：${wf.name}`);
															} catch (err) {
																showToast(`中止失败：${err instanceof Error ? err.message : String(err)}`);
															}
														}}
													>
														中止工作流
													</button>
												)}
												{(wf.status === "failed" || wf.status === "aborted") && (
													<button
														type="button"
														className="btn-xs"
														onClick={async () => {
															try {
																await api.resumeWorkflow(wf.id);
																if (activeWsId) {
																	const r = await api.listWorkflows(activeWsId);
																	setWorkflows(() => r.runs);
																}
																showToast(`已从断点续跑：${wf.name}`);
															} catch (err) {
																showToast(`续跑失败：${err instanceof Error ? err.message : String(err)}`);
															}
														}}
													>
														断点续跑
													</button>
												)}
											</div>
										</div>
									);
								})
							)}

							<div className="section-header" style={{ marginTop: "6px" }}>
								<span>子代理与异步任务</span>
								<span>{subagents.length} / {deferredTasks.length}</span>
							</div>
							{subagents.length === 0 && deferredTasks.length === 0 ? (
								<div className="inspector-card">
									<span className="mono-sm">当前会话暂无正在运行或历史子代理任务。</span>
								</div>
							) : (
								<>
									{subagents.map((run) => (
										<div key={run.id} className="inspector-card">
											<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
												<strong>{run.role}</strong>
												<span className={`badge ${run.status === "completed" ? "ok" : run.status === "running" ? "warn" : "danger"}`}>
													{run.status}
												</span>
											</div>
											<div className="mono-sm">{run.task.slice(0, 140)}</div>
											{run.error && <div className="mono-sm" style={{ color: "var(--danger)" }}>{run.error}</div>}
											{run.summary && <div className="mono-sm" style={{ color: "var(--text)" }}>{run.summary.slice(0, 240)}</div>}
											{run.status === "running" && (
												<div style={{ display: "flex", justifyContent: "flex-end" }}>
													<button
														type="button"
														className="btn-danger"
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
												</div>
											)}
										</div>
									))}
									{deferredTasks.length > 0 && (
										<div className="inspector-card" style={{ gap: "4px" }}>
											<div className="mono-sm" style={{ fontWeight: 600 }}>后台回调队列 ({deferredTasks.length})</div>
											{deferredTasks.slice(0, 12).map((dt) => (
												<div key={dt.id} className="mono-sm" style={{ display: "flex", justifyContent: "space-between", gap: "6px" }}>
													<span>[{dt.kind}] {dt.label}</span>
													<span className={`badge ${dt.status === "resolved" ? "ok" : dt.status === "running" ? "warn" : "danger"}`}>
														{dt.status}{dt.delivered ? " · 已唤醒" : ""}
													</span>
												</div>
											))}
										</div>
									)}
								</>
							)}
						</>
					)}

					{activePanel === "toolpacks" && (
						<>
							<div className="section-header">
								<span>模块化能力包注册表（按工作区持久化）</span>
								<span className="badge ok">
									已启用 {toolpacks.filter((t) => t.enabled).length} / {toolpacks.length}
								</span>
							</div>
							{toolpacks.map((pack) => {
								const draft = packDrafts[pack.id] || pack.config || {};
								const busy = packBusyId === pack.id;
								const updateDraft = (key: string, value: unknown) => {
									setPackDrafts((prev) => ({
										...prev,
										[pack.id]: { ...(prev[pack.id] || pack.config || {}), [key]: value },
									}));
								};

								return (
									<div key={pack.id} id={`toolpackCard-${pack.id}`} className="inspector-card" style={{ gap: "8px" }}>
										<div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px" }}>
											<div style={{ minWidth: 0 }}>
												<div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
													<strong style={{ fontSize: "13px" }}>{pack.name}</strong>
													<span className="badge">{pack.id}</span>
													<span className={`badge ${pack.ready ? "ok" : "warn"}`}>{pack.statusText}</span>
												</div>
												<div className="mono-sm" style={{ marginTop: "3px" }}>{pack.description}</div>
											</div>
											<button
												type="button"
												id={`btnToggleToolpack-${pack.id}`}
												className={`btn-xs toggle-pill${pack.enabled ? " on" : ""}`}
												disabled={busy || !activeWsId}
												onClick={async () => {
													if (!activeWsId) return;
													setPackBusyId(pack.id);
													try {
														const res = await api.updateToolpack(activeWsId, pack.id, {
															enabled: !pack.enabled,
														});
														setToolpacks(res.toolpacks);
														showToast(`${pack.name}：${res.toolpack.enabled ? "已启用" : "已停用"}`);
													} catch (err) {
														showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`);
													} finally {
														setPackBusyId(null);
													}
												}}
											>
												{pack.enabled ? "开启" : "关闭"}
											</button>
										</div>

										<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
											{pack.probes.map((probe) => (
												<span
													key={probe.label}
													className={`badge ${probe.available ? "ok" : ""}`}
													title={probe.detail}
												>
													{probe.label}：{probe.detail}
												</span>
											))}
										</div>

										{pack.tools.length > 0 && (
											<div style={{ display: "flex", gap: "4px", flexWrap: "wrap", alignItems: "center" }}>
												<span className="mono-sm">提供工具：</span>
												{pack.tools.map((t) => (
													<code key={t} className="badge">{t}</code>
												))}
											</div>
										)}

										{pack.id === "wmpf-pack" && (
											<div style={{ display: "flex", flexDirection: "column", gap: "6px", paddingTop: "4px", borderTop: "1px solid var(--border)" }}>
												<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
													<input
														id="toolpackInput-wmpf-endpoint"
														className="input-control"
														style={{ flex: 2, minWidth: "180px" }}
														value={String(draft.endpoint || "")}
														onChange={(e) => updateDraft("endpoint", e.target.value)}
														placeholder="WMPF HTTP MCP 地址（如 http://127.0.0.1:18767/mcp）"
													/>
													<input
														id="toolpackInput-wmpf-token"
														className="input-control"
														style={{ flex: 1, minWidth: "110px" }}
														value={String(draft.authToken || "")}
														onChange={(e) => updateDraft("authToken", e.target.value)}
														placeholder="Bearer Token（可选）"
													/>
												</div>
											</div>
										)}

										{pack.id === "mobile-re-pack" && (
											<div style={{ display: "flex", gap: "6px", flexWrap: "wrap", paddingTop: "4px", borderTop: "1px solid var(--border)" }}>
												<input
													id="toolpackInput-mobile-ida"
													className="input-control"
													style={{ flex: 2, minWidth: "200px" }}
													value={String(draft.idaMcpPath || "")}
													onChange={(e) => updateDraft("idaMcpPath", e.target.value)}
													placeholder="IDA Pro MCP dist/index.js 路径"
												/>
												<input
													id="toolpackInput-mobile-adb"
													className="input-control"
													style={{ flex: 1, minWidth: "110px" }}
													value={String(draft.adbHost || "")}
													onChange={(e) => updateDraft("adbHost", e.target.value)}
													placeholder="ADB 地址（如 127.0.0.1:5555）"
												/>
											</div>
										)}

										{pack.id === "http-pack" && (
											<div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center", paddingTop: "4px", borderTop: "1px solid var(--border)" }}>
												<input
													id="toolpackInput-http-proxy"
													className="input-control"
													style={{ flex: 1, minWidth: "170px" }}
													value={String(draft.proxyUrl || "")}
													onChange={(e) => updateDraft("proxyUrl", e.target.value)}
													placeholder="上游代理地址（如 http://127.0.0.1:8080）"
												/>
												<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
													<input
														type="checkbox"
														checked={Boolean(draft.useProxy)}
														onChange={(e) => updateDraft("useProxy", e.target.checked)}
													/>
													走代理
												</label>
												<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
													<input
														type="checkbox"
														checked={Boolean(draft.insecureTls)}
														onChange={(e) => updateDraft("insecureTls", e.target.checked)}
													/>
													忽略证书校验
												</label>
											</div>
										)}

										{(pack.id !== "codec-pack" || pack.mcpBindSuggestion) && (
											<div style={{ display: "flex", justifyContent: "flex-end", gap: "6px", flexWrap: "wrap" }}>
												{pack.id !== "codec-pack" && (
													<button
														type="button"
														id={`btnSaveToolpackConfig-${pack.id}`}
														className="btn-xs"
														disabled={busy || !activeWsId}
														onClick={async () => {
															if (!activeWsId) return;
															setPackBusyId(pack.id);
															try {
																const res = await api.updateToolpack(activeWsId, pack.id, { config: draft });
																setToolpacks(res.toolpacks);
																showToast(`${pack.name} 配置已保存`);
															} catch (err) {
																showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
															} finally {
																setPackBusyId(null);
															}
														}}
													>
														保存配置
													</button>
												)}
												{pack.mcpBindSuggestion && (
													<button
														type="button"
														id={`btnBindToolpackMcp-${pack.id}`}
														className="btn-secondary"
														style={{ padding: "4px 10px", fontSize: "11.5px" }}
														disabled={busy || !activeWsId || pack.mcpBindSuggestion.alreadyBound}
														onClick={async () => {
															if (!activeWsId || !pack.mcpBindSuggestion) return;
															setPackBusyId(pack.id);
															try {
																const s = pack.mcpBindSuggestion;
																await api.addMcpServer(activeWsId, {
																	name: s.name,
																	transport: s.transport,
																	url: s.url,
																	command: s.command,
																	args: s.args,
																	headers: s.headers,
																});
																const [mcpRes] = await Promise.all([
																	api.listMcpServers(activeWsId),
																	refreshToolpacks(),
																]);
																setMcpServers(() => mcpRes.servers);
																showToast(`已将 ${s.name} 接入工作区 MCP`);
															} catch (err) {
																showToast(`接入 MCP 失败：${err instanceof Error ? err.message : String(err)}`);
															} finally {
																setPackBusyId(null);
															}
														}}
													>
														{pack.mcpBindSuggestion.alreadyBound
															? "已接入 MCP"
															: pack.mcpBindSuggestion.transport === "http"
																? "+ 接入为 HTTP MCP"
																: "+ 接入 IDA MCP"}
													</button>
												)}
											</div>
										)}
									</div>
								);
							})}
						</>
					)}

					{activePanel === "skills" && (
						<>
							<div className="section-header">
								<span>可开关技能扩展包</span>
								<span className="badge ok">已启用 {enabledSkillsCount} / {skills.length}</span>
							</div>

							{importOpen && (
								<form className="inspector-card" id="skillImportDrawer" onSubmit={handleImportPath}>
									<div className="section-header">
										<span>导入技能目录或扩展压缩包</span>
									</div>
									<input
										id="skillImportPathInput"
										className="input-control"
										value={importPath}
										onChange={(e) => setImportPath(e.target.value)}
										placeholder="本地文件夹路径（例如 /path/to/my-skills）"
									/>
									<div style={{ display: "flex", gap: "6px" }}>
										<input
											id="skillImportBundleInput"
											className="input-control"
											value={importBundle}
											onChange={(e) => setImportBundle(e.target.value)}
											placeholder="分组名称"
										/>
										<select
											id="skillImportModeSelect"
											className="select-control"
											style={{ width: "130px" }}
											value={importMode}
											onChange={(e) => setImportMode(e.target.value as "reference" | "copy")}
										>
											<option value="reference">引用原路径</option>
											<option value="copy">复制到本地</option>
										</select>
									</div>
									<div style={{ display: "flex", gap: "8px", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
										<label className="btn-xs" style={{ cursor: "pointer" }}>
											导入 .zip / .skill
											<input
												id="skillImportArchiveInput"
												type="file"
												accept=".zip,.skill"
												style={{ display: "none" }}
												onChange={handleImportArchive}
											/>
										</label>
										<button
											type="submit"
											id="btnSubmitSkillImport"
											className="btn-primary"
											disabled={importBusy || !importPath.trim()}
										>
											{importBusy ? "导入中..." : "导入文件夹"}
										</button>
									</div>
								</form>
							)}

							<input
								id="floatingSkillsSearch"
								className="input-control"
								value={skillQuery}
								onChange={(e) => setSkillQuery(e.target.value)}
								placeholder="搜索技能名称、说明或分组包..."
							/>

							{skillBundles.map((bundle) => {
								const items = skillsByBundle.get(bundle.id) || [];
								if (skillQuery.trim() && items.length === 0) return null;
								const isExpanded = Boolean(skillQuery.trim()) || Boolean(expandedBundles[bundle.id]);
								const allEnabled = bundle.totalCount > 0 && bundle.enabledCount === bundle.totalCount;
								const removableSource = skillSources.find(
									(src) => src.bundle_id === bundle.id && src.is_builtin === 0,
								);

								return (
									<div key={bundle.id} className="bundle-card">
										<div className="bundle-header">
											<button
												type="button"
												className="bundle-expand-btn"
												onClick={() =>
													setExpandedBundles((prev) => ({
														...prev,
														[bundle.id]: !prev[bundle.id],
													}))
												}
											>
												<span className="bundle-chevron">{isExpanded ? "v" : ">"}</span>
												<span className="bundle-title">{bundle.name}</span>
												<span className={`badge ${bundle.enabledCount > 0 ? "ok" : ""}`}>
													{bundle.enabledCount}/{bundle.totalCount}
												</span>
											</button>
											<div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
												<button
													type="button"
													id={`btnBundleToggle-${bundle.id}`}
													className={`btn-xs toggle-pill${bundle.enabledCount > 0 ? " on" : ""}`}
													disabled={!activeWsId}
													onClick={async () => {
														if (!activeWsId) return;
														const res = await api.toggleSkillBundle(activeWsId, bundle.id, !allEnabled);
														setSkillBundlePayload(res);
													}}
												>
													{allEnabled ? "全关闭" : bundle.enabledCount > 0 ? "全启用" : "启用"}
												</button>
												{removableSource && (
													<button
														type="button"
														className="btn-xs"
														title="移除此导入来源"
														onClick={async () => {
															await api.deleteSkillSource(removableSource.id);
															await refreshSkills();
															showToast("已移除自定义导入的技能来源");
														}}
													>
														删除
													</button>
												)}
											</div>
										</div>

										{isExpanded && (
											<div className="bundle-skills-list">
												{items.slice(0, 120).map((skill) => {
													const isEnabled = skill.enabled !== false;
													return (
														<label key={skill.filePath} className="bundle-skill-row">
															<input
																type="checkbox"
																data-skill-toggle={skill.name}
																checked={isEnabled}
																onChange={async (e) => {
																	if (!activeWsId) return;
																	const res = await api.toggleSkill(
																		activeWsId,
																		skill.name,
																		e.target.checked,
																	);
																	setSkillBundlePayload(res);
																}}
															/>
															<div className="bundle-skill-meta">
																<div style={{ display: "flex", justifyContent: "space-between", gap: "6px" }}>
																	<strong style={{ fontSize: "12px" }}>{skill.name}</strong>
																	<span className="mono-sm">{skill.source}</span>
																</div>
																{skill.description && (
																	<div className="mono-sm" style={{ color: "var(--text-light)" }}>
																		{skill.description.slice(0, 140)}
																	</div>
																)}
															</div>
														</label>
													);
												})}
											</div>
										)}
									</div>
								);
							})}
						</>
					)}

					{activePanel === "mcp" && (
						mcpServers.length === 0 ? (
							<div className="inspector-card">
								<span className="mono-sm">
									当前工作区暂未配置 MCP 服务，点击右上角“在设置中配置”可新增服务或批量粘贴 JSON。
								</span>
							</div>
						) : (
							mcpServers.map((st) => (
								<div key={st.server.id} className="inspector-card">
									<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
										<strong>{st.server.name} ({st.server.transport})</strong>
										<span className={`badge ${st.connected ? "ok" : st.server.enabled ? "danger" : ""}`}>
											{st.connected ? `${st.tools.length} 个工具` : st.server.enabled ? "连接异常" : "已停用"}
										</span>
									</div>
									<div className="mono-sm">
										{st.server.transport === "stdio" ? `${st.server.command} ${st.server.args_json}` : st.server.url}
									</div>
									{st.error && <div className="mono-sm" style={{ color: "var(--danger)" }}>{st.error}</div>}
									{st.tools.length > 0 && (() => {
										const disabledSet = new Set(st.disabledTools || []);
										const enabledCount = st.tools.filter((t) => !disabledSet.has(t.name)).length;
										return (
											<div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
												<div className="mono-sm">已启用工具：{enabledCount} / {st.tools.length}（点击单项切换上下文注入）</div>
												<div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
													{st.tools.map((tool) => {
														const isOn = !disabledSet.has(tool.name);
														return (
															<button
																key={tool.name}
																type="button"
																id={`btnMcpTool-${st.server.id}-${tool.name}`}
																className={`btn-xs toggle-pill${isOn ? " on" : ""}`}
																onClick={async () => {
																	const nextDisabled = isOn
																		? [...disabledSet, tool.name]
																		: [...disabledSet].filter((x) => x !== tool.name);
																	const res = await api.setMcpDisabledTools(st.server.id, nextDisabled);
																	setMcpServers((prev) =>
																		prev.map((s) => (s.server.id === st.server.id ? res.server : s)),
																	);
																}}
															>
																{tool.name}
															</button>
														);
													})}
												</div>
											</div>
										);
									})()}
									<div style={{ display: "flex", justifyContent: "flex-end", gap: "6px" }}>
										<button
											type="button"
											id={`btnToggleMcp-${st.server.id}`}
											className={`btn-xs toggle-pill${st.server.enabled ? " on" : ""}`}
											onClick={async () => {
												const res = await api.toggleMcpServer(st.server.id, !st.server.enabled);
												setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
												showToast(`MCP ${st.server.name}：${res.server.server.enabled ? "已开启" : "已关闭"}`);
											}}
										>
											{st.server.enabled ? "开启" : "关闭"}
										</button>
										<button
											type="button"
											className="btn-xs"
											onClick={async () => {
												const res = await api.reconnectMcpServer(st.server.id);
												setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
												showToast(`MCP ${st.server.name}：${res.server.connected ? "重连成功" : "连接失败"}`);
											}}
										>
											重连
										</button>
									</div>
								</div>
							))
						)
					)}

					{activePanel === "kb" && (
						<>
							<div className="section-header">
								<span>已挂载知识库来源</span>
								<span className="badge ok">已激活 {enabledKbCount} / {kbSources.length}</span>
							</div>

							{kbSources.length === 0 ? (
								<div className="inspector-card">
									<span className="mono-sm">暂无知识库挂载，请在 系统设置 -&gt; 知识库 中添加目录或使用预设。</span>
								</div>
							) : (
								kbSources.map((kb) => (
									<div key={kb.id} className="inspector-card" style={{ gap: "4px" }}>
										<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
											<div style={{ minWidth: 0 }}>
												<strong style={{ fontSize: "12.5px" }}>{kb.name}</strong>
												<div className="mono-sm" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
													{kb.root_path}（{kb.file_count} 篇文档）
												</div>
											</div>
											<button
												type="button"
												id={`btnToggleKb-${kb.id}`}
												className={`btn-xs toggle-pill${kb.enabled === 1 ? " on" : ""}`}
												onClick={async () => {
													const res = await api.toggleKbSource(kb.id, kb.enabled !== 1);
													setKbSources((prev) =>
														prev.map((item) => (item.id === kb.id ? res.source : item)),
													);
													showToast(`知识库 ${kb.name}：${res.source.enabled === 1 ? "已启用" : "已停用"}`);
												}}
											>
												{kb.enabled === 1 ? "开启" : "关闭"}
											</button>
										</div>
									</div>
								))
							)}

							<form onSubmit={handleKbSearch} style={{ display: "flex", gap: "6px", marginTop: "4px" }}>
								<input
									id="floatingKbSearch"
									className="input-control"
									value={kbQuery}
									onChange={(e) => setKbQuery(e.target.value)}
									placeholder="搜索已启用的知识库（如 glibc、ssti、kerberos）..."
								/>
								<button type="submit" id="btnSearchKb" className="btn-primary" disabled={kbSearching}>
									{kbSearching ? "检索中" : "搜索"}
								</button>
							</form>

							{kbPreview && (
								<div className="inspector-card" id="kbPreviewCard">
									<div className="section-header">
										<span>{kbPreview.sourceName} / {kbPreview.relPath}</span>
										<button type="button" className="btn-xs" onClick={() => setKbPreview(null)}>
											返回
										</button>
									</div>
									<pre className="kb-preview-pre">{kbPreview.content}</pre>
								</div>
							)}

							{!kbPreview && kbHits.length > 0 && (
								kbHits.map((hit) => (
									<button
										key={`${hit.sourceId}::${hit.relPath}`}
										type="button"
										className="inspector-card kb-hit-card"
										onClick={async () => {
											const doc = await api.readKbFile(hit.sourceId, hit.relPath, 1, 140);
											setKbPreview(doc);
										}}
									>
										<div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center" }}>
											<strong style={{ fontSize: "12.5px" }}>{hit.title}</strong>
											<span className="badge ok">相关度 {hit.score}</span>
										</div>
										<div className="mono-sm">{hit.sourceName} / {hit.relPath}</div>
										{hit.snippet && <div className="mono-sm" style={{ color: "var(--text-light)", textAlign: "left" }}>{hit.snippet}</div>}
									</button>
								))
							)}
						</>
					)}
				</div>
			</div>
		</div>
	);
}
