import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "./config.js";
import type {
	CapabilityItemRow,
	CapabilityKind,
	CapabilityStatus,
	CoverageFrontierRow,
	FrontierState,
	HumanVerdict,
	NodeHintItem,
	SubagentSpawnMode,
} from "./types-canvas.js";

export type ApprovalMode = "supervised" | "auto";
export type ExecBackendType = "host" | "wsl" | "docker";
export type SubagentStatus = "running" | "completed" | "failed" | "aborted" | "interrupted";
export type AuditDecision = "allow" | "approved" | "denied" | "blocked";
export type MemoryKind = "pinned" | "fact";
export type DeferredTaskStatus = "running" | "resolved" | "failed" | "aborted" | "interrupted";
export type McpTransport = "stdio" | "http";
export type WorkflowStatus = "running" | "completed" | "failed" | "aborted" | "interrupted";

export interface MemoryItemRow {
	id: string;
	workspace_id: string;
	kind: MemoryKind;
	category: string;
	content: string;
	source_session_id: string | null;
	created_at: number;
	updated_at: number;
}

export interface CheckpointRow {
	id: string;
	workspace_id: string;
	session_id: string | null;
	tool_name: string;
	file_path: string;
	content: string;
	size_bytes: number;
	created_at: number;
}

export interface DeferredTaskRow {
	id: string;
	workspace_id: string;
	parent_session_id: string;
	kind: string;
	label: string;
	status: DeferredTaskStatus;
	result_text: string | null;
	error: string | null;
	trigger_parent_turn: number;
	delivered: number;
	created_at: number;
	completed_at: number | null;
}

export interface McpServerRow {
	id: string;
	workspace_id: string;
	name: string;
	transport: McpTransport;
	command: string | null;
	args_json: string;
	url: string | null;
	headers_json: string;
	enabled: number;
	disabled_tools_json: string;
	// P0-1 探测快照（老库由 applySchemaMigrations 补列，全部带 DEFAULT，SELECT * 可直接读）
	probe_status?: string;
	last_probed_at?: string | null;
	latency_ms?: number | null;
	discovered_tools_json?: string;
	last_error_json?: string;
	created_at: number;
	updated_at: number;
}

export interface WorkflowRunRow {
	id: string;
	workspace_id: string;
	session_id: string | null;
	name: string;
	status: WorkflowStatus;
	steps_json: string;
	current_step: number;
	output_json: string | null;
	error: string | null;
	started_at: number;
	ended_at: number | null;
}

export interface WorkspaceRow {
	id: string;
	name: string;
	slug: string;
	description: string;
	root_dir: string;
	target_source_dir: string;
	approval_mode: ApprovalMode;
	exec_backend: ExecBackendType;
	exec_config_json: string;
	default_provider: string | null;
	default_model: string | null;
	default_thinking: string | null;
	created_at: number;
	updated_at: number;
}

export interface SessionRow {
	id: string;
	workspace_id: string;
	title: string;
	session_file: string;
	provider: string | null;
	model: string | null;
	thinking_level: string | null;
	role_profile: string;
	archived: number;
	created_at: number;
	updated_at: number;
}

export interface WorkspaceToolpackRow {
	id: string;
	workspace_id: string;
	pack_id: string;
	enabled: number;
	config_json: string;
	updated_at: number;
}

export interface SubagentRunRow {
	id: string;
	workspace_id: string;
	parent_session_id: string;
	role: string;
	task: string;
	provider: string | null;
	model: string | null;
	status: SubagentStatus;
	session_file: string | null;
	summary: string | null;
	error: string | null;
	started_at: number;
	ended_at: number | null;
	anchor_node_id: string | null;
	branch_node_id: string | null;
	spawn_mode: SubagentSpawnMode;
}

export interface AuditLogRow {
	id: string;
	workspace_id: string;
	session_id: string | null;
	subagent_run_id: string | null;
	tool_call_id: string | null;
	tool_name: string;
	args_preview: string;
	decision: AuditDecision;
	reason: string | null;
	is_error: number;
	duration_ms: number | null;
	created_at: number;
}

