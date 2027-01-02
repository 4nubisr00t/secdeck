import { memo, useContext, useEffect, type CSSProperties } from "react";
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from "@xyflow/react";
import {
	ChevronsDownUp,
	ChevronsUpDown,
	FileText,
	Flag,
	Layers,
	Lock,
	PanelRightOpen,
	Share2,
	Target,
	Terminal,
	TriangleAlert,
} from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type {
	HumanVerdict,
	NodeHintItem,
	OpsNode,
	OpsNodeType,
	ReverseDomainPayload,
} from "../../types";
import { OpsCanvasFocusContext } from "./OpsCanvasFocusContext";
import { shortenCompact } from "./livePulse";

export interface OpsFlowNodeData extends Record<string, unknown> {
	raw: OpsNode;
	isSelected: boolean;
	rankdir?: "LR" | "TB";
	isDimmed?: boolean;
	isLineageFocus?: boolean;
	onToggleGroupCollapse?: (groupNodeId: string, collapsed: boolean) => void;
}

const TYPE_CODES: Record<OpsNodeType, string> = {
	scope: "SCP",
	asset: "INTEL",
	intent: "INT",
	step: "STEP",
	finding: "VULN",
	report: "REPORT",
	group: "GRP",
	analysis: "ANA",
	leader: "LDR",
	agent: "AGT",
};

