import {
	Braces,
	Columns2,
	FileText,
	GripVertical,
	MessageSquare,
	Network,
	PanelRight,
	PanelRightOpen,
	Radio,
	RefreshCw,
	X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type CSSProperties,
	type MouseEvent as ReactMouseEvent,
} from "react";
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
import { SubWinOverviewTab } from "./subwin/SubWinOverviewTab";
import { SubWinProjectionTab } from "./subwin/SubWinProjectionTab";
import { SubWinSessionTab } from "./subwin/SubWinSessionTab";

type DockLayout = "stacked" | "side-by-side";
type SubWindowTab = "overview" | "dual" | "session";

const MIN_PANEL_WIDTH = 360;
const MAX_PANEL_WIDTH = 680;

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
	disabled: "已关闭", pending: "待测试", pending_hint: "待人工提示", in_progress: "推进中",
	analyzing: "分析中", completed: "已完成", dropped: "已放弃", signal: "发现线索",
	dead_end: "死胡同", confirmed: "已确认", verified: "已验证", hypothesis: "待验证",
	verified_poc: "PoC 已验证", submitted: "已提交", solved: "已解出", false_positive: "误报",
	running: "运行中", open: "待处理",
};
const VERDICT_LABELS: Record<HumanVerdict, string> = {
	confirmed: "已确认", refuted: "证伪", waived: "跳过", unreviewed: "待审",
};
const TAB_OPTIONS: Array<{ id: SubWindowTab; label: string; icon: LucideIcon }> = [
	{ id: "overview", label: "详情 & Hint", icon: FileText },
	{ id: "dual", label: "双轨代码", icon: Braces },
	{ id: "session", label: "子会话", icon: MessageSquare },
];

function truncateText(value: string, maxLen: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > maxLen ? `${compact.slice(0, Math.max(0, maxLen - 1))}…` : compact;
}

