import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { McpHttpError } from "../hanako/core/mcp/clients/http-client.js";
import {
	type McpServerRow,
	getMcpServerById,
	listMcpServersByWorkspace,
	updateMcpServerOAuth,
	updateMcpServerProbe,
} from "./db.js";
import type { FoxProfileManager } from "./foxprofile-manager.js";
import {
	callFoxProfileVirtualTool,
	FOXPROFILE_VIRTUAL_CONNECTION_ID,
	FOXPROFILE_VIRTUAL_TOOLS,
} from "./runtime/foxprofile-mcp-adapter.js";
import { spillLargeToolOutput } from "./runtime/tool-output-spill.js";
import type {
	McpErrorInfo,
	McpProbeAllFailure,
	McpProbeAllResult,
	McpProbeSnapshot,
} from "./types-mcp.js";
import type {
	McpClientAdapter,
	McpOAuthCallbackResult,
	McpOAuthStartResult,
	McpProbeAllOptions,
	McpProbeOptions,
	McpProbeResult,
	McpServerRuntimeState,
	McpToolSchema,
	PendingMcpOAuthSession,
} from "./mcp/types.js";
import {
	clampConcurrency,
	extractWwwAuthenticate,
	formatMcpResultText,
	hasStaticAuthorizationHeader,
	ignoreExpectedError,
	parseDisabledTools,
	runWithConcurrency,
	safeName,
} from "./mcp/shared.js";
import {
	classifyProbeError,
	failureSnapshot,
	parseProbeSnapshot,
	snapshotFromTools,
} from "./mcp/probe-snapshot.js";
import {
	type McpAuthHooks,
	type OpenedStdioClient,
	defaultMcpHttpFetch,
	isRecoverableMcpDisconnectText,
	openHttpClient,
	openStdioClient,
	probeHttpTransport,
	probeStdioTransport,
} from "./mcp/transport-connect.js";
import {
	type McpOAuthFlowState,
	buildClearedOAuthRecord,
	completeOAuthCallback,
	getOAuthAccessToken,
	markOAuthRequired,
	parseStoredOAuth,
	refreshOAuthAccessToken,
	startOAuthLogin,
	summarizeOAuthState,
} from "./mcp/oauth-flow.js";

export type {
	McpToolSchema,
	McpServerRuntimeState,
	McpOAuthStartResult,
	McpOAuthCallbackResult,
	McpProbeOptions,
	McpProbeAllOptions,
	McpProbeResult,
	McpProbeErrorContext,
} from "./mcp/types.js";
export { createMcpHttpFetch } from "./mcp/transport-connect.js";
export { formatMcpResultText };
export { parseProbeSnapshot, classifyProbeError };

export class McpManager {
	private active = new Map<
		string,
		{ client: McpClientAdapter; transport: "stdio" | "http"; tools: McpToolSchema[]; error: string | null }
	>();
	private connectInFlight = new Map<string, Promise<McpServerRuntimeState>>();
	private stdioCallChains = new Map<string, Promise<void>>();
	private pendingOAuth = new Map<string, PendingMcpOAuthSession>();
	private refreshInFlight = new Map<string, Promise<string | null>>();
	private refreshCooldownUntil = new Map<string, number>();
	private foxProfileManager: FoxProfileManager | null = null;

	/** OAuth 模块共享同一份 pending 登录会话表与 refresh 单飞表。 */
	private get oauthFlow(): McpOAuthFlowState {
		return {
			pendingOAuth: this.pendingOAuth,
			refreshInFlight: this.refreshInFlight,
			refreshCooldownUntil: this.refreshCooldownUntil,
		};
	}

	setFoxProfileManager(manager: FoxProfileManager | null): void {
		this.foxProfileManager = manager;
	}

