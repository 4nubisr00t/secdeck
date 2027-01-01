import { useContext, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Folder, FolderOpen } from "lucide-react";
import { OpsCanvasFocusContext } from "./OpsCanvasFocusContext";
import type { OpsNode } from "../../types";
import { resolveScopeFolderStatus, type ScopeStatsSummary } from "./ops-layout";

export interface ScopeFolderNodeData extends Record<string, unknown> {
	raw: OpsNode;
	expanded?: boolean;
	active?: boolean;
	scopeStats?: ScopeStatsSummary;
	onToggleExpandScope?: (scopeId: string) => void;
	onEnterScope?: (scopeId: string) => void;
}

function shorten(value: string, max: number): string {
	const compact = String(value || "").replace(/\s+/g, " ").trim();
	return compact.length > max ? `${compact.slice(0, Math.max(0, max - 1))}…` : compact;
}

function statusLabel(status: string): string {
	if (status === "waiting_children") return "waiting";
	if (["running", "in_progress"].includes(status)) return "running";
	if (["completed", "covered", "confirmed"].includes(status)) return "done";
	if (["failed", "dead_end"].includes(status)) return "failed";
	return status || "idle";
}

/**
 * 📁 Scope folder card: folder flap header + room name + status + stats pills.
 * Two actions: 展开/收起 = flat inline expand in the current Dagre canvas (no compound nesting);
 * 进入 → = drill into activeScopeId. Consumes read-only OpsCanvasFocusContext.
 */
export function ScopeFolderNode({ data, selected }: NodeProps) {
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
	const isRunning = ["running", "waiting_children", "in_progress"].includes(effectiveStatus);
	const style: CSSProperties = {
		opacity: dimmed ? 0.45 : 1,
	};
	const stop = (e: ReactMouseEvent) => {
		e.stopPropagation();
	};
	return (
		<div
			className={`scope-folder-node${expanded ? " is-expanded" : ""}${isFocus ? " is-focus" : ""}${selected ? " is-selected" : ""}${dimmed ? " is-dimmed" : ""}`}
			data-node-id={raw.id}
			data-scope-id={raw.id}
			data-node-kind="scope-folder"
			data-expanded={expanded ? "true" : "false"}
			data-scope-status={effectiveStatus}
			style={style}
			title={`${raw.label} (${raw.id})`}
		>
			<Handle type="target" position={Position.Left} className="scope-folder-handle" />
			<div className="scope-folder-flap" aria-hidden="true" />
			<div className="scope-folder-head">
				<span className="scope-folder-icon" aria-hidden="true">
					{expanded ? <FolderOpen size={15} strokeWidth={1.8} /> : <Folder size={15} strokeWidth={1.8} />}
				</span>
				<span className="scope-folder-title">{shorten(raw.label || raw.id, 20)}</span>
				<span className={`scope-folder-status${isRunning ? " is-running" : ""}`}>{statusLabel(effectiveStatus)}</span>
			</div>
			<div className="scope-folder-stats">
				<span className="scope-pill scope-pill-agents" title="活跃圆圈数">● {stats.agents}</span>
				<span className="scope-pill scope-pill-facts" title="Fact 方框数">■ {stats.facts}</span>
				{stats.flag > 0 && <span className="scope-pill scope-pill-flag">flag {stats.flag}</span>}
				{stats.vuln > 0 && <span className="scope-pill scope-pill-vuln">vuln {stats.vuln}</span>}
				{stats.help > 0 && <span className="scope-pill scope-pill-help">help {stats.help}</span>}
			</div>
			<div className="scope-folder-actions">
				<button
					type="button"
					className="scope-folder-toggle nodrag nopan"
					data-scope-action="toggle"
					data-scope-id={raw.id}
					aria-expanded={expanded}
					title={expanded ? "收起子房间（折回单张文件夹）" : "平铺内联展开子房间"}
					onMouseDown={stop}
					onClick={(e) => {
						stop(e);
						nodeData.onToggleExpandScope?.(raw.id);
					}}
				>
					{expanded ? "收起" : "展开"}
				</button>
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
			<Handle type="source" position={Position.Right} className="scope-folder-handle" />
		</div>
	);
}
