import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, GitBranch } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { SubagentRun } from "../../types";

const MENU_VIEWPORT_MARGIN = 16;
const ROOT_KEY = "__root__";

/** Exact DSH SubagentSwitcherIcon (double up/down chevron) from @deepseek-ai/dsh-client-ui-subagent. */
function SubagentSwitcherIcon() {
	return (
		<svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
			<path
				d="M5.99951 12.7L8.95546 14.9478C9.40011 15.2859 9.62244 15.455 9.87526 15.488C9.95774 15.4988 10.0413 15.4988 10.1238 15.488C10.3766 15.455 10.5989 15.2859 11.0436 14.9478L13.9995 12.7"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
			<path
				d="M13.9995 7.7417L11.0436 5.49387C10.5989 5.15574 10.3766 4.98668 10.1238 4.95362C10.0413 4.94283 9.95775 4.94283 9.87527 4.95362C9.62245 4.98668 9.40012 5.15574 8.95547 5.49387L5.99952 7.7417"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
		</svg>
	);
}

function formatCompactDuration(startedAt: number, endedAt: number | null, now: number): string {
	const end = endedAt && Number.isFinite(endedAt) ? endedAt : now;
	const totalSeconds = Math.max(0, Math.floor((end - startedAt) / 1000));
	const minutes = Math.floor(totalSeconds / 60);
	const hours = Math.floor(minutes / 60);
	const secs = totalSeconds % 60;
	if (hours > 0) {
		return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
	}
	if (minutes > 0) {
		return `${minutes}m ${String(secs).padStart(2, "0")}s`;
	}
	return `${secs}s`;
}

function statusText(status: SubagentRun["status"]): string {
	if (status === "running") return "运行中";
	if (status === "completed") return "已完成";
	if (status === "aborted") return "已中止";
	if (status === "interrupted") return "已中断";
	return "失败";
}

function treeItems(root: HTMLElement | null): HTMLElement[] {
	if (!root) return [];
	return Array.from(root.querySelectorAll<HTMLElement>('[role="treeitem"]:not([aria-disabled="true"])'));
}

function catalogMenuPosition(trigger: HTMLElement): { top: number; left: number } {
	const rect = trigger.getBoundingClientRect();
	const width = Math.min(336, window.innerWidth - MENU_VIEWPORT_MARGIN * 2);
	return {
		top: rect.bottom + 5,
		left: Math.min(Math.max(MENU_VIEWPORT_MARGIN, rect.left), window.innerWidth - width - MENU_VIEWPORT_MARGIN),
	};
}

interface CatalogNodeItem {
	run: SubagentRun;
	displayLabel: string;
}

interface CatalogRowsProps {
	parentKey: string;
	currentRunId: string | null;
	childrenMap: Map<string, CatalogNodeItem[]>;
	subagentProgress: Record<string, { role?: string; eventType: string; toolName?: string; timestamp?: number }>;
	expanded: Set<string>;
	level: number;
	onSelectRun: (runId: string) => void;
	onOpenCanvasNode: (branchNodeId: string) => void;
	onToggleBranch: (runId: string) => void;
	onClose: () => void;
}

