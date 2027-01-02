import { memo, useContext, useEffect, type CSSProperties } from "react";
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from "@xyflow/react";
import { Check, Clock, Cpu, Terminal, X } from "lucide-react";
import type { OpsNode } from "../../types";
import { DedSecSigil } from "../dedsec/DedSecSigil";
import { OpsCanvasFocusContext } from "./OpsCanvasFocusContext";
import { ElapsedText, parseLivePulse, shortenCompact } from "./livePulse";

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
 * Pure circular celestial orb for Root and child Agent nodes.
 * Zero rectangular framing, zero raw emojis, leaf-isolated ElapsedText timer.
 */
export const AgentCircleNode = memo(function AgentCircleNode({ data, selected }: NodeProps) {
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
	const depth = typeof meta.depth === "number" ? meta.depth : typeof nodeData.depth === "number" ? nodeData.depth : null;
	const isRoot = depth === 0 || meta.isRoot === true || meta.role === "root";
	const role = typeof meta.role === "string" && meta.role ? meta.role : raw.subtype || "agent";
	const childCount =
		(typeof meta.childCount === "number" ? meta.childCount : 0) ||
		(typeof meta.children === "number" ? meta.children : 0);
	const isTb = nodeData.rankdir === "TB";
	const updateNodeInternals = useUpdateNodeInternals();
	useEffect(() => {
		updateNodeInternals(raw.id);
	}, [raw.id, isTb, isRoot, updateNodeInternals]);
	const pulse = parseLivePulse(meta.livePulse) ?? parseLivePulse(nodeData.livePulse);
	const taskSnippet = shortenCompact(
		pulse?.taskSnippet ||
			(typeof meta.taskSnippet === "string" && meta.taskSnippet) ||
			raw.label ||
			role,
		22,
	);
	const metaLatest = typeof meta.latestText === "string" ? meta.latestText : "";
	const doneSummary = shortenCompact(pulse?.latestText || metaLatest || raw.summary || "", 16);
	const toolName = pulse?.toolName ? shortenCompact(pulse.toolName, 10) : "";

	const orbToneClass = isRoot
		? "tone-gold"
		: tone === "running"
			? "tone-carmine"
			: tone === "waiting"
				? "tone-gold"
				: tone === "done"
					? "tone-celadon"
					: tone === "failed"
						? "tone-carmine"
						: "tone-idle";

	const renderCenterIcon = () => {
		if (isRoot) return <DedSecSigil size="sm" pixelSize={30} />;
		if (tone === "done") return <Check size={19} strokeWidth={2} />;
		if (tone === "waiting") return <Clock size={18} strokeWidth={1.85} />;
		if (tone === "failed") return <X size={18} strokeWidth={2} />;
		if (tone === "running") return <Terminal size={18} strokeWidth={1.85} />;
		return <Cpu size={18} strokeWidth={1.8} />;
	};

	const statusText = (() => {
		if (tone === "running") return toolName || (pulse?.turns ? `第 ${pulse.turns} 轮` : "执行中");
		if (tone === "waiting") return childCount > 0 ? `等 ${childCount} 子节点` : "等待子节点";
		if (tone === "done") return doneSummary || "已完成";
		if (tone === "failed") return doneSummary || "已失败";
		return doneSummary || "待命";
	})();

	const style: CSSProperties = { opacity: dimmed ? 0.36 : 1 };

	return (
		<div
			className={`agent-circle-node tone-${tone}${isRoot ? " is-root" : ""}${isFocus ? " is-focus" : ""}${dimmed ? " is-dimmed" : ""}${selected ? " is-selected" : ""}`}
			data-node-id={raw.id}
			data-node-kind="agent"
			data-status={raw.status}
			data-rankdir={isTb ? "TB" : "LR"}
			style={style}
			title={`${raw.label} · ${raw.status}${depth !== null ? ` · depth=${depth}` : ""} · ${taskSnippet}`}
		>
			<Handle
				type="target"
				position={isTb ? Position.Top : Position.Left}
				className={`agent-circle-handle agent-pin-in${isTb ? " agent-handle-tb-top" : ""}`}
			/>
			<div className="agent-orb-shell">
				<div className={`agent-orb ${orbToneClass}${isRoot ? " is-root-orb" : ""}`}>
					{renderCenterIcon()}
					{depth !== null && <span className="agent-orb-depth">d{depth}</span>}
				</div>
			</div>
			<div className="agent-orb-caption">
				<div className="agent-orb-title">{shortenCompact(raw.label || role, 14)}</div>
				<div className={`agent-orb-sub tone-${orbToneClass}`}>
					<span className="agent-orb-sub-text">{statusText}</span>
					{tone === "running" && pulse?.startedAt ? (
						<ElapsedText startedAt={pulse.startedAt} active prefix=" · " className="agent-orb-elapsed" />
					) : null}
				</div>
			</div>
			<Handle
				type="source"
				position={isTb ? Position.Bottom : Position.Right}
				className={`agent-circle-handle agent-pin-out${isTb ? " agent-handle-tb-bottom" : ""}`}
			/>
		</div>
	);
});
