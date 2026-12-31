import * as fs from "node:fs";
import * as path from "node:path";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";

const IGNORED_DIRS = new Set([
	".git",
	"node_modules",
	".venv",
	"venv",
	"__pycache__",
	"dist",
	"build",
	"target",
	".secdeck",
]);

const MAX_FILE_BYTES = 2 * 1024 * 1024; // Skip files > 2MB (firmware dumps, archives, ISOs)
const MAX_FILES_SCANNED = 4000;
const MAX_OUTPUT_BYTES = 32 * 1024;
const GREP_DEADLINE_MS = 10_000;
const FIND_DEADLINE_MS = 8_000;

function globToRegExp(glob: string): RegExp {
	const clean = glob.trim().replace(/\\/g, "/");
	let out = "^";
	for (let i = 0; i < clean.length; i += 1) {
		const ch = clean[i];
		if (ch === "*") {
			if (clean[i + 1] === "*") {
				out += ".*";
				i += 1;
				if (clean[i + 1] === "/") i += 1;
			} else {
				out += "[^/]*";
			}
		} else if (ch === "?") {
			out += "[^/]";
		} else if (/[.+^${}()|[\]\\]/.test(ch)) {
			out += `\\${ch}`;
		} else {
			out += ch;
		}
	}
	out += "$";
	return new RegExp(out, "i");
}

function isLikelyBinaryBuffer(buf: Buffer): boolean {
	const probeLen = Math.min(buf.length, 512);
	for (let i = 0; i < probeLen; i += 1) {
		if (buf[i] === 0) return true;
	}
	return false;
}

function resolveTarget(cwd: string, rawPath?: string): string {
	const trimmed = (rawPath || ".").trim();
	if (!trimmed || trimmed === ".") return path.resolve(cwd);
	return path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(cwd, trimmed);
}

/**
 * Pure-Node, zero-external-binary `grep` & `find` tools replacing Pi's built-in `rg`/`fd` wrappers.
 * Never attempts network downloads of `rg.exe`/`fd.exe` on Windows, skips binary and >2MB files
 * (such as firmware dumps/archives), and enforces strict wall-clock deadlines so searches NEVER hang.
 */
