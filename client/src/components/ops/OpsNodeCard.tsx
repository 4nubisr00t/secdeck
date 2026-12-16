import { Handle, Position, type NodeProps } from "@xyflow/react";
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
	verified_poc: "PoC已验证",
	false_positive: "误报",
};

const VERDICT_BADGES: Partial<Record<HumanVerdict, string>> = {
	confirmed: "✅ 已确认",
	refuted: "❌ 证伪",
	waived: "⏭️ 跳过",
};

const BRANCH_COLORS = ["#38bdf8", "#a78bfa", "#34d399", "#f472b6", "#fbbf24", "#fb923c"];

function branchColor(seed: string): string {
	let hash = 0;
	for (let i = 0; i < seed.length; i += 1) {
		hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
	}
	return BRANCH_COLORS[hash % BRANCH_COLORS.length];
}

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

function badgeTone(node: OpsNode): string {
	if (node.status === "verified_poc" || node.status === "confirmed" || node.status === "covered") return "ok";
	if (node.status === "dead_end" || node.status === "false_positive" || node.status === "out_of_scope") return "danger";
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

	const typeLabel = TYPE_LABELS[raw.node_type] || raw.node_type;
	const statusText = STATUS_LABELS[raw.status] || raw.status;

	const domainPayload = parseJsonObject<ReverseDomainPayload>(raw.domain_payload_json, {});
	const semanticName = typeof domainPayload.semantic_name === "string" ? domainPayload.semantic_name.trim() : "";
	const originalName = typeof domainPayload.original_name === "string" ? domainPayload.original_name.trim() : "";
	const reAddress = typeof domainPayload.address === "string" ? domainPayload.address.trim() : "";
	const hasDualName = Boolean(semanticName || originalName);

	const activeHintsCount = countActiveHints(raw.human_hints_json);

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

	const branchSeed = raw.subagent_run_id || "";
	const branchTint = branchSeed ? branchColor(branchSeed) : "";

	const cardClassName = [
		"ops-node-card",
		`type-${raw.node_type}`,
		typed.isSelected ? "selected" : "",
		isLive ? "ops-node-live" : "",
		isGroup ? "ops-node-group" : "",
		verdict ? `ops-node-verdict-${verdict}` : "",
	]
		.filter(Boolean)
		.join(" ");

	return (
		<div className={cardClassName} style={branchTint ? { borderTopColor: branchTint } : undefined}>
			<Handle type="target" position={Position.Left} className="ops-node-handle" />

			<div className="ops-node-quick-actions nodrag nopan">
				<button
					type="button"
					className="ops-node-quick-btn"
					title="深挖窗口"
					aria-label="深挖窗口"
					onMouseDown={(e) => e.stopPropagation()}
					onClick={(e) => {
						e.stopPropagation();
						openNodeWindow(raw.id);
					}}
				>
					🔍
				</button>
				{isGroup && (
					<button
						type="button"
						className="ops-node-quick-btn"
						title={isCollapsed ? "展开 / 折叠（当前已折叠）" : "展开 / 折叠（当前展开）"}
						aria-label="展开 / 折叠"
						onMouseDown={(e) => e.stopPropagation()}
						onClick={(e) => {
							e.stopPropagation();
							typed.onToggleGroupCollapse?.(raw.id, raw.is_collapsed !== 1);
						}}
					>
						{isCollapsed ? "▸" : "▾"}
					</button>
				)}
			</div>

			<div className="ops-node-top">
				<span className="ops-node-kind">
					{typeLabel}
					{isGroup
						? ` / ${isCollapsed ? "已折叠" : "展开"}`
						: raw.subtype
							? ` / ${raw.subtype}`
							: ""}
				</span>
				<div className="ops-node-badges">
					{isGroup && (
						<span className="ops-group-count" title={`成员 ${memberCount} 个`}>
							{memberCount} 成员
						</span>
					)}
					{branchTint && (
						<span
							className="ops-badge-branch"
							style={{ color: branchTint, borderColor: branchTint }}
							title={`分支运行 ${branchSeed}`}
						>
							分支 {branchSeed.slice(0, 6)}
						</span>
					)}
					{isLive && (
						<span
							className="ops-badge-live"
							title={liveStream?.activeTool ? `正在执行：${liveStream.activeTool}` : "分支运行中"}
						>
							{liveStream?.activeTool ? `⚡ ${liveStream.activeTool}` : "运行中"}
						</span>
					)}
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
						<span className="ops-badge-re-addr" title={`逆向地址 ${reAddress}`}>
							{reAddress}
						</span>
					)}
					{raw.priority && <span className="badge">{raw.priority}</span>}
					{raw.severity && (
						<span
							className={`badge ${
								raw.severity === "critical" || raw.severity === "high" ? "danger" : "warn"
							}`}
						>
							{raw.severity.toUpperCase()}
						</span>
					)}
					<span className={`badge ${badgeTone(raw)}`}>{statusText}</span>
				</div>
			</div>

			{hasDualName ? (
				<div
					className="ops-node-dualname"
					title={[semanticName || raw.label, originalName].filter(Boolean).join(" / ")}
				>
					<span className="semantic-name">{semanticName || raw.label}</span>
					{originalName && <span className="original-name">{originalName}</span>}
				</div>
			) : (
				<div className="ops-node-title" title={raw.label}>
					{raw.label}
				</div>
			)}

			{raw.summary && (
				<div className="ops-node-summary" title={raw.summary}>
					{raw.summary}
				</div>
			)}

			<Handle type="source" position={Position.Right} className="ops-node-handle" />
		</div>
	);
}
