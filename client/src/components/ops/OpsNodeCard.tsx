import { useCallback, useContext, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { Handle, Position, useViewportStore, type NodeProps } from "@xyflow/react";
import { OpsCanvasFocusContext } from "./OpsCanvasFocusContext";
import {
	ChevronsDownUp,
	ChevronsUpDown,
	FileText,
	Lock,
	PanelRightOpen,
	Zap,
} from "lucide-react";
import {
	IconNodeAnalysis,
	IconNodeAsset,
	IconNodeFinding,
	IconNodeGroup,
	IconNodeIntent,
	IconNodeReport,
	IconNodeScope,
	IconNodeStep,
	type TacticalIconProps,
} from "../icons/SecDeckIcons";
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
	rankdir?: "LR" | "TB";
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
	leader: "领域指挥",
	agent: "代理节点",
};

const TYPE_CODES: Record<OpsNodeType, string> = {
	scope: "SCP",
	asset: "AST",
	intent: "INT",
	step: "CMD",
	finding: "VULN",
	report: "RPT",
	group: "GRP",
	analysis: "ANA",
	leader: "LDR",
	agent: "AGT",
};

const TYPE_ICONS: Record<OpsNodeType, React.ComponentType<TacticalIconProps>> = {
	scope: IconNodeScope,
	asset: IconNodeAsset,
	intent: IconNodeIntent,
	step: IconNodeStep,
	finding: IconNodeFinding,
	report: IconNodeReport,
	group: IconNodeGroup,
	analysis: IconNodeAnalysis,
	leader: IconNodeGroup,
	agent: IconNodeGroup,
};

const STATUS_LABELS: Record<string, string> = {
	unscanned: "未探测",
	scanning: "探测中",
	covered: "已覆盖",
	out_of_scope: "越界排除",
	disabled: "已关闭",
	pending: "待测试",
	pending_hint: "待人工提示",
	in_progress: "推进中",
	analyzing: "分析中",
	running: "运行中",
	completed: "已完成",
	dropped: "已放弃",
	signal: "发现线索",
	dead_end: "死胡同",
	confirmed: "已确认",
	verified: "已验证",
	hypothesis: "待验证",
	verified_poc: "PoC 已验证",
	submitted: "已提交",
	solved: "已解出",
	false_positive: "误报",
	open: "待处理",
};

