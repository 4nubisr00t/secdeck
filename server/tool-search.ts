import { ignoreExpectedError } from "./ignore-expected-error.js";
import * as fs from "node:fs";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { filterToolOutputText } from "./runtime/tool-output-spill.js";

const DEFAULT_DIRECT_MCP_LIMIT = 4;
export const MAX_RECOMMENDED_DIRECT_CUSTOM_TOOLS = 25;

export interface ToolSearchPartition {
	/** Tools exposed directly in the model's active tool list. */
	directTools: ToolDefinition[];
	/** Dynamic `tool_search` (and `tool_invoke` when deferredCount > 0) tools. */
	searchTools: ToolDefinition[];
	/** Number of overflow / lazy tools deferred behind `tool_search` + `tool_invoke`. */
	deferredCount: number;
	/** Names of all deferred tools (for observability and tests). */
	deferredNames: string[];
}

function tokenize(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[\s,._:/-]+/)
		.map((s) => s.trim())
		.filter((s) => s.length >= 2);
}

function summarizeParameters(parameters: unknown): string {
	if (!parameters || typeof parameters !== "object") return "{}";
	const schema = parameters as {
		properties?: Record<string, { type?: string; description?: string }>;
		required?: string[];
	};
	if (!schema.properties || typeof schema.properties !== "object") return "{}";
	const reqSet = new Set(Array.isArray(schema.required) ? schema.required : []);
	const parts = Object.entries(schema.properties).map(([k, v]) => {
		const req = reqSet.has(k) ? "*" : "";
		const typ = v?.type || "any";
		return `${k}${req}:${typ}`;
	});
	return `{ ${parts.join(", ")} }`;
}

export function scoreToolMatch(tool: { name: string; description?: string; label?: string }, query: string): number {
	const q = query.trim().toLowerCase();
	if (!q) return 1;
	const name = tool.name.toLowerCase();
	const desc = (tool.description || "").toLowerCase();
	const label = (tool.label || "").toLowerCase();
	let score = 0;

	if (name === q) score += 20;
	if (name.includes(q)) score += 10;
	if (desc.includes(q)) score += 5;
	if (label.includes(q)) score += 4;

	for (const tok of tokenize(q)) {
		if (name.includes(tok)) score += 4;
		if (desc.includes(tok)) score += 2;
		if (label.includes(tok)) score += 1.5;
	}
	return score;
}

/**
 * Keeps the active direct tool table lean (<= 25 tools including search meta/MCP lazy primitives) while exposing
 * ALL domain, browser, legacy, and MCP tools on demand via `tool_search` + `tool_invoke`.
 * Protects LLM prompt cache stability, tool-selection accuracy, and context budget.
 */
function scoreDirectMcpPriority(tool: ToolDefinition): number {
	const name = tool.name.toLowerCase();
	// High-leverage RE/Pwn/CTF action tools should be promoted to direct slots ahead of
	// generic counting or metadata tools, while generic names keep exact insertion order (score 0).
	if (/(?:get_decompilation|decompile_function|decompile$)/.test(name)) return 100;
	if (/(?:import_file|analyze_program|open_program)/.test(name)) return 95;
	if (/(?:get_functions$|list_functions|search_decompilation)/.test(name)) return 90;
	if (/(?:get_strings$|list_project_files|find_cross_references|get_xrefs|xrefs)/.test(name)) return 88;
	if (/(?:load_executable|execute_command|start_debug|launch_gdb|execute_gdb)/.test(name)) return 94;
	if (/(?:breakpoint_set|debug_run|inspect_registers|vmmap|cyclic_find)/.test(name)) return 89;
	if (/(?:list_challenges|get_challenge|submit_flag|start_instance)/.test(name)) return 86;
	return 0;
}

function mcpServerPrefix(toolName: string): string {
	const m = /^mcp__([^_]+(?:_[^_]+)*?)__/.exec(toolName);
	return m ? m[1] : "_default";
}

