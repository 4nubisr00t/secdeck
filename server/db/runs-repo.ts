import * as crypto from "node:crypto";
import { db, toPlain, toPlainList } from "./connection.js";
import type {
	DeferredTaskRow,
	SubagentRunRow,
	SubagentSpawnMode,
	WorkflowRunRow,
	ZombieRecoverySummary,
} from "./types.js";

// ── Subagent Runs ──

export function insertSubagentRun(input: {
	id?: string;
	workspace_id: string;
	parent_session_id: string;
	parent_run_id?: string | null;
	depth?: number;
	role: string;
	task: string;
	provider?: string | null;
	model?: string | null;
	session_file?: string | null;
	anchor_node_id?: string | null;
	branch_node_id?: string | null;
	spawn_mode?: SubagentSpawnMode;
	forked_from_run_id?: string | null;
	working_dir?: string | null;
	skill_name?: string | null;
}): SubagentRunRow {
	const id = input.id || `sub_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	const depth = typeof input.depth === "number" && Number.isFinite(input.depth) && input.depth >= 1 ? Math.floor(input.depth) : 1;
	db.prepare(`
    INSERT INTO subagent_runs (
      id, workspace_id, parent_session_id, parent_run_id, depth, role, task, provider, model, status, session_file,
      anchor_node_id, branch_node_id, spawn_mode, forked_from_run_id, working_dir, skill_name, started_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.parent_session_id,
		input.parent_run_id ?? null,
		depth,
		input.role,
		input.task,
		input.provider ?? null,
		input.model ?? null,
		input.session_file ?? null,
		input.anchor_node_id ?? null,
		input.branch_node_id ?? null,
		input.spawn_mode ?? "spawn",
		input.forked_from_run_id ?? null,
		input.working_dir ?? null,
		input.skill_name ?? null,
		now,
	);
	return getSubagentRunById(id)!;
}

export function getSubagentRunById(id: string): SubagentRunRow | undefined {
	return toPlain<SubagentRunRow>(db.prepare("SELECT * FROM subagent_runs WHERE id = ?").get(id));
}

export function updateSubagentRun(
	id: string,
	patch: Partial<
		Pick<
			SubagentRunRow,
			| "status"
			| "task"
			| "session_file"
			| "summary"
			| "error"
			| "ended_at"
			| "provider"
			| "model"
			| "anchor_node_id"
			| "branch_node_id"
			| "spawn_mode"
			| "forked_from_run_id"
			| "working_dir"
			| "skill_name"
		>
	>,
): SubagentRunRow | undefined {
	const cur = getSubagentRunById(id);
	if (!cur) return undefined;
	db.prepare(`
    UPDATE subagent_runs
    SET status = ?, task = ?, session_file = ?, summary = ?, error = ?, ended_at = ?, provider = ?, model = ?,
        anchor_node_id = ?, branch_node_id = ?, spawn_mode = ?, forked_from_run_id = ?,
        working_dir = ?, skill_name = ?
    WHERE id = ?
  `).run(
		patch.status ?? cur.status,
		patch.task !== undefined ? patch.task : cur.task,
		patch.session_file !== undefined ? patch.session_file : cur.session_file,
		patch.summary !== undefined ? patch.summary : cur.summary,
		patch.error !== undefined ? patch.error : cur.error,
		patch.ended_at !== undefined ? patch.ended_at : cur.ended_at,
		patch.provider !== undefined ? patch.provider : cur.provider,
		patch.model !== undefined ? patch.model : cur.model,
		patch.anchor_node_id !== undefined ? patch.anchor_node_id : cur.anchor_node_id,
		patch.branch_node_id !== undefined ? patch.branch_node_id : cur.branch_node_id,
		patch.spawn_mode ?? cur.spawn_mode ?? "spawn",
		patch.forked_from_run_id !== undefined ? patch.forked_from_run_id : cur.forked_from_run_id,
		patch.working_dir !== undefined ? patch.working_dir : cur.working_dir,
		patch.skill_name !== undefined ? patch.skill_name : cur.skill_name,
		id,
	);
	return getSubagentRunById(id);
}

