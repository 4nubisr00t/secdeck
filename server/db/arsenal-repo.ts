import * as crypto from "node:crypto";
import { db, toPlain, toPlainList } from "./connection.js";
import type {
	EnabledModelRow,
	KbSourceRow,
	McpServerRow,
	McpTransport,
	ProviderConfigRow,
	SkillSourceRow,
	WorkspaceSkillOverrideRow,
} from "./types.js";

// ── MCP Servers ──

export function listMcpServersByWorkspace(workspaceId: string): McpServerRow[] {
	const rows = toPlainList<McpServerRow>(
		db
			.prepare(
				`SELECT * FROM mcp_servers
         WHERE workspace_id = ? OR is_global = 1
         ORDER BY CASE WHEN workspace_id = ? THEN 0 ELSE 1 END ASC, created_at ASC`,
			)
			.all(workspaceId, workspaceId),
	);
	// Deduplicate by server name (workspace-specific entry overrides a same-named global entry)
	const seenNames = new Set<string>();
	const out: McpServerRow[] = [];
	for (const row of rows) {
		const key = row.name.trim().toLowerCase();
		if (seenNames.has(key)) continue;
		seenNames.add(key);
		out.push(row);
	}
	return out;
}

export function listGlobalMcpServers(): McpServerRow[] {
	return toPlainList<McpServerRow>(
		db.prepare("SELECT * FROM mcp_servers WHERE is_global = 1 ORDER BY created_at ASC").all(),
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
	env?: Record<string, string>;
	url?: string | null;
	headers?: Record<string, string>;
	enabled?: boolean;
	is_global?: boolean;
}): McpServerRow {
	const id = `mcp_${crypto.randomUUID().slice(0, 10)}`;
	const now = Date.now();
	db.prepare(`
    INSERT INTO mcp_servers (id, workspace_id, name, transport, command, args_json, env_json, url, headers_json, enabled, is_global, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
		id,
		input.workspace_id,
		input.name.trim(),
		input.transport,
		input.command ?? null,
		JSON.stringify(input.args ?? []),
		JSON.stringify(input.env ?? {}),
		input.url ?? null,
		JSON.stringify(input.headers ?? {}),
		input.enabled === false ? 0 : 1,
		input.is_global ? 1 : 0,
		now,
		now,
	);
	return getMcpServerById(id)!;
}

export function updateMcpServer(
	id: string,
	patch: Partial<
		Pick<
			McpServerRow,
			| "name"
			| "transport"
			| "command"
			| "args_json"
			| "env_json"
			| "url"
			| "headers_json"
			| "enabled"
			| "is_global"
			| "disabled_tools_json"
		>
	>,
): McpServerRow | undefined {
	const cur = getMcpServerById(id);
	if (!cur) return undefined;
	const now = Date.now();
	db.prepare(`
    UPDATE mcp_servers
    SET name = ?, transport = ?, command = ?, args_json = ?, env_json = ?, url = ?, headers_json = ?, enabled = ?, is_global = ?, disabled_tools_json = ?, updated_at = ?
    WHERE id = ?
  `).run(
		patch.name ?? cur.name,
		patch.transport ?? cur.transport,
		patch.command !== undefined ? patch.command : cur.command,
		patch.args_json ?? cur.args_json,
		patch.env_json ?? cur.env_json ?? "{}",
		patch.url !== undefined ? patch.url : cur.url,
		patch.headers_json ?? cur.headers_json,
		patch.enabled ?? cur.enabled,
		patch.is_global !== undefined ? patch.is_global : (cur.is_global ?? 0),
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

export function updateMcpServerOAuth(id: string, oauthJson: string): McpServerRow | undefined {
	const cur = getMcpServerById(id);
	if (!cur) return undefined;
	db.prepare("UPDATE mcp_servers SET oauth_json = ?, updated_at = ? WHERE id = ?").run(oauthJson, Date.now(), id);
	return getMcpServerById(id);
}

export function deleteMcpServerRow(id: string): boolean {
	const info = db.prepare("DELETE FROM mcp_servers WHERE id = ?").run(id);
	return Number(info.changes) > 0;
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

export function updateSkillSourceRootPath(id: string, rootPath: string): void {
	db.prepare("UPDATE skill_sources SET root_path = ? WHERE id = ?").run(rootPath, id);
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
