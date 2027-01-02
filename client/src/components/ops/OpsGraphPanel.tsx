import {
	MiniMap,
	ReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ArrowLeft, FileText } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { makeOpsGraphKey } from "../../stores/slices/opsCanvasSlice";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { HumanVerdict } from "../../types";
import { AgentCircleNode } from "./AgentCircleNode";
import { CanvasAtmosphereBackdrop } from "./CanvasAtmosphereBackdrop";
import { CanvasZoomController } from "./CanvasZoomController";
import { GlowEdge } from "./GlowEdge";
import { NodeSubSessionWindow } from "./NodeSubSessionWindow";
import { OpsCanvasFocusContext, type OpsCanvasFocusState } from "./OpsCanvasFocusContext";
import { OpsCanvasToolbar } from "./OpsCanvasToolbar";
import { OpsNodeCard } from "./OpsNodeCard";
import { OpsScopeManager } from "./OpsScopeManager";
import { ScopeFolderNode } from "./ScopeFolderNode";
import {
	buildFlowElements,
	collectGroupMemberIds,
	computeFlowLayout,
	computeLineageFocus,
	computeScopeBreadcrumb,
	computeScopeChecklists,
	computeScopeStatsById,
	computeTopologySignature,
	extractOpsGraph,
	filterGraphForView,
	injectExpandedDecisiveSteps,
	isNodeLive,
	NODE_WIDTH,
	readOpsNodeMeta,
	resolveScopeFolderStatus,
	selectVisibleScopedGraph,
	type DecisiveCanvasStepSpec,
	type FlowLayout,
	type FlowRankDir,
} from "./ops-layout";
import { extractDecisiveCanvasSteps } from "./subwin/subwinSteps";

const SharedBrowserView = lazy(() =>
	import("../browser/SharedBrowserView").then((m) => ({ default: m.SharedBrowserView })),
);

interface OpsGraphPanelProps {
	onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void;
}

const NODE_TYPES = {
	opsCard: OpsNodeCard,
	agentCircle: AgentCircleNode,
	scopeFolder: ScopeFolderNode,
};

const EDGE_TYPES = {
	glow: GlowEdge,
};

const VERDICT_TOAST_LABELS: Record<HumanVerdict, string> = {
	unreviewed: "待复核",
	confirmed: "已确认",
	refuted: "证伪",
	waived: "跳过",
};

