import { useContext, type CSSProperties, type ReactNode } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { OpsCanvasFocusContext } from "./OpsCanvasFocusContext";
import type { OpsNode } from "../../types";
import { formatElapsed, parseLivePulse, shortenCompact, useLiveNow } from "./livePulse";

export interface AgentCircleNodeData extends Record<string, unknown> {
	raw: OpsNode;
	depth?: number | null;
	role?: string | null;
	rankdir?: "LR" | "TB";
	livePulse?: unknown;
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

/**
 * ● Agent circle: breathing status ring + depth badge + role pill + 2-line live pulse strip.
 * Consumes OpsCanvasFocusContext for hover/selection lineage highlight.
 */
export function AgentCircleNode({ data, selected }: NodeProps) {
	const nodeData = data as AgentCircleNodeData;
	const raw = nodeData.raw;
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
	const isTb = nodeData.rankdir === "TB";
	const pulse = parseLivePulse(meta.livePulse) ?? parseLivePulse(nodeData.livePulse);
	const taskSnippet = shortenCompact(
		pulse?.taskSnippet ||
			(typeof meta.taskSnippet === "string" && meta.taskSnippet) ||
			raw.label ||
			role,
		26,
	);
	const metaLatest = typeof meta.latestText === "string" ? meta.latestText : "";
	const doneSummary = shortenCompact(pulse?.latestText || metaLatest || raw.summary || "", 24);
	const latestText = shortenCompact(pulse?.latestText || "", 14);
	const toolName = pulse?.toolName || "";
	const now = useLiveNow(tone === "running" || tone === "waiting");
	const elapsed = pulse ? formatElapsed(pulse.startedAt, now) : "";
	const shortRole = shortenCompact(role, 12);
	const style: CSSProperties = { opacity: dimmed ? 0.42 : 1 };
	let liveLine: ReactNode;
	if (tone === "running") {
		if (latestText) {
			liveLine = (
				<>
					<span className="agent-circle-live-text">{latestText}</span>
					{toolName && <span className="agent-circle-tool-badge">🔧 {shortenCompact(toolName, 8)}</span>}
				</>
			);
		} else {
			const tool = toolName ? `🔧 ${shortenCompact(toolName, 10)} · ` : "🔧 ";
			liveLine = `${tool}第 ${pulse?.turns ?? 0} 轮${elapsed ? ` · ${elapsed}` : ""}`;
		}
	} else if (tone === "waiting") {
		liveLine = childCount > 0 ? `⏳ 等待 ${childCount} 个子节点` : "⏳ 等待子节点";
	} else if (tone === "done") {
		liveLine = `✅ ${doneSummary || "已完成"}`;
	} else if (tone === "failed") {
		liveLine = `✖ ${doneSummary || "失败"}`;
	} else {
		liveLine = doneSummary || "待命";
	}
	return (
		<div
			className={`agent-circle-node tone-${tone}${isFocus ? " is-focus" : ""}${dimmed ? " is-dimmed" : ""}${selected ? " is-selected" : ""}`}
			data-node-id={raw.id}
			data-node-kind="agent"
			data-status={raw.status}
			data-rankdir={isTb ? "TB" : "LR"}
			style={style}
			title={`${raw.label} · ${raw.status}${depth !== null ? ` · depth=${depth}` : ""}`}
		>
			{isTb ? (
				<Handle type="target" position={Position.Top} className="agent-circle-handle" />
			) : (
				<Handle type="target" position={Position.Left} className="agent-circle-handle" />
			)}
			<div className="agent-circle-ring">
				<span className="agent-circle-core">●</span>
			</div>
			{depth !== null && <span className="agent-circle-depth">d{depth}</span>}
			<div className="agent-circle-label">{shortenCompact(raw.label || raw.id, 18)}</div>
			<div className="agent-circle-role">
				<span className="agent-circle-role-pill">{shortRole}</span>
				{childCount > 0 && <span className="agent-circle-children">×{childCount}</span>}
			</div>
			<div className="agent-circle-pulse" data-pulse-tone={tone} title={`${taskSnippet}${latestText || doneSummary ? ` · ${latestText || doneSummary}` : ""}`}>
				<div className="agent-circle-task">{taskSnippet}</div>
				<div className="agent-circle-live">{liveLine}</div>
			</div>
			{isTb ? (
				<Handle type="source" position={Position.Bottom} className="agent-circle-handle" />
			) : (
				<Handle type="source" position={Position.Right} className="agent-circle-handle" />
			)}
		</div>
	);
}