function derivePreviewText(summary: string, bodyMd: string | undefined): string {
	const cleanSummary = summary.replace(/\s+/g, " ").trim();
	if (cleanSummary) return cleanSummary;
	if (!bodyMd) return "";
	const stripped = bodyMd
		.replace(/```[\s\S]*?```/g, " [代码片段] ")
		.replace(/^#{1,6}\s+/gm, "")
		.replace(/[*_`>#-]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return stripped.slice(0, 150);
}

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

function resolveAnalysisTone(
	raw: OpsNode,
	semanticName: string,
	originalName: string,
): string | null {
	if (raw.node_type !== "analysis") return null;
	const sub = (raw.subtype ?? "").toLowerCase();
	// 1. Prioritize explicit subtype classification
	if (/dynamic|debug|gdb|trace|runtime/.test(sub)) return "dynamic";
	if (/solver|verify|keygen|crack|flag/.test(sub)) return "solver";
	if (/constant|table|data|string|struct|rodata|rdata|config/.test(sub)) return "data";
	if (/crypto|cipher|hash|xor|aes|rsa|rc4|checksum/.test(sub)) return "crypto";
	if (/pwn|exploit|heap|stack|rop|shellcode/.test(sub)) return "dynamic";
	if (/binary|entry|recon|loader|init|header/.test(sub)) return "entry";

	// 2. Refine generic analysis/reverse_function nodes by semantic/original label hints
	const haystack = `${raw.label ?? ""} ${semanticName} ${originalName}`.toLowerCase();
	if (/solver|recover|recovery|keygen|unlock|live_verif|flag/.test(haystack)) return "solver";
	if (/dynamic|gdb|pwndbg|debug|trace|heap|rop|overflow|shellcode/.test(haystack)) return "dynamic";
	if (/constant|table|sbox|rodata|rdata|lookup/.test(haystack)) return "data";
	if (/cipher|crypto|checksum|aes|rsa|rc4|sha256|md5|decrypt|encrypt/.test(haystack)) return "crypto";
	if (/\bmain\b|entry|_start|loader|bootstrap|init_/.test(haystack)) return "entry";
	return "function";
}

function statusDotTone(node: OpsNode): string {
	if (
		node.status === "verified_poc" ||
		node.status === "confirmed" ||
		node.status === "verified" ||
		node.status === "submitted" ||
		node.status === "solved" ||
		node.status === "covered"
	) {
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
		node.status === "analyzing" ||
		node.status === "running" ||
		node.status === "pending_hint" ||
		node.status === "signal"
	) {
		return "warn";
	}
	return "";
}

export function OpsNodeCard({ data }: NodeProps) {
	const typed = data as unknown as OpsFlowNodeData;
	const raw = typed.raw;
	const isRankdirTb = typed.rankdir === "TB";

	const liveStream = useWorkbenchStore((s) => s.branchLiveStreams[raw.id]);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const setActiveSubagentRunId = useWorkbenchStore((s) => s.setActiveSubagentRunId);
	const quantizedZoom = useViewportStore((state) => Math.max(0.35, Math.round(state.transform[2] * 20) / 20));
	// Only switch to summary-less compact mode when genuinely zoomed far out (< 42%),
	// so normal fit-view graphs (0.50–1.0, e.g. 5–6 node horizontal chains) keep readable titles, summaries, and badges.
	const isCompactZoom = quantizedZoom < 0.42;
	const focusCtx = useContext(OpsCanvasFocusContext);
	const isSelected = focusCtx.selectedNodeId === raw.id || Boolean(typed.isSelected);
	const isLineageFocus =
		(focusCtx.lineageActive && focusCtx.lineageNodeIds.has(raw.id)) || Boolean(typed.isLineageFocus);
	const isDimmed =
		(focusCtx.lineageActive && !focusCtx.lineageNodeIds.has(raw.id)) || Boolean(typed.isDimmed);

	const typeLabel = TYPE_LABELS[raw.node_type] || raw.node_type;
	const typeCode = TYPE_CODES[raw.node_type] || "NOD";
	const TypeIcon = TYPE_ICONS[raw.node_type] ?? IconNodeAnalysis;
	const statusText = STATUS_LABELS[raw.status] || raw.status;
	const statusTone = statusDotTone(raw);

	const handleCardMouseMove = useCallback((ev: ReactMouseEvent<HTMLDivElement>) => {
		const el = ev.currentTarget;
		const rect = el.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		el.style.setProperty("--spot-x", `${Math.round(ev.clientX - rect.left)}px`);
		el.style.setProperty("--spot-y", `${Math.round(ev.clientY - rect.top)}px`);
	}, []);

	const domainPayload = parseJsonObject<ReverseDomainPayload>(raw.domain_payload_json, {});
	const semanticName = typeof domainPayload.semantic_name === "string" ? domainPayload.semantic_name.trim() : "";
	const originalName = typeof domainPayload.original_name === "string" ? domainPayload.original_name.trim() : "";
	const reAddress = typeof domainPayload.address === "string" ? domainPayload.address.trim() : "";
	const hasDualName = Boolean(semanticName || originalName);

	const activeHintsCount = countActiveHints(raw.human_hints_json);
	const hasBodyMd = Boolean(raw.body_md?.trim());
	const previewText = derivePreviewText(raw.summary?.trim() ?? "", raw.body_md);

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
	const claimedRunId = raw.claimed_by_run_id?.trim() || null;
	const hasActiveLock = Boolean(
		claimedRunId && (!raw.claim_expires_at || raw.claim_expires_at > Date.now()),
	);
	const claimedRoleLabel = raw.claimed_by_role?.trim() || "worker";
	const isDeadEnd =
		raw.status === "dead_end" || raw.status === "false_positive" || verdict === "refuted";
	const typeMeta = isGroup ? (isCollapsed ? "已折叠" : "展开") : raw.subtype?.trim() || "";
	const hasFooter =
		Boolean(verdictLabel) ||
		hasActiveLock ||
		activeHintsCount > 0 ||
		Boolean(reAddress) ||
		isGroup ||
		hasBodyMd;
	const analysisTone = resolveAnalysisTone(raw, semanticName, originalName);

	const cardClassName = [
		"ops-node-card",
		`type-${raw.node_type}`,
		analysisTone ? `tone-${analysisTone}` : "",
		isSelected ? "selected" : "",
		isLive ? "ops-node-live" : "",
		isGroup ? "ops-node-group" : "",
		isDeadEnd ? "is-dead-end" : "",
		verdict ? `ops-node-verdict-${verdict}` : "",
		isDimmed ? "is-dimmed" : "",
		isLineageFocus ? "is-lineage-focus" : "",
		isCompactZoom ? "is-compact-zoom" : "",
		isRankdirTb ? "is-rankdir-tb" : "",
	]
		.filter(Boolean)
		.join(" ");

	return (
		<div
			className={cardClassName}
			data-node-id={raw.id}
			data-node-type={raw.node_type}
			data-node-tone={analysisTone ?? raw.node_type}
			onMouseMove={handleCardMouseMove}
			style={{ "--rf-zoom": String(quantizedZoom) } as CSSProperties}
		>
			<Handle
				type="target"
				position={isRankdirTb ? Position.Top : Position.Left}
				className="ops-node-handle ops-pin-in"
			/>

			{/* Floating action bar cleanly above the stepped roofline */}
			<div className="ops-node-quick-actions nodrag nopan">
				<button
					type="button"
					className="ops-node-quick-btn"
					title="展开详情与指挥链指令"
					aria-label="详情"
					style={{ width: "auto", padding: "0 6px", gap: 3 }}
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

			{/* Stepped Roofline: Left Protruding Chamfered Folder Ear Tab + Right Recessed Shoulder */}
			<div className="ops-node-roof">
				<div className="ops-node-ear-wrap">
					<div
						className="ops-node-ear-tab"
						title={[typeLabel, typeMeta].filter(Boolean).join(" / ")}
					>
						<TypeIcon
							size={12}
							strokeWidth={1.75}
							aria-hidden="true"
							style={{ flexShrink: 0, color: "var(--node-accent)" }}
						/>
						<span className="ops-node-ear-code">{typeCode}</span>
						<span className="ops-node-ear-label">
							{typeMeta || typeLabel}
						</span>
					</div>
				</div>

				<div className="ops-node-shoulder">
					{isLive ? (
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
								statusText
							)}
						</span>
					) : (
						<span
							className={`ops-badge-status${statusTone ? ` is-${statusTone}` : ""}`}
							title={`状态：${statusText}`}
						>
							<span className={`status-dot${statusTone ? ` ${statusTone}` : ""}`} aria-hidden="true" />
							<span>{statusText}</span>
						</span>
					)}
				</div>
			</div>

			{/* Main 45° Asymmetric Chamfered Cartridge Frame (1px outer specular rim + inner body) */}
			<div className="ops-cartridge-frame">
				<div className="ops-cartridge-body">
					<div className="ops-node-body-slab">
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

						{previewText && (
							<div className="ops-node-summary" title={previewText}>
								{previewText}
							</div>
						)}

						{hasFooter && (
							<div className="ops-node-footer">
								<div
									className="ops-node-badges"
									style={{ flexWrap: "wrap", justifyContent: "flex-start", gap: 4 }}
								>
									{hasActiveLock && claimedRunId && (
										<button
											type="button"
											className="ops-badge-lock nodrag nopan"
											title={`当前被 ${claimedRoleLabel} (${claimedRunId}) 原子锁占领 — 点击直跳运行中子窗口`}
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
											style={{ maxWidth: 122, overflow: "hidden", textOverflow: "ellipsis" }}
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
								<div className="ops-cartridge-foot-right">
									{hasBodyMd && (
										<span className="ops-node-detail-cue" title="单击展开完整 Markdown 详情">
											<FileText size={10} strokeWidth={1.8} aria-hidden="true" />
											<span>详情</span>
										</span>
									)}
									<span className="ops-cartridge-notch-mark" aria-hidden="true" />
								</div>
							</div>
						)}
					</div>
				</div>
			</div>

			<Handle
				type="source"
				position={isRankdirTb ? Position.Bottom : Position.Right}
				className="ops-node-handle ops-pin-out"
			/>
		</div>
	);
}
