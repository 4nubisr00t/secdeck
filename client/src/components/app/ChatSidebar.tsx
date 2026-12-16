import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	Blocks,
	BookBookmark,
	Check,
	ChevronDown,
	CircleQuestionMark,
	Columns2,
	Ellipsis,
	FileDown,
	FolderKanban,
	FolderPlus,
	GitFork,
	MessageSquare,
	Minimize2,
	Moon,
	Network,
	PanelLeftClose,
	PanelLeftOpen,
	Pencil,
	Search,
	Settings,
	SlidersHorizontal,
	SquarePen,
	Sun,
	Terminal,
	Trash,
	X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { SessionSearchHit, WorkspaceMode } from "../../types";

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

const ICON_STROKE = 1.65;

const MODE_RAIL_OPTIONS: Array<{ mode: WorkspaceMode; title: string; Icon: LucideIcon }> = [
	{ mode: "chat", title: "对话模式 · 专注主对话 (Ctrl+1)", Icon: MessageSquare },
	{ mode: "split", title: "分屏模式 · 对话与画布并排 (Ctrl+2)", Icon: Columns2 },
	{ mode: "canvas", title: "画布模式 · 作战图谱全屏展开 (Ctrl+3)", Icon: Network },
];

interface RailIconButtonProps {
	icon: LucideIcon;
	title: string;
	active?: boolean;
	disabled?: boolean;
	id?: string;
	onClick: () => void;
}

function RailIconButton({ icon: Icon, title, active = false, disabled = false, id, onClick }: RailIconButtonProps) {
	return (
		<button
			type="button"
			id={id}
			className={`rail-icon-btn${active ? " active" : ""}`}
			style={disabled ? { opacity: 0.4, cursor: "not-allowed" } : undefined}
			title={title}
			aria-label={title}
			disabled={disabled}
			onClick={onClick}
		>
			<Icon size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
		</button>
	);
}

