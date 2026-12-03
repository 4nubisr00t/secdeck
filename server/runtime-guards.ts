import type { ExtensionFactory } from "@mariozechner/pi-coding-agent";
import { stripOrphanToolResults } from "../hanako/core/provider-compat/tool-pairing.js";
import { truncateTextHeadTailUtf8 } from "./compaction-guard.js";

const DEFAULT_MAX_TOOL_RESULT_BYTES = 32 * 1024;

export interface RuntimeGuardsOptions {
	/** Maximum tool calls allowed in a single prompt run before forcing wrap-up. 0 disables. */
	maxToolCallsPerRun?: number;
	/** Maximum consecutive tool errors before tripping the circuit breaker. 0 disables. */
	maxConsecutiveToolErrors?: number;
	/** Maximum byte size for a single text tool result block before head/tail truncation. */
	maxToolResultBytes?: number;
}

function lower(value: unknown): string {
	return typeof value === "string" ? value.toLowerCase() : "";
}

function getThinkingFormatForModel(model: { provider?: unknown; id?: unknown; compat?: unknown } | undefined): string | null {
	if (!model) return null;
	const compat = model.compat as { thinkingFormat?: unknown } | undefined;
	if (typeof compat?.thinkingFormat === "string" && compat.thinkingFormat) {
		return compat.thinkingFormat.toLowerCase();
	}
	const provider = lower(model.provider);
	const id = lower(model.id);
	if (provider.includes("anthropic") || id.includes("claude")) return "anthropic";
	if (provider.includes("deepseek") || id.includes("deepseek")) return "deepseek";
	if (provider.includes("zhipu") || id.includes("glm")) return "zhipu";
	if (provider.includes("moonshot") || provider.includes("kimi") || id.includes("kimi")) return "kimi";
	if (provider.includes("volcengine") || id.includes("doubao")) return "volcengine";
	if (provider.includes("longcat")) return "longcat";
	return null;
}

function needsReasoningContentReplay(model: { provider?: unknown; id?: unknown; reasoning?: unknown } | undefined): boolean {
	if (!model?.reasoning) return false;
	const provider = lower(model.provider);
	const modelId = lower(model.id);
	return (
		provider.includes("deepseek") ||
		provider.includes("moonshot") ||
		provider.includes("kimi") ||
		provider.includes("zhipu") ||
		provider.includes("mimo") ||
		modelId.includes("deepseek") ||
		modelId.includes("reasoner") ||
		modelId.includes("r1") ||
		modelId.includes("qwq") ||
		modelId.includes("kimi") ||
		modelId.includes("glm-5")
	);
}

function extractCanonicalThinking(msg: Record<string, unknown>): string {
	const content = msg.content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (
			block &&
			typeof block === "object" &&
			(block as { type?: unknown }).type === "thinking" &&
			typeof (block as { thinking?: unknown }).thinking === "string"
		) {
			parts.push((block as { thinking: string }).thinking);
		}
	}
	return parts.join("\n");
}

function stripEmptyTools(payload: Record<string, unknown>): { payload: Record<string, unknown>; changed: boolean } {
	if (Array.isArray(payload.tools) && payload.tools.length === 0) {
		const { tools: _tools, ...rest } = payload;
		return { payload: rest, changed: true };
	}
	return { payload, changed: false };
}

function stripIncompatibleThinking(
	payload: Record<string, unknown>,
	model: { provider?: unknown; id?: unknown; compat?: unknown } | undefined,
): { payload: Record<string, unknown>; changed: boolean } {
	if (!payload.thinking || !model) return { payload, changed: false };
	const fmt = getThinkingFormatForModel(model);
	if (
		fmt === "anthropic" ||
		fmt === "deepseek" ||
		fmt === "zhipu" ||
		fmt === "kimi" ||
		fmt === "volcengine" ||
		fmt === "longcat"
	) {
		return { payload, changed: false };
	}
	const { thinking: _thinking, ...rest } = payload;
	return { payload: rest, changed: true };
}

