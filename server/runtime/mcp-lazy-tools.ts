import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { listMcpServersByWorkspace } from "../db.js";
import { type McpManager, formatMcpResultText } from "../mcp-manager.js";
import { type SpillPolicy } from "./spill-policy.js";

export interface LazyMcpToolOptions {
	workspaceId: string;
	cwd: string;
	workspaceRootDir?: string;
	mcpManager: McpManager;
	spillPolicy?: SpillPolicy;
}

export function hasEnabledMcpServers(workspaceId: string): boolean {
	return listMcpServersByWorkspace(workspaceId).some((s) => Boolean(s.enabled));
}

function jsonText(value: unknown): string {
	return JSON.stringify(value, null, 2);
}

/** Strix-style 4-step lazy MCP surface: list_mcps -> search_mcp_tools -> get_mcp_tool_schema -> call_mcp. */
export function createLazyMcpTools(opts: LazyMcpToolOptions): ToolDefinition[] {
	const { workspaceId, cwd, workspaceRootDir, mcpManager, spillPolicy } = opts;

	const listTool = defineTool({
		name: "list_mcps",
		label: "List MCP Connections",
		description:
			"List available MCP connections (id, name, description, tool_count, state, dead). Returns no tool schemas; call search_mcp_tools next.",
		parameters: Type.Object({}),
		async execute(): Promise<any> {
			const connections = await mcpManager.listLazyMcpConnections(workspaceId);
			return {
				content: [{ type: "text" as const, text: jsonText({ connections }) }],
				details: { connections },
			};
		},
	}) as unknown as ToolDefinition;

	const searchTool = defineTool({
		name: "search_mcp_tools",
		label: "Search MCP Tools",
		description:
			"Lazily connect one MCP connection and search its tools by keyword; returns candidate names and short descriptions only (no schema).",
		parameters: Type.Object({
			connection: Type.String({ description: "Connection id/name from list_mcps." }),
			query: Type.String({ description: "Capability keywords, e.g. 'decompile function' or 'page snapshot'." }),
			limit: Type.Optional(Type.Number({ description: "Maximum candidates (default 8, max 20)." })),
		}),
		async execute(_id, params): Promise<any> {
			try {
				const matches = await mcpManager.searchLazyMcpTools(
					workspaceId,
					params.connection,
					params.query,
					params.limit ?? 8,
					cwd,
				);
				const payload = { connection: params.connection, query: params.query, matches };
				return {
					content: [{ type: "text" as const, text: jsonText(payload) }],
					details: payload,
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text" as const, text: message }],
					details: { ok: false, error: message },
					isError: true,
				};
			}
		},
	}) as unknown as ToolDefinition;

	const schemaTool = defineTool({
		name: "get_mcp_tool_schema",
		label: "Get MCP Tool Schema",
		description: "Fetch the complete JSON input schema for one selected MCP tool.",
		parameters: Type.Object({
			connection: Type.String({ description: "Connection id/name from list_mcps." }),
			tool: Type.String({ description: "Exact tool name returned by search_mcp_tools." }),
		}),
		async execute(_id, params): Promise<any> {
			try {
				const schema = await mcpManager.getLazyMcpToolSchema(workspaceId, params.connection, params.tool, cwd);
				return {
					content: [{ type: "text" as const, text: jsonText(schema) }],
					details: schema,
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text" as const, text: message }],
					details: { ok: false, error: message },
					isError: true,
				};
			}
		},
	}) as unknown as ToolDefinition;

	const callTool = defineTool({
		name: "call_mcp",
		label: "Call MCP Tool",
		description:
			"Call one tool on one MCP connection using arguments matching get_mcp_tool_schema. Large results pass through SpillPolicy.",
		parameters: Type.Object({
			connection: Type.String({ description: "Connection id/name from list_mcps." }),
			tool: Type.String({ description: "Exact tool name returned by search_mcp_tools." }),
			arguments: Type.Optional(Type.Unknown({ description: "Tool arguments object (or JSON string decoding to an object)." })),
		}),
		async execute(_id, params): Promise<any> {
			let args: Record<string, unknown> = {};
			if (typeof params.arguments === "string") {
				const trimmed = params.arguments.trim();
				if (trimmed) {
					try {
						const parsed = JSON.parse(trimmed);
						if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
						args = parsed as Record<string, unknown>;
					} catch {
						return {
							content: [{ type: "text" as const, text: `Invalid arguments for ${params.connection}/${params.tool}: expected a JSON object.` }],
							details: { ok: false, validationError: true },
							isError: true,
						};
					}
				}
			} else if (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)) {
				args = params.arguments as Record<string, unknown>;
			} else if (params.arguments !== undefined && params.arguments !== null) {
				return {
					content: [{ type: "text" as const, text: `Invalid arguments for ${params.connection}/${params.tool}: expected an object.` }],
					details: { ok: false, validationError: true },
					isError: true,
				};
			}
			try {
				const state = await mcpManager.ensureLazyServer(workspaceId, params.connection, cwd);
				const disabled = new Set(state.disabledTools);
				const wanted = String(params.tool || "").trim();
				const match = state.tools.find(
					(t) =>
						!disabled.has(t.name) &&
						(t.name === wanted || t.name.toLowerCase() === wanted.toLowerCase() || wanted.endsWith(`__${t.name}`)),
				);
				if (!match) {
					throw new Error(`Unknown tool "${params.tool}" on MCP connection "${params.connection}".`);
				}
				const result = await mcpManager.callServerTool(state.server.id, match.name, args, cwd);
				const rawText = formatMcpResultText(result);
				const isError = Boolean(result && typeof result === "object" && (result as { isError?: boolean }).isError);
				const spillContext = workspaceRootDir
					? { workingDir: cwd, workspaceRootDir }
					: { workspaceRootDir: cwd };
				const policy = spillPolicy?.apply("call_mcp", rawText, spillContext);
				const text = policy?.spilled ? policy.text : rawText;
				return {
					content: [{ type: "text" as const, text }],
					details: {
						ok: !isError,
						connection: state.server.id,
						tool: match.name,
						...(policy?.spilled
							? {
									spilled: true,
									spilledFilePath: policy.filePath,
									spilledRelPath: policy.filePath,
									omittedBytes: policy.omittedBytes,
								}
							: {}),
					},
					...(isError ? { isError: true } : {}),
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text" as const, text: message }],
					details: { ok: false, connection: params.connection, tool: params.tool, error: message },
					isError: true,
				};
			}
		},
	}) as unknown as ToolDefinition;

	return [listTool, searchTool, schemaTool, callTool];
}
