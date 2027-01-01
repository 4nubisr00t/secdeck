import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, FolderPlus, Moon, PanelLeftClose, PanelLeftOpen, Search, SquarePen, Sun, Terminal, X } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { Session, SessionSearchHit } from "../../types";
import { IconArsenal, IconGuideBook, IconSettingsHex } from "../icons/SecDeckIcons";
import { countActiveSubagents, type SidebarRowHandlers, type SidebarSessionRowModel } from "./SidebarSessionRow";
import {
	ARCHIVED_FILTER_LABELS, MODE_RAIL_OPTIONS, RailIconButton, SIDEBAR_REVEAL_STEP, SIDEBAR_STORAGE_KEYS, SidebarWorkspaceGroup, getStoreSessions, nextArchivedFilter, parseArchivedFilter, parseExpandedFolders, parsePinnedSessionIds, readSidebarStorage, writeSidebarStorage, type ArchivedFilter, type SidebarLiveLike,
} from "./SidebarWorkspaceGroup";

interface ChatSidebarProps {
	onNewSession: () => Promise<void>;
	onForkSession: (sessionId: string) => Promise<void>;
	onCompactSession: () => void;
	onExportSession: (sessionId?: string) => Promise<void>;
	onDeleteSession: (sessionId: string) => Promise<void>;
	onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void;
}
interface UndoArchiveToast { sessionId: string; workspaceId: string; title: string }
const ICON_STROKE = 1.65;

function isEditableElement(el: Element | null): boolean {
	if (!el) return false;
	return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el as HTMLElement).isContentEditable === true;
}

