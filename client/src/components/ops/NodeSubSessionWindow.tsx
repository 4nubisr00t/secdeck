import { Columns2, FileText, GripVertical, PanelRight, PanelRightOpen, Radio, RadioTower, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { api } from "../../api";
import { useWorkbenchStore, type BranchLiveStream } from "../../stores/useWorkbenchStore";
import type { HumanVerdict, NodeDomainPayload, NodeSubSessionData, OpsGraphSnapshot, OpsNode } from "../../types";
import { SubagentWindowView } from "../chat/SubagentWindowView";
import { SubWinOverviewTab } from "./subwin/SubWinOverviewTab";

type DockLayout = "stacked" | "side-by-side";
type PaneView = "details" | "live";

const MIN_PANEL_WIDTH = 360;
const MAX_PANEL_WIDTH = 680;

const NODE_TYPE_LABELS: Record<string, string> = {
	scope: "战区", asset: "资产", intent: "意图", step: "步骤",
	finding: "发现", report: "卷宗", group: "编组", analysis: "分析", agent: "代理",
};
const NODE_STATUS_LABELS: Record<string, string> = {
	unscanned: "未探测", scanning: "探测中", covered: "已覆盖", out_of_scope: "越界",
	disabled: "关闭", pending: "待测", pending_hint: "待提示", in_progress: "推进中",
	analyzing: "分析中", completed: "已完成", dropped: "放弃", signal: "线索",
	dead_end: "死胡同", confirmed: "已确认", verified: "已验证", hypothesis: "待验证",
	verified_poc: "已复现", submitted: "已提交", solved: "已解出", false_positive: "误报",
	running: "运行中", waiting_children: "等待子", failed: "已失败", open: "待处理",
};
const VERDICT_LABELS: Record<HumanVerdict, string> = {
	confirmed: "已确认", refuted: "证伪", waived: "跳过", unreviewed: "待审",
};

function truncateText(value: string, maxLen: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > maxLen ? `${compact.slice(0, Math.max(0, maxLen - 1))}…` : compact;
}

function nodeStatusTone(node: OpsNode | null): string {
	if (!node) return "";
	if (["verified_poc", "confirmed", "verified", "submitted", "solved", "covered"].includes(node.status)) return "ok";
	if (["dead_end", "false_positive", "out_of_scope"].includes(node.status)) return "danger";
	if (["scanning", "in_progress", "analyzing", "signal", "running", "pending_hint"].includes(node.status)) return "warn";
	return "";
}

function parseDomainPayload(raw: string | null | undefined): NodeDomainPayload | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as NodeDomainPayload) : null;
	} catch (err) {
		console.warn("[node-subwin] ignored malformed domain payload", err instanceof Error ? err.message : String(err));
		return null;
	}
}

interface NodeSubWindowPaneProps {
	nodeId: string;
	activeWsId: string;
	isActive: boolean;
	liveStream: BranchLiveStream | undefined;
	graphNode: OpsNode | null;
	opsGraph: OpsGraphSnapshot | null;
	onFocus: () => void;
	onClose: () => void;
	setOpsGraph: (graph: OpsGraphSnapshot | null) => void;
	showToast: (msg: string) => void;
}

