import * as crypto from "node:crypto";
import { db, toPlain, toPlainList } from "./connection.js";
import type { HumanVerdict, NodeHintItem, OpsEdgeRow, OpsNodeRow } from "./types.js";

/** Deterministic root scope id shared by ops-graph and the projection/tree layers. */
export function defaultScopeRootId(workspaceId: string): string {
	return `scope_root_${workspaceId.slice(0, 8)}`;
}

function parseMetaSafe(raw: string | null | undefined): Record<string, unknown> {
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
	} catch (err) {
		console.warn("[ops-repo] ignored malformed meta_json", err instanceof Error ? err.message : String(err));
		return {};
	}
}

// ── Workspace Board Revision & Atomic Intent Locks ──

export function getWorkspaceBoardRev(workspaceId: string): number {
	const row = db
		.prepare("SELECT value_json FROM app_settings WHERE key = ?")
		.get(`board_rev:${workspaceId}`) as { value_json?: string } | undefined;
	if (!row?.value_json) return 0;
	const n = Number(row.value_json);
	return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function bumpWorkspaceBoardRev(workspaceId: string): number {
	const key = `board_rev:${workspaceId}`;
	const now = Date.now();
	const row = db
		.prepare(`
      INSERT INTO app_settings (key, value_json, updated_at)
      VALUES (?, '1', ?)
      ON CONFLICT(key) DO UPDATE SET
        value_json = CAST(CAST(value_json AS INTEGER) + 1 AS TEXT),
        updated_at = excluded.updated_at
      RETURNING value_json
    `)
		.get(key, now) as { value_json?: string } | undefined;
	const n = Number(row?.value_json);
	return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

export function claimOpsIntentAtomic(input: {
	workspaceId: string;
	nodeId: string;
	runId: string;
	role?: string;
	leaseMs?: number;
	ownerLeaderId?: string | null;
}): {
	ok: boolean;
	node?: OpsNodeRow;
	holderRunId?: string | null;
	holderRole?: string | null;
	expiresAt?: number | null;
	boardRev: number;
} {
	const now = Date.now();
	const leaseMs = Math.max(30_000, Math.min(3_600_000, Math.floor(input.leaseMs ?? 600_000)));
	const expiresAt = now + leaseMs;
	const existing = getOpsNodeById(input.nodeId);
	if (!existing || existing.workspace_id !== input.workspaceId) {
		return { ok: false, boardRev: getWorkspaceBoardRev(input.workspaceId) };
	}

	const nextRev = bumpWorkspaceBoardRev(input.workspaceId);
	const info = db
		.prepare(`
      UPDATE ops_nodes
      SET claimed_by_run_id = ?,
          claimed_by_role = ?,
          claim_expires_at = ?,
          owner_leader_id = COALESCE(?, owner_leader_id),
          board_rev = ?,
          updated_at = ?
      WHERE id = ?
        AND workspace_id = ?
        AND (
          claimed_by_run_id IS NULL
          OR claimed_by_run_id = ''
          OR claimed_by_run_id = ?
          OR claim_expires_at IS NULL
          OR claim_expires_at < ?
        )
    `)
		.run(
			input.runId,
			input.role || "worker",
			expiresAt,
			input.ownerLeaderId ?? null,
			nextRev,
			now,
			input.nodeId,
			input.workspaceId,
			input.runId,
			now,
		);

	if (Number(info.changes) > 0) {
		return {
			ok: true,
			node: getOpsNodeById(input.nodeId),
			boardRev: nextRev,
		};
	}

	const latest = getOpsNodeById(input.nodeId);
	return {
		ok: false,
		holderRunId: latest?.claimed_by_run_id ?? null,
		holderRole: latest?.claimed_by_role ?? null,
		expiresAt: latest?.claim_expires_at ?? null,
		boardRev: getWorkspaceBoardRev(input.workspaceId),
	};
}

export function releaseOpsIntentClaim(input: {
	workspaceId: string;
	runId: string;
	nodeId?: string;
	nextStatus?: string;
	summary?: string;
}): { releasedCount: number; boardRev: number } {
	const now = Date.now();
	const nextRev = bumpWorkspaceBoardRev(input.workspaceId);
	let info: { changes: number | bigint };
	if (input.nodeId) {
		info = db
			.prepare(`
        UPDATE ops_nodes
        SET claimed_by_run_id = NULL,
            claimed_by_role = NULL,
            claim_expires_at = NULL,
            status = COALESCE(?, status),
            summary = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE summary END,
            board_rev = ?,
            updated_at = ?
        WHERE id = ? AND workspace_id = ? AND (claimed_by_run_id = ? OR subagent_run_id = ?)
      `)
			.run(
				input.nextStatus ?? null,
				input.summary ?? null,
				input.summary ?? null,
				input.summary ?? null,
				nextRev,
				now,
				input.nodeId,
				input.workspaceId,
				input.runId,
				input.runId,
			);
	} else {
		info = db
			.prepare(`
        UPDATE ops_nodes
        SET claimed_by_run_id = NULL,
            claimed_by_role = NULL,
            claim_expires_at = NULL,
            board_rev = ?,
            updated_at = ?
        WHERE workspace_id = ? AND claimed_by_run_id = ?
      `)
			.run(nextRev, now, input.workspaceId, input.runId);
	}
	return { releasedCount: Number(info.changes), boardRev: nextRev };
}

export function listActiveClaimedIntents(workspaceId: string, excludeRunId?: string | null): OpsNodeRow[] {
	const now = Date.now();
	const rows = toPlainList<OpsNodeRow>(
		db
			.prepare(`
        SELECT * FROM ops_nodes
        WHERE workspace_id = ?
          AND claimed_by_run_id IS NOT NULL
          AND claimed_by_run_id != ''
          AND (claim_expires_at IS NULL OR claim_expires_at >= ?)
        ORDER BY updated_at DESC
      `)
			.all(workspaceId, now),
	);
	return excludeRunId ? rows.filter((r) => r.claimed_by_run_id !== excludeRunId) : rows;
}

export function listBoardDeltaSince(
	workspaceId: string,
	sinceRev: number,
	opts?: { sessionId?: string | null },
): { latestRev: number; nodes: OpsNodeRow[] } {
	const latestRev = getWorkspaceBoardRev(workspaceId);
	if (latestRev <= sinceRev) {
		return { latestRev, nodes: [] };
	}
	const rawNodes = toPlainList<OpsNodeRow>(
		db
			.prepare(
				"SELECT * FROM ops_nodes WHERE workspace_id = ? AND board_rev > ? ORDER BY board_rev ASC, updated_at ASC LIMIT 40",
			)
			.all(workspaceId, sinceRev),
	);
	const nodes = opts?.sessionId
		? rawNodes.filter(
				(n) =>
					!n.session_id ||
					n.session_id === opts.sessionId ||
					n.node_type === "finding" ||
					n.node_type === "asset" ||
					n.status === "dead_end" ||
					n.status === "false_positive" ||
					Boolean(n.claimed_by_run_id),
			)
		: rawNodes;
	return { latestRev, nodes };
}

// ── Ops Graph Nodes & Edges ──

export function listOpsNodesByWorkspace(workspaceId: string): OpsNodeRow[] {
	return toPlainList<OpsNodeRow>(
		db.prepare("SELECT * FROM ops_nodes WHERE workspace_id = ? ORDER BY created_at ASC").all(workspaceId),
	);
}

/** Three-layer Fact nodes (meta_json.fact === true), newest first. */
export function listOpsBoardFacts(workspaceId: string): OpsNodeRow[] {
	const rows = toPlainList<OpsNodeRow>(
		db
			.prepare(
				"SELECT * FROM ops_nodes WHERE workspace_id = ? AND meta_json LIKE '%\"fact\":true%' ORDER BY updated_at DESC",
			)
			.all(workspaceId),
	);
	return rows.filter((row) => {
		try {
			return (JSON.parse(row.meta_json || "{}") as { fact?: unknown }).fact === true;
		} catch {
			return false;
		}
	});
}

export function listOpsBoardFactsByRun(workspaceId: string, runId: string): OpsNodeRow[] {
	return listOpsBoardFacts(workspaceId).filter((row) => {
		try {
			const meta = JSON.parse(row.meta_json || "{}") as { runId?: unknown };
			return meta.runId === runId || row.subagent_run_id === runId;
		} catch {
			return row.subagent_run_id === runId;
		}
	});
}

export function getOpsNodeById(id: string): OpsNodeRow | undefined {
	return toPlain<OpsNodeRow>(db.prepare("SELECT * FROM ops_nodes WHERE id = ?").get(id));
}

export function getPrimaryActivitySessionId(workspaceId: string): string | null {
	const row = db
		.prepare(
			`SELECT session_id
       FROM audit_logs
       WHERE workspace_id = ? AND session_id IS NOT NULL AND session_id != ''
       GROUP BY session_id
       ORDER BY COUNT(*) DESC, MIN(created_at) ASC
       LIMIT 1`,
		)
		.get(workspaceId) as { session_id?: string } | undefined;
	return row?.session_id ? String(row.session_id) : null;
}

export function upsertOpsNode(input: {
	id: string;
	workspace_id: string;
	node_type: string;
	subtype?: string;
	label: string;
	status?: string;
	severity?: string | null;
	priority?: string | null;
	summary?: string;
	body_md?: string;
	meta?: Record<string, unknown>;
	subagent_run_id?: string | null;
	branch_session_id?: string | null;
	session_id?: string | null;
	group_id?: string | null;
	is_collapsed?: boolean | number;
	human_verdict?: HumanVerdict;
	human_hints_json?: string;
	domain_payload_json?: string;
	owner_leader_id?: string | null;
	claimed_by_run_id?: string | null;
	claimed_by_role?: string | null;
	claim_expires_at?: number | null;
	scope_id?: string | null;
	parent_scope_id?: string | null;
}): OpsNodeRow {
	const now = Date.now();
	const cur = getOpsNodeById(input.id);
	const nextRev = bumpWorkspaceBoardRev(input.workspace_id);
	const mergedMeta =
		cur && !input.meta
			? cur.meta_json
			: JSON.stringify({ ...(cur ? JSON.parse(cur.meta_json || "{}") : {}), ...(input.meta || {}) });
	const isCollapsed =
		input.is_collapsed !== undefined ? (input.is_collapsed ? 1 : 0) : (cur?.is_collapsed ?? 0);
	const scopeId = input.scope_id ?? cur?.scope_id ?? defaultScopeRootId(input.workspace_id);
	const parentScopeId =
		input.parent_scope_id !== undefined ? input.parent_scope_id : (cur?.parent_scope_id ?? null);
	db.prepare(`
    INSERT INTO ops_nodes (
      id, workspace_id, node_type, subtype, label, status, severity, priority, summary, body_md, meta_json,
      subagent_run_id, branch_session_id, session_id, group_id, is_collapsed, human_verdict, human_hints_json, domain_payload_json,
      owner_leader_id, claimed_by_run_id, claimed_by_role, claim_expires_at, board_rev, scope_id, parent_scope_id,
      created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      node_type = excluded.node_type,
      subtype = excluded.subtype,
      label = excluded.label,
      status = excluded.status,
      severity = excluded.severity,
      priority = excluded.priority,
      summary = excluded.summary,
      body_md = excluded.body_md,
      meta_json = excluded.meta_json,
      subagent_run_id = excluded.subagent_run_id,
      branch_session_id = excluded.branch_session_id,
      session_id = COALESCE(ops_nodes.session_id, excluded.session_id),
      group_id = excluded.group_id,
      is_collapsed = excluded.is_collapsed,
      human_verdict = excluded.human_verdict,
      human_hints_json = excluded.human_hints_json,
      domain_payload_json = excluded.domain_payload_json,
      owner_leader_id = COALESCE(excluded.owner_leader_id, ops_nodes.owner_leader_id),
      claimed_by_run_id = excluded.claimed_by_run_id,
      claimed_by_role = excluded.claimed_by_role,
      claim_expires_at = excluded.claim_expires_at,
      board_rev = excluded.board_rev,
      scope_id = excluded.scope_id,
      parent_scope_id = excluded.parent_scope_id,
      updated_at = excluded.updated_at
  `).run(
		input.id,
		input.workspace_id,
		input.node_type,
		input.subtype ?? cur?.subtype ?? "",
		input.label,
		input.status ?? cur?.status ?? "pending",
		input.severity !== undefined ? input.severity : (cur?.severity ?? null),
		input.priority !== undefined ? input.priority : (cur?.priority ?? null),
		input.summary !== undefined ? input.summary : (cur?.summary ?? ""),
		input.body_md !== undefined ? input.body_md : (cur?.body_md ?? ""),
		mergedMeta,
		input.subagent_run_id !== undefined ? input.subagent_run_id : (cur?.subagent_run_id ?? null),
		input.branch_session_id !== undefined ? input.branch_session_id : (cur?.branch_session_id ?? null),
		input.session_id !== undefined ? input.session_id : (cur?.session_id ?? null),
		input.group_id !== undefined ? input.group_id : (cur?.group_id ?? null),
		isCollapsed,
		input.human_verdict ?? cur?.human_verdict ?? "unreviewed",
		input.human_hints_json !== undefined ? input.human_hints_json : (cur?.human_hints_json ?? "[]"),
		input.domain_payload_json !== undefined ? input.domain_payload_json : (cur?.domain_payload_json ?? "{}"),
		input.owner_leader_id !== undefined ? input.owner_leader_id : (cur?.owner_leader_id ?? null),
		input.claimed_by_run_id !== undefined ? input.claimed_by_run_id : (cur?.claimed_by_run_id ?? null),
		input.claimed_by_role !== undefined ? input.claimed_by_role : (cur?.claimed_by_role ?? null),
		input.claim_expires_at !== undefined ? input.claim_expires_at : (cur?.claim_expires_at ?? null),
		nextRev,
		scopeId,
		parentScopeId,
		cur?.created_at ?? now,
		now,
	);
	return getOpsNodeById(input.id)!;
}

export function updateOpsNodeRow(
	id: string,
	patch: Partial<
		Pick<
			OpsNodeRow,
			| "label"
			| "subtype"
			| "status"
			| "severity"
			| "priority"
			| "summary"
			| "body_md"
			| "meta_json"
			| "subagent_run_id"
			| "branch_session_id"
			| "group_id"
			| "is_collapsed"
			| "human_verdict"
			| "human_hints_json"
			| "domain_payload_json"
		>
	>,
): OpsNodeRow | undefined {
	const cur = getOpsNodeById(id);
	if (!cur) return undefined;
	db.prepare(`
    UPDATE ops_nodes
    SET label = ?, subtype = ?, status = ?, severity = ?, priority = ?, summary = ?, body_md = ?, meta_json = ?,
        subagent_run_id = ?, branch_session_id = ?, group_id = ?, is_collapsed = ?, human_verdict = ?,
        human_hints_json = ?, domain_payload_json = ?, updated_at = ?
    WHERE id = ?
  `).run(
		patch.label ?? cur.label,
		patch.subtype ?? cur.subtype,
		patch.status ?? cur.status,
		patch.severity !== undefined ? patch.severity : cur.severity,
		patch.priority !== undefined ? patch.priority : cur.priority,
		patch.summary ?? cur.summary,
		patch.body_md ?? cur.body_md,
		patch.meta_json ?? cur.meta_json,
		patch.subagent_run_id !== undefined ? patch.subagent_run_id : cur.subagent_run_id,
		patch.branch_session_id !== undefined ? patch.branch_session_id : cur.branch_session_id,
		patch.group_id !== undefined ? patch.group_id : cur.group_id,
		patch.is_collapsed ?? cur.is_collapsed,
		patch.human_verdict ?? cur.human_verdict,
		patch.human_hints_json ?? cur.human_hints_json,
		patch.domain_payload_json ?? cur.domain_payload_json,
		Date.now(),
		id,
	);
	return getOpsNodeById(id);
}

export function deleteOpsNodeRow(id: string): boolean {
	const info = db.prepare("DELETE FROM ops_nodes WHERE id = ?").run(id);
	return Number(info.changes) > 0;
}

export function listOpsEdgesByWorkspace(workspaceId: string): OpsEdgeRow[] {
	return toPlainList<OpsEdgeRow>(
		db.prepare("SELECT * FROM ops_edges WHERE workspace_id = ? ORDER BY created_at ASC").all(workspaceId),
	);
}

export function upsertOpsEdge(input: {
	workspace_id: string;
	source_id: string;
	target_id: string;
	relation?: string;
	label?: string;
	meta?: Record<string, unknown>;
}): OpsEdgeRow | undefined {
	if (!input.source_id || !input.target_id || input.source_id === input.target_id) return undefined;
	if (!getOpsNodeById(input.source_id) || !getOpsNodeById(input.target_id)) return undefined;
	const relation = input.relation || "relates";
	const id = `edge_${crypto.createHash("sha1").update(`${input.workspace_id}:${input.source_id}:${input.target_id}:${relation}`).digest("hex").slice(0, 14)}`;
	const now = Date.now();
	const metaJson = JSON.stringify(input.meta ?? {});
	db.prepare(`
    INSERT INTO ops_edges (id, workspace_id, source_id, target_id, relation, label, meta_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, source_id, target_id, relation) DO UPDATE SET
      label = CASE WHEN excluded.label != '' THEN excluded.label ELSE ops_edges.label END,
      meta_json = CASE WHEN excluded.meta_json != '{}' THEN excluded.meta_json ELSE ops_edges.meta_json END
  `).run(id, input.workspace_id, input.source_id, input.target_id, relation, input.label || "", metaJson, now);
	return toPlain<OpsEdgeRow>(db.prepare("SELECT * FROM ops_edges WHERE id = ?").get(id));
}

/** Folded message edge: unique (source -> target, relation='message'), count++ + last 20 previews. */
export function upsertMessageEdge(input: {
	workspace_id: string;
	source_id: string;
	target_id: string;
	preview: string;
	label?: string;
}): OpsEdgeRow | undefined {
	if (!input.source_id || !input.target_id || input.source_id === input.target_id) return undefined;
	if (!getOpsNodeById(input.source_id) || !getOpsNodeById(input.target_id)) return undefined;
	const existing = db
		.prepare(
			"SELECT * FROM ops_edges WHERE workspace_id = ? AND source_id = ? AND target_id = ? AND relation = 'message'",
		)
		.get(input.workspace_id, input.source_id, input.target_id) as OpsEdgeRow | undefined;
	const prev = parseMetaSafe(existing?.meta_json);
	const prevHistory = Array.isArray(prev.messages) ? (prev.messages as Array<{ at?: number; preview?: string }>) : [];
	const preview = input.preview.replace(/\s+/g, " ").trim().slice(0, 160);
	const history = [...prevHistory, { at: Date.now(), preview }].slice(-20);
	const meta = {
		...prev,
		edgeKind: "message",
		count: (typeof prev.count === "number" ? prev.count : 0) + 1,
		lastPreview: preview,
		messages: history,
	};
	return upsertOpsEdge({
		workspace_id: input.workspace_id,
		source_id: input.source_id,
		target_id: input.target_id,
		relation: "message",
		label: input.label ?? "消息",
		meta,
	});
}

// ── Recursive Scope Tree Queries (Milestone 5) ──

export function listOpsNodesByScope(workspaceId: string, scopeId: string): OpsNodeRow[] {
	return toPlainList<OpsNodeRow>(
		db
			.prepare("SELECT * FROM ops_nodes WHERE workspace_id = ? AND scope_id = ? ORDER BY created_at ASC")
			.all(workspaceId, scopeId),
	);
}

export function listChildScopes(workspaceId: string, parentScopeId: string): OpsNodeRow[] {
	return toPlainList<OpsNodeRow>(
		db
			.prepare(
				"SELECT * FROM ops_nodes WHERE workspace_id = ? AND node_type = 'scope' AND parent_scope_id = ? ORDER BY created_at ASC",
			)
			.all(workspaceId, parentScopeId),
	);
}

/** True when target is `ancestor` itself or any recursively nested child scope. Cycle-safe. */
export function isDescendantScope(workspaceId: string, ancestorScopeId: string, targetScopeId: string): boolean {
	const target = String(targetScopeId || "").trim();
	const ancestor = String(ancestorScopeId || "").trim();
	if (!target || !ancestor) return false;
	if (target === ancestor) return true;
	const visited = new Set<string>();
	let cursor: string | null = target;
	let guard = 0;
	while (cursor && !visited.has(cursor) && guard < 64) {
		guard += 1;
		visited.add(cursor);
		const row = getOpsNodeById(cursor);
		if (!row || row.workspace_id !== workspaceId) return false;
		const parent = row.node_type === "scope" ? row.parent_scope_id || null : row.scope_id || null;
		if (!parent) return false;
		if (parent === ancestor) return true;
		cursor = parent;
	}
	return false;
}

/** Scope id plus every descendant scope id (BFS, cycle-safe). */
export function collectScopeSubtreeIds(workspaceId: string, scopeId: string): string[] {
	const root = String(scopeId || "").trim();
	if (!root) return [];
	const seen = new Set<string>([root]);
	const queue = [root];
	for (let i = 0; i < queue.length; i += 1) {
		for (const child of listChildScopes(workspaceId, queue[i])) {
			if (seen.has(child.id)) continue;
			seen.add(child.id);
			queue.push(child.id);
		}
	}
	return queue;
}

export function getScopeSummaryCounts(
	workspaceId: string,
	scopeId: string,
): {
	scopeId: string;
	scopeCount: number;
	nodes: number;
	activeAgents: number;
	totalAgents: number;
	facts: number;
	flag: number;
	vuln: number;
	cred: number;
	dead_end: number;
	help: number;
} {
	const subtree = new Set(collectScopeSubtreeIds(workspaceId, scopeId));
	const nodes = listOpsNodesByWorkspace(workspaceId).filter((n) => n.scope_id && subtree.has(n.scope_id));
	let activeAgents = 0;
	let totalAgents = 0;
	let facts = 0;
	const counts = { flag: 0, vuln: 0, cred: 0, dead_end: 0, help: 0 };
	for (const n of nodes) {
		const meta = parseMetaSafe(n.meta_json);
		const isAgent = n.node_type === "agent" || meta.branch === true;
		if (isAgent) {
			totalAgents += 1;
			if (["running", "waiting_children", "in_progress"].includes(n.status)) activeAgents += 1;
		}
		if (meta.fact === true) {
			facts += 1;
			const kind = String(meta.kind || n.subtype || "");
			if (kind in counts) counts[kind as keyof typeof counts] += 1;
		}
	}
	return {
		scopeId,
		scopeCount: subtree.size,
		nodes: nodes.length,
		activeAgents,
		totalAgents,
		facts,
		...counts,
	};
}

export function deleteOpsEdgeRow(id: string): boolean {
	const info = db.prepare("DELETE FROM ops_edges WHERE id = ?").run(id);
	return Number(info.changes) > 0;
}

// ── Canvas Node Annotations (Hints / Verdicts / Grouping) ──

export function appendOpsNodeHint(
	nodeId: string,
	hint: { text: string; author: "human" | "planner" },
): OpsNodeRow | undefined {
	const cur = getOpsNodeById(nodeId);
	if (!cur) return undefined;
	let hints: NodeHintItem[] = [];
	try {
		const parsed = JSON.parse(cur.human_hints_json || "[]");
		if (Array.isArray(parsed)) hints = parsed as NodeHintItem[];
	} catch {
		hints = [];
	}
	const item: NodeHintItem = {
		id: `hint_${crypto.randomUUID().slice(0, 10)}`,
		text: hint.text,
		author: hint.author === "planner" ? "planner" : "human",
		created_at: Date.now(),
		active: true,
	};
	hints.push(item);
	const nextRev = bumpWorkspaceBoardRev(cur.workspace_id);
	db.prepare("UPDATE ops_nodes SET human_hints_json = ?, board_rev = ?, updated_at = ? WHERE id = ?").run(
		JSON.stringify(hints),
		nextRev,
		Date.now(),
		nodeId,
	);
	return getOpsNodeById(nodeId);
}

export function setOpsNodeHintActive(
	nodeId: string,
	hintId: string,
	active: boolean,
): OpsNodeRow | undefined {
	const cur = getOpsNodeById(nodeId);
	if (!cur) return undefined;
	let hints: NodeHintItem[] = [];
	try {
		const parsed = JSON.parse(cur.human_hints_json || "[]");
		if (Array.isArray(parsed)) hints = parsed as NodeHintItem[];
	} catch {
		hints = [];
	}
	let changed = false;
	const nextHints = hints.map((h) => {
		if (h && typeof h === "object" && h.id === hintId) {
			changed = true;
			return { ...h, active };
		}
		return h;
	});
	if (!changed) return undefined;
	const nextRev = bumpWorkspaceBoardRev(cur.workspace_id);
	db.prepare("UPDATE ops_nodes SET human_hints_json = ?, board_rev = ?, updated_at = ? WHERE id = ?").run(
		JSON.stringify(nextHints),
		nextRev,
		Date.now(),
		nodeId,
	);
	return getOpsNodeById(nodeId);
}

export function setOpsNodeVerdict(nodeId: string, verdict: HumanVerdict): OpsNodeRow | undefined {
	const cur = getOpsNodeById(nodeId);
	if (!cur) return undefined;
	const nextRev = bumpWorkspaceBoardRev(cur.workspace_id);
	db.prepare("UPDATE ops_nodes SET human_verdict = ?, board_rev = ?, updated_at = ? WHERE id = ?").run(
		verdict,
		nextRev,
		Date.now(),
		nodeId,
	);
	return getOpsNodeById(nodeId);
}

export function setOpsNodeGroup(nodeIds: string[], groupId: string | null): OpsNodeRow[] {
	const uniqueIds = [...new Set(nodeIds.map((id) => String(id).trim()).filter(Boolean))];
	const now = Date.now();
	const updated: OpsNodeRow[] = [];
	for (const nodeId of uniqueIds) {
		const cur = getOpsNodeById(nodeId);
		if (!cur) continue;
		db.prepare("UPDATE ops_nodes SET group_id = ?, updated_at = ? WHERE id = ?").run(groupId, now, nodeId);
		const row = getOpsNodeById(nodeId);
		if (row) updated.push(row);
	}
	return updated;
}

export function setOpsGroupCollapsed(groupNodeId: string, collapsed: boolean): OpsNodeRow | undefined {
	const cur = getOpsNodeById(groupNodeId);
	if (!cur) return undefined;
	db.prepare("UPDATE ops_nodes SET is_collapsed = ?, updated_at = ? WHERE id = ?").run(
		collapsed ? 1 : 0,
		Date.now(),
		groupNodeId,
	);
	return getOpsNodeById(groupNodeId);
}
