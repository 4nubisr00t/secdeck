import * as crypto from "node:crypto";
import { db, toPlain, toPlainList } from "./connection.js";
import type {
	CapabilityItemPatch,
	CapabilityItemRow,
	CapabilityKind,
	CapabilityStatus,
	CoverageFrontierPatch,
	CoverageFrontierRow,
	FrontierState,
	HumanVerdict,
	NodeHintItem,
	OpsEdgeRow,
	OpsNodeRow,
} from "./types.js";

// ── Ops Graph Nodes & Edges ──

export function listOpsNodesByWorkspace(workspaceId: string): OpsNodeRow[] {
	return toPlainList<OpsNodeRow>(
		db.prepare("SELECT * FROM ops_nodes WHERE workspace_id = ? ORDER BY created_at ASC").all(workspaceId),
	);
}

export function getOpsNodeById(id: string): OpsNodeRow | undefined {
	return toPlain<OpsNodeRow>(db.prepare("SELECT * FROM ops_nodes WHERE id = ?").get(id));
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
	group_id?: string | null;
	is_collapsed?: boolean | number;
	human_verdict?: HumanVerdict;
	human_hints_json?: string;
	domain_payload_json?: string;
}): OpsNodeRow {
	const now = Date.now();
	const cur = getOpsNodeById(input.id);
	const mergedMeta =
		cur && !input.meta
			? cur.meta_json
			: JSON.stringify({ ...(cur ? JSON.parse(cur.meta_json || "{}") : {}), ...(input.meta || {}) });
	const isCollapsed =
		input.is_collapsed !== undefined ? (input.is_collapsed ? 1 : 0) : (cur?.is_collapsed ?? 0);
	db.prepare(`
    INSERT INTO ops_nodes (
      id, workspace_id, node_type, subtype, label, status, severity, priority, summary, body_md, meta_json,
      subagent_run_id, branch_session_id, group_id, is_collapsed, human_verdict, human_hints_json, domain_payload_json,
      created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      group_id = excluded.group_id,
      is_collapsed = excluded.is_collapsed,
      human_verdict = excluded.human_verdict,
      human_hints_json = excluded.human_hints_json,
      domain_payload_json = excluded.domain_payload_json,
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
		input.group_id !== undefined ? input.group_id : (cur?.group_id ?? null),
		isCollapsed,
		input.human_verdict ?? cur?.human_verdict ?? "unreviewed",
		input.human_hints_json !== undefined ? input.human_hints_json : (cur?.human_hints_json ?? "[]"),
		input.domain_payload_json !== undefined ? input.domain_payload_json : (cur?.domain_payload_json ?? "{}"),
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
}): OpsEdgeRow | undefined {
	if (!input.source_id || !input.target_id || input.source_id === input.target_id) return undefined;
	if (!getOpsNodeById(input.source_id) || !getOpsNodeById(input.target_id)) return undefined;
	const relation = input.relation || "relates";
	const id = `edge_${crypto.createHash("sha1").update(`${input.workspace_id}:${input.source_id}:${input.target_id}:${relation}`).digest("hex").slice(0, 14)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO ops_edges (id, workspace_id, source_id, target_id, relation, label, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, source_id, target_id, relation) DO UPDATE SET
      label = CASE WHEN excluded.label != '' THEN excluded.label ELSE ops_edges.label END
  `).run(id, input.workspace_id, input.source_id, input.target_id, relation, input.label || "", now);
	return toPlain<OpsEdgeRow>(db.prepare("SELECT * FROM ops_edges WHERE id = ?").get(id));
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
	db.prepare("UPDATE ops_nodes SET human_hints_json = ?, updated_at = ? WHERE id = ?").run(
		JSON.stringify(hints),
		Date.now(),
		nodeId,
	);
	return getOpsNodeById(nodeId);
}

export function setOpsNodeVerdict(nodeId: string, verdict: HumanVerdict): OpsNodeRow | undefined {
	const cur = getOpsNodeById(nodeId);
	if (!cur) return undefined;
	db.prepare("UPDATE ops_nodes SET human_verdict = ?, updated_at = ? WHERE id = ?").run(verdict, Date.now(), nodeId);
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

// ── Capability Ledger ──

export function getCapabilityItemById(id: string): CapabilityItemRow | undefined {
	return toPlain<CapabilityItemRow>(db.prepare("SELECT * FROM capability_ledger WHERE id = ?").get(id));
}

export function upsertCapabilityItem(input: {
	id?: string;
	workspace_id: string;
	source_node_id?: string | null;
	kind: CapabilityKind;
	holder: string;
	verb: string;
	object: string;
	value_summary?: string;
	evidence?: string;
	verified?: boolean | number;
	pinned?: boolean | number;
	status?: CapabilityStatus;
}): CapabilityItemRow {
	const now = Date.now();
	const id =
		input.id ||
		`cap_${crypto
			.createHash("sha1")
			.update(`${input.workspace_id}:${input.kind}:${input.holder}:${input.verb}:${input.object}`)
			.digest("hex")
			.slice(0, 14)}`;
	const cur = getCapabilityItemById(id);
	const merged: CapabilityItemRow = {
		id,
		workspace_id: input.workspace_id,
		source_node_id:
			input.source_node_id !== undefined ? input.source_node_id : (cur?.source_node_id ?? null),
		kind: input.kind ?? cur?.kind ?? "other",
		holder: input.holder ?? cur?.holder ?? "",
		verb: input.verb ?? cur?.verb ?? "",
		object: input.object ?? cur?.object ?? "",
		value_summary: input.value_summary !== undefined ? input.value_summary : (cur?.value_summary ?? ""),
		evidence: input.evidence !== undefined ? input.evidence : (cur?.evidence ?? ""),
		verified: input.verified !== undefined ? (input.verified ? 1 : 0) : (cur?.verified ?? 0),
		pinned: input.pinned !== undefined ? (input.pinned ? 1 : 0) : (cur?.pinned ?? 0),
		status: input.status ?? cur?.status ?? "active",
		created_at: cur?.created_at ?? now,
		updated_at: now,
	};
	db.prepare(`
    INSERT INTO capability_ledger (
      id, workspace_id, source_node_id, kind, holder, verb, object, value_summary, evidence,
      verified, pinned, status, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      workspace_id = excluded.workspace_id,
      source_node_id = excluded.source_node_id,
      kind = excluded.kind,
      holder = excluded.holder,
      verb = excluded.verb,
      object = excluded.object,
      value_summary = excluded.value_summary,
      evidence = excluded.evidence,
      verified = excluded.verified,
      pinned = excluded.pinned,
      status = excluded.status,
      updated_at = excluded.updated_at
  `).run(
		merged.id,
		merged.workspace_id,
		merged.source_node_id,
		merged.kind,
		merged.holder,
		merged.verb,
		merged.object,
		merged.value_summary,
		merged.evidence,
		merged.verified,
		merged.pinned,
		merged.status,
		merged.created_at,
		merged.updated_at,
	);
	return getCapabilityItemById(id)!;
}

export function listCapabilitiesByWorkspace(workspaceId: string): CapabilityItemRow[] {
	return toPlainList<CapabilityItemRow>(
		db
			.prepare("SELECT * FROM capability_ledger WHERE workspace_id = ? ORDER BY pinned DESC, updated_at DESC")
			.all(workspaceId),
	);
}

export function updateCapabilityItem(id: string, patch: CapabilityItemPatch): CapabilityItemRow | undefined {
	const cur = getCapabilityItemById(id);
	if (!cur) return undefined;
	db.prepare(`
    UPDATE capability_ledger
    SET source_node_id = ?, kind = ?, holder = ?, verb = ?, object = ?, value_summary = ?, evidence = ?,
        verified = ?, pinned = ?, status = ?, updated_at = ?
    WHERE id = ?
  `).run(
		patch.source_node_id !== undefined ? patch.source_node_id : cur.source_node_id,
		patch.kind ?? cur.kind,
		patch.holder ?? cur.holder,
		patch.verb ?? cur.verb,
		patch.object ?? cur.object,
		patch.value_summary !== undefined ? patch.value_summary : cur.value_summary,
		patch.evidence !== undefined ? patch.evidence : cur.evidence,
		patch.verified !== undefined ? (patch.verified ? 1 : 0) : cur.verified,
		patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : cur.pinned,
		patch.status ?? cur.status,
		Date.now(),
		id,
	);
	return getCapabilityItemById(id);
}

export function deleteCapabilityItem(id: string): boolean {
	const info = db.prepare("DELETE FROM capability_ledger WHERE id = ?").run(id);
	return Number(info.changes) > 0;
}

// ── Coverage Frontier Matrix ──

export function getFrontierCellById(id: string): CoverageFrontierRow | undefined {
	return toPlain<CoverageFrontierRow>(db.prepare("SELECT * FROM coverage_frontier WHERE id = ?").get(id));
}

function getFrontierCellByKey(
	workspaceId: string,
	surface: string,
	riskArea: string,
	vector: string,
	actor: string,
): CoverageFrontierRow | undefined {
	return toPlain<CoverageFrontierRow>(
		db
			.prepare(
				"SELECT * FROM coverage_frontier WHERE workspace_id = ? AND surface = ? AND risk_area = ? AND vector = ? AND actor = ?",
			)
			.get(workspaceId, surface, riskArea, vector, actor),
	);
}

export function upsertFrontierCell(input: {
	id?: string;
	workspace_id: string;
	surface: string;
	risk_area: string;
	vector?: string;
	actor?: string;
	state?: FrontierState;
	linked_node_id?: string | null;
	notes?: string;
}): CoverageFrontierRow {
	const now = Date.now();
	const vector = input.vector ?? "";
	const actor = input.actor ?? "";
	const cur = getFrontierCellByKey(input.workspace_id, input.surface, input.risk_area, vector, actor);
	const id =
		cur?.id ||
		input.id ||
		`fr_${crypto
			.createHash("sha1")
			.update(`${input.workspace_id}:${input.surface}:${input.risk_area}:${vector}:${actor}`)
			.digest("hex")
			.slice(0, 14)}`;
	const merged = {
		state: input.state ?? cur?.state ?? "untested",
		linked_node_id: input.linked_node_id !== undefined ? input.linked_node_id : (cur?.linked_node_id ?? null),
		notes: input.notes !== undefined ? input.notes : (cur?.notes ?? ""),
	};
	if (cur) {
		db.prepare(
			"UPDATE coverage_frontier SET state = ?, linked_node_id = ?, notes = ?, updated_at = ? WHERE id = ?",
		).run(merged.state, merged.linked_node_id, merged.notes, now, cur.id);
		return getFrontierCellById(cur.id)!;
	}
	db.prepare(`
    INSERT INTO coverage_frontier (
      id, workspace_id, surface, risk_area, vector, actor, state, linked_node_id, notes, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.surface,
		input.risk_area,
		vector,
		actor,
		merged.state,
		merged.linked_node_id,
		merged.notes,
		now,
	);
	return getFrontierCellById(id)!;
}

export function listFrontierByWorkspace(workspaceId: string): CoverageFrontierRow[] {
	return toPlainList<CoverageFrontierRow>(
		db
			.prepare(
				"SELECT * FROM coverage_frontier WHERE workspace_id = ? ORDER BY surface ASC, risk_area ASC, vector ASC, actor ASC",
			)
			.all(workspaceId),
	);
}

export function updateFrontierCell(id: string, patch: CoverageFrontierPatch): CoverageFrontierRow | undefined {
	const cur = getFrontierCellById(id);
	if (!cur) return undefined;
	db.prepare(`
    UPDATE coverage_frontier
    SET surface = ?, risk_area = ?, vector = ?, actor = ?, state = ?, linked_node_id = ?, notes = ?, updated_at = ?
    WHERE id = ?
  `).run(
		patch.surface ?? cur.surface,
		patch.risk_area ?? cur.risk_area,
		patch.vector ?? cur.vector,
		patch.actor ?? cur.actor,
		patch.state ?? cur.state,
		patch.linked_node_id !== undefined ? patch.linked_node_id : cur.linked_node_id,
		patch.notes !== undefined ? patch.notes : cur.notes,
		Date.now(),
		id,
	);
	return getFrontierCellById(id);
}