/** Recursive DSH-faithful catalog tree rows with 0.5px tree connector lines and live ticking metrics. */
function CatalogRows({
	parentKey,
	currentRunId,
	childrenMap,
	subagentProgress,
	expanded,
	level,
	onSelectRun,
	onOpenCanvasNode,
	onToggleBranch,
	onClose,
}: CatalogRowsProps) {
	const entries = childrenMap.get(parentKey) ?? [];
	const [now, setNow] = useState(() => Date.now());
	const hasRunning = entries.some((e) => e.run.status === "running");

	useEffect(() => {
		if (!hasRunning) return;
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [hasRunning]);

	if (entries.length === 0) {
		return <div className="dsh-sub-notice">暂无子代理</div>;
	}

	const reserveDisclosure = entries.some((e) => (childrenMap.get(e.run.id)?.length ?? 0) > 0);

	return (
		<>
			{entries.map(({ run, displayLabel }) => {
				const childEntries = childrenMap.get(run.id) ?? [];
				const hasChildren = childEntries.length > 0;
				const isCurrent = run.id === currentRunId;
				const isExpanded = expanded.has(run.id);
				const prog = subagentProgress[run.id];
				const durationLabel = formatCompactDuration(run.started_at, run.ended_at, now);
				const secondaryParts = [
					statusText(run.status),
					run.spawn_mode === "fork" ? "FORK" : null,
					(run.depth ?? 1) >= 2 ? `L${run.depth}+` : null,
					run.status === "running" && prog?.toolName ? prog.toolName : null,
					run.model ? run.model : null,
					hasChildren ? `${childEntries.length} 子分支` : null,
				].filter(Boolean);
				const secondary = secondaryParts.join(" · ");
				const shortTask = run.task.replace(/\s+/g, " ").trim();

				return (
					<div key={run.id} className="dsh-sub-node">
						<div
							role="treeitem"
							tabIndex={0}
							aria-level={level}
							aria-current={isCurrent ? "true" : undefined}
							aria-expanded={hasChildren ? isExpanded : undefined}
							className="dsh-sub-row"
							title={`${displayLabel}\n${shortTask.slice(0, 200)}`}
							onClick={() => {
								onSelectRun(run.id);
								onClose();
							}}
							onKeyDown={(e) => {
								if (e.key === "Enter" || e.key === " ") {
									e.preventDefault();
									e.stopPropagation();
									onSelectRun(run.id);
									onClose();
								} else if (e.key === "ArrowRight" && hasChildren && !isExpanded) {
									e.preventDefault();
									e.stopPropagation();
									onToggleBranch(run.id);
								} else if (e.key === "ArrowLeft" && isExpanded) {
									e.preventDefault();
									e.stopPropagation();
									onToggleBranch(run.id);
								}
							}}
						>
							{hasChildren ? (
								<button
									type="button"
									tabIndex={-1}
									className={`dsh-sub-disclosure${isExpanded ? " is-open" : ""}`}
									aria-label={isExpanded ? `折叠 ${displayLabel} 的子代理` : `展开 ${displayLabel} 的子代理`}
									onClick={(e) => {
										e.preventDefault();
										e.stopPropagation();
										onToggleBranch(run.id);
									}}
								>
									<ChevronRight size={12} strokeWidth={2} aria-hidden="true" />
								</button>
							) : (
								reserveDisclosure && <span className="dsh-sub-disclosure-space" aria-hidden="true" />
							)}

							<div className="dsh-sub-clickarea">
								<span className="dsh-sub-row-activity">
									<span className={`dsh-state-dot is-${run.status}`} />
								</span>
								<span className="dsh-sub-content">
									<span className={`dsh-sub-label${isCurrent ? " is-current" : ""}`}>
										{displayLabel}
									</span>
									<span className="dsh-sub-summary">{secondary}</span>
								</span>
								<span className="dsh-sub-metrics">
									<span className="dsh-sub-metric-top">
										{(run.depth ?? 1) >= 2
											? "L2+"
											: run.spawn_mode === "fork"
												? "FORK"
											: run.status === "running"
												? "LIVE"
												: run.status === "completed"
													? "DONE"
													: run.status === "failed"
														? "ERR"
														: "STOP"}
									</span>
									<span className="dsh-sub-metric-dur">{durationLabel}</span>
								</span>
								{run.branch_node_id && (
									<button
										type="button"
										className="dsh-sub-aside-btn"
										title="在右侧画布定位此子代理节点"
										aria-label={`定位 ${displayLabel} 画布节点`}
										onClick={(e) => {
											e.preventDefault();
											e.stopPropagation();
											onOpenCanvasNode(run.branch_node_id!);
											onClose();
										}}
										onKeyDown={(e) => e.stopPropagation()}
									>
										<GitBranch size={12} strokeWidth={1.8} aria-hidden="true" />
									</button>
								)}
							</div>
						</div>

						{hasChildren && isExpanded && (
							<div role="group" className="dsh-sub-children">
								<CatalogRows
									parentKey={run.id}
									currentRunId={currentRunId}
									childrenMap={childrenMap}
									subagentProgress={subagentProgress}
									expanded={expanded}
									level={level + 1}
									onSelectRun={onSelectRun}
									onOpenCanvasNode={onOpenCanvasNode}
									onToggleBranch={onToggleBranch}
									onClose={onClose}
								/>
							</div>
						)}
					</div>
				);
			})}
		</>
	);
}

interface CatalogDropdownProps {
	rootKey: string;
	currentRunId: string | null;
	variant: "count" | "switcher";
	displayTitle?: string;
	isAncestor?: boolean;
	onClickTitle?: () => void;
	childrenMap: Map<string, CatalogNodeItem[]>;
	subagentProgress: Record<string, { role?: string; eventType: string; toolName?: string; timestamp?: number }>;
	totalDescendantCount?: number;
	runningDescendantCount?: number;
	onSelectRun: (runId: string) => void;
	onOpenCanvasNode: (branchNodeId: string) => void;
}

/**
 * Exact DSH CatalogDropdown behavior:
 * - Hover trigger opens after 150ms; pointer leave closes after 120ms;
 * - Click pins the portaled 336px tree menu open until outside click or Escape;
 * - Full ArrowUp / ArrowDown / Home / End / Escape keyboard navigation.
 */
function CatalogDropdown({
	rootKey,
	currentRunId,
	variant,
	displayTitle,
	isAncestor,
	onClickTitle,
	childrenMap,
	subagentProgress,
	totalDescendantCount,
	runningDescendantCount,
	onSelectRun,
	onOpenCanvasNode,
}: CatalogDropdownProps) {
	const directEntries = childrenMap.get(rootKey) ?? [];
	const directCount = totalDescendantCount ?? directEntries.length;
	const runningCount =
		runningDescendantCount ?? directEntries.filter((e) => e.run.status === "running").length;

	const [open, setOpen] = useState(false);
	const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | undefined>(undefined);
	const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

	const rootRef = useRef<HTMLDivElement | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);
	const hoverOpenTimer = useRef<number | undefined>(undefined);
	const hoverCloseTimer = useRef<number | undefined>(undefined);
	const pinnedRef = useRef(false);

	const cancelHoverOpen = useCallback(() => {
		if (hoverOpenTimer.current !== undefined) {
			window.clearTimeout(hoverOpenTimer.current);
			hoverOpenTimer.current = undefined;
		}
	}, []);

	const cancelHoverClose = useCallback(() => {
		if (hoverCloseTimer.current !== undefined) {
			window.clearTimeout(hoverCloseTimer.current);
			hoverCloseTimer.current = undefined;
		}
	}, []);

	const changeOpen = useCallback(
		(next: boolean, restoreFocus = false) => {
			cancelHoverOpen();
			cancelHoverClose();
			if (next) {
				const trigger = triggerRef.current;
				if (!trigger) return;
				setOpen(true);
				setMenuPosition(catalogMenuPosition(trigger));
			} else {
				pinnedRef.current = false;
				setOpen(false);
				setMenuPosition(undefined);
				setExpanded(new Set());
			}
			if (restoreFocus) {
				queueMicrotask(() => triggerRef.current?.focus());
			}
		},
		[cancelHoverClose, cancelHoverOpen],
	);

	const scheduleHoverOpen = () => {
		cancelHoverOpen();
		cancelHoverClose();
		if (open) return;
		hoverOpenTimer.current = window.setTimeout(() => {
			hoverOpenTimer.current = undefined;
			changeOpen(true);
		}, 150);
	};

	const scheduleHoverClose = () => {
		cancelHoverOpen();
		cancelHoverClose();
		if (pinnedRef.current) return;
		hoverCloseTimer.current = window.setTimeout(() => {
			hoverCloseTimer.current = undefined;
			changeOpen(false);
		}, 120);
	};

	const toggleBranch = useCallback((runId: string) => {
		setExpanded((prev) => {
			const next = new Set(prev);
			if (next.has(runId)) next.delete(runId);
			else next.add(runId);
			return next;
		});
	}, []);

	useEffect(() => {
		if (!open) return;
		const closeOutside = (e: PointerEvent) => {
			if (
				e.target instanceof Node &&
				!rootRef.current?.contains(e.target) &&
				!menuRef.current?.contains(e.target)
			) {
				changeOpen(false);
			}
		};
		document.addEventListener("pointerdown", closeOutside);
		return () => document.removeEventListener("pointerdown", closeOutside);
	}, [open, changeOpen]);

	useEffect(() => {
		if (!open) return;
		const placeMenu = () => {
			const trigger = triggerRef.current;
			if (trigger) setMenuPosition(catalogMenuPosition(trigger));
		};
		window.addEventListener("resize", placeMenu);
		document.addEventListener("scroll", placeMenu, true);
		return () => {
			window.removeEventListener("resize", placeMenu);
			document.removeEventListener("scroll", placeMenu, true);
		};
	}, [open]);

	useEffect(() => () => {
		cancelHoverOpen();
		cancelHoverClose();
	}, [cancelHoverClose, cancelHoverOpen]);

	if (variant === "count" && directCount === 0) return null;

	const focusAt = (index: number) => {
		const items = treeItems(menuRef.current);
		if (items.length === 0) return;
		items[(index + items.length) % items.length]?.focus();
	};

	const handleKeyNavigate = (e: React.KeyboardEvent) => {
		const items = treeItems(menuRef.current);
		const index = items.indexOf(document.activeElement as HTMLElement);
		if (e.key === "Escape") {
			e.preventDefault();
			changeOpen(false, true);
		} else if (e.key === "Home") {
			e.preventDefault();
			focusAt(0);
		} else if (e.key === "End") {
			e.preventDefault();
			focusAt(items.length - 1);
		} else if (e.key === "ArrowDown") {
			e.preventDefault();
			focusAt(index + 1);
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			focusAt(index < 0 ? items.length - 1 : index - 1);
		}
	};

	const countText =
		runningCount > 0 ? `${directCount} 个子代理 · ${runningCount} 运行中` : `${directCount} 个子代理`;

	return (
		<div
			className={`dsh-sub-root${variant === "switcher" ? " is-switcher" : ""}`}
			ref={rootRef}
			onKeyDown={handleKeyNavigate}
			onMouseLeave={scheduleHoverClose}
		>
			<button
				ref={triggerRef}
				type="button"
				id={variant === "count" && rootKey === ROOT_KEY ? "btnDshSubagentCatalog" : undefined}
				className={
					variant === "switcher"
						? `dsh-sub-switcher-trigger${isAncestor ? " is-ancestor" : ""}`
						: "dsh-sub-trigger"
				}
				aria-haspopup="tree"
				aria-expanded={open}
				onMouseEnter={scheduleHoverOpen}
				onClick={
					onClickTitle
						? () => {
								cancelHoverOpen();
								if (open) changeOpen(false);
								onClickTitle();
							}
						: () => {
								cancelHoverOpen();
								cancelHoverClose();
								if (open && pinnedRef.current) {
									changeOpen(false);
								} else {
									pinnedRef.current = true;
									changeOpen(true);
								}
							}
				}
				onKeyDown={(e) => {
					if (e.key !== "ArrowDown") return;
					e.preventDefault();
					if (!open) changeOpen(true);
					queueMicrotask(() => focusAt(0));
				}}
			>
				{variant === "switcher" ? (
					<>
						<span className="dsh-sub-switcher-title">{displayTitle}</span>
						<SubagentSwitcherIcon />
					</>
				) : (
					<>
						{runningCount > 0 && (
							<span className="dsh-sub-activity-slot">
								<span className="dsh-state-dot is-running" />
							</span>
						)}
						<span>{countText}</span>
						<ChevronDown
							size={13}
							strokeWidth={1.85}
							className={open ? "dsh-sub-trigger-open" : undefined}
							aria-hidden="true"
						/>
					</>
				)}
			</button>

			{open &&
				menuPosition &&
				createPortal(
					<div
						ref={menuRef}
						className="dsh-sub-menu"
						id="dshSubagentCatalogMenu"
						style={{ top: menuPosition.top, left: menuPosition.left }}
						onMouseEnter={cancelHoverClose}
						onMouseLeave={scheduleHoverClose}
					>
						<div className="dsh-sub-menu-body" role="tree" aria-label="子代理递归目录">
							<CatalogRows
								parentKey={rootKey}
								currentRunId={currentRunId}
								childrenMap={childrenMap}
								subagentProgress={subagentProgress}
								expanded={expanded}
								level={1}
								onSelectRun={onSelectRun}
								onOpenCanvasNode={onOpenCanvasNode}
								onToggleBranch={toggleBranch}
								onClose={() => changeOpen(false)}
							/>
						</div>
					</div>,
					document.body,
				)}
		</div>
	);
}