	private buildFoxProfileVirtualState(workspaceId: string): McpServerRuntimeState {
		const manager = this.foxProfileManager;
		if (!manager) throw new Error("FoxProfile manager is not configured.");
		const pub = manager.getPublicConfig();
		const now = Date.now();
		const server: McpServerRow = {
			id: FOXPROFILE_VIRTUAL_CONNECTION_ID,
			workspace_id: workspaceId,
			name: "foxprofile",
			transport: "http",
			command: null,
			args_json: "[]",
			env_json: "{}",
			url: pub.url,
			headers_json: "{}",
			enabled: 1,
			is_global: 0,
			disabled_tools_json: "[]",
			probe_status: "connected",
			last_probed_at: new Date(now).toISOString(),
			latency_ms: null,
			discovered_tools_json: JSON.stringify(
				FOXPROFILE_VIRTUAL_TOOLS.map((tool) => ({ name: tool.name, description: tool.description })),
			),
			last_error_json: "{}",
			created_at: now,
			updated_at: now,
		};
		return {
			server,
			connected: true,
			tools: FOXPROFILE_VIRTUAL_TOOLS,
			disabledTools: [],
			error: null,
			probeStatus: "connected",
			lastProbedAt: new Date(now).toISOString(),
			latencyMs: null,
			discoveredTools: FOXPROFILE_VIRTUAL_TOOLS.map((tool) => ({
				name: tool.name,
				description: tool.description,
			})),
			toolCount: FOXPROFILE_VIRTUAL_TOOLS.length,
			lastError: null,
			oauth: { status: "none", authorized: false, hasRefreshToken: false, expiresAt: null },
		};
	}

