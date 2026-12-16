import { useContext, type CSSProperties } from "react";
import { Handle, Position, useViewportStore, type NodeProps } from "@xyflow/react";
import { OpsCanvasFocusContext } from "./OpsCanvasFocusContext";
import {
	ChevronsDownUp,
	ChevronsUpDown,
	Cpu,
	Crosshair,
	FileText,
	Globe,
	Layers,
	PanelRightOpen,
	Shield,
	Terminal,
	TriangleExclamationPoint,
	Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type {
	HumanVerdict,
	NodeHintItem,
	OpsNode,
	OpsNodeType,
	ReverseDomainPayload,
} from "../../types";

export interface OpsFlowNodeData extends Record<string, unknown> {
	raw: OpsNode;
	isSelected: boolean;
	isDimmed?: boolean;
	isLineageFocus?: boolean;
	onToggleGroupCollapse?: (groupNodeId: string, collapsed: boolean) => void;
}

const TYPE_LABELS: Record<OpsNodeType, string> = {
	scope: "授权范围",
	asset: "目标资产",
	intent: "待测意图",
	step: "推进步骤",
	finding: "发现漏洞",
	report: "阶段报告",
	group: "宏节点组",
	analysis: "分析节点",
};

const TYPE_ICONS: Record<OpsNodeType, LucideIcon> = {
	scope: Shield,
	asset: Globe,
	intent: Crosshair,
	step: Terminal,
	finding: TriangleExclamationPoint,
	report: FileText,
	group: Layers,
	analysis: Cpu,
};

const STATUS_LABELS: Record<string, string> = {
	unscanned: "未探测",
	scanning: "探测中",
	covered: "已覆盖",
	out_of_scope: "越界排除",
	disabled: "已关闭",
	pending: "待测试",
	in_progress: "推进中",
	running: "运行中",
	completed: "已完成",
	dropped: "已放弃",
	signal: "发现线索",
	dead_end: "死胡同",
	confirmed: "已确认",
	hypothesis: "待验证",
	verified_poc: "PoC 已验证",
	false_positive: "误报",
	open: "待处理",
};

const VERDICT_BADGES: Partial<Record<HumanVerdict, string>> = {
	confirmed: "已确认",
	refuted: "证伪",
	waived: "跳过",
};

function parseJsonObject<T extends object>(rawJson: string | undefined, fallback: T): T {
	if (!rawJson) return fallback;
	try {
		const parsed: unknown = JSON.parse(rawJson);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as T;
		}
	} catch {
		/* malformed JSON — fall back safely */
	}
	return fallback;
}

function countActiveHints(rawJson: string | undefined): number {
	if (!rawJson) return 0;
	try {
		const parsed: unknown = JSON.parse(rawJson);
		if (!Array.isArray(parsed)) return 0;
		let count = 0;
		for (const item of parsed) {
			if (!item || typeof item !== "object") continue;
			if ((item as Partial<NodeHintItem>).active === false) continue;
			count += 1;
		}
		return count;
	} catch {
		return 0;
	}
}

function statusDotTone(node: OpsNode): string {
	if (node.status === "verified_poc" || node.status === "confirmed" || node.status === "covered") {
		return "ok";
	}
	if (
		node.status === "dead_end" ||
		node.status === "false_positive" ||
		node.status === "out_of_scope"
	) {
		return "danger";
	}
	if (
		node.status === "scanning" ||
		node.status === "in_progress" ||
		node.status === "running" ||
		node.status === "signal"
	) {
		return "warn";
	}
	return "";
}

