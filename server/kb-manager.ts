import * as fs from "node:fs";
import * as path from "node:path";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import * as yaml from "js-yaml";
import { Type } from "typebox";
import { getArsenalPaths, loadLocalPresets } from "./config.js";
import {
	type KbSourceRow,
	deleteKbSourceRow,
	getKbSourceById,
	insertKbSource,
	listKbSourcesByWorkspace,
	updateKbSource,
} from "./db.js";

export interface KbPreset {
	name: string;
	rootPath: string;
	kind: string;
	exists: boolean;
}

export interface KbFileMeta {
	sourceId: string;
	sourceName: string;
	relPath: string;
	fullPath: string;
	title: string;
	category: string;
	tags: string[];
	sizeBytes: number;
}

export interface KbSearchHit {
	sourceId: string;
	sourceName: string;
	relPath: string;
	title: string;
	category: string;
	tags: string[];
	line: number;
	snippet: string;
	score: number;
}

const KB_EXTENSIONS = new Set([".md", ".markdown", ".yaml", ".yml", ".txt"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "_rag", "__pycache__", "index", "models"]);
const SEC_ARSENAL_KB_SOURCE_ID = "kb_sec_arsenal";
const SEC_ARSENAL_KB_NAME = "SEC Arsenal KB";

function sameFsPath(a: string, b: string): boolean {
	const left = path.resolve(a);
	const right = path.resolve(b);
	return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function collectKbFiles(rootDir: string, relBase = "", out: KbFileMeta[] = [], sourceId = "", sourceName = ""): KbFileMeta[] {
	if (!fs.existsSync(rootDir)) return out;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(rootDir, { withFileTypes: true });
	} catch {
		return out;
	}

	for (const entry of entries) {
		if (out.length >= 2000) break;
		if (entry.name.startsWith(".")) continue;
		const full = path.join(rootDir, entry.name);
		const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			if (SKIP_DIRS.has(entry.name)) continue;
			collectKbFiles(full, rel, out, sourceId, sourceName);
			continue;
		}
		if (!entry.isFile()) continue;
		const ext = path.extname(entry.name).toLowerCase();
		if (!KB_EXTENSIONS.has(ext)) continue;

		let stat: fs.Stats;
		try {
			stat = fs.statSync(full);
		} catch {
			continue;
		}
		if (stat.size > 512 * 1024) continue;

		let title = entry.name.replace(/\.[^.]+$/, "");
		let category = relBase.split("/")[0] || "general";
		let tags: string[] = [];

		try {
			const head = fs.readFileSync(full, "utf8").slice(0, 2048);
			const fmMatch = head.match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
			if (fmMatch) {
				const parsed = yaml.load(fmMatch[1]) as Record<string, unknown> | null;
				if (parsed && typeof parsed === "object") {
					if (typeof parsed.title === "string" && parsed.title.trim()) title = parsed.title.trim();
					if (typeof parsed.category === "string" && parsed.category.trim()) category = parsed.category.trim();
					if (Array.isArray(parsed.tags)) {
						tags = parsed.tags.map((t) => String(t).trim()).filter(Boolean);
					}
				}
			}
		} catch {
			/* ignore malformed frontmatter */
		}

		out.push({
			sourceId,
			sourceName,
			relPath: rel,
			fullPath: full,
			title,
			category,
			tags,
			sizeBytes: stat.size,
		});
	}
	return out;
}

export class KbManager {
	private indexCache = new Map<string, KbFileMeta[]>();

	getPresets(): KbPreset[] {
		return loadLocalPresets().kbPresets.map((p) => ({
			...p,
			exists: fs.existsSync(p.rootPath),
		}));
	}

	private getArsenalKbDir(): string | undefined {
		const { kbDir } = getArsenalPaths();
		if (!fs.existsSync(kbDir)) return undefined;
		try {
			if (!fs.statSync(kbDir).isDirectory()) return undefined;
		} catch {
			return undefined;
		}
		return path.resolve(kbDir);
	}

	private buildArsenalVirtualSource(workspaceId: string, kbDir: string): KbSourceRow {
		return {
			id: SEC_ARSENAL_KB_SOURCE_ID,
			workspace_id: workspaceId,
			name: SEC_ARSENAL_KB_NAME,
			root_path: kbDir,
			kind: "arsenal",
			enabled: 1,
			file_count: 0,
			indexed_at: Date.now(),
			created_at: 0,
		};
	}

	private getArsenalVirtualSource(workspaceId: string, existingRows: KbSourceRow[]): KbSourceRow | undefined {
		const kbDir = this.getArsenalKbDir();
		if (!kbDir) return undefined;
		// Never shadow or duplicate a KB source the user already mounted at the same path.
		if (existingRows.some((row) => sameFsPath(row.root_path, kbDir))) return undefined;
		const base = this.buildArsenalVirtualSource(workspaceId, kbDir);
		const files = this.getSourceIndex(base);
		return { ...base, file_count: files.length };
	}

