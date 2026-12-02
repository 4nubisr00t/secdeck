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
	type MemoryKind,
	deleteMemoryItem,
	getWorkspaceById,
	insertMemoryItem,
	listMemoryItems,
} from "./db.js";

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
	const facts = items.filter((m) => m.kind === "fact").slice(0, 30);

	const lines: string[] = ["<workspace_memory>"];
	if (pinned.length > 0) {
		lines.push("Pinned rules & persistent invariants:");
		lines.push(renderPinnedMarkdown(pinned.map((p) => ({ content: `[${p.id} | ${p.category}] ${p.content}` }))).trimEnd());
	} else if (diskPinned.length > 0) {
		lines.push("Pinned rules & persistent invariants:");
		lines.push(renderPinnedMarkdown(diskPinned).trimEnd());
	}
	if (facts.length > 0) {
		lines.push("Recorded workspace facts:");
		for (const f of facts) {
			lines.push(`- [${f.id} | ${f.category}] ${f.content}`);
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
		description: "Persist a pinned rule or structured workspace fact across sessions in this workspace.",
		parameters: Type.Object({
			kind: StringEnum(["pinned", "fact"] as const, {
				description: "'pinned' for permanent rules; 'fact' for discovered environment/target facts.",
			}),
			category: Type.Optional(Type.String({ description: "Short category tag (e.g., 'scope', 'auth', 'stack')." })),
			content: Type.String({ description: "Concise factual statement or rule to remember." }),
		}),
		async execute(_toolCallId, params) {
			const row = insertMemoryItem({
				workspace_id: workspaceId,
				kind: params.kind as MemoryKind,
				category: params.category,
				content: params.content,
				source_session_id: sessionId,
			});
			if (row.kind === "pinned") {
				syncPinnedDiskStore(workspaceId);
			}
			return {
				content: [{ type: "text", text: `Saved ${row.kind} memory [${row.id}]: ${row.content}` }],
				details: { ok: true, id: row.id },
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

	return [saveTool, listTool, deleteTool] as unknown as ToolDefinition[];
}