export interface ProviderConfigRow {
	id: string;
	display_name: string;
	base_url: string;
	api: string;
	api_key: string;
	headers_json?: string;
	is_custom: number;
	created_at: number;
	updated_at: number;
}

export interface EnabledModelRow {
	id: string;
	provider: string;
	model_id: string;
	display_name: string;
	reasoning: number;
	vision?: number;
	context_window: number;
	max_tokens?: number;
	enabled: number;
}

export interface SkillSourceRow {
	id: string;
	bundle_id: string;
	name: string;
	root_path: string;
	mode: "reference" | "copy";
	default_enabled: number;
	is_builtin: number;
	created_at: number;
}

export interface WorkspaceSkillOverrideRow {
	workspace_id: string;
	skill_name: string;
	enabled: number;
}

export interface KbSourceRow {
	id: string;
	workspace_id: string;
	name: string;
	root_path: string;
	kind: string;
	enabled: number;
	file_count: number;
	indexed_at: number | null;
	created_at: number;
}

export interface OpsNodeRow {
	id: string;
	workspace_id: string;
	node_type: string;
	subtype: string;
	label: string;
	status: string;
	severity: string | null;
	priority: string | null;
	summary: string;
	body_md: string;
	meta_json: string;
	created_at: number;
	updated_at: number;
	subagent_run_id: string | null;
	branch_session_id: string | null;
	group_id: string | null;
	is_collapsed: number;
	human_verdict: HumanVerdict;
	human_hints_json: string;
	domain_payload_json: string;
}

