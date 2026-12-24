import * as crypto from "node:crypto";
import { db, toPlain, toPlainList } from "./connection.js";
import type {
	ApprovalMode,
	AuditDecision,
	AuditLogRow,
	CheckpointRow,
	ExecBackendType,
	MemoryItemRow,
	MemoryKind,
	SessionRow,
	WorkspaceRow,
	WorkspaceToolpackRow,
} from "./types.js";

// ── Workspaces ──

export function listWorkspaces(): WorkspaceRow[] {
	const rows = db.prepare("SELECT * FROM workspaces ORDER BY created_at ASC").all();
	return toPlainList<WorkspaceRow>(rows);
}

export function getWorkspaceById(id: string): WorkspaceRow | undefined {
	return toPlain<WorkspaceRow>(db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id));
}

export function getWorkspaceBySlug(slug: string): WorkspaceRow | undefined {
	return toPlain<WorkspaceRow>(db.prepare("SELECT * FROM workspaces WHERE slug = ?").get(slug));
}

export function insertWorkspace(input: {
	id?: string;
	name: string;
	slug: string;
	description?: string;
	root_dir: string;
	target_source_dir?: string;
	approval_mode?: ApprovalMode;
	exec_backend?: ExecBackendType;
	exec_config_json?: string;
	default_provider?: string | null;
	default_model?: string | null;
	default_thinking?: string | null;
}): WorkspaceRow {
	const now = Date.now();
	const id = input.id || `ws_${crypto.randomUUID().slice(0, 8)}`;
	db.prepare(`
    INSERT INTO workspaces (id, name, slug, description, root_dir, target_source_dir, approval_mode, exec_backend, exec_config_json, default_provider, default_model, default_thinking, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
		id,
		input.name,
		input.slug,
		input.description ?? "",
		input.root_dir,
		input.target_source_dir ?? "",
		input.approval_mode ?? "supervised",
		input.exec_backend ?? "host",
		input.exec_config_json ?? "{}",
		input.default_provider ?? null,
		input.default_model ?? null,
		input.default_thinking ?? "medium",
		now,
		now,
	);
	return getWorkspaceById(id)!;
}

export function updateWorkspace(
	id: string,
	patch: Partial<
		Pick<
			WorkspaceRow,
			| "name"
			| "description"
			| "target_source_dir"
			| "approval_mode"
			| "exec_backend"
			| "exec_config_json"
			| "default_provider"
			| "default_model"
			| "default_thinking"
		>
	>,
): WorkspaceRow | undefined {
	const cur = getWorkspaceById(id);
	if (!cur) return undefined;
	const now = Date.now();
	db.prepare(`
    UPDATE workspaces
    SET name = ?, description = ?, target_source_dir = ?, approval_mode = ?, exec_backend = ?, exec_config_json = ?, default_provider = ?, default_model = ?, default_thinking = ?, updated_at = ?
    WHERE id = ?
  `).run(
		patch.name ?? cur.name,
		patch.description ?? cur.description,
		patch.target_source_dir !== undefined ? patch.target_source_dir : (cur.target_source_dir ?? ""),
		patch.approval_mode ?? cur.approval_mode,
		patch.exec_backend ?? cur.exec_backend ?? "host",
		patch.exec_config_json !== undefined ? patch.exec_config_json : (cur.exec_config_json ?? "{}"),
		patch.default_provider !== undefined ? patch.default_provider : cur.default_provider,
		patch.default_model !== undefined ? patch.default_model : cur.default_model,
		patch.default_thinking !== undefined ? patch.default_thinking : cur.default_thinking,
		now,
		id,
	);
	return getWorkspaceById(id);
}

export function deleteWorkspaceRow(id: string): boolean {
	const info = db.prepare("DELETE FROM workspaces WHERE id = ?").run(id);
	return Number(info.changes) > 0;
}

// ── Sessions ──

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
}): SessionRow {
	const now = Date.now();
	const id = input.id || `ses_${crypto.randomUUID().slice(0, 10)}`;
	db.prepare(`
    INSERT INTO sessions (id, workspace_id, title, session_file, provider, model, thinking_level, role_profile, archived, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.title,
		input.session_file,
		input.provider ?? null,
		input.model ?? null,
		input.thinking_level ?? "medium",
		input.role_profile || "general",
		now,
		now,
	);
	return getSessionById(id)!;
}

export function updateSession(
	id: string,
	patch: Partial<
		Pick<SessionRow, "title" | "session_file" | "provider" | "model" | "thinking_level" | "role_profile" | "archived">
	>,
): SessionRow | undefined {
	const cur = getSessionById(id);
	if (!cur) return undefined;
	const now = Date.now();
	db.prepare(`
    UPDATE sessions
    SET title = ?, session_file = ?, provider = ?, model = ?, thinking_level = ?, role_profile = ?, archived = ?, updated_at = ?
    WHERE id = ?
  `).run(
		patch.title ?? cur.title,
		patch.session_file ?? cur.session_file,
		patch.provider !== undefined ? patch.provider : cur.provider,
		patch.model !== undefined ? patch.model : cur.model,
		patch.thinking_level !== undefined ? patch.thinking_level : cur.thinking_level,
		patch.role_profile ?? cur.role_profile ?? "general",
		patch.archived ?? cur.archived,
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

// ── Audit Logs ──

export function insertAuditLog(input: {
	workspace_id: string;
	session_id?: string | null;
	subagent_run_id?: string | null;
	tool_call_id?: string | null;
	tool_name: string;
	args_preview: string;
	decision: AuditDecision;
	reason?: string | null;
	is_error?: boolean;
	duration_ms?: number | null;
}): AuditLogRow {
	const id = `aud_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO audit_logs (id, workspace_id, session_id, subagent_run_id, tool_call_id, tool_name, args_preview, decision, reason, is_error, duration_ms, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.session_id ?? null,
		input.subagent_run_id ?? null,
		input.tool_call_id ?? null,
		input.tool_name,
		input.args_preview,
		input.decision,
		input.reason ?? null,
		input.is_error ? 1 : 0,
		input.duration_ms ?? null,
		now,
	);
	return toPlain<AuditLogRow>(db.prepare("SELECT * FROM audit_logs WHERE id = ?").get(id))!;
}

export function updateAuditOutcomeByCallId(
	toolCallId: string,
	isError: boolean,
	durationMs: number | null,
): void {
	db.prepare(`
    UPDATE audit_logs
    SET is_error = ?, duration_ms = ?
    WHERE tool_call_id = ?
  `).run(isError ? 1 : 0, durationMs, toolCallId);
}

export function listAuditLogsByWorkspace(workspaceId: string, limit = 100): AuditLogRow[] {
	return toPlainList<AuditLogRow>(
		db.prepare("SELECT * FROM audit_logs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?").all(workspaceId, limit),
	);
}

// ── Memory Items ──

export function listMemoryItems(workspaceId: string): MemoryItemRow[] {
	return toPlainList<MemoryItemRow>(
		db.prepare("SELECT * FROM memory_items WHERE workspace_id = ? ORDER BY kind DESC, updated_at DESC").all(workspaceId),
	);
}

export function insertMemoryItem(input: {
	workspace_id: string;
	kind: MemoryKind;
	category?: string;
	content: string;
	source_session_id?: string | null;
}): MemoryItemRow {
	const id = `mem_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO memory_items (id, workspace_id, kind, category, content, source_session_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.kind,
		input.category?.trim() || "general",
		input.content.trim(),
		input.source_session_id ?? null,
		now,
		now,
	);
	return toPlain<MemoryItemRow>(db.prepare("SELECT * FROM memory_items WHERE id = ?").get(id))!;
}

export function deleteMemoryItem(id: string): boolean {
	const info = db.prepare("DELETE FROM memory_items WHERE id = ?").run(id);
	return Number(info.changes) > 0;
}

// ── Checkpoints ──

export function insertCheckpointRow(input: {
	workspace_id: string;
	session_id?: string | null;
	tool_name: string;
	file_path: string;
	content: string;
	size_bytes: number;
}): CheckpointRow {
	const id = `chk_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO checkpoints (id, workspace_id, session_id, tool_name, file_path, content, size_bytes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.session_id ?? null,
		input.tool_name,
		input.file_path,
		input.content,
		input.size_bytes,
		now,
	);
	return toPlain<CheckpointRow>(db.prepare("SELECT * FROM checkpoints WHERE id = ?").get(id))!;
}

export function getCheckpointById(id: string): CheckpointRow | undefined {
	return toPlain<CheckpointRow>(db.prepare("SELECT * FROM checkpoints WHERE id = ?").get(id));
}

export function listCheckpointsByWorkspace(workspaceId: string, limit = 50): CheckpointRow[] {
	return toPlainList<CheckpointRow>(
		db.prepare("SELECT * FROM checkpoints WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?").all(workspaceId, limit),
	);
}

// ── Workspace Toolpacks & App Settings ──

export function listWorkspaceToolpacks(workspaceId: string): WorkspaceToolpackRow[] {
	return toPlainList<WorkspaceToolpackRow>(
		db.prepare("SELECT * FROM workspace_toolpacks WHERE workspace_id = ? ORDER BY pack_id ASC").all(workspaceId),
	);
}

export function upsertWorkspaceToolpack(input: {
	workspace_id: string;
	pack_id: string;
	enabled: boolean;
	config_json?: string;
}): WorkspaceToolpackRow {
	const id = `tp_${crypto.createHash("sha1").update(`${input.workspace_id}:${input.pack_id}`).digest("hex").slice(0, 12)}`;
	const now = Date.now();
	const cfg = input.config_json ?? "{}";
	db.prepare(`
    INSERT INTO workspace_toolpacks (id, workspace_id, pack_id, enabled, config_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, pack_id) DO UPDATE SET
      enabled = excluded.enabled,
      config_json = excluded.config_json,
      updated_at = excluded.updated_at
  `).run(id, input.workspace_id, input.pack_id, input.enabled ? 1 : 0, cfg, now);
	return toPlain<WorkspaceToolpackRow>(
		db
			.prepare("SELECT * FROM workspace_toolpacks WHERE workspace_id = ? AND pack_id = ?")
			.get(input.workspace_id, input.pack_id),
	)!;
}

export function getAppSetting<T = unknown>(key: string): T | undefined {
	const row = toPlain<{ key: string; value_json: string }>(
		db.prepare("SELECT key, value_json FROM app_settings WHERE key = ?").get(key),
	);
	if (!row) return undefined;
	try {
		return JSON.parse(row.value_json) as T;
	} catch {
		return undefined;
	}
}

export function setAppSetting(key: string, value: unknown): void {
	const now = Date.now();
	db.prepare(`
    INSERT INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at
  `).run(key, JSON.stringify(value ?? null), now);
}