export function ChatSidebar({ onNewSession, onForkSession, onCompactSession, onExportSession, onDeleteSession, onStartResize }: ChatSidebarProps) {
	void onNewSession;
	const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const sessionsByWorkspace = useWorkbenchStore((s) => s.sessionsByWorkspace);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const isStreaming = useWorkbenchStore((s) => s.isStreaming);
	const pendingApprovals = useWorkbenchStore((s) => s.pendingApprovals);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const sessionLiveStatus = useWorkbenchStore((s) => s.sessionLiveStatus);
	const theme = useWorkbenchStore((s) => s.theme);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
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

	const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>(() => parseExpandedFolders(readSidebarStorage(SIDEBAR_STORAGE_KEYS.expandedFolders)));
	const [pinnedSessionIds, setPinnedSessionIds] = useState<string[]>(() => parsePinnedSessionIds(readSidebarStorage(SIDEBAR_STORAGE_KEYS.pinnedSessionIds)));
	const [archivedFilter, setArchivedFilter] = useState<ArchivedFilter>(() => parseArchivedFilter(readSidebarStorage(SIDEBAR_STORAGE_KEYS.archivedFilter)));
	const [archivedByWs, setArchivedByWs] = useState<Record<string, Session[]>>({});
	const [archivedLoading, setArchivedLoading] = useState(false);
	const [revealedByWs, setRevealedByWs] = useState<Record<string, number>>({});
	const [undoToast, setUndoToast] = useState<UndoArchiveToast | null>(null);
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
	const archivedFetchSeqRef = useRef(0);

	const utilityDrawerOpen = previewOpen || jianOpen;
	const themeToggleTitle = theme === "dark" ? "切换到浅色主题" : "切换到深色主题";
	const capabilitiesActive = settingsOpen && settingsTab === "assistants";

	// 持久化：展开文件夹 / 置顶会话 / 归档筛选三态
	useEffect(() => writeSidebarStorage(SIDEBAR_STORAGE_KEYS.expandedFolders, JSON.stringify(expandedFolders)), [expandedFolders]);
	useEffect(() => writeSidebarStorage(SIDEBAR_STORAGE_KEYS.pinnedSessionIds, JSON.stringify(pinnedSessionIds)), [pinnedSessionIds]);
	useEffect(() => writeSidebarStorage(SIDEBAR_STORAGE_KEYS.archivedFilter, archivedFilter), [archivedFilter]);

	// 活动工作区切换时自动展开其文件夹
	useEffect(() => {
		if (activeWsId) setExpandedFolders((prev) => (prev[activeWsId] ? prev : { ...prev, [activeWsId]: true }));
	}, [activeWsId]);

	// 切到「全部对话 / 仅已归档」时拉取 includeArchived=1，仅缓存已归档行的本地快照
	useEffect(() => {
		if (archivedFilter === "default") return;
		const seq = ++archivedFetchSeqRef.current;
		let cancelled = false;
		setArchivedLoading(true);
		void (async () => {
			try {
				const lists = await Promise.all(workspaces.map((ws) => api.listSessions(ws.id, { includeArchived: true })));
				if (cancelled || seq !== archivedFetchSeqRef.current) return;
				const next: Record<string, Session[]> = {};
				workspaces.forEach((ws, i) => { next[ws.id] = (lists[i]?.sessions ?? []).filter((s) => Boolean(s.archived)); });
				setArchivedByWs(next);
			} catch (err) { if (!cancelled) showToast(`加载归档会话失败：${err instanceof Error ? err.message : String(err)}`); }
			finally { if (!cancelled && seq === archivedFetchSeqRef.current) setArchivedLoading(false); }
		})();
		return () => { cancelled = true; };
	}, [archivedFilter, workspaces, showToast]);

	useEffect(() => {
		if (!undoToast) return;
		const timer = setTimeout(() => setUndoToast((cur) => (cur === undoToast ? null : cur)), 8000);
		return () => clearTimeout(timer);
	}, [undoToast]);

	const focusSidebarSearch = useCallback(() => {
		if (sidebarOpen) { searchInputRef.current?.focus(); searchInputRef.current?.select(); return; }
		pendingFocusSearchRef.current = true;
		toggleSidebar();
	}, [sidebarOpen, toggleSidebar]);
	useEffect(() => {
		if (!sidebarOpen || !pendingFocusSearchRef.current) return;
		pendingFocusSearchRef.current = false;
		searchInputRef.current?.focus();
		searchInputRef.current?.select();
	}, [sidebarOpen]);

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
			if (isEditableElement(document.activeElement) || isEditableElement(e.target as Element | null)) return;
			const st = useWorkbenchStore.getState();
			if (st.settingsOpen || st.commandPaletteOpen || st.guideOpen || st.newSessionModalOpen || st.folderPickerOpen) return;
			e.preventDefault(); focusSidebarSearch();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [focusSidebarSearch]);

	useEffect(() => {
		if (!folderMenuWsId && !menuSessionId) return;
		const closeMenus = () => { setFolderMenuWsId(null); setMenuSessionId(null); };
		window.addEventListener("click", closeMenus);
		return () => window.removeEventListener("click", closeMenus);
	}, [folderMenuWsId, menuSessionId]);
	useEffect(() => {
		if (!sidebarOpen) { setFolderMenuWsId(null); setMenuSessionId(null); }
	}, [sidebarOpen]);

	// 内容搜索仅覆盖活动工作区；跨文件夹标题匹配在本地完成
	useEffect(() => {
		const q = searchQuery.trim();
		if (!sidebarOpen || !activeWsId || !q) { setSearchHits([]); setSearching(false); return; }
		let cancelled = false;
		setSearching(true);
		const timer = setTimeout(() => {
			api.searchWorkspaceSessions(activeWsId, q)
				.then((res) => { if (!cancelled) setSearchHits(Array.isArray(res.results) ? res.results : []); })
				.catch(() => { if (!cancelled) setSearchHits([]); })
				.finally(() => { if (!cancelled) setSearching(false); });
		}, 180);
		return () => { cancelled = true; clearTimeout(timer); };
	}, [sidebarOpen, activeWsId, searchQuery]);

	const queryLower = searchQuery.trim().toLowerCase();
	const activeContentHitMap = useMemo(() => new Map(searchHits.map((h) => [h.sessionId, h])), [searchHits]);
	const pinnedIdSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds]);
	const liveStatusById = useMemo(() => {
		const out: Record<string, SidebarLiveLike> = {};
		for (const [sid, live] of Object.entries(sessionLiveStatus)) {
			if (sid !== activeSessionId) out[sid] = { ...live, streaming: false };
		}
		if (activeSessionId) {
			out[activeSessionId] = { streaming: isStreaming, activeSubagents: countActiveSubagents(subagents), pendingApprovals: pendingApprovals.length, unreadDone: false };
		}
		return out;
	}, [sessionLiveStatus, activeSessionId, isStreaming, subagents, pendingApprovals]);

	function getRowsForWorkspace(wsId: string): SidebarSessionRowModel[] {
		const out: SidebarSessionRowModel[] = [];
		const seen = new Set<string>();
		const push = (id: string, title: string, updatedAt: number, archived: boolean) => {
			if (seen.has(id)) return;
			const hit = wsId === activeWsId ? activeContentHitMap.get(id) : undefined;
			const label = title || "未命名会话";
			if (queryLower && !label.toLowerCase().includes(queryLower) && !hit) return;
			seen.add(id);
			out.push({ id, workspaceId: wsId, title: label, updatedAt, archived, ...(hit?.snippet ? { snippet: hit.snippet } : {}) });
		};
		for (const s of getStoreSessions({ activeWsId, sessions, sessionsByWorkspace }, wsId)) push(s.id, s.title, s.updated_at, Boolean(s.archived));
		for (const s of archivedByWs[wsId] ?? []) push(s.id, s.title, s.updated_at, true);
		if (queryLower && wsId === activeWsId) for (const h of searchHits) push(h.sessionId, h.title || "未命名会话", h.updatedAt, Boolean(h.archived));
		return out;
	}

	function resetReveal(wsId: string) {
		setRevealedByWs((prev) => ((prev[wsId] ?? 0) === 0 ? prev : { ...prev, [wsId]: 0 }));
	}

	async function handleCreateSessionInFolder(wsId: string) {
		if (!wsId || creatingWsId) return;
		setCreatingWsId(wsId);
		setExpandedFolders((prev) => ({ ...prev, [wsId]: true }));
		resetReveal(wsId);
		try {
			const res = await api.createSession(wsId, { roleProfile: "worker" });
			if (useWorkbenchStore.getState().activeWsId === wsId) { setSessions((prev) => [res.session, ...prev]); useWorkbenchStore.getState().selectSession(res.session.id); }
			else await openWorkspaceSession(wsId, res.session.id);
			setSearchQuery("");
			void refreshAllWorkspaceSessions();
			showToast("已新建会话");
		} catch (err) { showToast(`新建会话失败：${err instanceof Error ? err.message : String(err)}`); }
		finally { setCreatingWsId(null); }
	}

	async function handleRemoveFolder(wsId: string, wsName: string) {
		setFolderMenuWsId(null);
		if (workspaces.length <= 1) { showToast("至少需保留 1 个文件夹工作区"); return; }
		if (!window.confirm(`确定从侧栏移除文件夹「${wsName}」吗？（不会删除本地磁盘文件）`)) return;
		try {
			await api.deleteWorkspace(wsId);
			const remaining = workspaces.filter((w) => w.id !== wsId);
			setWorkspaces(() => remaining);
			if (activeWsId === wsId && remaining[0]) selectWorkspace(remaining[0].id);
			void refreshAllWorkspaceSessions();
			showToast(`已移除工作区：${wsName}`);
		} catch (err) { showToast(`移除工作区失败：${err instanceof Error ? err.message : String(err)}`); }
	}

	function handleToggleFolder(wsId: string, isExpanded: boolean) {
		setFolderMenuWsId(null);
		setMenuSessionId(null);
		setExpandedFolders((prev) => ({ ...prev, [wsId]: !isExpanded }));
		resetReveal(wsId); // 关闭再展开（及任何折叠切换）都恢复 5 条折叠态
		if (wsId !== activeWsId) selectWorkspace(wsId);
	}

	function handleSelectRow(row: SidebarSessionRowModel) {
		setMenuSessionId(null);
		setFolderMenuWsId(null);
		if (renamingId === row.id) return;
		setActiveSubagentRunId(null);
		void openWorkspaceSession(row.workspaceId, row.id).catch((err) => { showToast(`切换会话失败：${err instanceof Error ? err.message : String(err)}`); });
	}

	function beginRename(row: SidebarSessionRowModel) {
		setMenuSessionId(null);
		cancelRenameRef.current = false;
		setRenamingId(row.id);
		setRenameDraft(row.title);
	}
	function cancelRename() { cancelRenameRef.current = true; setRenamingId(null); }

	async function commitRename(row: SidebarSessionRowModel) {
		if (cancelRenameRef.current) { cancelRenameRef.current = false; setRenamingId(null); return; }
		if (renamingId !== row.id) return;
		const nextTitle = renameDraft.trim();
		setRenamingId(null);
		if (!nextTitle || nextTitle === row.title) return;
		try {
			const res = await api.renameSession(row.id, nextTitle);
			const st = useWorkbenchStore.getState();
			const storeList = getStoreSessions(st, row.workspaceId);
			if (storeList.some((s) => s.id === row.id)) st.replaceWorkspaceSessions(row.workspaceId, storeList.map((s) => (s.id === row.id ? res.session : s)));
			setArchivedByWs((prev) => {
				const list = prev[row.workspaceId];
				return list?.some((s) => s.id === row.id) ? { ...prev, [row.workspaceId]: list.map((s) => (s.id === row.id ? res.session : s)) } : prev;
			});
			void refreshAllWorkspaceSessions();
			showToast("已重命名会话");
		} catch (err) { showToast(`重命名失败：${err instanceof Error ? err.message : String(err)}`); }
	}

	async function handleSetArchived(row: SidebarSessionRowModel, archived: boolean) {
		try {
			const res = await api.renameSession(row.id, { archived });
			const st = useWorkbenchStore.getState();
			const storeList = getStoreSessions(st, row.workspaceId);
			const without = storeList.filter((s) => s.id !== row.id);
			const nextStore = archived ? without : [res.session, ...without];
			st.replaceWorkspaceSessions(row.workspaceId, nextStore);
			setArchivedByWs((prev) => {
				const cur = (prev[row.workspaceId] ?? []).filter((s) => s.id !== row.id);
				return { ...prev, [row.workspaceId]: archived ? [res.session, ...cur] : cur };
			});
			if (!archived) { setUndoToast((prev) => (prev?.sessionId === row.id ? null : prev)); showToast("已取消归档"); return; }
			setPinnedSessionIds((prev) => (prev.includes(row.id) ? prev.filter((id) => id !== row.id) : prev));
			if (st.activeSessionId === row.id) st.selectSession(nextStore[0]?.id ?? null);
			setUndoToast({ sessionId: row.id, workspaceId: row.workspaceId, title: res.session.title || row.title });
		} catch (err) { showToast(`${archived ? "归档" : "取消归档"}失败：${err instanceof Error ? err.message : String(err)}`); }
	}

	function handleUndoArchive() {
		const pending = undoToast;
		if (!pending) return;
		setUndoToast(null);
		void handleSetArchived({ id: pending.sessionId, workspaceId: pending.workspaceId, title: pending.title, updatedAt: Date.now() }, false);
	}

	function handleTogglePin(row: SidebarSessionRowModel) {
		setMenuSessionId(null);
		setPinnedSessionIds((prev) => (prev.includes(row.id) ? prev.filter((id) => id !== row.id) : [row.id, ...prev]));
	}

	function handleCycleArchivedFilter() {
		setFolderMenuWsId(null);
		setMenuSessionId(null);
		setArchivedFilter((prev) => nextArchivedFilter(prev));
	}

	const rowHandlers: SidebarRowHandlers = {
		onSelect: handleSelectRow,
		onToggleMenu: (row) => { setFolderMenuWsId(null); setMenuSessionId((prev) => (prev === row.id ? null : row.id)); },
		onBeginRename: beginRename,
		onRenameDraftChange: setRenameDraft,
		onCommitRename: (row) => void commitRename(row),
		onCancelRename: cancelRename,
		onTogglePin: handleTogglePin,
		onFork: (row) => { setMenuSessionId(null); void onForkSession(row.id); },
		onExport: (row) => { setMenuSessionId(null); void onExportSession(row.id); },
		onCompact: () => { setMenuSessionId(null); onCompactSession(); },
		onArchiveToggle: (row) => { setMenuSessionId(null); void handleSetArchived(row, !row.archived); },
		onDelete: (row) => { setMenuSessionId(null); setArchivedByWs((prev) => { const list = prev[row.workspaceId]; return list?.some((s) => s.id === row.id) ? { ...prev, [row.workspaceId]: list.filter((s) => s.id !== row.id) } : prev; }); void onDeleteSession(row.id); },
	};

	const rowsByWs = new Map<string, SidebarSessionRowModel[]>();
	for (const ws of workspaces) rowsByWs.set(ws.id, getRowsForWorkspace(ws.id));
	const archivedTotal = archivedFilter === "only" ? [...rowsByWs.values()].reduce((sum, list) => sum + list.filter((r) => r.archived).length, 0) : 0;

	return (
		<aside className={`sidebar${sidebarOpen ? "" : " collapsed"}`} id="sidebar">
			{sidebarOpen ? (
				<div className="sidebar-inner">
					<div className="ws-tree-header">
						<span className="ws-tree-title">工作区</span>
						<div className="ws-tree-header-actions">
							<button type="button" id="btnSidebarFilter" className="ws-filter-btn" data-filter={archivedFilter} title={`归档筛选：${ARCHIVED_FILTER_LABELS[archivedFilter]}（点击切换）`} aria-label={`归档筛选：${ARCHIVED_FILTER_LABELS[archivedFilter]}`} onClick={handleCycleArchivedFilter}><Archive size={12} strokeWidth={ICON_STROKE} aria-hidden="true" /><span className="ws-filter-label">{ARCHIVED_FILTER_LABELS[archivedFilter]}</span></button>
							<button type="button" id="btnOpenFolderPicker" className="ws-add-folder-btn" title="添加本地文件夹作为工作区" onClick={openFolderPicker}><FolderPlus size={13} strokeWidth={ICON_STROKE} aria-hidden="true" /><span>添加文件夹</span></button>
							<button type="button" id="btnCollapseSidebar" className="sidebar-action-btn" style={{ width: 26, height: 26, minWidth: 26, flexShrink: 0 }} title="收起侧边栏 (Ctrl+B)" aria-label="收起侧边栏" onClick={toggleSidebar}><PanelLeftClose size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /></button>
						</div>
					</div>

					<div className="sidebar-search">
						<Search className="sidebar-search-icon" size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
						<input ref={searchInputRef} type="search" className="sidebar-search-input" value={searchQuery} placeholder="搜索文件夹与会话…" aria-label="搜索文件夹与会话" onChange={(e) => setSearchQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { setSearchQuery(""); e.currentTarget.blur(); } }} />
						{searching ? <span className="mono-sm" style={{ fontSize: 9.5, color: "var(--text-muted)", flexShrink: 0 }}>…</span> : searchQuery ? (
							<button type="button" className="session-menu-btn" style={{ opacity: 1, width: 22, height: 22 }} title="清除搜索" aria-label="清除搜索" onClick={() => setSearchQuery("")}><X size={13} strokeWidth={ICON_STROKE} aria-hidden="true" /></button>
						) : <span className="sidebar-search-kbd">/</span>}
					</div>

					<div className="session-list" id="sessionsList">
						{workspaces.length === 0 ? (
							<div className="inspector-card" style={{ margin: "8px 4px", gap: 8 }}>
								<span className="mono-sm">尚未添加任何文件夹工作区。</span>
								<button type="button" className="btn-primary btn-sm" onClick={openFolderPicker}><FolderPlus size={14} strokeWidth={ICON_STROKE} aria-hidden="true" /><span>添加本地文件夹</span></button>
							</div>
						) : archivedFilter === "only" && !archivedLoading && archivedTotal === 0 ? (
							<div className="session-empty-state">
								<span className="session-empty-title">暂无已归档会话</span>
								<button type="button" id="btnShowOtherSessions" className="session-empty-action" onClick={() => setArchivedFilter("default")}>查看其他会话</button>
							</div>
						) : (
							workspaces.map((ws) => {
								const folderMatched = Boolean(queryLower) && ws.name.toLowerCase().includes(queryLower);
								const isExpanded = queryLower ? true : Boolean(expandedFolders[ws.id]);
								const folderMenuOpen = folderMenuWsId === ws.id;
								return (
									<SidebarWorkspaceGroup key={ws.id} workspace={ws} rows={rowsByWs.get(ws.id) ?? []} archivedFilter={archivedFilter} isActiveWorkspace={ws.id === activeWsId} isExpanded={isExpanded} expandedCount={revealedByWs[ws.id] ?? 0} pinnedIds={pinnedIdSet} activeSessionId={activeSessionId} statusById={liveStatusById} menuSessionId={menuSessionId} renamingId={renamingId} renameDraft={renameDraft} creating={creatingWsId === ws.id} folderMenuOpen={folderMenuOpen} searchActive={Boolean(queryLower)} folderMatched={folderMatched} handlers={rowHandlers}
										onToggleFolder={() => handleToggleFolder(ws.id, isExpanded)}
										onRevealMore={() => setRevealedByWs((prev) => ({ ...prev, [ws.id]: (prev[ws.id] ?? 0) + SIDEBAR_REVEAL_STEP }))}
										onCollapse={() => resetReveal(ws.id)}
										onCreateSession={() => void handleCreateSessionInFolder(ws.id)}
										onToggleFolderMenu={() => { setMenuSessionId(null); setFolderMenuWsId(folderMenuOpen ? null : ws.id); }}
										onFolderSettings={() => { setFolderMenuWsId(null); if (ws.id !== activeWsId) selectWorkspace(ws.id); openSettings("workspace"); }}
										onRemoveFolder={() => void handleRemoveFolder(ws.id, ws.name)}
									/>
								);
							})
						)}
					</div>

					{undoToast && (
						<div className="sidebar-undo-toast" role="status" aria-live="polite"><span className="sidebar-undo-toast-text">已归档「{undoToast.title}」</span><button type="button" className="sidebar-undo-toast-action" onClick={handleUndoArchive}>撤销</button></div>
					)}

					<div className="sidebar-footer">
						<button type="button" id="btnPanelExtensions" className={`sidebar-footer-btn${capabilitiesActive ? " active" : ""}`} style={{ width: "auto", padding: "0 8px", gap: 5, fontSize: 11.5 }} title="能力中心（能力包 / MCP / Skills）" aria-label="能力中心" onClick={() => openSettings("assistants")}><IconArsenal size={14} strokeWidth={ICON_STROKE} aria-hidden="true" /><span>能力中心</span></button>
						<button type="button" id="btnOpenSettings" className="sidebar-footer-btn" title="设置" aria-label="设置" onClick={() => openSettings("providers")}><IconSettingsHex size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /></button>
						<button type="button" id="btnOpenGuide" className="sidebar-footer-btn" title="上手指南" aria-label="打开上手指南" onClick={openGuide}><IconGuideBook size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /></button>
						<span className="sidebar-footer-spacer" />
						<button type="button" id="btnThemeToggle" className="sidebar-footer-btn" title={themeToggleTitle} aria-label={themeToggleTitle} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <Sun size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /> : <Moon size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}</button>
					</div>
				</div>
			) : (
				<div className="sidebar-rail" id="sidebarRail" role="toolbar" aria-label="侧栏快捷图标轨" aria-orientation="vertical">
					<RailIconButton id="railExpandSidebar" icon={PanelLeftOpen} title="展开侧边栏 (Ctrl+B)" onClick={toggleSidebar} />
					<RailIconButton id="railNewSession" icon={SquarePen} title={activeWsId ? (creatingWsId ? "正在新建会话…" : "快速新建会话") : "请先添加文件夹工作区"} disabled={!activeWsId || Boolean(creatingWsId)} onClick={() => activeWsId && void handleCreateSessionInFolder(activeWsId)} />
					<span className="rail-sep" aria-hidden="true" />
					{MODE_RAIL_OPTIONS.map((opt) => (
						<RailIconButton key={opt.mode} icon={opt.Icon} title={opt.title} active={workspaceMode === opt.mode} onClick={() => setWorkspaceMode(opt.mode)} />
					))}
					<span className="rail-sep" aria-hidden="true" />
					<RailIconButton id="railCapabilities" icon={IconArsenal} title="能力中心（能力包 / MCP / Skills）" active={capabilitiesActive} onClick={() => openSettings("assistants")} />
					<RailIconButton id="railUtilityDrawer" icon={Terminal} title={utilityDrawerOpen ? "收起实用抽屉" : "实用抽屉（终端 / 文件 / 浏览器）"} active={utilityDrawerOpen} onClick={() => { const st = useWorkbenchStore.getState(); if (st.previewOpen || st.jianOpen) useWorkbenchStore.setState({ previewOpen: false, jianOpen: false }); else st.openPreview("terminal"); }} />
					<span className="rail-spacer" aria-hidden="true" />
					<RailIconButton id="railOpenGuide" icon={IconGuideBook} title="上手指南" onClick={openGuide} />
					<RailIconButton id="railThemeToggle" icon={theme === "dark" ? Sun : Moon} title={themeToggleTitle} onClick={() => setTheme(theme === "dark" ? "light" : "dark")} />
					<RailIconButton id="railOpenSettings" icon={IconSettingsHex} title="设置" onClick={() => openSettings("providers")} />
				</div>
			)}
			{sidebarOpen && <div className="resize-handle resize-handle-right" onMouseDown={onStartResize} />}
		</aside>
	);
}
