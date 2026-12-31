import * as crypto from "node:crypto";
import type { ExtensionFactory } from "@mariozechner/pi-coding-agent";
import { stripOrphanToolResults } from "../hanako/core/provider-compat/tool-pairing.js";
import { truncateTextHeadTailUtf8 } from "./compaction-guard.js";

const DEFAULT_MAX_TOOL_RESULT_BYTES = 32 * 1024;

export interface RuntimeGuardsOptions {
	/** Maximum tool calls allowed in a single prompt run before forcing wrap-up. 0 disables (default). */
	maxToolCallsPerRun?: number;
	/** Hard assistant turn budget for bounded workers (0 disables). */
	maxTurns?: number;
	/** Hard context token ceiling for bounded workers before forcing wrap-up (0 disables). */
	maxTokens?: number;
	/** Maximum consecutive tool errors before nudging the model to switch strategy. Default: 3. 0 disables. */
	maxConsecutiveToolErrors?: number;
	/** Maximum identical tool+args repetitions inside the recent window before blocking the duplicate. 0 disables. */
	maxDuplicateToolCalls?: number;
	/** Maximum repeated identical error signatures (even with minor arg tweaks) before forcing pivot. Default: 3. */
	maxRepeatedErrorHash?: number;
	/** Maximum byte size for a single text tool result block before head/tail truncation. */
	maxToolResultBytes?: number;
	/**
	 * Soft delegation nudge for Coordinator (`general`) mode: allow up to N consecutive hands-on calls
	 * (`bash`, `bg_exec`, `write`, `edit`) for quick triage/flag submission/daemons, then emit a single
	 * non-locking brake nudging delegation via `spawn_subagent` and reset the streak. 0 disables.
	 */
	coordinatorHandsOnNudgeThreshold?: number;
	/** Dynamic getter for coordinator soft-nudge threshold (tracks live `执刀` <-> `总控` switches). */
	getCoordinatorHandsOnNudgeThreshold?: () => number;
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

const POLLING_EXEMPT_TOOLS = /(?:status|list_subagents|check_background|analysis_status)/i;
const COORDINATOR_HANDS_ON_TOOLS = new Set(["bash", "bg_exec", "write", "edit"]);
const COORDINATOR_DELEGATION_TOOLS = new Set([
	"spawn_subagent",
	"spawn_leader",
	"promote_to_leader",
	"spawn_kb_scout",
	"steer_subagent",
]);

function canonicalToolSignature(toolName: string, input: unknown): string {
	try {
		const normalized =
			input && typeof input === "object" && !Array.isArray(input)
				? Object.keys(input as Record<string, unknown>)
						.sort()
						.reduce<Record<string, unknown>>((acc, k) => {
							acc[k] = (input as Record<string, unknown>)[k];
							return acc;
						}, {})
				: input;
		return `${toolName}::${JSON.stringify(normalized ?? {})}`;
	} catch {
		return `${toolName}::${String(input ?? "")}`;
	}
}

export function computeSemanticErrorHash(toolName: string, rawErrorText: string): string {
	const normalized = String(rawErrorText || "")
		.toLowerCase()
		.replace(/0x[0-9a-f]+/g, "0xHEX")
		.replace(/\b\d{2,}\b/g, "NUM")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 260);
	return crypto.createHash("sha1").update(`${toolName}::${normalized}`).digest("hex").slice(0, 12);
}

function extractResultText(result: unknown): string {
	if (!result || typeof result !== "object") return String(result ?? "");
	const r = result as { content?: unknown; message?: unknown };
	if (Array.isArray(r.content)) {
		return r.content
			.filter((b): b is { type?: string; text?: string } => Boolean(b && typeof b === "object"))
			.map((b) => b.text || "")
			.join("\n");
	}
	if (typeof r.message === "string") return r.message;
	return "";
}

