import dagre from "@dagrejs/dagre";
import {
	Background,
	Controls,
	MarkerType,
	MiniMap,
	ReactFlow,
	useReactFlow,
	type Edge,
	type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { useWorkbenchStore, type OpsViewMode } from "../../stores/useWorkbenchStore";
import type {
	HumanVerdict,
	OpsEdge,
	OpsGraphSnapshot,
	OpsNode,
	OpsNodeType,
} from "../../types";
import { OpsNodeCard } from "./OpsNodeCard";
import { OpsScopeManager } from "./OpsScopeManager";
import { NodeSubSessionWindow } from "./NodeSubSessionWindow";
import { LedgerFrontierDrawer } from "./LedgerFrontierDrawer";

interface OpsGraphPanelProps {
	onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void;
}

function CanvasViewportSync({
	workspaceMode,
	nodeCount,
}: {
	workspaceMode: string;
	nodeCount: number;
}) {
	const { fitView } = useReactFlow();
	useEffect(() => {
		if (workspaceMode === "chat" || nodeCount === 0) return;
		let raf2 = 0;
		const raf1 = requestAnimationFrame(() => {
			raf2 = requestAnimationFrame(() => {
				fitView({ padding: 0.24, maxZoom: 1.05, duration: 200 }).catch(() => {});
			});
		});
		return () => {
			cancelAnimationFrame(raf1);
			cancelAnimationFrame(raf2);
		};
	}, [fitView, workspaceMode, nodeCount]);
	return null;
}

const NODE_TYPES = {
	opsCard: OpsNodeCard,
};

const NODE_WIDTH = 248;
const NODE_HEIGHT = 86;

const VIEW_OPTIONS: Array<{ value: OpsViewMode; label: string; title: string }> = [
	{ value: "all", label: "全链路总览", title: "展示完整作战链路" },
	{ value: "reverse", label: "逆向子图", title: "聚焦分析节点、宏节点组、漏洞与授权范围" },
	{ value: "hot_only", label: "活分支", title: "仅展示推进中节点、上游祖先链与关键结论" },
	{ value: "recon", label: "信息收集", title: "聚焦授权范围、资产与阶段报告" },
	{ value: "campaign", label: "推进拓扑", title: "聚焦攻击意图、推进步骤、漏洞与报告" },
	{ value: "manage", label: "范围管理", title: "管理授权范围、手动节点与结构化台账" },
];

const VERDICT_TOAST_LABELS: Record<HumanVerdict, string> = {
	unreviewed: "待复核",
	confirmed: "已确认",
	refuted: "证伪",
	waived: "跳过",
};

function HudIcon({ kind }: { kind: "layout" | "fold" | "ledger" }) {
	const common = {
		width: 13,
		height: 13,
		viewBox: "0 0 16 16",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.4,
		strokeLinecap: "round",
		strokeLinejoin: "round",
		"aria-hidden": true,
	} as const;

	if (kind === "layout") {
		return (
			<svg {...common}>
				<rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
				<rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
				<rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
				<path d="M11.25 9v4.5M9 11.25h4.5" />
			</svg>
		);
	}
	if (kind === "fold") {
		return (
			<svg {...common}>
				<path d="M3 4.5h4.5L10 8l-2.5 3.5H3" />
				<path d="M10 4.5h3M10 11.5h3" />
			</svg>
		);
	}
	return (
		<svg {...common}>
			<rect x="2.5" y="2.5" width="11" height="11" rx="2" />
			<path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" />
		</svg>
	);
}

function collectGroupMemberIds(nodeId: string, nodes: OpsNode[], edges: OpsEdge[]): string[] {
	const nodeById = new Map(nodes.map((n) => [n.id, n]));
	if (!nodeById.has(nodeId)) return [];
	const memberIds: string[] = [nodeId];
	const seen = new Set<string>(memberIds);
	for (const edge of edges) {
		if (edge.source_id !== nodeId || edge.target_id === nodeId) continue;
		if (seen.has(edge.target_id)) continue;
		const child = nodeById.get(edge.target_id);
		if (!child || child.node_type === "group") continue;
		seen.add(edge.target_id);
		memberIds.push(edge.target_id);
	}
	return memberIds;
}

function extractOpsGraph(payload: Record<string, unknown>): OpsGraphSnapshot | null {
	const candidate = payload.graph ?? payload.snapshot;
	if (!candidate || typeof candidate !== "object") return null;
	const partial = candidate as Partial<OpsGraphSnapshot>;
	if (!Array.isArray(partial.nodes) || !Array.isArray(partial.edges)) return null;
	return candidate as OpsGraphSnapshot;
}

function layoutFlowElements(
	rawNodes: OpsNode[],
	rawEdges: OpsEdge[],
	selectedId: string | null,
	onToggleGroupCollapse?: (groupNodeId: string, collapsed: boolean) => void,
): { nodes: Node[]; edges: Edge[] } {
	const g = new dagre.graphlib.Graph();
	g.setDefaultEdgeLabel(() => ({}));
	g.setGraph({ rankdir: "LR", nodesep: 36, ranksep: 84, marginx: 48, marginy: 64 });

	const visibleIds = new Set(rawNodes.map((n) => n.id));
	for (const n of rawNodes) {
		g.setNode(n.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
	}
	const validEdges = rawEdges.filter((e) => visibleIds.has(e.source_id) && visibleIds.has(e.target_id));
	for (const e of validEdges) {
		g.setEdge(e.source_id, e.target_id);
	}

	dagre.layout(g);

	const nodes: Node[] = rawNodes.map((n) => {
		const pos = g.node(n.id);
		return {
			id: n.id,
			type: "opsCard",
			position: {
				x: (pos?.x ?? 0) - NODE_WIDTH / 2,
				y: (pos?.y ?? 0) - NODE_HEIGHT / 2,
			},
			data: {
				raw: n,
				isSelected: n.id === selectedId,
				...(onToggleGroupCollapse ? { onToggleGroupCollapse } : {}),
			},
		};
	});

	const edges: Edge[] = validEdges.map((e) => ({
		id: e.id,
		source: e.source_id,
		target: e.target_id,
		label: e.label || undefined,
		animated: e.relation === "executes",
		markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: "var(--text-muted)" },
		style: { stroke: "var(--border-strong)", strokeWidth: 1.4 },
		labelStyle: { fill: "var(--text-secondary)", fontSize: 10 },
		labelBgStyle: { fill: "var(--bg-surface)", fillOpacity: 0.9 },
	}));

	return { nodes, edges };
}

export function OpsGraphPanel({ onStartResize }: OpsGraphPanelProps) {
	const opsOpen = useWorkbenchStore((s) => s.opsOpen);
	const opsFullscreen = useWorkbenchStore((s) => s.opsFullscreen);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const opsViewMode = useWorkbenchStore((s) => s.opsViewMode);
	const selectedOpsNodeId = useWorkbenchStore((s) => s.selectedOpsNodeId);
	const openNodeWindows = useWorkbenchStore((s) => s.openNodeWindows);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const setWorkflows = useWorkbenchStore((s) => s.setWorkflows);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);

	const closeOps = useWorkbenchStore((s) => s.closeOps);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const setOpsViewMode = useWorkbenchStore((s) => s.setOpsViewMode);
	const setSelectedOpsNodeId = useWorkbenchStore((s) => s.setSelectedOpsNodeId);
	const setOpsGraph = useWorkbenchStore((s) => s.setOpsGraph);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const ledgerDrawerOpen = useWorkbenchStore((s) => s.ledgerDrawerOpen);
	const setLedgerDrawerOpen = useWorkbenchStore((s) => s.setLedgerDrawerOpen);

	const [layoutSeed, setLayoutSeed] = useState(0);
	const [showStepNodes, setShowStepNodes] = useState(false);
	const [showMiniMap, setShowMiniMap] = useState(false);
	const [campaignBusy, setCampaignBusy] = useState(false);
	const [coldFoldBusy, setColdFoldBusy] = useState(false);
	const [groupBusy, setGroupBusy] = useState(false);
	const [groupComposerOpen, setGroupComposerOpen] = useState(false);
	const [groupLabel, setGroupLabel] = useState("");
	const [verdictBusy, setVerdictBusy] = useState(false);
	const [overflowOpen, setOverflowOpen] = useState(false);
	const [compactHud, setCompactHud] = useState(false);

	const canvasWrapRef = useRef<HTMLDivElement | null>(null);
	const overflowRef = useRef<HTMLDivElement | null>(null);

	const hasGraph = Boolean(opsGraph && activeWsId);

	useEffect(() => {
		const el = canvasWrapRef.current;
		if (!el) return;
		const updateCompact = () => {
			const width = el.clientWidth;
			setCompactHud(width > 0 && width < 620);
		};
		updateCompact();
		if (typeof ResizeObserver === "undefined") {
			window.addEventListener("resize", updateCompact);
			return () => window.removeEventListener("resize", updateCompact);
		}
		const observer = new ResizeObserver(updateCompact);
		observer.observe(el);
		return () => observer.disconnect();
	}, [hasGraph]);

	useEffect(() => {
		if (!overflowOpen) return;
		const onMouseDown = (event: MouseEvent) => {
			const root = overflowRef.current;
			if (root && event.target instanceof Element && !root.contains(event.target)) {
				setOverflowOpen(false);
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOverflowOpen(false);
		};
		document.addEventListener("mousedown", onMouseDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onMouseDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [overflowOpen]);

	const filteredRaw = useMemo(() => {
		if (!opsGraph) return { nodes: [] as OpsNode[], edges: [] as OpsEdge[] };
		const { nodes, edges } = opsGraph;

		// 折叠宏节点：隐藏其成员，并把经过成员的边重定向到宏节点（去重、排自环）
		const collapsedGroupIds = new Set<string>();
		for (const n of nodes) {
			if (n.node_type === "group" && n.is_collapsed === 1) collapsedGroupIds.add(n.id);
		}
		const memberToGroup = new Map<string, string>();
		for (const n of nodes) {
			if (n.group_id && collapsedGroupIds.has(n.group_id)) {
				memberToGroup.set(n.id, n.group_id);
			}
		}
		const baseNodes = memberToGroup.size > 0 ? nodes.filter((n) => !memberToGroup.has(n.id)) : nodes;

		const redirectedEdges: OpsEdge[] = [];
		const seenEdgeKeys = new Set<string>();
		for (const e of edges) {
			const sourceId = memberToGroup.get(e.source_id) ?? e.source_id;
			const targetId = memberToGroup.get(e.target_id) ?? e.target_id;
			if (sourceId === targetId) continue;
			const edgeKey = `${sourceId}->${targetId}:${e.relation}`;
			if (seenEdgeKeys.has(edgeKey)) continue;
			seenEdgeKeys.add(edgeKey);
			if (sourceId === e.source_id && targetId === e.target_id) {
				redirectedEdges.push(e);
			} else {
				redirectedEdges.push({ ...e, source_id: sourceId, target_id: targetId });
			}
		}

		const applyFilter = (subNodes: OpsNode[]) => {
			const ids = new Set(subNodes.map((n) => n.id));
			return {
				nodes: subNodes,
				edges: redirectedEdges.filter((e) => ids.has(e.source_id) && ids.has(e.target_id)),
			};
		};

		let visibleNodes: OpsNode[];
		if (opsViewMode === "recon") {
			const keep = new Set<OpsNodeType>(["scope", "asset", "report"]);
			visibleNodes = baseNodes.filter((n) => keep.has(n.node_type));
		} else if (opsViewMode === "campaign") {
			const keep = new Set<OpsNodeType>(["scope", "intent", "step", "finding", "report"]);
			visibleNodes = baseNodes.filter((n) => keep.has(n.node_type));
		} else if (opsViewMode === "reverse") {
			const keep = new Set<OpsNodeType>(["analysis", "group", "finding", "intent", "scope"]);
			visibleNodes = baseNodes.filter((n) => keep.has(n.node_type));
		} else if (opsViewMode === "hot_only") {
			const hotStatuses = new Set(["in_progress", "running", "pending", "scanning"]);
			const nodeIds = new Set(nodes.map((n) => n.id));
			const parentById = new Map<string, Set<string>>();
			for (const e of edges) {
				if (!nodeIds.has(e.source_id) || !nodeIds.has(e.target_id)) continue;
				let parents = parentById.get(e.target_id);
				if (!parents) {
					parents = new Set<string>();
					parentById.set(e.target_id, parents);
				}
				parents.add(e.source_id);
			}

			const keepOriginalIds = new Set<string>();
			const queue: string[] = [];
			for (const n of nodes) {
				if (hotStatuses.has(n.status)) {
					keepOriginalIds.add(n.id);
					queue.push(n.id);
				}
				if (n.node_type === "finding" || n.node_type === "scope" || n.status === "confirmed") {
					keepOriginalIds.add(n.id);
				}
			}
			while (queue.length > 0) {
				const currentId = queue.pop() as string;
				const parents = parentById.get(currentId);
				if (!parents) continue;
				for (const parentId of parents) {
					if (!keepOriginalIds.has(parentId)) {
						keepOriginalIds.add(parentId);
						queue.push(parentId);
					}
				}
			}

			const keepIds = new Set<string>();
			for (const id of keepOriginalIds) {
				keepIds.add(memberToGroup.get(id) ?? id);
			}
			visibleNodes = baseNodes.filter((n) => keepIds.has(n.id));
		} else {
			visibleNodes = baseNodes;
		}

		const baseResult = applyFilter(visibleNodes);
		if (showStepNodes) return baseResult;
		const withoutSteps = baseResult.nodes.filter((n) => n.node_type !== "step");
		const ids = new Set(withoutSteps.map((n) => n.id));
		return {
			nodes: withoutSteps,
			edges: baseResult.edges.filter((e) => ids.has(e.source_id) && ids.has(e.target_id)),
		};
	}, [opsGraph, opsViewMode, showStepNodes]);

	const handleToggleGroupCollapse = useCallback(
		async (groupNodeId: string, collapsed: boolean) => {
			if (!activeWsId) return;
			try {
				const res = await api.toggleOpsGroupCollapse(activeWsId, groupNodeId, collapsed);
				const graph = extractOpsGraph(res);
				if (graph) {
					setOpsGraph(graph);
				} else {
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

	const flowElements = useMemo(() => {
		void layoutSeed;
		return layoutFlowElements(
			filteredRaw.nodes,
			filteredRaw.edges,
			selectedOpsNodeId,
			handleToggleGroupCollapse,
		);
	}, [filteredRaw, selectedOpsNodeId, layoutSeed, handleToggleGroupCollapse]);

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

	async function handleColdFold() {
		if (!activeWsId) return;
		setColdFoldBusy(true);
		try {
			const res = await api.coldFoldOpsGraph(activeWsId);
			const graph = extractOpsGraph(res);
			if (graph) {
				setOpsGraph(graph);
			} else {
				const refreshed = await api.getOpsGraph(activeWsId);
				setOpsGraph(refreshed.graph);
			}
			const foldedClusters =
				typeof res.foldedClusters === "number"
					? res.foldedClusters
					: Array.isArray(res.groups)
						? res.groups.length
						: 0;
			const foldedNodes = typeof res.foldedNodes === "number" ? res.foldedNodes : null;
			if (foldedClusters > 0) {
				showToast(
					`冷分支折叠完成：已折叠 ${foldedClusters} 个簇${
						foldedNodes !== null ? `（${foldedNodes} 个节点）` : ""
					}`,
				);
			} else {
				showToast("冷分支折叠完成：暂无可折叠的冷分支簇");
			}
		} catch (err) {
			showToast(`冷分支折叠失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setColdFoldBusy(false);
		}
	}

	async function handleSetVerdict(nodeId: string, verdict: HumanVerdict) {
		if (!activeWsId) return;
		setVerdictBusy(true);
		try {
			const res = await api.setOpsNodeVerdict(activeWsId, nodeId, verdict);
			const graph = extractOpsGraph(res);
			if (graph) {
				setOpsGraph(graph);
			} else {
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

	function handleToggleGroupComposer() {
		if (groupComposerOpen) {
			setGroupComposerOpen(false);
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
		const memberIds = collectGroupMemberIds(
			selectedNode.id,
			opsGraph?.nodes ?? [],
			opsGraph?.edges ?? [],
		);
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
			if (graph) {
				setOpsGraph(graph);
			} else {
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

	async function handleLaunchCampaign() {
		if (!activeWsId || campaignBusy) return;
		setCampaignBusy(true);
		try {
			const res = await api.launchOpsCampaign(activeWsId, { sessionId: activeSessionId });
			setWorkflows((prev) => [res.run, ...prev.filter((w) => w.id !== res.run.id)]);
			showToast("已启动标准五阶段 DAG 渗透流程，各阶段进展将实时写入作战图谱");
			togglePanel("workflows");
		} catch (err) {
			showToast(`启动失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setCampaignBusy(false);
		}
	}

	const stats = opsGraph?.stats;
	const graphNodes = opsGraph?.nodes ?? [];
	const assetCount = stats?.assetsTotal ?? graphNodes.filter((n) => n.node_type === "asset").length;
	const findingCount = stats
		? (stats.findingsConfirmed ?? 0) + (stats.findingsHypothesis ?? 0)
		: graphNodes.filter((n) => n.node_type === "finding").length;
	const capabilityCount =
		stats?.capabilitiesActive ??
		opsGraph?.capabilities?.filter((c) => c.status === "active").length ??
		0;
	const frontierOpenCount =
		stats?.frontierOpen ??
		opsGraph?.frontier?.filter(
			(f) => f.state === "untested" || f.state === "running" || f.state === "vulnerable",
		).length ??
		0;
	const stepsTotal = stats?.stepsTotal ?? 0;
	const groupPreviewCount = selectedNode
		? collectGroupMemberIds(selectedNode.id, graphNodes, opsGraph?.edges ?? []).length
		: 0;
	const selectedVerdict = selectedNode?.human_verdict ?? "unreviewed";
	const groupDisabled = !selectedNode || selectedNode.node_type === "group" || groupBusy;
	const showSelectionCapsule = Boolean(
		selectedNode && opsViewMode !== "manage" && openNodeWindows.length === 0,
	);

	return (
		<section
			className={`ops-panel${opsOpen ? "" : " collapsed"}${opsFullscreen ? " fullscreen" : ""}`}
			id="opsGraphPanel"
		>
			{!opsFullscreen && <div className="resize-handle resize-handle-left" onMouseDown={onStartResize} />}
			<div className="ops-panel-inner">
				{opsOpen && opsGraph && activeWsId ? (
					<>
						<div className="ops-body">
							<div className="ops-canvas-wrap" ref={canvasWrapRef}>
								<div
									className="canvas-hud"
									id="opsCanvasHud"
									role="toolbar"
									aria-label="图谱画布控制"
									style={{ gap: 4 }}
								>
									<select
										id="opsViewSelect"
										className="canvas-hud-select"
										aria-label="切换图谱视图"
										title="切换图谱视图"
										value={opsViewMode}
										style={
											compactHud
												? { maxWidth: 108, paddingLeft: 4, paddingRight: 4 }
												: undefined
										}
										onChange={(e) => {
											const next = e.target.value as OpsViewMode;
											setOpsViewMode(next);
											setOverflowOpen(false);
											if (next === "manage") setGroupComposerOpen(false);
										}}
									>
										{VIEW_OPTIONS.map((option) => (
											<option key={option.value} value={option.value} title={option.title}>
												{option.label}
											</option>
										))}
									</select>

									<span className="canvas-hud-divider" aria-hidden="true" />

									<span
										className="canvas-hud-count"
										title={`资产 ${assetCount} 个 · 发现 ${findingCount} 个 · 活跃能力 ${capabilityCount} 项 · 待测前沿 ${frontierOpenCount} 项`}
										style={compactHud ? { gap: 2, fontSize: 10 } : undefined}
									>
										<span>资产 {assetCount}</span>
										<span aria-hidden="true">·</span>
										<span>发现 {findingCount}</span>
										<span aria-hidden="true">·</span>
										<span>能力 {capabilityCount}</span>
									</span>

									<span className="canvas-hud-spacer" />

									<button
										type="button"
										id="btnOpsAutoLayout"
										className="canvas-hud-btn"
										title="自动排布（Dagre 重新计算节点位置）"
										aria-label="自动排布"
										onClick={() => setLayoutSeed((n) => n + 1)}
									>
										<HudIcon kind="layout" />
										{!compactHud && <span>自动排布</span>}
									</button>

									<button
										type="button"
										id="btnOpsColdFold"
										className="canvas-hud-btn"
										disabled={coldFoldBusy}
										title="自动识别并折叠已完结冷分支簇为宏节点"
										aria-label="冷分支折叠"
										onClick={() => void handleColdFold()}
									>
										<HudIcon kind="fold" />
										{!compactHud && <span>{coldFoldBusy ? "折叠中..." : "冷分支折叠"}</span>}
									</button>

									<button
										type="button"
										id="btnOpsLedgerToggle"
										className={`canvas-hud-btn${ledgerDrawerOpen ? " active" : ""}`}
										aria-pressed={ledgerDrawerOpen}
										title={`能力账本与覆盖前沿（能力 ${capabilityCount} · 前沿 ${frontierOpenCount}）`}
										aria-label="账本与前沿"
										onClick={() => setLedgerDrawerOpen(!ledgerDrawerOpen)}
									>
										<HudIcon kind="ledger" />
										{!compactHud && <span>账本 &amp; 前沿</span>}
										{!compactHud && (capabilityCount > 0 || frontierOpenCount > 0) && (
											<span className="canvas-hud-badge">
												{capabilityCount}/{frontierOpenCount}
											</span>
										)}
									</button>

									<div
										ref={overflowRef}
										style={{ position: "relative", display: "flex", flexShrink: 0 }}
									>
										<button
											type="button"
											id="btnOpsOverflow"
											className={`canvas-hud-btn${overflowOpen ? " active" : ""}`}
											title="更多画布操作"
											aria-label="更多画布操作"
											aria-haspopup="menu"
											aria-expanded={overflowOpen}
											onClick={() => setOverflowOpen((v) => !v)}
										>
											⋯
										</button>

										{overflowOpen && (
											<div
												className="canvas-overflow-menu"
												role="menu"
												aria-label="画布更多操作"
												style={{
													maxHeight: "min(62vh, 420px)",
													overflowY: "auto",
												}}
											>
												<div className="canvas-overflow-label">画布显示</div>
												<button
													type="button"
													id="btnOpsToggleSteps"
													role="menuitem"
													className="canvas-overflow-item"
													aria-pressed={showStepNodes}
													onClick={() => {
														setShowStepNodes((v) => !v);
														setOverflowOpen(false);
													}}
												>
													<span>显示/隐藏步骤节点</span>
													<span className="canvas-hud-badge" style={{ marginLeft: "auto" }}>
														{showStepNodes ? "已显示" : "已隐藏"} · {stepsTotal}
													</span>
												</button>
												<button
													type="button"
													id="btnOpsToggleMiniMap"
													role="menuitem"
													className="canvas-overflow-item"
													aria-pressed={showMiniMap}
													onClick={() => {
														setShowMiniMap((v) => !v);
														setOverflowOpen(false);
													}}
												>
													<span>显示/隐藏小地图 MiniMap</span>
													<span className="canvas-hud-badge" style={{ marginLeft: "auto" }}>
														{showMiniMap ? "已开启" : "已关闭"}
													</span>
												</button>

												<div className="canvas-overflow-sep" />
												<div className="canvas-overflow-label">节点编组</div>
												<button
													type="button"
													id="btnOpsGroupSelected"
													role="menuitem"
													className="canvas-overflow-item"
													disabled={groupDisabled}
													title={
														selectedNode
															? "一键将选中节点及其直接子节点归组为宏节点"
															: "请先在画布中选中一个节点"
													}
													onClick={() => {
														setOverflowOpen(false);
														void handleCreateGroup();
													}}
												>
													{groupBusy ? "归组中..." : "将选中节点归组"}
												</button>
												<button
													type="button"
													id="btnOpsNewGroup"
													role="menuitem"
													className="canvas-overflow-item"
													disabled={!selectedNode || selectedNode.node_type === "group" || groupBusy}
													title="自定义宏组名称并归组选中节点及其子节点"
													onClick={() => {
														setOverflowOpen(false);
														handleToggleGroupComposer();
													}}
												>
													{groupComposerOpen ? "收起新建宏组" : "新建宏组"}
												</button>

												<div className="canvas-overflow-sep" />
												<div className="canvas-overflow-label">布局与流程</div>
												<button
													type="button"
													id="btnOpsFullscreen"
													role="menuitem"
													className="canvas-overflow-item"
													onClick={() => {
														setWorkspaceMode(workspaceMode === "canvas" ? "split" : "canvas");
														setOverflowOpen(false);
													}}
												>
													<span>切换分屏 / 全屏画布</span>
													<span className="canvas-hud-badge" style={{ marginLeft: "auto" }}>
														{workspaceMode === "canvas" ? "全屏" : "分屏"}
													</span>
												</button>
												<button
													type="button"
													id="btnLaunchPentestCampaign"
													role="menuitem"
													className="canvas-overflow-item"
													disabled={!activeWsId || campaignBusy}
													title="启动标准五阶段 DAG 渗透协同流程（侦察/白盒并行 -> 定向验证 -> 独立复核 -> 图谱报告落盘）"
													onClick={() => {
														setOverflowOpen(false);
														void handleLaunchCampaign();
													}}
												>
													{campaignBusy ? "启动中..." : "启动多阶段编排流程"}
												</button>

												<div className="canvas-overflow-sep" />
												<div className="canvas-overflow-label">交付与面板</div>
												<button
													type="button"
													id="btnExportMd"
													role="menuitem"
													className="canvas-overflow-item"
													onClick={() => {
														setOverflowOpen(false);
														void handleExport("markdown");
													}}
												>
													导出 Markdown 报告
												</button>
												<button
													type="button"
													id="btnExportSarif"
													role="menuitem"
													className="canvas-overflow-item"
													onClick={() => {
														setOverflowOpen(false);
														void handleExport("sarif");
													}}
												>
													导出 SARIF
												</button>
												<div className="canvas-overflow-sep" />
												<button
													type="button"
													id="btnCloseOps"
													role="menuitem"
													className="canvas-overflow-item danger"
													onClick={() => {
														setOverflowOpen(false);
														closeOps();
													}}
												>
													关闭作战图谱
												</button>
											</div>
										)}
									</div>
								</div>

								{opsViewMode === "manage" ? (
									<div
										className="ops-manage-scroll"
										style={{
											position: "absolute",
											inset: 0,
											display: "flex",
											flexDirection: "column",
											padding: "72px 24px 32px",
											overflowY: "auto",
										}}
									>
										<div
											style={{
												width: "100%",
												maxWidth: 980,
												margin: "0 auto",
												paddingBottom: 24,
											}}
										>
											<div
												style={{
													display: "flex",
													justifyContent: "flex-end",
													marginBottom: 12,
												}}
											>
												<button
													type="button"
													id="btnOpsBackToCanvas"
													className="btn-secondary"
													onClick={() => setOpsViewMode("all")}
												>
													← 返回画布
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
									<ReactFlow
										key={`${activeWsId}-${opsViewMode}-${layoutSeed}`}
										nodes={flowElements.nodes}
										edges={flowElements.edges}
										nodeTypes={NODE_TYPES}
										fitView
										fitViewOptions={{ padding: 0.24, maxZoom: 1.05 }}
										minZoom={0.25}
										maxZoom={1.6}
										proOptions={{ hideAttribution: true }}
										onNodeClick={(_ev, node) => setSelectedOpsNodeId(node.id)}
										onNodeDoubleClick={(_e, node) => openNodeWindow(node.id)}
										onPaneClick={() => setSelectedOpsNodeId(null)}
									>
										<CanvasViewportSync
											workspaceMode={workspaceMode}
											nodeCount={flowElements.nodes.length}
										/>
										<Background gap={22} size={1} color="var(--border)" />
										<Controls
											showInteractive={false}
											style={showSelectionCapsule ? { bottom: 70 } : undefined}
										/>
										{showMiniMap && (
											<MiniMap
												pannable
												zoomable
												maskColor="var(--overlay-2)"
												nodeColor={(n) => {
													const t = (n.data as { raw?: OpsNode } | undefined)?.raw?.node_type;
													if (t === "finding") return "var(--danger)";
													if (t === "report") return "var(--green)";
													if (t === "asset") return "var(--cyan)";
													if (t === "intent") return "var(--amber)";
													if (t === "group") return "var(--accent)";
													if (t === "analysis") return "var(--violet)";
													return "var(--text-muted)";
												}}
											/>
										)}
									</ReactFlow>
								)}

								{groupComposerOpen && (
									<div
										className="inspector-card"
										role="dialog"
										aria-label="新建宏组"
										style={{
											position: "absolute",
											left: "50%",
											bottom: 72,
											transform: "translateX(-50%)",
											zIndex: "calc(var(--z-hud) + 2)",
											width: "min(420px, calc(100% - 24px))",
											padding: 10,
											gap: 8,
											background: "var(--bg-elevated)",
											boxShadow: "var(--shadow-md)",
										}}
									>
										<div
											className="section-header"
											style={{ textTransform: "none", letterSpacing: 0 }}
										>
											<span>新建宏组</span>
											<button
												type="button"
												className="btn-xs"
												disabled={groupBusy}
												onClick={() => {
													setGroupComposerOpen(false);
													setGroupLabel("");
												}}
											>
												取消
											</button>
										</div>
										<input
											type="text"
											id="opsGroupLabelInput"
											className="input-control"
											aria-label="宏组名称"
											value={groupLabel}
											disabled={groupBusy || !selectedNode}
											placeholder={selectedNode ? `${selectedNode.label} · 宏组` : "宏组名称"}
											onChange={(e) => setGroupLabel(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													e.preventDefault();
													void handleCreateGroup(groupLabel);
												} else if (e.key === "Escape") {
													setGroupComposerOpen(false);
													setGroupLabel("");
												}
											}}
										/>
										<div
											style={{
												display: "flex",
												alignItems: "center",
												justifyContent: "space-between",
												gap: 8,
												flexWrap: "wrap",
											}}
										>
											<span className="mono-sm">
												{selectedNode
													? `包含选中节点及其直接子节点，共 ${groupPreviewCount} 个`
													: "请先在画布中选中一个节点"}
											</span>
											<button
												type="button"
												id="btnOpsConfirmGroup"
												className="btn-primary"
												disabled={groupBusy || !selectedNode || selectedNode.node_type === "group"}
												style={{ height: 28 }}
												onClick={() => void handleCreateGroup(groupLabel)}
											>
												{groupBusy ? "归组中..." : "确认归组"}
											</button>
										</div>
									</div>
								)}

								{showSelectionCapsule && selectedNode && (
										<div
											className="canvas-hud"
											id="opsSelectionCapsule"
											role="region"
											aria-label="选中节点快捷操作"
											style={{
												top: "auto",
												bottom: 16,
												height: "auto",
												minHeight: 42,
												maxWidth: "calc(100% - 24px)",
												padding: "5px 8px 5px 12px",
												gap: 4,
											}}
										>
											<span
												className="truncate"
												title={selectedNode.label || selectedNode.id}
												style={{
													maxWidth: compactHud ? 88 : 150,
													fontSize: 12,
													fontWeight: 600,
													color: "var(--text)",
												}}
											>
												{selectedNode.label || selectedNode.id}
											</span>
											<span className="canvas-hud-divider" aria-hidden="true" />
											<button
												type="button"
												id="btnOpsOpenNodeWindow"
												className="canvas-hud-btn active"
												title="打开节点的深度子会话窗口"
												onClick={() => openNodeWindow(selectedNode.id)}
											>
												打开深度子会话
											</button>
											<button
												type="button"
												id="btnOpsQuickConfirm"
												className={`canvas-hud-btn${selectedVerdict === "confirmed" ? " active" : ""}`}
												title="快速人工确认"
												aria-pressed={selectedVerdict === "confirmed"}
												disabled={verdictBusy}
												style={
													selectedVerdict === "confirmed"
														? {
																color: "var(--green)",
																background: "rgba(var(--green-rgb), 0.12)",
																borderColor: "rgba(var(--green-rgb), 0.45)",
															}
														: undefined
												}
												onClick={() => void handleSetVerdict(selectedNode.id, "confirmed")}
											>
												✓ 确认
											</button>
											<button
												type="button"
												id="btnOpsQuickRefute"
												className={`canvas-hud-btn${selectedVerdict === "refuted" ? " active" : ""}`}
												title="快速人工证伪"
												aria-pressed={selectedVerdict === "refuted"}
												disabled={verdictBusy}
												style={
													selectedVerdict === "refuted"
														? {
																color: "var(--danger)",
																background: "rgba(var(--danger-rgb), 0.12)",
																borderColor: "rgba(var(--danger-rgb), 0.45)",
															}
														: undefined
												}
												onClick={() => void handleSetVerdict(selectedNode.id, "refuted")}
											>
												✕ 证伪
											</button>
											<button
												type="button"
												id="btnOpsCapsuleGroup"
												className="canvas-hud-btn"
												title="将选中节点及其直接子节点归组为宏节点"
												disabled={groupDisabled}
												onClick={() => void handleCreateGroup()}
											>
												{groupBusy ? "归组中..." : "归组"}
											</button>
											<button
												type="button"
												className="canvas-hud-btn"
												title="取消选择"
												aria-label="取消选择"
												onClick={() => setSelectedOpsNodeId(null)}
											>
												×
											</button>
										</div>
									)}
							</div>

							<NodeSubSessionWindow />
							<LedgerFrontierDrawer />
						</div>
					</>
				) : (
					<div className="ops-body">
						<div
							className="ops-canvas-wrap"
							style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
						>
							<span className="mono-sm">等待作战图谱数据…</span>
						</div>
					</div>
				)}
			</div>
		</section>
	);
}
