import dagre from "@dagrejs/dagre";
import {
	Background,
	BackgroundVariant,
	MarkerType,
	MiniMap,
	ReactFlow,
	type Edge,
	type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
	ArrowLeft,
	BookBookmark,
	Check,
	ChevronsDownUp,
	CircleX,
	Ellipsis,
	FileBraces,
	FileText,
	Layers,
	LayoutGrid,
	ListTree,
	Map as MapIcon,
	Maximize2,
	Minimize2,
	PanelRightOpen,
	Play,
	Plus,
	X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { makeOpsGraphKey } from "../../stores/slices/opsCanvasSlice";
import { useWorkbenchStore, type OpsViewMode } from "../../stores/useWorkbenchStore";
import type {
	HumanVerdict,
	OpsEdge,
	OpsGraphSnapshot,
	OpsNode,
	OpsNodeType,
} from "../../types";
import { SelectPopover } from "../common/SelectPopover";
import { IconAutoLayout, IconColdFold, IconLedger } from "../icons/SecDeckIcons";
import { CanvasZoomController } from "./CanvasZoomController";
import { GlowEdge } from "./GlowEdge";
import { OpsCanvasBackdrop } from "./OpsCanvasBackdrop";
import { OpsCanvasFocusContext, type OpsCanvasFocusState } from "./OpsCanvasFocusContext";
import { LedgerFrontierDrawer } from "./LedgerFrontierDrawer";
import { NodeSubSessionWindow } from "./NodeSubSessionWindow";
import { OpsNodeCard } from "./OpsNodeCard";
import { OpsScopeManager } from "./OpsScopeManager";

interface OpsGraphPanelProps {
	onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void;
}

const NODE_TYPES = {
	opsCard: OpsNodeCard,
};

const EDGE_TYPES = {
	glow: GlowEdge,
};

const NODE_WIDTH = 296;
const MIN_NODE_GAP = 18;
type FlowRankDir = "LR" | "TB";

function readNodeDomainHints(node: OpsNode): {
	semanticName: string;
	originalName: string;
	address: string;
	symbol: string;
} {
	if (!node.domain_payload_json) {
		return { semanticName: "", originalName: "", address: "", symbol: "" };
	}
	try {
		const parsed: unknown = JSON.parse(node.domain_payload_json);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const record = parsed as Record<string, unknown>;
			const pick = (key: string) =>
				typeof record[key] === "string" ? (record[key] as string).trim() : "";
			return {
				semanticName: pick("semantic_name"),
				originalName: pick("original_name"),
				address: pick("address"),
				symbol: pick("symbol"),
			};
		}
	} catch {
		/* malformed payload — fall back to defaults */
	}
	return { semanticName: "", originalName: "", address: "", symbol: "" };
}

/**
 * Content-aware height estimate for dagre layout. Mirrors the real card
 * variants rendered by OpsNodeCard so nodes never overlap vertically.
 */
function estimateNodeHeight(node: OpsNode): number {
	if (node.node_type === "group") return 190;
	const hints = readNodeDomainHints(node);
	const hasDualName = Boolean(hints.semanticName && hints.originalName);
	const hasVerdict = Boolean(node.human_verdict && node.human_verdict !== "unreviewed");
	const hasFooter = hasVerdict || Boolean(hints.address) || Boolean(node.body_md?.trim());
	const longSummary = (node.summary?.trim().length ?? 0) > 40 || (node.body_md?.trim().length ?? 0) > 40;
	if (hasDualName || (hasFooter && longSummary)) return 184;
	if (hasFooter || longSummary) return 168;
	return 148;
}

