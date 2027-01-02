import { ignoreExpectedError } from "./ignore-expected-error.js";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import * as yaml from "js-yaml";
import { Type } from "typebox";
import { DATA_DIR, getArsenalPaths, loadLocalPresets } from "./config.js";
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

export interface StructuredKbEntry {
	id: string;
	title: string;
	description: string;
	detail: string;
	commands: string[];
	tags: string[];
	source: string;
	created_at: string;
}

export interface StructuredKbHit {
	id: string;
	title: string;
	description: string;
	tags: string[];
	has_detail: boolean;
	n_commands: number;
	score: number;
}

export interface UnifiedKbHit extends StructuredKbHit {
	kind: "structured" | "markdown";
}

export interface KbManagerOptions {
	entriesDir?: string;
	arsenalKbDir?: string;
}

const KB_EXTENSIONS = new Set([".md", ".markdown", ".yaml", ".yml", ".txt"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "_rag", "__pycache__", "index", "models", "entries", ".obsidian"]);
const SEC_ARSENAL_KB_SOURCE_ID = "kb_sec_arsenal";
const SEC_ARSENAL_KB_NAME = "SEC Arsenal KB";
const KB_ID_RE = /^kb\d{3,}$/;
const TOKEN_RE = /[\p{L}\p{N}_]+/gu;

function sameFsPath(a: string, b: string): boolean {
	const left = path.resolve(a);
	const right = path.resolve(b);
	return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** sapper-v2 compatible deterministic tokenizer: lowercase, CJK split to characters, words kept. */
export function tokenizeKb(text: string): string[] {
	const out: string[] = [];
	for (const tok of String(text || "").toLowerCase().match(TOKEN_RE) ?? []) {
		if (/[\u3400-\u9fff]/.test(tok)) {
			for (const ch of tok) {
				if (/[\u3400-\u9fff0-9a-z_]/.test(ch)) out.push(ch);
			}
		} else if (tok.length > 0) {
			out.push(tok);
		}
	}
	return out;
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
		if (!KB_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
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
					if (Array.isArray(parsed.tags)) tags = parsed.tags.map((t) => String(t).trim()).filter(Boolean);
				}
			}
		} catch (err) {
			ignoreExpectedError("kb-manager: malformed frontmatter JSON falls back to defaults", err);
		}
		out.push({ sourceId, sourceName, relPath: rel, fullPath: full, title, category, tags, sizeBytes: stat.size });
	}
	return out;
}

function atomicWriteJson(target: string, value: unknown): void {
	fs.mkdirSync(path.dirname(target), { recursive: true });
	const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
	try {
		fs.renameSync(tmp, target);
	} catch {
		try {
			fs.rmSync(target, { force: true });
		} catch (err) {
			ignoreExpectedError("kb-manager: temp file cleanup before atomic rename", err);
		}
		fs.renameSync(tmp, target);
	}
}

function asStringList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.map((v) => String(v ?? "").trim()).filter(Boolean);
}

export class KbManager {
	private indexCache = new Map<string, KbFileMeta[]>();
	private structuredCache = new Map<string, { mtimeMs: number; size: number; entry: StructuredKbEntry }>();

	constructor(private readonly options: KbManagerOptions = {}) {}

	getPresets(): KbPreset[] {
		return loadLocalPresets().kbPresets.map((p) => ({ ...p, exists: fs.existsSync(p.rootPath) }));
	}

	private getArsenalKbDir(): string | undefined {
		const envDir = process.env.SEC_ARSENAL_KB_DIR && process.env.SEC_ARSENAL_KB_DIR.trim();
		const kbDir = this.options.arsenalKbDir || envDir || getArsenalPaths().kbDir;
		if (!fs.existsSync(kbDir)) return undefined;
		try {
			if (!fs.statSync(kbDir).isDirectory()) return undefined;
		} catch {
			return undefined;
		}
		return path.resolve(kbDir);
	}

	getStructuredEntriesDir(): string {
		const envDir =
			(process.env.SEC_ARSENAL_KB_ENTRIES_DIR || process.env.WORKBENCH_KB_ENTRIES_DIR || "").trim();
		if (this.options.entriesDir) return path.resolve(this.options.entriesDir);
		if (envDir) return path.resolve(envDir);
		const kbDir = this.getArsenalKbDir() || path.join(DATA_DIR, "kb");
		return path.join(kbDir, "entries");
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
		if (existingRows.some((row) => sameFsPath(row.root_path, kbDir))) return undefined;
		const base = this.buildArsenalVirtualSource(workspaceId, kbDir);
		const files = this.getSourceIndex(base);
		return { ...base, file_count: files.length };
	}