export function createRuntimeGuardsExtensionFactory(options: RuntimeGuardsOptions = {}): ExtensionFactory {
	// Default 0 (uncapped) for productive multi-step work; guard against degenerate loops,
	// repeated error hashes, and explicit worker turn/token budgets instead.
	const maxToolCallsPerRun = options.maxToolCallsPerRun ?? 0;
	const maxTurns = options.maxTurns ?? 0;
	const maxTokens = options.maxTokens ?? 0;
	const maxConsecutiveToolErrors = options.maxConsecutiveToolErrors ?? 3;
	const maxDuplicateToolCalls = options.maxDuplicateToolCalls ?? 3;
	const maxRepeatedErrorHash = options.maxRepeatedErrorHash ?? 3;
	const maxToolResultBytes = options.maxToolResultBytes ?? DEFAULT_MAX_TOOL_RESULT_BYTES;
	const resolveHandsOnThreshold = () =>
		options.getCoordinatorHandsOnNudgeThreshold
			? Math.max(0, Math.floor(options.getCoordinatorHandsOnNudgeThreshold()))
			: Math.max(0, Math.floor(options.coordinatorHandsOnNudgeThreshold ?? 0));

	return (pi) => {
		let toolCallsInRun = 0;
		let turnsInRun = 0;
		let consecutiveToolErrors = 0;
		let lastFailedToolName = "";
		let recentSignatures: string[] = [];
		let recentErrorHashes: string[] = [];
		let repeatedErrorLockTool = "";
		let consecutiveHandsOnCalls = 0;

		pi.on("before_agent_start", () => {
			toolCallsInRun = 0;
			turnsInRun = 0;
			consecutiveToolErrors = 0;
			lastFailedToolName = "";
			recentSignatures = [];
			recentErrorHashes = [];
			repeatedErrorLockTool = "";
			consecutiveHandsOnCalls = 0;
		});

		pi.on("turn_start", () => {
			turnsInRun += 1;
		});

		pi.on("tool_call", (event, ctx) => {
			if (COORDINATOR_DELEGATION_TOOLS.has(event.toolName)) {
				consecutiveHandsOnCalls = 0;
			}
			const handsOnLimit = resolveHandsOnThreshold();
			if (handsOnLimit > 0 && COORDINATOR_HANDS_ON_TOOLS.has(event.toolName)) {
				if (consecutiveHandsOnCalls >= handsOnLimit) {
					// One-time soft brake: remind Coordinator to delegate sustained work, then reset
					// so legitimate urgent wrap-up / flag submission is NEVER permanently locked out.
					consecutiveHandsOnCalls = 0;
					return {
						block: true,
						reason: `[coordinator_guard] 你当前处于「总控 (general)」模式，已连续亲自执行 ${handsOnLimit} 次动手工具（bash/bg_exec/write/edit）且未调度子代理。轻量验证、提交 Flag 或挂起后台守护可亲自做，但持续分析/脚本解题请立刻用 spawn_subagent(mode="worker", async=true) 或 spawn_leader 并行委派给子代理，保持主控上下文清爽（若确属收尾必要动作，重新调用即可继续）。`,
					};
				}
				consecutiveHandsOnCalls += 1;
			}
			if (maxTurns > 0 && turnsInRun > maxTurns) {
				return {
					block: true,
					reason: `[runtime_guard] 已达到本任务轮次硬预算上限 (${maxTurns} 轮)。请停止调用新工具，立即按结构化回报契约汇总当前已证实 Facts、产物路径、Dead-Ends 与下一步提案。`,
				};
			}

			if (maxTokens > 0) {
				const usage = ctx?.getContextUsage?.();
				if (usage && typeof usage.tokens === "number" && usage.tokens >= maxTokens) {
					return {
						block: true,
						reason: `[runtime_guard] 已达到本任务 Token 硬预算上限 (${usage.tokens}/${maxTokens})。请停止继续调用工具，立即提交精炼结构化回报并释放控制权。`,
					};
				}
			}

			if (maxToolCallsPerRun > 0 && toolCallsInRun >= maxToolCallsPerRun) {
				return {
					block: true,
					reason: `[runtime_guard] 已达到本次任务工具调用上限 (${maxToolCallsPerRun})。请停止继续调用工具，直接汇总当前已获取的证据、结论与阻塞点。`,
				};
			}

			if (maxDuplicateToolCalls > 0 && !POLLING_EXEMPT_TOOLS.test(event.toolName)) {
				const sig = canonicalToolSignature(event.toolName, (event as { input?: unknown }).input);
				const repeatCount = recentSignatures.filter((s) => s === sig).length;
				if (repeatCount >= maxDuplicateToolCalls) {
					return {
						block: true,
						reason: `[runtime_guard] 检测到死循环：工具 ${event.toolName} 已使用完全相同的参数重复调用 ${repeatCount + 1} 次。请停止重复执行，检查参数是否正确（例如 PIE 地址换算或 schema 参数名），或切换新思路/工具继续推进。`,
					};
				}
				recentSignatures.push(sig);
				if (recentSignatures.length > 12) recentSignatures.shift();
			}

			if (repeatedErrorLockTool && event.toolName === repeatedErrorLockTool) {
				repeatedErrorLockTool = "";
				return {
					block: true,
					reason: `[runtime_guard] 检测到语义死循环：工具 ${event.toolName} 已连续 ${maxRepeatedErrorHash} 次命中相同错误根因（即使微调了参数）。请停止原地打转，换一种验证路径、切换工具，或调用 spawn_kb_scout 启动逆风局只读查库换思路 / 向 Leader 回报阻塞。`,
				};
			}

			if (
				maxConsecutiveToolErrors > 0 &&
				consecutiveToolErrors >= maxConsecutiveToolErrors &&
				event.toolName === lastFailedToolName
			) {
				return {
					block: true,
					reason: `[runtime_guard] 工具 ${event.toolName} 已连续失败 ${consecutiveToolErrors} 次。请先分析报错根因，改用其他工具或调整方案后再继续（允许切换其他工具恢复）。`,
				};
			}

			toolCallsInRun += 1;
			return undefined;
		});

		pi.on("tool_execution_end", (event) => {
			if (event.isError) {
				consecutiveToolErrors += 1;
				lastFailedToolName = event.toolName;
				if (maxRepeatedErrorHash > 0) {
					const errText = extractResultText((event as { result?: unknown }).result);
					const hash = computeSemanticErrorHash(event.toolName, errText);
					recentErrorHashes.push(hash);
					if (recentErrorHashes.length > 10) recentErrorHashes.shift();
					const sameCount = recentErrorHashes.filter((h) => h === hash).length;
					if (sameCount >= maxRepeatedErrorHash) {
						repeatedErrorLockTool = event.toolName;
					}
				}
			} else {
				consecutiveToolErrors = 0;
				lastFailedToolName = "";
				repeatedErrorLockTool = "";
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
