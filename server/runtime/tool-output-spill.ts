import { ignoreExpectedError } from "../ignore-expected-error.js";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export const DEFAULT_SPILL_THRESHOLD_CHARS = 12_000;
export const DEFAULT_SPILL_HEAD_CHARS = 4_200;
export const DEFAULT_SPILL_TAIL_CHARS = 1_400;

export interface SpillLargeOutputOptions {
	text: string;
	toolName: string;
	workspaceRootDir?: string;
	thresholdChars?: number;
	headChars?: number;
	tailChars?: number;
}

export interface SpillLargeOutputResult {
	spilled: boolean;
	text: string;
	filePath?: string;
	relPath?: string;
	originalChars: number;
	lineCount: number;
}

function sanitizeFileSegment(raw: string): string {
	return (
		raw
			.replace(/[^a-zA-Z0-9_-]+/g, "_")
			.replace(/^_+|_+$/g, "")
			.slice(0, 48) || "tool"
	);
}

function toWslPathHint(winPath: string): string | null {
	const m = /^([a-zA-Z]):[\\/](.*)$/.exec(winPath.trim());
	if (!m) return null;
	const drive = m[1].toLowerCase();
	const rest = m[2].replace(/\\/g, "/");
	return `/mnt/${drive}/${rest}`;
}

function summarizeJsonStructure(text: string): { isJson: boolean; summary: string } {
	const trimmed = text.trim();
	if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) {
		return { isJson: false, summary: "" };
	}
	try {
		const parsed = JSON.parse(trimmed) as unknown;
		if (Array.isArray(parsed)) {
			return { isJson: true, summary: `JSON 数组（共 ${parsed.length} 项）` };
		}
		if (parsed && typeof parsed === "object") {
			const rec = parsed as Record<string, unknown>;
			const arrayNotes: string[] = [];
			for (const [k, v] of Object.entries(rec)) {
				if (Array.isArray(v)) {
					arrayNotes.push(`${k}[${v.length}]`);
				}
			}
			const keysPreview = Object.keys(rec).slice(0, 8).join(", ");
			const extra = arrayNotes.length > 0 ? `；数组字段: ${arrayNotes.join(", ")}` : "";
			return { isJson: true, summary: `JSON 对象（keys: ${keysPreview}${extra}）` };
		}
	} catch (err) {
		ignoreExpectedError("tool-output-spill: output is not valid JSON; degrade to plain text", err);
	}
	return { isJson: false, summary: "" };
}

/**
 * Industry-standard Spill-to-Disk guard for oversized tool/MCP outputs.
 * Preserves 100% of data on disk under `<workspace>/.scratch/tool_outputs/` while
 * returning a bounded head+tail preview + retrieval hint so LLM context is never
 * flooded by giant paginated lists or dumps.
 */