function isEditableElement(el: Element | null): boolean {
	if (!el) return false;
	const tag = el.tagName;
	if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
	return (el as HTMLElement).isContentEditable === true;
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
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const ledgerDrawerOpen = useWorkbenchStore((s) => s.ledgerDrawerOpen);
	const previewOpen = useWorkbenchStore((s) => s.previewOpen);
	const jianOpen = useWorkbenchStore((s) => s.jianOpen);

	const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
	const openWorkspaceSession = useWorkbenchStore((s) => s.openWorkspaceSession);
	const openFolderPicker = useWorkbenchStore((s) => s.openFolderPicker);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const setSessions = useWorkbenchStore((s) => s.setSessions);
	const refreshAllWorkspaceSessions = useWorkbenchStore((s) => s.refreshAllWorkspaceSessions);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const setTheme = useWorkbenchStore((s) => s.setTheme);
	const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const setLedgerDrawerOpen = useWorkbenchStore((s) => s.setLedgerDrawerOpen);

	const [wsMenuOpen, setWsMenuOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchHits, setSearchHits] = useState<SessionSearchHit[]>([]);
	const [searching, setSearching] = useState(false);
	const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [renameDraft, setRenameDraft] = useState("");
	const [creating, setCreating] = useState(false);
	const cancelRenameRef = useRef(false);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const pendingFocusSearchRef = useRef(false);

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;
	const utilityDrawerOpen = previewOpen || jianOpen;
	const themeToggleTitle = theme === "dark" ? "切换到浅色主题" : "切换到深色主题";

	const focusSidebarSearch = useCallback(() => {
		if (sidebarOpen) {
			const input = searchInputRef.current;
			if (input) {
				input.focus();
				input.select();
			}
			return;
		}
		pendingFocusSearchRef.current = true;
		toggleSidebar();
	}, [sidebarOpen, toggleSidebar]);

	useEffect(() => {
		if (!sidebarOpen || !pendingFocusSearchRef.current) return;
		pendingFocusSearchRef.current = false;
		const input = searchInputRef.current;
		if (input) {
			input.focus();
			input.select();
		}
	}, [sidebarOpen]);

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
			const active = document.activeElement;
			if (
				isEditableElement(active) ||
				isEditableElement(e.target as Element | null)
			) {
				return;
			}
			const st = useWorkbenchStore.getState();
			if (
				st.settingsOpen ||
				st.commandPaletteOpen ||
				st.guideOpen ||
				st.newSessionModalOpen ||
				st.folderPickerOpen
			) {
				return;
			}
			e.preventDefault();
			focusSidebarSearch();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [focusSidebarSearch]);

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

	useEffect(() => {
		if (!sidebarOpen) {
			setWsMenuOpen(false);
			setMenuSessionId(null);
		}
	}, [sidebarOpen]);

	// Live cross-session search: title matches are filtered locally, content snippets come from the workspace search API.
	useEffect(() => {
		const q = searchQuery.trim();
		if (!sidebarOpen || !activeWsId || !q) {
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
	}, [sidebarOpen, activeWsId, searchQuery]);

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

	function handleToggleTheme() {
		setTheme(theme === "dark" ? "light" : "dark");
	}

	function handleToggleUtilityDrawer() {
		const st = useWorkbenchStore.getState();
		if (st.previewOpen || st.jianOpen) {
			useWorkbenchStore.setState({ previewOpen: false, jianOpen: false });
		} else {
			st.openPreview("terminal");
		}
	}

	function handleOpenSettings() {
		openSettings("workspace");
	}

	return (
		<aside className={`sidebar${sidebarOpen ? "" : " collapsed"}`} id="sidebar">
			{sidebarOpen ? (
				<div className="sidebar-inner">
					{/* Workspace switcher + collapse */}
					<div
						style={{
							position: "relative",
							display: "flex",
							alignItems: "center",
							gap: 4,
							padding: "8px 8px 6px",
							flexShrink: 0,
						}}
					>
						<button
							type="button"
							id="wsSwitcherBtn"
							className="ws-switcher-btn"
							style={{ flex: 1, minWidth: 0, width: "auto", margin: 0 }}
							title={
								activeWorkspace
									? `当前工作区：${activeWorkspace.name}（${activeWorkspace.root_dir}）`
									: "切换工作区"
							}
							aria-haspopup="menu"
							aria-expanded={wsMenuOpen}
							onClick={(e) => {
								e.stopPropagation();
								setMenuSessionId(null);
								setWsMenuOpen((v) => !v);
							}}
						>
							<span className="ws-switcher-icon" aria-hidden="true">
								<FolderKanban size={14} strokeWidth={ICON_STROKE} />
							</span>
							<span
								style={{
									flex: 1,
									minWidth: 0,
									display: "flex",
									flexDirection: "column",
									alignItems: "flex-start",
									gap: 1,
								}}
							>
								<span className="ws-switcher-name" style={{ width: "100%" }}>
									{activeWorkspace?.name || "尚未打开工作区"}
								</span>
								{activeWorkspace && (
									<span className="ws-switcher-path" style={{ width: "100%" }}>
										{activeWorkspace.root_dir}
									</span>
								)}
							</span>
							<ChevronDown
								className="ws-switcher-caret"
								size={14}
								strokeWidth={ICON_STROKE}
								aria-hidden="true"
							/>
						</button>
						<button
							type="button"
							id="btnCollapseSidebar"
							className="sidebar-action-btn"
							style={{ width: 28, height: 28, minWidth: 28, flexShrink: 0 }}
							title="收起侧边栏 (Ctrl+B)"
							aria-label="收起侧边栏"
							onClick={toggleSidebar}
						>
							<PanelLeftClose size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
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
											<Check
												size={13}
												strokeWidth={ICON_STROKE}
												aria-hidden="true"
												style={{ color: "var(--accent)", flexShrink: 0 }}
											/>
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
									<FolderPlus size={13} strokeWidth={ICON_STROKE} aria-hidden="true" style={{ flexShrink: 0 }} />
									<span className="truncate">打开本地文件夹作为工作区</span>
								</button>
							</div>
						)}
					</div>

					{/* New session primary action + advanced assembly */}
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: 6,
							padding: "0 8px 8px",
							flexShrink: 0,
						}}
					>
						<button
							type="button"
							id="btnNewSession"
							className="btn-primary btn-sm"
							style={{ flex: 1, minWidth: 0, height: 32, padding: "0 12px" }}
							disabled={!activeWsId || creating}
							title={activeWsId ? "在当前工作区快速新建会话" : "请先打开或选择一个工作区"}
							onClick={() => void handleQuickCreateSession()}
						>
							<SquarePen size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
							<span>{creating ? "新建中…" : "新建会话"}</span>
						</button>
						<button
							type="button"
							id="btnNewSessionAdvanced"
							className="btn-secondary btn-sm"
							style={{
								height: 32,
								padding: "0 10px",
								gap: 5,
								flexShrink: 0,
								display: "inline-flex",
								alignItems: "center",
							}}
							title="高级装配（角色 / 能力包）"
							aria-label="高级装配（角色 / 能力包）"
							onClick={() => void onNewSession()}
						>
							<SlidersHorizontal size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
							<span>装配新建</span>
						</button>
					</div>

					{/* Session search */}
					<div className="sidebar-search">
						<Search
							className="sidebar-search-icon"
							size={14}
							strokeWidth={ICON_STROKE}
							aria-hidden="true"
						/>
						<input
							ref={searchInputRef}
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
							<span
								className="mono-sm"
								style={{ fontSize: 9.5, color: "var(--text-muted)", flexShrink: 0 }}
							>
								…
							</span>
						) : searchQuery ? (
							<button
								type="button"
								className="session-menu-btn"
								style={{ opacity: 1, width: 22, height: 22 }}
								title="清除搜索"
								aria-label="清除搜索"
								onClick={() => setSearchQuery("")}
							>
								<X size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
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
									<FolderPlus size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
									<span>打开本地文件夹</span>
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
											style={{ paddingLeft: 10 }}
											onClick={() => handleSelectRow(row)}
											onDoubleClick={(e) => {
												if (isRenaming) return;
												if (e.target instanceof HTMLElement && e.target.closest("button, input")) return;
												e.stopPropagation();
												beginRename(row);
											}}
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
											<div
												style={{
													flex: 1,
													minWidth: 0,
													display: "flex",
													flexDirection: "column",
													gap: 2,
												}}
											>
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
														>
															{row.title}
														</span>
														<span
															className="mono-sm"
															style={{
																fontSize: 10,
																flexShrink: 0,
																color: "var(--text-muted)",
															}}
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
														<Ellipsis size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
													</button>
													{menuOpen && (
														<div
															className="session-dropdown"
															role="menu"
															onClick={(e) => e.stopPropagation()}
														>
															<button type="button" role="menuitem" onClick={() => beginRename(row)}>
																<Pencil size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
																<span>重命名</span>
															</button>
															<button
																type="button"
																role="menuitem"
																onClick={() => {
																	setMenuSessionId(null);
																	void onForkSession(row.id);
																}}
															>
																<GitFork size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
																<span>派生分支</span>
															</button>
															<button
																type="button"
																role="menuitem"
																onClick={() => {
																	setMenuSessionId(null);
																	void onExportSession(row.id);
																}}
															>
																<FileDown size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
																<span>导出 Markdown</span>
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
																	<Minimize2 size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
																	<span>压缩上下文</span>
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
																<Trash size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
																<span>删除会话</span>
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

					{/* Quiet footer: extensions, settings, theme toggle */}
					<div className="sidebar-footer">
						<button
							type="button"
							id="btnPanelExtensions"
							className={`sidebar-footer-btn${activePanel ? " active" : ""}`}
							title="扩展与运行态"
							aria-label="扩展与运行态"
							onClick={() => togglePanel(activePanel ? activePanel : "toolpacks")}
						>
							<Blocks size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
						</button>
						<button
							type="button"
							id="btnOpenSettings"
							className="sidebar-footer-btn"
							title="设置"
							aria-label="设置"
							onClick={handleOpenSettings}
						>
							<Settings size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
						</button>
						<button
							type="button"
							id="btnOpenGuide"
							className="sidebar-footer-btn"
							style={{ width: "auto", padding: "0 8px", gap: 5, fontSize: 11 }}
							title="上手指南"
							aria-label="打开上手指南"
							onClick={openGuide}
						>
							<CircleQuestionMark size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
							<span>上手指南</span>
						</button>
						<span className="sidebar-footer-spacer" />
						<button
							type="button"
							id="btnThemeToggle"
							className="sidebar-footer-btn"
							title={themeToggleTitle}
							aria-label={themeToggleTitle}
							onClick={handleToggleTheme}
						>
							{theme === "dark" ? (
								<Sun size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
							) : (
								<Moon size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
							)}
						</button>
					</div>
				</div>
			) : (
				<div
					className="sidebar-rail"
					id="sidebarRail"
					role="toolbar"
					aria-label="侧栏快捷图标轨"
					aria-orientation="vertical"
				>
					{/* Top: expand + quick new session */}
					<RailIconButton
						id="railExpandSidebar"
						icon={PanelLeftOpen}
						title="展开侧边栏 (Ctrl+B)"
						onClick={toggleSidebar}
					/>
					<RailIconButton
						id="railNewSession"
						icon={SquarePen}
						title={
							activeWsId
								? creating
									? "正在新建会话…"
									: "快速新建会话"
								: "请先打开或选择一个工作区"
						}
						disabled={!activeWsId || creating}
						onClick={() => void handleQuickCreateSession()}
					/>

					<span className="rail-sep" aria-hidden="true" />

					{/* Middle: workspace modes + ledger + utility drawer */}
					{MODE_RAIL_OPTIONS.map((opt) => (
						<RailIconButton
							key={opt.mode}
							icon={opt.Icon}
							title={opt.title}
							active={workspaceMode === opt.mode}
							onClick={() => setWorkspaceMode(opt.mode)}
						/>
					))}
					<span className="rail-sep" aria-hidden="true" />
					<RailIconButton
						id="railLedger"
						icon={BookBookmark}
						title={ledgerDrawerOpen ? "收起能力账本" : "能力账本（凭据与覆盖前沿）"}
						active={ledgerDrawerOpen}
						onClick={() => setLedgerDrawerOpen(!ledgerDrawerOpen)}
					/>
					<RailIconButton
						id="railUtilityDrawer"
						icon={Terminal}
						title={utilityDrawerOpen ? "收起实用抽屉" : "实用抽屉（终端 / 文件 / 浏览器）"}
						active={utilityDrawerOpen}
						onClick={handleToggleUtilityDrawer}
					/>

					<span className="rail-spacer" aria-hidden="true" />

					{/* Bottom: guide + theme + settings */}
					<RailIconButton
						id="railOpenGuide"
						icon={CircleQuestionMark}
						title="上手指南"
						onClick={openGuide}
					/>
					<RailIconButton
						id="railThemeToggle"
						icon={theme === "dark" ? Sun : Moon}
						title={themeToggleTitle}
						onClick={handleToggleTheme}
					/>
					<RailIconButton
						id="railOpenSettings"
						icon={Settings}
						title="设置"
						onClick={handleOpenSettings}
					/>
				</div>
			)}
			{sidebarOpen && <div className="resize-handle resize-handle-right" onMouseDown={onStartResize} />}
		</aside>
	);
}