interface LayoutBox {
	id: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

/**
 * Guarantee zero node-box overlap after dagre placement by nudging the
 * lower/right box away from already placed boxes with a minimum gap.
 */
function resolveNodeOverlaps(boxes: LayoutBox[]): void {
	const ordered = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
	const placed: LayoutBox[] = [];
	for (const box of ordered) {
		let guard = 0;
		let collided = true;
		while (collided && guard < 2000) {
			collided = false;
			guard += 1;
			for (const other of placed) {
				const separated =
					box.x + box.width + MIN_NODE_GAP <= other.x ||
					other.x + other.width + MIN_NODE_GAP <= box.x ||
					box.y + box.height + MIN_NODE_GAP <= other.y ||
					other.y + other.height + MIN_NODE_GAP <= box.y;
				if (separated) continue;
				if (box.y + box.height / 2 >= other.y + other.height / 2) {
					box.y = other.y + other.height + MIN_NODE_GAP;
				} else {
					box.x = other.x + other.width + MIN_NODE_GAP;
				}
				collided = true;
			}
		}
		placed.push(box);
	}
}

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

interface FlowLayout {
	positions: Map<string, { x: number; y: number }>;
	validEdges: OpsEdge[];
}

interface LineageFocus {
	active: boolean;
	nodeIds: Set<string>;
	edgeIds: Set<string>;
}

const EMPTY_LINEAGE: LineageFocus = {
	active: false,
	nodeIds: new Set<string>(),
	edgeIds: new Set<string>(),
};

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

function computeFlowLayout(
	rawNodes: OpsNode[],
	rawEdges: OpsEdge[],
	rankdir: FlowRankDir,
): FlowLayout {
	const g = new dagre.graphlib.Graph();
	g.setDefaultEdgeLabel(() => ({}));
	const isVertical = rankdir === "TB";
	g.setGraph({
		rankdir,
		nodesep: isVertical ? 28 : 34,
		ranksep: isVertical ? 68 : 64,
		marginx: isVertical ? 16 : 20,
		marginy: isVertical ? 16 : 20,
	});

	const visibleIds = new Set(rawNodes.map((n) => n.id));
	const heightById = new Map<string, number>();
	for (const n of rawNodes) {
		const height = estimateNodeHeight(n);
		heightById.set(n.id, height);
		g.setNode(n.id, { width: NODE_WIDTH, height });
	}
	const validEdges = rawEdges.filter(
		(e) => visibleIds.has(e.source_id) && visibleIds.has(e.target_id),
	);
	for (const e of validEdges) {
		g.setEdge(e.source_id, e.target_id);
	}

	dagre.layout(g);

	const boxes: LayoutBox[] = rawNodes.map((n) => {
		const height = heightById.get(n.id) ?? 132;
		const pos = g.node(n.id);
		return {
			id: n.id,
			x: (pos?.x ?? 0) - NODE_WIDTH / 2,
			y: (pos?.y ?? 0) - height / 2,
			width: NODE_WIDTH,
			height,
		};
	});

	// In narrow Split TB mode, wrap any wide sibling row (> 2 nodes) into clean 2-column sub-rows
	// so 10-node graphs fit inside ~520px width at high readable zoom (~0.72–0.85) instead of 0.42!
	if (rankdir === "TB" && boxes.length > 3) {
		const sortedByY = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);
		const ranks: LayoutBox[][] = [];
		for (const box of sortedByY) {
			const last = ranks[ranks.length - 1];
			if (!last || Math.abs(box.y - last[0].y) > 70) {
				ranks.push([box]);
			} else {
				last.push(box);
			}
		}
		const colGap = 24;
		const rowGap = 24;
		const twoColSpan = NODE_WIDTH * 2 + colGap;
		let cursorY = 56;
		for (const rank of ranks) {
			rank.sort((a, b) => a.x - b.x);
			for (let offset = 0; offset < rank.length; offset += 2) {
				const slice = rank.slice(offset, offset + 2);
				const rowWidth = slice.length * NODE_WIDTH + Math.max(0, slice.length - 1) * colGap;
				const startX = 16 + (twoColSpan - rowWidth) / 2;
				let maxH = 0;
				slice.forEach((box, idx) => {
					box.x = startX + idx * (NODE_WIDTH + colGap);
					box.y = cursorY;
					maxH = Math.max(maxH, box.height);
				});
				cursorY += maxH + rowGap;
			}
		}
	}