export function OpsNodeCard({ data }: NodeProps) {
	const typed = data as unknown as OpsFlowNodeData;
	const raw = typed.raw;

	const liveStream = useWorkbenchStore((s) => s.branchLiveStreams[raw.id]);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const quantizedZoom = useViewportStore((state) => Math.max(0.35, Math.round(state.transform[2] * 20) / 20));
	const isCompactZoom = quantizedZoom < 0.92;
	const focusCtx = useContext(OpsCanvasFocusContext);
	const isSelected = focusCtx.selectedNodeId === raw.id || Boolean(typed.isSelected);
	const isLineageFocus =
		(focusCtx.lineageActive && focusCtx.lineageNodeIds.has(raw.id)) || Boolean(typed.isLineageFocus);
	const isDimmed =
		(focusCtx.lineageActive && !focusCtx.lineageNodeIds.has(raw.id)) || Boolean(typed.isDimmed);

	const typeLabel = TYPE_LABELS[raw.node_type] || raw.node_type;
	const TypeIcon = TYPE_ICONS[raw.node_type] ?? Cpu;
	const statusText = STATUS_LABELS[raw.status] || raw.status;
	const statusTone = statusDotTone(raw);

	const domainPayload = parseJsonObject<ReverseDomainPayload>(raw.domain_payload_json, {});
	const semanticName = typeof domainPayload.semantic_name === "string" ? domainPayload.semantic_name.trim() : "";
	const originalName = typeof domainPayload.original_name === "string" ? domainPayload.original_name.trim() : "";
	const reAddress = typeof domainPayload.address === "string" ? domainPayload.address.trim() : "";
	const hasDualName = Boolean(semanticName || originalName);

	const activeHintsCount = countActiveHints(raw.human_hints_json);
	const summary = raw.summary?.trim() ?? "";

	const metaObj = parseJsonObject<{ memberIds?: unknown; memberCount?: unknown }>(raw.meta_json, {});
	const memberCount = Array.isArray(metaObj.memberIds)
		? metaObj.memberIds.length
		: typeof metaObj.memberCount === "number"
			? metaObj.memberCount
			: 0;

	const isGroup = raw.node_type === "group";
	const isCollapsed = raw.is_collapsed === 1;
	const isLive = Boolean(liveStream?.isLive) || raw.status === "in_progress" || raw.status === "running";
	const verdict = raw.human_verdict && raw.human_verdict !== "unreviewed" ? raw.human_verdict : null;
	const verdictLabel = verdict ? VERDICT_BADGES[verdict] ?? null : null;
	const typeMeta = isGroup ? (isCollapsed ? "已折叠" : "展开") : raw.subtype?.trim() || "";
	const hasFooter = Boolean(verdictLabel) || activeHintsCount > 0 || Boolean(reAddress) || isGroup;

	const cardClassName = [
		"ops-node-card",
		`type-${raw.node_type}`,
		isSelected ? "selected" : "",
		isLive ? "ops-node-live" : "",
		isGroup ? "ops-node-group" : "",
		verdict ? `ops-node-verdict-${verdict}` : "",
		isDimmed ? "is-dimmed" : "",
		isLineageFocus ? "is-lineage-focus" : "",
		isCompactZoom ? "is-compact-zoom" : "",
	]
		.filter(Boolean)
		.join(" ");

	return (
		<div
			className={cardClassName}
			data-node-id={raw.id}
			style={{ "--rf-zoom": String(quantizedZoom) } as CSSProperties}
		>
			<Handle type="target" position={Position.Left} className="ops-node-handle" />

			<div className="ops-node-quick-actions nodrag nopan">
				<button
					type="button"
					className="ops-node-quick-btn"
					title="深挖"
					aria-label="深挖"
					style={{ width: "auto", padding: "0 6px", gap: 3 }}
					onMouseDown={(e) => e.stopPropagation()}
					onClick={(e) => {
						e.stopPropagation();
						openNodeWindow(raw.id);
					}}
				>
					<PanelRightOpen size={11} strokeWidth={1.8} aria-hidden="true" />
					<span>深挖</span>
				</button>
				{isGroup && (
					<button
						type="button"
						className="ops-node-quick-btn"
						title={isCollapsed ? "展开宏节点" : "折叠宏节点"}
						aria-label="展开 / 折叠"
						style={{ width: "auto", padding: "0 6px", gap: 3 }}
						onMouseDown={(e) => e.stopPropagation()}
						onClick={(e) => {
							e.stopPropagation();
							typed.onToggleGroupCollapse?.(raw.id, raw.is_collapsed !== 1);
						}}
					>
						{isCollapsed ? (
							<ChevronsUpDown size={11} strokeWidth={1.8} aria-hidden="true" />
						) : (
							<ChevronsDownUp size={11} strokeWidth={1.8} aria-hidden="true" />
						)}
						<span>{isCollapsed ? "展开" : "折叠"}</span>
					</button>
				)}
			</div>

			<div className="ops-node-top">
				<span
					className="ops-node-kind"
					title={[typeLabel, typeMeta].filter(Boolean).join(" / ")}
					style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
				>
					<TypeIcon
						size={12}
						strokeWidth={1.8}
						aria-hidden="true"
						style={{ flexShrink: 0, color: "var(--node-accent)" }}
					/>
					<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
						{typeLabel}
						{typeMeta ? ` / ${typeMeta}` : ""}
					</span>
				</span>
				<div className="ops-node-badges">
					{isLive && (
						<span
							className="ops-badge-live"
							title={liveStream?.activeTool ? `正在执行：${liveStream.activeTool}` : "分支运行中"}
						>
							{liveStream?.activeTool ? (
								<>
									<Zap size={10} strokeWidth={2} aria-hidden="true" />
									<span>{liveStream.activeTool}</span>
								</>
							) : (
								"运行中"
							)}
						</span>
					)}
					<span
						className={`status-dot${statusTone ? ` ${statusTone}` : ""}`}
						title={`状态：${statusText}`}
						aria-label={`状态：${statusText}`}
						style={
							isLive
								? {
										background: "var(--cyan)",
										boxShadow: "0 0 0 3px rgba(var(--cyan-rgb), 0.16)",
									}
								: undefined
						}
					/>
				</div>
			</div>

			{hasDualName ? (
				<div
					className="ops-node-dualname"
					data-testid={`ops-node-title-${raw.id}`}
					title={[semanticName || raw.label, originalName].filter(Boolean).join(" / ")}
				>
					<span className="semantic-name">{semanticName || raw.label}</span>
					{originalName && <span className="original-name">{originalName}</span>}
				</div>
			) : (
				<div className="ops-node-title" data-testid={`ops-node-title-${raw.id}`} title={raw.label}>
					{raw.label}
				</div>
			)}

			{summary && (
				<div className="ops-node-summary" title={summary}>
					{summary}
				</div>
			)}

			{hasFooter && (
				<div
					className="ops-node-badges"
					style={{ flexWrap: "wrap", justifyContent: "flex-start", gap: 4 }}
				>
					{verdict && verdictLabel && (
						<span className={`ops-badge-verdict is-${verdict}`} data-verdict={verdict}>
							{verdictLabel}
						</span>
					)}
					{activeHintsCount > 0 && (
						<span className="ops-badge-hint" title={`人工提示 ${activeHintsCount} 条`}>
							Hint ×{activeHintsCount}
						</span>
					)}
					{reAddress && (
						<span
							className="ops-badge-re-addr"
							title={`逆向地址 ${reAddress}`}
							style={{ maxWidth: 116, overflow: "hidden", textOverflow: "ellipsis" }}
						>
							{reAddress}
						</span>
					)}
					{isGroup && (
						<span className="ops-group-count" title={`成员 ${memberCount} 个`}>
							{memberCount} 成员
						</span>
					)}
				</div>
			)}

			<Handle type="source" position={Position.Right} className="ops-node-handle" />
		</div>
	);
}
