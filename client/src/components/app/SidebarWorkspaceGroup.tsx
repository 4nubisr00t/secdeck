import type { ComponentType } from "react";
import { ChevronDown, ChevronRight, Ellipsis, Plus, Trash } from "lucide-react";
import type { Session, Workspace, WorkspaceMode } from "../../types";
import { IconFolderClosed, IconFolderOpen, IconModeBrowser, IconModeCanvas, IconModeChat, IconModeSplit, IconSettingsHex, type TacticalIconProps } from "../icons/SecDeckIcons";
import { SidebarSessionRow, resolveSessionRowStatus, type SidebarRowHandlers, type SidebarSessionRowModel } from "./SidebarSessionRow";

const ICON_STROKE = 1.65;

export type ArchivedFilter = "default" | "show" | "only";
export const ARCHIVED_FILTER_SEQUENCE: readonly ArchivedFilter[] = ["default", "show", "only"];
export const ARCHIVED_FILTER_LABELS: Record<ArchivedFilter, string> = { default: "隐藏已归档", show: "全部对话", only: "仅已归档" };
export const SIDEBAR_IDLE_FOLD_LIMIT = 5;
export const SIDEBAR_REVEAL_STEP = 5;
export const SIDEBAR_STORAGE_KEYS = { expandedFolders: "secdeck.sidebar.expandedFolders", pinnedSessionIds: "secdeck.sidebar.pinnedSessionIds", archivedFilter: "secdeck.sidebar.archivedFilter" } as const;

export function readSidebarStorage(key: string): string | null {
	try { return typeof window === "undefined" ? null : window.localStorage.getItem(key); } catch (err) { console.warn("[sidebar] 读取本地偏好失败", err); return null; }
}
export function writeSidebarStorage(key: string, value: string): void {
	try { if (typeof window !== "undefined") window.localStorage.setItem(key, value); } catch (err) { console.warn("[sidebar] 写入本地偏好失败", err); }
}

/** 解析持久化的文件夹展开表；非法 JSON / 非对象一律回退为空表。 */
export function parseExpandedFolders(raw: string | null): Record<string, boolean> {
	if (!raw) return {};
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, value]) => value === true)) as Record<string, boolean>;
	} catch (err) { console.warn("[sidebar] 解析 expandedFolders 失败", err); return {}; }
}

/** 解析持久化的置顶会话 id 列表；非法 JSON / 非数组一律回退为空数组。 */
export function parsePinnedSessionIds(raw: string | null): string[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
	} catch (err) { console.warn("[sidebar] 解析 pinnedSessionIds 失败", err); return []; }
}

export interface SessionListsState { activeWsId: string | null; sessions: Session[]; sessionsByWorkspace: Record<string, Session[]> }
/** 读取某工作区的未归档列表（活动工作区以 store.sessions 为准，与原侧栏逻辑一致）。 */
export function getStoreSessions(state: SessionListsState, wsId: string): Session[] {
	const activeMatch = wsId === state.activeWsId && state.sessions.length > 0 && state.sessions.every((s) => s.workspace_id === wsId);
	return activeMatch ? state.sessions : state.sessionsByWorkspace[wsId] ?? [];
}

/** 折叠侧栏图标轨的模式切换按钮配置。 */
export const MODE_RAIL_OPTIONS: Array<{ mode: WorkspaceMode; title: string; Icon: ComponentType<TacticalIconProps> }> = [
	{ mode: "chat", title: "对话模式 · 专注主对话 (Ctrl+1)", Icon: IconModeChat },
	{ mode: "split", title: "分屏模式 · 对话与画布并排 (Ctrl+2)", Icon: IconModeSplit },
	{ mode: "canvas", title: "画布模式 · 作战图谱全屏展开 (Ctrl+3)", Icon: IconModeCanvas },
	{ mode: "browser", title: "浏览器模式 · 人机共用 FoxProfile 视图 (Ctrl+4)", Icon: IconModeBrowser },
];

export interface RailIconButtonProps { icon: ComponentType<TacticalIconProps>; title: string; active?: boolean; disabled?: boolean; id?: string; onClick: () => void }
export function RailIconButton({ icon: Icon, title, active = false, disabled = false, id, onClick }: RailIconButtonProps) {
	return (
		<button type="button" id={id} className={`rail-icon-btn${active ? " active" : ""}`} style={disabled ? { opacity: 0.4, cursor: "not-allowed" } : undefined} title={title} aria-label={title} disabled={disabled} onClick={onClick}>
			<Icon size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
		</button>
	);
}

export interface SidebarSessionLike { id: string; updatedAt?: number; updated_at?: number; archived?: boolean | number | null }
export interface SidebarLiveLike { streaming?: boolean; activeSubagents?: number; pendingApprovals?: number; unreadDone?: boolean }

