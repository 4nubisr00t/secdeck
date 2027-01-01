import { ignoreExpectedError } from "../ignore-expected-error.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "../config.js";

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
    autonomous_patrol INTEGER NOT NULL DEFAULT 0,
    patrol_interval_ms INTEGER NOT NULL DEFAULT 180000,
    tree_max_depth INTEGER NOT NULL DEFAULT 3,
    tree_max_concurrency INTEGER NOT NULL DEFAULT 3,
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
    spawn_mode TEXT NOT NULL DEFAULT 'spawn',
    forked_from_run_id TEXT,
    working_dir TEXT,
    skill_name TEXT,
    board_scope_id TEXT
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
    env_json TEXT NOT NULL DEFAULT '{}',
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
    spec_json TEXT,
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
    domain_payload_json TEXT NOT NULL DEFAULT '{}',
    scope_id TEXT,
    parent_scope_id TEXT
  );

  CREATE TABLE IF NOT EXISTS ops_edges (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES ops_nodes(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES ops_nodes(id) ON DELETE CASCADE,
    relation TEXT NOT NULL DEFAULT 'relates',
    label TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}',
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
	ensureColumn("workspaces", "foxprofile_name", "TEXT");
	ensureColumn("mcp_servers", "env_json", "TEXT NOT NULL DEFAULT '{}'");
	ensureColumn("mcp_servers", "is_global", "INTEGER NOT NULL DEFAULT 0");
	ensureColumn("mcp_servers", "disabled_tools_json", "TEXT NOT NULL DEFAULT '[]'");
	ensureColumn("mcp_servers", "probe_status", "TEXT NOT NULL DEFAULT 'unverified'");
	ensureColumn("mcp_servers", "last_probed_at", "TEXT");
	ensureColumn("mcp_servers", "latency_ms", "INTEGER");
	ensureColumn("mcp_servers", "discovered_tools_json", "TEXT NOT NULL DEFAULT '[]'");
	ensureColumn("mcp_servers", "last_error_json", "TEXT NOT NULL DEFAULT '{}'");
	ensureColumn("mcp_servers", "oauth_json", "TEXT NOT NULL DEFAULT '{}'");
	ensureColumn("sessions", "role_profile", "TEXT NOT NULL DEFAULT 'general'");
	ensureColumn("sessions", "autonomous_patrol", "INTEGER NOT NULL DEFAULT 0");
	ensureColumn("sessions", "patrol_interval_ms", "INTEGER NOT NULL DEFAULT 180000");
	ensureColumn("sessions", "tree_max_depth", "INTEGER NOT NULL DEFAULT 3");
	ensureColumn("sessions", "tree_max_concurrency", "INTEGER NOT NULL DEFAULT 3");
	ensureColumn("provider_configs", "headers_json", "TEXT NOT NULL DEFAULT '{}'");
	ensureColumn("enabled_models", "max_tokens", "INTEGER NOT NULL DEFAULT 8192");
	ensureColumn("enabled_models", "vision", "INTEGER NOT NULL DEFAULT 0");

	ensureColumn("ops_nodes", "subagent_run_id", "TEXT");
	ensureColumn("ops_nodes", "branch_session_id", "TEXT");
	ensureColumn("ops_nodes", "session_id", "TEXT");
	ensureColumn("ops_nodes", "group_id", "TEXT");
	ensureColumn("ops_nodes", "is_collapsed", "INTEGER NOT NULL DEFAULT 0");
	ensureColumn("ops_nodes", "human_verdict", "TEXT NOT NULL DEFAULT 'unreviewed'");
	ensureColumn("ops_nodes", "human_hints_json", "TEXT NOT NULL DEFAULT '[]'");
	ensureColumn("ops_nodes", "domain_payload_json", "TEXT NOT NULL DEFAULT '{}'");
	ensureColumn("ops_nodes", "owner_leader_id", "TEXT");
	ensureColumn("ops_nodes", "claimed_by_run_id", "TEXT");
	ensureColumn("ops_nodes", "claimed_by_role", "TEXT");
	ensureColumn("ops_nodes", "claim_expires_at", "INTEGER");
	ensureColumn("ops_nodes", "board_rev", "INTEGER NOT NULL DEFAULT 1");
	ensureColumn("ops_nodes", "scope_id", "TEXT");
	ensureColumn("ops_nodes", "parent_scope_id", "TEXT");
	ensureColumn("ops_edges", "meta_json", "TEXT NOT NULL DEFAULT '{}'");
	db.exec("CREATE INDEX IF NOT EXISTS idx_ops_nodes_scope ON ops_nodes(workspace_id, scope_id);");
	ensureColumn("capability_ledger", "board_rev", "INTEGER NOT NULL DEFAULT 1");

	ensureColumn("subagent_runs", "anchor_node_id", "TEXT");
	ensureColumn("subagent_runs", "branch_node_id", "TEXT");
	ensureColumn("subagent_runs", "spawn_mode", "TEXT NOT NULL DEFAULT 'spawn'");
	ensureColumn("subagent_runs", "forked_from_run_id", "TEXT");
	ensureColumn("subagent_runs", "working_dir", "TEXT");
	ensureColumn("subagent_runs", "skill_name", "TEXT");
	ensureColumn("subagent_runs", "parent_run_id", "TEXT");
	ensureColumn("subagent_runs", "depth", "INTEGER NOT NULL DEFAULT 1");
	ensureColumn("subagent_runs", "board_scope_id", "TEXT");

	// Durable Workflow Resume: persist full step specs + original input
	ensureColumn("workflow_runs", "spec_json", "TEXT");

	// Milestone 5: recursive scope tree backfill (legacy rows belong to the workspace scope_root).
	db.exec(`
    UPDATE ops_nodes
    SET scope_id = CASE
      WHEN node_type = 'scope' AND id LIKE 'scope_root_%' THEN id
      ELSE 'scope_root_' || substr(workspace_id, 1, 8)
    END
    WHERE scope_id IS NULL OR scope_id = '';

    UPDATE ops_nodes
    SET parent_scope_id = 'scope_root_' || substr(workspace_id, 1, 8)
    WHERE node_type = 'scope'
      AND id NOT LIKE 'scope_root_%'
      AND (parent_scope_id IS NULL OR parent_scope_id = '');

    UPDATE subagent_runs
    SET board_scope_id = 'scope_root_' || substr(workspace_id, 1, 8)
    WHERE board_scope_id IS NULL OR board_scope_id = '';
  `);
}

applySchemaMigrations();

export function toPlain<T>(row: unknown): T | undefined {
	if (!row || typeof row !== "object") return undefined;
	return { ...(row as Record<string, unknown>) } as T;
}

export function toPlainList<T>(rows: unknown[]): T[] {
	return rows.map((r) => ({ ...(r as Record<string, unknown>) }) as T);
}

export function closeDatabase(): void {
	try {
		db.close();
	} catch (err) {
		ignoreExpectedError("db/connection: database already closed", err);
	}
}

/** Run a synchronous unit of work inside one SQLite write transaction. */
export function runInTransaction<T>(fn: () => T): T {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = fn();
		db.exec("COMMIT");
		return result;
	} catch (err) {
		try {
			db.exec("ROLLBACK");
		} catch (rollbackErr) {
			ignoreExpectedError("db/connection: transaction rollback failed", rollbackErr);
		}
		throw err;
	}
}