export function OpsGraphPanel({ onStartResize }: OpsGraphPanelProps) {
	const opsOpen = useWorkbenchStore((s) => s.opsOpen);
	const opsFullscreen = useWorkbenchStore((s) => s.opsFullscreen);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const rightPaneTab = useWorkbenchStore((s) => s.rightPaneTab);
	const opsViewMode = useWorkbenchStore((s) => s.opsViewMode);
	const selectedOpsNodeId = useWorkbenchStore((s) => s.selectedOpsNodeId);
	const openNodeWindows = useWorkbenchStore((s) => s.openNodeWindows);
	const activeNodeWindowId = useWorkbenchStore((s) => s.activeNodeWindowId);
	// Stable fingerprint of currently live node ids so streaming tokens do not trigger canvas churn
	const liveNodeKey = useWorkbenchStore((s) => {
		let key = "";
		for (const id of Object.keys(s.branchLiveStreams)) {
			if (s.branchLiveStreams[id]?.isLive) key += `${id}\u0001`;
		}
		return key;
	});
	const liveNodeIds = useMemo(
		() => new Set(liveNodeKey.split("\u0001").filter(Boolean)),
		[liveNodeKey],
	);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const opsGraphOwnerKey = useWorkbenchStore((s) => s.opsGraphOwnerKey);
	const opsGraphScope = useWorkbenchStore((s) => s.opsGraphScope);
	const activeScopeId = useWorkbenchStore((s) => s.activeScopeId);
	const expandedScopeIds = useWorkbenchStore((s) => s.expandedScopeIds);
	const hideFailedScopes = useWorkbenchStore((s) => s.hideFailedScopes);
	const toggleHideFailedScopes = useWorkbenchStore((s) => s.toggleHideFailedScopes);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const setRightPaneTab = useWorkbenchStore((s) => s.setRightPaneTab);
	const setOpsViewMode = useWorkbenchStore((s) => s.setOpsViewMode);
	const setOpsGraphScope = useWorkbenchStore((s) => s.setOpsGraphScope);
	const setSelectedOpsNodeId = useWorkbenchStore((s) => s.setSelectedOpsNodeId);
	const setOpsGraph = useWorkbenchStore((s) => s.setOpsGraph);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const enterScope = useWorkbenchStore((s) => s.enterScope);
	const toggleExpandScope = useWorkbenchStore((s) => s.toggleExpandScope);
	const resetScopeView = useWorkbenchStore((s) => s.resetScopeView);

	const [layoutSeed, setLayoutSeed] = useState(0);
	const [showStepNodes, setShowStepNodes] = useState(false);
	const [showMessageEdges, setShowMessageEdges] = useState(false);
	const [showMiniMap, setShowMiniMap] = useState(false);
	const [expandedStepAgentIds, setExpandedStepAgentIds] = useState<string[]>([]);
	const [loadingStepAgentIds, setLoadingStepAgentIds] = useState<string[]>([]);
	const [decisiveStepsByAgentId, setDecisiveStepsByAgentId] = useState<Record<string, DecisiveCanvasStepSpec[]>>({});
	const [groupBusy, setGroupBusy] = useState(false);
	const [groupComposerOpen, setGroupComposerOpen] = useState(false);
	const [groupLabel, setGroupLabel] = useState("");
	const [verdictBusy, setVerdictBusy] = useState(false);
	const [compactHud, setCompactHud] = useState(false);
	const [ultraCompactHud, setUltraCompactHud] = useState(false);
	const [canvasWidth, setCanvasWidth] = useState(0);
	const [flowReady, setFlowReady] = useState(false);
	const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

	const canvasWrapRef = useRef<HTMLDivElement | null>(null);
	const canvasStageRef = useRef<HTMLDivElement | null>(null);
	const hoverTimerRef = useRef<number | null>(null);
	const layoutCacheRef = useRef<{ sig: string; layout: FlowLayout } | null>(null);

	const hasGraph = Boolean(opsGraph && activeWsId);

	useEffect(() => {
		const el = canvasWrapRef.current;
		if (!el) return;
		let rafId = 0;
		const applyCompact = () => {
			rafId = 0;
			const width = el.clientWidth;
			const nextCompact = width > 0 && width < 880;
			const nextUltra = width > 0 && width < 600;
			setCompactHud((prev) => (prev === nextCompact ? prev : nextCompact));
			setUltraCompactHud((prev) => (prev === nextUltra ? prev : nextUltra));
		};
		const scheduleCompact = () => {
			if (rafId) return;
			rafId = window.requestAnimationFrame(applyCompact);
		};
		applyCompact();
		if (typeof ResizeObserver === "undefined") {
			window.addEventListener("resize", scheduleCompact);
			return () => {
				if (rafId) window.cancelAnimationFrame(rafId);
				window.removeEventListener("resize", scheduleCompact);
			};
		}
		const observer = new ResizeObserver(scheduleCompact);
		observer.observe(el);
		return () => {
			if (rafId) window.cancelAnimationFrame(rafId);
			observer.disconnect();
		};
	}, [hasGraph, opsOpen, workspaceMode]);

	useEffect(() => {
		const el = canvasStageRef.current;
		if (!el) return;
		let rafId = 0;
		const applyWidth = () => {
			rafId = 0;
			const nextWidth = el.clientWidth;
			setCanvasWidth((prev) => (prev === nextWidth ? prev : nextWidth));
		};
		const scheduleWidth = () => {
			if (rafId) return;
			rafId = window.requestAnimationFrame(applyWidth);
		};
		applyWidth();
		if (typeof ResizeObserver === "undefined") {
			window.addEventListener("resize", scheduleWidth);
			return () => {
				if (rafId) window.cancelAnimationFrame(rafId);
				window.removeEventListener("resize", scheduleWidth);
			};
		}
		const observer = new ResizeObserver(scheduleWidth);
		observer.observe(el);
		return () => {
			if (rafId) window.cancelAnimationFrame(rafId);
			observer.disconnect();
		};
	}, [hasGraph, opsOpen, workspaceMode]);

	const clearHoverTimer = useCallback(() => {
		if (hoverTimerRef.current !== null) {
			window.clearTimeout(hoverTimerRef.current);
			hoverTimerRef.current = null;
		}
	}, []);

	const scheduleHover = useCallback((nodeId: string | null, delay = 180) => {
		if (hoverTimerRef.current !== null) {
			window.clearTimeout(hoverTimerRef.current);
		}
		hoverTimerRef.current = window.setTimeout(() => {
			hoverTimerRef.current = null;
			setHoveredNodeId(nodeId);
		}, delay);
	}, []);

	const clearHoverNow = useCallback(() => {
		clearHoverTimer();
		setHoveredNodeId(null);
	}, [clearHoverTimer]);

	useEffect(() => () => clearHoverTimer(), [clearHoverTimer]);

	const scopeStats = useMemo(() => computeScopeStatsById(opsGraph), [opsGraph]);
	const failedScopeCount = useMemo(() => {
		if (!opsGraph) return 0;
		const scopes = opsGraph.nodes.filter((n) => n.node_type === "scope");
		const rootScope = scopes.find((n) => !n.parent_scope_id) || scopes.find((n) => n.id.startsWith("scope_root_"));
		const activeId = activeScopeId && scopes.some((s) => s.id === activeScopeId) ? activeScopeId : rootScope?.id ?? null;
		if (!activeId) return 0;
		return scopes.filter((s) => {
			if (s.parent_scope_id !== activeId) return false;
			const stats = scopeStats[s.id];
			return Boolean(stats) && resolveScopeFolderStatus(s.status || "", stats) === "failed";
		}).length;
	}, [opsGraph, activeScopeId, scopeStats]);
	const scopedRaw = useMemo(
		() => selectVisibleScopedGraph(opsGraph, activeScopeId, expandedScopeIds, { hideFailedScopes }),
		[opsGraph, activeScopeId, expandedScopeIds, hideFailedScopes],
	);
	const scopeChecklists = useMemo(() => computeScopeChecklists(opsGraph), [opsGraph]);
	const scopePath = useMemo(() => computeScopeBreadcrumb(opsGraph, activeScopeId), [opsGraph, activeScopeId]);
	const filteredRaw = useMemo(
		() =>
			filterGraphForView(
				opsGraph ? { ...opsGraph, nodes: scopedRaw.nodes, edges: scopedRaw.edges } : null,
				opsViewMode,
				showStepNodes,
			),
		[opsGraph, scopedRaw, opsViewMode, showStepNodes],
	);
	const canvasRaw = useMemo(
		() =>
			injectExpandedDecisiveSteps(
				filteredRaw.nodes,
				filteredRaw.edges,
				expandedStepAgentIds,
				decisiveStepsByAgentId,
			),
		[filteredRaw, expandedStepAgentIds, decisiveStepsByAgentId],
	);

	useEffect(() => {
		resetScopeView();
		setExpandedStepAgentIds([]);
	}, [activeWsId, activeSessionId, resetScopeView]);

	useEffect(() => {
		clearHoverNow();
		if (opsViewMode === "manage") setFlowReady(false);
	}, [opsViewMode, activeWsId, clearHoverNow]);

	useEffect(() => {
		if (hoveredNodeId && !filteredRaw.nodes.some((n) => n.id === hoveredNodeId)) {
			clearHoverNow();
		}
	}, [filteredRaw, hoveredNodeId, clearHoverNow]);

	useEffect(() => {
		if (selectedOpsNodeId) clearHoverNow();
	}, [selectedOpsNodeId, clearHoverNow]);

	useEffect(() => {
		if (!selectedOpsNodeId) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Enter" || event.defaultPrevented) return;
			if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
			const target = event.target;
			if (target instanceof Element && target.closest("input, textarea, select, button, a, [contenteditable='true'], [role='dialog']")) {
				return;
			}
			if (document.querySelector("#settingsModal, .cmdk-backdrop, [aria-modal='true']")) return;
			event.preventDefault();
			openNodeWindow(selectedOpsNodeId);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [selectedOpsNodeId, openNodeWindow]);

	const handleToggleGroupCollapse = useCallback(
		async (groupNodeId: string, collapsed: boolean) => {
			if (!activeWsId) return;
			try {
				const res = await api.toggleOpsGroupCollapse(activeWsId, groupNodeId, collapsed);
				const graph = extractOpsGraph(res);
				if (graph) setOpsGraph(graph);
				else {
					const refreshed = await api.getOpsGraph(activeWsId);
					setOpsGraph(refreshed.graph);
				}
				showToast(collapsed ? "宏节点已折叠" : "宏节点已展开");
			} catch (err) {
				showToast(`折叠切换失败：${err instanceof Error ? err.message : String(err)}`);
			}
		},
		[activeWsId, setOpsGraph, showToast],
	);

	const focusNodeId = selectedOpsNodeId || activeNodeWindowId || hoveredNodeId;
	const lineage = useMemo(
		() => computeLineageFocus(focusNodeId, canvasRaw.nodes, canvasRaw.edges),
		[focusNodeId, canvasRaw],
	);

	const narrowCanvas = canvasWidth > 0 && canvasWidth < 720;
	const rankdir: FlowRankDir = (workspaceMode === "split" && !opsFullscreen) || narrowCanvas ? "TB" : "LR";

	// Cache Dagre layout strictly by topology signature — livePulse/status/summary updates trigger 0 Dagre runs.
	const topologySignature = useMemo(
		() => computeTopologySignature(canvasRaw.nodes, canvasRaw.edges, rankdir, layoutSeed),
		[canvasRaw.nodes, canvasRaw.edges, rankdir, layoutSeed],
	);
	const flowLayout = useMemo(() => {
		const cached = layoutCacheRef.current;
		if (cached && cached.sig === topologySignature) return cached.layout;
		if (typeof performance !== "undefined" && typeof performance.mark === "function") {
			performance.mark("secdeck:dagre-layout");
		}
		const computed = computeFlowLayout(canvasRaw.nodes, canvasRaw.edges, rankdir);
		layoutCacheRef.current = { sig: topologySignature, layout: computed };
		return computed;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [topologySignature]);

	const handleToggleExpandScopeStable = useCallback(
		(scopeId: string) => toggleExpandScope(scopeId),
		[toggleExpandScope],
	);
	const handleEnterScopeStable = useCallback(
		(scopeId: string) => enterScope(scopeId),
		[enterScope],
	);
	const handleToggleExpandSteps = useCallback(
		async (agentNodeId: string) => {
			if (!activeWsId) return;
			if (expandedStepAgentIds.includes(agentNodeId)) {
				setExpandedStepAgentIds((prev) => prev.filter((id) => id !== agentNodeId));
				return;
			}
			const cached = decisiveStepsByAgentId[agentNodeId];
			if (cached && cached.length > 0) {
				setExpandedStepAgentIds((prev) => (prev.includes(agentNodeId) ? prev : [...prev, agentNodeId]));
				return;
			}
			setLoadingStepAgentIds((prev) => (prev.includes(agentNodeId) ? prev : [...prev, agentNodeId]));
			try {
				const history = await api.getOpsNodeSession(activeWsId, agentNodeId);
				const extracted = extractDecisiveCanvasSteps(history.messages, 4);
				if (extracted.length === 0) {
					showToast("该节点暂无可拆解的决定性工具步骤");
					return;
				}
				setDecisiveStepsByAgentId((prev) => ({ ...prev, [agentNodeId]: extracted }));
				setExpandedStepAgentIds((prev) => (prev.includes(agentNodeId) ? prev : [...prev, agentNodeId]));
			} catch (err) {
				showToast(`拆解关键步骤失败：${err instanceof Error ? err.message : String(err)}`);
			} finally {
				setLoadingStepAgentIds((prev) => prev.filter((id) => id !== agentNodeId));
			}
		},
		[activeWsId, expandedStepAgentIds, decisiveStepsByAgentId, showToast],
	);
	const stepCountByAgentId = useMemo(() => {
		const counts: Record<string, number> = {};
		for (const [id, list] of Object.entries(decisiveStepsByAgentId)) counts[id] = list.length;
		return counts;
	}, [decisiveStepsByAgentId]);

	const flowElements = useMemo(() => {
		void layoutSeed;
		return buildFlowElements(canvasRaw.nodes, flowLayout, handleToggleGroupCollapse, {
			activeScopeId: activeScopeId ?? scopePath[0]?.id ?? null,
			expandedScopeIds,
			onToggleExpandScope: handleToggleExpandScopeStable,
			onEnterScope: handleEnterScopeStable,
			scopeStats,
			rankdir,
			scopeChecklists,
			showMessageEdges,
			expandedStepAgentIds,
			loadingStepAgentIds,
			stepCountByAgentId,
			onToggleExpandSteps: (id) => { void handleToggleExpandSteps(id); },
		});
	}, [
		canvasRaw,
		flowLayout,
		layoutSeed,
		handleToggleGroupCollapse,
		activeScopeId,
		expandedScopeIds,
		scopePath,
		scopeStats,
		scopeChecklists,
		rankdir,
		showMessageEdges,
		expandedStepAgentIds,
		loadingStepAgentIds,
		stepCountByAgentId,
		handleToggleExpandSteps,
		handleToggleExpandScopeStable,
		handleEnterScopeStable,
	]);

	const expectedGraphKey = makeOpsGraphKey(activeWsId, opsGraphScope, activeSessionId);
	const isGraphSynced = Boolean(opsGraph && expectedGraphKey && opsGraphOwnerKey === expectedGraphKey);
	// Camera context excludes expandedScopeIds/hideFailedScopes so expanding in Split view NEVER snaps zoom back to overview.
	const graphContextKey = `${expectedGraphKey || "none"}:${opsViewMode}:${rankdir}:${activeScopeId || "root"}`;

	const layoutBounds = useMemo(() => {
		if (flowElements.nodes.length === 0) return null;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const n of flowElements.nodes) {
			const w = n.initialWidth ?? NODE_WIDTH;
			const h = n.initialHeight ?? 112;
			if (n.position.x < minX) minX = n.position.x;
			if (n.position.y < minY) minY = n.position.y;
			if (n.position.x + w > maxX) maxX = n.position.x + w;
			if (n.position.y + h > maxY) maxY = n.position.y + h;
		}
		if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
		return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
	}, [flowElements.nodes]);

	const canvasFocusValue = useMemo<OpsCanvasFocusState>(() => {
		const activeLiveIds = new Set(liveNodeIds);
		for (const n of filteredRaw.nodes) {
			if (isNodeLive(n, liveNodeIds)) activeLiveIds.add(n.id);
		}
		return {
			selectedNodeId: selectedOpsNodeId,
			lineageActive: lineage.active,
			lineageNodeIds: lineage.nodeIds,
			lineageEdgeIds: lineage.edgeIds,
			liveNodeIds: activeLiveIds,
			isNarrowCanvas: narrowCanvas,
		};
	}, [selectedOpsNodeId, lineage, liveNodeIds, filteredRaw.nodes, narrowCanvas]);

	const selectedNode = useMemo(() => {
		if (!opsGraph || !selectedOpsNodeId) return null;
		return opsGraph.nodes.find((n) => n.id === selectedOpsNodeId) || null;
	}, [opsGraph, selectedOpsNodeId]);

	async function handleExport(format: "markdown" | "html" | "sarif") {
		if (!activeWsId) return;
		try {
			const res = await api.exportOpsReport(activeWsId, format);
			const mime =
				format === "html"
					? "text/html;charset=utf-8"
					: format === "sarif"
						? "application/json;charset=utf-8"
						: "text/markdown;charset=utf-8";
			const blob = new Blob([res.content], { type: mime });
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = res.filename;
			document.body.appendChild(a);
			a.click();
			a.remove();
			URL.revokeObjectURL(url);
			showToast(`已导出报告：${res.filename}`);
		} catch (err) {
			showToast(`导出失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleSetVerdict(nodeId: string, verdict: HumanVerdict) {
		if (!activeWsId) return;
		setVerdictBusy(true);
		try {
			const res = await api.setOpsNodeVerdict(activeWsId, nodeId, verdict);
			const graph = extractOpsGraph(res);
			if (graph) setOpsGraph(graph);
			else {
				const refreshed = await api.getOpsGraph(activeWsId);
				setOpsGraph(refreshed.graph);
			}
			showToast(`人工验收状态已更新：${VERDICT_TOAST_LABELS[verdict]}`);
		} catch (err) {
			showToast(`验收更新失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setVerdictBusy(false);
		}
	}

	function handleCancelGroupComposer() {
		setGroupComposerOpen(false);
		setGroupLabel("");
	}

	function handleToggleGroupComposer() {
		if (groupComposerOpen) {
			handleCancelGroupComposer();
			return;
		}
		if (!selectedNode) {
			showToast("请先在画布中选中一个节点");
			return;
		}
		if (selectedNode.node_type === "group") {
			showToast("宏节点不可重复归组");
			return;
		}
		setGroupLabel(`${selectedNode.label} · 宏组`);
		setGroupComposerOpen(true);
	}

	async function handleCreateGroup(labelOverride?: string) {
		if (!activeWsId) return;
		if (!selectedNode) {
			showToast("请先在画布中选中一个节点");
			return;
		}
		if (selectedNode.node_type === "group") {
			showToast("宏节点不可重复归组");
			return;
		}
		const memberIds = collectGroupMemberIds(selectedNode.id, opsGraph?.nodes ?? [], opsGraph?.edges ?? []);
		const rawLabel = labelOverride ?? (groupComposerOpen ? groupLabel : "");
		const label = rawLabel.trim() || `${selectedNode.label} · 宏组`;
		setGroupBusy(true);
		try {
			const res = await api.createOpsGroup(activeWsId, {
				label,
				summary: `手工归组：以 ${selectedNode.label} 为核心，共 ${memberIds.length} 个节点`,
				nodeIds: memberIds,
				collapsed: false,
			});
			const graph = extractOpsGraph(res);
			if (graph) setOpsGraph(graph);
			else {
				const refreshed = await api.getOpsGraph(activeWsId);
				setOpsGraph(refreshed.graph);
			}
			setGroupComposerOpen(false);
			setGroupLabel("");
			showToast(`已创建宏节点组「${label}」（${memberIds.length} 个节点）`);
		} catch (err) {
			showToast(`归组失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setGroupBusy(false);
		}
	}

	const stats = opsGraph?.stats;
	const graphNodes = opsGraph?.nodes ?? [];
	const assetCount = stats?.assetsTotal ?? graphNodes.filter((n) => n.node_type === "asset").length;
	const findingCount = stats
		? (stats.findingsConfirmed ?? 0) + (stats.findingsHypothesis ?? 0)
		: graphNodes.filter((n) => n.node_type === "finding").length;
	const stepsTotal = stats?.stepsTotal ?? 0;
	const isBrowserPane =
		workspaceMode === "browser" || (workspaceMode === "split" && rightPaneTab === "browser");

	return (
		<section
			className={`ops-panel${opsOpen ? "" : " collapsed"}${opsFullscreen ? " fullscreen" : ""}`}
			id="opsGraphPanel"
			data-open-node-windows={openNodeWindows.length}
		>
			{!opsFullscreen && <div className="resize-handle resize-handle-left" onMouseDown={onStartResize} />}
			<div className="ops-panel-inner">
				{workspaceMode === "split" && (
					<div className="right-pane-tabs" role="tablist" aria-label="右侧面板切换">
						<button
							type="button"
							id="rightPaneTabCanvas"
							role="tab"
							aria-selected={rightPaneTab === "canvas"}
							className={`right-pane-tab${rightPaneTab === "canvas" ? " active" : ""}`}
							onClick={() => setRightPaneTab("canvas")}
						>
							画布
						</button>
						<button
							type="button"
							id="rightPaneTabBrowser"
							role="tab"
							aria-selected={rightPaneTab === "browser"}
							className={`right-pane-tab${rightPaneTab === "browser" ? " active" : ""}`}
							onClick={() => setRightPaneTab("browser")}
						>
							浏览器
						</button>
					</div>
				)}
				<div className="ops-graph-pane" hidden={isBrowserPane}>
					{opsOpen && opsGraph && activeWsId ? (
						<div className="ops-workspace-split">
							<div className="ops-canvas-stage" ref={canvasStageRef} data-rankdir={rankdir}>
								<div className="ops-canvas-wrap" ref={canvasWrapRef}>
									{opsViewMode !== "manage" && <CanvasAtmosphereBackdrop />}

									<OpsCanvasToolbar
										assetCount={assetCount}
										findingCount={findingCount}
										stepsTotal={stepsTotal}
										compactHud={compactHud}
										ultraCompactHud={ultraCompactHud}
										onAutoLayout={() => setLayoutSeed((n) => n + 1)}
										showStepNodes={showStepNodes}
										onToggleStepNodes={() => setShowStepNodes((v) => !v)}
										showMessageEdges={showMessageEdges}
										onToggleMessageEdges={() => setShowMessageEdges((v) => !v)}
										showMiniMap={showMiniMap}
										onToggleMiniMap={() => setShowMiniMap((v) => !v)}
										groupBusy={groupBusy}
										groupComposerOpen={groupComposerOpen}
										groupLabel={groupLabel}
										onGroupLabelChange={setGroupLabel}
										onGroupSelected={() => void handleCreateGroup()}
										onToggleGroupComposer={handleToggleGroupComposer}
										onCancelGroupComposer={handleCancelGroupComposer}
										onConfirmGroup={(label) => void handleCreateGroup(label)}
										onExport={(format) => void handleExport(format)}
										verdictBusy={verdictBusy}
										onSetVerdict={(nodeId, verdict) => void handleSetVerdict(nodeId, verdict)}
										scopePath={scopePath}
										onEnterScope={(scopeId) => enterScope(scopeId)}
										failedScopeCount={failedScopeCount}
										hideFailedScopes={hideFailedScopes}
										onToggleHideFailedScopes={toggleHideFailedScopes}
									/>

									{opsViewMode === "manage" ? (
										<div className="ops-manage-scroll">
											<div style={{ width: "100%", maxWidth: 980, margin: "0 auto", paddingBottom: 24 }}>
												<div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
													<button
														type="button"
														id="btnOpsBackToCanvas"
														className="btn-secondary"
														onClick={() => setOpsViewMode("all")}
													>
														<ArrowLeft size={14} strokeWidth={1.8} aria-hidden="true" />
														<span>返回画布</span>
													</button>
												</div>
												<OpsScopeManager
													workspaceId={activeWsId}
													graph={opsGraph}
													onSelectNode={(id) => setSelectedOpsNodeId(id)}
												/>
											</div>
										</div>
									) : (
										<OpsCanvasFocusContext.Provider value={canvasFocusValue}>
											<ReactFlow
												key="ops-graph-flow"
												className={isGraphSynced ? "ops-flow-ready" : "ops-flow-switching"}
												nodes={flowElements.nodes}
												edges={flowElements.edges}
												nodeTypes={NODE_TYPES}
												edgeTypes={EDGE_TYPES}
												minZoom={0.28}
												maxZoom={1.85}
												onlyRenderVisibleElements
												zoomOnScroll={false}
												zoomOnDoubleClick={false}
												proOptions={{ hideAttribution: true }}
												onInit={() => setFlowReady(true)}
												onNodeClick={(_ev, node) => {
													const rawNode = (node.data as { raw?: { id: string; meta_json?: string } } | undefined)?.raw;
													const meta = rawNode?.meta_json ? readOpsNodeMeta({ meta_json: rawNode.meta_json }) : {};
													const targetId =
														typeof meta.parentAgentNodeId === "string" && meta.parentAgentNodeId
															? meta.parentAgentNodeId
															: node.id;
													setSelectedOpsNodeId(targetId);
													if (node.type === "scopeFolder") return;
													openNodeWindow(targetId);
												}}
												onNodeDoubleClick={(_e, node) => {
													const rawNode = (node.data as { raw?: { id: string; meta_json?: string } } | undefined)?.raw;
													const meta = rawNode?.meta_json ? readOpsNodeMeta({ meta_json: rawNode.meta_json }) : {};
													const targetId =
														typeof meta.parentAgentNodeId === "string" && meta.parentAgentNodeId
															? meta.parentAgentNodeId
															: node.id;
													setSelectedOpsNodeId(targetId);
													if (node.type === "scopeFolder") return;
													openNodeWindow(targetId);
												}}
												onNodeMouseEnter={(_ev, node) => {
													if (selectedOpsNodeId || activeNodeWindowId) return;
													scheduleHover(node.id, 180);
												}}
												onNodeMouseLeave={() => {
													if (selectedOpsNodeId || activeNodeWindowId) return;
													scheduleHover(null, 120);
												}}
												onPaneClick={() => {
													clearHoverNow();
													setSelectedOpsNodeId(null);
												}}
											>
												<CanvasZoomController
													containerRef={canvasWrapRef}
													workspaceMode={isBrowserPane ? "chat" : workspaceMode}
													graphContextKey={graphContextKey}
													isGraphSynced={isGraphSynced}
													flowReady={flowReady}
													layoutSeed={layoutSeed}
													layoutBounds={layoutBounds}
													nodeCount={flowElements.nodes.length}
													openWindowCount={openNodeWindows.length}
													canvasWidth={canvasWidth}
													showSelectionCapsule={Boolean(selectedNode && openNodeWindows.length === 0)}
													showMiniMap={showMiniMap}
													onToggleMiniMap={() => setShowMiniMap((v) => !v)}
												/>
												{showMiniMap && (
													<MiniMap
														pannable
														zoomable
														maskColor="var(--overlay-2)"
														nodeColor={(n) => {
															const raw = (n.data as { raw?: { node_type?: string } } | undefined)?.raw;
															const t = raw?.node_type;
															if (t === "finding") return "var(--accent-carmine)";
															if (t === "report") return "var(--accent-celadon)";
															if (t === "asset") return "var(--accent-starlight)";
															if (t === "scope" || t === "agent") return "var(--accent-gold)";
															return "var(--text-muted)";
														}}
													/>
												)}
											</ReactFlow>

											<div className="canvas-shape-legend" aria-hidden="true">
												<span>● 代理星核</span>
												<span>▭ 战区</span>
												<span>◇ 关键步</span>
												<span>◆ 情报铭牌</span>
												<span className="canvas-legend-report">
													<FileText size={11} strokeWidth={1.9} />
													报告卷宗
												</span>
											</div>

											{isGraphSynced && opsGraphScope === "session" && flowElements.nodes.length <= 1 && (
												<div id="canvasSessionEmptyBanner" className="canvas-session-empty-hint" role="status">
													<span>当前会话画布为空，发起对话或导入扫描输出后将实时构建星图。</span>
													<button type="button" className="btn-xs" onClick={() => setOpsGraphScope("workspace")}>
														查看全工作区画布
													</button>
												</div>
											)}
										</OpsCanvasFocusContext.Provider>
									)}
								</div>
							</div>

							<NodeSubSessionWindow />
						</div>
					) : (
						<div className="ops-body">
							<div className="ops-canvas-wrap" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
								<span className="mono-sm">等待作战图谱数据…</span>
							</div>
						</div>
					)}
				</div>
				{isBrowserPane && (
					<Suspense fallback={null}>
						<SharedBrowserView />
					</Suspense>
				)}
			</div>
		</section>
	);
}
