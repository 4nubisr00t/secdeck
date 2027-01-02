import dagre from "@dagrejs/dagre";
import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { OpsViewMode } from "../../stores/useWorkbenchStore";
import type { OpsEdge, OpsGraphSnapshot, OpsNode, OpsNodeType } from "../../types";

export const NODE_WIDTH = 252;
export const DECISIVE_STEP_WIDTH = 204;
export const DECISIVE_STEP_HEIGHT = 46;
export const MIN_NODE_GAP = 18;
export const AGENT_CIRCLE_WIDTH = 152;
export const AGENT_CIRCLE_HEIGHT = 112;
export const SCOPE_FOLDER_WIDTH = 280;
export const SCOPE_FOLDER_HEIGHT = 166;
export type FlowRankDir = "LR" | "TB";
export type FlowNodeKind = "opsCard" | "agentCircle" | "scopeFolder";

export interface DecisiveCanvasStepSpec {
	stepIndex: number;
	kicker: string;
	title: string;
	detail: string;
	sourceStepIndex: number;
	isMilestone: boolean;
}

export function readOpsNodeMeta(node: Pick<OpsNode, "meta_json">): Record<string, unknown> {
	if (!node.meta_json) return {};
	try {
		const parsed: unknown = JSON.parse(node.meta_json);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

export function isAgentCircleNode(node: Pick<OpsNode, "node_type" | "meta_json">): boolean {
	if (node.node_type === "scope") return false;
	if (node.node_type === "agent") return true;
	return readOpsNodeMeta(node).branch === true;
}

export function resolveFlowNodeKind(node: OpsNode): FlowNodeKind {
	if (node.node_type === "scope") return "scopeFolder";
	if (isAgentCircleNode(node)) return "agentCircle";
	return "opsCard";
}

export function resolveNodeBoxSize(node: OpsNode): { width: number; height: number; kind: FlowNodeKind } {
	const kind = resolveFlowNodeKind(node);
	if (kind === "scopeFolder") {
		return { width: SCOPE_FOLDER_WIDTH, height: SCOPE_FOLDER_HEIGHT, kind };
	}
	if (kind === "agentCircle") {
		return { width: AGENT_CIRCLE_WIDTH, height: AGENT_CIRCLE_HEIGHT, kind };
	}
	const meta = readOpsNodeMeta(node);
	if (node.node_type === "step" || meta.decisiveStep === true) {
		return { width: DECISIVE_STEP_WIDTH, height: DECISIVE_STEP_HEIGHT, kind };
	}
	return { width: NODE_WIDTH, height: estimateNodeHeight(node), kind };
}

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

export type FlowEdgeKind = "causal" | "intel" | "message";

export function parseEdgeMeta(edge: Pick<OpsEdge, "meta_json">): Record<string, unknown> {
	if (!edge.meta_json) return {};
	try {
		const parsed: unknown = JSON.parse(edge.meta_json);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

export function resolveEdgeKind(edge: Pick<OpsEdge, "relation" | "meta_json">): FlowEdgeKind {
	const meta = parseEdgeMeta(edge);
	if (meta.edgeKind === "causal" || meta.edgeKind === "intel" || meta.edgeKind === "message") {
		return meta.edgeKind;
	}
	if (edge.relation === "message") return "message";
	if (edge.relation === "transfers_intel" || edge.relation === "adopts_intel") return "intel";
	return "causal";
}

export interface ScopeBreadcrumbItem {
	id: string;
	label: string;
}

export interface ScopeStatsSummary {
	agents: number;
	runningAgents: number;
	waitingAgents: number;
	failedAgents: number;
	totalAgents: number;
	facts: number;
	flag: number;
	vuln: number;
	cred: number;
	dead_end: number;
	help: number;
}

/**
 * Folder status must agree with the active-circle count: a folder that still claims `running`
 * while `● 0` active agents remain degrades to the real settled state of its nodes.
 */
export function resolveScopeFolderStatus(rawStatus: string, stats: ScopeStatsSummary): string {
	const runningFamily = ["running", "waiting_children", "in_progress"].includes(rawStatus);
	if (stats.agents > 0) {
		if (stats.runningAgents > 0) return "running";
		if (stats.waitingAgents > 0) return "waiting_children";
		return rawStatus;
	}
	if (!runningFamily) return rawStatus;
	if (stats.totalAgents > 0 && stats.failedAgents >= stats.totalAgents) return "failed";
	if (stats.totalAgents > 0 || stats.facts > 0) return "completed";
	return "idle";
}

function findRootScopeId(nodes: OpsNode[]): string | null {
	const scopes = nodes.filter((n) => n.node_type === "scope");
	const root = scopes.find((n) => !n.parent_scope_id) || scopes.find((n) => n.id.startsWith("scope_root_"));
	return root?.id ?? null;
}

/** Root -> active scope breadcrumb path (root crumb is always labelled 全盘沙盘). */
export function computeScopeBreadcrumb(
	snapshot: Pick<OpsGraphSnapshot, "nodes"> | null | undefined,
	activeScopeId: string | null | undefined,
): ScopeBreadcrumbItem[] {
	if (!snapshot) return [];
	const scopes = snapshot.nodes.filter((n) => n.node_type === "scope");
	const rootId = findRootScopeId(snapshot.nodes);
	if (!rootId) return [];
	const byId = new Map(scopes.map((s) => [s.id, s]));
	let cursor = activeScopeId && byId.has(activeScopeId) ? activeScopeId : rootId;
	const chain: OpsNode[] = [];
	const visited = new Set<string>();
	while (cursor && !visited.has(cursor)) {
		visited.add(cursor);
		const node = byId.get(cursor);
		if (!node) break;
		chain.unshift(node);
		cursor = node.parent_scope_id || "";
	}
	if (chain.length === 0) return [{ id: rootId, label: "全盘沙盘" }];
	// If the active scope is an orphan (not connected to root), show root + the scope itself.
	if (chain[0].id !== rootId) {
		const rootNode = byId.get(rootId);
		chain.unshift(rootNode || { id: rootId, label: "全盘沙盘" } as OpsNode);
	}
	return chain.map((s, idx) => ({ id: s.id, label: idx === 0 ? "全盘沙盘" : s.label || s.id }));
}

export function computeScopeStatsById(snapshot: Pick<OpsGraphSnapshot, "nodes"> | null | undefined): Record<string, ScopeStatsSummary> {
	const out: Record<string, ScopeStatsSummary> = {};
	if (!snapshot) return out;
	const scopes = snapshot.nodes.filter((n) => n.node_type === "scope");
	const byId = new Map(scopes.map((s) => [s.id, s]));
	for (const scope of scopes) {
		const stats: ScopeStatsSummary = {
			agents: 0,
			runningAgents: 0,
			waitingAgents: 0,
			failedAgents: 0,
			totalAgents: 0,
			facts: 0,
			flag: 0,
			vuln: 0,
			cred: 0,
			dead_end: 0,
			help: 0,
		};
		const subtree = new Set<string>([scope.id]);
		let grew = true;
		while (grew) {
			grew = false;
			for (const s of scopes) {
				if (s.parent_scope_id && subtree.has(s.parent_scope_id) && !subtree.has(s.id)) {
					subtree.add(s.id);
					grew = true;
				}
			}
		}
		for (const n of snapshot.nodes) {
			if (!n.scope_id || !subtree.has(n.scope_id)) continue;
			const meta = readOpsNodeMeta(n);
			if (n.node_type === "agent" || meta.branch === true) {
				stats.totalAgents += 1;
				if (["running", "in_progress"].includes(n.status)) {
					stats.runningAgents += 1;
					stats.agents += 1;
				} else if (n.status === "waiting_children") {
					stats.waitingAgents += 1;
					stats.agents += 1;
				} else if (["failed", "dead_end", "aborted"].includes(n.status)) {
					stats.failedAgents += 1;
				}
			}
			if (meta.fact === true) {
				stats.facts += 1;
				const kind = String(meta.kind || n.subtype || "");
				if (kind === "flag") stats.flag += 1;
				else if (kind === "vuln") stats.vuln += 1;
				else if (kind === "cred") stats.cred += 1;
				else if (kind === "dead_end") stats.dead_end += 1;
				else if (kind === "help") stats.help += 1;
			}
		}
		out[scope.id] = stats;
	}
	return out;
}

export type ScopeChecklistItem =
	| { kind: "running"; role: string; tool?: string; startedAt?: number }
	| { kind: "waiting"; role: string }
	| { kind: "done"; title: string }
	| { kind: "help"; title: string }
	| { kind: "dead"; title: string };

/** Deterministic per-room progress checklist folded from the current snapshot only (0 new tables / APIs). */
export function computeScopeChecklists(
	snapshot: Pick<OpsGraphSnapshot, "nodes"> | null | undefined,
): Record<string, ScopeChecklistItem[]> {
	const out: Record<string, ScopeChecklistItem[]> = {};
	if (!snapshot) return out;
	const scopes = snapshot.nodes.filter((n) => n.node_type === "scope");
	for (const scope of scopes) {
		const subtree = new Set<string>([scope.id]);
		let grew = true;
		while (grew) {
			grew = false;
			for (const s of scopes) {
				if (s.parent_scope_id && subtree.has(s.parent_scope_id) && !subtree.has(s.id)) {
					subtree.add(s.id);
					grew = true;
				}
			}
		}
		const running: Array<{ role: string; tool?: string; startedAt?: number }> = [];
		const waiting: Array<{ role: string }> = [];
		const done: Array<{ title: string; at: number }> = [];
		const help: Array<{ title: string; at: number }> = [];
		const dead: Array<{ title: string; at: number }> = [];
		for (const n of snapshot.nodes) {
			if (!n.scope_id || !subtree.has(n.scope_id)) continue;
			const meta = readOpsNodeMeta(n);
			const isAgent = n.node_type === "agent" || meta.branch === true;
			if (isAgent) {
				const role = (typeof meta.role === "string" && meta.role) || n.label || n.id;
				const pulseRaw = meta.livePulse as { toolName?: unknown; startedAt?: unknown } | undefined;
				if (["running", "in_progress"].includes(n.status)) {
					running.push({
						role,
						...(typeof pulseRaw?.toolName === "string" && pulseRaw.toolName ? { tool: pulseRaw.toolName } : {}),
						startedAt:
							typeof pulseRaw?.startedAt === "number" && Number.isFinite(pulseRaw.startedAt)
								? pulseRaw.startedAt
								: n.created_at || n.updated_at,
					});
				} else if (n.status === "waiting_children") {
					waiting.push({ role });
				}
				continue;
			}
			if (meta.fact !== true) continue;
			const title = n.label || n.id;
			const at = n.updated_at || n.created_at || 0;
			const kind = String(meta.kind || n.subtype || "");
			if (kind === "help" || meta.closure_state === "open_proof_gap") help.push({ title, at });
			else if (kind === "dead_end" || meta.closure_state === "ruled_out" || n.status === "dead_end" || n.status === "false_positive") {
				dead.push({ title, at });
			} else done.push({ title, at });
		}
		running.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
		const byRecency = <T extends { at: number }>(list: T[]) => list.sort((a, b) => b.at - a.at);
		out[scope.id] = [
			...running.map((r) => ({ kind: "running" as const, ...r })),
			...waiting.map((w) => ({ kind: "waiting" as const, ...w })),
			...byRecency(done).map((d) => ({ kind: "done" as const, title: d.title })),
			...byRecency(help).map((h) => ({ kind: "help" as const, title: h.title })),
			...byRecency(dead).map((d) => ({ kind: "dead" as const, title: d.title })),
		];
	}
	return out;
}

/**
 * Deterministic visible slice for the bipartite scoped canvas:
 * - active scope + expanded descendant scopes' contents;
 * - child scopes of active/expanded scopes rendered as folder cards;
 * - edges re-mapped onto visible scope folder cards when endpoints are folded (cross-room intel aggregation).
 */
export function selectVisibleScopedGraph(
	snapshot: Pick<OpsGraphSnapshot, "nodes" | "edges"> | null | undefined,
	activeScopeId: string | null | undefined,
	expandedScopeIds: string[] | Set<string> | null | undefined,
	options?: { hideFailedScopes?: boolean },
): { nodes: OpsNode[]; edges: OpsEdge[] } {
	if (!snapshot) return { nodes: [], edges: [] };
	const scopeNodes = snapshot.nodes.filter((n) => n.node_type === "scope");
	if (scopeNodes.length === 0) return { nodes: snapshot.nodes, edges: snapshot.edges };
	const scopeById = new Map(scopeNodes.map((s) => [s.id, s]));
	const rootId = findRootScopeId(snapshot.nodes) || scopeNodes[0].id;
	const active = activeScopeId && scopeById.has(activeScopeId) ? activeScopeId : rootId;
	const expanded = expandedScopeIds instanceof Set ? expandedScopeIds : new Set(expandedScopeIds ?? []);

	// Pure front-end filter: failed child scope folders (plus their expanded children and dangling edges)
	// are dropped from the visible slice. running / waiting_children / completed / idle folders stay.
	const hiddenScopes = new Set<string>();
	if (options?.hideFailedScopes === true) {
		const statsById = computeScopeStatsById(snapshot);
		for (const s of scopeNodes) {
			if (s.id === active) continue;
			const stats = statsById[s.id];
			if (stats && resolveScopeFolderStatus(s.status || "", stats) === "failed") hiddenScopes.add(s.id);
		}
		let grewHidden = true;
		while (grewHidden) {
			grewHidden = false;
			for (const s of scopeNodes) {
				if (!hiddenScopes.has(s.id) && s.parent_scope_id && hiddenScopes.has(s.parent_scope_id)) {
					hiddenScopes.add(s.id);
					grewHidden = true;
				}
			}
		}
	}

	const openScopes = new Set<string>([active]);
	let grew = true;
	while (grew) {
		grew = false;
		for (const s of scopeNodes) {
			if (openScopes.has(s.id)) continue;
			const parent = s.parent_scope_id || "";
			if (parent && openScopes.has(parent) && expanded.has(s.id)) {
				openScopes.add(s.id);
				grew = true;
			}
		}
	}
	const visibleNodes = snapshot.nodes.filter((n) => {
		if (n.node_type === "scope") {
			if (n.id === active || hiddenScopes.has(n.id)) return false;
			return Boolean(n.parent_scope_id && openScopes.has(n.parent_scope_id));
		}
		if (n.scope_id && hiddenScopes.has(n.scope_id)) return false;
		return Boolean(n.scope_id && openScopes.has(n.scope_id));
	});
	const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
	const visibleIds = new Set(visibleNodes.map((n) => n.id));
	const visibleFolders = new Set(visibleNodes.filter((n) => n.node_type === "scope").map((n) => n.id));
	const visibleRootAgent = visibleNodes.find((n) => {
		if (n.node_type !== "agent" && !isAgentCircleNode(n)) return false;
		const meta = readOpsNodeMeta(n);
		return meta.depth === 0 || meta.role === "root";
	});
	const proxyFor = (nodeId: string): string | null => {
		if (visibleIds.has(nodeId)) return nodeId;
		// Endpoints inside hidden failed scopes are gone: never re-map their edges onto a visible ancestor folder.
		if (hiddenScopes.has(nodeId)) return null;
		// The workspace scope_root is hidden in the root canvas view; historical/seed graphs that
		// still anchor opens_scope edges to it must resolve onto the visible ● Root circle.
		if (nodeId === active && active === rootId && visibleRootAgent) return visibleRootAgent.id;
		const node = nodeById.get(nodeId);
		if (!node) return null;
		if (node.node_type !== "scope" && node.scope_id && hiddenScopes.has(node.scope_id)) return null;
		let scopeId = node.node_type === "scope" ? node.parent_scope_id || "" : node.scope_id || "";
		let guard = 0;
		while (scopeId && guard < 64) {
			guard += 1;
			if (hiddenScopes.has(scopeId)) return null;
			if (visibleFolders.has(scopeId)) return scopeId;
			const parentScope = scopeById.get(scopeId);
			if (!parentScope) return null;
			scopeId = parentScope.parent_scope_id || "";
		}
		return null;
	};

	const resultEdges: OpsEdge[] = [];
	const seenDirect = new Set<string>();
	const aggregated = new Map<
		string,
		{ edge: OpsEdge; src: string; dst: string; kind: FlowEdgeKind; count: number; notes: string[] }
	>();
	// Build a read-only lookup for legacy graphs where an unrelated burst of child agents was anchored
	// onto a previously authored Fact (e.g. a solved `flag` spawning 7 sibling problems).
	const visibleAgentByRunId = new Map<string, OpsNode>();
	const spawnCountByFact = new Map<string, number>();
	for (const n of visibleNodes) {
		if (!isAgentCircleNode(n)) continue;
		const runId = (n.subagent_run_id || "").trim() || String(readOpsNodeMeta(n).runId || "").trim();
		if (runId) visibleAgentByRunId.set(runId, n);
	}
	for (const edge of snapshot.edges) {
		if (edge.relation !== "spawns") continue;
		const srcNode = nodeById.get(edge.source_id);
		const dstNode = nodeById.get(edge.target_id);
		if (!srcNode || !dstNode || !isAgentCircleNode(dstNode)) continue;
		if (readOpsNodeMeta(srcNode).fact === true) {
			spawnCountByFact.set(srcNode.id, (spawnCountByFact.get(srcNode.id) ?? 0) + 1);
		}
	}
	const parentAgentForEdge = (srcRawId: string, dstRawId: string): string | null => {
		const srcNode = nodeById.get(srcRawId);
		const dstNode = nodeById.get(dstRawId);
		if (!srcNode || !dstNode || !isAgentCircleNode(dstNode)) return null;
		const srcMeta = readOpsNodeMeta(srcNode);
		if (srcMeta.fact !== true) return null;
		const isFlag = srcNode.subtype === "flag" || srcMeta.kind === "flag";
		const multiSpawn = (spawnCountByFact.get(srcNode.id) ?? 0) >= 2;
		if (!isFlag && !multiSpawn) return null;
		const dstDepth = typeof readOpsNodeMeta(dstNode).depth === "number" ? (readOpsNodeMeta(dstNode).depth as number) : 99;
		const ownerRunId = (srcNode.subagent_run_id || "").trim() || String(srcMeta.runId || "").trim();
		const ownerAgent = ownerRunId ? visibleAgentByRunId.get(ownerRunId) : undefined;
		if (ownerAgent && ownerAgent.id !== dstNode.id) {
			const ownerDepth = typeof readOpsNodeMeta(ownerAgent).depth === "number" ? (readOpsNodeMeta(ownerAgent).depth as number) : -1;
			if (ownerDepth < dstDepth) return ownerAgent.id;
		}
		return null;
	};
	for (const edge of snapshot.edges) {
		const rawSrc = edge.relation === "spawns" ? (parentAgentForEdge(edge.source_id, edge.target_id) ?? edge.source_id) : edge.source_id;
		const src = proxyFor(rawSrc);
		const dst = proxyFor(edge.target_id);
		if (!src || !dst || src === dst) continue;
		const kind = resolveEdgeKind(edge);
		const meta = parseEdgeMeta(edge);
		const reanchored = rawSrc !== edge.source_id;
		const proxied = src !== rawSrc || dst !== edge.target_id;
		if (kind === "message" && !proxied) {
			if (seenDirect.has(edge.id)) continue;
			seenDirect.add(edge.id);
			resultEdges.push(edge);
			continue;
		}
		if (kind === "intel") {
			const key = `${src}->${dst}:intel`;
			const note = String(meta.note || meta.lastPreview || edge.label || "").trim();
			const agg = aggregated.get(key);
			if (agg) {
				agg.count += 1;
				if (note) agg.notes.push(note);
			} else {
				aggregated.set(key, { edge, src, dst, kind, count: 1, notes: note ? [note] : [] });
			}
			continue;
		}
		const key = `${src}->${dst}:${kind}:${edge.relation}:${edge.id}`;
		if (seenDirect.has(key)) continue;
		seenDirect.add(key);
		if (proxied) {
			const aggKey = `${src}->${dst}:${kind}`;
			const agg = aggregated.get(aggKey);
			if (agg) {
				agg.count += 1;
				if (edge.label) agg.notes.push(edge.label);
			} else {
				aggregated.set(aggKey, { edge, src, dst, kind, count: 1, notes: edge.label ? [edge.label] : [] });
			}
		} else {
			resultEdges.push(reanchored ? { ...edge, source_id: src, target_id: dst } : edge);
		}
	}
	for (const agg of aggregated.values()) {
		const meta = parseEdgeMeta(agg.edge);
		const preview = agg.notes.join(" | ").slice(0, 240);
		resultEdges.push({
			...agg.edge,
			id: `agg_${agg.kind}_${agg.count}_${agg.src}_${agg.dst}`,
			source_id: agg.src,
			target_id: agg.dst,
			label: agg.kind === "message" ? agg.edge.label || "消息" : preview || agg.edge.label || agg.kind,
			meta_json: JSON.stringify({
				...meta,
				edgeKind: agg.kind,
				aggregatedCount: agg.count,
				...(preview ? { lastPreview: preview } : {}),
			}),
		});
	}
	return { nodes: visibleNodes, edges: resultEdges };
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
 * Content-aware height estimate matching the V6 dual-archetype OpsNodeCard:
 * - report: dog-ear dossier sheet (~136px)
 * - group / dual-name: taller stadium capsule (~104px)
 * - finding / fact / asset / intent / step: compact diamond-crested pill (~78px)
 */
export function estimateNodeHeight(node: OpsNode): number {
	if (node.node_type === "step") return DECISIVE_STEP_HEIGHT;
	if (node.node_type === "report") return 138;
	if (node.node_type === "group") return 108;
	const hints = readNodeDomainHints(node);
	const hasDualName = Boolean(hints.semanticName && hints.originalName);
	const hasHintsOrLock = Boolean(node.claimed_by_run_id?.trim()) || Boolean(hints.address);
	if (hasDualName) return 106;
	if (hasHintsOrLock) return 98;
	return 88;
}

/**
 * Pure topology fingerprint for caching Dagre layout:
 * Intentionally excludes summary, livePulse, latestText, and status text so
 * streaming agent updates trigger ZERO Dagre recomputes.
 */
export function computeTopologySignature(
	rawNodes: OpsNode[],
	rawEdges: OpsEdge[],
	rankdir: FlowRankDir,
	layoutSeed: number,
): string {
	const nodePart = rawNodes
		.map((n) => {
			const size = resolveNodeBoxSize(n);
			return `${n.id}:${size.kind}:${size.width}x${size.height}:${n.is_collapsed ?? 0}`;
		})
		.sort()
		.join("|");
	const edgePart = rawEdges
		.filter((e) => resolveEdgeKind(e) !== "message")
		.map((e) => `${e.source_id}->${e.target_id}`)
		.sort()
		.join("|");
	return `${rankdir}:${layoutSeed}:${nodePart}::${edgePart}`;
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
		nodesep: isVertical ? 32 : 34,
		// Wider LR rank gap keeps `消息 ×N` / intel capsules clear of neighbouring node borders/badges.
		ranksep: isVertical ? 92 : 124,
		marginx: isVertical ? 24 : 20,
		marginy: isVertical ? 24 : 20,
	});

	const visibleIds = new Set(rawNodes.map((n) => n.id));
	const sizeById = new Map<string, { width: number; height: number }>();
	for (const n of rawNodes) {
		const { width, height } = resolveNodeBoxSize(n);
		sizeById.set(n.id, { width, height });
		g.setNode(n.id, { width, height });
	}
	const validEdges = rawEdges.filter(
		(e) => visibleIds.has(e.source_id) && visibleIds.has(e.target_id),
	);
	// Feed only structural/causal edges into Dagre so reverse child→parent `message` edges never invert ranks.
	for (const e of validEdges) {
		if (resolveEdgeKind(e) === "message") continue;
		g.setEdge(e.source_id, e.target_id);
	}

	dagre.layout(g);

	const boxes: LayoutBox[] = rawNodes.map((n) => {
		const size = sizeById.get(n.id) ?? { width: NODE_WIDTH, height: 132 };
		const pos = g.node(n.id);
		return {
			id: n.id,
			x: (pos?.x ?? 0) - size.width / 2,
			y: (pos?.y ?? 0) - size.height / 2,
			width: size.width,
			height: size.height,
		};
	});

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
		// Reverse child->parent message edges are communication logs, not causal lineage;
		// walking them during downstream BFS leaks lineage focus back up to the parent and all siblings.
		if (resolveEdgeKind(edge) === "message") continue;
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

const ARTIFACT_CHAIN_RELATIONS = new Set(["captures", "proves", "discovers", "summarizes", "reports"]);

/**
 * Pure read-only view expansion: splices decisive solving steps (`◇ 01 -> ◇ 02 -> ...`)
 * directly between an expanded Agent orb and its final artifact plaques on the canvas.
 * Never mutates input nodes/edges or touches the database.
 */
export function injectExpandedDecisiveSteps(
	nodes: OpsNode[],
	edges: OpsEdge[],
	expandedStepAgentIds: string[] | Set<string>,
	stepsByAgentId: Record<string, DecisiveCanvasStepSpec[]>,
): { nodes: OpsNode[]; edges: OpsEdge[] } {
	const expanded = expandedStepAgentIds instanceof Set ? expandedStepAgentIds : new Set(expandedStepAgentIds);
	if (expanded.size === 0) return { nodes, edges };

	const outNodes: OpsNode[] = [...nodes];
	const existingIds = new Set(nodes.map((n) => n.id));
	const lastStepIdByAgent = new Map<string, string>();
	const injectedEdges: OpsEdge[] = [];

	for (const agent of nodes) {
		if (!expanded.has(agent.id)) continue;
		const steps = stepsByAgentId[agent.id];
		if (!Array.isArray(steps) || steps.length === 0) continue;

		let prevId = agent.id;
		for (const st of steps) {
			const vId = `vstep_${agent.id}_${st.stepIndex}`;
			if (!existingIds.has(vId)) {
				existingIds.add(vId);
				outNodes.push({
					id: vId,
					workspace_id: agent.workspace_id,
					session_id: agent.session_id,
					node_type: "step",
					subtype: st.kicker.toLowerCase(),
					label: st.title,
					summary: st.detail,
					body_md: "",
					severity: null,
					priority: "medium",
					status: st.isMilestone ? "confirmed" : "completed",
					scope_id: agent.scope_id,
					subagent_run_id: agent.subagent_run_id,
					meta_json: JSON.stringify({
						decisiveStep: true,
						stepIndex: st.stepIndex,
						kicker: st.kicker,
						parentAgentNodeId: agent.id,
						sourceStepIndex: st.sourceStepIndex,
						isMilestone: st.isMilestone,
					}),
					created_at: agent.created_at,
					updated_at: agent.updated_at,
				});
			}
			injectedEdges.push({
				id: `vedge_${prevId}_${vId}`,
				workspace_id: agent.workspace_id,
				source_id: prevId,
				target_id: vId,
				relation: "leads_to",
				label: "",
				meta_json: JSON.stringify({ edgeKind: "causal", decisiveStepEdge: true }),
				created_at: agent.created_at,
			});
			prevId = vId;
		}
		lastStepIdByAgent.set(agent.id, prevId);
	}

	if (lastStepIdByAgent.size === 0) return { nodes, edges };

	const nodeById = new Map(outNodes.map((n) => [n.id, n]));
	const outEdges: OpsEdge[] = edges.map((edge) => {
		const tailId = lastStepIdByAgent.get(edge.source_id);
		if (!tailId || !ARTIFACT_CHAIN_RELATIONS.has(edge.relation)) return edge;
		const dst = nodeById.get(edge.target_id);
		if (!dst || dst.node_type === "agent" || dst.node_type === "scope" || dst.node_type === "step") return edge;
		return { ...edge, source_id: tailId };
	});
	outEdges.push(...injectedEdges);
	return { nodes: outNodes, edges: outEdges };
}

export function buildFlowElements(
	rawNodes: OpsNode[],
	layout: FlowLayout,
	onToggleGroupCollapse?: (groupNodeId: string, collapsed: boolean) => void,
	extra?: {
		activeScopeId?: string | null;
		expandedScopeIds?: string[];
		onToggleExpandScope?: (scopeId: string) => void;
		onEnterScope?: (scopeId: string) => void;
		scopeStats?: Record<string, ScopeStatsSummary>;
		rankdir?: FlowRankDir;
		scopeChecklists?: Record<string, ScopeChecklistItem[]>;
		showMessageEdges?: boolean;
		expandedStepAgentIds?: string[];
		loadingStepAgentIds?: string[];
		stepCountByAgentId?: Record<string, number>;
		onToggleExpandSteps?: (agentNodeId: string) => void;
	},
): { nodes: Node[]; edges: Edge[] } {
	const expandedSet = new Set(extra?.expandedScopeIds ?? []);
	const expandedStepSet = new Set(extra?.expandedStepAgentIds ?? []);
	const loadingStepSet = new Set(extra?.loadingStepAgentIds ?? []);
	const flowRankdir: FlowRankDir = extra?.rankdir ?? "LR";
	const nodes: Node[] = rawNodes.map((n) => {
		const pos = layout.positions.get(n.id) ?? { x: 0, y: 0 };
		const size = resolveNodeBoxSize(n);
		const meta = readOpsNodeMeta(n);
		return {
			id: n.id,
			type: size.kind,
			position: pos,
			initialWidth: size.width,
			initialHeight: size.height,
			data: {
				raw: n,
				isSelected: false,
				rankdir: flowRankdir,
				...(onToggleGroupCollapse ? { onToggleGroupCollapse } : {}),
				...(size.kind === "scopeFolder"
					? {
							expanded: expandedSet.has(n.id),
							active: extra?.activeScopeId === n.id,
							checklist: extra?.scopeChecklists?.[n.id] ?? [],
							scopeStats: extra?.scopeStats?.[n.id] ?? {
								agents: 0,
								runningAgents: 0,
								waitingAgents: 0,
								failedAgents: 0,
								totalAgents: 0,
								facts: 0,
								flag: 0,
								vuln: 0,
								cred: 0,
								dead_end: 0,
								help: 0,
							},
							...(extra?.onToggleExpandScope ? { onToggleExpandScope: extra.onToggleExpandScope } : {}),
							...(extra?.onEnterScope ? { onEnterScope: extra.onEnterScope } : {}),
						}
					: {}),
				...(size.kind === "agentCircle"
					? {
							depth: meta.depth ?? null,
							role: meta.role ?? null,
							...(meta.livePulse ? { livePulse: meta.livePulse } : {}),
							stepsExpanded: expandedStepSet.has(n.id),
							stepsLoading: loadingStepSet.has(n.id),
							stepCount: extra?.stepCountByAgentId?.[n.id] ?? null,
							...(extra?.onToggleExpandSteps ? { onToggleExpandSteps: extra.onToggleExpandSteps } : {}),
						}
					: {}),
			},
		};
	});

	const edges: Edge[] = layout.validEdges.map((e) => {
		const meta = parseEdgeMeta(e);
		const edgeKind = resolveEdgeKind(e);
		return {
			id: e.id,
			source: e.source_id,
			target: e.target_id,
			type: "glow",
			label: edgeKind === "message" ? undefined : e.label || undefined,
			data: {
				relation: e.relation,
				edgeKind,
				count: typeof meta.count === "number" ? meta.count : meta.aggregatedCount ?? 1,
				lastPreview: typeof meta.lastPreview === "string" ? meta.lastPreview : "",
				messages: Array.isArray(meta.messages) ? meta.messages : [],
				note: typeof meta.note === "string" ? meta.note : "",
				...(meta.decisiveStepEdge === true ? { decisiveStepEdge: true } : {}),
				...(edgeKind === "message" ? { showAllMessages: Boolean(extra?.showMessageEdges) } : {}),
			},
			markerEnd: {
				type: MarkerType.ArrowClosed,
				width: 13,
				height: 13,
				color:
					edgeKind === "intel"
						? "var(--accent-starlight)"
						: edgeKind === "message"
							? "var(--accent-gold)"
							: "var(--canvas-edge)",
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
		const keep = new Set<OpsNodeType>(["scope", "asset", "report", "leader", "agent"]);
		visibleNodes = baseNodes.filter((n) => keep.has(n.node_type));
	} else if (opsViewMode === "campaign") {
		const keep = new Set<OpsNodeType>(["scope", "leader", "intent", "step", "finding", "report", "agent"]);
		visibleNodes = baseNodes.filter((n) => keep.has(n.node_type));
	} else if (opsViewMode === "reverse") {
		const keep = new Set<OpsNodeType>(["leader", "analysis", "group", "finding", "intent", "scope", "agent"]);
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
			if (n.node_type === "finding" || n.node_type === "scope" || n.node_type === "agent" || n.status === "confirmed") {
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
