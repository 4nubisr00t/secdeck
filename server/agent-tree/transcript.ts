import { ignoreExpectedError } from "../ignore-expected-error.js";
import * as fs from "node:fs";
import { type OpsNodeRow, type SubagentRunRow, getOpsNodeById, getSubagentRunById, listSubagentRunsBySession } from "../db.js";
import { extractPlainAssistantText } from "./shared.js";
import { findActiveNodeByNodeId, isSubagentActive } from "./node-registry.js";

function parseSessionFile(file: string): Array<Record<string, unknown>> {
	const messages: Array<Record<string, unknown>> = [];
	let raw = "";
	try {
		raw = fs.readFileSync(file, "utf8");
	} catch {
		return messages;
	}
	for (const line of raw.split(/\r?\n/)) {
		if (!line.trim()) continue;
		try {
			const entry = JSON.parse(line) as Record<string, unknown>;
			if (entry.type === "message" && entry.message && typeof entry.message === "object") {
				const m = entry.message as Record<string, unknown>;
				messages.push({ ...m, timestamp: m.timestamp ?? entry.timestamp ?? null });
			} else if (entry.type === "custom_message") {
				messages.push({ role: "system", content: extractPlainAssistantText(entry.content), timestamp: entry.timestamp ?? null, entryType: "custom_message" });
			}
		} catch (err) {
			ignoreExpectedError("transcript: skip malformed JSONL line", err);
		}
	}
	return messages;
}

function toTranscriptMessage(raw: Record<string, unknown>): {
	role: string;
	content: string;
	thinking?: string;
	toolCalls?: Array<{ id?: string; name: string; argsText: string }>;
	timestamp: number | string | null;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	entryType?: string;
} {
	const role = String(raw.role || "unknown");
	const contentRaw = raw.content;
	const text: string[] = [];
	const thinking: string[] = [];
	const toolCalls: Array<{ id?: string; name: string; argsText: string }> = [];
	if (Array.isArray(contentRaw)) {
		for (const rawPart of contentRaw) {
			if (typeof rawPart === "string") {
				text.push(rawPart);
				continue;
			}
			if (!rawPart || typeof rawPart !== "object") continue;
			const p = rawPart as Record<string, unknown>;
			if (p.type === "text" && typeof p.text === "string") text.push(p.text);
			else if (p.type === "thinking" && typeof p.thinking === "string") thinking.push(p.thinking);
			else if (p.type === "toolCall" && typeof p.name === "string") {
				let argsText = "";
				try {
					argsText = JSON.stringify(p.arguments ?? {});
				} catch {
					argsText = String(p.arguments ?? "");
				}
				toolCalls.push({ ...(typeof p.id === "string" ? { id: p.id } : {}), name: p.name, argsText: argsText.slice(0, 2000) });
			}
		}
	} else if (typeof contentRaw === "string") text.push(contentRaw);
	const item: ReturnType<typeof toTranscriptMessage> = {
		role,
		// Strictly plain text only: [thinking] / toolCall blocks stay in their dedicated fields below.
		content: text.join("\n").trim(),
		timestamp: (raw.timestamp as number | string | null | undefined) ?? null,
	};
	if (thinking.length) item.thinking = thinking.join("\n\n");
	if (toolCalls.length) item.toolCalls = toolCalls;
	if (role === "toolResult") {
		if (typeof raw.toolCallId === "string") item.toolCallId = raw.toolCallId;
		if (typeof raw.toolName === "string") item.toolName = raw.toolName;
		if (typeof raw.isError === "boolean") item.isError = raw.isError;
	}
	if (typeof raw.entryType === "string") item.entryType = raw.entryType;
	return item;
}

export interface SubagentTranscriptMessage {
	role: string;
	content: string;
	thinking?: string;
	toolCalls?: Array<{ id?: string; name: string; argsText: string }>;
	timestamp: number | string | null;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	entryType?: string;
}

export interface SubagentRunTranscript {
	run: SubagentRunRow | null;
	isLive: boolean;
	messages: SubagentTranscriptMessage[];
	siblings: SubagentRunRow[];
}

export function getSubagentRunTranscript(runId: string): SubagentRunTranscript {
	const run = getSubagentRunById(runId) ?? null;
	if (!run) return { run: null, isLive: false, messages: [], siblings: [] };
	const messages = run.session_file && fs.existsSync(run.session_file)
		? parseSessionFile(run.session_file).map(toTranscriptMessage)
		: [];
	return { run, isLive: isSubagentActive(run.id) || run.status === "running", messages, siblings: listSubagentRunsBySession(run.parent_session_id) };
}

export interface NodeSubSessionHistory {
	node: OpsNodeRow | null;
	activeRun: SubagentRunRow | null;
	runs: SubagentRunRow[];
	messages: SubagentTranscriptMessage[];
	isLive: boolean;
}

export function getNodeSubSessionHistory(nodeId: string): NodeSubSessionHistory {
	const node = getOpsNodeById(nodeId) ?? null;
	if (!node) return { node: null, activeRun: null, runs: [], messages: [], isLive: false };
	const runs = listSubagentRunsBySession(node.session_id || "").filter((r) => r.branch_node_id === node.id);
	const live = findActiveNodeByNodeId(node.id);
	const activeRun = live ? getSubagentRunById(live.runId) ?? null : runs.find((r) => r.status === "running") ?? null;
	const file = activeRun?.session_file || runs.find((r) => r.session_file && fs.existsSync(r.session_file))?.session_file;
	const messages = file && fs.existsSync(file) ? parseSessionFile(file).map(toTranscriptMessage) : [];
	return { node, activeRun, runs, messages, isLive: Boolean(live) || activeRun?.status === "running" };
}
