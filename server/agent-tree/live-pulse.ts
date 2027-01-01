/**
 * Pure helpers for low-frequency live pulses on ● Agent circles (Milestone 6A / C1 + C3).
 * No I/O, no store access: easy to unit-test.
 */

export function compactWhitespace(value: unknown): string {
	return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function truncatePulse(value: unknown, max: number): string {
	const compact = compactWhitespace(value);
	const limit = Math.max(1, Math.floor(max));
	if (compact.length <= limit) return compact;
	return `${compact.slice(0, Math.max(0, limit - 1))}…`;
}

/** Strip fenced code, Markdown table rows, thinking markers and list/heading noise -> one clean sentence. */
export function stripMarkdownNoise(raw: unknown): string {
	let text = String(raw ?? "");
	text = text.replace(/```[\s\S]*?(?:```|$)/g, " ");
	text = text.replace(/<thinking>[\s\S]*?<\/thinking>/gim, " ");
	text = text.replace(/\[thinking\][\s\S]*$/i, " ");
	const kept: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		if (/^\|.*\|$/.test(trimmed)) continue; // markdown table row
		if (/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(trimmed)) continue; // separator row
		kept.push(trimmed);
	}
	text = kept.join(" ").replace(/\*\*|__|`/g, "");
	text = text.replace(/^#{1,6}\s+/gm, "");
	text = text.replace(/(^|\s)[-*•]\s+/g, "$1");
	text = text.replace(/(^|\s)\d+[.)、]\s+/g, "$1");
	return compactWhitespace(text);
}

export function sanitizePulseText(raw: unknown, max: number): string {
	return truncatePulse(stripMarkdownNoise(raw), max);
}

/** Clean single-sentence settlement summary for ● Agent node.summary / meta.latestText. */
export function cleanSettlementSummary(raw: unknown, max = 160): string {
	const oneLine = sanitizePulseText(raw, max);
	if (oneLine) return oneLine;
	const fallback = String(raw ?? "").replace(/```/g, " ").replace(/\|/g, " ");
	return truncatePulse(fallback, max);
}

const BRIEF_KEYS = [
	"command",
	"cmd",
	"path",
	"file_path",
	"filePath",
	"query",
	"pattern",
	"url",
	"title",
	"name",
	"scope_id",
	"agent_id",
	"fact_id",
	"target_scope_id",
	"tool_name",
	"tool",
	"message",
	"action",
	"id",
];

/** Compact tool argument digest (<=32 chars): e.g. "python3 exp.py" / "ctf2_start_env". */
export function buildToolBrief(toolName: string, args: unknown): string {
	if (!args || typeof args !== "object" || Array.isArray(args)) return "";
	const record = args as Record<string, unknown>;
	let picked = "";
	for (const key of BRIEF_KEYS) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) {
			picked = value;
			break;
		}
	}
	if (!picked) return "";
	const firstLine = picked.split(/\r?\n/).find((line) => line.trim()) ?? "";
	const cleaned = compactWhitespace(firstLine);
	if (!cleaned) return "";
	const brief = toolName === "bash" || toolName === "shell" ? cleaned.split(" ").slice(0, 2).join(" ") : cleaned;
	return truncatePulse(brief, 32);
}
