import { memo, useContext, useEffect, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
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
	stepsExpanded?: boolean;
	stepsLoading?: boolean;
	stepCount?: number | null;
	onToggleExpandSteps?: (agentNodeId: string) => void;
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
 * Pure circular celestial astrolabe orb for Root and child Agent nodes.
 * Crisp static SVG orbital ring with cardinal ticks, integrated depth notch,
 * optional inline decisive-step expansion pill, leaf ElapsedText timer.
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

	const ringColor = isRoot
		? "var(--accent-gold-ring)"
		: tone === "running" || tone === "failed"
			? "var(--accent-carmine-ring)"
			: tone === "waiting"
				? "var(--accent-gold-ring)"
				: tone === "done"
					? "var(--accent-celadon-ring)"
					: "var(--border-strong)";

	const tickColor = isRoot
		? "var(--accent-gold)"
		: tone === "running" || tone === "failed"
			? "var(--accent-carmine)"
			: tone === "waiting"
				? "var(--accent-gold)"
				: tone === "done"
					? "var(--accent-celadon)"
					: "var(--text-muted)";

	const renderCenterIcon = () => {
		if (isRoot) return <DedSecSigil size="sm" pixelSize={28} />;
		if (tone === "done") return <Check size={19} strokeWidth={2.1} />;
		if (tone === "waiting") return <Clock size={18} strokeWidth={1.85} />;
		if (tone === "failed") return <X size={18} strokeWidth={2.1} />;
		if (tone === "running") return <Terminal size={18} strokeWidth={1.85} />;
		return <Cpu size={18} strokeWidth={1.8} />;
	};

	const statusText = (() => {
		if (tone === "running") return toolName || (pulse?.turns ? `第 ${pulse.turns} 轮` : "执行中");
		if (tone === "waiting") return childCount > 0 ? `等待 ${childCount} 子` : "等待子节点";
		if (tone === "done") return pulse?.turns ? `已完成 · ${pulse.turns} 轮` : "已完成";
		if (tone === "failed") return "已失败";
		return "待命";
	})();

	const canExpandSteps = Boolean(
		!isRoot &&
			raw.subagent_run_id &&
			nodeData.onToggleExpandSteps &&
			(depth === null || depth >= 2 || tone === "done"),
	);
	const stepsExpanded = Boolean(nodeData.stepsExpanded);
	const stepsLoading = Boolean(nodeData.stepsLoading);
	const stepCount = typeof nodeData.stepCount === "number" && nodeData.stepCount > 0 ? nodeData.stepCount : null;

	const stop = (e: ReactMouseEvent) => e.stopPropagation();
	const style: CSSProperties = { opacity: dimmed ? 0.34 : 1 };

	return (
		<div
			className={`agent-circle-node tone-${tone}${isRoot ? " is-root" : ""}${isFocus ? " is-focus" : ""}${dimmed ? " is-dimmed" : ""}${selected ? " is-selected" : ""}${stepsExpanded ? " has-steps-open" : ""}`}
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
				<svg
					className={`agent-orb-astrolabe${tone === "running" ? " is-orbit-live" : tone === "waiting" ? " is-orbit-waiting" : ""}`}
					viewBox={isRoot ? "0 0 92 92" : "0 0 82 82"}
					aria-hidden="true"
				>
					<circle
						cx={isRoot ? 46 : 41}
						cy={isRoot ? 46 : 41}
						r={isRoot ? 40 : 35}
						fill="none"
						stroke={selected ? "var(--accent-gold)" : ringColor}
						strokeWidth={selected ? 1.25 : 1}
					/>
					<line x1={isRoot ? 46 : 41} y1="2" x2={isRoot ? 46 : 41} y2="7" stroke={tickColor} strokeWidth="1.25" />
					<line
						x1={isRoot ? 46 : 41}
						y1={isRoot ? 85 : 75}
						x2={isRoot ? 46 : 41}
						y2={isRoot ? 90 : 80}
						stroke={tickColor}
						strokeWidth="1.25"
					/>
					{(isRoot || selected) && (
						<>
							<line x1="2" y1={isRoot ? 46 : 41} x2="7" y2={isRoot ? 46 : 41} stroke={tickColor} strokeWidth="1.25" />
							<line
								x1={isRoot ? 85 : 75}
								y1={isRoot ? 46 : 41}
								x2={isRoot ? 90 : 41}
								y2={isRoot ? 46 : 41}
								stroke={tickColor}
								strokeWidth="1.25"
							/>
						</>
					)}
				</svg>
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
				{canExpandSteps && (
					<button
						type="button"
						className={`agent-step-pill nodrag nopan${stepsExpanded ? " is-open" : ""}`}
						data-agent-action="toggle-steps"
						data-node-id={raw.id}
						aria-expanded={stepsExpanded}
						disabled={stepsLoading}
						title={stepsExpanded ? "收起画布决定性步骤链" : "在画布上原地展开决定性解题步骤"}
						onMouseDown={stop}
						onClick={(e) => {
							stop(e);
							nodeData.onToggleExpandSteps?.(raw.id);
						}}
					>
						{stepsLoading ? "提取中…" : stepsExpanded ? "◇ 收起关键步" : stepCount ? `◇ 拆步 (${stepCount})` : "◇ 拆步"}
					</button>
				)}
			</div>
			<Handle
				type="source"
				position={isTb ? Position.Bottom : Position.Right}
				className={`agent-circle-handle agent-pin-out${isTb ? " agent-handle-tb-bottom" : ""}`}
			/>
		</div>
	);
});