	resolveNodeOverlaps(boxes);

	const positions = new Map<string, { x: number; y: number }>();
	for (const box of boxes) {
		positions.set(box.id, { x: box.x, y: box.y });
	}
	return { positions, validEdges };
}

function computeLineageFocus(
	focusNodeId: string | null,
	nodes: OpsNode[],
	edges: OpsEdge[],
): LineageFocus {
	if (!focusNodeId) return EMPTY_LINEAGE;
	const visibleIds = new Set(nodes.map((n) => n.id));
	if (!visibleIds.has(focusNodeId)) return EMPTY_LINEAGE;

	const incoming = new Map<string, OpsEdge[]>();
	const outgoing = new Map<string, OpsEdge[]>();
	for (const edge of edges) {
		if (!visibleIds.has(edge.source_id) || !visibleIds.has(edge.target_id)) continue;
		const out = outgoing.get(edge.source_id);
		if (out) out.push(edge);
		else outgoing.set(edge.source_id, [edge]);
		const inc = incoming.get(edge.target_id);
		if (inc) inc.push(edge);
		else incoming.set(edge.target_id, [edge]);
	}

	const nodeIds = new Set<string>([focusNodeId]);
	const edgeIds = new Set<string>();

	// 上游祖先链（反向 BFS）
	const upQueue: string[] = [focusNodeId];
	for (let i = 0; i < upQueue.length; i += 1) {
		const current = upQueue[i];
		const parents = incoming.get(current);
		if (!parents) continue;
		for (const edge of parents) {
			edgeIds.add(edge.id);
			if (!nodeIds.has(edge.source_id)) {
				nodeIds.add(edge.source_id);
				upQueue.push(edge.source_id);
			}
		}
	}

	// 下游全部子分支（前向 BFS）
	const downQueue: string[] = [focusNodeId];
	const visitedDown = new Set<string>([focusNodeId]);
	for (let i = 0; i < downQueue.length; i += 1) {
		const current = downQueue[i];
		const children = outgoing.get(current);
		if (!children) continue;
		for (const edge of children) {
			edgeIds.add(edge.id);
			if (!visitedDown.has(edge.target_id)) {
				visitedDown.add(edge.target_id);
				nodeIds.add(edge.target_id);
				downQueue.push(edge.target_id);
			}
		}
	}

	return { active: true, nodeIds, edgeIds };
}

function isNodeLive(node: OpsNode | undefined, liveNodeIds: Set<string>): boolean {
	if (!node) return false;
	if (liveNodeIds.has(node.id)) return true;
	return node.status === "in_progress" || node.status === "running";
}

function buildFlowElements(
	rawNodes: OpsNode[],
	layout: FlowLayout,
	onToggleGroupCollapse?: (groupNodeId: string, collapsed: boolean) => void,
): { nodes: Node[]; edges: Edge[] } {
	const nodes: Node[] = rawNodes.map((n) => {
		const pos = layout.positions.get(n.id) ?? { x: 0, y: 0 };
		return {
			id: n.id,
			type: "opsCard",
			position: pos,
			initialWidth: NODE_WIDTH,
			initialHeight: estimateNodeHeight(n),
			data: {
				raw: n,
				isSelected: false,
				...(onToggleGroupCollapse ? { onToggleGroupCollapse } : {}),
			},
		};
	});

	const edges: Edge[] = layout.validEdges.map((e) => {
		return {
			id: e.id,
			source: e.source_id,
			target: e.target_id,
			type: "glow",
			label: e.label || undefined,
			data: {
				relation: e.relation,
			},
			markerEnd: {
				type: MarkerType.ArrowClosed,
				width: 14,
				height: 14,
				color: "var(--text-muted)",
			},
		};
	});

	return { nodes, edges };
}