function selectDirectMcpTools(mcpTools: ToolDefinition[], limit: number): {
	directMcp: ToolDefinition[];
	deferredMcp: ToolDefinition[];
} {
	if (limit <= 0 || mcpTools.length <= limit) {
		return { directMcp: mcpTools.slice(0, Math.max(0, limit)), deferredMcp: mcpTools.slice(Math.max(0, limit)) };
	}

	const anyPrioritized = mcpTools.some((t) => scoreDirectMcpPriority(t) > 0);
	if (!anyPrioritized) {
		return { directMcp: mcpTools.slice(0, limit), deferredMcp: mcpTools.slice(limit) };
	}

	// Group by MCP server prefix, sort each server's tools stably by priority, then round-robin pick
	const groups = new Map<string, Array<{ tool: ToolDefinition; idx: number; score: number }>>();
	mcpTools.forEach((tool, idx) => {
		const prefix = mcpServerPrefix(tool.name);
		const arr = groups.get(prefix) ?? [];
		arr.push({ tool, idx, score: scoreDirectMcpPriority(tool) });
		groups.set(prefix, arr);
	});
	for (const arr of groups.values()) {
		arr.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
	}

	const pickedSet = new Set<ToolDefinition>();
	const directMcp: ToolDefinition[] = [];
	const groupLists = Array.from(groups.values());
	let round = 0;
	while (directMcp.length < limit) {
		let added = false;
		for (const arr of groupLists) {
			if (round < arr.length && directMcp.length < limit) {
				directMcp.push(arr[round].tool);
				pickedSet.add(arr[round].tool);
				added = true;
			}
		}
		if (!added) break;
		round += 1;
	}
	const deferredMcp = mcpTools.filter((t) => !pickedSet.has(t));
	return { directMcp, deferredMcp };
}

