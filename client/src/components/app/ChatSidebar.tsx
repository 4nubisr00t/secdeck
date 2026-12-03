import { useEffect, useState } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";

interface ChatSidebarProps {
	onNewSession: () => Promise<void>;
	onForkSession: (sessionId: string) => Promise<void>;
	onCompactSession: () => void;
	onDeleteSession: (sessionId: string) => Promise<void>;
	onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void;
}

export function ChatSidebar({
	onNewSession,
	onForkSession,
	onCompactSession,
	onDeleteSession,
	onStartResize,
}: ChatSidebarProps) {
	const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen);
	const activePanel = useWorkbenchStore((s) => s.activePanel);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const sessionsByWorkspace = useWorkbenchStore((s) => s.sessionsByWorkspace);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const isStreaming = useWorkbenchStore((s) => s.isStreaming);
	const wsConnected = useWorkbenchStore((s) => s.wsConnected);
	const workflows = useWorkbenchStore((s) => s.workflows);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const opsOpen = useWorkbenchStore((s) => s.opsOpen);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const currentRoleProfile = useWorkbenchStore((s) => s.currentRoleProfile);

	const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
	const openWorkspaceSession = useWorkbenchStore((s) => s.openWorkspaceSession);
	const openFolderPicker = useWorkbenchStore((s) => s.openFolderPicker);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const toggleOps = useWorkbenchStore((s) => s.toggleOps);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar);
	const setSessions = useWorkbenchStore((s) => s.setSessions);
	const refreshAllWorkspaceSessions = useWorkbenchStore((s) => s.refreshAllWorkspaceSessions);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
	const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
	const [creatingWsId, setCreatingWsId] = useState<string | null>(null);

	useEffect(() => {
		if (!menuSessionId) return;
		const closeMenu = () => setMenuSessionId(null);
		window.addEventListener("click", closeMenu);
		return () => window.removeEventListener("click", closeMenu);
	}, [menuSessionId]);

	const runningBackgroundCount =
		workflows.filter((w) => w.status === "running").length +
		subagents.filter((r) => r.status === "running").length;

	function toggleFolderCollapse(wsId: string) {
		setCollapsedFolders((prev) => ({ ...prev, [wsId]: !prev[wsId] }));
	}

	async function handleQuickCreateSession(wsId: string, wsName: string) {
		if (creatingWsId) return;
		setCreatingWsId(wsId);
		try {
			const res = await api.createSession(wsId, {
				roleProfile: currentRoleProfile || "general",
			});
			setCollapsedFolders((prev) => ({ ...prev, [wsId]: false }));
			if (wsId === activeWsId) {
				setSessions((prev) => [res.session, ...prev]);
				useWorkbenchStore.getState().selectSession(res.session.id);
			} else {
				await openWorkspaceSession(wsId, res.session.id);
			}
			await refreshAllWorkspaceSessions();
			showToast(`已在「${wsName}」新建会话`);
		} catch (err) {
			showToast(`新建会话失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setCreatingWsId(null);
		}
	}

	return (
		<aside className={`sidebar${sidebarOpen ? "" : " collapsed"}`} id="sidebar">
			<div className="sidebar-inner">
				<div className="sidebar-header">
					<span className="sidebar-title">项目工作区</span>
					<div className="sidebar-header-actions">
						<button
							type="button"
							className="sidebar-action-btn"
							id="btnOpenFolderPicker"
							title="打开本地文件夹作为工作区"
							onClick={openFolderPicker}
						>
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
								<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
								<line x1="12" y1="11" x2="12" y2="17" />
								<line x1="9" y1="14" x2="15" y2="14" />
							</svg>
						</button>
						<button
							type="button"
							className="sidebar-action-btn"
							id="btnNewSession"
							title="开局装配台（自定义角色/能力包新建会话）"
							onClick={onNewSession}
						>
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
								<line x1="12" y1="5" x2="12" y2="19" />
								<line x1="5" y1="12" x2="19" y2="12" />
							</svg>
						</button>
						<button
							type="button"
							className="sidebar-action-btn"
							id="btnCollapseSidebar"
							title="收起侧边栏"
							onClick={toggleSidebar}
						>
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
								<polyline points="15 6 9 12 15 18" />
							</svg>
						</button>
					</div>
				</div>

				{/* Folder-grouped Session Tree (Codex / Cursor style progressive disclosure) */}
				<div className="session-list" id="sessionsList" style={{ flex: 1 }}>
					{workspaces.length === 0 ? (
						<div className="inspector-card" style={{ margin: "8px 4px", gap: "8px" }}>
							<span className="mono-sm">尚未打开任何文件夹工作区。</span>
							<button type="button" className="btn-primary" onClick={openFolderPicker}>
								+ 打开本地文件夹
							</button>
						</div>
					) : (
						workspaces.map((ws) => {
							const isActiveWs = ws.id === activeWsId;
							const wsSessions = isActiveWs ? sessions : (sessionsByWorkspace[ws.id] || []);
							const isCollapsed = collapsedFolders[ws.id] ?? !isActiveWs;

							return (
								<div key={ws.id} style={{ marginBottom: "6px" }}>
									<div
										className={`session-item${isActiveWs ? " active" : ""}`}
										style={{
											fontWeight: 600,
											padding: "5px 6px",
											opacity: isActiveWs ? 1 : 0.85,
										}}
										title={ws.root_dir}
										onClick={() => {
											if (!isActiveWs) {
												selectWorkspace(ws.id);
												setCollapsedFolders((prev) => ({ ...prev, [ws.id]: false }));
											} else {
												toggleFolderCollapse(ws.id);
											}
										}}
									>
										<span
											className="session-item-title"
											style={{ display: "flex", alignItems: "center", gap: "5px" }}
										>
											<span style={{ fontSize: "10px", opacity: 0.7 }}>
												{isCollapsed ? "▸" : "▾"}
											</span>
											<span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
												{ws.name}
											</span>
										</span>
										<div style={{ display: "flex", alignItems: "center", gap: "2px", flexShrink: 0 }}>
											<button
												type="button"
												className="session-menu-btn"
												style={{ opacity: 0.85 }}
												title={`在「${ws.name}」秒建新会话`}
												disabled={creatingWsId === ws.id}
												onClick={(e) => {
													e.stopPropagation();
													handleQuickCreateSession(ws.id, ws.name);
												}}
											>
												+
											</button>
											<button
												type="button"
												className="session-menu-btn"
												style={{ opacity: 0.7 }}
												title={`配置「${ws.name}」工作区`}
												onClick={(e) => {
													e.stopPropagation();
													if (!isActiveWs) selectWorkspace(ws.id);
													openSettings("workspace");
												}}
											>
												<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
													<circle cx="12" cy="12" r="3" />
													<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
												</svg>
											</button>
										</div>
									</div>

									{!isCollapsed && (
										<div style={{ paddingLeft: "12px", display: "flex", flexDirection: "column", gap: "2px", marginTop: "2px" }}>
											{wsSessions.length === 0 ? (
												<div className="mono-sm" style={{ padding: "4px 8px", opacity: 0.6 }}>
													暂无会话，点击右侧 + 新建
												</div>
											) : (
												wsSessions.map((s) => {
													const menuOpen = menuSessionId === s.id;
													const isActiveSes = s.id === activeSessionId;
													return (
														<div
															key={s.id}
															className={`session-item${isActiveSes ? " active" : ""}`}
															onClick={() => openWorkspaceSession(ws.id, s.id)}
														>
															<span className="session-item-title" title={s.title}>
																{s.title}
															</span>
															<button
																type="button"
																className="session-menu-btn"
																title="会话操作"
																onClick={(e) => {
																	e.stopPropagation();
																	setMenuSessionId(menuOpen ? null : s.id);
																}}
															>
																⋯
															</button>
															{menuOpen && (
																<div className="session-dropdown" onClick={(e) => e.stopPropagation()}>
																	<button
																		type="button"
																		onClick={() => {
																			setMenuSessionId(null);
																			onForkSession(s.id);
																		}}
																	>
																		派生分支 (Fork)
																	</button>
																	{isActiveSes && (
																		<button
																			type="button"
																			onClick={() => {
																				setMenuSessionId(null);
																				onCompactSession();
																			}}
																		>
																			压缩上下文
																		</button>
																	)}
																	<button
																		type="button"
																		className="danger"
																		onClick={() => {
																			setMenuSessionId(null);
																			onDeleteSession(s.id);
																		}}
																	>
																		删除会话
																	</button>
																</div>
															)}
														</div>
													);
												})
											)}
										</div>
									)}
								</div>
							);
						})
					)}
				</div>

				{/* Progressive Disclosure Footer Dock: 3 compact entries replacing 7 cluttered sidebar rows */}
				<div className="sidebar-activity-list" style={{ borderTop: "1px solid var(--border)", paddingTop: "6px" }}>
					<button
						type="button"
						id="btnPanelOps"
						className={`sidebar-activity-bar${opsOpen ? " active" : ""}`}
						onClick={toggleOps}
					>
						<span className="sidebar-activity-left">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
								<circle cx="6" cy="12" r="2.5" />
								<circle cx="18" cy="6" r="2.5" />
								<circle cx="18" cy="18" r="2.5" />
								<line x1="8.3" y1="10.9" x2="15.7" y2="7.1" />
								<line x1="8.3" y1="13.1" x2="15.7" y2="16.9" />
							</svg>
							<span>作战图谱</span>
						</span>
						{opsGraph && (opsGraph.stats.assetsTotal > 0 || opsGraph.stats.findingsConfirmed > 0) && (
							<span className="badge">
								{opsGraph.stats.assetsTotal}/{opsGraph.stats.findingsConfirmed}
							</span>
						)}
					</button>

					<button
						type="button"
						id="btnPanelExtensions"
						className={`sidebar-activity-bar${activePanel ? " active" : ""}`}
						onClick={() => togglePanel(activePanel ? activePanel : "toolpacks")}
					>
						<span className="sidebar-activity-left">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
								<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
								<polyline points="3.27 6.96 12 12.01 20.73 6.96" />
								<line x1="12" y1="22.08" x2="12" y2="12" />
							</svg>
							<span>扩展与运行态</span>
						</span>
						{runningBackgroundCount > 0 && (
							<span className="badge warn">{runningBackgroundCount}</span>
						)}
					</button>

					<button
						type="button"
						id="btnOpenSettings"
						className="sidebar-activity-bar"
						onClick={() => openSettings("workspace")}
					>
						<span className="sidebar-activity-left">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
								<circle cx="12" cy="12" r="3" />
								<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
							</svg>
							<span>系统设置</span>
						</span>
						<span className={`status-dot${wsConnected ? " ok" : ""}`} title={wsConnected ? (isStreaming ? "生成中" : "已连接") : "未连接"} />
					</button>
				</div>
			</div>
			<div className="resize-handle resize-handle-right" onMouseDown={onStartResize} />
		</aside>
	);
}
