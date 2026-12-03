import {
	type CompactionResult,
	type ExtensionFactory,
	estimateTokens,
} from "@mariozechner/pi-coding-agent";

export interface CompactionGuardOptions {
	/** Trigger proactive auto-compaction when context usage ratio reaches this threshold (0..1). Default: 0.80 */
	autoCompactRatio?: number;
	/** Fall back to local lossy compaction when summarization input exceeds this ratio of contextWindow. Default: 0.85 */
	hardTruncateRatio?: number;
	/** Enable proactive auto-compaction on agent_end (typically enabled for main sessions). */
	enableProactiveCompact?: boolean;
}

const DEFAULT_CONTEXT_WINDOW = 128_000;
const MIN_RESERVE_TOKENS = 16_384;
const MAX_LOCAL_SUMMARY_CHARS = 18_000;

function safeSliceUtf8(buf: Buffer, start: number, end: number): string {
	let s = Math.max(0, start);
	let e = Math.min(buf.length, end);
	while (s < buf.length && (buf[s] & 0xc0) === 0x80) s++;
	while (e < buf.length && (buf[e] & 0xc0) === 0x80) e++;
	return buf.slice(s, e).toString("utf8");
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes}B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

export function truncateTextHeadTailUtf8(
	text: string,
	maxBytes: number,
): { text: string; truncated: boolean; originalBytes: number } {
	const originalBytes = Buffer.byteLength(text, "utf8");
	if (originalBytes <= maxBytes) {
		return { text, truncated: false, originalBytes };
	}
	const headBytes = Math.floor(maxBytes * 0.4);
	const tailBytes = Math.floor(maxBytes * 0.4);
	const buf = Buffer.from(text, "utf8");
	const head = safeSliceUtf8(buf, 0, headBytes);
	const tail = safeSliceUtf8(buf, buf.length - tailBytes, buf.length);
	const omittedBytes = Math.max(
		0,
		originalBytes - Buffer.byteLength(head, "utf8") - Buffer.byteLength(tail, "utf8"),
	);
	const marker = `\n\n[... 已省略 ${formatBytes(omittedBytes)} (原始长度 ${formatBytes(originalBytes)}) 以保护上下文窗口 ...]\n\n`;
	return {
		text: head + marker + tail,
		truncated: true,
		originalBytes,
	};
}

function extractPlainMessageText(message: unknown): string {
	if (!message || typeof message !== "object") return "";
	const msg = message as { content?: unknown };
	if (typeof msg.content === "string") return msg.content.trim();
	if (!Array.isArray(msg.content)) return "";
	const parts: string[] = [];
	for (const block of msg.content) {
		if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
			const txt = (block as { text?: unknown }).text;
			if (typeof txt === "string" && txt.trim()) {
				parts.push(txt.trim());
			}
		}
	}
	return parts.join("\n");
}

function estimateMessagesTokensSafe(messages: ReadonlyArray<unknown> | undefined): number {
	if (!Array.isArray(messages) || messages.length === 0) return 0;
	let total = 0;
	for (const msg of messages) {
		try {
			total += estimateTokens(msg as Parameters<typeof estimateTokens>[0]);
		} catch {
			total += Math.ceil(JSON.stringify(msg ?? "").length / 4);
		}
	}
	return total;
}

/**
 * Rebuild a safe, self-contained compaction checkpoint locally without calling an LLM.
 * Strips half-open tool_calls / tool_results / thinking blocks from the compacted region
 * while preserving Pi's exact `firstKeptEntryId` boundary for the recent tail.
 */
