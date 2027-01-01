import * as crypto from "node:crypto";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import {
	type OpsNodeRow,
	type OpsEdgeRow,
	defaultScopeRootId,
	getOpsNodeById,
	getSubagentRunById,
	getWorkspaceById,
	getWorkspaceBoardRev,
	isDescendantScope,
	listBoardDeltaSince,
	listOpsBoardFacts,
	listOpsEdgesByWorkspace,
	updateOpsNodeRow,
	upsertOpsEdge,
	upsertOpsNode,
} from "./db.js";
import {
	getBoardFactFilePath,
	getScopedBoardFactFilePath,
	parseNodeMeta,
	readBoardFactMirror,
	syncBoardFactMirror,
	syncScopeMirror,
} from "./agent-tree/board-mirror.js";
import { parseNodeHumanHints } from "./graph-projection.js";
import type { OpsGraphManager } from "./ops-graph.js";

export type BoardFactKind =
	| "host"
	| "service"
	| "cred"
	| "vuln"
	| "loot"
	| "flag"
	| "dead_end"
	| "hypothesis"
	| "help";
export type BoardClosureState = "confirmed" | "ruled_out" | "open_proof_gap";
export type BoardFlagStatus = "recorded" | "submitted" | "rejected";
export type BoardEdgeKind = "causal" | "intel" | "message";
export type BoardFactVisibility = "scope" | "global";
export type BoardFactRelation = "discovers" | "leads_to" | "combines" | "refutes" | "unlocks" | "proves";

/** Resolves the caller's current battle-room scope (subagent run -> board_scope_id, root -> scope_root). */
export function resolveCallerScopeId(workspaceId: string, runId?: string | null): string {
	if (runId) {
		const run = getSubagentRunById(runId);
		if (run?.workspace_id === workspaceId && run.board_scope_id) return run.board_scope_id;
	}
	return defaultScopeRootId(workspaceId);
}

function scopeLinkIds(workspaceId: string, scopeId: string): Set<string> {
	const out = new Set<string>();
	const scopeNode = getOpsNodeById(scopeId);
	if (!scopeNode || scopeNode.workspace_id !== workspaceId) return out;
	const meta = parseNodeMeta(scopeNode);
	for (const key of ["handoffFactIds", "transferredFactIds"]) {
		const list = meta[key];
		if (Array.isArray(list)) {
			for (const id of list) if (typeof id === "string" && id) out.add(id);
		}
	}
	return out;
}

function extractFlagTokens(text: string): string[] {
	const tokens = new Set<string>();
	const compact = String(text || "").trim().toLowerCase();
	if (compact) tokens.add(compact);
	for (const m of String(text || "").matchAll(/[A-Za-z0-9_-]*\{[^{}\s]{2,}\}/g)) {
		const t = m[0].toLowerCase().trim();
		if (t.length >= 4) tokens.add(t);
	}
	return [...tokens];
}

function findExistingFlagFact(
	workspaceId: string,
	scopeId: string,
	title: string,
	description: string,
	sessionId?: string | null,
): OpsNodeRow | undefined {
	const wanted = extractFlagTokens(title);
	const wantedDesc = extractFlagTokens(description);
	const allWanted = [...new Set([...wanted, ...wantedDesc])];
	const titleNorm = title.trim().toLowerCase();
	for (const node of listOpsBoardFacts(workspaceId)) {
		if ((node.scope_id || defaultScopeRootId(workspaceId)) !== scopeId) continue;
		if (sessionId && node.session_id !== sessionId) continue;
		const meta = parseNodeMeta(node);
		if (meta.kind !== "flag") continue;
		if (node.label.trim().toLowerCase() === titleNorm) return node;
		const existingTokens = extractFlagTokens(`${node.label} ${node.summary || ""}`);
		if (allWanted.some((w) => w.length >= 4 && existingTokens.some((e) => e === w || e.includes(w) || w.includes(e)))) {
			return node;
		}
	}
	return undefined;
}

const BOARD_FACT_KINDS: BoardFactKind[] = [
	"host",
	"service",
	"cred",
	"vuln",
	"loot",
	"flag",
	"dead_end",
	"hypothesis",
	"help",
];
const LEGACY_FACT_KIND_MAP: Record<string, BoardFactKind> = {
	key: "loot",
	credential: "cred",
	password: "cred",
	offset: "loot",
	endpoint: "service",
	symbol: "loot",
	primitive: "loot",
	other: "loot",
	finding: "vuln",
	exploit: "vuln",
	vulnerability: "vuln",
	deadend: "dead_end",
};
const BOARD_CLOSURE_STATES: BoardClosureState[] = ["confirmed", "ruled_out", "open_proof_gap"];
const BOARD_FLAG_STATUSES: BoardFlagStatus[] = ["recorded", "submitted", "rejected"];

export function normalizeBoardFactKind(raw?: string | null): BoardFactKind {
	const clean = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
	if (BOARD_FACT_KINDS.includes(clean as BoardFactKind)) return clean as BoardFactKind;
	return LEGACY_FACT_KIND_MAP[clean] ?? "loot";
}

export function normalizeClosureState(raw: unknown, kind: BoardFactKind, verified?: boolean): BoardClosureState {
	const clean = String(raw || "").trim().toLowerCase();
	if (BOARD_CLOSURE_STATES.includes(clean as BoardClosureState)) return clean as BoardClosureState;
	if (kind === "dead_end") return "ruled_out";
	if (kind === "hypothesis" || kind === "help") return "open_proof_gap";
	if (verified === false) return "open_proof_gap";
	return "confirmed";
}

export function normalizeFlagStatus(raw: unknown): BoardFlagStatus {
	const clean = String(raw || "").trim().toLowerCase();
	return BOARD_FLAG_STATUSES.includes(clean as BoardFlagStatus) ? (clean as BoardFlagStatus) : "recorded";
}

export interface BoardFactCommitResult {
	nodeId: string;
	node: OpsNodeRow;
	edge?: ReturnType<typeof upsertOpsEdge>;
	edges?: OpsEdgeRow[];
	factPath: string;
	scopedFactPath?: string;
	boardRev: number;
	kind: BoardFactKind;
	closureState: BoardClosureState;
	flagStatus?: BoardFlagStatus;
}

