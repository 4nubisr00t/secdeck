import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { SessionSearchHit } from "../../types";

interface ChatSidebarProps {
	onNewSession: () => Promise<void>;
	onForkSession: (sessionId: string) => Promise<void>;
	onCompactSession: () => void;
	onExportSession: (sessionId?: string) => Promise<void>;
	onDeleteSession: (sessionId: string) => Promise<void>;
	onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void;
}

interface SessionRow {
	id: string;
	title: string;
	updatedAt: number;
	snippet?: string;
}

function formatRelativeTime(ts: number): string {
	if (!ts || !Number.isFinite(ts)) return "";
	const diff = Date.now() - ts;
	if (diff < 0) return "刚刚";
	if (diff < 60_000) return "刚刚";
	if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
	if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
	if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
	const d = new Date(ts);
	return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function ChatSidebar({
	onNewSession,
	onForkSession,
	onCompactSession,
	onExportSession,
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
	const currentRoleProfile = useWorkbenchStore((s) => s.currentRoleProfile);
	const theme = useWorkbenchStore((s) => s.theme);

	const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
	const openWorkspaceSession = useWorkbenchStore((s) => s.openWorkspaceSession);
	const openFolderPicker = useWorkbenchStore((s) => s.openFolderPicker);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const setSessions = useWorkbenchStore((s) => s.setSessions);
	const refreshAllWorkspaceSessions = useWorkbenchStore((s) => s.refreshAllWorkspaceSessions);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const setTheme = useWorkbenchStore((s) => s.setTheme);

	const [wsMenuOpen, setWsMenuOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchHits, setSearchHits] = useState<SessionSearchHit[]>([]);
	const [searching, setSearching] = useState(false);
	const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [renameDraft, setRenameDraft] = useState("");
	const [creating, setCreating] = useState(false);
	const cancelRenameRef = useRef(false);

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;

	useEffect(() => {
		if (!wsMenuOpen && !menuSessionId) return;
		const closeMenus = () => {
			setWsMenuOpen(false);
			setMenuSessionId(null);
		};
		window.addEventListener("click", closeMenus);
		return () => window.removeEventListener("click", closeMenus);
	}, [wsMenuOpen, menuSessionId]);

	useEffect(() => {
		setWsMenuOpen(false);
		setMenuSessionId(null);
		setRenamingId(null);
	}, [activeWsId]);

	// Live cross-session search: title matches are filtered locally, content snippets come from the workspace search API.
	useEffect(() => {
		const q = searchQuery.trim();
		if (!activeWsId || !q) {
			setSearchHits([]);
			setSearching(false);
			return;
		}
		let cancelled = false;
		setSearching(true);
		const timer = setTimeout(() => {
			api.searchWorkspaceSessions(activeWsId, q)
				.then((res) => {
					if (cancelled) return;
					setSearchHits(Array.isArray(res.results) ? res.results : []);
				})
				.catch(() => {
					if (!cancelled) setSearchHits([]);
				})
				.finally(() => {
					if (!cancelled) setSearching(false);
				});
		}, 180);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [activeWsId, searchQuery]);

	const queryLower = searchQuery.trim().toLowerCase();
	const rows = useMemo<SessionRow[]>(() => {
		if (!queryLower) {
			return sessions.map((s) => ({ id: s.id, title: s.title, updatedAt: s.updated_at }));
		}
		const hitMap = new Map(searchHits.map((h) => [h.sessionId, h]));
		const seen = new Set<string>();
		const out: SessionRow[] = [];
		for (const s of sessions) {
			const hit = hitMap.get(s.id);
			const titleMatch = (s.title || "").toLowerCase().includes(queryLower);
			if (!titleMatch && !hit) continue;
			out.push({ id: s.id, title: s.title, updatedAt: s.updated_at, snippet: hit?.snippet });
			seen.add(s.id);
		}
		for (const h of searchHits) {
			if (seen.has(h.sessionId)) continue;
			out.push({
				id: h.sessionId,
				title: h.title || "未命名会话",
				updatedAt: h.updatedAt,
				snippet: h.snippet,
			});
			seen.add(h.sessionId);
		}
		return out;
	}, [sessions, searchHits, queryLower]);

	async function handleQuickCreateSession() {
		if (!activeWsId || creating) return;
		const wsId = activeWsId;
		setCreating(true);
		try {
			const res = await api.createSession(wsId, {
				roleProfile: currentRoleProfile || "general",
			});
			if (useWorkbenchStore.getState().activeWsId === wsId) {
				setSessions((prev) => [res.session, ...prev]);
				useWorkbenchStore.getState().selectSession(res.session.id);
			}
			setSearchQuery("");
			void refreshAllWorkspaceSessions();
			showToast("已新建会话");
		} catch (err) {
			showToast(`新建会话失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setCreating(false);
		}
	}

	function handleSelectRow(row: SessionRow) {
		if (!activeWsId) return;
		setMenuSessionId(null);
		if (renamingId === row.id) return;
		void openWorkspaceSession(activeWsId, row.id).catch((err) => {
			showToast(`切换会话失败：${err instanceof Error ? err.message : String(err)}`);
		});
	}

	function beginRename(row: SessionRow) {
		setMenuSessionId(null);
		cancelRenameRef.current = false;
		setRenamingId(row.id);
		setRenameDraft(row.title);
	}

	function cancelRename() {
		cancelRenameRef.current = true;
		setRenamingId(null);
	}

	async function commitRename(row: SessionRow) {
		if (cancelRenameRef.current) {
			cancelRenameRef.current = false;
			setRenamingId(null);
			return;
		}
		if (renamingId !== row.id) return;
		const nextTitle = renameDraft.trim();
		setRenamingId(null);
		if (!nextTitle || nextTitle === row.title) return;
		try {
			const res = await api.renameSession(row.id, nextTitle);
			setSessions((prev) => prev.map((s) => (s.id === row.id ? res.session : s)));
			showToast("已重命名会话");
		} catch (err) {
			showToast(`重命名失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	return (
		<aside className={`sidebar${sidebarOpen ? "" : " collapsed"}`} id="sidebar">
			<div className="sidebar-inner">
				{/* Clean workspace switcher */}
				<div style={{ position: "relative", width: "100%" }}>
					<button
						type="button"
						id="wsSwitcherBtn"
						className="ws-switcher-btn"
						title={activeWorkspace ? `当前工作区：${activeWorkspace.name}（${activeWorkspace.root_dir}）` : "切换工作区"}
						aria-haspopup="menu"
						aria-expanded={wsMenuOpen}
						onClick={(e) => {
							e.stopPropagation();
							setMenuSessionId(null);
							setWsMenuOpen((v) => !v);
						}}
					>
						<span className="ws-switcher-icon" aria-hidden="true">
							<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
								<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
							</svg>
						</span>
						<span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 1 }}>
							<span className="ws-switcher-name" style={{ width: "100%" }}>
								{activeWorkspace?.name || "尚未打开工作区"}
							</span>
							{activeWorkspace && (
								<span className="ws-switcher-path" style={{ width: "100%" }}>
									{activeWorkspace.root_dir}
								</span>
							)}
						</span>
						<svg className="ws-switcher-caret" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
							<polyline points="6 9 12 15 18 9" />
						</svg>
					</button>

					{wsMenuOpen && (
						<div
							className="session-dropdown"
							role="menu"
							style={{ left: 8, right: 8, top: "calc(100% - 4px)", minWidth: 0 }}
							onClick={(e) => e.stopPropagation()}
						>
							{workspaces.map((ws) => (
								<button
									key={ws.id}
									type="button"
									role="menuitem"
									className="session-menu-option"
									title={ws.root_dir}
									onClick={() => {
										setWsMenuOpen(false);
										if (ws.id !== activeWsId) selectWorkspace(ws.id);
									}}
								>
									<span className="truncate" style={{ flex: 1, minWidth: 0 }}>
										{ws.name}
									</span>
									{ws.id === activeWsId && (
										<span style={{ color: "var(--accent)", flexShrink: 0 }} aria-hidden="true">
											✓
										</span>
									)}
								</button>
							))}
							{workspaces.length > 0 && (
								<div style={{ height: 1, margin: "4px 2px", background: "var(--border)" }} />
							)}
							<button
								type="button"
								role="menuitem"
								className="session-menu-option"
								id="btnOpenFolderPicker"
								onClick={() => {
									setWsMenuOpen(false);
									openFolderPicker();
								}}
							>
								+ 打开本地文件夹作为工作区
							</button>
						</div>
					)}
				</div>

				{/* New session primary action + advanced assembly */}
				<div style={{ display: "flex", alignItems: "center", gap: 6, padding: "0 8px 8px", flexShrink: 0 }}>
					<button
						type="button"
						id="btnNewSession"
						className="btn-primary btn-sm"
						style={{ flex: 1, minWidth: 0 }}
						disabled={!activeWsId || creating}
						title={activeWsId ? "在当前工作区快速新建会话" : "请先打开或选择一个工作区"}
						onClick={() => void handleQuickCreateSession()}
					>
						<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
							<line x1="12" y1="5" x2="12" y2="19" />
							<line x1="5" y1="12" x2="19" y2="12" />
						</svg>
						<span>{creating ? "新建中…" : "新建会话"}</span>
					</button>
					<button
						type="button"
						id="btnNewSessionAdvanced"
						className="btn-icon btn-sm"
						style={{ width: 28, height: 28, flexShrink: 0 }}
						title="高级装配（角色 / 能力包）"
						aria-label="高级装配"
						onClick={() => void onNewSession()}
					>
						<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
							<line x1="4" y1="21" x2="4" y2="14" />
							<line x1="4" y1="10" x2="4" y2="3" />
							<line x1="12" y1="21" x2="12" y2="12" />
							<line x1="12" y1="8" x2="12" y2="3" />
							<line x1="20" y1="21" x2="20" y2="16" />
							<line x1="20" y1="12" x2="20" y2="3" />
							<line x1="1" y1="14" x2="7" y2="14" />
							<line x1="9" y1="8" x2="15" y2="8" />
							<line x1="17" y1="16" x2="23" y2="16" />
						</svg>
					</button>
				</div>

				{/* Session search */}
				<div className="sidebar-search">
					<svg className="sidebar-search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
						<circle cx="11" cy="11" r="8" />
						<line x1="21" y1="21" x2="16.65" y2="16.65" />
					</svg>
					<input
						type="search"
						className="sidebar-search-input"
						value={searchQuery}
						placeholder="搜索会话与内容…"
						aria-label="搜索当前工作区会话"
						onChange={(e) => setSearchQuery(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Escape") {
								setSearchQuery("");
								e.currentTarget.blur();
							}
						}}
					/>
					{searching ? (
						<span className="mono-sm" style={{ fontSize: 9.5, color: "var(--text-muted)", flexShrink: 0 }}>
							…
						</span>
					) : searchQuery ? (
						<button
							type="button"
							className="session-menu-btn"
							style={{ opacity: 1 }}
							title="清除搜索"
							aria-label="清除搜索"
							onClick={() => setSearchQuery("")}
						>
							×
						</button>
					) : (
						<span className="sidebar-search-kbd">/</span>
					)}
				</div>

				{/* Clean session list */}
				<div className="session-list" id="sessionsList">
					{workspaces.length === 0 ? (
						<div className="inspector-card" style={{ margin: "8px 4px", gap: 8 }}>
							<span className="mono-sm">尚未打开任何文件夹工作区。</span>
							<button type="button" className="btn-primary btn-sm" onClick={openFolderPicker}>
								+ 打开本地文件夹
							</button>
						</div>
					) : rows.length === 0 ? (
						<div className="mono-sm" style={{ padding: "10px 8px", opacity: 0.65 }}>
							{queryLower ? "没有匹配的会话" : "暂无会话，点击上方「新建会话」开始"}
						</div>
					) : (
						<>
							<div className="session-list-label">
								<span>{queryLower ? "搜索结果" : "会话"}</span>
								<span>{rows.length}</span>
							</div>
							{rows.map((row) => {
								const isActive = row.id === activeSessionId;
								const menuOpen = menuSessionId === row.id;
								const isRenaming = renamingId === row.id;
								const dotClass =
									isActive && isStreaming
										? " is-running"
										: isActive && wsConnected
											? " is-done"
											: "";
								return (
									<div
										key={row.id}
										className={`session-item${isActive ? " active" : ""}`}
										onClick={() => handleSelectRow(row)}
									>
										<span
											className={`session-status-dot${dotClass}`}
											title={
												isActive && isStreaming
													? "生成中"
													: isActive && wsConnected
														? "已连接"
														: "会话"
											}
										/>
										<div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
											{isRenaming ? (
												<input
													className="session-rename-input"
													value={renameDraft}
													autoFocus
													aria-label="重命名会话"
													onFocus={(e) => e.currentTarget.select()}
													onClick={(e) => e.stopPropagation()}
													onChange={(e) => setRenameDraft(e.target.value)}
													onBlur={() => void commitRename(row)}
													onKeyDown={(e) => {
														if (e.key === "Enter") {
															e.preventDefault();
															e.stopPropagation();
															e.currentTarget.blur();
														} else if (e.key === "Escape") {
															e.preventDefault();
															e.stopPropagation();
															cancelRename();
															e.currentTarget.blur();
														}
													}}
												/>
											) : (
												<div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
													<span
														className="session-item-title"
														title={`${row.title}（双击重命名）`}
														onDoubleClick={(e) => {
															e.stopPropagation();
															beginRename(row);
														}}
													>
														{row.title}
													</span>
													<span
														className="mono-sm"
														style={{ fontSize: 10, flexShrink: 0, color: "var(--text-muted)", opacity: 0.8 }}
													>
														{formatRelativeTime(row.updatedAt)}
													</span>
												</div>
											)}
											{row.snippet && !isRenaming && (
												<span
													className="mono-sm"
													style={{
														fontSize: 10,
														color: "var(--text-muted)",
														overflow: "hidden",
														textOverflow: "ellipsis",
														whiteSpace: "nowrap",
													}}
												>
													{row.snippet}
												</span>
											)}
										</div>

										{!isRenaming && (
											<div className="session-item-actions">
												<button
													type="button"
													className="session-menu-btn"
													title="会话操作"
													aria-label="会话操作"
													aria-haspopup="menu"
													aria-expanded={menuOpen}
													onClick={(e) => {
														e.stopPropagation();
														setWsMenuOpen(false);
														setMenuSessionId(menuOpen ? null : row.id);
													}}
												>
													⋯
												</button>
												{menuOpen && (
													<div
														className="session-dropdown"
														role="menu"
														onClick={(e) => e.stopPropagation()}
													>
														<button type="button" role="menuitem" onClick={() => beginRename(row)}>
															重命名
														</button>
														<button
															type="button"
															role="menuitem"
															onClick={() => {
																setMenuSessionId(null);
																void onForkSession(row.id);
															}}
														>
															派生分支 (Fork)
														</button>
														<button
															type="button"
															role="menuitem"
															onClick={() => {
																setMenuSessionId(null);
																void onExportSession(row.id);
															}}
														>
															导出 Markdown
														</button>
														{isActive && (
															<button
																type="button"
																role="menuitem"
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
															role="menuitem"
															className="danger"
															onClick={() => {
																setMenuSessionId(null);
																void onDeleteSession(row.id);
															}}
														>
															删除会话
														</button>
													</div>
												)}
											</div>
										)}
									</div>
								);
							})}
						</>
					)}
				</div>

				{/* Quiet footer: extensions, system settings, theme toggle */}
				<div className="sidebar-footer">
					<button
						type="button"
						id="btnPanelExtensions"
						className={`sidebar-footer-btn${activePanel ? " active" : ""}`}
						title="扩展与能力"
						aria-label="扩展与能力"
						onClick={() => togglePanel(activePanel ? activePanel : "toolpacks")}
					>
						<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
							<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
							<polyline points="3.27 6.96 12 12.01 20.73 6.96" />
							<line x1="12" y1="22.08" x2="12" y2="12" />
						</svg>
					</button>
					<button
						type="button"
						id="btnOpenSettings"
						className="sidebar-footer-btn"
						title="系统设置"
						aria-label="系统设置"
						onClick={() => openSettings("workspace")}
					>
						<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
							<circle cx="12" cy="12" r="3" />
							<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
						</svg>
					</button>
					<span className="sidebar-footer-spacer" />
					<button
						type="button"
						id="btnThemeToggle"
						className="sidebar-footer-btn"
						title={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
						aria-label={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
						onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
					>
						{theme === "dark" ? (
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
								<circle cx="12" cy="12" r="5" />
								<line x1="12" y1="1" x2="12" y2="3" />
								<line x1="12" y1="21" x2="12" y2="23" />
								<line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
								<line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
								<line x1="1" y1="12" x2="3" y2="12" />
								<line x1="21" y1="12" x2="23" y2="12" />
								<line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
								<line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
							</svg>
						) : (
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
								<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
							</svg>
						)}
					</button>
				</div>
			</div>
			<div className="resize-handle resize-handle-right" onMouseDown={onStartResize} />
		</aside>
	);
}