export interface OpsEdgeRow {
	id: string;
	workspace_id: string;
	source_id: string;
	target_id: string;
	relation: string;
	label: string;
	created_at: number;
}

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    root_dir TEXT NOT NULL,
    approval_mode TEXT NOT NULL DEFAULT 'supervised',
    default_provider TEXT,
    default_model TEXT,
    default_thinking TEXT DEFAULT 'medium',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    session_file TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    thinking_level TEXT DEFAULT 'medium',
    archived INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS subagent_runs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    parent_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    task TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    status TEXT NOT NULL,
    session_file TEXT,
    summary TEXT,
    error TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    anchor_node_id TEXT,
    branch_node_id TEXT,
    spawn_mode TEXT NOT NULL DEFAULT 'deep_dive'
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    session_id TEXT,
    subagent_run_id TEXT,
    tool_call_id TEXT,
    tool_name TEXT NOT NULL,
    args_preview TEXT NOT NULL,
    decision TEXT NOT NULL,
    reason TEXT,
    is_error INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS memory_items (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    content TEXT NOT NULL,
    source_session_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS checkpoints (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    session_id TEXT,
    tool_name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    content TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS deferred_tasks (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    parent_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    status TEXT NOT NULL,
    result_text TEXT,
    error TEXT,
    trigger_parent_turn INTEGER NOT NULL DEFAULT 1,
    delivered INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    completed_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS mcp_servers (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    transport TEXT NOT NULL,
    command TEXT,
    args_json TEXT NOT NULL DEFAULT '[]',
    url TEXT,
    headers_json TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    probe_status TEXT NOT NULL DEFAULT 'unverified',
    last_probed_at TEXT,
    latency_ms INTEGER,
    discovered_tools_json TEXT NOT NULL DEFAULT '[]',
    last_error_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workflow_runs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    session_id TEXT,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    current_step INTEGER NOT NULL DEFAULT 0,
    output_json TEXT,
    error TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS provider_configs (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '',
    is_custom INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS enabled_models (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    model_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    reasoning INTEGER NOT NULL DEFAULT 0,
    context_window INTEGER NOT NULL DEFAULT 128000,
    enabled INTEGER NOT NULL DEFAULT 1,
    UNIQUE(provider, model_id)
  );

  CREATE TABLE IF NOT EXISTS skill_sources (
    id TEXT PRIMARY KEY,
    bundle_id TEXT NOT NULL,
    name TEXT NOT NULL,
    root_path TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'reference',
    default_enabled INTEGER NOT NULL DEFAULT 0,
    is_builtin INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workspace_skill_overrides (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    skill_name TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    PRIMARY KEY(workspace_id, skill_name)
  );

  CREATE TABLE IF NOT EXISTS kb_sources (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    root_path TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'markdown',
    enabled INTEGER NOT NULL DEFAULT 0,
    file_count INTEGER NOT NULL DEFAULT 0,
    indexed_at INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ops_nodes (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    node_type TEXT NOT NULL,
    subtype TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    severity TEXT,
    priority TEXT,
    summary TEXT NOT NULL DEFAULT '',
    body_md TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    subagent_run_id TEXT,
    branch_session_id TEXT,
    group_id TEXT,
    is_collapsed INTEGER NOT NULL DEFAULT 0,
    human_verdict TEXT NOT NULL DEFAULT 'unreviewed',
    human_hints_json TEXT NOT NULL DEFAULT '[]',
    domain_payload_json TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS ops_edges (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES ops_nodes(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES ops_nodes(id) ON DELETE CASCADE,
    relation TEXT NOT NULL DEFAULT 'relates',
    label TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    UNIQUE(workspace_id, source_id, target_id, relation)
  );

  CREATE TABLE IF NOT EXISTS workspace_toolpacks (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    pack_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    config_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL,
    UNIQUE(workspace_id, pack_id)
  );

  CREATE TABLE IF NOT EXISTS capability_ledger (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source_node_id TEXT,
    kind TEXT NOT NULL,
    holder TEXT NOT NULL DEFAULT '',
    verb TEXT NOT NULL DEFAULT '',
    object TEXT NOT NULL DEFAULT '',
    value_summary TEXT NOT NULL DEFAULT '',
    evidence TEXT NOT NULL DEFAULT '',
    verified INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS coverage_frontier (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    surface TEXT NOT NULL,
    risk_area TEXT NOT NULL,
    vector TEXT NOT NULL DEFAULT '',
    actor TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'untested',
    linked_node_id TEXT,
    notes TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON sessions(workspace_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_subagents_parent ON subagent_runs(parent_session_id, started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_workspace ON audit_logs(workspace_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_memory_workspace ON memory_items(workspace_id, kind, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_checkpoints_workspace ON checkpoints(workspace_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_deferred_pending ON deferred_tasks(delivered, status, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_mcp_workspace ON mcp_servers(workspace_id, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_workflow_workspace ON workflow_runs(workspace_id, started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_kb_workspace ON kb_sources(workspace_id, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_ops_nodes_ws ON ops_nodes(workspace_id, node_type, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ops_edges_ws ON ops_edges(workspace_id);
  CREATE INDEX IF NOT EXISTS idx_toolpacks_ws ON workspace_toolpacks(workspace_id, pack_id);
  CREATE INDEX IF NOT EXISTS idx_capability_ws ON capability_ledger(workspace_id, updated_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_coverage_frontier_unique ON coverage_frontier(workspace_id, surface, risk_area, vector, actor);
  CREATE INDEX IF NOT EXISTS idx_coverage_frontier_ws ON coverage_frontier(workspace_id, updated_at DESC);
`);

function ensureColumn(table: string, column: string, definition: string): void {
	const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
	if (!cols.some((c) => c.name === column)) {
		db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
	}
}

export function applySchemaMigrations(): void {
	ensureColumn("workspaces", "target_source_dir", "TEXT NOT NULL DEFAULT ''");
	ensureColumn("workspaces", "exec_backend", "TEXT NOT NULL DEFAULT 'host'");
	ensureColumn("workspaces", "exec_config_json", "TEXT NOT NULL DEFAULT '{}'");
	ensureColumn("mcp_servers", "disabled_tools_json", "TEXT NOT NULL DEFAULT '[]'");
	// P0-1：MCP 探测快照列（全部带 DEFAULT，保证老库补齐后可直接 SELECT *）
	ensureColumn("mcp_servers", "probe_status", "TEXT NOT NULL DEFAULT 'unverified'");
	ensureColumn("mcp_servers", "last_probed_at", "TEXT");
	ensureColumn("mcp_servers", "latency_ms", "INTEGER");
	ensureColumn("mcp_servers", "discovered_tools_json", "TEXT NOT NULL DEFAULT '[]'");
	ensureColumn("mcp_servers", "last_error_json", "TEXT NOT NULL DEFAULT '{}'");
	ensureColumn("sessions", "role_profile", "TEXT NOT NULL DEFAULT 'general'");
	ensureColumn("provider_configs", "headers_json", "TEXT NOT NULL DEFAULT '{}'");
	ensureColumn("enabled_models", "max_tokens", "INTEGER NOT NULL DEFAULT 8192");
	ensureColumn("enabled_models", "vision", "INTEGER NOT NULL DEFAULT 0");

	// Canvas-First migration: ops_nodes
	ensureColumn("ops_nodes", "subagent_run_id", "TEXT");
	ensureColumn("ops_nodes", "branch_session_id", "TEXT");
	ensureColumn("ops_nodes", "group_id", "TEXT");
	ensureColumn("ops_nodes", "is_collapsed", "INTEGER NOT NULL DEFAULT 0");
	ensureColumn("ops_nodes", "human_verdict", "TEXT NOT NULL DEFAULT 'unreviewed'");
	ensureColumn("ops_nodes", "human_hints_json", "TEXT NOT NULL DEFAULT '[]'");
	ensureColumn("ops_nodes", "domain_payload_json", "TEXT NOT NULL DEFAULT '{}'");

	// Canvas-First migration: subagent_runs
	ensureColumn("subagent_runs", "anchor_node_id", "TEXT");
	ensureColumn("subagent_runs", "branch_node_id", "TEXT");
	ensureColumn("subagent_runs", "spawn_mode", "TEXT NOT NULL DEFAULT 'deep_dive'");
}

applySchemaMigrations();

function toPlain<T>(row: unknown): T | undefined {
	if (!row || typeof row !== "object") return undefined;
	return { ...(row as Record<string, unknown>) } as T;
}

function toPlainList<T>(rows: unknown[]): T[] {
	return rows.map((r) => ({ ...(r as Record<string, unknown>) }) as T);
}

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
	patch: Partial<Pick<WorkspaceRow, "name" | "description" | "target_source_dir" | "approval_mode" | "exec_backend" | "exec_config_json" | "default_provider" | "default_model" | "default_thinking">>,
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
	patch: Partial<Pick<SessionRow, "title" | "session_file" | "provider" | "model" | "thinking_level" | "role_profile" | "archived">>,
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

// ── Subagent Runs ──

export function insertSubagentRun(input: {
	id?: string;
	workspace_id: string;
	parent_session_id: string;
	role: string;
	task: string;
	provider?: string | null;
	model?: string | null;
	session_file?: string | null;
	anchor_node_id?: string | null;
	branch_node_id?: string | null;
	spawn_mode?: SubagentSpawnMode;
}): SubagentRunRow {
	const id = input.id || `sub_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO subagent_runs (
      id, workspace_id, parent_session_id, role, task, provider, model, status, session_file,
      anchor_node_id, branch_node_id, spawn_mode, started_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.parent_session_id,
		input.role,
		input.task,
		input.provider ?? null,
		input.model ?? null,
		input.session_file ?? null,
		input.anchor_node_id ?? null,
		input.branch_node_id ?? null,
		input.spawn_mode ?? "deep_dive",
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
			| "session_file"
			| "summary"
			| "error"
			| "ended_at"
			| "provider"
			| "model"
			| "anchor_node_id"
			| "branch_node_id"
			| "spawn_mode"
		>
	>,
): SubagentRunRow | undefined {
	const cur = getSubagentRunById(id);
	if (!cur) return undefined;
	db.prepare(`
    UPDATE subagent_runs
    SET status = ?, session_file = ?, summary = ?, error = ?, ended_at = ?, provider = ?, model = ?,
        anchor_node_id = ?, branch_node_id = ?, spawn_mode = ?
    WHERE id = ?
  `).run(
		patch.status ?? cur.status,
		patch.session_file !== undefined ? patch.session_file : cur.session_file,
		patch.summary !== undefined ? patch.summary : cur.summary,
		patch.error !== undefined ? patch.error : cur.error,
		patch.ended_at !== undefined ? patch.ended_at : cur.ended_at,
		patch.provider !== undefined ? patch.provider : cur.provider,
		patch.model !== undefined ? patch.model : cur.model,
		patch.anchor_node_id !== undefined ? patch.anchor_node_id : cur.anchor_node_id,
		patch.branch_node_id !== undefined ? patch.branch_node_id : cur.branch_node_id,
		patch.spawn_mode ?? cur.spawn_mode ?? "deep_dive",
		id,
	);
	return getSubagentRunById(id);
}

export function listSubagentRunsBySession(parentSessionId: string): SubagentRunRow[] {
	return toPlainList<SubagentRunRow>(
		db.prepare("SELECT * FROM subagent_runs WHERE parent_session_id = ? ORDER BY started_at DESC").all(parentSessionId),
	);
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
  `).run(id, input.workspace_id, input.session_id ?? null, input.tool_name, input.file_path, input.content, input.size_bytes, now);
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
		db.prepare("SELECT * FROM deferred_tasks WHERE delivered = 0 AND status IN ('resolved', 'failed', 'aborted') ORDER BY created_at ASC").all(),
	);
}

// ── MCP Servers ──

export function listMcpServersByWorkspace(workspaceId: string): McpServerRow[] {
	return toPlainList<McpServerRow>(
		db.prepare("SELECT * FROM mcp_servers WHERE workspace_id = ? ORDER BY created_at ASC").all(workspaceId),
	);
}

export function getMcpServerById(id: string): McpServerRow | undefined {
	return toPlain<McpServerRow>(db.prepare("SELECT * FROM mcp_servers WHERE id = ?").get(id));
}

export function insertMcpServer(input: {
	workspace_id: string;
	name: string;
	transport: McpTransport;
	command?: string | null;
	args?: string[];
	url?: string | null;
	headers?: Record<string, string>;
	enabled?: boolean;
}): McpServerRow {
	const id = `mcp_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO mcp_servers (id, workspace_id, name, transport, command, args_json, url, headers_json, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.name.trim(),
		input.transport,
		input.command ?? null,
		JSON.stringify(input.args ?? []),
		input.url ?? null,
		JSON.stringify(input.headers ?? {}),
		input.enabled === false ? 0 : 1,
		now,
		now,
	);
	return getMcpServerById(id)!;
}

export function updateMcpServer(
	id: string,
	patch: Partial<Pick<McpServerRow, "name" | "transport" | "command" | "args_json" | "url" | "headers_json" | "enabled" | "disabled_tools_json">>,
): McpServerRow | undefined {
	const cur = getMcpServerById(id);
	if (!cur) return undefined;
	const now = Date.now();
	db.prepare(`
    UPDATE mcp_servers
    SET name = ?, transport = ?, command = ?, args_json = ?, url = ?, headers_json = ?, enabled = ?, disabled_tools_json = ?, updated_at = ?
    WHERE id = ?
  `).run(
		patch.name ?? cur.name,
		patch.transport ?? cur.transport,
		patch.command !== undefined ? patch.command : cur.command,
		patch.args_json ?? cur.args_json,
		patch.url !== undefined ? patch.url : cur.url,
		patch.headers_json ?? cur.headers_json,
		patch.enabled ?? cur.enabled,
		patch.disabled_tools_json ?? cur.disabled_tools_json ?? "[]",
		now,
		id,
	);
	return getMcpServerById(id);
}

export function updateMcpServerProbe(
	id: string,
	patch: {
		probeStatus?: string;
		lastProbedAt?: string | null;
		latencyMs?: number | null;
		discoveredToolsJson?: string;
		lastErrorJson?: string;
	},
): McpServerRow | undefined {
	const cur = getMcpServerById(id);
	if (!cur) return undefined;
	const sets: string[] = [];
	const values: Array<string | number | null> = [];
	if (patch.probeStatus !== undefined) {
		sets.push("probe_status = ?");
		values.push(patch.probeStatus);
	}
	if (patch.lastProbedAt !== undefined) {
		sets.push("last_probed_at = ?");
		values.push(patch.lastProbedAt);
	}
	if (patch.latencyMs !== undefined) {
		sets.push("latency_ms = ?");
		values.push(patch.latencyMs);
	}
	if (patch.discoveredToolsJson !== undefined) {
		sets.push("discovered_tools_json = ?");
		values.push(patch.discoveredToolsJson);
	}
	if (patch.lastErrorJson !== undefined) {
		sets.push("last_error_json = ?");
		values.push(patch.lastErrorJson);
	}
	if (sets.length === 0) return cur;
	values.push(id);
	db.prepare(`UPDATE mcp_servers SET ${sets.join(", ")} WHERE id = ?`).run(...values);
	return getMcpServerById(id);
}

export function deleteMcpServerRow(id: string): boolean {
	const info = db.prepare("DELETE FROM mcp_servers WHERE id = ?").run(id);
	return Number(info.changes) > 0;
}

// ── Workflow Runs ──

export function insertWorkflowRun(input: {
	id?: string;
	workspace_id: string;
	session_id?: string | null;
	name: string;
	steps_json: string;
}): WorkflowRunRow {
	const id = input.id || `wf_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO workflow_runs (id, workspace_id, session_id, name, status, steps_json, current_step, started_at)
    VALUES (?, ?, ?, ?, 'running', ?, 0, ?)
  `).run(id, input.workspace_id, input.session_id ?? null, input.name, input.steps_json, now);
	return getWorkflowRunById(id)!;
}

export function getWorkflowRunById(id: string): WorkflowRunRow | undefined {
	return toPlain<WorkflowRunRow>(db.prepare("SELECT * FROM workflow_runs WHERE id = ?").get(id));
}

export function updateWorkflowRun(
	id: string,
	patch: Partial<Pick<WorkflowRunRow, "status" | "steps_json" | "current_step" | "output_json" | "error" | "ended_at">>,
): WorkflowRunRow | undefined {
	const cur = getWorkflowRunById(id);
	if (!cur) return undefined;
	db.prepare(`
    UPDATE workflow_runs
    SET status = ?, steps_json = ?, current_step = ?, output_json = ?, error = ?, ended_at = ?
    WHERE id = ?
  `).run(
		patch.status ?? cur.status,
		patch.steps_json ?? cur.steps_json,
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

// ── Providers & Enabled Models ──

export function listProviderConfigs(): ProviderConfigRow[] {
	return toPlainList<ProviderConfigRow>(db.prepare("SELECT * FROM provider_configs ORDER BY created_at ASC").all());
}

export function getProviderConfigById(id: string): ProviderConfigRow | undefined {
	return toPlain<ProviderConfigRow>(db.prepare("SELECT * FROM provider_configs WHERE id = ?").get(id));
}

export function upsertProviderConfig(input: {
	id: string;
	display_name: string;
	base_url: string;
	api: string;
	api_key?: string;
	headers_json?: string;
	is_custom?: boolean;
}): ProviderConfigRow {
	const existing = getProviderConfigById(input.id);
	const now = Date.now();
	if (existing) {
		db.prepare(`
      UPDATE provider_configs
      SET display_name = ?, base_url = ?, api = ?, api_key = ?, headers_json = ?, updated_at = ?
      WHERE id = ?
    `).run(
			input.display_name,
			input.base_url,
			input.api,
			input.api_key !== undefined ? input.api_key : existing.api_key,
			input.headers_json !== undefined ? input.headers_json : (existing.headers_json ?? "{}"),
			now,
			input.id,
		);
	} else {
		db.prepare(`
      INSERT INTO provider_configs (id, display_name, base_url, api, api_key, headers_json, is_custom, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
			input.id,
			input.display_name,
			input.base_url,
			input.api,
			input.api_key ?? "",
			input.headers_json ?? "{}",
			input.is_custom !== false ? 1 : 0,
			now,
			now,
		);
	}
	return getProviderConfigById(input.id)!;
}

export function deleteProviderConfig(id: string): boolean {
	db.prepare("DELETE FROM enabled_models WHERE provider = ?").run(id);
	const info = db.prepare("DELETE FROM provider_configs WHERE id = ?").run(id);
	return Number(info.changes) > 0;
}

export function listEnabledModelRows(onlyEnabled = false): EnabledModelRow[] {
	const sql = onlyEnabled
		? "SELECT * FROM enabled_models WHERE enabled = 1 ORDER BY provider ASC, model_id ASC"
		: "SELECT * FROM enabled_models ORDER BY provider ASC, model_id ASC";
	return toPlainList<EnabledModelRow>(db.prepare(sql).all());
}

export function getEnabledModelRow(provider: string, modelId: string): EnabledModelRow | undefined {
	return toPlain<EnabledModelRow>(
		db.prepare("SELECT * FROM enabled_models WHERE provider = ? AND model_id = ?").get(provider, modelId),
	);
}

export function upsertEnabledModel(input: {
	provider: string;
	model_id: string;
	display_name: string;
	reasoning?: boolean;
	vision?: boolean;
	context_window?: number;
	max_tokens?: number;
	enabled?: boolean;
}): EnabledModelRow {
	const existing = getEnabledModelRow(input.provider, input.model_id);
	const id = existing?.id || `${input.provider}::${input.model_id}`;
	if (existing) {
		db.prepare(`
      UPDATE enabled_models
      SET display_name = ?, reasoning = ?, vision = ?, context_window = ?, max_tokens = ?, enabled = ?
      WHERE provider = ? AND model_id = ?
    `).run(
			input.display_name,
			input.reasoning !== undefined ? (input.reasoning ? 1 : 0) : existing.reasoning,
			input.vision !== undefined ? (input.vision ? 1 : 0) : (existing.vision ?? 0),
			input.context_window ?? existing.context_window,
			input.max_tokens ?? existing.max_tokens ?? 8192,
			input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled,
			input.provider,
			input.model_id,
		);
	} else {
		db.prepare(`
      INSERT INTO enabled_models (id, provider, model_id, display_name, reasoning, vision, context_window, max_tokens, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
			id,
			input.provider,
			input.model_id,
			input.display_name,
			input.reasoning ? 1 : 0,
			input.vision ? 1 : 0,
			input.context_window ?? 128000,
			input.max_tokens ?? 8192,
			input.enabled !== false ? 1 : 0,
		);
	}
	return getEnabledModelRow(input.provider, input.model_id)!;
}

export function setModelEnabledRow(provider: string, modelId: string, enabled: boolean): boolean {
	const info = db
		.prepare("UPDATE enabled_models SET enabled = ? WHERE provider = ? AND model_id = ?")
		.run(enabled ? 1 : 0, provider, modelId);
	return Number(info.changes) > 0;
}

export function deleteEnabledModelRow(provider: string, modelId: string): boolean {
	const info = db
		.prepare("DELETE FROM enabled_models WHERE provider = ? AND model_id = ?")
		.run(provider, modelId);
	return Number(info.changes) > 0;
}

// ── Skill Sources & Workspace Overrides ──

export function listSkillSources(): SkillSourceRow[] {
	return toPlainList<SkillSourceRow>(db.prepare("SELECT * FROM skill_sources ORDER BY created_at ASC").all());
}

export function getSkillSourceById(id: string): SkillSourceRow | undefined {
	return toPlain<SkillSourceRow>(db.prepare("SELECT * FROM skill_sources WHERE id = ?").get(id));
}

export function insertSkillSource(input: {
	id?: string;
	bundle_id: string;
	name: string;
	root_path: string;
	mode?: "reference" | "copy";
	default_enabled?: boolean;
	is_builtin?: boolean;
}): SkillSourceRow {
	const id = input.id || `sks_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO skill_sources (id, bundle_id, name, root_path, mode, default_enabled, is_builtin, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
		id,
		input.bundle_id,
		input.name,
		input.root_path,
		input.mode === "copy" ? "copy" : "reference",
		input.default_enabled ? 1 : 0,
		input.is_builtin ? 1 : 0,
		now,
	);
	return getSkillSourceById(id)!;
}

export function deleteSkillSourceRow(id: string): boolean {
	const info = db.prepare("DELETE FROM skill_sources WHERE id = ?").run(id);
	return Number(info.changes) > 0;
}

export function listWorkspaceSkillOverrides(workspaceId: string): WorkspaceSkillOverrideRow[] {
	return toPlainList<WorkspaceSkillOverrideRow>(
		db.prepare("SELECT * FROM workspace_skill_overrides WHERE workspace_id = ?").all(workspaceId),
	);
}

export function setWorkspaceSkillOverride(workspaceId: string, skillName: string, enabled: boolean): void {
	db.prepare(`
    INSERT INTO workspace_skill_overrides (workspace_id, skill_name, enabled)
    VALUES (?, ?, ?)
    ON CONFLICT(workspace_id, skill_name) DO UPDATE SET enabled = excluded.enabled
  `).run(workspaceId, skillName, enabled ? 1 : 0);
}

// ── Knowledge Base Sources ──

export function listKbSourcesByWorkspace(workspaceId: string): KbSourceRow[] {
	return toPlainList<KbSourceRow>(
		db.prepare("SELECT * FROM kb_sources WHERE workspace_id = ? ORDER BY created_at ASC").all(workspaceId),
	);
}

export function getKbSourceById(id: string): KbSourceRow | undefined {
	return toPlain<KbSourceRow>(db.prepare("SELECT * FROM kb_sources WHERE id = ?").get(id));
}

export function insertKbSource(input: {
	workspace_id: string;
	name: string;
	root_path: string;
	kind?: string;
	enabled?: boolean;
	file_count?: number;
	indexed_at?: number | null;
}): KbSourceRow {
	const id = `kb_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO kb_sources (id, workspace_id, name, root_path, kind, enabled, file_count, indexed_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.name,
		input.root_path,
		input.kind || "markdown",
		input.enabled ? 1 : 0,
		input.file_count ?? 0,
		input.indexed_at ?? null,
		now,
	);
	return getKbSourceById(id)!;
}

export function updateKbSource(
	id: string,
	patch: Partial<Pick<KbSourceRow, "name" | "enabled" | "file_count" | "indexed_at">>,
): KbSourceRow | undefined {
	const cur = getKbSourceById(id);
	if (!cur) return undefined;
	db.prepare(`
    UPDATE kb_sources SET name = ?, enabled = ?, file_count = ?, indexed_at = ? WHERE id = ?
  `).run(
		patch.name ?? cur.name,
		patch.enabled !== undefined ? patch.enabled : cur.enabled,
		patch.file_count ?? cur.file_count,
		patch.indexed_at !== undefined ? patch.indexed_at : cur.indexed_at,
		id,
	);
	return getKbSourceById(id);
}

export function deleteKbSourceRow(id: string): boolean {
	const info = db.prepare("DELETE FROM kb_sources WHERE id = ?").run(id);
	return Number(info.changes) > 0;
}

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
		db.prepare(
			"SELECT * FROM capability_ledger WHERE workspace_id = ? ORDER BY pinned DESC, updated_at DESC",
		).all(workspaceId),
	);
}

export interface CapabilityItemPatch {
	source_node_id?: string | null;
	kind?: CapabilityKind;
	holder?: string;
	verb?: string;
	object?: string;
	value_summary?: string;
	evidence?: string;
	verified?: boolean | number;
	pinned?: boolean | number;
	status?: CapabilityStatus;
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

export interface CoverageFrontierPatch {
	surface?: string;
	risk_area?: string;
	vector?: string;
	actor?: string;
	state?: FrontierState;
	linked_node_id?: string | null;
	notes?: string;
}

export function updateFrontierCell(
	id: string,
	patch: CoverageFrontierPatch,
): CoverageFrontierRow | undefined {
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
		db.prepare("SELECT * FROM workspace_toolpacks WHERE workspace_id = ? AND pack_id = ?").get(input.workspace_id, input.pack_id),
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

export interface ZombieRecoverySummary {
	subagents: number;
	workflows: number;
	deferredTasks: number;
	nodes: number;
}

/**
 * Mark leftover in-flight rows from an ungraceful previous shutdown as interrupted/failed
 * inside a single IMMEDIATE transaction so the UI never displays perpetual zombie spinners.
 */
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

export function closeDatabase(): void {
	try {
		db.close();
	} catch {
		/* already closed */
	}
}