export function listSubagentRunsBySession(parentSessionId: string): SubagentRunRow[] {
	return toPlainList<SubagentRunRow>(
		db.prepare("SELECT * FROM subagent_runs WHERE parent_session_id = ? ORDER BY started_at DESC").all(parentSessionId),
	);
}

// ── Deferred Tasks ──

export function insertDeferredTask(input: {
	id?: string;
	workspace_id: string;
	parent_session_id: string;
	kind: string;
	label: string;
	trigger_parent_turn?: boolean;
}): DeferredTaskRow {
	const id = input.id || `def_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO deferred_tasks (id, workspace_id, parent_session_id, kind, label, status, trigger_parent_turn, delivered, created_at)
    VALUES (?, ?, ?, ?, ?, 'running', ?, 0, ?)
  `).run(
		id,
		input.workspace_id,
		input.parent_session_id,
		input.kind,
		input.label,
		input.trigger_parent_turn === false ? 0 : 1,
		now,
	);
	return getDeferredTaskById(id)!;
}

export function getDeferredTaskById(id: string): DeferredTaskRow | undefined {
	return toPlain<DeferredTaskRow>(db.prepare("SELECT * FROM deferred_tasks WHERE id = ?").get(id));
}

export function updateDeferredTask(
	id: string,
	patch: Partial<Pick<DeferredTaskRow, "status" | "result_text" | "error" | "delivered" | "completed_at">>,
): DeferredTaskRow | undefined {
	const cur = getDeferredTaskById(id);
	if (!cur) return undefined;
	db.prepare(`
    UPDATE deferred_tasks
    SET status = ?, result_text = ?, error = ?, delivered = ?, completed_at = ?
    WHERE id = ?
  `).run(
		patch.status ?? cur.status,
		patch.result_text !== undefined ? patch.result_text : cur.result_text,
		patch.error !== undefined ? patch.error : cur.error,
		patch.delivered ?? cur.delivered,
		patch.completed_at !== undefined ? patch.completed_at : cur.completed_at,
		id,
	);
	return getDeferredTaskById(id);
}

export function listDeferredTasksBySession(sessionId: string): DeferredTaskRow[] {
	return toPlainList<DeferredTaskRow>(
		db.prepare("SELECT * FROM deferred_tasks WHERE parent_session_id = ? ORDER BY created_at DESC").all(sessionId),
	);
}

export function listUndeliveredDeferredTasks(): DeferredTaskRow[] {
	return toPlainList<DeferredTaskRow>(
		db
			.prepare(
				"SELECT * FROM deferred_tasks WHERE delivered = 0 AND status IN ('resolved', 'failed', 'aborted') ORDER BY created_at ASC",
			)
			.all(),
	);
}

// ── Workflow Runs ──

export function insertWorkflowRun(input: {
	id?: string;
	workspace_id: string;
	session_id?: string | null;
	name: string;
	steps_json: string;
	spec_json?: string | null;
}): WorkflowRunRow {
	const id = input.id || `wf_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO workflow_runs (id, workspace_id, session_id, name, status, steps_json, spec_json, current_step, started_at)
    VALUES (?, ?, ?, ?, 'running', ?, ?, 0, ?)
  `).run(
		id,
		input.workspace_id,
		input.session_id ?? null,
		input.name,
		input.steps_json,
		input.spec_json ?? null,
		now,
	);
	return getWorkflowRunById(id)!;
}

export function getWorkflowRunById(id: string): WorkflowRunRow | undefined {
	return toPlain<WorkflowRunRow>(db.prepare("SELECT * FROM workflow_runs WHERE id = ?").get(id));
}