export function spillLargeToolOutput(opts: SpillLargeOutputOptions): SpillLargeOutputResult {
	const text = opts.text ?? "";
	const threshold = opts.thresholdChars ?? DEFAULT_SPILL_THRESHOLD_CHARS;
	const headChars = opts.headChars ?? DEFAULT_SPILL_HEAD_CHARS;
	const tailChars = opts.tailChars ?? DEFAULT_SPILL_TAIL_CHARS;
	const lineCount = text ? text.split(/\r?\n/).length : 0;

	if (text.length <= threshold) {
		return { spilled: false, text, originalChars: text.length, lineCount };
	}

	const jsonMeta = summarizeJsonStructure(text);
	const ext = jsonMeta.isJson ? "json" : "txt";
	let filePath: string | undefined;
	let relPath: string | undefined;

	if (opts.workspaceRootDir) {
		try {
			const outDir = path.join(opts.workspaceRootDir, ".scratch", "tool_outputs");
			fs.mkdirSync(outDir, { recursive: true });
			const safeTool = sanitizeFileSegment(opts.toolName);
			const fileName = `${safeTool}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}.${ext}`;
			filePath = path.join(outDir, fileName);
			fs.writeFileSync(filePath, text, "utf8");
			relPath = `.scratch/tool_outputs/${fileName}`;
		} catch {
			filePath = undefined;
			relPath = undefined;
		}
	}

	const head = text.slice(0, headChars);
	const tail = tailChars > 0 ? text.slice(-tailChars) : "";
	const omitted = Math.max(0, text.length - head.length - tail.length);
	const wslHint = filePath ? toWslPathHint(filePath) : null;

	const headerLines = [
		`[Large Tool Output Spilled | ${opts.toolName} | ${text.length.toLocaleString()} chars / ${lineCount} lines${jsonMeta.summary ? ` | ${jsonMeta.summary}` : ""}]`,
	];
	if (relPath && filePath) {
		headerLines.push(
			`- 完整原始输出已落盘保存：\`${relPath}\`${wslHint ? `（WSL: \`${wslHint}\`）` : ""}`,
			"- 检索建议：用 `read` 或 `bash`（`grep`/`jq`/`python3`）直接检索该文件，或在下次调用 `tool_invoke` 时传 `filter_regex` 前置过滤，避免大列表撑爆上下文。",
		);
	} else {
		headerLines.push("- 输出超出单次内联上限，已保留头尾预览；下次调用 `tool_invoke` 可传 `filter_regex` 精准筛选。");
	}

	const composed = [
		headerLines.join("\n"),
		"",
		"--- HEAD PREVIEW ---",
		head,
		"",
		`... [omitted ${omitted.toLocaleString()} chars] ...`,
		"",
		"--- TAIL PREVIEW ---",
		tail,
	].join("\n");

	return {
		spilled: true,
		text: composed,
		filePath,
		relPath,
		originalChars: text.length,
		lineCount,
	};
}

export interface FilterToolOutputResult {
	ok: boolean;
	text: string;
	matchedCount: number;
	totalCount: number;
	mode: "json_array" | "lines" | "error";
}

const COMMON_JSON_LIST_KEYS = [
	"items",
	"challenges",
	"results",
	"functions",
	"strings",
	"symbols",
	"data",
	"entries",
	"files",
	"nodes",
];

/**
 * Applies a case-insensitive regex filter against either structured JSON arrays
 * (preserving full matching objects) or plain-text lines.
 */
export function filterToolOutputText(
	rawText: string,
	regexPattern: string,
	maxChars = 10_000,
): FilterToolOutputResult {
	let re: RegExp;
	try {
		re = new RegExp(regexPattern, "i");
	} catch (err) {
		return {
			ok: false,
			text: `Invalid filter_regex "${regexPattern}": ${err instanceof Error ? err.message : String(err)}`,
			matchedCount: 0,
			totalCount: 0,
			mode: "error",
		};
	}

	const trimmed = (rawText ?? "").trim();
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (Array.isArray(parsed)) {
				const matched = parsed.filter((item) => re.test(typeof item === "string" ? item : JSON.stringify(item)));
				const outJson = JSON.stringify(
					{ filter_regex: regexPattern, matched: matched.length, total: parsed.length, items: matched },
					null,
					2,
				);
				return {
					ok: true,
					text: outJson.length > maxChars ? `${outJson.slice(0, maxChars)}\n... [filtered JSON truncated at ${maxChars} chars]` : outJson,
					matchedCount: matched.length,
					totalCount: parsed.length,
					mode: "json_array",
				};
			}
			if (parsed && typeof parsed === "object") {
				const rec = parsed as Record<string, unknown>;
				const listKey =
					COMMON_JSON_LIST_KEYS.find((k) => Array.isArray(rec[k])) ??
					Object.keys(rec).find((k) => Array.isArray(rec[k]) && (rec[k] as unknown[]).length > 0);
				if (listKey) {
					const arr = rec[listKey] as unknown[];
					const matched = arr.filter((item) => re.test(typeof item === "string" ? item : JSON.stringify(item)));
					const metaCopy: Record<string, unknown> = {};
					for (const [k, v] of Object.entries(rec)) {
						if (k === listKey) continue;
						metaCopy[k] = v;
					}
					const outObj = {
						...metaCopy,
						filter_regex: regexPattern,
						filter_field: listKey,
						matched: matched.length,
						total_in_page: arr.length,
						[listKey]: matched,
					};
					const outJson = JSON.stringify(outObj, null, 2);
					return {
						ok: true,
						text: outJson.length > maxChars ? `${outJson.slice(0, maxChars)}\n... [filtered JSON truncated at ${maxChars} chars]` : outJson,
						matchedCount: matched.length,
						totalCount: arr.length,
						mode: "json_array",
					};
				}
			}
		} catch (err) {
			ignoreExpectedError("tool-output-spill: JSON block parse fallback to line-based grep", err);
		}
	}

	const lines = (rawText ?? "").split(/\r?\n/);
	const matchedLines: string[] = [];
	for (let i = 0; i < lines.length; i += 1) {
		if (re.test(lines[i])) {
			matchedLines.push(`${i + 1}: ${lines[i]}`);
		}
	}
	const header = `[filter_regex="${regexPattern}" | matched ${matchedLines.length} / ${lines.length} lines]`;
	const joined = matchedLines.length > 0 ? `${header}\n${matchedLines.join("\n")}` : `${header}\n(no matching lines)`;
	return {
		ok: true,
		text: joined.length > maxChars ? `${joined.slice(0, maxChars)}\n... [filtered lines truncated at ${maxChars} chars]` : joined,
		matchedCount: matchedLines.length,
		totalCount: lines.length,
		mode: "lines",
	};
}