export function buildDynamicToolSearch(opts: {
	coreTools: ToolDefinition[];
	deferredTools?: ToolDefinition[];
	/** Deprecated: MCP tools are never injected as direct schemas; use lazy MCP 4-step tools. */
	mcpTools?: ToolDefinition[];
	maxDirectMcp?: number;
}): ToolSearchPartition {
	const directNames = new Set<string>(opts.coreTools.map((t) => t.name));
	const allDeferred: ToolDefinition[] = [];
	const seenDeferred = new Set<string>();
	for (const tool of [...(opts.deferredTools ?? [])]) {
		if (directNames.has(tool.name) || seenDeferred.has(tool.name)) continue;
		seenDeferred.add(tool.name);
		allDeferred.push(tool);
	}

	const fullCatalog: Array<{ tool: ToolDefinition; deferred: boolean }> = [
		...opts.coreTools.map((tool) => ({ tool, deferred: false })),
		...allDeferred.map((tool) => ({ tool, deferred: true })),
	];

	const directMap = new Map<string, ToolDefinition>(opts.coreTools.map((t) => [t.name, t]));
	const deferredMap = new Map<string, ToolDefinition>(allDeferred.map((t) => [t.name, t]));

	const searchTool = defineTool({
		name: "tool_search",
		label: "Search Available Tools",
		description:
			allDeferred.length > 0
				? `Search across all ${fullCatalog.length} non-MCP workspace tools (including ${allDeferred.length} lazy domain/browser/toolpack tools) by keyword to inspect schemas. Execute deferred tools via tool_invoke. For MCP use list_mcps -> search_mcp_tools -> get_mcp_tool_schema -> call_mcp.`
				: `Search across all ${fullCatalog.length} workspace tools by keyword to locate the right capability and parameter schema.`,
		parameters: Type.Object({
			query: Type.String({
				description: "Keyword or capability to search (e.g., 'browser', 'ida', 'decompile', 'memory', 'workflow', 'codec').",
			}),
			limit: Type.Optional(Type.Number({ description: "Maximum results to return (default 10, max 25)." })),
		}),
		async execute(_toolCallId, params) {
			const maxRes = Math.min(25, Math.max(1, Math.floor(params.limit ?? 10)));
			const rawQuery = (params.query || "").trim();
			const isWildcard = rawQuery === "*" || rawQuery === "" || rawQuery.toLowerCase() === "all";
			const ranked = fullCatalog
				.map((entry) => ({
					entry,
					score: isWildcard ? 1 : scoreToolMatch(entry.tool, rawQuery),
				}))
				.filter((r) => r.score > 0)
				.sort((a, b) => b.score - a.score)
				.slice(0, maxRes);

			if (ranked.length === 0) {
				return {
					content: [{ type: "text", text: `No tools matched "${params.query}".` }],
					details: { count: 0, deferredCount: allDeferred.length },
				};
			}

			const lines = ranked.map(({ entry }) => {
				const modeTag = entry.deferred ? "[deferred -> use tool_invoke]" : "[direct]";
				const paramSig = summarizeParameters(entry.tool.parameters);
				return `- ${entry.tool.name} ${modeTag} ${paramSig}\n  ${entry.tool.description || ""}`;
			});
			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details: { count: ranked.length, deferredCount: allDeferred.length },
			};
		},
	}) as unknown as ToolDefinition;

	const searchTools: ToolDefinition[] = [searchTool];

	if (allDeferred.length > 0) {
		const invokeTool = defineTool({
			name: "tool_invoke",
			label: "Invoke Deferred Tool",
			description:
				"Invoke any deferred workspace/browser/domain/MCP tool discovered via tool_search by passing its exact tool name and arguments object. Optionally pass filter_regex to filter large JSON arrays or text lines before entering context.",
			parameters: Type.Object({
				name: Type.String({ description: "Exact deferred tool name returned by tool_search." }),
				arguments: Type.Optional(
					Type.Record(Type.String(), Type.Unknown(), {
						description: "JSON arguments object matching the tool's parameter schema.",
					}),
				),
				filter_regex: Type.Optional(
					Type.String({
						description:
							"Optional case-insensitive regex to filter large JSON list items or text lines before returning (prevents context bloat when paging catalogs/functions/strings).",
					}),
				),
			}),
			async execute(toolCallId, params, signal, onUpdate, ctx) {
				const target = deferredMap.get(params.name) ?? directMap.get(params.name);
				if (!target) {
					return {
						content: [
							{
								type: "text",
								text: `Tool "${params.name}" not found. Call tool_search first to find the exact tool name.`,
							},
						],
						details: { ok: false, name: params.name },
						isError: true,
					};
				}
				const argsObj = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
				const schema = target.parameters as
					| { properties?: Record<string, { type?: string }>; required?: string[]; additionalProperties?: boolean }
					| undefined;
				if (schema?.properties && typeof schema.properties === "object") {
					const allowedKeys = new Set(Object.keys(schema.properties));
					const unknownKeys = Object.keys(argsObj).filter((k) => !allowedKeys.has(k));
					const missingReq = (Array.isArray(schema.required) ? schema.required : []).filter(
						(k) => !(k in argsObj) || argsObj[k] === undefined,
					);
					if (missingReq.length > 0 || (unknownKeys.length > 0 && schema.additionalProperties === false)) {
						const sig = summarizeParameters(target.parameters);
						const problems: string[] = [];
						if (missingReq.length > 0) problems.push(`missing required: ${missingReq.join(", ")}`);
						if (unknownKeys.length > 0) problems.push(`unknown properties: ${unknownKeys.join(", ")}`);
						return {
							content: [
								{
									type: "text",
									text: `Invalid arguments for "${params.name}" (${problems.join("; ")}). Expected schema: ${sig}`,
								},
							],
							details: { ok: false, name: params.name, validationError: true },
							isError: true,
						};
					}
				}
				const res = await target.execute(toolCallId, argsObj, signal, onUpdate, ctx);
				// Auto-attach exact schema when an upstream MCP server rejects arguments so the model fixes it in 1 step
				const textBlocks = Array.isArray(res?.content)
					? res.content
							.filter((c): c is { type: "text"; text: string } => Boolean(c && c.type === "text" && typeof c.text === "string"))
							.map((c) => c.text)
							.join("\n")
					: "";
				if (/validation failed|not defined in the schema|missing required|unknown parameter|invalid arguments/i.test(textBlocks)) {
					const sig = summarizeParameters(target.parameters);
					return {
						...res,
						content: [
							...(Array.isArray(res?.content) ? res.content : []),
							{ type: "text", text: `\n[Schema Hint for ${params.name}]: ${sig}` },
						],
						isError: true,
					};
				}

				const filterRegex = typeof params.filter_regex === "string" ? params.filter_regex.trim() : "";
				const resIsError = Boolean((res as { isError?: boolean } | undefined)?.isError);
				if (filterRegex && !resIsError) {
					const detailsObj = (res?.details && typeof res.details === "object" ? res.details : {}) as Record<string, unknown>;
					let sourceText = textBlocks;
					const spilledPath = typeof detailsObj.spilledFilePath === "string" ? detailsObj.spilledFilePath : "";
					if (spilledPath && fs.existsSync(spilledPath)) {
						try {
							sourceText = fs.readFileSync(spilledPath, "utf8");
						} catch (err) {
							ignoreExpectedError("tool-search: spilled file unreadable; falling back to inline text", err);
						}
					}
					const filtered = filterToolOutputText(sourceText, filterRegex);
					const spilledNote =
						typeof detailsObj.spilledRelPath === "string"
							? `\n[完整原始输出已保留于 \`${detailsObj.spilledRelPath}\`]`
							: "";
					return {
						...res,
						content: [{ type: "text", text: `${filtered.text}${spilledNote}` }],
						details: {
							...detailsObj,
							filtered: true,
							filterRegex,
							filterMatched: filtered.matchedCount,
							filterTotal: filtered.totalCount,
						},
						isError: !filtered.ok,
					};
				}
				return res;
			},
		}) as unknown as ToolDefinition;
		searchTools.push(invokeTool);
	}

	return {
		directTools: [...opts.coreTools],
		searchTools,
		deferredCount: allDeferred.length,
		deferredNames: allDeferred.map((t) => t.name),
	};
}
