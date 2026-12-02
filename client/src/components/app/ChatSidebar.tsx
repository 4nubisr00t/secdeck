import { useEffect, useState } from "react";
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
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const isStreaming = useWorkbenchStore((s) => s.isStreaming);
	const wsConnected = useWorkbenchStore((s) => s.wsConnected);
	const mcpServers = useWorkbenchStore((s) => s.mcpServers);
	const workflows = useWorkbenchStore((s) => s.workflows);
	const skills = useWorkbenchStore((s) => s.skills);
	const kbSources = useWorkbenchStore((s) => s.kbSources);
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);
	const auditLogs = useWorkbenchStore((s) => s.auditLogs);
	const opsOpen = useWorkbenchStore((s) => s.opsOpen);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);

	const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const toggleOps = useWorkbenchStore((s) => s.toggleOps);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const selectSession = useWorkbenchStore((s) => s.selectSession);
	const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar);

	const [menuSessionId, setMenuSessionId] = useState<string | null>(null);

	useEffect(() => {
		if (!menuSessionId) return;
		const closeMenu = () => setMenuSessionId(null);
		window.addEventListener("click", closeMenu);
		return () => window.removeEventListener("click", closeMenu);
	}, [menuSessionId]);

	const connectedMcpCount = mcpServers.filter((m) => m.connected).length;
	const enabledSkillsCount = skills.filter((s) => s.enabled !== false).length;
	const enabledKbCount = kbSources.filter((k) => k.enabled === 1).length;
	const enabledToolpacksCount = toolpacks.filter((t) => t.enabled).length;

	return (
		<aside className={`sidebar${sidebarOpen ? "" : " collapsed"}`} id="sidebar">
			<div className="sidebar-inner">
				<div className="sidebar-header">
					<span className="sidebar-title">工作台</span>
					<div className="sidebar-header-actions">
						<button
							type="button"
							className="sidebar-action-btn"
							id="btnNewSession"
							title="新建会话"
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
							id="btnOpenSettings"
							title="系统设置"
							onClick={() => openSettings("workspace")}
						>
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
								<circle cx="12" cy="12" r="3" />
								<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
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

				<div className="sidebar-ws-strip">
					<select
						id="workspaceSelect"
						className="select-control"
						value={activeWsId || ""}
						onChange={(e) => selectWorkspace(e.target.value)}
					>
						{workspaces.map((ws) => (
							<option key={ws.id} value={ws.id}>
								{ws.name} ({ws.slug})
							</option>
						))}
					</select>
				</div>

				<div className="sidebar-activity-list">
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
						<span className="badge">
							{opsGraph ? `${opsGraph.stats.assetsTotal} / ${opsGraph.stats.findingsConfirmed}` : "0"}
						</span>
					</button>

					<button
						type="button"
						id="btnPanelActivity"
						className={`sidebar-activity-bar${activePanel === "activity" ? " active" : ""}`}
						onClick={() => togglePanel("activity")}
					>
						<span className="sidebar-activity-left">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
								<polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
							</svg>
							<span>活动记录</span>
						</span>
						<span className="badge">{auditLogs.length}</span>
					</button>

					<button
						type="button"
						id="btnPanelWorkflows"
						className={`sidebar-activity-bar${activePanel === "workflows" ? " active" : ""}`}
						onClick={() => togglePanel("workflows")}
					>
						<span className="sidebar-activity-left">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
								<circle cx="12" cy="12" r="10" />
								<polyline points="12 6 12 12 16 14" />
							</svg>
							<span>工作流</span>
						</span>
						<span className="badge">{workflows.length}</span>
					</button>

					<button
						type="button"
						id="btnPanelToolpacks"
						className={`sidebar-activity-bar${activePanel === "toolpacks" ? " active" : ""}`}
						onClick={() => togglePanel("toolpacks")}
					>
						<span className="sidebar-activity-left">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
								<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
								<polyline points="3.27 6.96 12 12.01 20.73 6.96" />
								<line x1="12" y1="22.08" x2="12" y2="12" />
							</svg>
							<span>能力包</span>
						</span>
						<span className="badge">{enabledToolpacksCount}/{toolpacks.length}</span>
					</button>

					<button
						type="button"
						id="btnPanelSkills"
						className={`sidebar-activity-bar${activePanel === "skills" ? " active" : ""}`}
						onClick={() => togglePanel("skills")}
					>
						<span className="sidebar-activity-left">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
								<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
							</svg>
							<span>技能包</span>
						</span>
						<span className="badge">{enabledSkillsCount}/{skills.length}</span>
					</button>

					<button
						type="button"
						id="btnPanelMcp"
						className={`sidebar-activity-bar${activePanel === "mcp" ? " active" : ""}`}
						onClick={() => togglePanel("mcp")}
					>
						<span className="sidebar-activity-left">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
								<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
								<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
							</svg>
							<span>MCP</span>
						</span>
						<span className="badge">{connectedMcpCount}/{mcpServers.length}</span>
					</button>

					<button
						type="button"
						id="btnPanelKb"
						className={`sidebar-activity-bar${activePanel === "kb" ? " active" : ""}`}
						onClick={() => togglePanel("kb")}
					>
						<span className="sidebar-activity-left">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
								<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
								<path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
							</svg>
							<span>知识库</span>
						</span>
						<span className="badge">{enabledKbCount}/{kbSources.length}</span>
					</button>
				</div>

				<div className="session-list" id="sessionsList">
					<div className="session-list-label">
						<span>会话列表</span>
						<span>{sessions.length}</span>
					</div>
					{sessions.map((s, idx) => {
						const menuOpen = menuSessionId === s.id;
						return (
							<div
								key={s.id}
								className={`session-item${s.id === activeSessionId ? " active" : ""}`}
								onClick={() => selectSession(s.id)}
							>
								<span className="session-item-title" title={s.title}>
									{s.title}
								</span>

								<div className="session-menu-wrap" onClick={(e) => e.stopPropagation()}>
									<button
										type="button"
										id={`btnSessionMenu-${idx}`}
										className="session-menu-btn"
										title="会话操作"
										onClick={() => setMenuSessionId(menuOpen ? null : s.id)}
									>
										...
									</button>

									{menuOpen && (
										<div className="session-menu-popover">
											<button
												type="button"
												id="btnForkSession"
												className="session-menu-option"
												disabled={isStreaming}
												onClick={() => {
													setMenuSessionId(null);
													onForkSession(s.id);
												}}
											>
												派生分支
											</button>
											<button
												type="button"
												id="btnCompactSession"
												className="session-menu-option"
												disabled={isStreaming || s.id !== activeSessionId}
												onClick={() => {
													setMenuSessionId(null);
													onCompactSession();
												}}
											>
												压缩上下文
											</button>
											<button
												type="button"
												className="session-menu-option danger"
												disabled={sessions.length <= 1}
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
							</div>
						);
					})}
				</div>

				<div className="sidebar-footer">
					<div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
						<span className={`sidebar-dot${wsConnected ? " connected" : ""}`} />
						<span>{wsConnected ? "实时流已连接" : "未连接"}</span>
					</div>
					<span>Pi + Hanako</span>
				</div>
			</div>

			<div className="resize-handle resize-handle-right" onMouseDown={onStartResize} />
		</aside>
	);
}
