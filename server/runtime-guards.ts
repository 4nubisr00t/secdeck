import type { ExtensionFactory } from "@mariozechner/pi-coding-agent";
import { stripOrphanToolResults } from "../hanako/core/provider-compat/tool-pairing.js";

const MAX_TOOL_RESULT_BYTES = 32 * 1024;
const HEAD_CHARS = 12 * 1024;
const TAIL_CHARS = 12 * 1024;

function truncateTextHeadTail(text: string, byteLength: number): string {
	if (text.length <= HEAD_CHARS + TAIL_CHARS + 256) {
		return text;
	}
	const head = text.slice(0, HEAD_CHARS);
	const tail = text.slice(-TAIL_CHARS);
	return `${head}\n\n[... 已截断过长工具输出 (原长 ${byteLength} 字节) 以保护上下文窗口 ...]\n\n${tail}`;
}

export function createRuntimeGuardsExtensionFactory(): ExtensionFactory {
	return (pi) => {
		pi.on("before_provider_request", (event, ctx) => {
			const payload = event.payload as Record<string, unknown> | null | undefined;
			if (!payload || typeof payload !== "object" || !Array.isArray(payload.messages)) {
				return;
			}

			const originalMessages = payload.messages as Array<Record<string, unknown>>;
			const stripped = stripOrphanToolResults(originalMessages) as Array<Record<string, unknown>>;
			let changed = stripped !== originalMessages;

			const modelId = String(ctx.model?.id || "").toLowerCase();
			const provider = String(ctx.model?.provider || "").toLowerCase();
			const needsReasoningField =
				Boolean(ctx.model?.reasoning) &&
				(provider.includes("deepseek") ||
					modelId.includes("deepseek") ||
					modelId.includes("reasoner") ||
					modelId.includes("r1") ||
					modelId.includes("qwq") ||
					modelId.includes("kimi"));

			const patchedMessages = stripped.map((msg) => {
				if (
					needsReasoningField &&
					msg &&
					msg.role === "assistant" &&
					Array.isArray(msg.tool_calls) &&
					msg.tool_calls.length > 0 &&
					typeof msg.reasoning_content !== "string"
				) {
					changed = true;
					return { ...msg, reasoning_content: "" };
				}
				return msg;
			});

			if (!changed) return;
			return { ...payload, messages: patchedMessages };
		});

		pi.on("tool_result", (event) => {
			if (!Array.isArray(event.content) || event.content.length === 0) return;
			let changed = false;
			const nextContent = event.content.map((block) => {
				if (block && block.type === "text" && typeof block.text === "string") {
					const bytes = Buffer.byteLength(block.text, "utf8");
					if (bytes > MAX_TOOL_RESULT_BYTES) {
						changed = true;
						return {
							...block,
							text: truncateTextHeadTail(block.text, bytes),
						};
					}
				}
				return block;
			});

			if (!changed) return;
			return { content: nextContent };
		});
	};
}
