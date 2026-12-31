import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import {
	ChevronDown,
	ChevronRight,
	Ellipsis,
	FileDown,
	FolderPlus,
	GitFork,
	Minimize2,
	Moon,
	PanelLeftClose,
	PanelLeftOpen,
	Pencil,
	Plus,
	Search,
	SquarePen,
	Sun,
	Terminal,
	Trash,
	X,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { SessionSearchHit, WorkspaceMode } from "../../types";
import {
	IconArsenal,
	IconFolderClosed,
	IconFolderOpen,
	IconGuideBook,
	IconLedger,
	IconModeCanvas,
	IconModeChat,
	IconModeSplit,
	IconSettingsHex,
	type TacticalIconProps,
} from "../icons/SecDeckIcons";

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
	workspaceId: string;
	title: string;
	updatedAt: number;
	snippet?: string;
}

const ICON_STROKE = 1.65;

const MODE_RAIL_OPTIONS: Array<{
	mode: WorkspaceMode;
	title: string;
	Icon: ComponentType<TacticalIconProps>;
}> = [
	{ mode: "chat", title: "对话模式 · 专注主对话 (Ctrl+1)", Icon: IconModeChat },
	{ mode: "split", title: "分屏模式 · 对话与画布并排 (Ctrl+2)", Icon: IconModeSplit },
	{ mode: "canvas", title: "画布模式 · 作战图谱全屏展开 (Ctrl+3)", Icon: IconModeCanvas },
];

