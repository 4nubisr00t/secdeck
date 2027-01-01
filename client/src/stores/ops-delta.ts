import type {
	OpsEdge,
	OpsGraphSnapshot,
	OpsGraphStats,
	OpsNode,
	OpsScopeConfig,
	PentestPhase,
} from "../types";

export interface OpsGraphDeltaPatch {
	upsertNodes?: OpsNode[];
	removeNodeIds?: string[];
	upsertEdges?: OpsEdge[];
	removeEdgeIds?: string[];
	phase?: PentestPhase | string;
	scope?: Partial<OpsScopeConfig>;
}

function recomputeStats(nodes: OpsNode[]): OpsGraphStats {
	const assets = nodes.filter((n) => n.node_type === "asset");
	const intents = nodes.filter((n) => n.node_type === "intent");
	const steps = nodes.filter((n) => n.node_type === "step");
	const findings = nodes.filter((n) => n.node_type === "finding");
	const reports = nodes.filter((n) => n.node_type === "report");
	const groups = nodes.filter((n) => n.node_type === "group");

	const closedIntentStatuses = new Set([
		"completed",
		"confirmed",
		"verified_poc",
		"dropped",
		"dead_end",
		"false_positive",
		"disabled",
		"out_of_scope",
	]);
	const isConfirmedFinding = (f: OpsNode) =>
		f.status === "verified_poc" ||
		f.status === "confirmed" ||
		f.status === "verified" ||
		f.status === "submitted" ||
		f.status === "solved" ||
		f.human_verdict === "confirmed";
	const isRuledOutFinding = (f: OpsNode) =>
		f.status === "false_positive" || f.status === "dead_end" || f.human_verdict === "refuted";

	return {
		assetsTotal: assets.length,
		assetsCovered: assets.filter((a) => a.status === "covered" || a.status === "completed").length,
		intentsOpen: intents.filter(
			(i) => !closedIntentStatuses.has(i.status) && i.human_verdict !== "refuted" && i.human_verdict !== "waived",
		).length,
		stepsTotal: steps.length,
		findingsConfirmed: findings.filter(isConfirmedFinding).length,
		findingsHypothesis: findings.filter((f) => !isConfirmedFinding(f) && !isRuledOutFinding(f)).length,
		reportsTotal: reports.length,
		groupsTotal: groups.length,
		humanConfirmed: nodes.filter((n) => n.human_verdict === "confirmed").length,
	};
}

/**
 * Pure O(N) incremental delta patcher for `OpsGraphSnapshot`.
 * Allows single-node/edge WebSocket events to update the canvas
 * without serializing or replacing the entire workspace graph payload.
 */
export function applyOpsGraphDelta(
	current: OpsGraphSnapshot,
	patch: OpsGraphDeltaPatch,
): OpsGraphSnapshot {
	let nodes = current.nodes;
	if ((patch.removeNodeIds && patch.removeNodeIds.length > 0) || (patch.upsertNodes && patch.upsertNodes.length > 0)) {
		const removeSet = new Set(patch.removeNodeIds ?? []);
		const byId = new Map<string, OpsNode>();
		for (const n of current.nodes) {
			if (!removeSet.has(n.id)) byId.set(n.id, n);
		}
		for (const n of patch.upsertNodes ?? []) {
			byId.set(n.id, n);
		}
		nodes = Array.from(byId.values());
	}

	let edges = current.edges;
	if (
		(patch.removeNodeIds && patch.removeNodeIds.length > 0) ||
		(patch.removeEdgeIds && patch.removeEdgeIds.length > 0) ||
		(patch.upsertEdges && patch.upsertEdges.length > 0)
	) {
		const removedNodes = new Set(patch.removeNodeIds ?? []);
		const removedEdges = new Set(patch.removeEdgeIds ?? []);
		const byId = new Map<string, OpsEdge>();
		for (const e of current.edges) {
			if (removedEdges.has(e.id)) continue;
			if (removedNodes.has(e.source_id) || removedNodes.has(e.target_id)) continue;
			byId.set(e.id, e);
		}
		for (const e of patch.upsertEdges ?? []) {
			byId.set(e.id, e);
		}
		edges = Array.from(byId.values());
	}

	const scope: OpsScopeConfig = patch.scope
		? { ...current.scope, ...patch.scope }
		: current.scope;
	const currentPhase = (patch.phase as PentestPhase | undefined) ?? current.currentPhase;

	return {
		...current,
		scope,
		currentPhase,
		nodes,
		edges,
		stats: recomputeStats(nodes),
	};
}
