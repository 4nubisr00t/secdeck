import type { ChatTurnItem, PromptImageAttachment, ToolCallItem } from "../types";

export function extractImagesFromContent(content: unknown): PromptImageAttachment[] {
	if (!Array.isArray(content)) return [];
	const imgs: PromptImageAttachment[] = [];
	for (const p of content) {
		if (!p || typeof p !== "object") continue;
		const item = p as Record<string, unknown>;
		if (item.type === "image" && typeof item.data === "string" && typeof item.mimeType === "string") {
			imgs.push({
				type: "image",
				data: item.data,
				mimeType: item.mimeType,
			});
		}
	}
	return imgs;
}

export function extractTextFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((p): p is { type?: string; text?: string } => Boolean(p && typeof p === "object"))
		.filter((p) => p.type === "text" && typeof p.text === "string")
		.map((p) => p.text ?? "")
		.join("\n");
}

export function messagesToTurns(messages: unknown[]): ChatTurnItem[] {
	const out: ChatTurnItem[] = [];
	const toolMap = new Map<string, ToolCallItem>();

	for (let i = 0; i < messages.length; i++) {
		const raw = messages[i] as Record<string, unknown>;
		if (!raw) continue;
		if (raw.role === "user") {
			const imgs = extractImagesFromContent(raw.content);
			out.push({
				id: `hist-u-${i}`,
				role: "user",
				text: extractTextFromContent(raw.content),
				images: imgs.length > 0 ? imgs : undefined,
				timestamp: typeof raw.timestamp === "number" ? raw.timestamp : undefined,
			});
		} else if (raw.role === "assistant") {
			const parts = Array.isArray(raw.content) ? raw.content : [];
			const texts: string[] = [];
			const thinkings: string[] = [];
			const tools: ToolCallItem[] = [];
			for (const p of parts) {
				if (!p || typeof p !== "object") continue;
				const item = p as Record<string, unknown>;
				if (item.type === "text" && typeof item.text === "string") texts.push(item.text);
				if (item.type === "thinking" && typeof item.thinking === "string") thinkings.push(item.thinking);
				if (item.type === "toolCall") {
					const tc: ToolCallItem = {
						id: String(item.id || `tc-${i}-${tools.length}`),
						name: String(item.name || "tool"),
						argsText: JSON.stringify(item.arguments ?? {}, null, 2),
						resultText: "",
						status: "done",
					};
					tools.push(tc);
					toolMap.set(tc.id, tc);
				}
			}
			out.push({
				id: `hist-a-${i}`,
				role: "assistant",
				text: texts.join("\n"),
				thinking: thinkings.join("\n"),
				tools,
			});
		} else if (raw.role === "toolResult") {
			const tc = toolMap.get(String(raw.toolCallId || ""));
			if (tc) {
				tc.resultText = extractTextFromContent(raw.content);
				tc.status = raw.isError ? "error" : "done";
			}
		}
	}
	return out;
}