export function updateWorkflowRun(
	id: string,
	patch: Partial<
		Pick<WorkflowRunRow, "status" | "steps_json" | "spec_json" | "current_step" | "output_json" | "error" | "ended_at">
	>,
): WorkflowRunRow | undefined {
	const cur = getWorkflowRunById(id);
	if (!cur) return undefined;
	db.prepare(`
    UPDATE workflow_runs
    SET status = ?, steps_json = ?, spec_json = ?, current_step = ?, output_json = ?, error = ?, ended_at = ?
    WHERE id = ?
  `).run(
		patch.status ?? cur.status,
		patch.steps_json ?? cur.steps_json,
		patch.spec_json !== undefined ? patch.spec_json : (cur.spec_json ?? null),
		patch.current_step ?? cur.current_step,
		patch.output_json !== undefined ? patch.output_json : cur.output_json,
		patch.error !== undefined ? patch.error : cur.error,
		patch.ended_at !== undefined ? patch.ended_at : cur.ended_at,
		id,
	);
	return getWorkflowRunById(id);
}

export function listWorkflowRunsByWorkspace(workspaceId: string, limit = 30): WorkflowRunRow[] {
	return toPlainList<WorkflowRunRow>(
		db.prepare("SELECT * FROM workflow_runs WHERE workspace_id = ? ORDER BY started_at DESC LIMIT ?").all(workspaceId, limit),
	);
}

// ── Crash / Restart Zombie Run Recovery ──

export function recoverZombieRuns(now = Date.now()): ZombieRecoverySummary {
	const reason = "Interrupted by server restart";
	db.exec("BEGIN IMMEDIATE");
	try {
		const zombieSubagents = toPlainList<{ id: string; branch_node_id: string | null }>(
			db.prepare("SELECT id, branch_node_id FROM subagent_runs WHERE status = 'running'").all(),
		);

		let nodes = 0;
		const updateNodeByRunStmt = db.prepare(
			`UPDATE ops_nodes
       SET status = 'failed', updated_at = ?
       WHERE subagent_run_id = ? AND status IN ('in_progress', 'running')`,
		);
		const updateNodeByIdStmt = db.prepare(
			`UPDATE ops_nodes
       SET status = 'failed', updated_at = ?
       WHERE id = ? AND status IN ('in_progress', 'running')`,
		);
		for (const row of zombieSubagents) {
			const r1 = updateNodeByRunStmt.run(now, row.id);
			nodes += Number(r1.changes ?? 0);
			if (row.branch_node_id) {
				const r2 = updateNodeByIdStmt.run(now, row.branch_node_id);
				nodes += Number(r2.changes ?? 0);
			}
		}

		const subRes = db
			.prepare(
				`UPDATE subagent_runs
         SET status = 'interrupted',
             error = CASE WHEN error IS NULL OR error = '' THEN ? ELSE error END,
             ended_at = COALESCE(ended_at, ?)
         WHERE status = 'running'`,
			)
			.run(reason, now);

		const wfRes = db
			.prepare(
				`UPDATE workflow_runs
         SET status = 'interrupted',
             error = CASE WHEN error IS NULL OR error = '' THEN ? ELSE error END,
             ended_at = COALESCE(ended_at, ?)
         WHERE status = 'running'`,
			)
			.run(reason, now);

		const defRes = db
			.prepare(
				`UPDATE deferred_tasks
         SET status = 'interrupted',
             error = CASE WHEN error IS NULL OR error = '' THEN ? ELSE error END,
             delivered = 1,
             completed_at = COALESCE(completed_at, ?)
         WHERE status = 'running'`,
			)
			.run(reason, now);

		db.exec("COMMIT");
		return {
			subagents: Number(subRes.changes ?? 0),
			workflows: Number(wfRes.changes ?? 0),
			deferredTasks: Number(defRes.changes ?? 0),
			nodes,
		};
	} catch (err) {
		try {
			db.exec("ROLLBACK");
		} catch {
			/* ignore rollback error */
		}
		throw err;
	}
}