	ensureDefaultSources(workspaceId: string): KbSourceRow[] {
		let existing = listKbSourcesByWorkspace(workspaceId);
		if (existing.length === 0) {
			for (const p of loadLocalPresets().kbPresets.slice(0, 3)) {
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
		if (src.id !== SEC_ARSENAL_KB_SOURCE_ID && items.length !== src.file_count) {
			updateKbSource(src.id, { file_count: items.length, indexed_at: Date.now() });
		}
		return items;
	}

	invalidateCache(sourceId?: string): void {
		if (sourceId) this.indexCache.delete(sourceId);
		else this.indexCache.clear();
		this.structuredCache.clear();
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
		if (updated && enabled) this.getSourceIndex(updated);
		return updated;
	}

	removeSource(sourceId: string): boolean {
		if (sourceId === SEC_ARSENAL_KB_SOURCE_ID) return false;
		this.indexCache.delete(sourceId);
		return deleteKbSourceRow(sourceId);
	}

	/** Legacy substring search over mounted Markdown KB sources (kept for existing UI/tools). */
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
			for (const file of this.getSourceIndex(src)) {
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
					for (let i = 0; i < lines.length; i += 1) {
						if (lines[i].toLowerCase().includes(q)) {
							score += 4;
							matchLine = i + 1;
							snippet = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 3)).join("\n").slice(0, 320);
							break;
						}
					}
					if (!snippet && score > 0) snippet = lines.slice(0, 5).join("\n").slice(0, 320);
				} catch (err) {
					console.warn("[kb-manager] failed to read knowledge file during search", err instanceof Error ? err.message : String(err));
				}
				if (score > 0) {
					hits.push({ sourceId: src.id, sourceName: src.name, relPath: file.relPath, title: file.title, category: file.category, tags: file.tags, line: matchLine, snippet, score });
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
			if (kbDir) src = this.buildArsenalVirtualSource("", kbDir);
		}
		if (!src) throw new Error(`KB source not found: ${sourceId}`);
		const root = path.resolve(src.root_path);
		const target = path.resolve(root, relPath);
		if (target !== root && !target.startsWith(root + path.sep)) {
			throw new Error("Path traversal blocked outside KB source root");
		}
		if (!fs.existsSync(target) || !fs.statSync(target).isFile()) throw new Error(`KB file not found: ${relPath}`);
		const lines = fs.readFileSync(target, "utf8").split(/\r?\n/);
		const s = Math.max(1, startLine);
		const e = Math.min(lines.length, Math.max(s, endLine));
		return { sourceName: src.name, relPath, content: lines.slice(s - 1, e).join("\n"), totalLines: lines.length };
	}

	// ── Structured zero-preload KB (sapper-v2 parity) ──

	private readStructuredFile(filePath: string): StructuredKbEntry | null {
		try {
			const stat = fs.statSync(filePath);
			const cached = this.structuredCache.get(filePath);
			if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.entry;
			const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
			if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id.trim()) return null;
			const entry: StructuredKbEntry = {
				id: raw.id.trim(),
				title: String(raw.title ?? raw.id).trim(),
				description: String(raw.description ?? "").trim(),
				detail: typeof raw.detail === "string" ? raw.detail : "",
				commands: asStringList(raw.commands),
				tags: asStringList(raw.tags).map((t) => t.toLowerCase()),
				source: String(raw.source ?? "").trim(),
				created_at: String(raw.created_at ?? new Date(stat.mtimeMs).toISOString()),
			};
			this.structuredCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, entry });
			return entry;
		} catch {
			return null;
		}
	}

	listStructuredEntries(): StructuredKbEntry[] {
		const dir = this.getStructuredEntriesDir();
		if (!fs.existsSync(dir)) return [];
		const out: StructuredKbEntry[] = [];
		for (const name of fs.readdirSync(dir).sort()) {
			if (!/^kb\d{3,}\.json$/i.test(name)) continue;
			const entry = this.readStructuredFile(path.join(dir, name));
			if (entry) out.push(entry);
		}
		return out;
	}

	getStructuredEntry(id: string): StructuredKbEntry {
		const clean = String(id || "").trim();
		if (!KB_ID_RE.test(clean)) throw new Error(`kb entry id must look like kb001, got ${id}`);
		const filePath = path.join(this.getStructuredEntriesDir(), `${clean}.json`);
		const entry = this.readStructuredFile(filePath);
		if (!entry) throw new Error(`kb entry ${clean} not found`);
		return entry;
	}

	private nextStructuredId(): string {
		const dir = this.getStructuredEntriesDir();
		let max = 0;
		if (fs.existsSync(dir)) {
			for (const name of fs.readdirSync(dir)) {
				const m = /^kb(\d{3,})\.json$/i.exec(name);
				if (m) max = Math.max(max, Number(m[1]));
			}
		}
		let n = max + 1;
		while (fs.existsSync(path.join(dir, `kb${String(n).padStart(3, "0")}.json`))) n += 1;
		return `kb${String(n).padStart(3, "0")}`;
	}

	addStructuredEntry(input: {
		title: string;
		description?: string;
		detail?: string;
		commands?: string[];
		tags?: string[];
		source?: string;
		id?: string;
	}): { entry: StructuredKbEntry; filePath: string } {
		const title = String(input.title || "").trim();
		if (!title) throw new Error("kb entry needs a title");
		const tags = Array.from(new Set(asStringList(input.tags).map((t) => t.toLowerCase())))
			.map((t) => t.replace(/\s+/g, "_"))
			.filter((t) => /^[a-z0-9\u3400-\u9fff_-]+$/i.test(t));
		const commands = asStringList(input.commands);
		const id = input.id ? String(input.id).trim() : this.nextStructuredId();
		if (!KB_ID_RE.test(id)) throw new Error(`kb entry id must look like kb001, got ${id}`);
		const filePath = path.join(this.getStructuredEntriesDir(), `${id}.json`);
		if (fs.existsSync(filePath)) throw new Error(`kb entry ${id} already exists (${filePath})`);
		const entry: StructuredKbEntry = {
			id,
			title,
			description: String(input.description ?? "").trim(),
			detail: String(input.detail ?? "").trim(),
			commands,
			tags,
			source: String(input.source ?? "").trim(),
			created_at: new Date().toISOString(),
		};
		atomicWriteJson(filePath, entry);
		return { entry, filePath };
	}

	searchStructuredEntries(query: string, tag?: string, limit = 5): UnifiedKbHit[] {
		const qTokens = new Set(tokenizeKb(query));
		if (qTokens.size === 0) return [];
		const wantedTag = tag ? String(tag).trim().toLowerCase() : "";
		const scored: UnifiedKbHit[] = [];
		for (const entry of this.listStructuredEntries()) {
			if (wantedTag && !entry.tags.includes(wantedTag)) continue;
			const title = entry.title.toLowerCase();
			const desc = entry.description.toLowerCase();
			const tags = entry.tags.join(" ").toLowerCase();
			const detail = entry.detail.toLowerCase().slice(0, 500);
			const hTokens = new Set(tokenizeKb(`${title} ${title} ${desc} ${tags} ${detail}`));
			let overlap = 0;
			for (const token of qTokens) if (hTokens.has(token)) overlap += 1;
			if (overlap === 0) continue;
			scored.push({
				id: entry.id,
				title: entry.title,
				description: entry.description,
				tags: entry.tags,
				has_detail: Boolean(entry.detail),
				n_commands: entry.commands.length,
				score: Number((overlap / Math.max(1, qTokens.size)).toFixed(3)),
				kind: "structured",
			});
		}
		scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
		return scored.slice(0, Math.max(1, Math.min(50, Math.floor(limit))));
	}

	searchKnowledgeBase(workspaceId: string, query: string, opts: { tag?: string; limit?: number } = {}): UnifiedKbHit[] {
		const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 5)));
		const qTokens = new Set(tokenizeKb(query));
		if (qTokens.size === 0) return [];
		const structured = this.searchStructuredEntries(query, opts.tag, limit);
		const mdHits: UnifiedKbHit[] = [];
		const wantedTag = opts.tag ? opts.tag.trim().toLowerCase() : "";
		for (const src of this.listSources(workspaceId).filter((s) => s.enabled === 1)) {
			for (const file of this.getSourceIndex(src)) {
				if (wantedTag && !file.tags.some((t) => t.toLowerCase() === wantedTag)) continue;
				let text = "";
				try {
					text = fs.readFileSync(file.fullPath, "utf8");
				} catch {
					continue;
				}
				const hTokens = new Set(tokenizeKb(`${file.title} ${file.title} ${file.relPath} ${file.tags.join(" ")} ${text.slice(0, 800)}`));
				let overlap = 0;
				for (const t of qTokens) if (hTokens.has(t)) overlap += 1;
				if (overlap === 0) continue;
				const id = `md:${file.relPath}`;
				mdHits.push({
					id,
					title: file.title,
					description: `${file.category} · ${file.relPath}`,
					tags: file.tags,
					has_detail: true,
					n_commands: 0,
					score: Number((overlap / Math.max(1, qTokens.size)).toFixed(3)),
					kind: "markdown",
				});
			}
		}
		mdHits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
		const combined = [...structured, ...mdHits.slice(0, limit)];
		combined.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
		return combined.slice(0, limit);
	}

	showKnowledgeEntry(workspaceId: string, id: string): { id: string; title: string; description: string; detail: string; commands: string[]; tags: string[]; source: string; kind: string } {
		const clean = String(id || "").trim();
		if (KB_ID_RE.test(clean)) {
			const e = this.getStructuredEntry(clean);
			return { ...e, kind: "structured" };
		}
		if (clean.startsWith("md:")) {
			const rel = clean.slice(3);
			for (const src of this.listSources(workspaceId).filter((s) => s.enabled === 1)) {
				const file = this.getSourceIndex(src).find((f) => f.relPath === rel);
				if (!file) continue;
				const detail = fs.readFileSync(file.fullPath, "utf8");
				return {
					id: clean,
					title: file.title,
					description: file.category,
					detail,
					commands: [],
					tags: file.tags,
					source: src.name,
					kind: "markdown",
				};
			}
		}
		throw new Error(`KB entry not found: ${id}`);
	}

	createKbTools(workspaceId: string): ToolDefinition[] {
		const self = this;
		const kbSearchTool = defineTool({
			name: "kb_search",
			label: "Search Knowledge Base",
			description:
				"Search structured KB entries (kbNNN.json) and mounted Markdown KB by deterministic bilingual token overlap; returns id/title/description/tags/score only.",
			parameters: Type.Object({
				query: Type.String({ description: "Keywords in Chinese/English, e.g. 'sqlite 注入 bypass'." }),
				tag: Type.Optional(Type.String({ description: "Optional exact tag filter." })),
				limit: Type.Optional(Type.Number({ description: "Maximum hits (default 5, max 50)." })),
			}),
			async execute(_toolCallId, params): Promise<any> {
				const hits = self.searchKnowledgeBase(workspaceId, params.query, {
					tag: params.tag,
					limit: params.limit ?? 5,
				});
				const payload = { query: params.query, ...(params.tag ? { tag: params.tag } : {}), hits };
				return {
					content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
					details: payload,
				};
			},
		}) as unknown as ToolDefinition;

		const kbShowTool = defineTool({
			name: "kb_show",
			label: "Show Knowledge Base Entry",
			description: "Load one full structured KB entry detail + commands (or one Markdown entry) by id returned from kb_search.",
			parameters: Type.Object({
				id: Type.String({ description: "Entry id, e.g. kb001 or md:01-Web/example.md." }),
			}),
			async execute(_toolCallId, params): Promise<any> {
				try {
					const entry = self.showKnowledgeEntry(workspaceId, params.id);
					return {
						content: [{ type: "text" as const, text: JSON.stringify(entry, null, 2) }],
						details: { ok: true, entry },
					};
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					return {
						content: [{ type: "text" as const, text: message }],
						details: { ok: false, error: message },
						isError: true,
					};
				}
			},
		}) as unknown as ToolDefinition;

		const kbAddTool = defineTool({
			name: "kb_add",
			label: "Add Structured KB Entry",
			description:
				"Atomically add one structured KB entry (kbNNN.json) for root-self-evolve and verified reusable techniques. Requires explicit user approval before writing.",
			parameters: Type.Object({
				title: Type.String({ description: "Entry title." }),
				description: Type.String({ description: "One-line summary." }),
				detail: Type.String({ description: "Full Markdown detail (steps, evidence, gotchas)." }),
				commands: Type.Optional(Type.Array(Type.String(), { description: "Reusable commands." })),
				tags: Type.Optional(Type.Array(Type.String(), { description: "Lowercase tags." })),
				source: Type.Optional(Type.String({ description: "Workspace/run/evidence source." })),
			}),
			async execute(_toolCallId, params): Promise<any> {
				try {
					const { entry, filePath } = self.addStructuredEntry({
						title: params.title,
						description: params.description,
						detail: params.detail,
						commands: params.commands,
						tags: params.tags,
						source: params.source,
					});
					const payload = { ok: true, entry, filePath };
					return {
						content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
						details: payload,
					};
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					return {
						content: [{ type: "text" as const, text: message }],
						details: { ok: false, error: message },
						isError: true,
					};
				}
			},
		}) as unknown as ToolDefinition;

		return [kbSearchTool, kbShowTool, kbAddTool];
	}
}
