import { useContext, type CSSProperties } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { OpsCanvasFocusContext } from "./OpsCanvasFocusContext";
import type { OpsNode } from "../../types";

export interface AgentCircleNodeData extends Record<string, unknown> {
	raw: OpsNode;
	depth?: number | null;
	role?: string | null;
}

type CircleTone = "running" | "waiting" | "done" | "failed" | "idle";

function statusTone(status: string): CircleTone {
	if (status === "running" || status === "in_progress") return "running";
	if (status === "waiting_children") return "waiting";
	if (["completed", "confirmed", "verified_poc", "submitted", "covered"].includes(status)) return "done";
	if (["failed", "dead_end", "aborted", "false_positive"].includes(status)) return "failed";
	return "idle";
}

function readMeta(metaJson: string | undefined): Record<string, unknown> {
	if (!metaJson) return {};
	try {
		const parsed: unknown = JSON.parse(metaJson);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function shorten(value: string, max: number): string {
	const compact = String(value || "").replace(/\s+/g, " ").trim();
	return compact.length > max ? `${compact.slice(0, Math.max(0, max - 1))}…` : compact;
}

/**
 * ● Agent circle: ring pulses by live status, shows depth badge + role pill + child count.
 * Consumes OpsCanvasFocusContext for hover/selection lineage highlight.
 */
export function AgentCircleNode({ data, selected }: NodeProps) {
	const raw = (data as AgentCircleNodeData).raw;
	const meta = readMeta(raw.meta_json);
	const focus = useContext(OpsCanvasFocusContext);
	const tone = statusTone(raw.status);
	const isFocus =
		Boolean(selected) ||
		focus.selectedNodeId === raw.id ||
		focus.lineageNodeIds.has(raw.id);
	const dimmed = focus.lineageActive && !focus.lineageNodeIds.has(raw.id) && !selected;
	const depth = typeof meta.depth === "number" ? meta.depth : null;
	const role = typeof meta.role === "string" && meta.role ? meta.role : raw.subtype || "agent";
	const childCount =
		(typeof meta.childCount === "number" ? meta.childCount : 0) ||
		(typeof meta.children === "number" ? meta.children : 0);
	const shortRole = shorten(role, 12);
	const style: CSSProperties = {
		opacity: dimmed ? 0.42 : 1,
	};
	return (
		<div
			className={`agent-circle-node tone-${tone}${isFocus ? " is-focus" : ""}${dimmed ? " is-dimmed" : ""}${selected ? " is-selected" : ""}`}
			data-node-id={raw.id}
			data-node-kind="agent"
			data-status={raw.status}
			style={style}
			title={`${raw.label} · ${raw.status}${depth !== null ? ` · depth=${depth}` : ""}`}
		>
			<Handle type="target" position={Position.Left} className="agent-circle-handle" />
			<div className="agent-circle-ring">
				<span className="agent-circle-core">●</span>
			</div>
			{depth !== null && <span className="agent-circle-depth">d{depth}</span>}
			<div className="agent-circle-label">{shorten(raw.label || raw.id, 18)}</div>
			<div className="agent-circle-role">
				<span className="agent-circle-role-pill">{shortRole}</span>
				{childCount > 0 && <span className="agent-circle-children">×{childCount}</span>}
			</div>
			<Handle type="source" position={Position.Right} className="agent-circle-handle" />
		</div>
	);
}
