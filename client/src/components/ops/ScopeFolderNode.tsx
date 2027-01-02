import { memo, useContext, useEffect, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from "@xyflow/react";
import { AlertCircle, Check, Clock, Folder, FolderOpen, Terminal, X } from "lucide-react";
import type { OpsNode } from "../../types";
import { OpsCanvasFocusContext } from "./OpsCanvasFocusContext";
import { ElapsedText, shortenCompact } from "./livePulse";
import {
	resolveScopeFolderStatus,
	type ScopeChecklistItem,
	type ScopeStatsSummary,
} from "./ops-layout";

export interface ScopeFolderNodeData extends Record<string, unknown> {
	raw: OpsNode;
	expanded?: boolean;
	active?: boolean;
	scopeStats?: ScopeStatsSummary;
	rankdir?: "LR" | "TB";
	checklist?: ScopeChecklistItem[];
	onToggleExpandScope?: (scopeId: string) => void;
	onEnterScope?: (scopeId: string) => void;
}

const MAX_CHECK_ROWS = 4;

function statusLabel(status: string): string {
	if (status === "waiting_children") return "等待子";
	if (["running", "in_progress"].includes(status)) return "运行中";
	if (["completed", "covered", "confirmed"].includes(status)) return "已完成";
	if (["failed", "dead_end"].includes(status)) return "失败";
	return status || "待命";
}

function statusGlintTone(status: string): "carmine" | "gold" | "celadon" | "neutral" {
	if (["running", "in_progress"].includes(status)) return "carmine";
	if (status === "waiting_children") return "gold";
	if (["completed", "covered", "confirmed"].includes(status)) return "celadon";
	if (["failed", "dead_end"].includes(status)) return "carmine";
	return "neutral";
}

function ChecklistRow({ item }: { item: ScopeChecklistItem }) {
	switch (item.kind) {
		case "running": {
			const tool = item.tool ? ` · ${shortenCompact(item.tool, 10)}` : "";
			return (
				<div className="scope-check-row is-running">
					<Terminal size={11.5} strokeWidth={1.9} className="scope-check-icon" aria-hidden="true" />
					<span className="scope-check-text">{`${shortenCompact(item.role, 12)}${tool}`}</span>
					{item.startedAt ? (
						<ElapsedText startedAt={item.startedAt} active className="scope-check-time" />
					) : null}
				</div>
			);
		}
		case "waiting":
			return (
				<div className="scope-check-row is-waiting">
					<Clock size={11.5} strokeWidth={1.9} className="scope-check-icon" aria-hidden="true" />
					<span className="scope-check-text">{`${shortenCompact(item.role, 12)} · 等待子节点`}</span>
				</div>
			);
		case "done":
			return (
				<div className="scope-check-row is-done">
					<Check size={11.5} strokeWidth={2.1} className="scope-check-icon" aria-hidden="true" />
					<span className="scope-check-text">{shortenCompact(item.title, 20)}</span>
				</div>
			);
		case "help":
			return (
				<div className="scope-check-row is-help">
					<AlertCircle size={11.5} strokeWidth={1.9} className="scope-check-icon" aria-hidden="true" />
					<span className="scope-check-text">{`卡点${item.title ? ` · ${shortenCompact(item.title, 14)}` : ""}`}</span>
				</div>
			);
		case "dead":
			return (
				<div className="scope-check-row is-dead">
					<X size={11.5} strokeWidth={2} className="scope-check-icon" aria-hidden="true" />
					<span className="scope-check-text">{`排除${item.title ? ` · ${shortenCompact(item.title, 14)}` : ""}`}</span>
				</div>
			);
		default:
			return null;
	}
}

/**
 * Architectural rectangle representing a Scope zone (战区).
 * Zero plastic folder tabs, zero raw emojis, centered 1px top-edge semantic glint, leaf ElapsedText.
 */
export const ScopeFolderNode = memo(function ScopeFolderNode({ data, selected }: NodeProps) {
	const nodeData = data as ScopeFolderNodeData;
	const raw = nodeData.raw;
	const focus = useContext(OpsCanvasFocusContext);
	const stats: ScopeStatsSummary = nodeData.scopeStats ?? {
		agents: 0,
		runningAgents: 0,
		waitingAgents: 0,
		failedAgents: 0,
		totalAgents: 0,
		facts: 0,
		flag: 0,
		vuln: 0,
		cred: 0,
		dead_end: 0,
		help: 0,
	};
	const expanded = Boolean(nodeData.expanded);
	const isFocus =
		Boolean(selected) ||
		focus.selectedNodeId === raw.id ||
		focus.lineageNodeIds.has(raw.id);
	const dimmed = focus.lineageActive && !focus.lineageNodeIds.has(raw.id) && !selected;
	const effectiveStatus = resolveScopeFolderStatus(raw.status, stats);
	const tone = statusGlintTone(effectiveStatus);
	const isRunning = ["running", "waiting_children", "in_progress"].includes(effectiveStatus);
	const checklist = nodeData.checklist ?? [];
	const visibleRows = checklist.slice(0, MAX_CHECK_ROWS);
	const hiddenCount = Math.max(0, checklist.length - visibleRows.length);
	const isTb = nodeData.rankdir === "TB";
	const updateNodeInternals = useUpdateNodeInternals();
	useEffect(() => {
		updateNodeInternals(raw.id);
	}, [raw.id, isTb, updateNodeInternals]);
	const style: CSSProperties = { opacity: dimmed ? 0.4 : 1 };

	const stop = (e: ReactMouseEvent) => {
		e.stopPropagation();
	};

	return (
		<div
			className={`scope-folder-node glint-${tone}${expanded ? " is-expanded" : ""}${isFocus ? " is-focus" : ""}${selected ? " is-selected" : ""}${dimmed ? " is-dimmed" : ""}`}
			data-node-id={raw.id}
			data-scope-id={raw.id}
			data-node-kind="scope-folder"
			data-rankdir={isTb ? "TB" : "LR"}
			data-expanded={expanded ? "true" : "false"}
			data-scope-status={effectiveStatus}
			style={style}
			title={`${raw.label} (${raw.id})`}
		>
			<Handle
				type="target"
				position={isTb ? Position.Top : Position.Left}
				className="scope-folder-handle"
			/>
			<div className="scope-folder-body">
				<div className="scope-folder-head">
					<span className={`scope-folder-icon tone-${tone}`} aria-hidden="true">
						{expanded ? <FolderOpen size={14} strokeWidth={1.85} /> : <Folder size={14} strokeWidth={1.85} />}
					</span>
					<span className="scope-folder-code">ZONE</span>
					<span className="scope-folder-title">{shortenCompact(raw.label || raw.id, 16)}</span>
					<span className={`scope-folder-status tone-${tone}${isRunning ? " is-running" : ""}`}>
						<span className={`scope-status-dot tone-${tone}`} aria-hidden="true" />
						<span>{statusLabel(effectiveStatus)}</span>
					</span>
				</div>

				{visibleRows.length > 0 && (
					<div className="scope-folder-checklist" data-checklist-count={checklist.length}>
						{visibleRows.map((item, idx) => (
							<ChecklistRow key={`${item.kind}-${idx}`} item={item} />
						))}
						{hiddenCount > 0 && <div className="scope-folder-more">+{hiddenCount} 更多</div>}
					</div>
				)}
			</div>

			<div className="scope-folder-actions">
				<button
					type="button"
					className="scope-folder-toggle nodrag nopan"
					data-scope-action="toggle"
					data-scope-id={raw.id}
					aria-expanded={expanded}
					title={expanded ? "收起子房间（折回单张矩形）" : "平铺内联展开子房间"}
					onMouseDown={stop}
					onClick={(e) => {
						stop(e);
						nodeData.onToggleExpandScope?.(raw.id);
					}}
				>
					{expanded ? "收起" : "展开"}
				</button>
				<div className="scope-folder-meta-right">
					<span className="scope-folder-counts" title="活跃星核数 / 证据数">
						{`●${stats.agents} · ◆${stats.facts}`}
					</span>
					<button
						type="button"
						className="scope-folder-enter nodrag nopan"
						data-scope-action="enter"
						data-scope-id={raw.id}
						title="钻入该子房间专注全屏视图"
						onMouseDown={stop}
						onClick={(e) => {
							stop(e);
							nodeData.onEnterScope?.(raw.id);
						}}
					>
						进入 →
					</button>
				</div>
			</div>
			<Handle
				type="source"
				position={isTb ? Position.Bottom : Position.Right}
				className="scope-folder-handle"
			/>
		</div>
	);
});
