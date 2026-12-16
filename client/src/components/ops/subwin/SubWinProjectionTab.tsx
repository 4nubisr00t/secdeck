import { useMemo, type CSSProperties, type ReactNode } from "react";
import type {
	CapabilityItem, CoverageFrontierCell, FrontierState, HumanVerdict, NodeHintItem,
} from "../../../types";

interface SubWinProjectionTabProps {
	projection: Record<string, unknown> | undefined; nodeId: string;
	openNodeWindow: (nodeId: string) => void; onFocus: () => void;
}

interface ProjectionNodeItem {
	id?: string; node_type?: string; label?: string; status?: string;
	summary?: string; human_verdict?: HumanVerdict;
}
type ProjectionHintItem = NodeHintItem & { nodeId?: string; nodeLabel?: string };
interface ProjectionSiblingItem {
	runId?: string; role?: string; anchorNodeId?: string | null; branchNodeId?: string | null;
	task?: string; taskSummary?: string; startedAt?: number;
}
interface ProjectionView {
	ancestors: ProjectionNodeItem[]; relatedNodes: ProjectionNodeItem[]; findings: ProjectionNodeItem[];
	activeHints: ProjectionHintItem[]; capabilities: CapabilityItem[];
	siblings: ProjectionSiblingItem[]; frontier: CoverageFrontierCell[];
}

const NODE_TYPE_LABELS: Record<string, string> = {
	scope: "授权范围", asset: "目标资产", intent: "待测意图", step: "推进步骤",
	finding: "发现漏洞", report: "阶段报告", group: "分组", analysis: "分析",
};
const VERDICT_LABELS: Record<HumanVerdict, string> = {
	confirmed: "已确认", refuted: "证伪", waived: "跳过", unreviewed: "待审",
};
const FRONTIER_STATE_LABELS: Record<FrontierState, string> = {
	untested: "未测", running: "运行中", verified_clean: "无洞",
	vulnerable: "漏洞", out_of_scope: "范围外", waived: "已跳过",
};

const SECTION_STYLE: CSSProperties = { display: "flex", flexDirection: "column", gap: 6 };
const COL_STYLE: CSSProperties = { display: "flex", flexDirection: "column", gap: 4 };
const CHIP_ROW: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 4 };
const ROW_BTN: CSSProperties = { width: "100%", justifyContent: "flex-start", textAlign: "left", whiteSpace: "normal", gap: 6 };

function formatDateTime(ts: number | undefined): string {
	if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "—";
	const d = new Date(ts);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function truncateText(value: string, maxLen: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > maxLen ? `${compact.slice(0, Math.max(0, maxLen - 1))}…` : compact;
}

function asRecordArray<T>(value: unknown): T[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item) => Boolean(item) && typeof item === "object") as unknown as T[];
}

function buildProjectionView(raw: Record<string, unknown> | undefined): ProjectionView {
	if (!raw) {
		return { ancestors: [], relatedNodes: [], findings: [], activeHints: [], capabilities: [], siblings: [], frontier: [] };
	}
	return {
		ancestors: asRecordArray<ProjectionNodeItem>(raw.ancestors),
		relatedNodes: asRecordArray<ProjectionNodeItem>(raw.relatedNodes ?? raw.relatedFacts),
		findings: asRecordArray<ProjectionNodeItem>(raw.findings ?? raw.relatedFindings),
		activeHints: asRecordArray<ProjectionHintItem>(raw.activeHints),
		capabilities: asRecordArray<CapabilityItem>(raw.capabilities ?? raw.heldCapabilities),
		siblings: asRecordArray<ProjectionSiblingItem>(raw.activeSiblingBranches),
		frontier: asRecordArray<CoverageFrontierCell>(raw.openFrontier ?? raw.frontier),
	};
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
	return (
		<section style={SECTION_STYLE}>
			<div className="section-header"><span>{title}</span><span>{count}</span></div>
			{children}
		</section>
	);
}

