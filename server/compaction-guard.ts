import {
	type CompactionResult,
	type ExtensionFactory,
	estimateTokens,
} from "@mariozechner/pi-coding-agent";
import * as fs from "node:fs";
import {
	getCommanderStatePath,
	writeCommanderState,
} from "./agent-tree/board-mirror.js";

export interface CompactionGuardOptions {
	/** Trigger proactive auto-compaction when context usage ratio reaches this threshold (0..1). Default: 0.80 */
	autoCompactRatio?: number;
	/**
	 * Optional explicit token ceiling for proactive auto-compaction.
	 * Defaults to undefined (pure proportional ~80% of model contextWindow, e.g. ~800K on 1M models)
	 * so long-window models keep full KV Cache prefix hits and exact recall.
	 */
	autoCompactMaxTokens?: number;
	/** Fall back to local lossy compaction when summarization input exceeds this ratio of contextWindow. Default: 0.85 */
	hardTruncateRatio?: number;
	/** Enable proactive auto-compaction on agent_end (typically enabled for main sessions). */
	enableProactiveCompact?: boolean;
	workspaceId?: string;
	workspaceRootDir?: string;
	sessionId?: string;
}

const DEFAULT_CONTEXT_WINDOW = 128_000;
const MIN_RESERVE_TOKENS = 16_384;
const MAX_LOCAL_SUMMARY_CHARS = 18_000;
export const COMPACTION_HANDOVER_RATIO = 0.8;

export function ensureCommanderHandoverFile(workspaceRootDir: string): string {
	const target = getCommanderStatePath(workspaceRootDir);
	if (!fs.existsSync(target)) {
		writeCommanderState(
			workspaceRootDir,
			[
				"<!-- secdeck:auto-commander-state -->",
				"# Commander State",
				"- Status: auto-initialized before compaction",
				"- Root must keep this handover under 150 lines: current branches, next moves, key facts, recorded flags, open proof gaps.",
				"",
			].join("\n"),
		);
	}
	return target;
}

export function buildCommanderHandoverReminder(workspaceRootDir: string): string {
	const file = ensureCommanderHandoverFile(workspaceRootDir);
	const rel = ".secdeck/board/commander-state.md";
	return [
		`[Compaction handover @ ~80–85% · ${rel}]`,
		`Context is near the compaction line. Before/after compaction: write current campaign state (allocations, next moves, credentials/flags, open proof gaps) to \`${rel}\` (<150 lines), then read it back to restore situational awareness. File: ${file}`,
		"After compaction, first read `.secdeck/board/commander-state.md` and `.secdeck/board/INDEX.md` (or board_recall) before resuming.",
	].join("\n");
}

export interface ObservationMaskingOptions {
	/** Number of newest toolResult messages to keep completely verbatim. Default: 6. */
	keepRecentToolResults?: number;
	/**
	 * Discrete epoch batch size for advancing the masking frontier.
	 * Keeping cutoff quantized in steps of `batchSize` ensures 5 out of 6 turns keep the
	 * masked historical prefix 100% byte-identical for LLM KV prefix caching. Default: 6.
	 */
	batchSize?: number;
	/** Minimum char length of an individual toolResult before it is eligible to mask. Default: 1600. */
	minBlockChars?: number;
	/** Minimum cumulative chars across eligible old toolResults before masking triggers. Default: 18000. */
	minTotalRawChars?: number;
}

export interface ObservationMaskingStats {
	totalToolResults: number;
	epochCutoff: number;
	maskedCount: number;
	charsSaved: number;
}

const HIGH_VALUE_INDICATOR_RE =
	/(?:flag\{[^}\r\n]{2,120}\}|ctf\{[^}\r\n]{2,120}\}|HTTP\/[12](?:\.\d)?\s+[2345]\d\d|uid=0\(root\)|UNLOCKED|0x[0-9a-f]{6,16})/i;
const SPILL_PATH_RE = /(?:[A-Za-z]:\\|\/)[^\s"'`<>|]*\.scratch[\\/]+tool_outputs[\\/][^\s"'`<>|]+/;

function extractToolResultPlainText(msg: Record<string, unknown>): string {
	const content = msg.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
			const t = (block as { text?: unknown }).text;
			if (typeof t === "string") parts.push(t);
		}
	}
	return parts.join("\n");
}

function buildMaskedToolResultStub(toolName: string, rawText: string): string {
	const lines = rawText
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	const firstLine = (lines[0] || "(empty)").slice(0, 140);
	const spillMatch = rawText.match(SPILL_PATH_RE);
	const keptIndicators: string[] = [];
	for (const line of lines) {
		if (keptIndicators.length >= 2) break;
		if (line !== firstLine && HIGH_VALUE_INDICATOR_RE.test(line)) {
			keptIndicators.push(line.slice(0, 160));
		}
	}

	const stubLines: string[] = [
		`[observation_masked tool="${toolName}" orig_chars=${rawText.length}] 首行: ${firstLine}`,
	];
	if (spillMatch) {
		stubLines.push(`- 完整落盘路径: ${spillMatch[0]}`);
	}
	for (const ind of keptIndicators) {
		stubLines.push(`- 关键保留行: ${ind}`);
	}
	stubLines.push(
		"- 已归档历史大输出；已提交原语/发现以共享黑板 <turn_blackboard_context>/<board_delta> 为准，如需原文请按需 read 落盘文件或重跑精确命令。",
	);
	return stubLines.join("\n");
}

