import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { OpsNode, OpsNodeType } from "../../types";

export interface OpsFlowNodeData extends Record<string, unknown> {
	raw: OpsNode;
	isSelected: boolean;
}

const TYPE_LABELS: Record<OpsNodeType, string> = {
	scope: "授权范围",
	asset: "目标资产",
	intent: "待测意图",
	step: "推进步骤",
	finding: "发现漏洞",
	report: "阶段报告",
};

const STATUS_LABELS: Record<string, string> = {
	unscanned: "未探测",
	scanning: "探测中",
	covered: "已覆盖",
	out_of_scope: "越界排除",
	disabled: "已关闭",
	pending: "待测试",
	in_progress: "推进中",
	completed: "已完成",
	dropped: "已放弃",
	signal: "发现线索",
	dead_end: "死胡同",
	confirmed: "已确认",
	hypothesis: "待验证",
	verified_poc: "PoC已验证",
	false_positive: "误报",
};

function badgeTone(node: OpsNode): string {
	if (node.status === "verified_poc" || node.status === "confirmed" || node.status === "covered") return "ok";
	if (node.status === "dead_end" || node.status === "false_positive" || node.status === "out_of_scope") return "danger";
	if (node.status === "scanning" || node.status === "in_progress" || node.status === "signal") return "warn";
	return "";
}

export function OpsNodeCard({ data }: NodeProps) {
	const typed = data as unknown as OpsFlowNodeData;
	const node = typed.raw;
	const typeLabel = TYPE_LABELS[node.node_type] || node.node_type;
	const statusText = STATUS_LABELS[node.status] || node.status;

	return (
		<div className={`ops-node-card type-${node.node_type}${typed.isSelected ? " selected" : ""}`}>
			<Handle type="target" position={Position.Left} className="ops-node-handle" />
			<div className="ops-node-top">
				<span className="ops-node-kind">
					{typeLabel}
					{node.subtype ? ` / ${node.subtype}` : ""}
				</span>
				<div className="ops-node-badges">
					{node.priority && <span className="badge">{node.priority}</span>}
					{node.severity && (
						<span className={`badge ${node.severity === "critical" || node.severity === "high" ? "danger" : "warn"}`}>
							{node.severity.toUpperCase()}
						</span>
					)}
					<span className={`badge ${badgeTone(node)}`}>{statusText}</span>
				</div>
			</div>
			<div className="ops-node-title" title={node.label}>
				{node.label}
			</div>
			{node.summary && (
				<div className="ops-node-summary" title={node.summary}>
					{node.summary}
				</div>
			)}
			<Handle type="source" position={Position.Right} className="ops-node-handle" />
		</div>
	);
}
