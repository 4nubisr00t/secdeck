import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { useWorkbenchStore, type BranchLiveStream } from "../../stores/useWorkbenchStore";
import type {
	HumanVerdict,
	NodeDomainPayload,
	NodeSubSessionData,
	NodeSubSessionMessage,
	OpsGraphSnapshot,
	OpsNode,
	RoleProfileDef,
} from "../../types";
import { SubWinDualTrackTab } from "./subwin/SubWinDualTrackTab";
import { SubWinProjectionTab } from "./subwin/SubWinProjectionTab";
import { SubWinReviewTab } from "./subwin/SubWinReviewTab";
import { SubWinSessionTab } from "./subwin/SubWinSessionTab";

type DockLayout = "stacked" | "side-by-side";
type SubWindowTab = "session" | "review" | "dual" | "projection";

const FALLBACK_ROLE_OPTIONS: Array<{ id: string; label: string }> = [
	{ id: "general", label: "general · 通用" }, { id: "web-audit", label: "web-audit · Web 审计" },
	{ id: "whitebox", label: "whitebox · 白盒审计" }, { id: "binary-re", label: "binary-re · 二进制逆向" },
	{ id: "pwn-exploit", label: "pwn-exploit · 漏洞利用" }, { id: "miniprogram", label: "miniprogram · 小程序" },
	{ id: "mobile-re", label: "mobile-re · 移动端逆向" }, { id: "verifier", label: "verifier · 只读复核" },
];
const NODE_TYPE_LABELS: Record<string, string> = {
	scope: "授权范围", asset: "目标资产", intent: "待测意图", step: "推进步骤",
	finding: "发现漏洞", report: "阶段报告", group: "分组", analysis: "分析",
};
const NODE_STATUS_LABELS: Record<string, string> = {
	unscanned: "未探测", scanning: "探测中", covered: "已覆盖", out_of_scope: "越界排除",
	disabled: "已关闭", pending: "待测试", in_progress: "推进中", completed: "已完成",
	dropped: "已放弃", signal: "发现线索", dead_end: "死胡同", confirmed: "已确认",
	hypothesis: "待验证", verified_poc: "PoC 已验证", false_positive: "误报", running: "运行中", open: "待处理",
};
const VERDICT_LABELS: Record<HumanVerdict, string> = {
	confirmed: "已确认", refuted: "证伪", waived: "跳过", unreviewed: "待审",
};
const TAB_OPTIONS: Array<{ id: SubWindowTab; label: string }> = [
	{ id: "session", label: "深度子会话" }, { id: "review", label: "人工验收 & Hint" },
	{ id: "dual", label: "双轨视图 & 详情" }, { id: "projection", label: "血缘局部投影" },
];

function truncateText(value: string, maxLen: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > maxLen ? `${compact.slice(0, Math.max(0, maxLen - 1))}…` : compact;
}

function nodeStatusTone(node: OpsNode | null): string {
	if (!node) return "";
	if (node.status === "verified_poc" || node.status === "confirmed" || node.status === "covered") return "ok";
	if (node.status === "dead_end" || node.status === "false_positive" || node.status === "out_of_scope") return "danger";
	if (["scanning", "in_progress", "signal", "running"].includes(node.status)) return "warn";
	return "";
}

function parseDomainPayload(raw: string | null | undefined): NodeDomainPayload | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as NodeDomainPayload) : null;
	} catch {
		return null;
	}
}

function countActiveHints(raw: string | null | undefined): number {
	if (!raw) return 0;
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return 0;
		return parsed.filter((entry) => entry && typeof entry === "object" && (entry as Record<string, unknown>).active === true).length;
	} catch {
		return 0;
	}
}

interface NodeSubWindowPaneProps {
	nodeId: string; activeWsId: string; isActive: boolean; liveStream: BranchLiveStream | undefined;
	graphNode: OpsNode | null; opsGraph: OpsGraphSnapshot | null; roleOptions: Array<{ id: string; label: string }>;
	onFocus: () => void; onClose: () => void; openNodeWindow: (nodeId: string) => void;
	setOpsGraph: (graph: OpsGraphSnapshot | null) => void; showToast: (msg: string) => void;
}

