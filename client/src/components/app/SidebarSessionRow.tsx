import { Archive, ArchiveRestore, Ellipsis, FileDown, GitFork, Minimize2, Pencil, Pin, PinOff, Trash } from "lucide-react";
import type { SessionLiveStatus } from "../../types";

const ICON_STROKE = 1.65;

export type SidebarRowStatus = "idle" | "running" | "approval" | "unread";

/** 侧栏单行渲染模型：由 store 的 Session 与搜索命中归一化而来。 */
export interface SidebarSessionRowModel {
	id: string;
	workspaceId: string;
	title: string;
	updatedAt: number;
	snippet?: string;
	archived?: boolean;
}

export interface SidebarRowStatusInput {
	isActive: boolean;
	isStreaming: boolean;
	archived?: boolean | number | null;
	live?: Partial<SessionLiveStatus> | null;
}

/** 活跃子代理：running / waiting_children 都算占用（仍持有未完成工作）。 */
export function countActiveSubagents(runs: ReadonlyArray<{ status?: string }> | null | undefined): number {
	if (!runs) return 0;
	let count = 0;
	for (const run of runs) {
		if (run && (run.status === "running" || run.status === "waiting_children")) count += 1;
	}
	return count;
}

/**
 * 行状态优先级：待审批 > 运行中 > 未读完成 > 空闲。
 * 归档行不画任何状态点；未读只在“非当前会话”时成立。
 */
export function resolveSessionRowStatus(input: SidebarRowStatusInput): SidebarRowStatus {
	if (input.archived) return "idle";
	const live = input.live;
	if ((live?.pendingApprovals ?? 0) > 0) return "approval";
	if (live?.streaming || (input.isActive && input.isStreaming) || (live?.activeSubagents ?? 0) > 0) return "running";
	if (!input.isActive && live?.unreadDone) return "unread";
	return "idle";
}

export function formatRelativeTime(ts: number, now: number = Date.now()): string {
	if (!ts || !Number.isFinite(ts)) return "";
	const diff = now - ts;
	if (diff < 60_000) return "刚刚";
	if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
	if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
	if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d`;
	const d = new Date(ts);
	return `${d.getMonth() + 1}/${d.getDate()}`;
}

export interface SidebarRowHandlers {
	onSelect: (row: SidebarSessionRowModel) => void;
	onToggleMenu: (row: SidebarSessionRowModel) => void;
	onBeginRename: (row: SidebarSessionRowModel) => void;
	onRenameDraftChange: (value: string) => void;
	onCommitRename: (row: SidebarSessionRowModel) => void;
	onCancelRename: () => void;
	onTogglePin: (row: SidebarSessionRowModel) => void;
	onFork: (row: SidebarSessionRowModel) => void;
	onExport: (row: SidebarSessionRowModel) => void;
	onCompact: (row: SidebarSessionRowModel) => void;
	onArchiveToggle: (row: SidebarSessionRowModel) => void;
	onDelete: (row: SidebarSessionRowModel) => void;
}

export interface SidebarSessionRowProps {
	row: SidebarSessionRowModel;
	isActive: boolean;
	isRenaming: boolean;
	renameDraft: string;
	menuOpen: boolean;
	pinned: boolean;
	status: SidebarRowStatus;
	handlers: SidebarRowHandlers;
}

const STATUS_META: Record<SidebarRowStatus, { dot: string; title: string }> = {
	idle: { dot: "", title: "" },
	running: { dot: " is-running", title: "运行中" },
	approval: { dot: " is-approval", title: "待审批" },
	unread: { dot: " is-unread", title: "后台已完成" },
};

export function SidebarSessionRow({
	row,
	isActive,
	isRenaming,
	renameDraft,
	menuOpen,
	pinned,
	status,
	handlers,
}: SidebarSessionRowProps) {
	const archived = Boolean(row.archived);
	const showPin = pinned && !archived;
	const meta = STATUS_META[status];
	const tailLabel = status === "approval" ? "待审批" : formatRelativeTime(row.updatedAt);
	const rowClass = `session-item ws-nested-session${isActive ? " active" : ""}${archived ? " is-archived" : ""}${showPin ? " is-pinned" : ""}`;
	return (
		<div
			className={rowClass}
			data-session-id={row.id}
			data-status={status}
			data-archived={archived ? "true" : undefined}
			data-pinned={showPin ? "true" : undefined}
			onClick={() => {
				if (!archived) handlers.onSelect(row);
			}}
			onDoubleClick={(e) => {
				if (isRenaming) return;
				if (e.target instanceof HTMLElement && e.target.closest("button, input")) return;
				e.stopPropagation();
				handlers.onBeginRename(row);
			}}
		>
			{status !== "idle" && (
				<span className={`session-status-dot${meta.dot}`} title={meta.title} aria-hidden="true" />
			)}
			<div className="session-row-main">
				{isRenaming ? (
					<input
						className="session-rename-input"
						value={renameDraft}
						autoFocus
						aria-label="重命名会话"
						onFocus={(e) => e.currentTarget.select()}
						onClick={(e) => e.stopPropagation()}
						onChange={(e) => handlers.onRenameDraftChange(e.target.value)}
						onBlur={() => handlers.onCommitRename(row)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								e.stopPropagation();
								e.currentTarget.blur();
							} else if (e.key === "Escape") {
								e.preventDefault();
								e.stopPropagation();
								handlers.onCancelRename();
								e.currentTarget.blur();
							}
						}}
					/>
				) : (
					<div className="session-row-line">
						{showPin && (
							<Pin size={11} strokeWidth={1.9} className="session-pin-icon" aria-label="已置顶" />
						)}
						<span className="session-item-title" title={`${row.title}（双击重命名）`}>
							{row.title}
						</span>
						<span className="session-row-tail mono-sm" title={meta.title || undefined}>
							{tailLabel}
						</span>
					</div>
				)}
				{row.snippet && !isRenaming && (
					<span className="session-row-snippet mono-sm">{row.snippet}</span>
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
							handlers.onToggleMenu(row);
						}}
					>
						<Ellipsis size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
					</button>
					{menuOpen && (
						<div className="session-dropdown" role="menu" onClick={(e) => e.stopPropagation()}>
							{!archived && (
								<button type="button" role="menuitem" onClick={() => handlers.onTogglePin(row)}>
									{pinned ? (
										<PinOff size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
									) : (
										<Pin size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
									)}
									<span>{pinned ? "取消置顶" : "置顶"}</span>
								</button>
							)}
							<button type="button" role="menuitem" onClick={() => handlers.onBeginRename(row)}>
								<Pencil size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
								<span>重命名</span>
							</button>
							<button type="button" role="menuitem" onClick={() => handlers.onFork(row)}>
								<GitFork size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
								<span>派生分支</span>
							</button>
							<button type="button" role="menuitem" onClick={() => handlers.onExport(row)}>
								<FileDown size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
								<span>导出对话日志</span>
							</button>
							{isActive && (
								<button type="button" role="menuitem" onClick={() => handlers.onCompact(row)}>
									<Minimize2 size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
									<span>压缩上下文</span>
								</button>
							)}
							<button type="button" role="menuitem" onClick={() => handlers.onArchiveToggle(row)}>
								{archived ? (
									<ArchiveRestore size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
								) : (
									<Archive size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
								)}
								<span>{archived ? "取消归档" : "归档"}</span>
							</button>
							<button
								type="button"
								role="menuitem"
								className="danger"
								onClick={() => handlers.onDelete(row)}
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
}