function nodeStatusTone(node: OpsNode | null): string {
	if (!node) return "";
	if (
		node.status === "verified_poc" ||
		node.status === "confirmed" ||
		node.status === "verified" ||
		node.status === "submitted" ||
		node.status === "solved" ||
		node.status === "covered"
	) return "ok";
	if (node.status === "dead_end" || node.status === "false_positive" || node.status === "out_of_scope") return "danger";
	if (["scanning", "in_progress", "analyzing", "signal", "running", "pending_hint"].includes(node.status)) return "warn";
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
	const [tab, setTab] = useState<SubWindowTab>("overview");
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
			<header className="node-subwin-header" style={{ flexWrap: "wrap", rowGap: 6 }}>
				<div className="node-subwin-title" style={{ flexWrap: "wrap", rowGap: 4 }}>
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
				<div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0, marginLeft: "auto" }}>
					{isLive ? <span className="ops-badge-live" title="子代理实时运行中">LIVE</span> : null}
					{currentVerdict !== "unreviewed" ? (
						<span className={`ops-badge-verdict is-${currentVerdict}`} data-verdict={currentVerdict}>
							{VERDICT_LABELS[currentVerdict]}
						</span>
					) : null}
					{activeHintCount > 0 ? (
						<span className="ops-badge-hint" title="存在活跃人工 Hint">Hint {activeHintCount}</span>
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

			<div className="node-subwin-tabs" role="tablist" aria-label="节点研究标签">
				{TAB_OPTIONS.map((item) => {
					const TabIcon = item.icon;
					return (
						<button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
							className={`node-subwin-tab${tab === item.id ? " active" : ""}`}
							style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
							onClick={() => setTab(item.id)}>
							<TabIcon size={12} strokeWidth={1.8} aria-hidden="true" />
							<span>{item.label}</span>
						</button>
					);
				})}
			</div>

			<div className="node-subwin-body">
				{tab === "overview" ? (
					<SubWinOverviewTab
						nodeId={nodeId}
						activeWsId={activeWsId}
						node={node}
						payload={payload}
						currentVerdict={currentVerdict}
						isLive={isLive}
						onVerdictUpdated={onVerdictUpdated}
						onJumpTab={setTab}
						loadSession={loadSession}
						refreshOpsGraph={refreshOpsGraph}
						showToast={showToast}
					/>
				) : null}
				{tab === "dual" ? <SubWinDualTrackTab payload={payload} node={node} showToast={showToast} /> : null}
				{tab === "session" ? (
					<div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
						{sessionData?.projection ? (
							<details
								style={{
									borderBottom: "1px solid var(--border)",
									padding: "6px 10px",
									background: "var(--overlay-1)",
									flexShrink: 0,
								}}
							>
								<summary
									className="mono-sm"
									style={{
										cursor: "pointer",
										display: "inline-flex",
										alignItems: "center",
										gap: 5,
										color: "var(--text-muted)",
									}}
								>
									<Network size={11} strokeWidth={1.8} aria-hidden="true" />
									<span>血缘投影上下文（只读折叠）</span>
								</summary>
								<div style={{ maxHeight: 220, overflowY: "auto", marginTop: 6 }}>
									<SubWinProjectionTab
										projection={sessionData.projection}
										nodeId={nodeId}
										openNodeWindow={openNodeWindow}
										onFocus={onFocus}
									/>
								</div>
							</details>
						) : null}
						<SubWinSessionTab nodeId={nodeId} activeWsId={activeWsId} loading={loading} isLive={isLive}
							liveStream={liveStream} sessionData={sessionData} node={node} roleOptions={roleOptions}
							appendOptimisticMessage={appendOptimisticMessage} loadSession={loadSession}
							refreshOpsGraph={refreshOpsGraph} openNodeWindow={openNodeWindow} showToast={showToast} />
					</div>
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
	const [customWidth, setCustomWidth] = useState<number | null>(null);
	const [resizing, setResizing] = useState(false);
	const [canResize, setCanResize] = useState(true);
	const panelRef = useRef<HTMLElement | null>(null);
	const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

	const roleOptions = useMemo(() => {
		const profiles: RoleProfileDef[] = roleProfiles ?? [];
		if (profiles.length > 0) {
			return profiles.map((profile) => ({
				id: profile.id, label: `${profile.shortLabel || profile.name || profile.id} · ${profile.id}`,
			}));
		}
		return FALLBACK_ROLE_OPTIONS;
	}, [roleProfiles]);

	// 仅当工作台为左右分栏布局时允许拖拽调整宽度（上下堆叠布局保持 100% 宽度）
	useEffect(() => {
		const panel = panelRef.current;
		const parent = panel?.parentElement;
		if (!panel || !parent) return;
		const updateResizable = () => {
			const horizontal = parent.clientWidth > 640 && window.innerWidth > 1100;
			setCanResize(horizontal);
		};
		updateResizable();
		if (typeof ResizeObserver === "undefined") {
			window.addEventListener("resize", updateResizable);
			return () => window.removeEventListener("resize", updateResizable);
		}
		const observer = new ResizeObserver(updateResizable);
		observer.observe(parent);
		window.addEventListener("resize", updateResizable);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", updateResizable);
		};
	}, [activeWsId, openNodeWindows.length]);

	useEffect(() => {
		if (!resizing) return;
		const onMouseMove = (event: MouseEvent) => {
			const drag = dragRef.current;
			if (!drag) return;
			const next = Math.min(
				MAX_PANEL_WIDTH,
				Math.max(MIN_PANEL_WIDTH, drag.startWidth + (drag.startX - event.clientX)),
			);
			setCustomWidth(Math.round(next));
		};
		const onMouseUp = () => {
			setResizing(false);
			dragRef.current = null;
		};
		window.addEventListener("mousemove", onMouseMove);
		window.addEventListener("mouseup", onMouseUp);
		const prevCursor = document.body.style.cursor;
		const prevUserSelect = document.body.style.userSelect;
		document.body.style.cursor = "col-resize";
		document.body.style.userSelect = "none";
		return () => {
			window.removeEventListener("mousemove", onMouseMove);
			window.removeEventListener("mouseup", onMouseUp);
			document.body.style.cursor = prevCursor;
			document.body.style.userSelect = prevUserSelect;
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
			aria-label="节点研究工作台"
		>
			{canResize ? (
				<div
					role="separator"
					aria-orientation="vertical"
					aria-label="调整节点研究分栏宽度"
					title="拖拽调整分栏宽度（360–680px），双击恢复默认"
					onMouseDown={handleResizeStart}
					onDoubleClick={() => setCustomWidth(null)}
					style={{
						position: "absolute",
						left: 0,
						top: 0,
						bottom: 0,
						width: 4,
						zIndex: 6,
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						cursor: "col-resize",
						touchAction: "none",
						background: resizing ? "rgba(var(--accent-rgb), 0.65)" : "transparent",
						transition: "background var(--duration-fast)",
					}}
				>
					<GripVertical
						size={10}
						strokeWidth={2}
						aria-hidden="true"
						style={{
							pointerEvents: "none",
							transform: "translateX(3px)",
							color: resizing ? "var(--accent)" : "var(--text-muted)",
							opacity: resizing ? 0.95 : 0.3,
						}}
					/>
				</div>
			) : null}

			<header className="node-subwin-panel-header">
				<div className="node-subwin-panel-title">
					<PanelRightOpen
						size={14}
						strokeWidth={1.7}
						aria-hidden="true"
						style={{ color: "var(--accent)", flexShrink: 0 }}
					/>
					<span>节点详情与研究</span>
					<span className="badge">{openNodeWindows.length > 1 ? `${openNodeWindows.length} 节点` : "单节点"}</span>
				</div>
				<div className="node-subwin-panel-actions">
					<button
						type="button"
						className={`btn-xs${!sideBySide ? " active" : ""}`}
						title="单节点聚焦"
						aria-pressed={!sideBySide}
						onClick={() => handleLayoutChange("stacked")}
					>
						<PanelRight size={12} strokeWidth={1.8} aria-hidden="true" />
						<span>单窗</span>
					</button>
					<button
						type="button"
						className={`btn-xs${sideBySide ? " active" : ""}`}
						title="多节点并排对比"
						aria-pressed={sideBySide}
						onClick={() => handleLayoutChange("side-by-side")}
					>
						<Columns2 size={12} strokeWidth={1.8} aria-hidden="true" />
						<span>并排</span>
					</button>
				</div>
			</header>

			<div
				className="node-subwin-tabs"
				style={{ padding: "0 8px", justifyContent: "space-between", gap: 6 }}
			>
				<div
					role="tablist"
					aria-label="打开的节点窗口"
					style={{
						display: "flex",
						alignItems: "center",
						gap: 2,
						minWidth: 0,
						overflowX: "auto",
						scrollbarWidth: "thin",
					}}
				>
					{openNodeWindows.map((id) => {
						const gNode = nodesById.get(id);
						const live = Boolean(branchLiveStreams[id]?.isLive);
						const isActive = id === activeId;
						return (
							<button
								key={id}
								type="button"
								role="tab"
								aria-selected={isActive}
								className={`node-subwin-tab${isActive ? " active" : ""}`}
								title={gNode?.label || id}
								style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
								onClick={() => focusNodeWindow(id)}
							>
								{live ? (
									<Radio
										size={11}
										strokeWidth={2}
										aria-hidden="true"
										style={{ color: "var(--cyan)", flexShrink: 0 }}
									/>
								) : null}
								<span style={{ overflow: "hidden", textOverflow: "ellipsis", maxWidth: 150 }}>
									{truncateText(gNode?.label || id, 16)}
								</span>
							</button>
						);
					})}
				</div>
				<span className="canvas-hud-badge" title="最多同时打开 3 个节点研究窗口">
					{openNodeWindows.length} / 3
				</span>
			</div>

			<div className="node-subwin-panel-body">
				{visibleIds.map((id) => (
					<NodeSubWindowPane key={id} nodeId={id} activeWsId={activeWsId} isActive={id === activeId}
						liveStream={branchLiveStreams[id]} graphNode={nodesById.get(id) ?? null} opsGraph={opsGraph}
						roleOptions={roleOptions} onFocus={() => focusNodeWindow(id)} onClose={() => closeNodeWindow(id)}
						openNodeWindow={openNodeWindow} setOpsGraph={setOpsGraph} showToast={showToast} />
				))}
			</div>
		</aside>
	);
}
