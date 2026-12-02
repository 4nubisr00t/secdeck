import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { McpAutoHttpClient } from "../hanako/core/mcp/clients/http-client.js";
import { McpStdioClient } from "../hanako/core/mcp/clients/stdio-client.js";
import { type McpServerRow, listMcpServersByWorkspace } from "./db.js";

export interface McpToolSchema {
	name: string;
	description?: string;
	inputSchema?: Record<string, unknown>;
}

export interface McpServerRuntimeState {
	server: McpServerRow;
	connected: boolean;
	tools: McpToolSchema[];
	disabledTools: string[];
	error: string | null;
}

function parseDisabledTools(server: McpServerRow): string[] {
	try {
		const raw = JSON.parse(server.disabled_tools_json || "[]");
		return Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
	} catch {
		return [];
	}
}

interface McpClientAdapter {
	listTools(): Promise<McpToolSchema[]>;
	callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
	close(): Promise<void>;
}

function safeName(raw: string): string {
	return raw.replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "tool";
}

function formatMcpResultText(result: unknown): string {
	if (!result || typeof result !== "object") return String(result ?? "");
	const r = result as { content?: Array<{ type?: string; text?: string }> };
	if (Array.isArray(r.content)) {
		const texts = r.content
			.map((c) => (c?.type === "text" && typeof c.text === "string" ? c.text : JSON.stringify(c)))
			.filter(Boolean);
		if (texts.length > 0) return texts.join("\n");
	}
	return JSON.stringify(result, null, 2);
}

export class McpManager {
	private active = new Map<string, { client: McpClientAdapter; tools: McpToolSchema[]; error: string | null }>();

	async connectServer(server: McpServerRow, cwd: string): Promise<McpServerRuntimeState> {
		const disabledTools = parseDisabledTools(server);
		await this.disconnectServer(server.id);
		if (!server.enabled) {
			return { server, connected: false, tools: [], disabledTools, error: null };
		}

		try {
			let client: McpClientAdapter;
			if (server.transport === "stdio") {
				if (!server.command) throw new Error("Missing command for stdio MCP server");
				const args = JSON.parse(server.args_json || "[]") as string[];
				const stdio = new McpStdioClient({
					id: server.id,
					name: server.name,
					command: server.command,
					args,
					cwd,
				});
				await stdio.start();
				client = {
					listTools: async () => (await stdio.listTools()) as McpToolSchema[],
					callTool: async (name, callArgs) => stdio.callTool(name, callArgs),
					close: async () => stdio.stop(),
				};
			} else {
				if (!server.url) throw new Error("Missing URL for HTTP MCP server");
				const headers = JSON.parse(server.headers_json || "{}") as Record<string, string>;
				const http = new McpAutoHttpClient({
					id: server.id,
					name: server.name,
					url: server.url,
					headers,
				});
				await http.start();
				client = {
					listTools: async () => (await http.listTools()) as McpToolSchema[],
					callTool: async (name, callArgs) => http.callTool(name, callArgs),
					close: async () => http.stop(),
				};
			}

			const tools = await client.listTools();
			this.active.set(server.id, { client, tools, error: null });
			return { server, connected: true, tools, disabledTools, error: null };
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.active.set(server.id, {
				client: {
					listTools: async () => [],
					callTool: async () => {
						throw new Error(msg);
					},
					close: async () => {},
				},
				tools: [],
				error: msg,
			});
			return { server, connected: false, tools: [], disabledTools, error: msg };
		}
	}

	async disconnectServer(serverId: string): Promise<void> {
		const existing = this.active.get(serverId);
		if (existing) {
			this.active.delete(serverId);
			await existing.client.close();
		}
	}

	async ensureWorkspaceServers(workspaceId: string, cwd: string): Promise<McpServerRuntimeState[]> {
		const rows = listMcpServersByWorkspace(workspaceId);
		const states: McpServerRuntimeState[] = [];
		for (const row of rows) {
			const disabledTools = parseDisabledTools(row);
			if (!row.enabled) {
				await this.disconnectServer(row.id);
				states.push({ server: row, connected: false, tools: [], disabledTools, error: null });
				continue;
			}
			const cur = this.active.get(row.id);
			if (cur && !cur.error) {
				states.push({ server: row, connected: true, tools: cur.tools, disabledTools, error: null });
			} else {
				states.push(await this.connectServer(row, cwd));
			}
		}
		return states;
	}

	listWorkspaceServerStates(workspaceId: string): McpServerRuntimeState[] {
		const rows = listMcpServersByWorkspace(workspaceId);
		return rows.map((server) => {
			const entry = this.active.get(server.id);
			return {
				server,
				connected: Boolean(server.enabled && entry && !entry.error),
				tools: entry?.tools ?? [],
				disabledTools: parseDisabledTools(server),
				error: entry?.error ?? null,
			};
		});
	}

	async getWorkspaceMcpTools(workspaceId: string, cwd: string): Promise<ToolDefinition[]> {
		const states = await this.ensureWorkspaceServers(workspaceId, cwd);
		const defs: ToolDefinition[] = [];

		for (const st of states) {
			if (!st.connected) continue;
			const entry = this.active.get(st.server.id);
			if (!entry) continue;

			const disabledSet = new Set(st.disabledTools);
			const prefix = safeName(st.server.name);
			for (const tool of st.tools) {
				if (disabledSet.has(tool.name)) continue;
				const fullName = `mcp__${prefix}__${safeName(tool.name)}`;
				const schema = Type.Unsafe<Record<string, unknown>>(
					tool.inputSchema ?? { type: "object", properties: {} },
				);
				const def = defineTool({
					name: fullName,
					label: `${st.server.name}: ${tool.name}`,
					description: tool.description || `MCP tool ${tool.name} from ${st.server.name}`,
					parameters: schema,
					async execute(_toolCallId, params) {
						try {
							const res = await entry.client.callTool(tool.name, params ?? {});
							const text = formatMcpResultText(res);
							const isErr = Boolean(res && typeof res === "object" && (res as { isError?: boolean }).isError);
							return {
								content: [{ type: "text", text }],
								details: { ok: !isErr, server: st.server.name, tool: tool.name },
								isError: isErr,
							};
						} catch (err) {
							return {
								content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
								details: { ok: false, server: st.server.name, tool: tool.name },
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
}
