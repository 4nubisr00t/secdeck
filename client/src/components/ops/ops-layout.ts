import dagre from "@dagrejs/dagre";
import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { OpsViewMode } from "../../stores/useWorkbenchStore";
import type { OpsEdge, OpsGraphSnapshot, OpsNode, OpsNodeType } from "../../types";

export const NODE_WIDTH = 296;
export const MIN_NODE_GAP = 18;
export type FlowRankDir = "LR" | "TB";

export interface LayoutBox {
	id: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface FlowLayout {
	positions: Map<string, { x: number; y: number }>;
	validEdges: OpsEdge[];
}

export interface LineageFocus {
	active: boolean;
	nodeIds: Set<string>;
	edgeIds: Set<string>;
}

export const EMPTY_LINEAGE: LineageFocus = {
	active: false,
	nodeIds: new Set<string>(),
	edgeIds: new Set<string>(),
};

export function readNodeDomainHints(node: OpsNode): {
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
export function estimateNodeHeight(node: OpsNode): number {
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

/**
 * Guarantee zero node-box overlap after dagre placement by nudging the
 * lower/right box away from already placed boxes with a minimum gap.
 */
export function resolveNodeOverlaps(boxes: LayoutBox[]): void {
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

export function computeFlowLayout(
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

export function computeLineageFocus(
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

export function isNodeLive(node: OpsNode | undefined, liveNodeIds: Set<string>): boolean {
	if (!node) return false;
	if (liveNodeIds.has(node.id)) return true;
	return node.status === "in_progress" || node.status === "running";
}

export function buildFlowElements(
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

export function collectGroupMemberIds(nodeId: string, nodes: OpsNode[], edges: OpsEdge[]): string[] {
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

export function extractOpsGraph(payload: Record<string, unknown>): OpsGraphSnapshot | null {
	const candidate = payload.graph ?? payload.snapshot;
	if (!candidate || typeof candidate !== "object") return null;
	const partial = candidate as Partial<OpsGraphSnapshot>;
	if (!Array.isArray(partial.nodes) || !Array.isArray(partial.edges)) return null;
	return candidate as OpsGraphSnapshot;
}

export function filterGraphForView(
	opsGraph: OpsGraphSnapshot | null,
	opsViewMode: OpsViewMode,
	showStepNodes: boolean,
): { nodes: OpsNode[]; edges: OpsEdge[] } {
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
}