/**
 * KV-Cache-Friendly, Board-Coupled Epoch Observation Masking (M3):
 * Masks stale large `toolResult` payloads in discrete epoch batches (`floor(eligible / batchSize) * batchSize`)
 * so historical prefixes stay byte-identical across most turns (preserving KV prefix cache) while
 * reclaiming 40-52% context bloat on long sessions. Never mutates input messages or disk JSONL.
 */
export function applyEpochObservationMasking<T extends Record<string, unknown>>(
	messages: ReadonlyArray<T>,
	opts: ObservationMaskingOptions = {},
): { messages: T[]; stats: ObservationMaskingStats } {
	const keepRecent = Math.max(2, opts.keepRecentToolResults ?? 6);
	const batchSize = Math.max(1, opts.batchSize ?? 6);
	const minBlockChars = Math.max(256, opts.minBlockChars ?? 1600);
	const minTotalRawChars = Math.max(0, opts.minTotalRawChars ?? 18_000);

	const toolResultIndices: number[] = [];
	for (let i = 0; i < messages.length; i += 1) {
		const role = (messages[i] as { role?: unknown }).role;
		if (role === "toolResult" || role === "tool_result") {
			toolResultIndices.push(i);
		}
	}

	const rawEligible = Math.max(0, toolResultIndices.length - keepRecent);
	const epochCutoff = Math.floor(rawEligible / batchSize) * batchSize;
	if (epochCutoff <= 0) {
		return {
			messages: messages.slice(),
			stats: {
				totalToolResults: toolResultIndices.length,
				epochCutoff: 0,
				maskedCount: 0,
				charsSaved: 0,
			},
		};
	}

	const eligibleIndices = toolResultIndices.slice(0, epochCutoff);
	let eligibleRawChars = 0;
	const rawTextByIdx = new Map<number, string>();
	for (const idx of eligibleIndices) {
		const txt = extractToolResultPlainText(messages[idx]);
		rawTextByIdx.set(idx, txt);
		if (txt.length >= minBlockChars && !txt.startsWith("[observation_masked ")) {
			eligibleRawChars += txt.length;
		}
	}

	if (eligibleRawChars < minTotalRawChars) {
		return {
			messages: messages.slice(),
			stats: {
				totalToolResults: toolResultIndices.length,
				epochCutoff,
				maskedCount: 0,
				charsSaved: 0,
			},
		};
	}

	const next = messages.slice();
	let maskedCount = 0;
	let charsSaved = 0;

	for (const idx of eligibleIndices) {
		const rawText = rawTextByIdx.get(idx) ?? "";
		if (rawText.length < minBlockChars || rawText.startsWith("[observation_masked ")) continue;
		const msg = next[idx];
		const toolName = typeof msg.toolName === "string" && msg.toolName ? msg.toolName : "tool";
		const stub = buildMaskedToolResultStub(toolName, rawText);
		if (stub.length >= rawText.length) continue;

		charsSaved += rawText.length - stub.length;
		maskedCount += 1;

		if (typeof msg.content === "string") {
			next[idx] = { ...msg, content: stub };
		} else if (Array.isArray(msg.content)) {
			// Preserve any non-text blocks (e.g. screenshots/images) while replacing text payload with stub
			const nonTextBlocks = (msg.content as unknown[]).filter(
				(b) => !(b && typeof b === "object" && (b as { type?: unknown }).type === "text"),
			);
			next[idx] = {
				...msg,
				content: [{ type: "text", text: stub }, ...nonTextBlocks],
			};
		}
	}

	return {
		messages: next,
		stats: {
			totalToolResults: toolResultIndices.length,
			epochCutoff,
			maskedCount,
			charsSaved,
		},
	};
}

export function computeProactiveCompactThreshold(
	contextWindow: number,
	autoCompactRatio = 0.8,
	autoCompactMaxTokens?: number,
): number {
	const win = Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : DEFAULT_CONTEXT_WINDOW;
	const byRatio = Math.floor(win * autoCompactRatio);
	const byReserve = Math.max(MIN_RESERVE_TOKENS, win - Math.max(MIN_RESERVE_TOKENS, Math.floor(win * 0.1)));
	const cap =
		typeof autoCompactMaxTokens === "number" && Number.isFinite(autoCompactMaxTokens) && autoCompactMaxTokens > 0
			? autoCompactMaxTokens
			: byRatio;
	return Math.max(32_000, Math.min(byRatio, byReserve, cap));
}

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
	const autoCompactMaxTokens = options.autoCompactMaxTokens;
	const hardTruncateRatio = options.hardTruncateRatio ?? 0.85;
	const enableProactiveCompact = options.enableProactiveCompact ?? true;

	return (pi) => {
		let proactiveCompactInFlight = false;

		pi.on("session_before_compact", (event, ctx) => {
			if (options.workspaceRootDir) ensureCommanderHandoverFile(options.workspaceRootDir);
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
					`summarization input (${worstCaseTokens} tokens) exceeded safe compaction limit (${maxSafeSummaryInput})`,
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

				const triggerTokens = computeProactiveCompactThreshold(
					usage.contextWindow,
					autoCompactRatio,
					autoCompactMaxTokens,
				);

				if (usage.tokens >= triggerTokens) {
					if (options.workspaceRootDir) ensureCommanderHandoverFile(options.workspaceRootDir);
					proactiveCompactInFlight = true;
					try {
						ctx.compact({
							customInstructions:
								"Preserve all discovered assets, target URLs, file paths, line numbers, verified findings, credentials/tokens, active next steps, and the Root handover in .secdeck/board/commander-state.md (<150 lines). After compaction resume from that file plus .secdeck/board/INDEX.md.",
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