export function isSessionArchived(session: { archived?: boolean | number | null }): boolean { return Boolean(session.archived); }
export function sessionUpdatedAt(session: { updatedAt?: number; updated_at?: number }): number {
	const value = session.updatedAt ?? session.updated_at ?? 0;
	return Number.isFinite(value) ? value : 0;
}
export function parseArchivedFilter(raw: string | null | undefined): ArchivedFilter { return raw === "show" || raw === "only" || raw === "default" ? raw : "default"; }
export function nextArchivedFilter(filter: ArchivedFilter): ArchivedFilter {
	const index = ARCHIVED_FILTER_SEQUENCE.indexOf(filter);
	return ARCHIVED_FILTER_SEQUENCE[(index + 1) % ARCHIVED_FILTER_SEQUENCE.length] ?? "default";
}

/** 三态归档筛选：default 隐藏已归档 / show 全部对话 / only 仅已归档。 */
export function filterSessionsByArchived<T extends { archived?: boolean | number | null }>(sessions: readonly T[], filter: ArchivedFilter): T[] {
	if (filter === "show") return sessions.slice();
	if (filter === "only") return sessions.filter((session) => isSessionArchived(session));
	return sessions.filter((session) => !isSessionArchived(session));
}

/** 置顶区在前、普通区在后，两区各按 updated_at DESC；归档行不参与置顶。 */
export function sortSidebarSessions<T extends SidebarSessionLike>(sessions: readonly T[], pinnedIds: Iterable<string> = []): T[] {
	const pinnedSet = new Set(pinnedIds);
	const rank = (session: T): number => (!isSessionArchived(session) && pinnedSet.has(session.id) ? 0 : 1);
	return [...sessions].sort((a, b) => {
		const diffRank = rank(a) - rank(b);
		if (diffRank !== 0) return diffRank;
		const diffTime = sessionUpdatedAt(b) - sessionUpdatedAt(a);
		return diffTime !== 0 ? diffTime : String(a.id).localeCompare(String(b.id));
	});
}

export function isLiveActive(live: SidebarLiveLike | null | undefined): boolean {
	return Boolean(live) && (Boolean(live?.streaming) || (live?.activeSubagents ?? 0) > 0 || (live?.pendingApprovals ?? 0) > 0);
}

export interface SidebarFoldOptions { pinnedIds?: Iterable<string>; activeSessionId?: string | null; statusById?: Record<string, SidebarLiveLike | undefined> | null; expandedCount?: number; idleLimit?: number; bypassFolding?: boolean }
export interface SidebarFoldProjection<T> { visible: T[]; totalCount: number; pinnedCount: number; alwaysVisibleCount: number; idleCount: number; shownIdleCount: number; remainingCount: number; canCollapse: boolean; toggleLabel: string | null }

/**
 * DSH 5 条折叠投影：置顶 / 运行中 / 当前选中始终可见且不占 5 条空闲配额；
 * 其余空闲行默认最多展示 5 条，展开每次 +5，全展后 toggleLabel 变为“收起”。
 */
export function projectSidebarSessions<T extends SidebarSessionLike>(sessions: readonly T[], options: SidebarFoldOptions = {}): SidebarFoldProjection<T> {
	const pinnedSet = new Set(options.pinnedIds ?? []);
	const statusById = options.statusById ?? {};
	const limit = Math.max(0, Math.floor(options.idleLimit ?? SIDEBAR_IDLE_FOLD_LIMIT));
	const expandedCount = Math.max(0, Math.floor(options.expandedCount ?? 0));
	const sorted = sortSidebarSessions(sessions, pinnedSet);
	const isAlwaysVisible = (row: T): boolean =>
		(!isSessionArchived(row) && pinnedSet.has(row.id)) ||
		Boolean(options.activeSessionId && row.id === options.activeSessionId) ||
		isLiveActive(statusById[row.id]);
	const always: T[] = [];
	const idle: T[] = [];
	for (const row of sorted) (isAlwaysVisible(row) ? always : idle).push(row);
	const shownIdleCount = options.bypassFolding ? idle.length : Math.min(idle.length, limit + expandedCount);
	const remainingCount = idle.length - shownIdleCount;
	const canCollapse = !options.bypassFolding && expandedCount > 0;
	const toggleLabel = options.bypassFolding ? null : remainingCount > 0 ? `展开其余 (剩余 ${remainingCount} 条)` : canCollapse ? "收起" : null;
	const shownIds = new Set<string>([...always, ...idle.slice(0, shownIdleCount)].map((row) => row.id));
	return {
		visible: sorted.filter((row) => shownIds.has(row.id)),
		totalCount: sorted.length,
		pinnedCount: always.filter((row) => !isSessionArchived(row) && pinnedSet.has(row.id)).length,
		alwaysVisibleCount: always.length,
		idleCount: idle.length,
		shownIdleCount,
		remainingCount,
		canCollapse,
		toggleLabel,
	};
}