function NodeSubWindowPane({
	nodeId, activeWsId, isActive, liveStream, graphNode, opsGraph, roleOptions,
	onFocus, onClose, openNodeWindow, setOpsGraph, showToast,
}: NodeSubWindowPaneProps) {
	const [sessionData, setSessionData] = useState<NodeSubSessionData | null>(null);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [tab, setTab] = useState<SubWindowTab>("session");
	const requestSeqRef = useRef(0);
	const prevLiveRef = useRef(false);
	const prevGraphRef = useRef<OpsGraphSnapshot | null | undefined>(undefined);

	const loadSession = useCallback(async (silent: boolean) => {
		const seq = ++requestSeqRef.current;
		if (silent) setRefreshing(true); else setLoading(true);
		try {
			const data = await api.getOpsNodeSession(activeWsId, nodeId);
			if (seq === requestSeqRef.current) setSessionData(data);
		} catch (err) {
			if (seq === requestSeqRef.current && !silent) {
				showToast(`加载节点会话失败：${err instanceof Error ? err.message : String(err)}`);
			}
		} finally {
			if (seq === requestSeqRef.current) { setLoading(false); setRefreshing(false); }
		}
	}, [activeWsId, nodeId, showToast]);

	useEffect(() => { void loadSession(false); }, [loadSession]);
	useEffect(() => {
		const liveNow = Boolean(liveStream?.isLive);
		if (prevLiveRef.current && !liveNow) void loadSession(true);
		prevLiveRef.current = liveNow;
	}, [liveStream?.isLive, loadSession]);
	useEffect(() => {
		if (prevGraphRef.current !== undefined && prevGraphRef.current !== opsGraph) void loadSession(true);
		prevGraphRef.current = opsGraph;
	}, [opsGraph, loadSession]);

	const node = sessionData?.node ?? graphNode;
	const payload = useMemo(() => parseDomainPayload(node?.domain_payload_json), [node?.domain_payload_json]);
	const activeHintCount = useMemo(() => countActiveHints(node?.human_hints_json), [node?.human_hints_json]);
	const currentVerdict: HumanVerdict = node?.human_verdict ?? "unreviewed";
	const isLive = Boolean(liveStream?.isLive || sessionData?.isLive);

	const refreshOpsGraph = useCallback(async () => {
		try {
			const res = await api.getOpsGraph(activeWsId);
			if (res.graph) setOpsGraph(res.graph);
		} catch {
			/* best-effort graph refresh */
		}
	}, [activeWsId, setOpsGraph]);

	const appendOptimisticMessage = useCallback((message: NodeSubSessionMessage) => {
		setSessionData((prev) => prev ? { ...prev, messages: [...prev.messages, message], isLive: true } : prev);
	}, []);

	const onVerdictUpdated = useCallback((verdict: HumanVerdict) => {
		setSessionData((prev) => prev ? { ...prev, node: { ...prev.node, human_verdict: verdict } } : prev);
	}, []);

	const typeLabel = node ? NODE_TYPE_LABELS[node.node_type] || node.node_type : "节点";
	const statusLabel = node ? NODE_STATUS_LABELS[node.status] || node.status : "加载中";

	return (
		<article className="node-subwin" onMouseDown={() => { if (!isActive) onFocus(); }}>
			<header className="node-subwin-header">
				<div className="node-subwin-title">
					<span className={`badge ${nodeStatusTone(node)}`}>{typeLabel}</span>
					<span className="badge">{statusLabel}</span>
					{payload?.semantic_name || payload?.original_name ? (
						<span className="ops-node-dualname" style={{ minWidth: 0 }}>
							<span className="semantic-name" title={payload?.semantic_name || node?.label || nodeId}>
								{payload?.semantic_name || node?.label || nodeId}
							</span>
							{payload?.original_name ? (
								<span className="original-name" title={payload.original_name}>{payload.original_name}</span>
							) : null}
						</span>
					) : (
						<span className="truncate" title={node?.label || nodeId}>{node?.label || nodeId}</span>
					)}
				</div>
				<div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
					{isLive ? <span className="ops-badge-live" title="子代理实时运行中">LIVE</span> : null}
					{currentVerdict !== "unreviewed" ? (
						<span className={`ops-badge-verdict is-${currentVerdict}`} data-verdict={currentVerdict}>
							{VERDICT_LABELS[currentVerdict]}
						</span>
					) : null}
					{activeHintCount > 0 ? (
						<span className="ops-badge-hint" title="存在活跃人工 Hint">Hint {activeHintCount}</span>
					) : null}
					<button type="button" className="btn-xs" title="刷新节点会话历史" disabled={loading || refreshing}
						onClick={(e) => { e.stopPropagation(); void loadSession(true); }}>
						{refreshing ? "…" : "↻"}
					</button>
					<button type="button" className="node-subwin-close" title="关闭节点子窗口" aria-label="关闭节点子窗口"
						onClick={(e) => { e.stopPropagation(); onClose(); }}>
						×
					</button>
				</div>
			</header>

			<div className="node-subwin-tabs" role="tablist">
				{TAB_OPTIONS.map((item) => (
					<button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
						className={`node-subwin-tab${tab === item.id ? " active" : ""}`} onClick={() => setTab(item.id)}>
						{item.label}
					</button>
				))}
			</div>

			<div className="node-subwin-body">
				{tab === "session" ? (
					<SubWinSessionTab nodeId={nodeId} activeWsId={activeWsId} loading={loading} isLive={isLive}
						liveStream={liveStream} sessionData={sessionData} node={node} roleOptions={roleOptions}
						appendOptimisticMessage={appendOptimisticMessage} loadSession={loadSession}
						refreshOpsGraph={refreshOpsGraph} openNodeWindow={openNodeWindow} showToast={showToast} />
				) : null}
				{tab === "review" ? (
					<SubWinReviewTab nodeId={nodeId} activeWsId={activeWsId} humanHintsJson={node?.human_hints_json}
						currentVerdict={currentVerdict} isLive={isLive} onVerdictUpdated={onVerdictUpdated}
						loadSession={loadSession} refreshOpsGraph={refreshOpsGraph} showToast={showToast} />
				) : null}
				{tab === "dual" ? <SubWinDualTrackTab payload={payload} node={node} showToast={showToast} /> : null}
				{tab === "projection" ? (
					<SubWinProjectionTab projection={sessionData?.projection} nodeId={nodeId}
						openNodeWindow={openNodeWindow} onFocus={onFocus} />
				) : null}
			</div>
		</article>
	);
}