function stripDisabledReasoningEffort(payload: Record<string, unknown>): {
	payload: Record<string, unknown>;
	changed: boolean;
} {
	if (!Object.prototype.hasOwnProperty.call(payload, "reasoning_effort")) {
		return { payload, changed: false };
	}
	const raw = payload.reasoning_effort;
	const norm = lower(raw);
	if (raw === false || raw == null || norm === "" || norm === "none" || norm === "off" || norm === "disabled") {
		const { reasoning_effort: _effort, ...rest } = payload;
		return { payload: rest, changed: true };
	}
	return { payload, changed: false };
}

export function createRuntimeGuardsExtensionFactory(options: RuntimeGuardsOptions = {}): ExtensionFactory {
	const maxToolCallsPerRun = options.maxToolCallsPerRun ?? 48;
	const maxConsecutiveToolErrors = options.maxConsecutiveToolErrors ?? 6;
	const maxToolResultBytes = options.maxToolResultBytes ?? DEFAULT_MAX_TOOL_RESULT_BYTES;

	return (pi) => {
		let toolCallsInRun = 0;
		let consecutiveToolErrors = 0;
		let circuitTripped = false;

		pi.on("before_agent_start", () => {
			toolCallsInRun = 0;
			consecutiveToolErrors = 0;
			circuitTripped = false;
		});

		pi.on("tool_call", (event) => {
			if (maxToolCallsPerRun > 0 && toolCallsInRun >= maxToolCallsPerRun) {
				return {
					block: true,
					reason: `[runtime_guard] 已达到单轮最大工具调用上限 (${maxToolCallsPerRun})。请停止继续调用工具，直接汇总当前已获取的证据、结论与阻塞点。`,
				};
			}

			if (circuitTripped) {
				return {
					block: true,
					reason: `[runtime_guard] 连续工具失败熔断已触发（连续 ${consecutiveToolErrors} 次失败，最近工具：${event.toolName}）。请停止盲目重试，分析根因并向用户汇报当前状态或更换思路。`,
				};
			}

			toolCallsInRun += 1;
			return undefined;
		});

		pi.on("tool_execution_end", (event) => {
			if (event.isError) {
				consecutiveToolErrors += 1;
				if (maxConsecutiveToolErrors > 0 && consecutiveToolErrors >= maxConsecutiveToolErrors) {
					circuitTripped = true;
				}
			} else {
				consecutiveToolErrors = 0;
				circuitTripped = false;
			}
		});

		pi.on("before_provider_request", (event, ctx) => {
			const rawPayload = event.payload as Record<string, unknown> | null | undefined;
			if (!rawPayload || typeof rawPayload !== "object") {
				return;
			}

			let payload = rawPayload;
			let changed = false;

			const emptyToolsRes = stripEmptyTools(payload);
			if (emptyToolsRes.changed) {
				payload = emptyToolsRes.payload;
				changed = true;
			}

			const thinkingRes = stripIncompatibleThinking(payload, ctx.model);
			if (thinkingRes.changed) {
				payload = thinkingRes.payload;
				changed = true;
			}

			const effortRes = stripDisabledReasoningEffort(payload);
			if (effortRes.changed) {
				payload = effortRes.payload;
				changed = true;
			}

			if (Array.isArray(payload.messages)) {
				const originalMessages = payload.messages as Array<Record<string, unknown>>;
				const stripped = stripOrphanToolResults(originalMessages) as Array<Record<string, unknown>>;
				if (stripped !== originalMessages) changed = true;

				const replayRequired = needsReasoningContentReplay(ctx.model);
				const patchedMessages = stripped.map((msg) => {
					if (
						replayRequired &&
						msg &&
						msg.role === "assistant" &&
						Array.isArray(msg.tool_calls) &&
						msg.tool_calls.length > 0 &&
						typeof msg.reasoning_content !== "string"
					) {
						changed = true;
						const extracted = extractCanonicalThinking(msg);
						return { ...msg, reasoning_content: extracted };
					}
					return msg;
				});

				if (changed) {
					return { ...payload, messages: patchedMessages };
				}
			}

			if (!changed) return;
			return payload;
		});

		pi.on("tool_result", (event) => {
			if (!Array.isArray(event.content) || event.content.length === 0) return;
			let changed = false;
			const nextContent = event.content.map((block) => {
				if (block && block.type === "text" && typeof block.text === "string") {
					const res = truncateTextHeadTailUtf8(block.text, maxToolResultBytes);
					if (res.truncated) {
						changed = true;
						return {
							...block,
							text: res.text,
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