export function createSafeFsTools(cwd: string): ToolDefinition[] {
	const grepTool = defineTool({
		name: "grep",
		label: "grep",
		description:
			"Fast, timeout-bounded pure-Node content search (never blocks downloading rg, automatically skips binary files and >2MB archives/dumps). Returns matching file:line entries.",
		parameters: Type.Object({
			pattern: Type.String({ description: "Search pattern (regex or literal string)." }),
			path: Type.Optional(Type.String({ description: "Directory or file to search (default: workspace root)." })),
			glob: Type.Optional(Type.String({ description: "Optional filename/path glob filter (e.g. '*.py', '**/*.ts')." })),
			ignoreCase: Type.Optional(Type.Boolean({ description: "Case-insensitive search (default false)." })),
			literal: Type.Optional(Type.Boolean({ description: "Treat pattern as literal string (default false)." })),
			context: Type.Optional(Type.Number({ description: "Lines of context before/after match (default 0, max 5)." })),
			limit: Type.Optional(Type.Number({ description: "Maximum number of matches (default 100, max 200)." })),
		}),
		async execute(_toolCallId, params, signal) {
			const searchRoot = resolveTarget(cwd, params.path);
			if (!fs.existsSync(searchRoot)) {
				return {
					content: [{ type: "text" as const, text: `Path not found: ${searchRoot}` }],
					details: { ok: false, matches: 0, scannedFiles: 0, truncated: false },
					isError: true,
				};
			}

			let regex: RegExp;
			try {
				const src = params.literal
					? params.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
					: params.pattern;
				regex = new RegExp(src, params.ignoreCase ? "i" : "");
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Invalid regex pattern: ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					details: { ok: false, matches: 0, scannedFiles: 0, truncated: false },
					isError: true,
				};
			}

			const globRe = params.glob?.trim() ? globToRegExp(params.glob) : null;
			const limit = Math.min(200, Math.max(1, Math.floor(params.limit ?? 100)));
			const ctxLines = Math.min(5, Math.max(0, Math.floor(params.context ?? 0)));
			const deadline = Date.now() + GREP_DEADLINE_MS;

			const rootStat = fs.statSync(searchRoot);
			const isDir = rootStat.isDirectory();
			const stack: string[] = [searchRoot];
			const outLines: string[] = [];
			let matches = 0;
			let scannedFiles = 0;
			let outputBytes = 0;
			let truncatedReason = "";

			const scanFile = (filePath: string) => {
				if (matches >= limit || outputBytes >= MAX_OUTPUT_BYTES) return;
				let stat: fs.Stats;
				try {
					stat = fs.statSync(filePath);
				} catch {
					return;
				}
				if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FILE_BYTES) return;

				const rel = isDir ? path.relative(searchRoot, filePath).replace(/\\/g, "/") : path.basename(filePath);
				if (globRe && !globRe.test(rel) && !globRe.test(path.basename(filePath))) return;

				scannedFiles += 1;
				let buf: Buffer;
				try {
					buf = fs.readFileSync(filePath);
				} catch {
					return;
				}
				if (isLikelyBinaryBuffer(buf)) return;

				const lines = buf.toString("utf8").split(/\r?\n/);
				for (let i = 0; i < lines.length; i += 1) {
					if (matches >= limit || outputBytes >= MAX_OUTPUT_BYTES) {
						truncatedReason = matches >= limit ? `match limit (${limit})` : "32KB output limit";
						break;
					}
					if (!regex.test(lines[i])) continue;
					matches += 1;
					const start = Math.max(0, i - ctxLines);
					const end = Math.min(lines.length - 1, i + ctxLines);
					for (let j = start; j <= end; j += 1) {
						const sep = j === i ? ":" : "-";
						const clipped = lines[j].length > 300 ? `${lines[j].slice(0, 300)}...` : lines[j];
						const entry = `${rel}${sep}${j + 1}${sep}${clipped}`;
						outLines.push(entry);
						outputBytes += Buffer.byteLength(entry, "utf8") + 1;
					}
				}
			};

			while (stack.length > 0) {
				if (signal?.aborted) {
					truncatedReason = "aborted";
					break;
				}
				if (Date.now() > deadline) {
					truncatedReason = `time limit (${GREP_DEADLINE_MS / 1000}s)`;
					break;
				}
				if (scannedFiles >= MAX_FILES_SCANNED) {
					truncatedReason = `file scan cap (${MAX_FILES_SCANNED})`;
					break;
				}
				if (matches >= limit || outputBytes >= MAX_OUTPUT_BYTES) {
					if (!truncatedReason) {
						truncatedReason = matches >= limit ? `match limit (${limit})` : "32KB output limit";
					}
					break;
				}

				const current = stack.pop()!;
				let st: fs.Stats;
				try {
					st = fs.statSync(current);
				} catch {
					continue;
				}
				if (st.isFile()) {
					scanFile(current);
					continue;
				}
				if (!st.isDirectory()) continue;

				let entries: fs.Dirent[];
				try {
					entries = fs.readdirSync(current, { withFileTypes: true });
				} catch {
					continue;
				}
				for (const entry of entries) {
					if (entry.isDirectory()) {
						if (IGNORED_DIRS.has(entry.name)) continue;
						stack.push(path.join(current, entry.name));
					} else if (entry.isFile()) {
						stack.push(path.join(current, entry.name));
					}
				}
			}

			if (outLines.length === 0) {
				const note = truncatedReason ? ` (stopped early: ${truncatedReason})` : "";
				return {
					content: [{ type: "text" as const, text: `No matches found (scanned ${scannedFiles} text files)${note}.` }],
					details: { ok: true, matches: 0, scannedFiles, truncated: Boolean(truncatedReason) },
				};
			}

			const footer = truncatedReason ? `\n\n[Truncated: ${truncatedReason}; scanned ${scannedFiles} files]` : "";
			return {
				content: [{ type: "text" as const, text: `${outLines.join("\n")}${footer}` }],
				details: { ok: true, matches, scannedFiles, truncated: Boolean(truncatedReason) },
			};
		},
	});

	const findTool = defineTool({
		name: "find",
		label: "find",
		description:
			"Fast, timeout-bounded pure-Node file finder by glob pattern (never blocks downloading fd).",
		parameters: Type.Object({
			pattern: Type.String({ description: "Glob pattern to match files/directories (e.g. '*.py', '**/*.md')." }),
			path: Type.Optional(Type.String({ description: "Directory to search in (default: workspace root)." })),
			limit: Type.Optional(Type.Number({ description: "Maximum number of results (default 200, max 500)." })),
		}),
		async execute(_toolCallId, params, signal) {
			const searchRoot = resolveTarget(cwd, params.path);
			if (!fs.existsSync(searchRoot)) {
				return {
					content: [{ type: "text" as const, text: `Path not found: ${searchRoot}` }],
					details: { ok: false, count: 0, truncated: false },
					isError: true,
				};
			}
			const globRe = globToRegExp(params.pattern || "*");
			const limit = Math.min(500, Math.max(1, Math.floor(params.limit ?? 200)));
			const deadline = Date.now() + FIND_DEADLINE_MS;
			const stack: string[] = [searchRoot];
			const found: string[] = [];
			let truncatedReason = "";

			while (stack.length > 0) {
				if (signal?.aborted) {
					truncatedReason = "aborted";
					break;
				}
				if (Date.now() > deadline) {
					truncatedReason = `time limit (${FIND_DEADLINE_MS / 1000}s)`;
					break;
				}
				if (found.length >= limit) {
					truncatedReason = `limit (${limit})`;
					break;
				}
				const dir = stack.pop()!;
				let entries: fs.Dirent[];
				try {
					entries = fs.readdirSync(dir, { withFileTypes: true });
				} catch {
					continue;
				}
				for (const entry of entries) {
					if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
					const full = path.join(dir, entry.name);
					const rel = path.relative(searchRoot, full).replace(/\\/g, "/");
					if (globRe.test(rel) || globRe.test(entry.name)) {
						found.push(entry.isDirectory() ? `${rel}/` : rel);
						if (found.length >= limit) break;
					}
					if (entry.isDirectory()) {
						stack.push(full);
					}
				}
			}

			if (found.length === 0) {
				return {
					content: [{ type: "text" as const, text: `No files matched "${params.pattern}".` }],
					details: { ok: true, count: 0, truncated: Boolean(truncatedReason) },
				};
			}
			const footer = truncatedReason ? `\n\n[Truncated: ${truncatedReason}]` : "";
			return {
				content: [{ type: "text" as const, text: `${found.join("\n")}${footer}` }],
				details: { ok: true, count: found.length, truncated: Boolean(truncatedReason) },
			};
		},
	});

	return [grepTool as unknown as ToolDefinition, findTool as unknown as ToolDefinition];
}