export function OpsGraphPanel({ onStartResize }: OpsGraphPanelProps) {
	const opsOpen = useWorkbenchStore((s) => s.opsOpen);
	const opsFullscreen = useWorkbenchStore((s) => s.opsFullscreen);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const opsViewMode = useWorkbenchStore((s) => s.opsViewMode);
	const selectedOpsNodeId = useWorkbenchStore((s) => s.selectedOpsNodeId);
	const openNodeWindows = useWorkbenchStore((s) => s.openNodeWindows);
	const activeNodeWindowId = useWorkbenchStore((s) => s.activeNodeWindowId);
	// 仅订阅“实时运行节点集合”的稳定指纹，避免流式文本更新时整张画布重算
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
	const setOpsGraphScope = useWorkbenchStore((s) => s.setOpsGraphScope);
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
	const [ultraCompactHud, setUltraCompactHud] = useState(false);
	const [canvasWidth, setCanvasWidth] = useState(0);
	const [flowReady, setFlowReady] = useState(false);
	const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

	const canvasWrapRef = useRef<HTMLDivElement | null>(null);
	const canvasStageRef = useRef<HTMLDivElement | null>(null);
	const overflowRef = useRef<HTMLDivElement | null>(null);
	const hoverTimerRef = useRef<number | null>(null);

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

	// Track the real canvas stage width so dagre can switch to a readable TB layout in split panes.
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

	// 悬停延迟 180ms，避免鼠标扫过画布时整图焦点闪烁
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

	useEffect(() => {
		return () => clearHoverTimer();
	}, [clearHoverTimer]);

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
			const keep = new Set<OpsNodeType>(["scope", "asset", "report", "leader"]);
			visibleNodes = baseNodes.filter((n) => keep.has(n.node_type));
		} else if (opsViewMode === "campaign") {
			const keep = new Set<OpsNodeType>(["scope", "leader", "intent", "step", "finding", "report"]);
			visibleNodes = baseNodes.filter((n) => keep.has(n.node_type));
		} else if (opsViewMode === "reverse") {
			const keep = new Set<OpsNodeType>(["leader", "analysis", "group", "finding", "intent", "scope"]);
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

	// 切换视图或工作区时清理悬停焦点，避免残留高亮；切入范围管理视图时重置 flowReady
	useEffect(() => {
		clearHoverNow();
		if (opsViewMode === "manage") setFlowReady(false);
	}, [opsViewMode, activeWsId, clearHoverNow]);

	// 悬停节点被过滤隐藏后及时释放悬停焦点
	useEffect(() => {
		if (hoveredNodeId && !filteredRaw.nodes.some((n) => n.id === hoveredNodeId)) {
			clearHoverNow();
		}
	}, [filteredRaw, hoveredNodeId, clearHoverNow]);

	// 选中节点时清理悬停焦点，确保选中血缘只由选中态决定
	useEffect(() => {
		if (selectedOpsNodeId) clearHoverNow();
	}, [selectedOpsNodeId, clearHoverNow]);

	// 选中节点后按 Enter 打开节点研究工作台（输入控件内不拦截）
	useEffect(() => {
		if (!selectedOpsNodeId) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Enter" || event.defaultPrevented) return;
			if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
			const target = event.target;
			if (target instanceof Element) {
				if (
					target.closest(
						"input, textarea, select, button, a, [contenteditable='true'], [role='dialog']",
					)
				) {
					return;
				}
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

	// 选中节点优先于悬停，防止鼠标扫过画布时抢走血缘焦点
	const focusNodeId = selectedOpsNodeId || activeNodeWindowId || hoveredNodeId;

	const lineage = useMemo(
		() => computeLineageFocus(focusNodeId, filteredRaw.nodes, filteredRaw.edges),
		[focusNodeId, filteredRaw],
	);

	const narrowCanvas = canvasWidth > 0 && canvasWidth < 720;
	const flowLayout = useMemo(
		() => computeFlowLayout(filteredRaw.nodes, filteredRaw.edges, narrowCanvas ? "TB" : "LR"),
		[filteredRaw, narrowCanvas],
	);

	const flowElements = useMemo(() => {
		void layoutSeed;
		return buildFlowElements(
			filteredRaw.nodes,
			flowLayout,
			handleToggleGroupCollapse,
		);
	}, [
		filteredRaw,
		flowLayout,
		layoutSeed,
		handleToggleGroupCollapse,
	]);

	const expectedGraphKey = makeOpsGraphKey(activeWsId, opsGraphScope, activeSessionId);
	const isGraphSynced = Boolean(opsGraph && expectedGraphKey && opsGraphOwnerKey === expectedGraphKey);
	const graphContextKey = `${expectedGraphKey || "none"}:${opsViewMode}:${narrowCanvas ? "TB" : "LR"}`;

	const layoutBounds = useMemo(() => {
		if (flowElements.nodes.length === 0) return null;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const n of flowElements.nodes) {
			const w = n.initialWidth ?? NODE_WIDTH;
			const h = n.initialHeight ?? 140;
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
			data-open-node-windows={openNodeWindows.length}
		>
			{!opsFullscreen && <div className="resize-handle resize-handle-left" onMouseDown={onStartResize} />}
			<div className="ops-panel-inner">
				{opsOpen && opsGraph && activeWsId ? (
					<>
						<div className="ops-workspace-split">
							<div className="ops-canvas-stage" ref={canvasStageRef}>
								<div
									className="ops-canvas-wrap"
									ref={canvasWrapRef}
									onMouseMove={(e) => {
										const el = e.currentTarget;
										const rect = el.getBoundingClientRect();
										el.style.setProperty("--canvas-mx", `${Math.round(e.clientX - rect.left)}px`);
										el.style.setProperty("--canvas-my", `${Math.round(e.clientY - rect.top)}px`);
									}}
								>
									<div
										className="canvas-hud"
										id="opsCanvasHud"
										role="toolbar"
										aria-label="图谱画布控制"
										style={{ gap: 4 }}
									>
										<SelectPopover
											id="opsViewSelect"
											value={opsViewMode}
											placement="bottom"
											align="left"
											headerTitle="图谱视图筛选"
											ariaLabel="切换图谱视图"
											title="切换图谱视图"
											triggerClassName="canvas-hud-popover-trigger"
											popoverWidth={248}
											options={VIEW_OPTIONS.map((option) => ({
												value: option.value,
												label: option.label,
												desc: option.title,
											}))}
											onChange={(val) => {
												const next = val as OpsViewMode;
												setOpsViewMode(next);
												setOverflowOpen(false);
												if (next === "manage") setGroupComposerOpen(false);
											}}
										/>

										<div
											className="canvas-scope-seg"
											role="group"
											aria-label="画布数据范围"
										>
											<button
												type="button"
												id="opsScopeSession"
												className={`canvas-scope-btn${opsGraphScope === "session" ? " is-active" : ""}`}
												aria-pressed={opsGraphScope === "session"}
												title="仅展示当前会话产生的画布节点（切换会话自动切换画布）"
												onClick={() => setOpsGraphScope("session")}
											>
												本会话
											</button>
											<button
												type="button"
												id="opsScopeWorkspace"
												className={`canvas-scope-btn${opsGraphScope === "workspace" ? " is-active" : ""}`}
												aria-pressed={opsGraphScope === "workspace"}
												title="汇总展示当前工作区全部会话的共享作战黑板"
												onClick={() => setOpsGraphScope("workspace")}
											>
												全工作区
											</button>
										</div>

										{!ultraCompactHud && (
											<>
												<span className="canvas-hud-divider" aria-hidden="true" />
												<span
													className="canvas-hud-count"
													title={`资产 ${assetCount} 个 · 发现 ${findingCount} 个 · 活跃能力 ${capabilityCount} 项 · 待测前沿 ${frontierOpenCount} 项`}
													style={compactHud ? { gap: 2, fontSize: 10.5 } : undefined}
												>
													<span>资产 {assetCount}</span>
													<span aria-hidden="true">·</span>
													<span>发现 {findingCount}</span>
													<span aria-hidden="true">·</span>
													<span>能力 {capabilityCount}</span>
												</span>
											</>
										)}

										<span className="canvas-hud-spacer" />

										<button
											type="button"
											id="btnOpsAutoLayout"
											className="canvas-hud-btn"
											title="自动排布（Dagre 重新计算节点位置）"
											aria-label="自动排布"
											onClick={() => setLayoutSeed((n) => n + 1)}
										>
											<IconAutoLayout size={13} strokeWidth={1.65} aria-hidden="true" />
											{!compactHud && <span>自动排布</span>}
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
											<IconLedger size={13} strokeWidth={1.65} aria-hidden="true" />
											{!compactHud && <span>账本 &amp; 前沿</span>}
											{(capabilityCount > 0 || frontierOpenCount > 0) && (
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
												<Ellipsis size={15} strokeWidth={1.8} aria-hidden="true" />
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
														<ListTree size={13} strokeWidth={1.7} aria-hidden="true" />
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
														<MapIcon size={13} strokeWidth={1.7} aria-hidden="true" />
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
														<Layers size={13} strokeWidth={1.7} aria-hidden="true" />
														<span>{groupBusy ? "归组中..." : "将选中节点归组"}</span>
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
														<Plus size={13} strokeWidth={1.7} aria-hidden="true" />
														<span>{groupComposerOpen ? "收起新建宏组" : "新建宏组"}</span>
													</button>

													<button
														type="button"
														id="btnOpsColdFold"
														role="menuitem"
														className="canvas-overflow-item"
														disabled={coldFoldBusy}
														title="自动识别并折叠已完结冷分支簇为宏节点"
														onClick={() => {
															setOverflowOpen(false);
															void handleColdFold();
														}}
													>
														<IconColdFold size={13} strokeWidth={1.65} aria-hidden="true" />
														<span>{coldFoldBusy ? "折叠中..." : "冷分支折叠"}</span>
													</button>

													<div className="canvas-overflow-sep" />
													<div className="canvas-overflow-label">布局</div>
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
														{workspaceMode === "canvas" ? (
															<Minimize2 size={13} strokeWidth={1.7} aria-hidden="true" />
														) : (
															<Maximize2 size={13} strokeWidth={1.7} aria-hidden="true" />
														)}
														<span>切换分屏 / 全屏画布</span>
														<span className="canvas-hud-badge" style={{ marginLeft: "auto" }}>
															{workspaceMode === "canvas" ? "全屏" : "分屏"}
														</span>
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
														<FileText size={13} strokeWidth={1.7} aria-hidden="true" />
														<span>导出 Markdown 报告</span>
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
														<FileBraces size={13} strokeWidth={1.7} aria-hidden="true" />
														<span>导出 SARIF</span>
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
														<X size={13} strokeWidth={1.7} aria-hidden="true" />
														<span>关闭作战图谱</span>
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
												zoomOnScroll={false}
												zoomOnDoubleClick={false}
												proOptions={{ hideAttribution: true }}
												onInit={() => setFlowReady(true)}
												onNodeClick={(_ev, node) => {
													setSelectedOpsNodeId(node.id);
													openNodeWindow(node.id);
												}}
												onNodeDoubleClick={(_e, node) => {
													setSelectedOpsNodeId(node.id);
													openNodeWindow(node.id);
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
												<OpsCanvasBackdrop canvasWidth={canvasWidth} />
												<CanvasZoomController
													containerRef={canvasWrapRef}
													workspaceMode={workspaceMode}
													graphContextKey={graphContextKey}
													isGraphSynced={isGraphSynced}
													flowReady={flowReady}
													layoutSeed={layoutSeed}
													layoutBounds={layoutBounds}
													nodeCount={flowElements.nodes.length}
													openWindowCount={openNodeWindows.length}
													canvasWidth={canvasWidth}
													showSelectionCapsule={showSelectionCapsule}
													showMiniMap={showMiniMap}
													onToggleMiniMap={() => setShowMiniMap((v) => !v)}
												/>
												<Background
													id="ops-grid-minor"
													variant={BackgroundVariant.Dots}
													gap={24}
													size={1.15}
													color="rgba(226, 232, 240, 0.16)"
												/>
												<Background
													id="ops-grid-major"
													variant={BackgroundVariant.Lines}
													gap={120}
													lineWidth={0.75}
													color="rgba(226, 232, 240, 0.055)"
												/>
												{showMiniMap && (
													<MiniMap
														pannable
														zoomable
														maskColor="var(--overlay-2)"
														nodeColor={(n) => {
															const raw = (n.data as { raw?: OpsNode } | undefined)?.raw;
															const t = raw?.node_type;
															if (t === "finding") return "#ff2e4c";
															if (t === "report") return "#34d399";
															if (t === "asset") return "#38bdf8";
															if (t === "intent") return "#fbbf24";
															if (t === "group") return "#e0b56c";
															if (t === "step") return "#818cf8";
															if (t === "analysis") {
																const sub = `${raw?.subtype ?? ""} ${raw?.label ?? ""}`.toLowerCase();
																if (/solver|recover|keygen|unlock/.test(sub)) return "#2dd4bf";
																if (/dynamic|debug|gdb|pwn|heap|rop/.test(sub)) return "#fb923c";
																if (/constant|table|rodata|rdata/.test(sub)) return "#f59e0b";
																if (/crypto|cipher|checksum|aes|rsa/.test(sub)) return "#e879f9";
																if (/\bmain\b|entry|binary/.test(sub)) return "#22d3ee";
																return "#a78bfa";
															}
															return "#94a3b8";
														}}
													/>
												)}
											</ReactFlow>
											{isGraphSynced && opsGraphScope === "session" && flowElements.nodes.length <= 1 && (
												<div
													id="canvasSessionEmptyBanner"
													className="canvas-session-empty-hint"
													role="status"
												>
													<span>当前会话画布为空，发起对话或导入扫描输出后将实时构建节点。</span>
													<button
														type="button"
														className="btn-xs"
														onClick={() => setOpsGraphScope("workspace")}
													>
														查看全工作区画布
													</button>
												</div>
											)}
										</OpsCanvasFocusContext.Provider>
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
												<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
													<Layers size={13} strokeWidth={1.7} aria-hidden="true" />
													<span>新建宏组</span>
												</span>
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
												<PanelRightOpen size={13} strokeWidth={1.7} aria-hidden="true" />
												{!compactHud && <span>打开深度子会话</span>}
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
												<Check size={13} strokeWidth={1.9} aria-hidden="true" />
												<span>确认</span>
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
												<CircleX size={13} strokeWidth={1.8} aria-hidden="true" />
												<span>证伪</span>
											</button>
											<button
												type="button"
												id="btnOpsCapsuleGroup"
												className="canvas-hud-btn"
												title="将选中节点及其直接子节点归组为宏节点"
												disabled={groupDisabled}
												onClick={() => void handleCreateGroup()}
											>
												<Layers size={13} strokeWidth={1.7} aria-hidden="true" />
												<span>{groupBusy ? "归组中..." : "归组"}</span>
											</button>
											<button
												type="button"
												className="canvas-hud-btn"
												title="取消选择"
												aria-label="取消选择"
												onClick={() => setSelectedOpsNodeId(null)}
											>
												<X size={14} strokeWidth={1.8} aria-hidden="true" />
											</button>
										</div>
									)}
								</div>
							</div>

							<NodeSubSessionWindow />
						</div>
						<LedgerFrontierDrawer />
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