export interface SidebarWorkspaceGroupProps {
	workspace: Workspace;
	rows: SidebarSessionRowModel[];
	archivedFilter: ArchivedFilter;
	isActiveWorkspace: boolean;
	isExpanded: boolean;
	expandedCount: number;
	pinnedIds: ReadonlySet<string>;
	activeSessionId: string | null;
	statusById: Record<string, SidebarLiveLike | undefined>;
	menuSessionId: string | null;
	renamingId: string | null;
	renameDraft: string;
	creating: boolean;
	folderMenuOpen: boolean;
	searchActive: boolean;
	folderMatched: boolean;
	handlers: SidebarRowHandlers;
	onToggleFolder: () => void;
	onRevealMore: () => void;
	onCollapse: () => void;
	onCreateSession: () => void;
	onToggleFolderMenu: () => void;
	onFolderSettings: () => void;
	onRemoveFolder: () => void;
}

export function SidebarWorkspaceGroup(props: SidebarWorkspaceGroupProps) {
	const { workspace: ws, rows, archivedFilter, isActiveWorkspace, isExpanded, expandedCount, pinnedIds, activeSessionId, statusById, menuSessionId, renamingId, renameDraft, creating, folderMenuOpen, searchActive, folderMatched, handlers } = props;
	const filtered = filterSessionsByArchived(rows, archivedFilter);
	if (archivedFilter === "only" && filtered.length === 0) return null;
	if (searchActive && !folderMatched && filtered.length === 0) return null;
	const projection = projectSidebarSessions(filtered, { pinnedIds, activeSessionId, statusById, expandedCount, bypassFolding: searchActive });
	const FolderIcon = isExpanded ? IconFolderOpen : IconFolderClosed;
	const handleFoldToggle = () => {
		if (projection.remainingCount > 0) props.onRevealMore();
		else if (projection.canCollapse) props.onCollapse();
	};
	return (
		<div className="ws-folder-group" data-workspace-id={ws.id}>
			<div className={`ws-folder-row${isActiveWorkspace ? " is-active" : ""}`} title={`${ws.name}\n${ws.root_dir}`} onClick={props.onToggleFolder}>
				<span className="ws-folder-chevron" aria-hidden="true">{isExpanded ? <ChevronDown size={13} strokeWidth={1.8} /> : <ChevronRight size={13} strokeWidth={1.8} />}</span>
				<FolderIcon size={14} strokeWidth={ICON_STROKE} aria-hidden="true" style={{ flexShrink: 0, color: isActiveWorkspace ? "var(--accent)" : "var(--text-muted)" }} />
				<span className="ws-folder-name">{ws.name}</span>
				<span className="ws-folder-count">{filtered.length}</span>
				<div className="ws-folder-actions" onClick={(e) => e.stopPropagation()}>
					<button type="button" className="ws-folder-icon-btn" title={`在「${ws.name}」新建会话`} aria-label={`在「${ws.name}」新建会话`} disabled={creating} onClick={props.onCreateSession}>
						<Plus size={13} strokeWidth={2} aria-hidden="true" />
					</button>
					<button type="button" className="ws-folder-icon-btn" title="文件夹操作" aria-label="文件夹操作" onClick={props.onToggleFolderMenu}>
						<Ellipsis size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
					</button>
					{folderMenuOpen && (
						<div className="session-dropdown" role="menu">
							<button type="button" role="menuitem" onClick={props.onFolderSettings}>
								<IconSettingsHex size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
								<span>文件夹设置</span>
							</button>
							<button type="button" role="menuitem" className="danger" onClick={props.onRemoveFolder}>
								<Trash size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
								<span>从侧栏移除</span>
							</button>
						</div>
					)}
				</div>
			</div>
			{isExpanded && (
				<div className="ws-folder-children">
					{filtered.length === 0 ? (
						<button type="button" className="ws-folder-empty-btn" onClick={props.onCreateSession}>
							<Plus size={11} strokeWidth={1.8} aria-hidden="true" />
							<span>新建第一个会话</span>
						</button>
					) : (
						<>
							{projection.visible.map((row) => {
								const isRowActive = row.id === activeSessionId;
								const live = statusById[row.id];
								const status = resolveSessionRowStatus({ isActive: isRowActive, isStreaming: Boolean(live?.streaming), archived: row.archived, live });
								return (
									<SidebarSessionRow
										key={row.id}
										row={row}
										isActive={isRowActive}
										isRenaming={renamingId === row.id}
										renameDraft={renameDraft}
										menuOpen={menuSessionId === row.id}
										pinned={pinnedIds.has(row.id)}
										status={status}
										handlers={handlers}
									/>
								);
							})}
							{projection.toggleLabel && (
								<button
									type="button"
									className={`sidebar-fold-toggle${projection.canCollapse && projection.remainingCount === 0 ? " is-collapse" : ""}`}
									data-sidebar-fold-toggle="true"
									onClick={handleFoldToggle}
								>
									{projection.toggleLabel}
								</button>
							)}
						</>
					)}
				</div>
			)}
		</div>
	);
}
