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

export function applyStreamEventToTurns(
	prev: ChatTurnItem[],
	msg: Record<string, unknown>,
	streamingTurnId: string | null,
): { turns: ChatTurnItem[]; streamingTurnId: string | null; isStreaming?: boolean } {
	switch (msg.type) {
		case "agent_start": {
			const nextId = `live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
			const nextTurn: ChatTurnItem = {
				id: nextId,
				role: "assistant",
				text: "",
				thinking: "",
				tools: [],
				isStreaming: true,
			};
			return { turns: [...prev, nextTurn], streamingTurnId: nextId, isStreaming: true };
		}
		case "message_update": {
			const evObj = msg.assistantMessageEvent as Record<string, unknown> | undefined;
			if (!evObj || !streamingTurnId) return { turns: prev, streamingTurnId };
			if (evObj.type === "text_delta" && typeof evObj.delta === "string") {
				const delta = evObj.delta;
				return {
					turns: prev.map((t) => (t.id === streamingTurnId ? { ...t, text: t.text + delta } : t)),
					streamingTurnId,
				};
			}
			if (evObj.type === "thinking_delta" && typeof evObj.delta === "string") {
				const delta = evObj.delta;
				return {
					turns: prev.map((t) =>
						t.id === streamingTurnId ? { ...t, thinking: (t.thinking || "") + delta } : t,
					),
					streamingTurnId,
				};
			}
			return { turns: prev, streamingTurnId };
		}
		case "tool_execution_start": {
			if (!streamingTurnId) return { turns: prev, streamingTurnId };
			const toolItem: ToolCallItem = {
				id: String(msg.toolCallId),
				name: String(msg.toolName),
				argsText: JSON.stringify(msg.args ?? {}, null, 2),
				resultText: "",
				status: "running",
				startedAt: Date.now(),
			};
			return {
				turns: prev.map((t) =>
					t.id === streamingTurnId ? { ...t, tools: [...(t.tools || []), toolItem] } : t,
				),
				streamingTurnId,
			};
		}
		case "tool_execution_update": {
			if (!streamingTurnId) return { turns: prev, streamingTurnId };
			const partial = extractTextFromContent((msg.partialResult as { content?: unknown } | undefined)?.content);
			return {
				turns: prev.map((t) =>
					t.id === streamingTurnId
						? {
								...t,
								tools: (t.tools || []).map((tc) =>
									tc.id === msg.toolCallId ? { ...tc, resultText: partial } : tc,
								),
							}
						: t,
				),
				streamingTurnId,
			};
		}
		case "tool_execution_end": {
			if (!streamingTurnId) return { turns: prev, streamingTurnId };
			const resultText = extractTextFromContent((msg.result as { content?: unknown } | undefined)?.content);
			const isErr = Boolean(msg.isError);
			return {
				turns: prev.map((t) =>
					t.id === streamingTurnId
						? {
								...t,
								tools: (t.tools || []).map((tc) =>
									tc.id === msg.toolCallId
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
				streamingTurnId,
			};
		}
		case "agent_end": {
			return {
				turns: streamingTurnId
					? prev.map((t) => (t.id === streamingTurnId ? { ...t, isStreaming: false } : t))
					: prev,
				streamingTurnId: null,
				isStreaming: false,
			};
		}
		default:
			return { turns: prev, streamingTurnId };
	}
}
