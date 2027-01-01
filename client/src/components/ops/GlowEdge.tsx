import {
	BaseEdge,
	EdgeLabelRenderer,
	getBezierPath,
	useViewportStore,
	type EdgeProps,
} from "@xyflow/react";
import { useContext, useState, type CSSProperties } from "react";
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

const RELATION_STROKES: Record<string, string> = {
	proves: "rgba(var(--green-rgb), 0.58)",
	affects: "rgba(var(--danger-rgb), 0.52)",
	discovers: "rgba(var(--amber-rgb), 0.48)",
	executes: "rgba(var(--cyan-rgb), 0.48)",
	targets: "rgba(var(--cyan-rgb), 0.42)",
};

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

export function GlowEdge({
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
	// @xyflow/react v13 exposes the viewport store selector (equivalent to reading `transform[2]`).
	const zoom = useViewportStore((state) => state.transform[2]);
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

	const rawLabel = label;
	const fullLabel =
		typeof rawLabel === "string" || typeof rawLabel === "number"
			? String(rawLabel).replace(/\s+/g, " ").trim()
			: "";
	const hasLabel =
		rawLabel !== undefined &&
		rawLabel !== null &&
		rawLabel !== false &&
		(fullLabel.length > 0 || typeof rawLabel !== "string");

	const relationLabel = relation ? SHORT_RELATION_LABELS[relation] ?? relation : "";
	const messageLabel = `消息 ×${messageCount}`;
	const compactLabel = edgeKind === "message" ? messageLabel : truncateLabel(relationLabel || fullLabel, 14);
	const emphasized = isLineageFocus || hovered || Boolean(selected) || pinned || intelActive;
	const expandFull = hovered || Boolean(selected) || pinned;
	// 仅在鼠标悬停或显式选中该边时展示关系胶囊，避免静态边标签在跨层连线处遮挡中间节点标题。
	const showLabel = edgeKind === "message" || (hasLabel && expandFull) || (edgeKind === "intel" && (emphasized || hasLabel));
	const displayLabel =
		edgeKind === "message"
			? expandFull && intelNote
				? `${messageLabel} · ${truncateLabel(intelNote, 26)}`
				: messageLabel
			: edgeKind === "intel"
				? truncateLabel(intelNote || fullLabel || "intel", expandFull ? 40 : 16)
				: expandFull
					? fullLabel || compactLabel
					: compactLabel;
	const labelTitle = fullLabel || relationLabel || intelNote || compactLabel;

	const dimmedEdge = isDimmed && !isLineageFocus;
	const relationStroke = !isLineageFocus && !isLive ? RELATION_STROKES[relation] : undefined;
	const refutesEdge = edgeKind === "causal" && (relation === "refutes" || relation === "rules_out");
	const intelOpacity = intelActive ? 1 : 0.38;

	const edgeClassName = [
		"glow-edge",
		`glow-edge-${edgeKind}`,
		intelActive ? "is-intel-active" : "",
		refutesEdge ? "is-refutes" : "",
		isLive ? "glow-edge-animated edge-cyan" : "",
		isLineageFocus ? "is-lineage-focus" : "",
		dimmedEdge ? "is-dimmed" : "",
	]
		.filter(Boolean)
		.join(" ");

	const edgeStyle: CSSProperties = {
		...style,
		strokeWidth: edgeKind === "intel" ? (intelActive ? 1.9 : 1.15) : edgeKind === "message" ? 1.6 : isLineageFocus && !isLive ? 1.9 : 1.25,
		...(edgeKind === "intel"
			? {
					stroke: intelActive ? "rgba(var(--cyan-rgb), 0.96)" : "rgba(var(--cyan-rgb), 0.62)",
					strokeDasharray: "7 5",
					opacity: intelOpacity,
					...(intelActive ? { filter: "drop-shadow(0 0 5px rgba(var(--cyan-rgb), 0.4))" } : {}),
				}
			: edgeKind === "message"
				? { stroke: "rgba(167, 139, 250, 0.9)", strokeDasharray: "2 4" }
				: refutesEdge
					? { stroke: "rgba(148, 163, 184, 0.55)", strokeDasharray: "4 4" }
					: isLineageFocus && !isLive
						? {
								stroke: "var(--accent)",
								filter: "drop-shadow(0 0 5px rgba(var(--accent-rgb), 0.35))",
							}
						: relationStroke
							? { stroke: relationStroke }
							: { stroke: "rgba(255, 255, 255, 0.22)" }),
		// Dimmed edges stay visible: 0.30 dark / 0.42 light via --edge-dim-opacity token
		...(dimmedEdge ? { opacity: edgeKind === "intel" ? Math.min(intelOpacity, 0.3) : "var(--edge-dim-opacity, 0.30)" } : {}),
	};

	const labelClassName = [
		"glow-edge-label",
		"nodrag",
		"nopan",
		isLineageFocus ? "is-lineage-focus" : "",
		isLive ? "is-live" : "",
		dimmedEdge ? "is-dimmed" : "",
		edgeKind === "message" ? "is-message" : "",
		edgeKind === "intel" ? "is-intel" : "",
	]
		.filter(Boolean)
		.join(" ");

	// 每条边按 id 轻微错开纵向位置，避免汇入同一节点的标签完全叠在同一像素。
	const labelOffsetY = -10 + ((hashString(id) % 3) - 1) * 4;

	const labelStyle: CSSProperties = {
		position: "absolute",
		transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY + labelOffsetY}px)`,
		pointerEvents: "all",
		opacity: dimmedEdge ? "var(--edge-dim-opacity, 0.34)" : edgeKind === "intel" ? intelOpacity : 1,
		padding: emphasized ? "4px 9px" : "3px 7px",
		borderRadius: "var(--radius-pill)",
		border: `1px solid ${
			isLineageFocus
				? "rgba(var(--cyan-rgb), 0.5)"
				: emphasized
					? "var(--border-strong)"
					: "var(--glass-border)"
		}`,
		background: emphasized ? "var(--bg-elevated)" : "var(--glass-bg)",
		WebkitBackdropFilter: emphasized ? "none" : "var(--glass-blur)",
		backdropFilter: emphasized ? "none" : "var(--glass-blur)",
		boxShadow: isLineageFocus
			? "0 0 0 1px rgba(var(--cyan-rgb), 0.16), 0 4px 12px var(--shadow-color), var(--surface-highlight)"
			: "0 2px 8px var(--shadow-color), var(--surface-highlight)",
		color:
			edgeKind === "message"
				? "#c4b5fd"
				: edgeKind === "intel"
					? "var(--cyan)"
					: isLineageFocus
						? "var(--cyan)"
						: emphasized
							? "var(--text)"
							: "var(--text-secondary)",
		...(edgeKind === "message"
			? { border: "1px solid rgba(167, 139, 250, 0.6)", background: "rgba(76, 29, 149, 0.55)" }
			: edgeKind === "intel"
				? { border: "1px solid rgba(var(--cyan-rgb), 0.45)", background: "rgba(8, 51, 68, 0.72)" }
				: {}),
		fontFamily: "var(--font-mono)",
		fontSize: 10.5,
		fontWeight: 600,
		letterSpacing: "0.02em",
		lineHeight: 1.2,
		whiteSpace: "nowrap",
		maxWidth: emphasized ? 168 : 128,
		overflow: "hidden",
		textOverflow: "ellipsis",
		zIndex: 35,
		transition:
			"opacity 180ms ease, border-color 180ms ease, color 180ms ease, box-shadow 180ms ease",
	};

	const labelInnerStyle: CSSProperties = {
		display: "block",
		maxWidth: "100%",
		overflow: "hidden",
		textOverflow: "ellipsis",
		whiteSpace: "nowrap",
	};

	const showPhoton = isLive || isLineageFocus || hovered || Boolean(selected) || pinned || intelActive;
	const photonColor =
		edgeKind === "intel"
			? "#22d3ee"
			: edgeKind === "message"
				? "#a78bfa"
				: isLive || relation === "affects" || relation === "exploits"
			? "var(--signal-crimson, #ff2e4c)"
			: "var(--accent, #f3f4f6)";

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
				<BaseEdge
					id={id}
					path={edgePath}
					markerEnd={markerEnd}
					className={edgeClassName}
					style={edgeStyle}
				/>
				{showPhoton && !dimmedEdge && (
					<circle r={isLive ? 2.8 : 2.2} fill={photonColor} opacity={0.92}>
						<animateMotion
							dur={isLive ? "1.35s" : "2.4s"}
							repeatCount="indefinite"
							path={edgePath}
						/>
					</circle>
				)}
			</g>
			{showLabel ? (
				<EdgeLabelRenderer>
					<div
						className={labelClassName}
						style={labelStyle}
						title={labelTitle}
						onMouseEnter={() => setHovered(true)}
						onMouseLeave={() => setHovered(false)}
					>
						{displayLabel ? (
							<span style={labelInnerStyle}>{displayLabel}</span>
						) : (
							rawLabel
						)}
					</div>
				</EdgeLabelRenderer>
			) : null}
		</>
	);
}