function NodeChips({ items, danger, onOpen }: {
	items: ProjectionNodeItem[]; danger?: boolean; onOpen: (id: string) => void;
}) {
	return (
		<div style={CHIP_ROW}>
			{items.map((item, idx) => {
				const id = item.id || "";
				return (
					<button key={id || idx} type="button" className="node-quick-action"
						title={item.summary || item.label} onClick={() => { if (id) onOpen(id); }}>
						<span className={`badge${danger ? " danger" : ""}`}>
							{NODE_TYPE_LABELS[item.node_type || ""] || item.node_type || (danger ? "finding" : "node")}
						</span>
						<span>{truncateText(item.label || id || (danger ? "未命名发现" : "未命名"), 24)}</span>
					</button>
				);
			})}
		</div>
	);
}

export function SubWinProjectionTab({ projection, nodeId, openNodeWindow, onFocus }: SubWinProjectionTabProps) {
	const view = useMemo(() => buildProjectionView(projection), [projection]);
	if (!projection) return (
		<div className="node-subwin-stream">
			<div className="mono-sm">暂无局部投影数据（服务端会为分支节点生成祖先血缘、Hints、能力账本、并行兄弟分支与未测前沿）。</div>
		</div>
	);

	return (
		<div className="node-subwin-stream">
			<Section title="祖先节点血缘链" count={view.ancestors.length}>
				{view.ancestors.length === 0 ? <div className="mono-sm">无祖先血缘节点。</div> : (
					<div style={COL_STYLE}>
						{view.ancestors.map((anc, idx) => {
							const ancId = anc.id || "";
							const isSelf = ancId === nodeId;
							return (
								<button key={ancId || idx} type="button" className="node-quick-action" style={ROW_BTN}
									title={ancId ? `点击打开节点 ${anc.label || ancId}` : undefined}
									onClick={() => { if (!ancId) return; if (isSelf) onFocus(); else openNodeWindow(ancId); }}>
									<span className="mono-sm" style={{ color: "var(--accent)" }}>{idx + 1}.</span>
									<span className="badge">{NODE_TYPE_LABELS[anc.node_type || ""] || anc.node_type || "node"}</span>
									<span style={{ fontWeight: 600 }}>{anc.label || ancId || "未命名节点"}</span>
									{anc.status ? <span className="mono-sm">[{anc.status}]</span> : null}
									{anc.human_verdict && anc.human_verdict !== "unreviewed" ? (
										<span className="badge">{VERDICT_LABELS[anc.human_verdict]}</span>
									) : null}
									{isSelf ? <span className="badge ok">当前</span> : null}
								</button>
							);
						})}
					</div>
				)}
			</Section>

			<Section title="置顶继承的活跃人工 Hints" count={view.activeHints.length}>
				{view.activeHints.length === 0 ? <div className="mono-sm">当前无继承的活跃人工 Hint。</div> :
					view.activeHints.map((hint, idx) => {
						const hintNodeId = hint.nodeId || "";
						return (
							<div key={hint.id || `${hint.created_at ?? 0}-${idx}`} className="node-hint-item">
								<div className="node-hint-item-head">
									<span>{hint.author === "planner" ? "PLANNER" : "HUMAN"}{hint.nodeLabel ? ` · ${hint.nodeLabel}` : ""}</span>
									<span className="node-hint-item-meta">{formatDateTime(hint.created_at)}</span>
								</div>
								<div style={{ whiteSpace: "pre-wrap" }}>{hint.text || ""}</div>
								{hintNodeId && hintNodeId !== nodeId ? (
									<div style={{ marginTop: 4 }}>
										<button type="button" className="btn-xs" onClick={() => openNodeWindow(hintNodeId)}>打开来源节点</button>
									</div>
								) : null}
							</div>
						);
					})}
			</Section>

			<Section title="注入的全局能力账本" count={view.capabilities.length}>
				{view.capabilities.length === 0 ? <div className="mono-sm">无注入的活跃能力条目。</div> :
					view.capabilities.map((cap, idx) => {
						const sourceId = cap.source_node_id;
						return (
							<div key={cap.id || idx} className={`ledger-card${cap.pinned ? " pinned" : ""}`}>
								<div className="ledger-card-head">
									<div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", minWidth: 0 }}>
										<span className="ledger-kind-tag">{cap.kind || "other"}</span>
										<span className="ledger-card-title" style={{ whiteSpace: "normal" }}>
											{cap.holder} → {cap.verb} → {cap.object}
										</span>
									</div>
									{sourceId ? (
										<button type="button" className="btn-xs" title="打开能力来源节点"
											onClick={() => openNodeWindow(sourceId)}>来源</button>
									) : null}
								</div>
								{cap.value_summary ? (
									<div className="mono-sm" style={{ color: "var(--accent)", whiteSpace: "pre-wrap" }}>
										{cap.value_summary}
									</div>
								) : null}
								{cap.evidence ? (
									<div className="ledger-card-meta" style={{ whiteSpace: "pre-wrap" }}>证据：{cap.evidence}</div>
								) : null}
							</div>
						);
					})}
			</Section>

			<Section title="正在并行运行的兄弟分支" count={view.siblings.length}>
				{view.siblings.length === 0 ? <div className="mono-sm">当前无并行运行的兄弟分支。</div> :
					view.siblings.map((sib, idx) => {
						const branchId = sib.branchNodeId || "";
						const anchorId = sib.anchorNodeId || "";
						return (
							<div key={sib.runId || idx} className="ledger-card">
								<div className="ledger-card-head">
									<span className="ops-badge-live">并行运行中</span>
									<span className="ledger-card-meta">{sib.role || "subagent"}{sib.runId ? ` · ${sib.runId}` : ""}</span>
								</div>
								<div style={{ fontSize: "var(--fs-sm)" }}>{sib.taskSummary || sib.task || "（无任务摘要）"}</div>
								<div style={CHIP_ROW}>
									{branchId ? (
										<button type="button" className="node-quick-action" onClick={() => openNodeWindow(branchId)}>打开分支节点</button>
									) : null}
									{anchorId && anchorId !== nodeId ? (
										<button type="button" className="node-quick-action" onClick={() => openNodeWindow(anchorId)}>打开锚点节点</button>
									) : null}
								</div>
							</div>
						);
					})}
			</Section>

			<Section title="未测覆盖前沿" count={view.frontier.length}>
				{view.frontier.length === 0 ? <div className="mono-sm">当前无未测覆盖前沿单元。</div> : (
					<div className="frontier-grid">
						{view.frontier.map((cell, idx) => {
							const state = (cell.state || "untested") as FrontierState;
							const linkedId = cell.linked_node_id;
							return (
								<div key={cell.id || idx} className={`frontier-row state-${state}`} data-state={state}>
									<span className={`frontier-state-pill state-${state}`} data-state={state}>
										{FRONTIER_STATE_LABELS[state] || state}
									</span>
									<span className="frontier-row-main" title={`${cell.surface || ""} / ${cell.risk_area || ""}`}>
										{cell.surface || "—"} / {cell.risk_area || "—"}
										{cell.vector ? ` [${cell.vector}]` : ""}{cell.actor ? ` @${cell.actor}` : ""}
									</span>
									{linkedId ? (
										<button type="button" className="btn-xs" onClick={() => openNodeWindow(linkedId)}>节点</button>
									) : null}
									{cell.notes ? (
										<div className="mono-sm" style={{ flexBasis: "100%", whiteSpace: "normal" }}>{cell.notes}</div>
									) : null}
								</div>
							);
						})}
					</div>
				)}
			</Section>

			{view.relatedNodes.length > 0 ? (
				<Section title="关联近邻上下文" count={view.relatedNodes.length}>
					<NodeChips items={view.relatedNodes} onOpen={openNodeWindow} />
				</Section>
			) : null}

			{view.findings.length > 0 ? (
				<Section title="已知发现 / 漏洞" count={view.findings.length}>
					<NodeChips items={view.findings} danger onOpen={openNodeWindow} />
				</Section>
			) : null}
		</div>
	);
}