export function NodeSubSessionWindow() {
	const openNodeWindows = useWorkbenchStore((s) => s.openNodeWindows);
	const activeNodeWindowId = useWorkbenchStore((s) => s.activeNodeWindowId);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const branchLiveStreams = useWorkbenchStore((s) => s.branchLiveStreams);
	const closeNodeWindow = useWorkbenchStore((s) => s.closeNodeWindow);
	const focusNodeWindow = useWorkbenchStore((s) => s.focusNodeWindow);
	const setOpsGraph = useWorkbenchStore((s) => s.setOpsGraph);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const roleProfiles = useWorkbenchStore((s) => s.roleProfiles);
	const [layout, setLayout] = useState<DockLayout>("stacked");

	const roleOptions = useMemo(() => {
		const profiles: RoleProfileDef[] = roleProfiles ?? [];
		if (profiles.length > 0) {
			return profiles.map((profile) => ({
				id: profile.id, label: `${profile.shortLabel || profile.name || profile.id} · ${profile.id}`,
			}));
		}
		return FALLBACK_ROLE_OPTIONS;
	}, [roleProfiles]);

	if (!activeWsId || openNodeWindows.length === 0) return null;
	const activeId = activeNodeWindowId && openNodeWindows.includes(activeNodeWindowId)
		? activeNodeWindowId
		: openNodeWindows[openNodeWindows.length - 1] ?? null;
	const visibleIds = layout === "side-by-side" ? openNodeWindows : activeId ? [activeId] : [];
	const nodesById = new Map<string, OpsNode>();
	for (const node of opsGraph?.nodes ?? []) nodesById.set(node.id, node);

	return (
		<div className={`node-subwin-dock ${layout === "side-by-side" ? "is-side-by-side" : "is-stacked"}`}
			style={layout === "side-by-side" ? { flexDirection: "column" } : undefined}>
			<div className="inspector-card" style={{
				pointerEvents: "auto", flexShrink: 0, flexDirection: "row", alignItems: "center",
				justifyContent: "space-between", flexWrap: "wrap", gap: 6, padding: "6px 8px",
				boxShadow: "var(--shadow-md)",
			}}>
				<div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", minWidth: 0 }}>
					<span style={{ fontSize: "var(--fs-hint)", fontWeight: 600, color: "var(--text-muted)" }}>节点子窗口</span>
					{openNodeWindows.map((id) => {
						const gNode = nodesById.get(id);
						const live = Boolean(branchLiveStreams[id]?.isLive);
						return (
							<button key={id} type="button" className={`node-quick-action${id === activeId ? " active" : ""}`}
								title={gNode?.label || id} onClick={() => focusNodeWindow(id)}>
								{live ? <span style={{ color: "var(--cyan)" }}>●</span> : null}
								{truncateText(gNode?.label || id, 16)}
							</button>
						);
					})}
				</div>
				<div style={{ display: "flex", alignItems: "center", gap: 4 }}>
					<button type="button" className={`btn-xs${layout === "stacked" ? " active" : ""}`}
						title="多标签单窗口聚焦" onClick={() => setLayout("stacked")}>单窗聚焦</button>
					<button type="button" className={`btn-xs${layout === "side-by-side" ? " active" : ""}`}
						title="并排对比查看 2~3 个打开的节点窗口" onClick={() => setLayout("side-by-side")}>并排对比</button>
				</div>
			</div>
			<div style={{
				display: "flex", flexDirection: layout === "side-by-side" ? "row" : "column", gap: 10,
				flex: 1, minHeight: 0, minWidth: 0, pointerEvents: "none",
			}}>
				{visibleIds.map((id) => (
					<NodeSubWindowPane key={id} nodeId={id} activeWsId={activeWsId} isActive={id === activeId}
						liveStream={branchLiveStreams[id]} graphNode={nodesById.get(id) ?? null} opsGraph={opsGraph}
						roleOptions={roleOptions} onFocus={() => focusNodeWindow(id)} onClose={() => closeNodeWindow(id)}
						openNodeWindow={openNodeWindow} setOpsGraph={setOpsGraph} showToast={showToast} />
				))}
			</div>
		</div>
	);
}
