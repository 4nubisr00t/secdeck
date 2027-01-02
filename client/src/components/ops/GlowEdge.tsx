import {
	BaseEdge,
	EdgeLabelRenderer,
	getBezierPath,
	type EdgeProps,
} from "@xyflow/react";
import { memo, useContext, useState, type CSSProperties } from "react";
import { OpsCanvasFocusContext } from "./OpsCanvasFocusContext";

export interface GlowEdgeData extends Record<string, unknown> {
	isLive?: boolean;
	isLineageFocus?: boolean;
	isDimmed?: boolean;
	relation?: string;
	edgeKind?: "causal" | "intel" | "message";
	count?: number;
	lastPreview?: string;
	messages?: Array<{ at?: number; preview?: string }>;
	note?: string;
}

const SHORT_RELATION_LABELS: Record<string, string> = {
	calls: "调用",
	verifies: "验证",
	references: "引用",
	contains: "包含",
	derives: "推导",
	exploits: "利用",
	depends_on: "依赖",
	leads_to: "指向",
	parent: "派生",
	summarizes: "汇总",
	proves: "证明",
	affects: "影响",
	discovers: "发现",
	executes: "执行",
	targets: "指向",
};

function hashString(input: string): number {
	let hash = 0;
	for (let i = 0; i < input.length; i += 1) {
		hash = (hash * 31 + input.charCodeAt(i)) | 0;
	}
	return Math.abs(hash);
}

function truncateLabel(value: string, maxLen: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > maxLen ? `${compact.slice(0, Math.max(0, maxLen - 1))}…` : compact;
}

/**
 * High-speed 60fps semantic edge (pure static SVG bezier + solid pill label).
 * V6 harmonized tones: causal (silver/ink hairline), intel (starlight dashed), message (gold dotted).
 */
export const GlowEdge = memo(function GlowEdge({
	id,
	source,
	target,
	sourceX,
	sourceY,
	targetX,
	targetY,
	sourcePosition,
	targetPosition,
	style,
	markerEnd,
	label,
	selected,
	data,
}: EdgeProps) {
	const [hovered, setHovered] = useState(false);
	const [pinned, setPinned] = useState(false);
	const focusCtx = useContext(OpsCanvasFocusContext);
	const glowData = (data ?? {}) as GlowEdgeData;
	const isLive =
		Boolean(glowData.isLive) ||
		focusCtx.liveNodeIds.has(source) ||
		focusCtx.liveNodeIds.has(target);
	const isLineageFocus =
		(focusCtx.lineageActive && focusCtx.lineageEdgeIds.has(id)) || Boolean(glowData.isLineageFocus);
	const isDimmed =
		(focusCtx.lineageActive && !focusCtx.lineageEdgeIds.has(id)) || Boolean(glowData.isDimmed);
	const relation = typeof glowData.relation === "string" ? glowData.relation : "";
	const edgeKind: "causal" | "intel" | "message" =
		glowData.edgeKind === "intel" || glowData.edgeKind === "message" || glowData.edgeKind === "causal"
			? glowData.edgeKind
			: relation === "message"
				? "message"
				: relation === "transfers_intel" || relation === "adopts_intel"
					? "intel"
					: "causal";
	const messageCount = typeof glowData.count === "number" && glowData.count > 0 ? glowData.count : 1;
	const intelNote =
		(typeof glowData.lastPreview === "string" && glowData.lastPreview) ||
		(typeof glowData.note === "string" && glowData.note) ||
		"";
	const endpointFocus =
		focusCtx.selectedNodeId === source ||
		focusCtx.selectedNodeId === target ||
		focusCtx.lineageNodeIds.has(source) ||
		focusCtx.lineageNodeIds.has(target);
	const intelActive = edgeKind === "intel" && (hovered || Boolean(selected) || pinned || isLineageFocus || endpointFocus);

	const [edgePath, labelX, labelY] = getBezierPath({
		sourceX,
		sourceY,
		sourcePosition,
		targetX,
		targetY,
		targetPosition,
	});

	const fullLabel =
		typeof label === "string" || typeof label === "number"
			? String(label).replace(/\s+/g, " ").trim()
			: "";
	const hasLabel = label !== undefined && label !== null && label !== false && (fullLabel.length > 0 || typeof label !== "string");
	const relationLabel = relation ? SHORT_RELATION_LABELS[relation] ?? relation : "";
	const messageLabel = `消息 ×${messageCount}`;
	const emphasized = isLineageFocus || hovered || Boolean(selected) || pinned || intelActive;
	const expandFull = hovered || Boolean(selected) || pinned;
	const showLabel = edgeKind === "message" || (hasLabel && expandFull) || (edgeKind === "intel" && (emphasized || hasLabel));
	const displayLabel =
		edgeKind === "message"
			? expandFull && intelNote
				? `${messageLabel} · ${truncateLabel(intelNote, 24)}`
				: messageLabel
			: edgeKind === "intel"
				? truncateLabel(intelNote || fullLabel || "intel", expandFull ? 36 : 16)
				: expandFull
					? fullLabel || relationLabel
					: truncateLabel(relationLabel || fullLabel, 14);
	const dimmedEdge = isDimmed && !isLineageFocus;
	const refutesEdge = edgeKind === "causal" && (relation === "refutes" || relation === "rules_out");
	const strokeColor =
		edgeKind === "intel"
			? "var(--accent-starlight)"
			: edgeKind === "message"
				? "var(--accent-gold)"
				: isLineageFocus || isLive
					? "var(--accent-gold)"
					: refutesEdge
						? "var(--text-muted)"
						: "var(--canvas-edge)";

	const edgeStyle: CSSProperties = {
		...style,
		stroke: strokeColor,
		strokeWidth: edgeKind === "intel" ? (intelActive ? 1.8 : 1.3) : edgeKind === "message" ? 1.5 : isLineageFocus ? 1.85 : 1.35,
		...(edgeKind === "intel"
			? { strokeDasharray: "5 4", opacity: intelActive ? 0.96 : 0.56 }
			: edgeKind === "message"
				? { strokeDasharray: "2 4", opacity: 0.88 }
				: refutesEdge
					? { strokeDasharray: "4 4", opacity: 0.45 }
					: {}),
		...(dimmedEdge ? { opacity: 0.24 } : {}),
	};

	const labelOffsetY = -10 + ((hashString(id) % 3) - 1) * 4;
	const labelClassName = [
		"glow-edge-label",
		"nodrag",
		"nopan",
		`is-${edgeKind}`,
		isLineageFocus ? "is-lineage-focus" : "",
		dimmedEdge ? "is-dimmed" : "",
	]
		.filter(Boolean)
		.join(" ");

	return (
		<>
			<g onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
				<path
					d={edgePath}
					fill="none"
					stroke="transparent"
					strokeWidth={14}
					className="react-flow__edge-interaction"
					onClick={() => setPinned((v) => !v)}
				/>
				<BaseEdge id={id} path={edgePath} markerEnd={markerEnd} className={`glow-edge glow-edge-${edgeKind}`} style={edgeStyle} />
			</g>
			{showLabel ? (
				<EdgeLabelRenderer>
					<div
						className={labelClassName}
						style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY + labelOffsetY}px)` }}
						title={fullLabel || relationLabel || intelNote || displayLabel}
						onMouseEnter={() => setHovered(true)}
						onMouseLeave={() => setHovered(false)}
					>
						<span>{displayLabel}</span>
					</div>
				</EdgeLabelRenderer>
			) : null}
		</>
	);
});
