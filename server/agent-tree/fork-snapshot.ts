import { ignoreExpectedError } from "../ignore-expected-error.js";
import type { SessionManager } from "@mariozechner/pi-coding-agent";

export interface ForkPrefixResult {
	messages: unknown[];
	forkPrefixLen: number;
	droppedMessages: number;
	balanced: boolean;
}

type LooseRecord = Record<string, unknown>;

function asRecord(value: unknown): LooseRecord | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as LooseRecord) : null;
}

function getRole(msg: LooseRecord): string {
	return String(msg.role || msg.type || "").toLowerCase();
}

function getToolCallIds(msg: LooseRecord): string[] {
	const role = getRole(msg);
	if (role !== "assistant" && role !== "toolcall" && role !== "tool_call") return [];
	const content = msg.content;
	if (!Array.isArray(content)) return [];
	const ids: string[] = [];
	for (const raw of content) {
		const block = asRecord(raw);
		if (!block) continue;
		const type = String(block.type || "").toLowerCase();
		if (type === "toolcall" || type === "tool_call" || type === "tool_use") {
			const id = block.id ?? block.toolCallId ?? block.callId;
			if (typeof id === "string" && id.trim()) ids.push(id);
		}
	}
	return ids;
}

function getToolCallIdSet(msg: LooseRecord): Set<string> {
	return new Set(getToolCallIds(msg));
}

function getToolResultId(msg: LooseRecord): string | null {
	const role = getRole(msg);
	if (role !== "toolresult" && role !== "tool_result" && role !== "tool") return null;
	const id = msg.toolCallId ?? msg.tool_call_id ?? msg.callId ?? msg.id;
	return typeof id === "string" && id.trim() ? id : null;
}

export function isBalancedMessagePrefix(messages: ReadonlyArray<unknown>): boolean {
	const pending = new Set<string>();
	for (const raw of messages) {
		const msg = asRecord(raw);
		if (!msg) continue;
		for (const id of getToolCallIds(msg)) pending.add(id);
		const resultId = getToolResultId(msg);
		if (resultId) {
			if (!pending.has(resultId)) return false;
			pending.delete(resultId);
		}
	}
	return pending.size === 0;
}

interface BalanceScan {
	lastBoundary: number;
	pending: Set<string>;
	orphanSeen: boolean;
}

function scanCompletedBoundaries(messages: ReadonlyArray<unknown>): BalanceScan {
	let lastBoundary = 0;
	const pending = new Set<string>();
	let orphanSeen = false;
	for (let i = 0; i < messages.length; i += 1) {
		const msg = asRecord(messages[i]);
		if (!msg) continue;
		const callIds = getToolCallIds(msg);
		for (const id of callIds) pending.add(id);
		const resultId = getToolResultId(msg);
		if (resultId) {
			if (!pending.has(resultId)) {
				orphanSeen = true;
				break;
			}
			pending.delete(resultId);
			if (!orphanSeen && pending.size === 0) {
				// A tool round that closes every pending toolCall is a replay-safe boundary,
				// even when the model forks mid-loop before emitting a plain assistant text turn.
				lastBoundary = i + 1;
			}
		}
		const role = getRole(msg);
		if (role === "assistant" && callIds.length === 0 && pending.size === 0) {
			lastBoundary = i + 1;
		}
	}
	return { lastBoundary, pending, orphanSeen };
}

export function extractCompletedTurnPrefix(messages: ReadonlyArray<unknown>): unknown[] {
	const events = messages.map(asRecord);
	if (events.some((e) => e && e.type === "turn/end")) {
		for (let i = events.length - 1; i >= 0; i -= 1) {
			const ev = events[i];
			if (ev?.type === "turn/end") {
				const seq = typeof ev.seq === "number" && Number.isFinite(ev.seq) ? Math.floor(ev.seq) : i;
				return messages.slice(0, Math.max(0, Math.min(messages.length, seq + 1)));
			}
		}
		return [];
	}
	const { lastBoundary } = scanCompletedBoundaries(messages);
	return messages.slice(0, lastBoundary);
}

export const completedTurnPrefix = extractCompletedTurnPrefix;

export function extractForkPrefix(messages: ReadonlyArray<unknown>): ForkPrefixResult {
	const prefix = extractCompletedTurnPrefix(messages);
	return {
		messages: prefix,
		forkPrefixLen: prefix.length,
		droppedMessages: Math.max(0, messages.length - prefix.length),
		balanced: isBalancedMessagePrefix(prefix),
	};
}

export function readSessionMessages(manager: SessionManager | null | undefined): unknown[] {
	if (!manager) return [];
	try {
		const entries = manager.getEntries() as unknown[];
		const messages: unknown[] = [];
		for (const raw of entries) {
			const entry = asRecord(raw);
			if (!entry || entry.type !== "message") continue;
			const msg = asRecord(entry.message);
			if (msg) messages.push(msg);
		}
		if (messages.length > 0) return messages;
	} catch (err) {
		ignoreExpectedError("fork-snapshot: session entries unavailable, falling back to context", err);
	}
	try {
		const ctx = manager.buildSessionContext() as { messages?: unknown[] };
		return Array.isArray(ctx.messages) ? ctx.messages : [];
	} catch {
		return [];
	}
}

function cloneMessage<T>(value: T): T {
	try {
		return JSON.parse(JSON.stringify(value)) as T;
	} catch {
		return value;
	}
}

export function seedForkedSession(input: {
	parentSessionManager?: SessionManager | null;
	parentMessages?: ReadonlyArray<unknown>;
	childSessionManager: SessionManager;
}): ForkPrefixResult & { childSessionManager: SessionManager } {
	const parentMessages = input.parentMessages
		? [...input.parentMessages]
		: readSessionMessages(input.parentSessionManager);
	const prefix = extractForkPrefix(parentMessages);
	if (!prefix.balanced) {
		prefix.messages = [];
		prefix.forkPrefixLen = 0;
		prefix.droppedMessages = parentMessages.length;
		prefix.balanced = true;
	}
	for (const msg of prefix.messages) {
		try {
			input.childSessionManager.appendMessage(cloneMessage(msg) as never);
		} catch (err) {
			console.warn("[fork-snapshot] skipped malformed legacy message while seeding child session", err instanceof Error ? err.message : String(err));
		}
	}
	return { ...prefix, childSessionManager: input.childSessionManager };
}

export function countNewMessagesAfterFork(allMessages: ReadonlyArray<unknown>, forkPrefixLen: number): number {
	return Math.max(0, allMessages.length - Math.max(0, Math.floor(forkPrefixLen)));
}
