import { ignoreExpectedError } from "./ignore-expected-error.js";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { type LoadSkillsResult, type Skill, type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import * as yaml from "js-yaml";
import { Type } from "typebox";
import { loadSkillBundleStore, recordSkillBundle, saveSkillBundleStore } from "../hanako/lib/skill-bundles/store.js";
import { parseSkillMetadata } from "../hanako/lib/skills/skill-metadata.js";
import { DATA_DIR, getArsenalPaths, loadLocalPresets } from "./config.js";
import { getEffectiveRoleProfile, type RoleSkillMode } from "./role-profiles.js";
import {
	type SkillSourceRow,
	deleteSkillSourceRow,
	getSkillSourceById,
	insertSkillSource,
	listSkillSources,
	listWorkspaceSkillOverrides,
	setWorkspaceSkillOverride,
	updateSkillSourceRootPath,
} from "./db.js";

const IGNORED_DIRS = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	"target",
	"__pycache__",
	".venv",
	"venv",
]);

const NON_SECURITY_DEFAULT_OFF = new Set([
	"ppt-master",
	"pptx",
	"office-documents",
	"academic-paper",
	"academic-paper-reviewer",
	"academic-pipeline",
	"chrome-cdp",
	"deep-research",
	"enhanced-web-search",
	"info-collection",
	"model-osint",
	"prompt-engineer",
	"skill-creator",
	"video-understanding",
]);

const SKILL_CATALOG_GROUPS: Array<{ title: string; match: (rel: string, name: string) => boolean }> = [
	{ title: "Root 战役指挥与自进化", match: (_rel, name) => /^(cmd|root)-/.test(name) },
	{ title: "Node 阶段与战术指挥", match: (_rel, name) => /^strat-/.test(name) },
	{ title: "资产测绘与报告交付", match: (rel) => rel.startsWith("recon-report/") },
	{ title: "Web · SRC 黑盒专项", match: (rel) => rel.startsWith("web/") },
	{ title: "白盒代码审计", match: (rel) => rel.startsWith("whitebox/") },
	{ title: "移动与云原生", match: (rel) => rel.startsWith("cloud-mobile/") },
	{ title: "内网 · 密码 · 取证 · 杂项", match: (rel) => rel.startsWith("ctf-infra/") },
	{ title: "Pwn · 二进制利用", match: (rel) => rel.startsWith("pwn/") },
	{ title: "Reverse · 逆向分析", match: (rel) => rel.startsWith("reverse/") },
];

const SKILL_CATALOG_FOOTER =
	"Root 首轮仅加载 1 个战役 Skill（cmd-*）；子节点按需在 spawn/fork 绑定 1~3 个正交 Skill 或调用 load_skill(name) 按需读取，严禁一次性预读全部 Skill。";

export type SkillTier = "starter" | "leader" | "worker";

const DOMAIN_SKILL_KEYWORDS: Record<string, string[]> = {
	reverse: ["reverse", "re", "ghidra", "ida", "binary", "elf", "pe", "asm", "upx", "unpack", "vm", "decompile", "keygen"],
	pwn: ["pwn", "heap", "rop", "glibc", "tcache", "gdb", "pwndbg", "shellcode", "overflow", "canary", "got", "plt", "fmt"],
	web: ["web", "sqli", "xss", "ssrf", "idor", "jwt", "oauth", "ssti", "http", "spring", "shiro", "api", "graphql", "rce", "deserial"],
	crypto: ["crypto", "aes", "rsa", "ecc", "lattice", "z3", "sage", "hash", "xor", "cipher", "prng", "padding"],
	mobile: ["mobile", "android", "apk", "frida", "wxapkg", "ios", "miniprogram"],
	misc: ["misc", "forensics", "pcap", "stego", "memory", "volatility", "disk", "osint"],
};

export interface DiscoveredSkillItem {
	name: string;
	description: string;
	filePath: string;
	baseDir: string;
	sourceId: string;
	bundleId: string;
	sourceLabel: string;
	disableModelInvocation: boolean;
	defaultEnabled: boolean;
	enabled: boolean;
}

export interface SkillBundleView {
	id: string;
	name: string;
	defaultEnabled: boolean;
	enabledCount: number;
	totalCount: number;
	isBuiltin: boolean;
	sourceIds: string[];
	skills: DiscoveredSkillItem[];
}

function slugify(raw: string): string {
	return raw
		.toLowerCase()
		.replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48) || `bundle-${Date.now()}`;
}

