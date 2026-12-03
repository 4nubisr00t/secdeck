import { StringEnum } from "@mariozechner/pi-ai";
import { type ExtensionFactory, type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import {
	addPinnedMemoryItem,
	readPinnedMemoryItems,
	removePinnedMemoryItems,
	renderPinnedMarkdown,
} from "../hanako/lib/memory/pinned-memory-store.js";
import {
	type MemoryItemRow,
	type MemoryKind,
	deleteMemoryItem,
	getWorkspaceById,
	insertMemoryItem,
	listMemoryItems,
} from "./db.js";

const MAX_MEMORY_PROMPT_CHARS = 6000;

function normalizeForDedup(value: string): string {
	return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function tokenizeQuery(query: string): string[] {
	return query
		.toLowerCase()
		.split(/[\s,;:./\\|()[\]{}<>"'`]+/)
		.map((t) => t.trim())
		.filter((t) => t.length >= 2);
}

export function searchMemoryItems(items: MemoryItemRow[], query: string, limit = 12): Array<{ item: MemoryItemRow; score: number }> {
	const trimmed = query.trim().toLowerCase();
	if (!trimmed) {
		return items.slice(0, limit).map((item) => ({ item, score: 1 }));
	}
	const tokens = tokenizeQuery(trimmed);
	const scored: Array<{ item: MemoryItemRow; score: number }> = [];

	for (const item of items) {
		const cat = (item.category || "").toLowerCase();
		const content = item.content.toLowerCase();
		let score = 0;

		if (content.includes(trimmed)) score += 6;
		if (cat.includes(trimmed)) score += 4;

		for (const tok of tokens) {
			if (content.includes(tok)) score += 2;
			if (cat.includes(tok)) score += 1.5;
		}
		if (score > 0) {
			if (item.kind === "pinned") score += 1;
			scored.push({ item, score });
		}
	}

	scored.sort((a, b) => b.score - a.score || b.item.created_at - a.item.created_at);
	return scored.slice(0, limit);
}

function syncPinnedDiskStore(workspaceId: string): void {
	const ws = getWorkspaceById(workspaceId);
	if (!ws) return;
	const pinnedRows = listMemoryItems(workspaceId).filter((m) => m.kind === "pinned");
	const existing = readPinnedMemoryItems(ws.root_dir) as Array<{ id: string; content: string }>;
	const existingSet = new Set(existing.map((item) => item.content));
	const desiredSet = new Set(pinnedRows.map((row) => row.content.trim()).filter(Boolean));

	for (const row of pinnedRows) {
		const trimmed = row.content.trim();
		if (trimmed && !existingSet.has(trimmed)) {
			addPinnedMemoryItem(ws.root_dir, trimmed);
		}
	}
	for (const item of existing) {
		if (!desiredSet.has(item.content)) {
			removePinnedMemoryItems(ws.root_dir, { id: item.id });
		}
	}
}

export function buildWorkspaceMemoryPrompt(workspaceId: string): string {
	const ws = getWorkspaceById(workspaceId);
	const items = listMemoryItems(workspaceId);
	const diskPinned = ws ? (readPinnedMemoryItems(ws.root_dir) as Array<{ id: string; content: string }>) : [];
	if (items.length === 0 && diskPinned.length === 0) return "";

	const pinned = items.filter((m) => m.kind === "pinned");
	const facts = items.filter((m) => m.kind === "fact");

	const lines: string[] = ["<workspace_memory>"];
	let usedChars = lines[0].length;

	if (pinned.length > 0) {
		const pinnedBlock =
			"Pinned rules & persistent invariants:\n" +
			renderPinnedMarkdown(pinned.map((p) => ({ content: `[${p.id} | ${p.category}] ${p.content}` }))).trimEnd();
		lines.push(pinnedBlock);
		usedChars += pinnedBlock.length;
	} else if (diskPinned.length > 0) {
		const pinnedBlock =
			"Pinned rules & persistent invariants:\n" +
			renderPinnedMarkdown(diskPinned).trimEnd();
		lines.push(pinnedBlock);
		usedChars += pinnedBlock.length;
	}

	if (facts.length > 0) {
		const includedFacts: string[] = [];
		let omittedCount = 0;
		for (const f of facts) {
			const line = `- [${f.id} | ${f.category}] ${f.content}`;
			if (includedFacts.length >= 30 || usedChars + line.length + 120 > MAX_MEMORY_PROMPT_CHARS) {
				omittedCount += 1;
				continue;
			}
			includedFacts.push(line);
			usedChars += line.length + 1;
		}
		if (includedFacts.length > 0) {
			lines.push("Recorded workspace facts:");
			lines.push(...includedFacts);
		}
		if (omittedCount > 0) {
			lines.push(
				`(${omittedCount} additional workspace facts omitted for context budget; call memory_search to query them.)`,
			);
		}
	}

	lines.push("</workspace_memory>");
	return lines.join("\n");
}

export function createMemoryExtensionFactory(workspaceId: string): ExtensionFactory {
	syncPinnedDiskStore(workspaceId);
	return (pi) => {
		pi.on("before_agent_start", async (event) => {
			const block = buildWorkspaceMemoryPrompt(workspaceId);
			if (!block) return undefined;
			return {
				systemPrompt: `${event.systemPrompt}\n\n${block}`,
			};
		});
	};
}

export function createMemoryTools(workspaceId: string, sessionId: string): ToolDefinition[] {
	const saveTool = defineTool({
		name: "memory_save",
		label: "Save Workspace Memory",
		description: "Persist a deduplicated pinned rule or structured workspace fact across sessions in this workspace.",
		parameters: Type.Object({
			kind: StringEnum(["pinned", "fact"] as const, {
				description: "'pinned' for permanent rules; 'fact' for discovered environment/target facts.",
			}),
			category: Type.Optional(Type.String({ description: "Short category tag (e.g., 'scope', 'auth', 'stack')." })),
			content: Type.String({ description: "Concise factual statement or rule to remember." }),
		}),
		async execute(_toolCallId, params) {
			const norm = normalizeForDedup(params.content);
			const existing = listMemoryItems(workspaceId).find(
				(m) => m.kind === params.kind && normalizeForDedup(m.content) === norm,
			);
			if (existing) {
				return {
					content: [{ type: "text", text: `Memory already exists [${existing.id}] (${existing.kind}): ${existing.content}` }],
					details: { ok: true, id: existing.id, deduplicated: true },
				};
			}

			const row = insertMemoryItem({
				workspace_id: workspaceId,
				kind: params.kind as MemoryKind,
				category: params.category,
				content: params.content.trim(),
				source_session_id: sessionId,
			});
			if (row.kind === "pinned") {
				syncPinnedDiskStore(workspaceId);
			}
			return {
				content: [{ type: "text", text: `Saved ${row.kind} memory [${row.id}]: ${row.content}` }],
				details: { ok: true, id: row.id, deduplicated: false },
			};
		},
	});

	const searchTool = defineTool({
		name: "memory_search",
		label: "Search Workspace Memory",
		description: "Search stored workspace pinned rules and facts by keyword or category.",
		parameters: Type.Object({
			query: Type.String({ description: "Keywords or category to search in workspace memory." }),
			limit: Type.Optional(Type.Number({ description: "Maximum number of results (default 12, max 30)." })),
		}),
		async execute(_toolCallId, params) {
			const items = listMemoryItems(workspaceId);
			const limit = Math.min(30, Math.max(1, Math.floor(params.limit ?? 12)));
			const hits = searchMemoryItems(items, params.query, limit);
			if (hits.length === 0) {
				return {
					content: [{ type: "text", text: `No memory items matched "${params.query}".` }],
					details: { count: 0 },
				};
			}
			const text = hits
				.map(({ item }) => `${item.id} | ${item.kind} | ${item.category} | ${item.content}`)
				.join("\n");
			return {
				content: [{ type: "text", text }],
				details: { count: hits.length },
			};
		},
	});

	const listTool = defineTool({
		name: "memory_list",
		label: "List Workspace Memory",
		description: "List all pinned rules and facts stored for the current workspace.",
		parameters: Type.Object({}),
		async execute() {
			const items = listMemoryItems(workspaceId);
			if (items.length === 0) {
				return {
					content: [{ type: "text", text: "No memory items stored for this workspace." }],
					details: { count: 0 },
				};
			}
			const text = items
				.map((m) => `${m.id} | ${m.kind} | ${m.category} | ${m.content}`)
				.join("\n");
			return {
				content: [{ type: "text", text }],
				details: { count: items.length },
			};
		},
	});

	const deleteTool = defineTool({
		name: "memory_delete",
		label: "Delete Workspace Memory",
		description: "Remove an outdated or incorrect memory item by id.",
		parameters: Type.Object({
			id: Type.String({ description: "Memory item ID (e.g., mem_xxxx)." }),
		}),
		async execute(_toolCallId, params) {
			const ok = deleteMemoryItem(params.id);
			if (ok) syncPinnedDiskStore(workspaceId);
			return {
				content: [{ type: "text", text: ok ? `Deleted memory ${params.id}.` : `Memory ${params.id} not found.` }],
				details: { ok },
			};
		},
	});

	return [saveTool, searchTool, listTool, deleteTool] as unknown as ToolDefinition[];
}
