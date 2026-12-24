import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";

const DEFAULT_DIRECT_MCP_LIMIT = 4;
export const MAX_RECOMMENDED_DIRECT_CUSTOM_TOOLS = 16;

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
 * Keeps the active direct tool table lean (<= 15 core custom tools) while exposing
 * ALL domain, browser, legacy, and MCP tools on demand via `tool_search` + `tool_invoke`.
 * Protects LLM prompt cache stability, tool-selection accuracy, and context budget.
 */
export function buildDynamicToolSearch(opts: {
	coreTools: ToolDefinition[];
	deferredTools?: ToolDefinition[];
	mcpTools: ToolDefinition[];
	maxDirectMcp?: number;
}): ToolSearchPartition {
	const limit = Math.max(0, opts.maxDirectMcp ?? DEFAULT_DIRECT_MCP_LIMIT);
	const directMcp = opts.mcpTools.slice(0, limit);
	const deferredMcp = opts.mcpTools.slice(limit);

	const directNames = new Set<string>([...opts.coreTools, ...directMcp].map((t) => t.name));
	const allDeferred: ToolDefinition[] = [];
	const seenDeferred = new Set<string>();
	for (const tool of [...(opts.deferredTools ?? []), ...deferredMcp]) {
		if (directNames.has(tool.name) || seenDeferred.has(tool.name)) continue;
		seenDeferred.add(tool.name);
		allDeferred.push(tool);
	}

	const fullCatalog: Array<{ tool: ToolDefinition; deferred: boolean }> = [
		...opts.coreTools.map((tool) => ({ tool, deferred: false })),
		...directMcp.map((tool) => ({ tool, deferred: false })),
		...allDeferred.map((tool) => ({ tool, deferred: true })),
	];

	const deferredMap = new Map<string, ToolDefinition>(allDeferred.map((t) => [t.name, t]));

	const searchTool = defineTool({
		name: "tool_search",
		label: "Search Available Tools",
		description:
			allDeferred.length > 0
				? `Search across all ${fullCatalog.length} workspace tools (including ${allDeferred.length} lazy domain/browser/MCP tools) by keyword to inspect schemas. Execute deferred tools via tool_invoke.`
				: `Search across all ${fullCatalog.length} workspace tools by keyword to locate the right capability and parameter schema.`,
		parameters: Type.Object({
			query: Type.String({
				description: "Keyword or capability to search (e.g., 'browser', 'ida', 'decompile', 'memory', 'workflow', 'codec').",
			}),
			limit: Type.Optional(Type.Number({ description: "Maximum results to return (default 10, max 25)." })),
		}),
		async execute(_toolCallId, params) {
			const maxRes = Math.min(25, Math.max(1, Math.floor(params.limit ?? 10)));
			const ranked = fullCatalog
				.map((entry) => ({
					entry,
					score: scoreToolMatch(entry.tool, params.query),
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
				"Invoke any deferred workspace/browser/domain/MCP tool discovered via tool_search by passing its exact tool name and arguments object.",
			parameters: Type.Object({
				name: Type.String({ description: "Exact deferred tool name returned by tool_search." }),
				arguments: Type.Optional(
					Type.Record(Type.String(), Type.Unknown(), {
						description: "JSON arguments object matching the tool's parameter schema.",
					}),
				),
			}),
			async execute(toolCallId, params, signal, onUpdate, ctx) {
				const target = deferredMap.get(params.name);
				if (!target) {
					return {
						content: [
							{
								type: "text",
								text: `Deferred tool "${params.name}" not found. Call tool_search first or call direct tools directly.`,
							},
						],
						details: { ok: false, name: params.name },
						isError: true,
					};
				}
				return target.execute(toolCallId, params.arguments ?? {}, signal, onUpdate, ctx);
			},
		}) as unknown as ToolDefinition;
		searchTools.push(invokeTool);
	}

	return {
		directTools: [...opts.coreTools, ...directMcp],
		searchTools,
		deferredCount: allDeferred.length,
		deferredNames: allDeferred.map((t) => t.name),
	};
}