	ensureDefaultSources(workspaceId: string): KbSourceRow[] {
		let existing = listKbSourcesByWorkspace(workspaceId);
		if (existing.length === 0) {
			const defaultSeeds = loadLocalPresets().kbPresets.slice(0, 3);
			for (const p of defaultSeeds) {
				if (!fs.existsSync(p.rootPath)) continue;
				const files = collectKbFiles(p.rootPath, "", [], "", p.name);
				insertKbSource({
					workspace_id: workspaceId,
					name: p.name,
					root_path: p.rootPath,
					kind: p.kind,
					enabled: false,
					file_count: files.length,
					indexed_at: Date.now(),
				});
			}
			existing = listKbSourcesByWorkspace(workspaceId);
		}
		const virtual = this.getArsenalVirtualSource(workspaceId, existing);
		return virtual ? [...existing, virtual] : existing;
	}

	private getSourceIndex(src: KbSourceRow): KbFileMeta[] {
		const cached = this.indexCache.get(src.id);
		if (cached) return cached;
		const items = collectKbFiles(src.root_path, "", [], src.id, src.name);
		this.indexCache.set(src.id, items);
		// Virtual external source is never written back into the SQLite KB table.
		if (src.id !== SEC_ARSENAL_KB_SOURCE_ID && items.length !== src.file_count) {
			updateKbSource(src.id, { file_count: items.length, indexed_at: Date.now() });
		}
		return items;
	}

	invalidateCache(sourceId?: string): void {
		if (sourceId) this.indexCache.delete(sourceId);
		else this.indexCache.clear();
	}

	listSources(workspaceId: string): KbSourceRow[] {
		return this.ensureDefaultSources(workspaceId);
	}

	mountSource(workspaceId: string, opts: { name: string; rootPath: string; kind?: string; enabled?: boolean }): KbSourceRow {
		const absPath = path.resolve(opts.rootPath.trim());
		if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
			throw new Error(`Knowledge base directory not found: ${absPath}`);
		}
		const existing = listKbSourcesByWorkspace(workspaceId).find(
			(s) => path.resolve(s.root_path).toLowerCase() === absPath.toLowerCase(),
		);
		if (existing) {
			const files = this.getSourceIndex(existing);
			return updateKbSource(existing.id, {
				name: opts.name.trim() || existing.name,
				enabled: opts.enabled !== false ? 1 : existing.enabled,
				file_count: files.length,
				indexed_at: Date.now(),
			})!;
		}