function NodeSubWindowPane({
	nodeId, activeWsId, isActive, liveStream, graphNode, opsGraph, onFocus, onClose, onOpenNode, setOpsGraph, showToast,
}: NodeSubWindowPaneProps & { onOpenNode: (id: string) => void }) {
	const [sessionData, setSessionData] = useState<NodeSubSessionData | null>(null);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [view, setView] = useState<PaneView>("details");
	const requestSeqRef = useRef(0);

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

	const node = sessionData?.node ?? graphNode;
	const payload = useMemo(() => parseDomainPayload(node?.domain_payload_json), [node?.domain_payload_json]);
	const currentVerdict: HumanVerdict = node?.human_verdict ?? "unreviewed";
	const isLive = Boolean(liveStream?.isLive || sessionData?.isLive);
	const subagentRunId = node?.subagent_run_id || sessionData?.activeRun?.id || null;

	useEffect(() => {
		if (!subagentRunId && view === "live") setView("details");
	}, [subagentRunId, view]);

	const refreshOpsGraph = useCallback(async () => {
		try {
			const res = await api.getOpsGraph(activeWsId);
			if (res.graph) setOpsGraph(res.graph);
		} catch (err) {
			console.warn("[node-subwin] best-effort graph refresh failed", err instanceof Error ? err.message : String(err));
		}
	}, [activeWsId, setOpsGraph]);

	const onVerdictUpdated = useCallback((verdict: HumanVerdict) => {
		setSessionData((prev) => prev ? { ...prev, node: { ...prev.node, human_verdict: verdict } } : prev);
	}, []);

	const typeLabel = node ? NODE_TYPE_LABELS[node.node_type] || node.node_type : "节点";
	const statusLabel = node ? NODE_STATUS_LABELS[node.status] || node.status : "加载中";

	return (
		<article className="node-subwin" onMouseDown={() => { if (!isActive) onFocus(); }}>
			<header className="node-subwin-header" style={{ flexWrap: "wrap", rowGap: 6 }}>
				<div className="node-subwin-title" style={{ flexWrap: "wrap", rowGap: 4 }}>
					<span className={`badge ${nodeStatusTone(node)}`}>{typeLabel}</span>
					<span className="badge">{statusLabel}</span>
					<span className="truncate" title={node?.label || nodeId}>{node?.label || nodeId}</span>
				</div>
				<div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0, marginLeft: "auto" }}>
					{isLive ? <span className="ops-badge-live" title="子代理实时运行中">LIVE</span> : null}
					{currentVerdict !== "unreviewed" ? (
						<span className={`ops-badge-verdict is-${currentVerdict}`} data-verdict={currentVerdict}>
							{VERDICT_LABELS[currentVerdict]}
						</span>
					) : null}
					<button type="button" className="btn-xs" title="刷新节点会话历史" aria-label="刷新节点会话历史"
						disabled={loading || refreshing} style={{ width: 24, padding: 0 }}
						onClick={(e) => { e.stopPropagation(); void loadSession(true); }}>
						<RefreshCw size={12} strokeWidth={1.8} aria-hidden="true"
							style={{ opacity: loading || refreshing ? 0.55 : 1 }} />
					</button>
					<button type="button" className="node-subwin-close" title="关闭节点子窗口" aria-label="关闭节点子窗口"
						onClick={(e) => { e.stopPropagation(); onClose(); }}>
						<X size={15} strokeWidth={1.8} aria-hidden="true" />
					</button>
				</div>
			</header>

			<div className="node-subwin-tabs" role="tablist" aria-label="节点检查器视图">
				<button type="button" role="tab" aria-selected={view === "details"}
					className={`node-subwin-tab${view === "details" ? " active" : ""}`}
					style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
					onClick={() => setView("details")}>
					<FileText size={12} strokeWidth={1.8} aria-hidden="true" />
					<span>概览与步骤</span>
				</button>
				{subagentRunId ? (
					<button type="button" role="tab" aria-selected={view === "live"}
						className={`node-subwin-tab${view === "live" ? " active" : ""}`}
						style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
						onClick={() => setView("live")}>
						<RadioTower size={12} strokeWidth={1.8} aria-hidden="true" />
						<span>完整实况</span>
					</button>
				) : null}
			</div>

			<div className="node-subwin-body">
				{view === "live" && subagentRunId ? (
					<div className="node-subwin-live-embed" data-testid="node-subwin-subagent-embed">
						<SubagentWindowView runId={subagentRunId} />
					</div>
				) : (
					<SubWinOverviewTab
						nodeId={nodeId}
						activeWsId={activeWsId}
						node={node}
						payload={payload}
						opsGraph={opsGraph}
						runs={sessionData?.runs ?? []}
						messages={sessionData?.messages ?? []}
						loadingSession={loading}
						currentVerdict={currentVerdict}
						isLive={isLive}
						onVerdictUpdated={onVerdictUpdated}
						onOpenNode={onOpenNode}
						loadSession={loadSession}
						refreshOpsGraph={refreshOpsGraph}
						showToast={showToast}
					/>
				)}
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
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const setOpsGraph = useWorkbenchStore((s) => s.setOpsGraph);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const [layout, setLayout] = useState<DockLayout>("stacked");
	const [customWidth, setCustomWidth] = useState<number | null>(null);
	const [resizing, setResizing] = useState(false);
	const [canResize, setCanResize] = useState(true);
	const panelRef = useRef<HTMLElement | null>(null);
	const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

	// 仅当工作台为左右分栏布局时允许拖拽调整宽度（上下堆叠布局保持 100% 宽度）
	useEffect(() => {
		const panel = panelRef.current;
		const parent = panel?.parentElement;
		if (!panel || !parent) return;
		const updateResizable = () => setCanResize(parent.clientWidth > 640 && window.innerWidth > 1100);
		updateResizable();
		if (typeof ResizeObserver === "undefined") {
			window.addEventListener("resize", updateResizable);
			return () => window.removeEventListener("resize", updateResizable);
		}
		const observer = new ResizeObserver(updateResizable);
		observer.observe(parent);
		window.addEventListener("resize", updateResizable);
		return () => { observer.disconnect(); window.removeEventListener("resize", updateResizable); };
	}, [activeWsId, openNodeWindows.length]);

	useEffect(() => {
		if (!resizing) return;
		const onMouseMove = (event: MouseEvent) => {
			const drag = dragRef.current;
			if (!drag) return;
			const next = Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, drag.startWidth + (drag.startX - event.clientX)));
			setCustomWidth(Math.round(next));
		};
		const onMouseUp = () => { setResizing(false); dragRef.current = null; };
		window.addEventListener("mousemove", onMouseMove);
		window.addEventListener("mouseup", onMouseUp);
		const prevCursor = document.body.style.cursor;
		const prevUserSelect = document.body.style.userSelect;
		document.body.style.cursor = "col-resize";
		document.body.style.userSelect = "none";
		return () => {
			window.removeEventListener("mousemove", onMouseMove); window.removeEventListener("mouseup", onMouseUp);
			document.body.style.cursor = prevCursor; document.body.style.userSelect = prevUserSelect;
		};
	}, [resizing]);

	if (!activeWsId || openNodeWindows.length === 0) return null;
	const activeId = activeNodeWindowId && openNodeWindows.includes(activeNodeWindowId)
		? activeNodeWindowId
		: openNodeWindows[openNodeWindows.length - 1] ?? null;
	const sideBySide = layout === "side-by-side";
	const visibleIds = sideBySide ? openNodeWindows : activeId ? [activeId] : [];
	const nodesById = new Map<string, OpsNode>();
	for (const node of opsGraph?.nodes ?? []) nodesById.set(node.id, node);

	function handleResizeStart(event: ReactMouseEvent<HTMLDivElement>) {
		if (!canResize) return;
		event.preventDefault();
		event.stopPropagation();
		const currentWidth = panelRef.current?.getBoundingClientRect().width ?? 420;
		dragRef.current = { startX: event.clientX, startWidth: currentWidth };
		setResizing(true);
	}

	function handleLayoutChange(next: DockLayout) {
		setLayout(next);
		setCustomWidth(null);
	}

	const panelStyle: CSSProperties = {
		...(canResize && customWidth !== null ? { width: `${customWidth}px` } : {}),
		transition: resizing ? "none" : "width var(--duration-slow) var(--ease-out)",
	};

	return (
		<aside
			ref={panelRef}
			className={`node-subwin-panel${sideBySide ? " is-side-by-side" : ""}`}
			style={panelStyle}
			data-testid="node-subwin-panel"
			aria-label="节点检查器"
		>
			{canResize ? (
				<div
					role="separator"
					aria-orientation="vertical"
					aria-label="调整节点研究分栏宽度"
					title="拖拽调整分栏宽度（360–680px），双击恢复默认"
					onMouseDown={handleResizeStart}
					onDoubleClick={() => setCustomWidth(null)}
					style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 4, zIndex: 6, display: "flex", alignItems: "center", justifyContent: "center", cursor: "col-resize", touchAction: "none", background: resizing ? "rgba(var(--accent-rgb), 0.65)" : "transparent", transition: "background var(--duration-fast)" }}
				>
					<GripVertical size={10} strokeWidth={2} aria-hidden="true"
						style={{ pointerEvents: "none", transform: "translateX(3px)", color: resizing ? "var(--accent)" : "var(--text-muted)", opacity: resizing ? 0.95 : 0.3 }} />
				</div>
			) : null}

			<header className="node-subwin-panel-header">
				<div className="node-subwin-panel-title">
					<PanelRightOpen size={14} strokeWidth={1.7} aria-hidden="true" style={{ color: "var(--accent)", flexShrink: 0 }} />
					<span>节点详情与研究</span>
					<span className="badge">{openNodeWindows.length > 1 ? `${openNodeWindows.length} 节点` : "单节点"}</span>
				</div>
				<div className="node-subwin-panel-actions">
					<button type="button" className={`btn-xs${!sideBySide ? " active" : ""}`} title="单节点聚焦"
						aria-pressed={!sideBySide} onClick={() => handleLayoutChange("stacked")}>
						<PanelRight size={12} strokeWidth={1.8} aria-hidden="true" />
						<span>单窗</span>
					</button>
					<button type="button" className={`btn-xs${sideBySide ? " active" : ""}`} title="多节点并排对比"
						aria-pressed={sideBySide} onClick={() => handleLayoutChange("side-by-side")}>
						<Columns2 size={12} strokeWidth={1.8} aria-hidden="true" />
						<span>并排</span>
					</button>
				</div>
			</header>

			<div className="node-subwin-tabs" style={{ padding: "0 8px", justifyContent: "space-between", gap: 6 }}>
				<div role="tablist" aria-label="打开的节点窗口"
					style={{ display: "flex", alignItems: "center", gap: 2, minWidth: 0, overflowX: "auto", scrollbarWidth: "thin" }}>
					{openNodeWindows.map((id) => {
						const gNode = nodesById.get(id);
						const live = Boolean(branchLiveStreams[id]?.isLive);
						const isActive = id === activeId;
						return (
							<button key={id} type="button" role="tab" aria-selected={isActive}
								className={`node-subwin-tab${isActive ? " active" : ""}`} title={gNode?.label || id}
								style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
								onClick={() => focusNodeWindow(id)}>
								{live ? <Radio size={11} strokeWidth={2} aria-hidden="true" style={{ color: "var(--cyan)", flexShrink: 0 }} /> : null}
								<span style={{ overflow: "hidden", textOverflow: "ellipsis", maxWidth: 150 }}>
									{truncateText(gNode?.label || id, 16)}
								</span>
							</button>
						);
					})}
				</div>
				<span className="canvas-hud-badge" title="最多同时打开 3 个节点研究窗口">{openNodeWindows.length} / 3</span>
			</div>

			<div className="node-subwin-panel-body">
				{visibleIds.map((id) => (
					<NodeSubWindowPane key={id} nodeId={id} activeWsId={activeWsId} isActive={id === activeId}
						liveStream={branchLiveStreams[id]} graphNode={nodesById.get(id) ?? null} opsGraph={opsGraph}
						onFocus={() => focusNodeWindow(id)} onClose={() => closeNodeWindow(id)} onOpenNode={(nid) => openNodeWindow(nid)}
						setOpsGraph={setOpsGraph} showToast={showToast} />
				))}
			</div>
		</aside>
	);
}