	private async runSerializedForServer<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
		const prev = this.stdioCallChains.get(serverId) ?? Promise.resolve();
		let release!: () => void;
		const next = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tail = prev.then(() => next);
		this.stdioCallChains.set(serverId, tail);
		await prev;
		try {
			return await fn();
		} finally {
			release();
			if (this.stdioCallChains.get(serverId) === tail) {
				this.stdioCallChains.delete(serverId);
			}
		}
	}

	private authHooksFor(serverId: string): McpAuthHooks {
		return {
			getAuthToken: () => this.getOAuthAccessToken(serverId),
			refreshAuthToken: () => this.refreshOAuthAccessToken(serverId),
		};
	}

	private markOAuthRequired(server: McpServerRow, err: unknown): void {
		markOAuthRequired(server, err);
	}

	private getOAuthAccessToken(serverId: string): Promise<string | null> {
		return getOAuthAccessToken(this.oauthFlow, serverId);
	}

	private refreshOAuthAccessToken(
		serverId: string,
		fetchImpl: typeof globalThis.fetch = defaultMcpHttpFetch,
	): Promise<string | null> {
		return refreshOAuthAccessToken(this.oauthFlow, serverId, fetchImpl);
	}

	async startOAuthLogin(
		server: McpServerRow,
		redirectUri: string,
		opts: { fetchImpl?: typeof globalThis.fetch } = {},
	): Promise<McpOAuthStartResult> {
		return startOAuthLogin(this.oauthFlow, server, redirectUri, opts);
	}

	async completeOAuthCallback(input: {
		state: string;
		code?: string;
		error?: string;
		errorDescription?: string;
		resolveCwd?: (workspaceId: string) => string;
		fetchImpl?: typeof globalThis.fetch;
	}): Promise<McpOAuthCallbackResult> {
		return completeOAuthCallback(this.oauthFlow, input, (row, cwd) => this.connectServer(row, cwd));
	}

	async disconnectOAuth(serverId: string): Promise<McpServerRuntimeState | undefined> {
		const row = getMcpServerById(serverId);
		if (!row) return undefined;
		await this.disconnectServer(serverId);
		const cleared = buildClearedOAuthRecord(parseStoredOAuth(row.oauth_json));
		const updated = updateMcpServerOAuth(serverId, JSON.stringify(cleared)) ?? row;
		const snapshot: McpProbeSnapshot = {
			probeStatus: "unverified",
			lastProbedAt: null,
			latencyMs: null,
			discoveredTools: [],
			toolCount: 0,
			lastError: null,
		};
		const persisted = this.persistSnapshot(serverId, snapshot) ?? updated;
		return this.buildState(persisted, snapshot);
	}

	private persistSnapshot(serverId: string, snapshot: McpProbeSnapshot): McpServerRow | undefined {
		return updateMcpServerProbe(serverId, {
			probeStatus: snapshot.probeStatus,
			lastProbedAt: snapshot.lastProbedAt,
			latencyMs: snapshot.latencyMs,
			discoveredToolsJson: JSON.stringify(snapshot.discoveredTools ?? []),
			lastErrorJson: snapshot.lastError ? JSON.stringify(snapshot.lastError) : "{}",
		});
	}

	private buildState(server: McpServerRow, snapshotOverride?: McpProbeSnapshot): McpServerRuntimeState {
		const snapshot = snapshotOverride ?? parseProbeSnapshot(server);
		const disabledTools = parseDisabledTools(server);
		const entry = this.active.get(server.id);
		const liveTools = entry && !entry.error && entry.tools.length > 0 ? entry.tools : null;
		const tools: McpToolSchema[] =
			liveTools ??
			snapshot.discoveredTools.map((tool) => {
				const schema: McpToolSchema = { name: tool.name };
				if (tool.description) schema.description = tool.description;
				return schema;
			});
		return {
			server: sanitizeServerRow(server),
			connected: Boolean(server.enabled && snapshot.probeStatus === "connected"),
			tools,
			disabledTools,
			error: entry?.error ?? snapshot.lastError?.message ?? null,
			probeStatus: snapshot.probeStatus,
			lastProbedAt: snapshot.lastProbedAt,
			latencyMs: snapshot.latencyMs,
			discoveredTools: snapshot.discoveredTools,
			toolCount: snapshot.toolCount,
			lastError: snapshot.lastError,
			oauth: summarizeOAuthState(server, snapshot),
		};
	}

	async connectServer(server: McpServerRow, cwd: string): Promise<McpServerRuntimeState> {
		const existingConnect = this.connectInFlight.get(server.id);
		if (existingConnect) {
			return existingConnect;
		}
		const work = this.connectServerInternal(server, cwd);
		this.connectInFlight.set(server.id, work);
		try {
			return await work;
		} finally {
			if (this.connectInFlight.get(server.id) === work) {
				this.connectInFlight.delete(server.id);
			}
		}
	}

	private async connectServerInternal(server: McpServerRow, cwd: string): Promise<McpServerRuntimeState> {
		await this.disconnectServer(server.id);
		if (!server.enabled) {
			return this.buildState(server);
		}

		const startedAt = Date.now();
		let startedStdio: OpenedStdioClient | null = null;
		try {
			let client: McpClientAdapter;
			if (server.transport === "stdio") {
				if (!server.command) throw new Error("Missing command for stdio MCP server");
				const opened = await openStdioClient(server, cwd, {
					onClose: ({ expected, client: closedClient }) => {
						if (!expected) {
							const cur = this.active.get(server.id);
							if (cur && cur.client === closedClient) {
								this.active.delete(server.id);
							}
						}
					},
				});
				startedStdio = opened;
				client = opened.client;
			} else {
				if (!server.url) throw new Error("Missing URL for HTTP MCP server");
				client = await openHttpClient(server, this.authHooksFor(server.id));
			}

			const tools = await client.listTools();
			const latencyMs = Date.now() - startedAt;
			this.active.set(server.id, { client, transport: server.transport, tools, error: null });
			const snapshot = snapshotFromTools(tools, latencyMs, new Date().toISOString());
			const row = this.persistSnapshot(server.id, snapshot) ?? getMcpServerById(server.id) ?? server;
			return this.buildState(row, snapshot);
		} catch (err) {
			if (startedStdio) {
				await startedStdio.shutdown().catch((shutdownErr: unknown) => {
					ignoreExpectedError("mcp.connect.shutdownStdio", shutdownErr);
				});
			}
			this.markOAuthRequired(server, err);
			const wwwAuth = extractWwwAuthenticate(err);
			const isOAuth401 =
				server.transport === "http" &&
				((err instanceof McpHttpError && err.status === 401) || /bearer|resource_metadata/i.test(wwwAuth));
			const msg = isOAuth401 && !hasStaticAuthorizationHeader(server)
				? "需要 OAuth 授权登录（HTTP 401），请点击「OAuth 授权」完成连接"
				: err instanceof Error
					? err.message
					: String(err);
			this.active.set(server.id, {
				client: {
					listTools: async () => [],
					callTool: async () => {
						throw new Error(msg);
					},
					close: async () => {},
				},
				transport: server.transport,
				tools: [],
				error: msg,
			});
			const info = classifyProbeError(err, {
				transport: server.transport,
				hasCommand: Boolean(server.command),
				hasUrl: Boolean(server.url),
			});
			if (isOAuth401 && !hasStaticAuthorizationHeader(server)) {
				info.category = "auth_failed";
				info.message = msg;
			}
			const snapshot = failureSnapshot(info, startedAt);
			const row = this.persistSnapshot(server.id, snapshot) ?? getMcpServerById(server.id) ?? server;
			return this.buildState(row, snapshot);
		}
	}

	async disconnectServer(serverId: string): Promise<void> {
		const existing = this.active.get(serverId);
		if (existing) {
			this.active.delete(serverId);
			await existing.client.close();
		}
	}

	async disconnectAll(): Promise<void> {
		const ids = Array.from(this.active.keys());
		await Promise.allSettled(ids.map((id) => this.disconnectServer(id)));
	}

	async ensureWorkspaceServers(workspaceId: string, cwd: string): Promise<McpServerRuntimeState[]> {
		const rows = listMcpServersByWorkspace(workspaceId);
		const states: McpServerRuntimeState[] = [];
		for (const row of rows) {
			if (!row.enabled) {
				// 停用：只断开，不改变持久化快照
				await this.disconnectServer(row.id);
				states.push(this.buildState(row));
				continue;
			}
			const cur = this.active.get(row.id);
			if (cur && !cur.error) {
				states.push(this.buildState(row));
			} else {
				states.push(await this.connectServer(row, cwd));
			}
		}
		return states;
	}

	listWorkspaceServerStates(workspaceId: string): McpServerRuntimeState[] {
		const rows = listMcpServersByWorkspace(workspaceId);
		return rows.map((server) => this.buildState(server));
	}

	/** Lazy MCP discovery (Strix-style): list connections without any tool schemas. */
	async listLazyMcpConnections(workspaceId: string): Promise<Array<{
		id: string;
		name: string;
		description: string;
		tool_count: number | null;
		state: string;
		dead: boolean;
	}>> {
		// Disabled MCP servers must never surface as available connections (avoids dead-end probing).
		const rows = listMcpServersByWorkspace(workspaceId).filter((row) => Boolean(row.enabled));
		const connections = rows.map((row) => {
			const active = this.active.get(row.id);
			const state = this.buildState(row);
			const connected = Boolean(active && !active.error && row.enabled);
			const disabled = new Set(state.disabledTools);
			const liveCount = connected ? state.tools.filter((t) => !disabled.has(t.name)).length : null;
			const persistedCount = state.discoveredTools.length;
			const dead = !row.enabled || Boolean(active?.error);
			const label = connected ? "ready" : dead ? "dead" : "idle";
			const desc =
				row.transport === "http"
					? `HTTP MCP ${row.url || row.name}`
					: `stdio MCP ${row.command || row.name}`;
			return {
				id: row.id,
				name: row.name,
				description: desc,
				tool_count: liveCount ?? (persistedCount > 0 ? persistedCount : null),
				state: label,
				dead,
			};
		});
		if (this.foxProfileManager) {
			try {
				const status = await this.foxProfileManager.probeStatus();
				if (status.reachable) {
					connections.unshift({
						id: FOXPROFILE_VIRTUAL_CONNECTION_ID,
						name: "foxprofile",
						description:
							"FoxProfile shared browser (REST adapter; human takeover lock enforced; zero subprocess startup)",
						tool_count: FOXPROFILE_VIRTUAL_TOOLS.length,
						state: status.authorized === false ? "auth_required" : "ready",
						dead: false,
					});
				}
			} catch (err) {
				// FoxProfile probe failure simply omits the virtual connection（预期的降级路径）。
				ignoreExpectedError("mcp.lazy.foxprofileProbe", err);
			}
		}
		return connections;
	}

	private findLazyServerRow(workspaceId: string, connection: string): McpServerRow | undefined {
		const clean = String(connection || "").trim().toLowerCase();
		return listMcpServersByWorkspace(workspaceId).find(
			(row) =>
				row.id.toLowerCase() === clean ||
				row.name.toLowerCase() === clean ||
				safeName(row.name).toLowerCase() === clean,
		);
	}

	async ensureLazyServer(
		workspaceId: string,
		connection: string,
		cwd: string,
	): Promise<McpServerRuntimeState> {
		if (
			String(connection || "").trim().toLowerCase() === FOXPROFILE_VIRTUAL_CONNECTION_ID &&
			this.foxProfileManager
		) {
			const status = await this.foxProfileManager.probeStatus();
			if (!status.reachable) {
				throw new Error(`FoxProfile is not reachable: ${status.error || status.baseUrl}`);
			}
			return this.buildFoxProfileVirtualState(workspaceId);
		}
		const row = this.findLazyServerRow(workspaceId, connection);
		if (!row) throw new Error(`Unknown MCP connection "${connection}". Call list_mcps first.`);
		if (!row.enabled) throw new Error(`MCP connection "${row.name}" is disabled.`);
		const existing = this.active.get(row.id);
		if (existing && !existing.error) return this.buildState(row);
		return this.connectServer(row, cwd);
	}

	async searchLazyMcpTools(
		workspaceId: string,
		connection: string,
		query: string,
		limit: number,
		cwd: string,
	): Promise<Array<{ name: string; description: string; active: boolean }>> {
		const state = await this.ensureLazyServer(workspaceId, connection, cwd);
		const disabled = new Set(state.disabledTools);
		const tools = state.tools.filter((t) => !disabled.has(t.name));
		const terms = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
		const scored = tools.map((tool) => {
			const name = tool.name.toLowerCase();
			const desc = String(tool.description || "").toLowerCase();
			let score = 0;
			if (terms.length === 0) score = 1;
			for (const term of terms) {
				if (name === term) score += 60;
				else if (name.startsWith(term)) score += 35;
				else if (name.includes(term)) score += 25;
				else if (desc.includes(term)) score += 10;
			}
			return { tool, score };
		});
		let picked = scored.filter((s) => s.score > 0);
		if (picked.length === 0) picked = scored;
		picked.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
		return picked.slice(0, Math.max(1, Math.min(20, Math.floor(limit)))).map(({ tool }) => ({
			name: tool.name,
			description: String(tool.description || "").replace(/\s+/g, " ").trim().slice(0, 240),
			active: true,
		}));
	}

	async getLazyMcpToolSchema(
		workspaceId: string,
		connection: string,
		toolName: string,
		cwd: string,
	): Promise<{ connection: string; name: string; description: string; input_schema: Record<string, unknown> }> {
		const state = await this.ensureLazyServer(workspaceId, connection, cwd);
		const disabled = new Set(state.disabledTools);
		const wanted = String(toolName || "").trim();
		const match = state.tools.find(
			(t) =>
				!disabled.has(t.name) &&
				(t.name === wanted || t.name.toLowerCase() === wanted.toLowerCase() || wanted.endsWith(`__${t.name}`)),
		);
		if (!match) {
			throw new Error(`Unknown tool "${toolName}" on MCP connection "${connection}". Call search_mcp_tools first.`);
		}
		return {
			connection: state.server.id,
			name: match.name,
			description: String(match.description || "").trim(),
			input_schema: (match.inputSchema && typeof match.inputSchema === "object"
				? match.inputSchema
				: { type: "object", properties: {} }) as Record<string, unknown>,
		};
	}

	getConnectedServerSummaries(workspaceId: string): Array<{
		id: string;
		name: string;
		transport: "stdio" | "http";
		toolPrefix: string;
		toolCount: number;
		toolNames: string[];
		toolSignatures: Record<string, string>;
	}> {
		const states = this.listWorkspaceServerStates(workspaceId);
		const out: Array<{
			id: string;
			name: string;
			transport: "stdio" | "http";
			toolPrefix: string;
			toolCount: number;
			toolNames: string[];
			toolSignatures: Record<string, string>;
		}> = [];
		if (this.foxProfileManager?.getCachedStatus()?.reachable) {
			const prefix = "mcp__foxprofile__";
			out.push({
				id: FOXPROFILE_VIRTUAL_CONNECTION_ID,
				name: "foxprofile",
				transport: "http",
				toolPrefix: prefix,
				toolCount: FOXPROFILE_VIRTUAL_TOOLS.length,
				toolNames: FOXPROFILE_VIRTUAL_TOOLS.map((tool) => `${prefix}${safeName(tool.name)}`),
				toolSignatures: {},
			});
		}
		for (const st of states) {
			if (!st.connected) continue;
			const disabledSet = new Set(st.disabledTools);
			const prefix = safeName(st.server.name);
			const toolNames: string[] = [];
			const toolSignatures: Record<string, string> = {};
			for (const t of st.tools) {
				if (disabledSet.has(t.name)) continue;
				const fullName = `mcp__${prefix}__${safeName(t.name)}`;
				toolNames.push(fullName);
				const schema = t.inputSchema as
					| { properties?: Record<string, { type?: string }>; required?: string[] }
					| undefined;
				if (schema?.properties && typeof schema.properties === "object") {
					const reqSet = new Set(Array.isArray(schema.required) ? schema.required : []);
					const keys = Object.keys(schema.properties)
						.slice(0, 6)
						.map((k) => `${k}${reqSet.has(k) ? "*" : ""}`);
					if (keys.length > 0) toolSignatures[fullName] = `{${keys.join(",")}}`;
				}
			}
			if (toolNames.length === 0) continue;
			out.push({
				id: st.server.id,
				name: st.server.name,
				transport: st.server.transport,
				toolPrefix: `mcp__${prefix}__`,
				toolCount: toolNames.length,
				toolNames,
				toolSignatures,
			});
		}
		return out;
	}

	async callServerTool(
		serverId: string,
		toolName: string,
		params: Record<string, unknown>,
		cwd: string,
	): Promise<unknown> {
		if (serverId === FOXPROFILE_VIRTUAL_CONNECTION_ID && this.foxProfileManager) {
			return callFoxProfileVirtualTool(this.foxProfileManager, toolName, params);
		}
		const row = getMcpServerById(serverId);
		const transport = row?.transport ?? this.active.get(serverId)?.transport ?? "stdio";

		const invokeWithHeal = async (): Promise<unknown> => {
			for (let attempt = 0; attempt < 2; attempt += 1) {
				let entry = this.active.get(serverId);
				if (!entry || entry.error) {
					const latestRow = getMcpServerById(serverId);
					if (!latestRow || !latestRow.enabled) {
						throw new Error(`MCP server ${serverId} is not available or disabled`);
					}
					await this.connectServer(latestRow, cwd);
					entry = this.active.get(serverId);
				}
				if (!entry || entry.error) {
					throw new Error(entry?.error || `MCP server ${serverId} failed to connect`);
				}

				try {
					const res = await entry.client.callTool(toolName, params);
					const rawText = formatMcpResultText(res);
					const isErr = Boolean(res && typeof res === "object" && (res as { isError?: boolean }).isError);
					if (attempt === 0 && (isErr || rawText.trim() === "Connection closed") && isRecoverableMcpDisconnectText(rawText)) {
						console.warn(
							`[mcp:${serverId}] detected broken bridge response on "${toolName}" ("${rawText.slice(0, 120)}"), restarting MCP server and retrying once...`,
						);
						const latestRow = getMcpServerById(serverId);
						if (latestRow && latestRow.enabled) {
							await this.disconnectServer(serverId);
							await this.connectServer(latestRow, cwd);
							continue;
						}
					}
					return res;
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					if (attempt === 0 && isRecoverableMcpDisconnectText(msg)) {
						console.warn(
							`[mcp:${serverId}] call "${toolName}" failed with "${msg.slice(0, 140)}", restarting MCP server and retrying once...`,
						);
						const latestRow = getMcpServerById(serverId);
						if (latestRow && latestRow.enabled) {
							await this.disconnectServer(serverId);
							await this.connectServer(latestRow, cwd);
							continue;
						}
					}
					throw err;
				}
			}
			throw new Error(`MCP tool "${toolName}" failed after reconnect retry`);
		};

		// Serialize concurrent calls targeting the same stdio MCP server (e.g. ghidra-reva-mcp, pwndbg-mcp)
		// so parallel tool calls across turns/sessions/subagents queue cleanly instead of colliding on stateful bridges.
		if (transport === "stdio") {
			return this.runSerializedForServer(serverId, invokeWithHeal);
		}
		return invokeWithHeal();
	}

	async getWorkspaceMcpTools(workspaceId: string, cwd: string): Promise<ToolDefinition[]> {
		const states = await this.ensureWorkspaceServers(workspaceId, cwd);
		const defs: ToolDefinition[] = [];
		const manager = this;

		for (const st of states) {
			if (!st.connected) continue;
			const entry = this.active.get(st.server.id);
			if (!entry) continue;

			const disabledSet = new Set(st.disabledTools);
			const prefix = safeName(st.server.name);
			const serverId = st.server.id;
			const serverName = st.server.name;
			for (const tool of st.tools) {
				if (disabledSet.has(tool.name)) continue;
				const fullName = `mcp__${prefix}__${safeName(tool.name)}`;
				const schema = Type.Unsafe<Record<string, unknown>>(
					tool.inputSchema ?? { type: "object", properties: {} },
				);
				const def = defineTool({
					name: fullName,
					label: `${serverName}: ${tool.name}`,
					description: tool.description || `MCP tool ${tool.name} from ${serverName}`,
					parameters: schema,
					async execute(_toolCallId, params) {
						try {
							const res = await manager.callServerTool(
								serverId,
								tool.name,
								(params ?? {}) as Record<string, unknown>,
								cwd,
							);
							const rawText = formatMcpResultText(res);
							const isErr = Boolean(res && typeof res === "object" && (res as { isError?: boolean }).isError);
							const spilled = spillLargeToolOutput({
								text: rawText,
								toolName: `${serverName}_${tool.name}`,
								workspaceRootDir: cwd,
							});
							return {
								content: [{ type: "text", text: spilled.text }],
								details: {
									ok: !isErr,
									server: serverName,
									tool: tool.name,
									spilled: spilled.spilled,
									...(spilled.filePath ? { spilledFilePath: spilled.filePath, spilledRelPath: spilled.relPath } : {}),
									originalChars: spilled.originalChars,
								},
								isError: isErr,
							};
						} catch (err) {
							return {
								content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
								details: { ok: false, server: serverName, tool: tool.name },
								isError: true,
							};
						}
					},
				});
				defs.push(def as unknown as ToolDefinition);
			}
		}
		return defs;
	}

	// ── P0-1 探测引擎 ──

	async probeServer(server: McpServerRow, opts: McpProbeOptions = {}): Promise<McpProbeResult> {
		const startedAt = Date.now();
		const snapshot =
			server.transport === "http"
				? await probeHttpTransport(server, opts, startedAt, {
					...this.authHooksFor(server.id),
					markOAuthRequired: (err) => this.markOAuthRequired(server, err),
				})
				: await probeStdioTransport(server, opts, startedAt);
		const row = this.persistSnapshot(server.id, snapshot) ?? server;
		const state = this.buildState(row, snapshot);
		return { ...snapshot, state, snapshot };
	}

	async probeAllServers(workspaceId: string, opts: McpProbeAllOptions = {}): Promise<McpProbeAllResult> {
		const startedAt = Date.now();
		const concurrency = clampConcurrency(opts.concurrency);
		const rows = listMcpServersByWorkspace(workspaceId);
		const targets = rows.filter((row) => Boolean(row.enabled));
		const skipped = rows.length - targets.length;
		const failures: McpProbeAllFailure[] = [];
		let probed = 0;
		let okCount = 0;
		let failCount = 0;

		await runWithConcurrency(targets, concurrency, async (row) => {
			const result = await this.probeServer(row, { timeoutMs: opts.timeoutMs });
			probed += 1;
			if (result.snapshot.probeStatus === "connected" && !result.snapshot.lastError) {
				okCount += 1;
				return;
			}
			failCount += 1;
			failures.push({
				serverId: row.id,
				name: row.name,
				error:
					result.snapshot.lastError ??
					({ category: "unknown", message: result.state.error ?? "探测失败" } as McpErrorInfo),
			});
		});

		return {
			items: this.listWorkspaceServerStates(workspaceId),
			probed,
			okCount,
			failCount,
			skipped,
			failures,
			concurrency,
			durationMs: Date.now() - startedAt,
		};
	}

	/** probeAll 为 probeAllServers 的别名（路由可任选其一）。 */
	async probeAll(workspaceId: string, opts: McpProbeAllOptions = {}): Promise<McpProbeAllResult> {
		return this.probeAllServers(workspaceId, opts);
	}
}

function sanitizeServerRow(server: McpServerRow): McpServerRow {
	const copy: McpServerRow = { ...server };
	delete copy.oauth_json;
	return copy;
}