function buildLossyLocalCompaction(
	branchEntries: ReadonlyArray<unknown>,
	preparation: {
		firstKeptEntryId?: string;
		tokensBefore?: number;
		previousSummary?: string;
		messagesToSummarize?: unknown[];
	},
	reason: string,
): CompactionResult | null {
	const firstKeptEntryId = typeof preparation.firstKeptEntryId === "string" ? preparation.firstKeptEntryId : "";
	if (!firstKeptEntryId) return null;

	const entries = branchEntries.filter(
		(e): e is Record<string, unknown> => Boolean(e && typeof e === "object" && (e as { type?: unknown }).type !== "session"),
	);
	const keptIdx = entries.findIndex((e) => e.id === firstKeptEntryId);
	if (keptIdx <= 0) return null;

	const compactedSlice = entries.slice(0, keptIdx);
	const sections: string[] = [
		"# Local Context Compaction Checkpoint",
		`Reason: ${reason}. Tool calls, tool results, and hidden reasoning in the compacted region were stripped to prevent context overflow deadlock; the recent tail after this checkpoint remains verbatim.`,
	];

	if (typeof preparation.previousSummary === "string" && preparation.previousSummary.trim()) {
		sections.push("## Earlier Summary", preparation.previousSummary.trim().slice(0, 4000));
	}

	const transcriptLines: string[] = [];
	let omittedToolResults = 0;
	for (const entry of compactedSlice) {
		if (entry.type === "compaction" && typeof entry.summary === "string" && entry.summary.trim()) {
			transcriptLines.push(`### Prior Compaction\n${entry.summary.trim().slice(0, 2000)}`);
			continue;
		}
		if (entry.type !== "message" || !entry.message || typeof entry.message !== "object") continue;
		const msg = entry.message as { role?: string };
		if (msg.role === "toolResult" || msg.role === "tool_result") {
			omittedToolResults += 1;
			continue;
		}
		if (msg.role !== "user" && msg.role !== "assistant") continue;
		const text = extractPlainMessageText(msg);
		if (!text) continue;
		const clipped = text.length > 1200 ? `${text.slice(0, 800)}\n...\n${text.slice(-300)}` : text;
		transcriptLines.push(`### ${msg.role === "user" ? "User" : "Assistant"}\n${clipped}`);
	}

	if (transcriptLines.length > 0) {
		let joined = transcriptLines.join("\n\n");
		if (joined.length > MAX_LOCAL_SUMMARY_CHARS) {
			joined = `...[truncated earlier turns]...\n\n${joined.slice(-MAX_LOCAL_SUMMARY_CHARS)}`;
		}
		sections.push("## Reconstructed Conversation Highlights", joined);
	}

	if (omittedToolResults > 0) {
		sections.push(`## Omitted Tool Payloads\n- ${omittedToolResults} historical tool result messages omitted.`);
	}

	sections.push(
		"## Continuation Rule",
		"- Continue directly from the newest retained turns without repeating completed steps.",
	);

	return {
		summary: sections.join("\n\n"),
		firstKeptEntryId,
		tokensBefore: Number(preparation.tokensBefore) || 0,
		details: {
			mode: "lossy-local-fallback",
			reason,
		},
	};
}

export function createCompactionGuardExtensionFactory(options: CompactionGuardOptions = {}): ExtensionFactory {
	const autoCompactRatio = options.autoCompactRatio ?? 0.8;
	const hardTruncateRatio = options.hardTruncateRatio ?? 0.85;
	const enableProactiveCompact = options.enableProactiveCompact ?? true;

	return (pi) => {
		let proactiveCompactInFlight = false;

		pi.on("session_before_compact", (event, ctx) => {
			const prep = event.preparation as {
				firstKeptEntryId?: string;
				tokensBefore?: number;
				previousSummary?: string;
				messagesToSummarize?: unknown[];
				turnPrefixMessages?: unknown[];
				isSplitTurn?: boolean;
			} | undefined;
			if (!prep) return;

			const contextWindow = ctx.model?.contextWindow || DEFAULT_CONTEXT_WINDOW;
			const maxSafeSummaryInput = Math.floor(contextWindow * hardTruncateRatio);
			const historyTokens = estimateMessagesTokensSafe(prep.messagesToSummarize);
			const turnPrefixTokens = prep.isSplitTurn ? estimateMessagesTokensSafe(prep.turnPrefixMessages) : 0;
			const worstCaseTokens = Math.max(historyTokens, turnPrefixTokens);

			if (worstCaseTokens > maxSafeSummaryInput) {
				const fallback = buildLossyLocalCompaction(
					event.branchEntries || [],
					prep,
					`summarization input (${worstCaseTokens} tokens) exceeded ${Math.round(hardTruncateRatio * 100)}% of context window (${contextWindow})`,
				);
				if (fallback) {
					return { compaction: fallback };
				}
			}
			return undefined;
		});

		if (enableProactiveCompact) {
			pi.on("agent_end", (_event, ctx) => {
				if (proactiveCompactInFlight) return;
				const usage = ctx.getContextUsage?.();
				if (!usage || typeof usage.tokens !== "number" || !usage.contextWindow) return;

				const reserve = Math.max(MIN_RESERVE_TOKENS, Math.floor(usage.contextWindow * 0.1));
				const ratio = usage.tokens / usage.contextWindow;
				const remaining = usage.contextWindow - usage.tokens;

				if (ratio >= autoCompactRatio || remaining <= reserve) {
					proactiveCompactInFlight = true;
					try {
						ctx.compact({
							customInstructions:
								"Preserve all discovered assets, target URLs, file paths, line numbers, verified findings, credentials/tokens, and active next steps concisely.",
							onComplete: () => {
								proactiveCompactInFlight = false;
							},
							onError: () => {
								proactiveCompactInFlight = false;
							},
						});
					} catch {
						proactiveCompactInFlight = false;
					}
				}
			});
		}
	};
}
