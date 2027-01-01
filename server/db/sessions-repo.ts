import * as crypto from "node:crypto";
import { normalizeTreeMaxConcurrency, normalizeTreeMaxDepth } from "../agent-tree/tree-quota.js";
import { db, toPlain, toPlainList } from "./connection.js";
import type { SessionRow } from "./types.js";

export interface SessionPatch {
	title?: string;
	session_file?: string;
	provider?: string | null;
	model?: string | null;
	thinking_level?: string | null;
	role_profile?: string;
	archived?: number;
	autonomous_patrol?: number;
	patrol_interval_ms?: number;
	tree_max_depth?: number;
	tree_max_concurrency?: number;
}

export function listSessionsByWorkspace(workspaceId: string, includeArchived = false): SessionRow[] {
	const sql = includeArchived
		? "SELECT * FROM sessions WHERE workspace_id = ? ORDER BY updated_at DESC"
		: "SELECT * FROM sessions WHERE workspace_id = ? AND archived = 0 ORDER BY updated_at DESC";
	return toPlainList<SessionRow>(db.prepare(sql).all(workspaceId));
}

export function getSessionById(id: string): SessionRow | undefined {
	return toPlain<SessionRow>(db.prepare("SELECT * FROM sessions WHERE id = ?").get(id));
}

export function insertSession(input: {
	id?: string;
	workspace_id: string;
	title: string;
	session_file: string;
	provider?: string | null;
	model?: string | null;
	thinking_level?: string | null;
	role_profile?: string;
	autonomous_patrol?: boolean | number;
	patrol_interval_ms?: number;
	tree_max_depth?: number;
	tree_max_concurrency?: number;
}): SessionRow {
	const now = Date.now();
	const id = input.id || `ses_${crypto.randomUUID().slice(0, 10)}`;
	db.prepare(`
    INSERT INTO sessions (
      id, workspace_id, title, session_file, provider, model, thinking_level, role_profile,
      autonomous_patrol, patrol_interval_ms, tree_max_depth, tree_max_concurrency,
      archived, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.title,
		input.session_file,
		input.provider ?? null,
		input.model ?? null,
		input.thinking_level ?? "medium",
		input.role_profile || "worker",
		input.autonomous_patrol ? 1 : 0,
		Math.max(10_000, Math.floor(input.patrol_interval_ms ?? 180_000)),
		normalizeTreeMaxDepth(input.tree_max_depth),
		normalizeTreeMaxConcurrency(input.tree_max_concurrency),
		now,
		now,
	);
	return getSessionById(id)!;
}

export function updateSession(id: string, patch: SessionPatch): SessionRow | undefined {
	const cur = getSessionById(id);
	if (!cur) return undefined;
	const now = Date.now();
	db.prepare(`
    UPDATE sessions
    SET title = ?, session_file = ?, provider = ?, model = ?, thinking_level = ?, role_profile = ?,
        archived = ?, autonomous_patrol = ?, patrol_interval_ms = ?,
        tree_max_depth = ?, tree_max_concurrency = ?, updated_at = ?
    WHERE id = ?
  `).run(
		patch.title ?? cur.title,
		patch.session_file ?? cur.session_file,
		patch.provider !== undefined ? patch.provider : cur.provider,
		patch.model !== undefined ? patch.model : cur.model,
		patch.thinking_level !== undefined ? patch.thinking_level : cur.thinking_level,
		patch.role_profile ?? cur.role_profile ?? "general",
		patch.archived ?? cur.archived,
		patch.autonomous_patrol !== undefined ? (patch.autonomous_patrol ? 1 : 0) : (cur.autonomous_patrol ?? 0),
		patch.patrol_interval_ms !== undefined
			? Math.max(10_000, Math.floor(patch.patrol_interval_ms))
			: (cur.patrol_interval_ms ?? 180_000),
		patch.tree_max_depth !== undefined
			? normalizeTreeMaxDepth(patch.tree_max_depth, cur.tree_max_depth ?? 3)
			: (cur.tree_max_depth ?? 3),
		patch.tree_max_concurrency !== undefined
			? normalizeTreeMaxConcurrency(patch.tree_max_concurrency, cur.tree_max_concurrency ?? 3)
			: (cur.tree_max_concurrency ?? 3),
		now,
		id,
	);
	return getSessionById(id);
}

export function touchSession(id: string): void {
	db.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(Date.now(), id);
}

export function deleteSessionRow(id: string): boolean {
	const info = db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
	return Number(info.changes) > 0;
}