export function SubagentHeaderLineage() {
	const sessions = useWorkbenchStore((s) => s.sessions);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const subagentProgress = useWorkbenchStore((s) => s.subagentProgress);
	const activeSubagentRunId = useWorkbenchStore((s) => s.activeSubagentRunId);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const setActiveSubagentRunId = useWorkbenchStore((s) => s.setActiveSubagentRunId);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);

	const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;

	// Build recursive parent -> children catalog map with sibling role disambiguation
	const { runById, childrenMap, labelById, totalCount, runningCount } = useMemo(() => {
		const sorted = [...subagents].sort((a, b) => a.started_at - b.started_at);
		const byId = new Map<string, SubagentRun>();
		for (const r of sorted) byId.set(r.id, r);

		const rawGroups = new Map<string, SubagentRun[]>();
		for (const r of sorted) {
			const parentKey = r.parent_run_id && byId.has(r.parent_run_id) ? r.parent_run_id : ROOT_KEY;
			const list = rawGroups.get(parentKey) ?? [];
			list.push(r);
			rawGroups.set(parentKey, list);
		}

		const cMap = new Map<string, CatalogNodeItem[]>();
		const labels = new Map<string, string>();
		for (const [pKey, group] of rawGroups.entries()) {
			const totals = new Map<string, number>();
			for (const r of group) totals.set(r.role, (totals.get(r.role) ?? 0) + 1);
			const seen = new Map<string, number>();
			cMap.set(
				pKey,
				group.map((run) => {
					const idx = (seen.get(run.role) ?? 0) + 1;
					seen.set(run.role, idx);
					const label = (totals.get(run.role) ?? 0) > 1 ? `${run.role} #${idx}` : run.role;
					labels.set(run.id, label);
					return { run, displayLabel: label };
				}),
			);
		}

		return {
			runById: byId,
			childrenMap: cMap,
			labelById: labels,
			totalCount: sorted.length,
			runningCount: sorted.filter((r) => r.status === "running").length,
		};
	}, [subagents]);

	// Walk active subagent's exact ancestor chain up to root (arbitrary tree depth)
	const lineageChain = useMemo(() => {
		if (!activeSubagentRunId) return [] as SubagentRun[];
		const chain: SubagentRun[] = [];
		const visited = new Set<string>();
		let cursor = runById.get(activeSubagentRunId);
		while (cursor && !visited.has(cursor.id)) {
			visited.add(cursor.id);
			chain.unshift(cursor);
			cursor = cursor.parent_run_id ? runById.get(cursor.parent_run_id) : undefined;
		}
		return chain;
	}, [activeSubagentRunId, runById]);

	const handleOpenCanvasNode = useCallback(
		(branchNodeId: string) => {
			if (workspaceMode === "chat") setWorkspaceMode("split");
			openNodeWindow(branchNodeId);
		},
		[openNodeWindow, setWorkspaceMode, workspaceMode],
	);

	// On root session with zero subagents, render nothing (zero wasted vertical space, exact DSH rule)
	if (totalCount === 0 && !activeSubagentRunId) {
		return null;
	}

	const rootTitle = activeSession?.title || "主会话";
	const activeLeaf = lineageChain[lineageChain.length - 1] ?? null;
	const activeLeafChildren = activeLeaf ? childrenMap.get(activeLeaf.id) ?? [] : [];

	return (
		<div className="dsh-lineage-header" id="dshSubagentHeader">
			{!activeSubagentRunId ? (
				<div className="dsh-lineage-band">
					<span className="dsh-lineage-root-title" title={rootTitle}>
						{rootTitle}
					</span>
					<CatalogDropdown
						rootKey={ROOT_KEY}
						currentRunId={null}
						variant="count"
						childrenMap={childrenMap}
						subagentProgress={subagentProgress}
						totalDescendantCount={totalCount}
						runningDescendantCount={runningCount}
						onSelectRun={(id) => setActiveSubagentRunId(id)}
						onOpenCanvasNode={handleOpenCanvasNode}
					/>
				</div>
			) : (
				<nav className="dsh-lineage-band" aria-label="子代理谱系面包屑">
					<button
						type="button"
						id="btnDshBackToRoot"
						className="dsh-lineage-ancestor-btn"
						title="返回主会话 (Esc)"
						onClick={() => setActiveSubagentRunId(null)}
					>
						{rootTitle}
					</button>

					{lineageChain.map((node, idx) => {
						const isLeaf = idx === lineageChain.length - 1;
						const parentKey = node.parent_run_id && runById.has(node.parent_run_id) ? node.parent_run_id : ROOT_KEY;
						const displayTitle = labelById.get(node.id) ?? node.role;
						return (
							<span key={node.id} className="dsh-lineage-segment">
								<span className="dsh-lineage-sep" aria-hidden="true">/</span>
								<CatalogDropdown
									rootKey={parentKey}
									currentRunId={node.id}
									variant="switcher"
									displayTitle={displayTitle}
									isAncestor={!isLeaf}
									onClickTitle={!isLeaf ? () => setActiveSubagentRunId(node.id) : undefined}
									childrenMap={childrenMap}
									subagentProgress={subagentProgress}
									onSelectRun={(id) => setActiveSubagentRunId(id)}
									onOpenCanvasNode={handleOpenCanvasNode}
								/>
							</span>
						);
					})}

					{activeLeaf && activeLeafChildren.length > 0 && (
						<CatalogDropdown
							rootKey={activeLeaf.id}
							currentRunId={null}
							variant="count"
							childrenMap={childrenMap}
							subagentProgress={subagentProgress}
							onSelectRun={(id) => setActiveSubagentRunId(id)}
							onOpenCanvasNode={handleOpenCanvasNode}
						/>
					)}
				</nav>
			)}
		</div>
	);
}