export interface BoardFactCommitOptions {
	workspaceId: string;
	sessionId?: string | null;
	parentNodeId?: string | null;
	ownerLeaderId?: string | null;
	runId?: string | null;
	role?: string;
	kind: string;
	title: string;
	description?: string;
	/** Legacy abbreviated alias for description. */
	value?: string;
	doc?: string;
	tags?: string[];
	verified?: boolean;
	closureState?: string;
	flagStatus?: string;
	artifacts?: string[];
	opsGraph?: OpsGraphManager;
	broadcast?: (event: unknown) => void;
	/** Optional explicit caller Scope id (defaults to run.board_scope_id or workspace scope_root). */
	scopeId?: string | null;
	/** 1..N prerequisite Facts (single-chain causality or multi-parent DAG convergence). */
	derivedFrom?: string[];
	/** Optional causal relation label ("leads_to" | "combines" | "discovers" | "proves" | "refutes" | "unlocks"). */
	relation?: string;
	/** "scope" (default) stays inside the caller room; "global" is visible across sibling rooms. */
	visibility?: string;
}

function compactSingleLine(value: unknown, max = 800): string {
	return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function factNodeType(kind: BoardFactKind): string {
	if (kind === "host" || kind === "service") return "asset";
	if (kind === "vuln" || kind === "cred" || kind === "loot" || kind === "flag") return "finding";
	return "analysis";
}

function factRelation(kind: BoardFactKind): string {
	if (kind === "dead_end") return "rules_out";
	if (kind === "hypothesis") return "tests";
	if (kind === "help") return "requests_help";
	if (kind === "flag") return "captures";
	if (kind === "vuln") return "proves";
	if (kind === "cred") return "discovers";
	return "records";
}

/**
 * Single authoritative board-fact writer:
 * SQLite ops_nodes/ops_edges -> disk mirror (INDEX.md + facts/<nodeId>.md) -> ops_graph_delta broadcast.
 */
export function commitBoardFact(opts: BoardFactCommitOptions): BoardFactCommitResult {
	const ws = getWorkspaceById(opts.workspaceId);
	if (!ws) throw new Error(`Workspace not found: ${opts.workspaceId}`);
	const sessionId = typeof opts.sessionId === "string" && opts.sessionId.trim() ? opts.sessionId.trim() : null;
	const kind = normalizeBoardFactKind(opts.kind);
	const title = compactSingleLine(opts.title, 120) || `${kind} fact`;
	const description = compactSingleLine(opts.description ?? opts.value ?? opts.title, 800);
	const doc = typeof opts.doc === "string" ? opts.doc : "";
	const closureState = normalizeClosureState(opts.closureState, kind, opts.verified);
	const flagStatus = kind === "flag" ? normalizeFlagStatus(opts.flagStatus) : undefined;
	const visibility: BoardFactVisibility = opts.visibility === "global" ? "global" : "scope";
	const callerScopeId = opts.scopeId?.trim() || resolveCallerScopeId(opts.workspaceId, opts.runId);
	const nodeType = factNodeType(kind);
	const tags = Array.from(new Set((opts.tags ?? []).map((t) => compactSingleLine(t, 48)).filter(Boolean))).slice(0, 16);
	const seed = `${opts.workspaceId}:${sessionId || ""}:${opts.runId || opts.role || "root"}:${kind}:${title.toLowerCase()}`;
	const nodeId = makeBoardNodeId("fact", opts.workspaceId, seed);
	const existing = getOpsNodeById(nodeId);
	const effectiveStatus =
		closureState === "ruled_out" && kind === "dead_end" ? "dead_end" : closureState;
	const artifacts = (opts.artifacts ?? []).map((a) => String(a || "").trim()).filter(Boolean).slice(0, 24);
	opts.opsGraph?.ensureScopeNodes(opts.workspaceId);

	// ── Bug 4b fix: flag_status submitted/rejected writes back to the existing flag card in place ──
	if (kind === "flag" && (flagStatus === "submitted" || flagStatus === "rejected")) {
		const sameFlag = findExistingFlagFact(opts.workspaceId, callerScopeId, title, description, sessionId);
		if (sameFlag) {
			const prevMeta = parseNodeMeta(sameFlag);
			const nextMeta = {
				...prevMeta,
				fact: true,
				kind: "flag",
				flag_status: flagStatus,
				closure_state: closureState,
				...(visibility === "global" ? { visibility } : {}),
			};
			const updatedNode = upsertOpsNode({
				id: sameFlag.id,
				workspace_id: opts.workspaceId,
				session_id: sessionId ?? sameFlag.session_id ?? null,
				owner_leader_id: opts.ownerLeaderId ?? sameFlag.owner_leader_id ?? null,
				subagent_run_id: sameFlag.subagent_run_id ?? opts.runId ?? null,
				node_type: "finding",
				subtype: "flag",
				label: sameFlag.label,
				status: flagStatus,
				summary: description.length > 0 ? description : sameFlag.summary,
				body_md: doc || sameFlag.body_md,
				meta: nextMeta,
				scope_id: sameFlag.scope_id || callerScopeId,
			});
			const mirror = syncBoardFactMirror(opts.workspaceId, sameFlag.id);
			const factPath = mirror.factPath ?? getBoardFactFilePath(ws.root_dir, sameFlag.id);
			const scopedFactPath = getScopedBoardFactFilePath(ws.root_dir, updatedNode.scope_id || callerScopeId, sameFlag.id);
			const boardRev = getWorkspaceBoardRev(opts.workspaceId);
			if (opts.broadcast) {
				opts.broadcast({
					type: "ops_graph_delta",
					workspaceId: opts.workspaceId,
					patch: { upsertNodes: [updatedNode] },
					boardRev,
					source: "board_commit_fact_flag_writeback",
				});
				opts.broadcast({
					type: "board_fact_committed",
					workspaceId: opts.workspaceId,
					sessionId: sessionId ?? updatedNode.session_id ?? null,
					nodeId: sameFlag.id,
					kind,
					title: updatedNode.label,
					closureState,
					flagStatus,
					runId: opts.runId ?? null,
					boardRev,
				});
			}
			return {
				nodeId: sameFlag.id,
				node: updatedNode,
				factPath,
				scopedFactPath,
				boardRev,
				kind,
				closureState,
				flagStatus,
			};
		}
	}

	const derivedFrom = Array.from(new Set((opts.derivedFrom ?? []).map((id) => String(id || "").trim()).filter(Boolean)));
	const meta = {
		...parseNodeMeta(existing),
		fact: true,
		kind,
		title,
		description,
		closure_state: closureState,
		visibility,
		...(derivedFrom.length > 0 ? { derived_from: derivedFrom } : {}),
		...(opts.relation ? { relation: opts.relation } : {}),
		...(flagStatus ? { flag_status: flagStatus } : {}),
		tags,
		runId: opts.runId ?? opts.sessionId ?? null,
		role: opts.role || null,
		...(artifacts.length > 0 ? { artifacts } : {}),
	};
	const node = upsertOpsNode({
		id: nodeId,
		workspace_id: opts.workspaceId,
		session_id: sessionId ?? existing?.session_id ?? null,
		owner_leader_id: opts.ownerLeaderId ?? existing?.owner_leader_id ?? null,
		subagent_run_id: opts.runId ?? existing?.subagent_run_id ?? null,
		node_type: nodeType,
		subtype: kind,
		label: title,
		status: effectiveStatus,
		summary: description,
		body_md: doc,
		meta,
		scope_id: existing?.scope_id || callerScopeId,
		domain_payload_json: JSON.stringify({
			extracted_data: { description, ...(artifacts.length ? { artifacts } : {}) },
			...(artifacts[0] ? { source_ref: artifacts[0] } : {}),
			doc_excerpt: doc.slice(0, 240),
		}),
	});

	// ── Strict 3-kind edges (causal / intel): explicit derived_from DAG or the caller's own Agent circle /
	// current scope node. Never auto-chain to a previous unrelated Fact. ──
	const writtenEdges: OpsEdgeRow[] = [];
	const linkIds = scopeLinkIds(opts.workspaceId, callerScopeId);
	const validSources: OpsNodeRow[] = [];
	for (const srcId of derivedFrom) {
		if (srcId === nodeId) continue;
		const src = getOpsNodeById(srcId);
		if (!src || src.workspace_id !== opts.workspaceId) continue;
		if (sessionId && src.session_id !== sessionId) continue;
		const srcScope = src.scope_id || defaultScopeRootId(opts.workspaceId);
		const srcMeta = parseNodeMeta(src);
		const visible = srcScope === callerScopeId || linkIds.has(src.id) || srcMeta.visibility === "global";
		if (visible) validSources.push(src);
	}
	if (validSources.length > 0) {
		const relation =
			opts.relation || (validSources.length > 1 ? "combines" : "leads_to");
		for (const src of validSources) {
			const causal = upsertOpsEdge({
				workspace_id: opts.workspaceId,
				source_id: src.id,
				target_id: nodeId,
				relation,
				label: kind,
				meta: { edgeKind: "causal", relation, fact_kind: kind },
			});
			if (causal) writtenEdges.push(causal);
			const srcAuthor = src.subagent_run_id || null;
			if ((srcAuthor || null) !== (opts.runId || null)) {
				const intel = upsertOpsEdge({
					workspace_id: opts.workspaceId,
					source_id: src.id,
					target_id: nodeId,
					relation: "adopts_intel",
					label: "采纳情报",
					meta: { edgeKind: "intel", relation: "adopts_intel", sourceRunId: srcAuthor, adoptedByRunId: opts.runId ?? null },
				});
				if (intel) writtenEdges.push(intel);
			}
		}
	} else if (derivedFrom.length === 0) {
		let anchorId = "";
		if (opts.runId) {
			const run = getSubagentRunById(opts.runId);
			const runInSession = Boolean(run && (!sessionId || run.parent_session_id === sessionId));
			const branch = runInSession && run?.branch_node_id ? getOpsNodeById(run.branch_node_id) : undefined;
			const branchInSession =
				!sessionId ||
				!branch?.session_id ||
				branch.session_id === sessionId;
			if (
				branch &&
				branch.workspace_id === opts.workspaceId &&
				branch.id !== nodeId &&
				branch.node_type === "agent" &&
				branchInSession
			) {
				anchorId = branch.id;
			}
		}
		if (!anchorId && !opts.runId && sessionId) {
			// Root-authored fact (no runId, written in scope_root): prefer the visible session ● Root circle
			// when it exists, so the causal edge anchors on root_agent_<sessionId> instead of the hidden scope_root.
			const rootAgentId = `root_agent_${sessionId}`;
			const rootAgent = getOpsNodeById(rootAgentId);
			if (
				rootAgent &&
				rootAgent.workspace_id === opts.workspaceId &&
				rootAgent.id !== nodeId &&
				rootAgent.node_type === "agent" &&
				(!rootAgent.session_id || rootAgent.session_id === sessionId)
			) {
				anchorId = rootAgent.id;
			}
		}
		if (!anchorId) {
			const scopeAnchor = getOpsNodeById(callerScopeId);
			const scopeInSession =
				!sessionId ||
				!scopeAnchor?.session_id ||
				scopeAnchor.session_id === sessionId;
			if (
				scopeAnchor &&
				scopeAnchor.workspace_id === opts.workspaceId &&
				scopeAnchor.id !== nodeId &&
				scopeAnchor.node_type === "scope" &&
				scopeInSession
			) {
				anchorId = scopeAnchor.id;
			}
		}
		if (anchorId) {
			const edge = upsertOpsEdge({
				workspace_id: opts.workspaceId,
				source_id: anchorId,
				target_id: nodeId,
				relation: factRelation(kind),
				label: kind,
				meta: { edgeKind: "causal", relation: factRelation(kind), fact_kind: kind },
			});
			if (edge) writtenEdges.push(edge);
		}
	}

	const mirror = syncBoardFactMirror(opts.workspaceId, nodeId);
	const factPath = mirror.factPath ?? getBoardFactFilePath(ws.root_dir, nodeId);
	const scopedFactPath = getScopedBoardFactFilePath(ws.root_dir, node.scope_id || callerScopeId, nodeId);
	const boardRev = getWorkspaceBoardRev(opts.workspaceId);
	if (opts.broadcast) {
		// 1ms fan-out: compact delta first (canvas updates at 0 LLM cost), then a domain signal for Root observers.
		opts.broadcast({
			type: "ops_graph_delta",
			workspaceId: opts.workspaceId,
			patch: {
				upsertNodes: [node],
				...(writtenEdges.length > 0 ? { upsertEdges: writtenEdges } : {}),
			},
			boardRev,
			source: "board_commit_fact",
		});
		opts.broadcast({
			type: "board_fact_committed",
			workspaceId: opts.workspaceId,
			sessionId: sessionId ?? node.session_id ?? null,
			nodeId,
			kind,
			title,
			closureState,
			...(flagStatus ? { flagStatus } : {}),
			runId: opts.runId ?? null,
			boardRev,
		});
	}
	return {
		nodeId,
		node,
		edge: writtenEdges[0],
		edges: writtenEdges,
		factPath,
		scopedFactPath,
		boardRev,
		kind,
		closureState,
		flagStatus,
	};
}

export interface BoardRecallOptions {
	/** Caller's own battle-room Scope id (defaults to workspace scope_root). */
	callerScopeId?: string | null;
	/** Explicit target scope to inspect downward (must be caller scope or a descendant). */
	scopeId?: string | null;
	/** When present, only facts belonging to this session are returned. */
	sessionId?: string | null;
}

export function resolveRecallScope(
	workspaceId: string,
	callerScopeId: string,
	requestedScopeId?: string | null,
): { ok: true; scopeId: string; inspected: boolean } | { ok: false; error: string } {
	const caller = callerScopeId || defaultScopeRootId(workspaceId);
	const requested = String(requestedScopeId || "").trim();
	if (!requested) return { ok: true, scopeId: caller, inspected: false };
	if (requested === caller || isDescendantScope(workspaceId, caller, requested)) {
		return { ok: true, scopeId: requested, inspected: true };
	}
	return {
		ok: false,
		error: `越权查阅被拒：Scope ${requested} 既不是当前 Scope ${caller} 也不是其后代子房间（同级兄弟 Scope 零泄露）。`,
	};
}

function visibleRecallScopeFilter(
	workspaceId: string,
	callerScopeId: string,
	targetScopeId: string | null,
	sessionId: string | null,
): (node: OpsNodeRow, meta: Record<string, unknown>) => boolean {
	if (targetScopeId) {
		return (node) =>
			(!sessionId || node.session_id === sessionId) &&
			(node.scope_id || defaultScopeRootId(workspaceId)) === targetScopeId;
	}
	const links = scopeLinkIds(workspaceId, callerScopeId);
	return (node, meta) => {
		if (sessionId && node.session_id !== sessionId) return false;
		const scope = node.scope_id || defaultScopeRootId(workspaceId);
		return scope === callerScopeId || links.has(node.id) || meta.visibility === "global";
	};
}

/**
 * Pull/push-separated recall:
 * - default: caller's own scope + handoff/transferred + global facts (sibling scope 0 leakage);
 * - explicit `scopeId`: validated downward inspection of the target scope (empty query lists ALL facts).
 */
export function recallBoardFacts(
	workspaceId: string,
	query: string,
	limit = 6,
	opts?: BoardRecallOptions,
): OpsNodeRow[] {
	const callerScopeId = opts?.callerScopeId || defaultScopeRootId(workspaceId);
	const requested = String(opts?.scopeId || "").trim();
	let targetScopeId: string | null = null;
	if (requested) {
		const resolved = resolveRecallScope(workspaceId, callerScopeId, requested);
		if (!resolved.ok) return [];
		targetScopeId = resolved.scopeId;
	}
	const needle = compactSingleLine(query, 200).toLowerCase();
	const tokens = needle ? Array.from(new Set(needle.split(/\s+/).filter((t) => t.length > 0))) : [];
	const sessionId =
		typeof opts?.sessionId === "string" && opts.sessionId.trim() ? opts.sessionId.trim() : null;
	const allow = visibleRecallScopeFilter(workspaceId, callerScopeId, targetScopeId, sessionId);
	const scored: Array<{ node: OpsNodeRow; score: number }> = [];
	for (const node of listOpsBoardFacts(workspaceId)) {
		const meta = parseNodeMeta(node);
		if (!allow(node, meta)) continue;
		if (!needle) {
			scored.push({ node, score: 0 });
			continue;
		}
		const title = node.label.toLowerCase();
		const desc = (node.summary || String(meta.description || "")).toLowerCase();
		const tags = (Array.isArray(meta.tags) ? meta.tags.join(" ") : String(meta.tags || "")).toLowerCase();
		let score = 0;
		if (title.includes(needle)) score += 40;
		if (desc.includes(needle)) score += 22;
		if (tags.includes(needle)) score += 28;
		for (const tok of tokens) {
			if (title.includes(tok)) score += 10;
			if (desc.includes(tok)) score += 6;
			if (tags.includes(tok)) score += 8;
		}
		if (score > 0) scored.push({ node, score });
	}
	scored.sort((a, b) => b.score - a.score || b.node.updated_at - a.node.updated_at);
	const max = targetScopeId && !needle ? 40 : 20;
	return scored.slice(0, Math.max(1, Math.min(max, Math.floor(limit)))).map((s) => s.node);
}

function renderRecallLine(workspaceId: string, node: OpsNodeRow): string {
	const m = parseNodeMeta(node);
	const scope = node.scope_id || defaultScopeRootId(workspaceId);
	const flag = m.flag_status ? ` flag=${m.flag_status}` : "";
	return `- ${node.id} [${m.kind || node.subtype}/${m.closure_state || node.status}${flag}] ${node.label}: ${node.summary} | scope=${scope} | md=.secdeck/board/facts/${node.id}.md`;
}

export function readBoardFactDoc(nodeId: string): { node: OpsNodeRow; doc: string; mirrorPath?: string } | null {
	const node = getOpsNodeById(nodeId);
	if (!node) return null;
	const ws = getWorkspaceById(node.workspace_id);
	const mirrorPath = ws ? getBoardFactFilePath(ws.root_dir, node.id) : undefined;
	let doc = node.body_md || "";
	if (!doc && ws) {
		const disk = readBoardFactMirror(ws.root_dir, node.id);
		if (disk) doc = disk;
	}
	return { node, doc, ...(mirrorPath ? { mirrorPath } : {}) };
}

function makeBoardNodeId(prefix: string, workspaceId: string, seed: string): string {
	return `${prefix}_${crypto
		.createHash("sha1")
		.update(`${workspaceId}:${seed.toLowerCase()}`)
		.digest("hex")
		.slice(0, 12)}`;
}

/**
 * Builds a minimal KV-Cache-safe `<board_delta>` containing ONLY changes since `sinceRev`,
 * intended to be appended to the tail `toolResult` of an active session without mutating
 * the static system prompt or historical user messages.
 */
export function buildBoardDeltaPrompt(
	workspaceId: string,
	sinceRev: number,
	opts?: {
		sessionId?: string | null;
		excludeRunId?: string | null;
		runId?: string | null;
		/** Caller's battle-room scope (defaults to run.board_scope_id or scope_root). */
		scopeId?: string | null;
		maxChars?: number;
	},
): { latestRev: number; text: string } {
	const sessionId =
		typeof opts?.sessionId === "string" && opts.sessionId.trim() ? opts.sessionId.trim() : null;
	const deltaRaw = listBoardDeltaSince(workspaceId, sinceRev, sessionId ? { sessionId } : undefined);
	const delta = sessionId
		? { ...deltaRaw, nodes: deltaRaw.nodes.filter((node) => node.session_id === sessionId) }
		: deltaRaw;
	if (delta.latestRev <= sinceRev) {
		return { latestRev: delta.latestRev, text: "" };
	}
	// Selective scope projection: never leak sibling-room facts through the tail <board_delta>.
	const callerScopeId =
		opts?.scopeId?.trim() || resolveCallerScopeId(workspaceId, opts?.runId ?? opts?.excludeRunId ?? null);
	const linkIds = scopeLinkIds(workspaceId, callerScopeId);
	const scopedDeltaNodes = delta.nodes.filter((n) => {
		const scope = n.scope_id || defaultScopeRootId(workspaceId);
		if (scope === callerScopeId) return true;
		if (linkIds.has(n.id)) return true;
		return parseNodeMeta(n).visibility === "global";
	});

	const lines: string[] = [];
	for (const n of scopedDeltaNodes.slice(0, 8)) {
		if (n.claimed_by_run_id && n.claimed_by_run_id !== opts?.excludeRunId) {
			lines.push(`- [INTENT LOCKED] ${n.label} (${n.id}) 已由 ${n.claimed_by_role || "worker"} 认领，勿撞车`);
		} else if (n.status === "dead_end" || n.status === "false_positive" || n.human_verdict === "refuted") {
			lines.push(`- [DEAD_END] ${n.label} (${n.id}): ${n.summary || "已证伪"}`);
		} else if (n.node_type === "finding" && (n.status === "confirmed" || n.status === "verified_poc")) {
			lines.push(`- [VERIFIED FINDING] ${n.label} (${n.id}): ${n.summary.slice(0, 120)}`);
		}
		const hints = parseNodeHumanHints(n.human_hints_json).filter((h) => h.active);
		if (hints.length > 0) {
			const latestHint = hints[hints.length - 1];
			lines.push(`- [HUMAN HINT @ ${n.label} (${n.id})]: ${latestHint.text}`);
		}
	}

	if (lines.length === 0) {
		return { latestRev: delta.latestRev, text: "" };
	}

	const maxChars = opts?.maxChars ?? 1200;
	let text = [`<board_delta from="${sinceRev}" to="${delta.latestRev}">`, ...lines, "</board_delta>"].join("\n");
	if (text.length > maxChars) {
		text = `${text.slice(0, maxChars - 28)}\n...[truncated]\n</board_delta>`;
	}
	return { latestRev: delta.latestRev, text };
}

export interface HintChainRouteDecision {
	routeType: "owning_leader" | "main_session" | "planner_root";
	nodeId: string;
	nodeLabel: string;
	ownerLeaderId: string | null;
	activeWorkerRunId: string | null;
	activeWorkerRole: string | null;
	boardRev: number;
	envelopeMessage: string;
}

/**
 * Deterministic (<5ms, 0 LLM tokens) Chain-of-Command Hint Router:
 * Resolves a canvas node's owning Leader & active Worker by walking `owner_leader_id`
 * and parent edges so human Hints and Deep-Dive requests never bypass the command chain.
 */
export function resolveCanvasHintCommandChain(
	workspaceId: string,
	nodeId: string,
	hintText: string,
	action: "hint" | "deep_dive" | "verdict" = "hint",
): HintChainRouteDecision | null {
	const node = getOpsNodeById(nodeId);
	if (!node || node.workspace_id !== workspaceId) return null;

	const edges = listOpsEdgesByWorkspace(workspaceId);
	const incoming = new Map<string, string[]>();
	for (const e of edges) {
		const list = incoming.get(e.target_id) ?? [];
		list.push(e.source_id);
		incoming.set(e.target_id, list);
	}

	let ownerLeaderId: string | null = node.owner_leader_id || null;
	if (!ownerLeaderId) {
		const visited = new Set<string>([node.id]);
		const queue = [...(incoming.get(node.id) ?? [])];
		while (queue.length > 0 && !ownerLeaderId) {
			const pid = queue.shift()!;
			if (visited.has(pid)) continue;
			visited.add(pid);
			const pNode = getOpsNodeById(pid);
			if (!pNode) continue;
			if (pNode.owner_leader_id) {
				ownerLeaderId = pNode.owner_leader_id;
				break;
			}
			if (pNode.subtype === "leader" || pNode.node_type === "leader") {
				ownerLeaderId = pNode.subagent_run_id || pNode.id;
				break;
			}
			for (const grand of incoming.get(pid) ?? []) {
				if (!visited.has(grand)) queue.push(grand);
			}
		}
	}

	const activeWorkerRunId = node.claimed_by_run_id || node.subagent_run_id || null;
	const activeWorkerRole = node.claimed_by_role || null;
	const boardRev = getWorkspaceBoardRev(workspaceId);

	const routeType: HintChainRouteDecision["routeType"] =
		node.node_type === "scope"
			? "planner_root"
			: ownerLeaderId && ownerLeaderId !== activeWorkerRunId
				? "owning_leader"
				: "main_session";

	const actionTitle =
		action === "deep_dive"
			? "画布深挖/拆分支指令"
			: action === "verdict"
				? "画布人工裁决"
				: "画布人工 Hint";

	const workerLine = activeWorkerRunId
		? `- 关联运行中 Worker: \`${activeWorkerRunId}\`${activeWorkerRole ? ` (${activeWorkerRole})` : ""}`
		: "- 当前无锁定运行中 Worker";

	const guidance =
		action === "deep_dive"
			? "请以指挥官视角评估此节点成果，决定拆出 1~2 个子分支并派新 Worker 深挖（必要时上报跨方向新 Leader），不要把脏活堆回主上下文。"
			: activeWorkerRunId
				? "请先由你评估该指令：若属战术微调，请用 `send_message` 转发给该 Worker；若需改方向或止损，请 `interrupt_agent` 中止其当前轮次或拆新分支。"
				: "请优先响应此画布指令，并同步推进对应分支。";

	const envelopeMessage = [
		`[${actionTitle} | 经 Planner 路由 → ${routeType} | board_rev=${boardRev}]`,
		`- 目标节点: ${node.label} (\`${node.id}\`, type=${node.node_type}, status=${node.status})`,
		workerLine,
		`- 指令内容: ${hintText}`,
		`- 调度要求: ${guidance}`,
	].join("\n");

	return {
		routeType,
		nodeId: node.id,
		nodeLabel: node.label,
		ownerLeaderId,
		activeWorkerRunId,
		activeWorkerRole,
		boardRev,
		envelopeMessage,
	};
}

/**
 * Ultra-compact 6-field Board commit tool so Workers and Leaders can publish verified Facts
 * or Dead-Ends mid-run (triggering immediate `<board_delta>` sync to siblings within 1 turn)
 * without re-introducing bloated 25-parameter canvas schemas.
 */
export function createBoardCommitTool(opts: {
	workspaceId: string;
	sessionId?: string | null;
	ownerLeaderId?: string | null;
	parentNodeId?: string | null;
	runId?: string | null;
	role?: string;
	opsGraph: OpsGraphManager;
	broadcast?: (event: unknown) => void;
}): ToolDefinition {
	return defineTool({
		name: "board_commit_fact",
		label: "同步关键发现到共享 Board",
		description:
			"将已验证事实写入共享黑板三层文档：title 上画布、description 注入摘要、可选 doc 保存精确命令/回包/产物路径（不默认预注入）。同步落 SQLite 与 .secdeck/board/facts/<id>.md，并广播 ops_graph_delta。",
		parameters: Type.Object({
			kind: Type.String({
				description: "host | service | cred | vuln | loot | flag | dead_end | hypothesis | help",
			}),
			title: Type.String({ description: "2~10 字短标题，上画布节点卡片。" }),
			description: Type.Optional(Type.String({ description: "1 句话关键证据摘要（≤4000 字符快照的默认信息来源）。" })),
			value: Type.Optional(Type.String({ description: "旧版参数别名；与 description 等价。" })),
			doc: Type.Optional(Type.String({ description: "可选完整 Markdown：精确命令、回包、artifact 路径；按需 board_doc 读取。" })),
			closure_state: Type.Optional(
				Type.String({ description: "confirmed | ruled_out | open_proof_gap（默认按 kind/verified 推断）" }),
			),
			flag_status: Type.Optional(Type.String({ description: "仅 flag：recorded | submitted | rejected" })),
			tags: Type.Optional(Type.Array(Type.String(), { description: "可选检索标签。" })),
			artifacts: Type.Optional(Type.Array(Type.String(), { description: "可选产物文件路径列表。" })),
			evidence_ref: Type.Optional(
				Type.String({ description: "Artifact file path, command, or file:line reference." }),
			),
			verified: Type.Optional(Type.Boolean({ description: "True if verified by real execution (default true)." })),
			parent_node_id: Type.Optional(Type.String({ description: "Optional parent Board node ID." })),
			derived_from: Type.Optional(
				Type.Array(Type.String(), { description: "1~N 前置 Fact ID：单链因果或多线索汇合 DAG；跨节点采纳自动记 intel 边。" }),
			),
			relation: Type.Optional(
				Type.String({ description: "causal 关系：discovers | leads_to | combines | refutes | unlocks | proves" }),
			),
			visibility: Type.Optional(
				Type.String({ description: "scope（默认，仅当前作战室可见）| global（跨房共享情报）" }),
			),
		}),
		async execute(_id, params) {
			const description = params.description ?? params.value ?? params.title;
			const doc =
				params.doc ??
				(params.evidence_ref ? `- evidence_ref: \`${params.evidence_ref}\`` : undefined);
			const res = commitBoardFact({
				workspaceId: opts.workspaceId,
				sessionId: opts.sessionId,
				parentNodeId: params.parent_node_id?.trim() || opts.parentNodeId,
				ownerLeaderId: opts.ownerLeaderId ?? null,
				runId: opts.runId ?? null,
				role: opts.role || "worker",
				kind: params.kind,
				title: params.title,
				description,
				doc,
				tags: params.tags,
				artifacts: params.artifacts,
				verified: params.verified,
				closureState: params.closure_state,
				flagStatus: params.flag_status,
				derivedFrom: params.derived_from,
				relation: params.relation,
				visibility: params.visibility,
				opsGraph: opts.opsGraph,
				broadcast: opts.broadcast,
			});
			return {
				content: [
					{
						type: "text",
						text: `已双落盘共享 Board (rev=${res.boardRev})：${res.nodeId} [${res.kind}/${res.closureState}${res.flagStatus ? `/${res.flagStatus}` : ""}] ${params.title} → ${res.factPath}`,
					},
				],
				details: {
					ok: true,
					nodeId: res.nodeId,
					boardRev: res.boardRev,
					factPath: res.factPath,
					scopedFactPath: res.scopedFactPath,
					kind: res.kind,
					closureState: res.closureState,
					flagStatus: res.flagStatus,
					isDeadEnd: res.kind === "dead_end",
					node: res.node,
					edgeCount: res.edges?.length ?? 0,
				},
			};
		},
	}) as unknown as ToolDefinition;
}

function resolveBoardToolWorkspace(opts: { workspaceId: string } | string): string {
	return typeof opts === "string" ? opts : opts.workspaceId;
}

/**
 * Deterministic keyword/substring retrieval over title/description/tags — zero LLM cost.
 * Default searches only the caller's own scope; passing scope_id pierces descendants for inspection.
 */
export function createBoardRecallTool(
	opts: { workspaceId: string; runId?: string | null; sessionId?: string | null } | string,
): ToolDefinition {
	const workspaceId = resolveBoardToolWorkspace(opts);
	const runId = typeof opts === "string" ? null : (opts.runId ?? null);
	const explicitSessionId = typeof opts === "string" ? null : (opts.sessionId ?? null);
	return defineTool({
		name: "board_recall",
		label: "检索共享 Board",
		description:
			"确定性检索共享黑板 Facts：默认仅查当前 Scope + handoff/transferred/global（同级兄弟 Scope 0 泄露）；显式 scope_id 可向下穿透巡视后代子房间（query 留空即列出该房间全部 Fact 含 dead_end）。完整 doc 用 board_doc(node_id)。",
		parameters: Type.Object({
			query: Type.Optional(Type.String({ description: "关键词或子串（中文/英文均可；留空列出目标 Scope 全部 Facts）" })),
			scope_id: Type.Optional(Type.String({ description: "可选：向下巡视的子 Scope ID（须为当前 Scope 或其后代）" })),
			limit: Type.Optional(Type.Number({ description: "最多返回条数（默认 6，最大 20）" })),
		}),
		async execute(_id, params): Promise<any> {
			const callerScopeId = resolveCallerScopeId(workspaceId, runId);
			const requested = params.scope_id?.trim() || null;
			const resolved = resolveRecallScope(workspaceId, callerScopeId, requested);
			if (!resolved.ok) {
				return {
					content: [{ type: "text", text: resolved.error }],
					details: { ok: false, ids: [], count: 0, error: resolved.error, callerScopeId },
					isError: true,
				};
			}
			const emptyQuery = !String(params.query ?? "").trim();
			const sessionId =
				typeof explicitSessionId === "string" && explicitSessionId.trim()
					? explicitSessionId.trim()
					: runId
						? getSubagentRunById(runId)?.parent_session_id ?? null
						: null;
			const hits = recallBoardFacts(workspaceId, params.query ?? "", params.limit ?? (requested || emptyQuery ? 20 : 6), {
				callerScopeId,
				scopeId: requested,
				sessionId,
			});
			const lines = hits.map((n) => renderRecallLine(workspaceId, n));
			const header = requested
				? `Scope ${resolved.scopeId} Facts (${hits.length})：`
				: "";
			return {
				content: [{ type: "text", text: hits.length > 0 ? [header, ...lines].filter(Boolean).join("\n") : "未命中共享 Board Facts。" }],
				details: {
					ok: true,
					ids: hits.map((n) => n.id),
					count: hits.length,
					scopeId: resolved.scopeId,
					callerScopeId,
					inspected: resolved.inspected,
				},
			};
		},
	}) as unknown as ToolDefinition;
}

export function createBoardDocTool(opts?: { workspaceId?: string; sessionId?: string | null } | string): ToolDefinition {
	const workspaceId = typeof opts === "string" ? opts : opts?.workspaceId;
	const sessionId = typeof opts === "string" ? null : opts?.sessionId ?? null;
	return defineTool({
		name: "board_doc",
		label: "读取 Fact 完整文档",
		description: "按节点 ID 读取共享黑板 Fact 的完整 doc Markdown（与直接 read .secdeck/board/facts/<id>.md 等价）。",
		parameters: Type.Object({
			node_id: Type.String({ description: "board_recall 或画布返回的节点 ID" }),
		}),
		async execute(_id, params): Promise<any> {
			const res = readBoardFactDoc(params.node_id);
			if (
				!res ||
				(workspaceId && res.node.workspace_id !== workspaceId) ||
				(sessionId && res.node.session_id && res.node.session_id !== sessionId)
			) {
				return {
					content: [{ type: "text", text: `Board node not found: ${params.node_id}` }],
					details: { ok: false, nodeId: params.node_id },
					isError: true,
				};
			}
			const meta = parseNodeMeta(res.node);
			return {
				content: [
					{
						type: "text",
						text: `# ${res.node.label}\nkind=${meta.kind || res.node.subtype} closure=${meta.closure_state || res.node.status}\n${res.doc || "_(no doc)_"}`,
					},
				],
				details: { ok: true, nodeId: res.node.id, doc: res.doc, mirrorPath: res.mirrorPath, node: res.node },
			};
		},
	}) as unknown as ToolDefinition;
}

/**
 * Core primitive `board_transfer_intel(fact_id, target_scope_id, note?)`:
 * pushes one Fact from the caller's scope/subtree into a descendant scope's transferredFactIds and
 * draws one cyan `intel` edge (source fact -> target scope folder).
 */
export function createBoardTransferIntelTool(opts: {
	workspaceId: string;
	runId?: string | null;
	sessionId?: string | null;
	opsGraph?: OpsGraphManager;
	broadcast?: (event: unknown) => void;
}): ToolDefinition {
	const workspaceId = opts.workspaceId;
	const sessionId = typeof opts.sessionId === "string" && opts.sessionId.trim() ? opts.sessionId.trim() : null;
	return defineTool({
		name: "board_transfer_intel",
		label: "跨房投递情报",
		description:
			"把当前 Scope（或其后代）中的一条 Fact 精准投递给后代子 Scope：追加到目标 Scope 的 transferredFactIds 并画一条 intel 青色虚线，同步刷新磁盘镜像与 ops_graph_delta。用于父节点把某房间线索交给另一子房间。",
		parameters: Type.Object({
			fact_id: Type.String({ description: "要投递的 Fact 节点 ID（须在当前 Scope 或其后代内）" }),
			target_scope_id: Type.String({ description: "目标子 Scope ID（须为当前 Scope 或其后代）" }),
			note: Type.Optional(Type.String({ description: "可选情报摘要便签，随 intel 边展示。" })),
		}),
		async execute(_id, params): Promise<any> {
			const callerScopeId = resolveCallerScopeId(workspaceId, opts.runId ?? null);
			const fact = getOpsNodeById(String(params.fact_id || "").trim());
			if (!fact || fact.workspace_id !== workspaceId) {
				const msg = `Fact not found: ${params.fact_id}`;
				return { content: [{ type: "text", text: msg }], details: { ok: false, error: msg }, isError: true };
			}
			if (sessionId && fact.session_id && fact.session_id !== sessionId) {
				const msg = `Fact ${fact.id} 属于其他会话，当前会话不可投递。`;
				return { content: [{ type: "text", text: msg }], details: { ok: false, error: msg }, isError: true };
			}
			const factMeta = parseNodeMeta(fact);
			if (factMeta.fact !== true) {
				const msg = `Node ${fact.id} 不是 Fact 方框，无法投递情报。`;
				return { content: [{ type: "text", text: msg }], details: { ok: false, error: msg }, isError: true };
			}
			const factScope = fact.scope_id || defaultScopeRootId(workspaceId);
			const readable =
				factScope === callerScopeId ||
				isDescendantScope(workspaceId, callerScopeId, factScope) ||
				scopeLinkIds(workspaceId, callerScopeId).has(fact.id) ||
				factMeta.visibility === "global";
			if (!readable) {
				const msg = `越权读取被拒：Fact ${fact.id} 属于 Scope ${factScope}，不在当前 Scope ${callerScopeId} 或其子树内。`;
				return { content: [{ type: "text", text: msg }], details: { ok: false, error: msg, callerScopeId, factScope }, isError: true };
			}
			const targetId = String(params.target_scope_id || "").trim();
			const target = targetId ? getOpsNodeById(targetId) : undefined;
			if (!target || target.workspace_id !== workspaceId || target.node_type !== "scope") {
				const msg = `Target scope not found: ${targetId}`;
				return { content: [{ type: "text", text: msg }], details: { ok: false, error: msg }, isError: true };
			}
			if (sessionId && target.session_id && target.session_id !== sessionId) {
				const msg = `Target scope ${target.id} 属于其他会话，当前会话不可投递。`;
				return { content: [{ type: "text", text: msg }], details: { ok: false, error: msg }, isError: true };
			}
			const deliverable = target.id === callerScopeId || isDescendantScope(workspaceId, callerScopeId, target.id);
			if (!deliverable) {
				const msg = `越权投递被拒：只能向当前 Scope ${callerScopeId} 或其子 Scope 投递，目标 ${target.id} 不在其下。`;
				return { content: [{ type: "text", text: msg }], details: { ok: false, error: msg, callerScopeId, targetScopeId: target.id }, isError: true };
			}
			const targetMeta = parseNodeMeta(target);
			const prevTransferred = Array.isArray(targetMeta.transferredFactIds)
				? (targetMeta.transferredFactIds as unknown[]).map(String)
				: [];
			const nextTransferred = Array.from(new Set([...prevTransferred, fact.id]));
			const updatedScope = upsertOpsNode({
				id: target.id,
				workspace_id: workspaceId,
				node_type: "scope",
				subtype: target.subtype,
				label: target.label,
				status: target.status,
				summary: target.summary,
				body_md: target.body_md,
				meta: { ...targetMeta, transferredFactIds: nextTransferred },
				scope_id: target.scope_id || defaultScopeRootId(workspaceId),
				parent_scope_id: target.parent_scope_id ?? null,
			});
			const note = compactSingleLine(params.note ?? "", 200);
			const edge = upsertOpsEdge({
				workspace_id: workspaceId,
				source_id: fact.id,
				target_id: target.id,
				relation: "transfers_intel",
				label: note || "情报投递",
				meta: { edgeKind: "intel", relation: "transfers_intel", note, factId: fact.id, sourceScopeId: factScope },
			});
			opts.opsGraph?.ensureScopeNodes(workspaceId);
			syncScopeMirror(workspaceId, target.id);
			const boardRev = getWorkspaceBoardRev(workspaceId);
			opts.broadcast?.({
				type: "ops_graph_delta",
				workspaceId,
				patch: {
					upsertNodes: [updatedScope],
					...(edge ? { upsertEdges: [edge] } : {}),
				},
				boardRev,
				source: "board_transfer_intel",
			});
			return {
				content: [
					{
						type: "text",
						text: `已将情报 ${fact.id}「${fact.label}」投递给 Scope ${target.id}「${target.label}」（transferred=${nextTransferred.length}，intel 边 ${edge?.id ?? "-"}，rev=${boardRev}）。`,
					},
				],
				details: {
					ok: true,
					factId: fact.id,
					targetScopeId: target.id,
					transferredFactIds: nextTransferred,
					edgeId: edge?.id ?? null,
					boardRev,
				},
			};
		},
	}) as unknown as ToolDefinition;
}