function findSkillDirsRecursive(rootDir: string, maxDepth = 3, depth = 0, out: string[] = []): string[] {
	if (!fs.existsSync(rootDir)) return out;
	let stat: fs.Stats;
	try {
		stat = fs.statSync(rootDir);
	} catch {
		return out;
	}
	if (!stat.isDirectory()) return out;

	const skillFile = path.join(rootDir, "SKILL.md");
	if (fs.existsSync(skillFile)) {
		out.push(rootDir);
		return out;
	}
	if (depth >= maxDepth) return out;

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(rootDir, { withFileTypes: true });
	} catch {
		return out;
	}

	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		if (entry.name.startsWith(".") && depth > 0) continue;
		if (IGNORED_DIRS.has(entry.name)) continue;
		findSkillDirsRecursive(path.join(rootDir, entry.name), maxDepth, depth + 1, out);
	}
	return out;
}

interface SkillFileEntry {
	filePath: string;
	baseDir: string;
	fallbackName: string;
	isSkillMd: boolean;
}

const IGNORED_STANDALONE_MD = new Set([
	"readme.md",
	"changelog.md",
	"license.md",
	"contributing.md",
	"index.md",
	"todo.md",
	"notes.md",
]);

const SUPPORT_ASSET_DIRS = new Set(["examples", "references", "scripts", "assets", "templates"]);

function isStandaloneSkillMarkdown(name: string): boolean {
	const lower = name.toLowerCase();
	if (!lower.endsWith(".md")) return false;
	if (lower === "skill.md") return false;
	if (lower.startsWith("_")) return false;
	if (IGNORED_STANDALONE_MD.has(lower)) return false;
	return true;
}

function collectSkillEntriesRecursive(
	rootDir: string,
	maxDepth = 6,
	depth = 0,
	out: SkillFileEntry[] = [],
): SkillFileEntry[] {
	if (!fs.existsSync(rootDir)) return out;
	let stat: fs.Stats;
	try {
		stat = fs.statSync(rootDir);
	} catch {
		return out;
	}
	if (!stat.isDirectory()) return out;

	const skillFile = path.join(rootDir, "SKILL.md");
	try {
		if (fs.existsSync(skillFile) && fs.statSync(skillFile).isFile()) {
			out.push({
				filePath: skillFile,
				baseDir: rootDir,
				fallbackName: path.basename(rootDir),
				isSkillMd: true,
			});
			// A skill directory owns its supporting assets (examples/references/scripts).
			return out;
		}
	} catch (err) {
		console.warn("[skill-registry] skipped unreadable SKILL.md", err instanceof Error ? err.message : String(err));
	}

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(rootDir, { withFileTypes: true });
	} catch {
		return out;
	}
	entries.sort((a, b) => a.name.localeCompare(b.name));

	for (const entry of entries) {
		if (entry.isDirectory()) {
			if (entry.name.startsWith(".") && depth > 0) continue;
			if (IGNORED_DIRS.has(entry.name)) continue;
			if (SUPPORT_ASSET_DIRS.has(entry.name.toLowerCase())) continue;
			if (depth >= maxDepth) continue;
			collectSkillEntriesRecursive(path.join(rootDir, entry.name), maxDepth, depth + 1, out);
		} else if (entry.isFile()) {
			if (!isStandaloneSkillMarkdown(entry.name)) continue;
			out.push({
				filePath: path.join(rootDir, entry.name),
				baseDir: rootDir,
				fallbackName: entry.name.replace(/\.[^.]+$/, ""),
				isSkillMd: false,
			});
		}
	}
	return out;
}