interface RailIconButtonProps {
	icon: ComponentType<TacticalIconProps>;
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
	if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
	if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
	if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d`;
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
	void onNewSession;
	const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const sessionsByWorkspace = useWorkbenchStore((s) => s.sessionsByWorkspace);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const activeSubagentRunId = useWorkbenchStore((s) => s.activeSubagentRunId);
	const subagentProgress = useWorkbenchStore((s) => s.subagentProgress);
	const isStreaming = useWorkbenchStore((s) => s.isStreaming);
	const wsConnected = useWorkbenchStore((s) => s.wsConnected);
	const currentRoleProfile = useWorkbenchStore((s) => s.currentRoleProfile);
	const theme = useWorkbenchStore((s) => s.theme);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const ledgerDrawerOpen = useWorkbenchStore((s) => s.ledgerDrawerOpen);
	const previewOpen = useWorkbenchStore((s) => s.previewOpen);
	const jianOpen = useWorkbenchStore((s) => s.jianOpen);
	const settingsOpen = useWorkbenchStore((s) => s.settingsOpen);
	const settingsTab = useWorkbenchStore((s) => s.settingsTab);

	const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const openWorkspaceSession = useWorkbenchStore((s) => s.openWorkspaceSession);
	const setActiveSubagentRunId = useWorkbenchStore((s) => s.setActiveSubagentRunId);
	const openFolderPicker = useWorkbenchStore((s) => s.openFolderPicker);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const setSessions = useWorkbenchStore((s) => s.setSessions);
	const refreshAllWorkspaceSessions = useWorkbenchStore((s) => s.refreshAllWorkspaceSessions);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const setTheme = useWorkbenchStore((s) => s.setTheme);
	const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const setLedgerDrawerOpen = useWorkbenchStore((s) => s.setLedgerDrawerOpen);

	const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
	const [folderMenuWsId, setFolderMenuWsId] = useState<string | null>(null);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchHits, setSearchHits] = useState<SessionSearchHit[]>([]);
	const [searching, setSearching] = useState(false);
	const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [renameDraft, setRenameDraft] = useState("");
	const [creatingWsId, setCreatingWsId] = useState<string | null>(null);
	const cancelRenameRef = useRef(false);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const pendingFocusSearchRef = useRef(false);

	const utilityDrawerOpen = previewOpen || jianOpen;
	const themeToggleTitle = theme === "dark" ? "切换到浅色主题" : "切换到深色主题";
	const capabilitiesActive = settingsOpen && settingsTab === "assistants";

	// Auto-expand the active workspace folder whenever it changes
	useEffect(() => {
		if (!activeWsId) return;
		setExpandedFolders((prev) => (prev[activeWsId] ? prev : { ...prev, [activeWsId]: true }));
	}, [activeWsId]);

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
			if (isEditableElement(active) || isEditableElement(e.target as Element | null)) return;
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
		if (!folderMenuWsId && !menuSessionId) return;
		const closeMenus = () => {
			setFolderMenuWsId(null);
			setMenuSessionId(null);
		};
		window.addEventListener("click", closeMenus);
		return () => window.removeEventListener("click", closeMenus);
	}, [folderMenuWsId, menuSessionId]);

	useEffect(() => {
		if (!sidebarOpen) {
			setFolderMenuWsId(null);
			setMenuSessionId(null);
		}
	}, [sidebarOpen]);

	// Content search for active workspace (title search runs across ALL folders locally)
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
					if (!cancelled) setSearchHits(Array.isArray(res.results) ? res.results : []);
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
	const activeContentHitMap = useMemo(
		() => new Map(searchHits.map((h) => [h.sessionId, h])),
		[searchHits],
	);

	function getRowsForWorkspace(wsId: string): SessionRow[] {
		const activeSessionsMatch =
			wsId === activeWsId &&
			sessions.length > 0 &&
			sessions.every((s) => s.workspace_id === wsId);
		const rawList = activeSessionsMatch
			? sessions
			: sessionsByWorkspace[wsId] ?? (activeSessionsMatch ? sessions : []);
		if (!queryLower) {
			return rawList.map((s) => ({
				id: s.id,
				workspaceId: wsId,
				title: s.title,
				updatedAt: s.updated_at,
			}));
		}
		const out: SessionRow[] = [];
		const seen = new Set<string>();
		for (const s of rawList) {
			const hit = wsId === activeWsId ? activeContentHitMap.get(s.id) : undefined;
			const titleMatch = (s.title || "").toLowerCase().includes(queryLower);
			if (!titleMatch && !hit) continue;
			out.push({
				id: s.id,
				workspaceId: wsId,
				title: s.title,
				updatedAt: s.updated_at,
				snippet: hit?.snippet,
			});
			seen.add(s.id);
		}
		if (wsId === activeWsId) {
			for (const h of searchHits) {
				if (seen.has(h.sessionId)) continue;
				out.push({
					id: h.sessionId,
					workspaceId: wsId,
					title: h.title || "未命名会话",
					updatedAt: h.updatedAt,
					snippet: h.snippet,
				});
			}
		}
		return out;
	}

	async function handleCreateSessionInFolder(wsId: string) {
		if (!wsId || creatingWsId) return;
		setCreatingWsId(wsId);
		setExpandedFolders((prev) => ({ ...prev, [wsId]: true }));
		try {
			const res = await api.createSession(wsId, {
				roleProfile: "worker",
			});
			if (useWorkbenchStore.getState().activeWsId === wsId) {
				setSessions((prev) => [res.session, ...prev]);
				useWorkbenchStore.getState().selectSession(res.session.id);
			} else {
				await openWorkspaceSession(wsId, res.session.id);
			}
			setSearchQuery("");
			void refreshAllWorkspaceSessions();
			showToast("已新建会话");
		} catch (err) {
			showToast(`新建会话失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setCreatingWsId(null);
		}
	}

	async function handleRemoveFolder(wsId: string, wsName: string) {
		setFolderMenuWsId(null);
		if (workspaces.length <= 1) {
			showToast("至少需保留 1 个文件夹工作区");
			return;
		}
		if (!window.confirm(`确定从侧栏移除文件夹「${wsName}」吗？（不会删除本地磁盘文件）`)) {
			return;
		}
		try {
			await api.deleteWorkspace(wsId);
			const remaining = workspaces.filter((w) => w.id !== wsId);
			setWorkspaces(() => remaining);
			if (activeWsId === wsId && remaining[0]) {
				selectWorkspace(remaining[0].id);
			}
			void refreshAllWorkspaceSessions();
			showToast(`已移除工作区：${wsName}`);
		} catch (err) {
			showToast(`移除工作区失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	function handleSelectRow(row: SessionRow) {
		setMenuSessionId(null);
		setFolderMenuWsId(null);
		if (renamingId === row.id) return;
		void openWorkspaceSession(row.workspaceId, row.id).catch((err) => {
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
			if (row.workspaceId === activeWsId) {
				setSessions((prev) => prev.map((s) => (s.id === row.id ? res.session : s)));
			}
			void refreshAllWorkspaceSessions();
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

	return (
		<aside className={`sidebar${sidebarOpen ? "" : " collapsed"}`} id="sidebar">
			{sidebarOpen ? (
				<div className="sidebar-inner">
					{/* Minimal top bar: Workspaces title + Add Folder + Collapse */}
					<div className="ws-tree-header">
						<span className="ws-tree-title">工作区</span>
						<div className="ws-tree-header-actions">
							<button
								type="button"
								id="btnOpenFolderPicker"
								className="ws-add-folder-btn"
								title="添加本地文件夹作为工作区"
								onClick={openFolderPicker}
							>
								<FolderPlus size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
								<span>添加文件夹</span>
							</button>
							<button
								type="button"
								id="btnCollapseSidebar"
								className="sidebar-action-btn"
								style={{ width: 26, height: 26, minWidth: 26, flexShrink: 0 }}
								title="收起侧边栏 (Ctrl+B)"
								aria-label="收起侧边栏"
								onClick={toggleSidebar}
							>
								<PanelLeftClose size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
							</button>
						</div>
					</div>

					{/* Cross-folder session search */}
					<div className="sidebar-search">
						<Search
							className="sidebar-search-icon"
							size={13}
							strokeWidth={ICON_STROKE}
							aria-hidden="true"
						/>
						<input
							ref={searchInputRef}
							type="search"
							className="sidebar-search-input"
							value={searchQuery}
							placeholder="搜索文件夹与会话…"
							aria-label="搜索文件夹与会话"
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

					{/* Flat folder tree with nested sessions */}
					<div className="session-list" id="sessionsList">
						{workspaces.length === 0 ? (
							<div className="inspector-card" style={{ margin: "8px 4px", gap: 8 }}>
								<span className="mono-sm">尚未添加任何文件夹工作区。</span>
								<button type="button" className="btn-primary btn-sm" onClick={openFolderPicker}>
									<FolderPlus size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
									<span>添加本地文件夹</span>
								</button>
							</div>
						) : (
							workspaces.map((ws) => {
								const isActiveFolder = ws.id === activeWsId;
								const wsRows = getRowsForWorkspace(ws.id);
								const folderMatches = queryLower && ws.name.toLowerCase().includes(queryLower);
								if (queryLower && !folderMatches && wsRows.length === 0) return null;
								const isExpanded = queryLower ? true : Boolean(expandedFolders[ws.id]);
								const folderMenuOpen = folderMenuWsId === ws.id;
								const FolderIcon = isExpanded ? IconFolderOpen : IconFolderClosed;

								return (
									<div key={ws.id} className="ws-folder-group">
										<div
											className={`ws-folder-row${isActiveFolder ? " is-active" : ""}`}
											title={`${ws.name}\n${ws.root_dir}`}
											onClick={() => {
												setFolderMenuWsId(null);
												setExpandedFolders((prev) => ({ ...prev, [ws.id]: !isExpanded }));
												if (!isActiveFolder) selectWorkspace(ws.id);
											}}
										>
											<span className="ws-folder-chevron" aria-hidden="true">
												{isExpanded ? (
													<ChevronDown size={13} strokeWidth={1.8} />
												) : (
													<ChevronRight size={13} strokeWidth={1.8} />
												)}
											</span>
											<FolderIcon
												size={14}
												strokeWidth={ICON_STROKE}
												aria-hidden="true"
												style={{
													flexShrink: 0,
													color: isActiveFolder ? "var(--accent)" : "var(--text-muted)",
												}}
											/>
											<span className="ws-folder-name">{ws.name}</span>
											<span className="ws-folder-count">{wsRows.length}</span>

											<div className="ws-folder-actions" onClick={(e) => e.stopPropagation()}>
												<button
													type="button"
													className="ws-folder-icon-btn"
													title={`在「${ws.name}」新建会话`}
													aria-label={`在「${ws.name}」新建会话`}
													disabled={creatingWsId === ws.id}
													onClick={() => void handleCreateSessionInFolder(ws.id)}
												>
													<Plus size={13} strokeWidth={2} aria-hidden="true" />
												</button>
												<button
													type="button"
													className="ws-folder-icon-btn"
													title="文件夹操作"
													aria-label="文件夹操作"
													onClick={() => {
														setMenuSessionId(null);
														setFolderMenuWsId(folderMenuOpen ? null : ws.id);
													}}
												>
													<Ellipsis size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
												</button>
												{folderMenuOpen && (
													<div className="session-dropdown" role="menu">
														<button
															type="button"
															role="menuitem"
															onClick={() => {
																setFolderMenuWsId(null);
																if (!isActiveFolder) selectWorkspace(ws.id);
																openSettings("workspace");
															}}
														>
															<IconSettingsHex size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
															<span>文件夹设置</span>
														</button>
														<button
															type="button"
															role="menuitem"
															className="danger"
															onClick={() => void handleRemoveFolder(ws.id, ws.name)}
														>
															<Trash size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
															<span>从侧栏移除</span>
														</button>
													</div>
												)}
											</div>
										</div>

										{isExpanded && (
											<div className="ws-folder-children">
												{wsRows.length === 0 ? (
													<button
														type="button"
														className="ws-folder-empty-btn"
														onClick={() => void handleCreateSessionInFolder(ws.id)}
													>
														<Plus size={11} strokeWidth={1.8} aria-hidden="true" />
														<span>新建第一个会话</span>
													</button>
												) : (
													wsRows.map((row) => {
														const isActive = row.id === activeSessionId && row.workspaceId === activeWsId;
														const menuOpen = menuSessionId === row.id;
														const isRenaming = renamingId === row.id;
														const dotClass =
															isActive && isStreaming
																? " is-running"
																: isActive && wsConnected
																	? " is-done"
																	: "";
														const sessionSubagents = isActive ? subagents : [];
														return (
															<div key={row.id} className="ws-session-branch-wrap">
																<div
																	className={`session-item ws-nested-session${isActive && !activeSubagentRunId ? " active" : ""}`}
																	onClick={() => {
																		setActiveSubagentRunId(null);
																		handleSelectRow(row);
																	}}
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
																			>
																				{row.title}
																			</span>
																			<span
																				className="mono-sm"
																				style={{ fontSize: 10, flexShrink: 0, color: "var(--text-muted)" }}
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
																				setFolderMenuWsId(null);
																				setMenuSessionId(menuOpen ? null : row.id);
																			}}
																		>
																			<Ellipsis size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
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
																					<span>导出对话日志</span>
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

															{sessionSubagents.length > 0 && (
																<div className="ws-subagent-tree" role="group" aria-label="子代理会话列表">
																	{sessionSubagents.map((run) => {
																		const subActive = activeSubagentRunId === run.id;
																		const prog = subagentProgress[run.id];
																		return (
																			<button
																				key={run.id}
																				type="button"
																				className={`ws-subagent-item${subActive ? " active" : ""}`}
																				title={`${run.role} (${run.status}) · ${run.task.slice(0, 140)}`}
																				onClick={(e) => {
																					e.stopPropagation();
																					setActiveSubagentRunId(run.id);
																				}}
																			>
																				<span className={`subagent-sib-dot is-${run.status}`} />
																				<span className="ws-subagent-role">{run.role}</span>
																				<span className="ws-subagent-task">
																					{run.status === "running" && prog?.toolName
																						? prog.toolName
																						: run.task.slice(0, 34)}
																				</span>
																			</button>
																		);
																	})}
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

					{/* Quiet single-source footer: Capabilities, Settings, Terminal/Utility, Guide, Theme */}
					<div className="sidebar-footer">
						<button
							type="button"
							id="btnPanelExtensions"
							className={`sidebar-footer-btn${capabilitiesActive ? " active" : ""}`}
							style={{ width: "auto", padding: "0 8px", gap: 5, fontSize: 11.5 }}
							title="能力中心（能力包 / MCP / Skills）"
							aria-label="能力中心"
							onClick={() => openSettings("assistants")}
						>
							<IconArsenal size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
							<span>能力中心</span>
						</button>
						<button
							type="button"
							id="btnOpenSettings"
							className="sidebar-footer-btn"
							title="设置"
							aria-label="设置"
							onClick={() => openSettings("providers")}
						>
							<IconSettingsHex size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
						</button>
						<button
							type="button"
							id="btnOpenGuide"
							className="sidebar-footer-btn"
							title="上手指南"
							aria-label="打开上手指南"
							onClick={openGuide}
						>
							<IconGuideBook size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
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
								? creatingWsId
									? "正在新建会话…"
									: "快速新建会话"
								: "请先添加文件夹工作区"
						}
						disabled={!activeWsId || Boolean(creatingWsId)}
						onClick={() => activeWsId && void handleCreateSessionInFolder(activeWsId)}
					/>

					<span className="rail-sep" aria-hidden="true" />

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
						id="railCapabilities"
						icon={IconArsenal}
						title="能力中心（能力包 / MCP / Skills）"
						active={capabilitiesActive}
						onClick={() => openSettings("assistants")}
					/>
					<RailIconButton
						id="railLedger"
						icon={IconLedger}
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

					<RailIconButton
						id="railOpenGuide"
						icon={IconGuideBook}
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
						icon={IconSettingsHex}
						title="设置"
						onClick={() => openSettings("providers")}
					/>
				</div>
			)}
			{sidebarOpen && <div className="resize-handle resize-handle-right" onMouseDown={onStartResize} />}
		</aside>
	);
}