function makeLiveTurnId(): string {
	return `live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function makeEmptyLiveTurn(id = makeLiveTurnId()): ChatTurnItem {
	return {
		id,
		role: "assistant",
		text: "",
		thinking: "",
		tools: [],
		isStreaming: true,
	};
}

function hasTurnContent(turn: ChatTurnItem | undefined): boolean {
	if (!turn) return false;
	return Boolean(
		(turn.text && turn.text.length > 0) ||
			(turn.thinking && turn.thinking.length > 0) ||
			(turn.tools && turn.tools.length > 0),
	);
}

/**
 * Guarantees a valid live assistant turn exists even if `agent_start` was evicted
 * from the 5,000-event server ring buffer before the client switched back into a
 * long-running concurrent session. Prevents silent token/tool drops ("fake freeze").
 */
function ensureLiveTurn(
	prev: ChatTurnItem[],
	streamingTurnId: string | null,
): { turns: ChatTurnItem[]; id: string } {
	if (streamingTurnId && prev.some((t) => t.id === streamingTurnId)) {
		return { turns: prev, id: streamingTurnId };
	}
	const last = prev[prev.length - 1];
	if (last && last.role === "assistant" && last.isStreaming) {
		return { turns: prev, id: last.id };
	}
	const nextTurn = makeEmptyLiveTurn();
	return { turns: [...prev, nextTurn], id: nextTurn.id };
}

export function applyStreamEventToTurns(
	prev: ChatTurnItem[],
	msg: Record<string, unknown>,
	streamingTurnId: string | null,
): { turns: ChatTurnItem[]; streamingTurnId: string | null; isStreaming?: boolean } {
	switch (msg.type) {
		case "agent_start": {
			const last = prev[prev.length - 1];
			if (last && last.role === "assistant" && last.isStreaming && !hasTurnContent(last)) {
				return { turns: prev, streamingTurnId: last.id, isStreaming: true };
			}
			const nextTurn = makeEmptyLiveTurn();
			return { turns: [...prev, nextTurn], streamingTurnId: nextTurn.id, isStreaming: true };
		}
		case "message_start": {
			const message = msg.message as { role?: string } | undefined;
			if (message?.role !== "assistant") {
				return { turns: prev, streamingTurnId };
			}
			// Reuse an empty placeholder turn (from agent_start); otherwise finalize the prior
			// assistant bubble and start a clean new step bubble so live streaming matches persisted history.
			const cur = streamingTurnId ? prev.find((t) => t.id === streamingTurnId) : prev[prev.length - 1];
			if (cur && cur.role === "assistant" && cur.isStreaming && !hasTurnContent(cur)) {
				return { turns: prev, streamingTurnId: cur.id, isStreaming: true };
			}
			const nextTurn = makeEmptyLiveTurn();
			const finalized = prev.map((t) => (t.isStreaming ? { ...t, isStreaming: false } : t));
			return { turns: [...finalized, nextTurn], streamingTurnId: nextTurn.id, isStreaming: true };
		}
		case "message_update": {
			const evObj = msg.assistantMessageEvent as Record<string, unknown> | undefined;
			if (!evObj) return { turns: prev, streamingTurnId };
			if (evObj.type === "text_delta" && typeof evObj.delta === "string") {
				const delta = evObj.delta;
				const ensured = ensureLiveTurn(prev, streamingTurnId);
				return {
					turns: ensured.turns.map((t) =>
						t.id === ensured.id ? { ...t, text: t.text + delta, isStreaming: true } : t,
					),
					streamingTurnId: ensured.id,
					isStreaming: true,
				};
			}
			if (evObj.type === "thinking_delta" && typeof evObj.delta === "string") {
				const delta = evObj.delta;
				const ensured = ensureLiveTurn(prev, streamingTurnId);
				return {
					turns: ensured.turns.map((t) =>
						t.id === ensured.id ? { ...t, thinking: (t.thinking || "") + delta, isStreaming: true } : t,
					),
					streamingTurnId: ensured.id,
					isStreaming: true,
				};
			}
			return { turns: prev, streamingTurnId };
		}
		case "tool_execution_start": {
			const ensured = ensureLiveTurn(prev, streamingTurnId);
			const callId = String(msg.toolCallId);
			const toolItem: ToolCallItem = {
				id: callId,
				name: String(msg.toolName),
				argsText: JSON.stringify(msg.args ?? {}, null, 2),
				resultText: "",
				status: "running",
				startedAt: Date.now(),
			};
			return {
				turns: ensured.turns.map((t) => {
					if (t.id !== ensured.id) return t;
					const existing = t.tools || [];
					const dupIdx = existing.findIndex((tc) => tc.id === callId);
					const nextTools =
						dupIdx >= 0
							? existing.map((tc, i) => (i === dupIdx ? { ...tc, ...toolItem } : tc))
							: [...existing, toolItem];
					return { ...t, tools: nextTools, isStreaming: true };
				}),
				streamingTurnId: ensured.id,
				isStreaming: true,
			};
		}
		case "tool_execution_update": {
			const callId = String(msg.toolCallId);
			const partial = extractTextFromContent((msg.partialResult as { content?: unknown } | undefined)?.content);
			// Locate the turn owning this toolCallId (or fall back to active streaming turn)
			const owner =
				prev.find((t) => (t.tools || []).some((tc) => tc.id === callId)) ??
				(streamingTurnId ? prev.find((t) => t.id === streamingTurnId) : undefined);
			if (!owner) return { turns: prev, streamingTurnId };
			return {
				turns: prev.map((t) =>
					t.id === owner.id
						? {
								...t,
								tools: (t.tools || []).map((tc) =>
									tc.id === callId ? { ...tc, resultText: partial } : tc,
								),
							}
						: t,
				),
				streamingTurnId: streamingTurnId ?? owner.id,
			};
		}
		case "tool_execution_end": {
			const callId = String(msg.toolCallId);
			const resultText = extractTextFromContent((msg.result as { content?: unknown } | undefined)?.content);
			const isErr = Boolean(msg.isError);
			const owner =
				prev.find((t) => (t.tools || []).some((tc) => tc.id === callId)) ??
				(streamingTurnId ? prev.find((t) => t.id === streamingTurnId) : undefined);
			if (!owner) return { turns: prev, streamingTurnId };
			return {
				turns: prev.map((t) =>
					t.id === owner.id
						? {
								...t,
								tools: (t.tools || []).map((tc) =>
									tc.id === callId
										? {
												...tc,
												resultText,
												status: isErr ? "error" : "done",
												durationMs: tc.startedAt ? Date.now() - tc.startedAt : undefined,
											}
										: tc,
								),
							}
						: t,
				),
				streamingTurnId: streamingTurnId ?? owner.id,
			};
		}
		case "agent_end": {
			return {
				turns: prev.map((t) => (t.isStreaming ? { ...t, isStreaming: false } : t)),
				streamingTurnId: null,
				isStreaming: false,
			};
		}
		default:
			return { turns: prev, streamingTurnId };
	}
}