function parseFrontmatterRecord(raw: string): Record<string, unknown> | undefined {
	if (!raw.startsWith("---")) return undefined;
	const match = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	if (!match) return undefined;
	try {
		const parsed = yaml.load(match[1]);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

function enrichDescriptionFromFrontmatter(raw: string, existingDescription: string, skillName: string): string {
	if (existingDescription.trim()) return existingDescription;
	const fm = parseFrontmatterRecord(raw);
	if (!fm) return "";
	const parts: string[] = [];
	const title = typeof fm.title === "string" ? fm.title.trim() : "";
	if (title && title !== skillName) parts.push(title);
	const summary =
		typeof fm.summary === "string"
			? fm.summary.trim()
			: typeof fm.description === "string"
				? fm.description.trim()
				: "";
	if (summary) parts.push(summary);
	const triggers = Array.isArray(fm.triggers)
		? fm.triggers.map((t) => String(t).trim()).filter(Boolean)
		: [];
	if (triggers.length > 0) parts.push(`triggers: ${triggers.join(", ")}`);
	const tags = Array.isArray(fm.tags) ? fm.tags.map((t) => String(t).trim()).filter(Boolean) : [];
	if (tags.length > 0) parts.push(`tags: ${tags.join(", ")}`);
	const category = typeof fm.category === "string" ? fm.category.trim() : "";
	if (category) parts.push(`category: ${category}`);
	const requiresBins = Array.isArray(fm.requires_bins)
		? fm.requires_bins.map((t) => String(t).trim()).filter(Boolean)
		: [];
	if (requiresBins.length > 0) parts.push(`requires: ${requiresBins.join(", ")}`);
	return parts.join(" | ");
}

function scanSourceSkills(src: SkillSourceRow): Omit<DiscoveredSkillItem, "enabled">[] {
	const entries = collectSkillEntriesRecursive(src.root_path, 6);
	const items: Omit<DiscoveredSkillItem, "enabled">[] = [];
	const seenNames = new Set<string>();

	for (const entry of entries) {
		const mdPath = entry.filePath;
		let raw = "";
		try {
			raw = fs.readFileSync(mdPath, "utf8");
		} catch {
			continue;
		}
		const fallbackName = entry.isSkillMd ? path.basename(entry.baseDir) : entry.fallbackName;
		const meta = parseSkillMetadata(raw, fallbackName) as {
			name: string;
			description: string;
			disableModelInvocation: boolean;
			defaultEnabled: boolean;
		};
		const skillName = meta.name || fallbackName;
		if (seenNames.has(skillName)) continue;
		seenNames.add(skillName);

		const defaultEnabled = Boolean(src.default_enabled)
			&& meta.defaultEnabled
			&& !NON_SECURITY_DEFAULT_OFF.has(skillName);

		items.push({
			name: skillName,
			description: enrichDescriptionFromFrontmatter(raw, meta.description || "", skillName),
			filePath: mdPath,
			baseDir: entry.baseDir,
			sourceId: src.id,
			bundleId: src.bundle_id,
			sourceLabel: src.name,
			disableModelInvocation: Boolean(meta.disableModelInvocation),
			defaultEnabled,
		});
	}

	items.sort((a, b) => a.name.localeCompare(b.name));
	return items;
}

export class SkillRegistry {
	private scanCache = new Map<string, Omit<DiscoveredSkillItem, "enabled">[]>();
	private seeded = false;

	private get bundleEngine() {
		return { hanakoHome: DATA_DIR };
	}

	private ensureArsenalSkillSource(): void {
		const { skillsDir } = getArsenalPaths();
		// M7A: scan the whole skillsDir (all category subdirectories), not just skills/core.
		const modelSkillsRoot = skillsDir;
		if (!fs.existsSync(modelSkillsRoot)) return;
		try {
			if (!fs.statSync(modelSkillsRoot).isDirectory()) return;
		} catch {
			return;
		}
		const resolvedSkillsDir = path.resolve(modelSkillsRoot);
		const samePath = (a: string, b: string): boolean => {
			const left = path.resolve(a);
			const right = path.resolve(b);
			return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
		};
		// Migrate legacy builtin sec-arsenal rows whose root_path still points at skills/core (or is stale).
		const existing = listSkillSources();
		for (const s of existing) {
			if (s.bundle_id === "sec-arsenal" && s.is_builtin && !samePath(s.root_path, resolvedSkillsDir)) {
				updateSkillSourceRootPath(s.id, resolvedSkillsDir);
				this.scanCache.delete(s.id);
			}
		}
		const alreadyRegistered = existing.some((s) => {
			if (s.bundle_id === "sec-arsenal") return true;
			return samePath(s.root_path, resolvedSkillsDir);
		});
		if (alreadyRegistered) return;

		const row = insertSkillSource({
			bundle_id: "sec-arsenal",
			name: "SEC Arsenal Skills",
			root_path: resolvedSkillsDir,
			mode: "reference",
			default_enabled: true,
			is_builtin: true,
		});
		const scanned = this.getSourceItems(row);
		if (scanned.length > 0) {
			recordSkillBundle(this.bundleEngine, {
				name: "sec-arsenal",
				skillNames: scanned.map((s) => s.name),
				source: "builtin",
			});
		}
	}

	ensureSeeded(): void {
		if (this.seeded) return;
		this.seeded = true;

		const existing = listSkillSources();
		if (existing.length === 0) {
			// Read-only curated seed sources loaded from local-presets.json when configured
			const candidates = loadLocalPresets().skillSeeds;

			const byBundle = new Map<string, { name: string; skills: string[] }>();
			for (const c of candidates) {
				if (!fs.existsSync(c.rootPath)) continue;
				const row = insertSkillSource({
					bundle_id: c.bundleId,
					name: c.name,
					root_path: c.rootPath,
					mode: "reference",
					default_enabled: c.defaultEnabled,
					is_builtin: true,
				});
				const scanned = this.getSourceItems(row);
				const group = byBundle.get(c.bundleId) || { name: c.bundleId, skills: [] };
				for (const s of scanned) group.skills.push(s.name);
				byBundle.set(c.bundleId, group);
			}

			// Persist initial bundle manifest via OpenHanako's SkillBundleStore
			for (const [bundleId, info] of byBundle.entries()) {
				if (info.skills.length > 0) {
					recordSkillBundle(this.bundleEngine, {
						name: bundleId,
						skillNames: info.skills,
						source: "builtin",
					});
				}
			}
		}

		// Auto-register read-only external sec-arsenal skills even when local seeds exist.
		this.ensureArsenalSkillSource();
	}

	private getSourceItems(src: SkillSourceRow): Omit<DiscoveredSkillItem, "enabled">[] {
		const cached = this.scanCache.get(src.id);
		if (cached) return cached;
		const items = scanSourceSkills(src);
		this.scanCache.set(src.id, items);
		return items;
	}

	invalidateCache(sourceId?: string): void {
		if (sourceId) this.scanCache.delete(sourceId);
		else this.scanCache.clear();
	}

	/**
	 * Role-tiered concise Skill index (v4 architecture):
	 * - `starter`: 0 skills (clean entry/triage without prompt bloat)
	 * - `leader`: domain-filtered curated index (<= 12 lines: name | 1-line desc | filePath)
	 * - `worker`: task-matched pointers only (<= 2 lines, strictly requiring positive match)
	 * The model loads full SKILL.md content on demand via `read` or `skill_read`.
	 */
	buildRoleSkillIndex(
		workspaceId: string,
		opts: {
			tier: SkillTier;
			domain?: string;
			taskQuery?: string;
			maxItems?: number;
		},
	): string {
		if (opts.tier === "starter") return "";
		const { skills } = this.listWorkspaceSkillBundles(workspaceId);
		const pool = skills.filter((s) => s.enabled && !s.disableModelInvocation);
		if (pool.length === 0) return "";

		const domainKey = (opts.domain || "").trim().toLowerCase();
		const domainHints = DOMAIN_SKILL_KEYWORDS[domainKey] ?? (domainKey ? [domainKey] : []);
		const queryTokens = `${opts.taskQuery || ""} ${opts.domain || ""}`
			.toLowerCase()
			.split(/[^a-z0-9\u4e00-\u9fff_-]+/)
			.map((t) => t.trim())
			.filter((t) => t.length >= 2);
		const allTokens = Array.from(new Set([...domainHints, ...queryTokens])).slice(0, 32);

		const scored = pool.map((item) => {
			const nameLower = item.name.toLowerCase();
			const descLower = item.description.toLowerCase();
			const pathLower = item.filePath.toLowerCase();
			let score = 0;
			if (pathLower.includes(`${path.sep}distilled${path.sep}`) || pathLower.includes("/distilled/")) {
				score += 2;
			}
			for (const tok of allTokens) {
				if (nameLower.includes(tok)) score += 5;
				else if (pathLower.includes(tok)) score += 3;
				else if (descLower.includes(tok)) score += 2;
			}
			return { item, score };
		});

		const limit = opts.tier === "worker" ? Math.min(2, opts.maxItems ?? 2) : Math.min(12, opts.maxItems ?? 12);
		let selected: DiscoveredSkillItem[];
		if (opts.tier === "worker") {
			selected = scored
				.filter((x) => x.score >= 3)
				.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
				.slice(0, limit)
				.map((x) => x.item);
		} else {
			const matched = scored
				.filter((x) => x.score > 0)
				.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
			selected = (matched.length > 0 ? matched : scored)
				.slice(0, limit)
				.map((x) => x.item);
		}

		if (selected.length === 0) return "";
		const lines = selected.map((s) => {
			const oneLineDesc = (s.description || s.bundleId || "playbook")
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, 72);
			return `- ${s.name} | ${oneLineDesc} | ${s.filePath}`;
		});
		const domainAttr = domainKey ? ` domain="${domainKey}"` : "";
		return [
			`<role_skill_index tier="${opts.tier}"${domainAttr}>`,
			...lines,
			"(按需用 read 读取具体路径，严禁一次性预读全部技能)",
			"</role_skill_index>",
		].join("\n");
	}

	listWorkspaceSkillBundles(workspaceId: string): {
		bundles: SkillBundleView[];
		sources: SkillSourceRow[];
		skills: DiscoveredSkillItem[];
	} {
		this.ensureSeeded();
		const sources = listSkillSources();
		const overrides = new Map(
			listWorkspaceSkillOverrides(workspaceId).map((o) => [o.skill_name, Boolean(o.enabled)]),
		);

		const bundleMap = new Map<string, SkillBundleView>();
		const allSkills: DiscoveredSkillItem[] = [];
		const seenSkillNames = new Set<string>();

		const bundleLabels: Record<string, string> = {
			"pentest-core": "Pentest Core",
			"oh-core-skills": "OH Core Skills",
			"hack-skills": "Hack-Skills Security Arsenal",
			"cve-checks": "AIPentest CVE Checks",
			"sec-arsenal": "SEC Arsenal Skills",
		};

		for (const src of sources) {
			const rawItems = this.getSourceItems(src);
			const group: SkillBundleView = bundleMap.get(src.bundle_id) || {
				id: src.bundle_id,
				name: bundleLabels[src.bundle_id] || src.name,
				defaultEnabled: Boolean(src.default_enabled),
				enabledCount: 0,
				totalCount: 0,
				isBuiltin: Boolean(src.is_builtin),
				sourceIds: [],
				skills: [],
			};
			if (!group.sourceIds.includes(src.id)) group.sourceIds.push(src.id);

			for (const item of rawItems) {
				if (seenSkillNames.has(item.name)) continue;
				seenSkillNames.add(item.name);
				const enabled = overrides.has(item.name) ? overrides.get(item.name)! : item.defaultEnabled;
				const fullItem: DiscoveredSkillItem = { ...item, enabled };
				group.skills.push(fullItem);
				group.totalCount += 1;
				if (enabled) group.enabledCount += 1;
				allSkills.push(fullItem);
			}
			bundleMap.set(src.bundle_id, group);
		}

		return {
			bundles: Array.from(bundleMap.values()),
			sources,
			skills: allSkills,
		};
	}

	/** Clean first-turn catalog grouped by category subdirectory (name + <=80-char description, strictly single-line entries). */
	buildCoreSkillCatalog(workspaceId: string): string {
		const { skills } = this.listWorkspaceSkillBundles(workspaceId);
		const core = skills
			.filter((s) => s.bundleId === "sec-arsenal" && s.enabled && !s.disableModelInvocation)
			.sort((a, b) => a.name.localeCompare(b.name));
		if (core.length === 0) return "";
		const grouped = new Map<string, string[]>();
		for (const s of core) {
			let rel = "";
			for (const rootDir of [getArsenalPaths().skillsDir]) {
				const relRaw = path.relative(path.resolve(rootDir), path.resolve(s.baseDir));
				if (relRaw && !relRaw.startsWith("..") && !path.isAbsolute(relRaw)) rel = relRaw.split(path.sep).join("/");
			}
			const hit = SKILL_CATALOG_GROUPS.find((g) => g.match(`${rel}/`, s.name));
			const title = hit ? hit.title : "其他技能";
			const descRaw = (s.description || s.name).replace(/\s+/g, " ").trim();
			const desc = descRaw.length > 72 ? descRaw.slice(0, 72) : descRaw;
			const arr = grouped.get(title) ?? [];
			arr.push(`- ${s.name}: ${desc}`);
			grouped.set(title, arr);
		}
		const lines: string[] = [`<skill_catalog count="${core.length}">`];
		for (const g of [...SKILL_CATALOG_GROUPS.map((x) => x.title), "其他技能"]) {
			const items = grouped.get(g);
			if (!items || items.length === 0) continue;
			lines.push(`[${g}]`, ...items);
		}
		lines.push(SKILL_CATALOG_FOOTER, "</skill_catalog>");
		return lines.join("\n");
	}

	/** Exact single-skill lookup for per-node binding (never injects the whole skill index). */
	getSingleSkill(
		workspaceId: string,
		name: string,
	): { name: string; description: string; filePath: string; enabled: boolean; content: string } | null {
		const clean = String(name || "").trim().toLowerCase();
		if (!clean) return null;
		const { skills } = this.listWorkspaceSkillBundles(workspaceId);
		const target = skills.find((s) => s.name.toLowerCase() === clean);
		if (!target) return null;
		let content = "";
		try {
			content = fs.readFileSync(target.filePath, "utf8");
		} catch {
			content = "";
		}
		return {
			name: target.name,
			description: target.description,
			filePath: target.filePath,
			enabled: Boolean(target.enabled),
			content: content.length > 16_000 ? `${content.slice(0, 16_000)}\n...[truncated]` : content,
		};
	}

	getEnabledPiSkills(workspaceId: string): LoadSkillsResult {
		const { skills } = this.listWorkspaceSkillBundles(workspaceId);
		const piSkills: Skill[] = skills
			.filter((s) => s.enabled)
			.map((s) => ({
				name: s.name,
				description: s.description,
				filePath: s.filePath,
				baseDir: s.baseDir,
				disableModelInvocation: s.disableModelInvocation,
				sourceInfo: {
					path: s.filePath,
					source: s.sourceLabel,
					scope: "user",
					origin: "top-level",
					baseDir: s.baseDir,
				},
			}));
		return { skills: piSkills, diagnostics: [] };
	}

	getSkillsForRole(
		workspaceId: string,
		roleProfileId: string,
	): { result: LoadSkillsResult; matchedNames: string[]; skillMode: RoleSkillMode } {
		const { skills } = this.listWorkspaceSkillBundles(workspaceId);
		const profile = getEffectiveRoleProfile(roleProfileId);

		let selected: DiscoveredSkillItem[] = [];
		if (profile.skillMode === "none") {
			selected = [];
		} else if (profile.skillMode === "workspace") {
			selected = skills.filter((s) => s.enabled);
		} else if (profile.skillMode === "custom") {
			const allow = new Set(profile.customSkills);
			selected = skills.filter((s) => allow.has(s.name));
		} else {
			const prefBundles = new Set(profile.preferredBundles);
			const keywords = profile.skillKeywords.map((k) => k.toLowerCase());
			const enabledPool = skills.filter((item) => item.enabled);
			const scored = enabledPool
				.map((item) => {
					const nameLower = item.name.toLowerCase();
					const descLower = item.description.toLowerCase();
					let score = prefBundles.has(item.bundleId) ? 4 : 0;
					for (const kw of keywords) {
						if (nameLower.includes(kw)) score += 3;
						else if (descLower.includes(kw)) score += 1;
					}
					if (score > 0 && item.enabled) score += 1;
					return { item, score };
				})
				.filter((x) => x.score > 0)
				.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));

			if (scored.length > 0) {
				selected = scored.slice(0, profile.maxCuratedSkills).map((x) => x.item);
			} else {
				selected = skills.filter((s) => s.enabled).slice(0, Math.min(6, profile.maxCuratedSkills));
			}
		}

		const piSkills: Skill[] = selected.map((s) => ({
			name: s.name,
			description: s.description,
			filePath: s.filePath,
			baseDir: s.baseDir,
			disableModelInvocation: s.disableModelInvocation,
			sourceInfo: {
				path: s.filePath,
				source: s.sourceLabel,
				scope: "user",
				origin: "top-level",
				baseDir: s.baseDir,
			},
		}));
		return {
			result: { skills: piSkills, diagnostics: [] },
			matchedNames: selected.map((s) => s.name),
			skillMode: profile.skillMode,
		};
	}

	searchSkills(workspaceId: string, query: string, limit = 10): DiscoveredSkillItem[] {
		const { skills } = this.listWorkspaceSkillBundles(workspaceId);
		const enabledSkills = skills.filter((s) => s.enabled);
		const q = query.trim().toLowerCase();
		if (!q) return enabledSkills.slice(0, limit);
		const tokens = q
			.split(/[\s,._:/-]+/)
			.map((t) => t.trim())
			.filter((t) => t.length >= 2);

		return enabledSkills
			.map((item) => {
				const name = item.name.toLowerCase();
				const desc = item.description.toLowerCase();
				const bundle = item.bundleId.toLowerCase();
				let score = 0;
				if (name === q) score += 20;
				if (name.includes(q)) score += 10;
				if (desc.includes(q)) score += 5;
				if (bundle.includes(q)) score += 3;
				for (const tok of tokens) {
					if (name.includes(tok)) score += 4;
					else if (desc.includes(tok)) score += 2;
					else if (bundle.includes(tok)) score += 1;
				}
				return { item, score };
			})
			.filter((x) => x.score > 0)
			.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
			.slice(0, limit)
			.map((x) => x.item);
	}

	recommendSkillsForContext(workspaceId: string, contextText: string, limit = 5): DiscoveredSkillItem[] {
		const rawTokens = contextText
			.toLowerCase()
			.split(/[^a-z0-9\u4e00-\u9fff_-]+/)
			.map((t) => t.trim())
			.filter((t) => t.length >= 3 && !/^(http|https|www|com|net|org|local|localhost|asset|host|port|pending|covered|unscanned|webapp|endpoint)$/.test(t));
		const uniqueTokens = Array.from(new Set(rawTokens)).slice(0, 40);
		if (uniqueTokens.length === 0) return [];

		const { skills } = this.listWorkspaceSkillBundles(workspaceId);
		return skills
			.filter((s) => s.enabled && !s.disableModelInvocation)
			.map((item) => {
				const name = item.name.toLowerCase();
				const desc = item.description.toLowerCase();
				let score = 0;
				for (const tok of uniqueTokens) {
					if (name.includes(tok)) score += 5;
					else if (desc.includes(tok)) score += 2;
				}
				return { item, score };
			})
			.filter((x) => x.score >= 5)
			.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
			.slice(0, limit)
			.map((x) => x.item);
	}

	createSkillTools(workspaceId: string): ToolDefinition[] {
		const registry = this;

		const searchTool = defineTool({
			name: "skill_search",
			label: "Search Security Skills",
			description:
				"Search across all enabled workspace SKILL.md playbooks by technology, vulnerability class, CVE, or protocol (e.g., 'spring', 'shiro', 'jwt', 'wxapkg', 'frida', 'ssrf'). Use this whenever you discover a specific stack or service before crafting raw exploits.",
			parameters: Type.Object({
				query: Type.String({ description: "Keyword, framework, CVE, or attack class to search." }),
				limit: Type.Optional(Type.Number({ description: "Maximum skills to return (default 10, max 25)." })),
			}),
			async execute(_toolCallId, params) {
				const maxRes = Math.min(25, Math.max(1, Math.floor(params.limit ?? 10)));
				const hits = registry.searchSkills(workspaceId, params.query, maxRes);
				if (hits.length === 0) {
					return {
						content: [{ type: "text", text: `No enabled skills matched "${params.query}".` }],
						details: { count: 0 },
					};
				}
				const lines = hits.map(
					(s) => `- ${s.name} [${s.bundleId}]: ${s.description || "(no description)"}`,
				);
				return {
					content: [{ type: "text", text: `${lines.join("\n")}\n\nCall skill_read(name) to load the full playbook & checklists.` }],
					details: { count: hits.length },
				};
			},
		});

		const loadDefinition = (name: string, label: string, description: string): ToolDefinition =>
			defineTool({
			name,
			label,
			description,
			parameters: Type.Object({
				name: Type.String({ description: "Exact skill name from skill_search or OpsGraph recommendations." }),
			}),
			async execute(_toolCallId, params) {
				const { skills } = registry.listWorkspaceSkillBundles(workspaceId);
				const target = skills.find(
					(s) => s.enabled && s.name.toLowerCase() === params.name.trim().toLowerCase(),
				);
				if (!target) {
					return {
						content: [{ type: "text", text: `Enabled skill "${params.name}" not found. Run skill_search first.` }],
						details: { ok: false, name: params.name },
						isError: true,
					};
				}
				let content = "";
				try {
					content = fs.readFileSync(target.filePath, "utf8");
				} catch (err) {
					return {
						content: [{ type: "text", text: `Failed to read skill file: ${err instanceof Error ? err.message : String(err)}` }],
						details: { ok: false, name: target.name },
						isError: true,
					};
				}
				const clipped = content.length > 24_000 ? `${content.slice(0, 24_000)}\n\n...[truncated]` : content;
				const extras: string[] = [];
				if (path.basename(target.filePath) === "SKILL.md") {
					try {
						for (const sub of fs.readdirSync(target.baseDir, { withFileTypes: true })) {
							if (sub.name === "SKILL.md" || sub.name.startsWith(".")) continue;
							extras.push(path.join(target.baseDir, sub.name));
						}
					} catch (err) {
						ignoreExpectedError("skill-registry: readdir extras failed", err);
					}
				}
				const header = [
					`# Skill: ${target.name} (${target.bundleId})`,
					`BaseDir: ${target.baseDir}`,
					extras.length > 0 ? `Bundled Assets: ${extras.join(", ")}` : "",
					"",
				].filter(Boolean).join("\n");
				return {
					content: [{ type: "text", text: `${header}\n${clipped}` }],
					details: { ok: true, name: target.name },
				};
			},
		}) as unknown as ToolDefinition;
		const readTool = loadDefinition("skill_read", "Read Skill Playbook", "Load one enabled SKILL.md playbook by exact name (legacy alias of load_skill).");
		const loadTool = loadDefinition("load_skill", "Load Skill", "Load one full Skill by exact name on demand; returns <skill_content> with instructions and bundled resource paths.");
		return [searchTool, loadTool, readTool];
	}

	toggleSkill(workspaceId: string, skillName: string, enabled: boolean): void {
		setWorkspaceSkillOverride(workspaceId, skillName, enabled);
	}

	toggleBundle(workspaceId: string, bundleId: string, enabled: boolean): number {
		const { bundles } = this.listWorkspaceSkillBundles(workspaceId);
		const target = bundles.find((b) => b.id === bundleId);
		if (!target) return 0;
		for (const s of target.skills) {
			setWorkspaceSkillOverride(workspaceId, s.name, enabled);
		}
		return target.skills.length;
	}

	importFromPath(opts: {
		rootPath: string;
		bundleName?: string;
		mode?: "reference" | "copy";
		defaultEnabled?: boolean;
	}): { source: SkillSourceRow; count: number } {
		const srcPath = path.resolve(opts.rootPath.trim());
		if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isDirectory()) {
			throw new Error(`Directory not found: ${srcPath}`);
		}

		const testDirs = findSkillDirsRecursive(srcPath, 3);
		if (testDirs.length === 0) {
			throw new Error(`No SKILL.md files found under ${srcPath}`);
		}

		const mode = opts.mode === "copy" ? "copy" : "reference";
		const name = opts.bundleName?.trim() || path.basename(srcPath);
		const bundleId = slugify(name);
		let finalPath = srcPath;

		if (mode === "copy") {
			const destDir = path.join(DATA_DIR, "skills", `${bundleId}-${Date.now().toString(36)}`);
			fs.mkdirSync(path.dirname(destDir), { recursive: true });
			fs.cpSync(srcPath, destDir, {
				recursive: true,
				filter: (p) => !IGNORED_DIRS.has(path.basename(p)),
			});
			finalPath = destDir;
		}

		const source = insertSkillSource({
			bundle_id: bundleId,
			name,
			root_path: finalPath,
			mode,
			default_enabled: opts.defaultEnabled !== false,
			is_builtin: false,
		});
		const items = this.getSourceItems(source);
		recordSkillBundle(this.bundleEngine, {
			name,
			skillNames: items.map((s) => s.name),
			source: mode === "copy" ? "package" : "reference",
		});
		return { source, count: items.length };
	}

	importFromArchive(opts: {
		filename: string;
		base64Data: string;
		bundleName?: string;
		defaultEnabled?: boolean;
	}): { source: SkillSourceRow; count: number } {
		const cleanName = path.basename(opts.filename || "skills.zip").replace(/[^a-zA-Z0-9._-]+/g, "_");
		const baseSlug = slugify(opts.bundleName?.trim() || cleanName.replace(/\.(zip|skill)$/i, ""));
		const stamp = Date.now().toString(36);
		const tmpZip = path.join(DATA_DIR, "tmp", `${baseSlug}-${stamp}.zip`);
		const extractDir = path.join(DATA_DIR, "skills", `${baseSlug}-${stamp}`);

		fs.mkdirSync(path.dirname(tmpZip), { recursive: true });
		fs.mkdirSync(extractDir, { recursive: true });

		const rawB64 = opts.base64Data.includes(",") ? opts.base64Data.split(",").pop() || "" : opts.base64Data;
		fs.writeFileSync(tmpZip, Buffer.from(rawB64, "base64"));

		try {
			const psRes = spawnSync(
				"powershell.exe",
				[
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					`Expand-Archive -LiteralPath '${tmpZip.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
				],
				{ windowsHide: true, encoding: "utf8" },
			);
			if (psRes.status !== 0) {
				throw new Error(psRes.stderr || "Failed to extract skill archive");
			}

			const found = findSkillDirsRecursive(extractDir, 3);
			if (found.length === 0) {
				fs.rmSync(extractDir, { recursive: true, force: true });
				throw new Error("Archive does not contain any SKILL.md files");
			}

			const bundleName = opts.bundleName?.trim() || cleanName.replace(/\.(zip|skill)$/i, "");
			const source = insertSkillSource({
				bundle_id: slugify(bundleName),
				name: bundleName,
				root_path: extractDir,
				mode: "copy",
				default_enabled: opts.defaultEnabled !== false,
				is_builtin: false,
			});
			const items = this.getSourceItems(source);
			recordSkillBundle(this.bundleEngine, {
				name: bundleName,
				skillNames: items.map((s) => s.name),
				source: "archive",
				sourcePackage: cleanName,
			});
			return { source, count: items.length };
		} finally {
			fs.rmSync(tmpZip, { force: true });
		}
	}

	removeSource(sourceId: string): boolean {
		const row = getSkillSourceById(sourceId);
		if (!row || row.is_builtin) return false;
		const ok = deleteSkillSourceRow(sourceId);
		this.scanCache.delete(sourceId);
		if (ok && row.mode === "copy" && row.root_path.startsWith(path.join(DATA_DIR, "skills"))) {
			fs.rmSync(row.root_path, { recursive: true, force: true });
		}
		const store = loadSkillBundleStore(this.bundleEngine);
		const nextBundles = (store.bundles || []).filter((b: { id?: string; name?: string }) => b.id !== row.bundle_id && b.name !== row.name);
		saveSkillBundleStore(this.bundleEngine, { ...store, bundles: nextBundles });
		return ok;
	}
}