		const row = insertKbSource({
			workspace_id: workspaceId,
			name: opts.name.trim() || path.basename(absPath),
			root_path: absPath,
			kind: opts.kind || "markdown",
			enabled: opts.enabled !== false,
			file_count: 0,
			indexed_at: Date.now(),
		});
		const files = this.getSourceIndex(row);
		return updateKbSource(row.id, { file_count: files.length, indexed_at: Date.now() })!;
	}

	toggleSource(sourceId: string, enabled: boolean): KbSourceRow | undefined {
		if (sourceId === SEC_ARSENAL_KB_SOURCE_ID) return undefined;
		const row = getKbSourceById(sourceId);
		if (!row) return undefined;
		const updated = updateKbSource(sourceId, { enabled: enabled ? 1 : 0 });
		if (updated && enabled) {
			this.getSourceIndex(updated);
		}
		return updated;
	}

	removeSource(sourceId: string): boolean {
		if (sourceId === SEC_ARSENAL_KB_SOURCE_ID) return false;
		this.indexCache.delete(sourceId);
		return deleteKbSourceRow(sourceId);
	}

	searchWorkspaceKb(
		workspaceId: string,
		query: string,
		opts: { sourceId?: string; limit?: number } = {},
	): KbSearchHit[] {
		const sources = this.listSources(workspaceId).filter((s) => s.enabled === 1);
		const filteredSources = opts.sourceId ? sources.filter((s) => s.id === opts.sourceId) : sources;
		const q = query.trim().toLowerCase();
		const limit = Math.max(1, Math.min(opts.limit ?? 20, 60));
		const hits: KbSearchHit[] = [];

		for (const src of filteredSources) {
			const files = this.getSourceIndex(src);
			for (const file of files) {
				if (!q) {
					hits.push({
						sourceId: src.id,
						sourceName: src.name,
						relPath: file.relPath,
						title: file.title,
						category: file.category,
						tags: file.tags,
						line: 1,
						snippet: `${file.category} | ${file.tags.join(", ") || file.relPath}`,
						score: 1,
					});
					continue;
				}

				let score = 0;
				if (file.title.toLowerCase().includes(q)) score += 10;
				if (file.relPath.toLowerCase().includes(q)) score += 8;
				if (file.category.toLowerCase().includes(q)) score += 5;
				if (file.tags.some((t) => t.toLowerCase().includes(q))) score += 8;

				let matchLine = 1;
				let snippet = "";
				try {
					const text = fs.readFileSync(file.fullPath, "utf8");
					const lines = text.split(/\r?\n/);
					for (let i = 0; i < lines.length; i++) {
						if (lines[i].toLowerCase().includes(q)) {
							score += 4;
							matchLine = i + 1;
							snippet = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 3)).join("\n").slice(0, 320);
							break;
						}
					}
					if (!snippet && score > 0) {
						snippet = lines.slice(0, 5).join("\n").slice(0, 320);
					}
				} catch {
					/* ignore read failure */
				}

				if (score > 0) {
					hits.push({
						sourceId: src.id,
						sourceName: src.name,
						relPath: file.relPath,
						title: file.title,
						category: file.category,
						tags: file.tags,
						line: matchLine,
						snippet,
						score,
					});
				}
			}
		}

		hits.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath));
		return hits.slice(0, limit);
	}

	readKbFile(sourceId: string, relPath: string, startLine = 1, endLine = 160): {
		sourceName: string;
		relPath: string;
		content: string;
		totalLines: number;
	} {
		let src = getKbSourceById(sourceId);
		if (!src && sourceId === SEC_ARSENAL_KB_SOURCE_ID) {
			const kbDir = this.getArsenalKbDir();
			if (kbDir) {
				src = this.buildArsenalVirtualSource("", kbDir);
			}
		}
		if (!src) throw new Error(`KB source not found: ${sourceId}`);
		const root = path.resolve(src.root_path);
		const target = path.resolve(root, relPath);
		if (target !== root && !target.startsWith(root + path.sep)) {
			throw new Error("Path traversal blocked outside KB source root");
		}
		if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
			throw new Error(`KB file not found: ${relPath}`);
		}
		const lines = fs.readFileSync(target, "utf8").split(/\r?\n/);
		const s = Math.max(1, startLine);
		const e = Math.min(lines.length, Math.max(s, endLine));
		return {
			sourceName: src.name,
			relPath,
			content: lines.slice(s - 1, e).join("\n"),
			totalLines: lines.length,
		};
	}

	createKbTools(workspaceId: string): ToolDefinition[] {
		const self = this;
		const kbListTool = defineTool({
			name: "kb_list",
			label: "List Workspace Knowledge Bases",
			description: "List knowledge base sources mounted and enabled in the current workspace.",
			parameters: Type.Object({}),
			async execute() {
				const sources = self.listSources(workspaceId);
				if (sources.length === 0) {
					return { content: [{ type: "text", text: "No KB sources mounted." }], details: { count: 0 } };
				}
				const text = sources
					.map((s) => `${s.id} | enabled=${Boolean(s.enabled)} | files=${s.file_count} | ${s.name} (${s.root_path})`)
					.join("\n");
				return { content: [{ type: "text", text }], details: { count: sources.length } };
			},
		});

		const kbSearchTool = defineTool({
			name: "kb_search",
			label: "Search Workspace Knowledge Base",
			description: "Exact token/frontmatter/content search across enabled knowledge base sources in this workspace.",
			parameters: Type.Object({
				query: Type.String({ description: "Keyword, technique, CVE, glibc symbol, or tag to search." }),
				sourceId: Type.Optional(Type.String({ description: "Optional kb_xxx source ID filter." })),
				limit: Type.Optional(Type.Number({ description: "Max hits (default 10)." })),
			}),
			async execute(_toolCallId, params) {
				const hits = self.searchWorkspaceKb(workspaceId, params.query, {
					sourceId: params.sourceId,
					limit: params.limit ?? 10,
				});
				if (hits.length === 0) {
					return {
						content: [{ type: "text", text: `No matches for "${params.query}" in enabled KB sources.` }],
						details: { count: 0 },
					};
				}
				const text = hits
					.map(
						(h) =>
							`[${h.sourceName}] ${h.relPath}:${h.line} (${h.title})\n${h.snippet}`,
					)
					.join("\n---\n");
				return { content: [{ type: "text", text }], details: { count: hits.length } };
			},
		});

		const kbReadTool = defineTool({
			name: "kb_read",
			label: "Read Knowledge Base Entry",
			description: "Read exact lines from a knowledge base file returned by kb_search.",
			parameters: Type.Object({
				sourceId: Type.String({ description: "KB source ID (e.g. kb_xxxx)." }),
				relPath: Type.String({ description: "Relative file path inside the KB source." }),
				startLine: Type.Optional(Type.Number({ description: "1-based start line (default 1)." })),
				endLine: Type.Optional(Type.Number({ description: "1-based end line (default 160)." })),
			}),
			async execute(_toolCallId, params) {
				const res = self.readKbFile(params.sourceId, params.relPath, params.startLine ?? 1, params.endLine ?? 160);
				return {
					content: [
						{
							type: "text",
							text: `[${res.sourceName}] ${res.relPath} (lines ${params.startLine ?? 1}..${params.endLine ?? 160} of ${res.totalLines})\n\n${res.content}`,
						},
					],
					details: { ok: true, totalLines: res.totalLines },
				};
			},
		});

		return [kbListTool, kbSearchTool, kbReadTool] as unknown as ToolDefinition[];
	}
}