const STATUS_LABELS: Record<string, string> = {
	unscanned: "未探测",
	scanning: "探测中",
	covered: "已覆盖",
	out_of_scope: "越界",
	disabled: "关闭",
	pending: "待测",
	pending_hint: "待提示",
	in_progress: "推进中",
	analyzing: "分析中",
	running: "运行中",
	completed: "已完成",
	dropped: "放弃",
	signal: "线索",
	dead_end: "排除",
	confirmed: "已确认",
	verified: "已验证",
	hypothesis: "待验证",
	verified_poc: "已复现",
	submitted: "已提交",
	solved: "已解出",
	false_positive: "误报",
	open_proof_gap: "待补充",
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
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as T;
	} catch {
		return fallback;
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

function derivePreviewText(summary: string, bodyMd: string | undefined): string {
	const clean = summary.replace(/\s+/g, " ").trim();
	if (clean) return clean;
	if (!bodyMd) return "";
	return bodyMd
		.replace(/```[\s\S]*?```/g, " [代码] ")
		.replace(/^#{1,6}\s+/gm, "")
		.replace(/[*_`>#-]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 120);
}

function extractFootMetric(summary: string, isFlag: boolean): string {
	if (!summary) return "";
	const pts = summary.match(/\b(\d+\s*pts|\d+\s*分)\b/i)?.[1];
	const http = summary.match(/\bHTTP\s*\d{3}\b/i)?.[0];
	const file = summary.match(/\b[a-zA-Z0-9_-]+\.(?:js|py|php|go|ts|c|elf)\b/)?.[0];
	if (isFlag && pts && file) return `${pts} · ${file}`;
	if (pts) return pts;
	if (http && file) return `${http} · ${file}`;
	if (http) return http;
	if (file) return file;
	return "";
}

function resolveTone(raw: OpsNode): "carmine" | "gold" | "celadon" | "ice" {
	const sub = (raw.subtype ?? "").toLowerCase();
	if (raw.node_type === "report") return "celadon";
	if (raw.node_type === "finding" || sub === "flag" || sub === "vuln" || sub === "help") return "carmine";
	if (raw.node_type === "asset" || sub === "cred" || sub === "intel") return "ice";
	if (["confirmed", "verified", "verified_poc", "submitted", "solved", "completed"].includes(raw.status)) {
		return "celadon";
	}
	return "gold";
}

function renderCrestIcon(nodeType: OpsNodeType, subtype: string) {
	const sub = subtype.toLowerCase();
	if (sub === "help") return <TriangleAlert size={12.5} strokeWidth={2} />;
	if (nodeType === "finding" || sub === "flag" || sub === "vuln") return <Flag size={12.5} strokeWidth={2.05} />;
	if (nodeType === "asset" || sub === "intel" || sub === "cred") return <Share2 size={12.5} strokeWidth={2} />;
	if (nodeType === "group") return <Layers size={12.5} strokeWidth={2} />;
	if (nodeType === "step") return <Terminal size={12.5} strokeWidth={2} />;
	return <Target size={12.5} strokeWidth={1.95} />;
}

/**
 * Tri-archetype Ops canvas card (V2 Sculptural Observatory / Xuan Atelier):
 * 1. `step` (or meta.decisiveStep): ◇ compact beveled decisive solving milestone chip.
 * 2. `report`: Dog-ear dossier sheet with true transparent bevel cut.
 * 3. `finding/asset/intent/analysis/group`: ◆ sculptural beveled intelligence plaque (or Crowned Flag Seal).
 */
export const OpsNodeCard = memo(function OpsNodeCard({ data }: NodeProps) {
	const typed = data as unknown as OpsFlowNodeData;
	const raw = typed.raw;
	const isRankdirTb = typed.rankdir === "TB";
	const updateNodeInternals = useUpdateNodeInternals();
	useEffect(() => {
		updateNodeInternals(raw.id);
	}, [raw.id, isRankdirTb, updateNodeInternals]);

	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const setActiveSubagentRunId = useWorkbenchStore((s) => s.setActiveSubagentRunId);
	const focusCtx = useContext(OpsCanvasFocusContext);

	const isSelected = focusCtx.selectedNodeId === raw.id || Boolean(typed.isSelected);
	const isLineageFocus =
		(focusCtx.lineageActive && focusCtx.lineageNodeIds.has(raw.id)) || Boolean(typed.isLineageFocus);
	const isDimmed =
		(focusCtx.lineageActive && !focusCtx.lineageNodeIds.has(raw.id)) || Boolean(typed.isDimmed);

	const metaObj = parseJsonObject<{
		memberIds?: unknown;
		memberCount?: unknown;
		kind?: unknown;
		decisiveStep?: unknown;
		stepIndex?: unknown;
		kicker?: unknown;
		parentAgentNodeId?: unknown;
		flag_status?: unknown;
	}>(raw.meta_json, {});

	const isDecisiveStep = raw.node_type === "step" || metaObj.decisiveStep === true;
	const isReport = raw.node_type === "report";
	const stepIdx = typeof metaObj.stepIndex === "number" ? metaObj.stepIndex : 1;
	const stepKicker =
		typeof metaObj.kicker === "string" && metaObj.kicker
			? metaObj.kicker
			: (raw.subtype || "STEP").toUpperCase().slice(0, 12);

	if (isDecisiveStep) {
		const stepClass = [
			"ops-node-card",
			"ops-step-chip",
			isSelected ? "selected" : "",
			isDimmed ? "is-dimmed" : "",
			isLineageFocus ? "is-lineage-focus" : "",
			isRankdirTb ? "is-rankdir-tb" : "",
		]
			.filter(Boolean)
			.join(" ");
		return (
			<div
				className={stepClass}
				data-node-id={raw.id}
				data-node-type="step"
				data-decisive-step="true"
				style={{ "--step-idx": Math.max(0, stepIdx - 1) } as CSSProperties}
				title={raw.summary || raw.label}
			>
				<Handle type="target" position={isRankdirTb ? Position.Top : Position.Left} className="ops-node-handle ops-pin-in" />
				<div className="ops-step-diamond">
					<span>{String(stepIdx).padStart(2, "0")}</span>
				</div>
				<div className="ops-step-copy">
					<span className="ops-step-kicker">{stepKicker}</span>
					<span className="ops-step-label" data-testid={`ops-node-title-${raw.id}`}>
						{shortenCompact(raw.label || raw.id, 24)}
					</span>
				</div>
				<Handle type="source" position={isRankdirTb ? Position.Bottom : Position.Right} className="ops-node-handle ops-pin-out" />
			</div>
		);
	}

	const domainPayload = parseJsonObject<ReverseDomainPayload>(raw.domain_payload_json, {});
	const semanticName = typeof domainPayload.semantic_name === "string" ? domainPayload.semantic_name.trim() : "";
	const originalName = typeof domainPayload.original_name === "string" ? domainPayload.original_name.trim() : "";
	const reAddress = typeof domainPayload.address === "string" ? domainPayload.address.trim() : "";
	const hasDualName = Boolean(semanticName || originalName);
	const activeHintsCount = countActiveHints(raw.human_hints_json);
	const previewText = derivePreviewText(raw.summary?.trim() ?? "", raw.body_md);

	const memberCount = Array.isArray(metaObj.memberIds)
		? metaObj.memberIds.length
		: typeof metaObj.memberCount === "number"
			? metaObj.memberCount
			: 0;
	const factKind = typeof metaObj.kind === "string" ? metaObj.kind.toUpperCase() : "";
	const typeCode = factKind || TYPE_CODES[raw.node_type] || "EVT";
	const tone = resolveTone(raw);
	const statusText = STATUS_LABELS[raw.status] || raw.status;
	const verdict = raw.human_verdict && raw.human_verdict !== "unreviewed" ? raw.human_verdict : null;
	const verdictLabel = verdict ? VERDICT_BADGES[verdict] ?? null : null;
	const claimedRunId = raw.claimed_by_run_id?.trim() || null;
	const hasActiveLock = Boolean(claimedRunId && (!raw.claim_expires_at || raw.claim_expires_at > Date.now()));
	const claimedRoleLabel = raw.claimed_by_role?.trim() || "worker";
	const isGroup = raw.node_type === "group";
	const isCollapsed = raw.is_collapsed === 1;
	const isFlag = (raw.subtype ?? "").toLowerCase() === "flag" || factKind === "FLAG";
	const isDeadEnd = raw.status === "dead_end" || raw.status === "false_positive" || verdict === "refuted";
	const footMetric = extractFootMetric(raw.summary || "", isFlag);
	const footRight =
		isFlag && (metaObj.flag_status === "submitted" || /accepted\s*=\s*true/i.test(raw.summary || ""))
			? "accepted ✓"
			: verdictLabel || statusText;

	const cardClassName = [
		"ops-node-card",
		isReport ? "ops-report-sheet" : "ops-event-pill ops-plaque",
		`type-${raw.node_type}`,
		`tone-${isFlag ? "flag" : tone}`,
		`glint-${isFlag ? "gold" : tone}`,
		isFlag ? "is-flag" : "",
		isSelected ? "selected" : "",
		isGroup ? "ops-node-group" : "",
		isDeadEnd ? "is-dead-end" : "",
		isDimmed ? "is-dimmed" : "",
		isLineageFocus ? "is-lineage-focus" : "",
		isRankdirTb ? "is-rankdir-tb" : "",
		hasDualName || isGroup ? "is-tall" : "",
	]
		.filter(Boolean)
		.join(" ");

	return (
		<div
			className={cardClassName}
			data-node-id={raw.id}
			data-node-type={raw.node_type}
			data-node-tone={isFlag ? "flag" : tone}
		>
			<Handle
				type="target"
				position={isRankdirTb ? Position.Top : Position.Left}
				className="ops-node-handle ops-pin-in"
			/>

			<div className="ops-node-quick-actions nodrag nopan">
				<button
					type="button"
					className="ops-node-quick-btn"
					title="展开详情与指挥链"
					aria-label="详情"
					onMouseDown={(e) => e.stopPropagation()}
					onClick={(e) => {
						e.stopPropagation();
						openNodeWindow(raw.id);
					}}
				>
					<PanelRightOpen size={11} strokeWidth={1.8} aria-hidden="true" />
					<span>详情</span>
				</button>
				{isGroup && (
					<button
						type="button"
						className="ops-node-quick-btn"
						title={isCollapsed ? "展开宏节点" : "折叠宏节点"}
						aria-label="展开 / 折叠"
						onMouseDown={(e) => e.stopPropagation()}
						onClick={(e) => {
							e.stopPropagation();
							typed.onToggleGroupCollapse?.(raw.id, raw.is_collapsed !== 1);
						}}
					>
						{isCollapsed ? <ChevronsUpDown size={11} strokeWidth={1.8} /> : <ChevronsDownUp size={11} strokeWidth={1.8} />}
						<span>{isCollapsed ? "展开" : "折叠"}</span>
					</button>
				)}
			</div>

			{isReport ? (
				<div className="ops-report-inner">
					<svg className="ops-report-fold" viewBox="0 0 20 20" fill="none" aria-hidden="true">
						<polygon points="0,0 0,20 20,20" className="ops-report-fold-tri" />
					</svg>
					<div className="ops-report-head">
						<FileText size={12.5} strokeWidth={1.9} aria-hidden="true" />
						<span>{`REPORT · ${statusText}`}</span>
					</div>
					<div className="ops-report-title" data-testid={`ops-node-title-${raw.id}`} title={raw.label}>
						{shortenCompact(raw.label || raw.id, 30)}
					</div>
					{previewText && (
						<div className="ops-report-summary" title={previewText}>
							{shortenCompact(previewText, 64)}
						</div>
					)}
					<div className="ops-report-foot">
						<span>{verdictLabel || (raw.body_md?.trim() ? "完整卷宗" : "阶段作结")}</span>
						<span className="ops-report-cue">查看全文 →</span>
					</div>
				</div>
			) : (
				<div className="ops-plaque-body">
					<div className="ops-plaque-top">
						<div className={`ops-diamond-crest tone-${isFlag ? "flag" : tone}`} aria-hidden="true">
							{renderCrestIcon(raw.node_type, raw.subtype ?? "")}
						</div>
						<div className="ops-pill-content">
							<div className="ops-pill-meta">
								<span className={`ops-pill-code tone-${isFlag ? "gold" : tone}`}>{typeCode}</span>
								<span className={`ops-pill-status${verdict === "confirmed" || tone === "celadon" || isFlag ? " is-ok" : ""}`}>
									{verdictLabel || statusText}
								</span>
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
								<div className="ops-pill-title" data-testid={`ops-node-title-${raw.id}`} title={raw.label}>
									{shortenCompact(raw.label || raw.id, 28)}
								</div>
							)}
						</div>
					</div>
					{(hasActiveLock || activeHintsCount > 0 || reAddress || isGroup) ? (
						<div className="ops-pill-chips">
							{hasActiveLock && claimedRunId && (
								<button
									type="button"
									className="ops-badge-lock nodrag nopan"
									onMouseDown={(e) => e.stopPropagation()}
									onClick={(e) => {
										e.stopPropagation();
										setActiveSubagentRunId(claimedRunId);
									}}
								>
									<Lock size={9} strokeWidth={2.1} aria-hidden="true" />
									<span>{claimedRoleLabel}</span>
								</button>
							)}
							{activeHintsCount > 0 && <span className="ops-badge-hint">{`Hint ×${activeHintsCount}`}</span>}
							{reAddress && <span className="ops-badge-re-addr">{reAddress}</span>}
							{isGroup && <span className="ops-group-count">{`${memberCount} 成员`}</span>}
						</div>
					) : (
						<div className="ops-plaque-foot">
							<span className="ops-plaque-metric">{footMetric || (isFlag ? "Flag 证据已归档" : shortenCompact(previewText || raw.subtype || "详情", 20))}</span>
							<span className={`ops-plaque-cue${isFlag ? " is-ok" : ""}`}>{footRight}</span>
						</div>
					)}
				</div>
			)}

			<Handle
				type="source"
				position={isRankdirTb ? Position.Bottom : Position.Right}
				className="ops-node-handle ops-pin-out"
			/>
		</div>
	);
});
