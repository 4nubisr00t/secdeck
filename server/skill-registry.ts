import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { LoadSkillsResult, Skill } from "@mariozechner/pi-coding-agent";
import { loadSkillBundleStore, recordSkillBundle, saveSkillBundleStore } from "../hanako/lib/skill-bundles/store.js";
import { parseSkillMetadata } from "../hanako/lib/skills/skill-metadata.js";
import { DATA_DIR, loadLocalPresets } from "./config.js";
import { getEffectiveRoleProfile, type RoleSkillMode } from "./role-profiles.js";
import {
	type SkillSourceRow,
	deleteSkillSourceRow,
	getSkillSourceById,
	insertSkillSource,
	listSkillSources,
	listWorkspaceSkillOverrides,
	setWorkspaceSkillOverride,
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
]);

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

function scanSourceSkills(src: SkillSourceRow): Omit<DiscoveredSkillItem, "enabled">[] {
	const dirs = findSkillDirsRecursive(src.root_path, 3);
	const items: Omit<DiscoveredSkillItem, "enabled">[] = [];
	const seenNames = new Set<string>();

	for (const dir of dirs) {
		const mdPath = path.join(dir, "SKILL.md");
		let raw = "";
		try {
			raw = fs.readFileSync(mdPath, "utf8");
		} catch {
			continue;
		}
		const fallbackName = path.basename(dir);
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
			description: meta.description || "",
			filePath: mdPath,
			baseDir: dir,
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

	ensureSeeded(): void {
		if (this.seeded) return;
		this.seeded = true;

		const existing = listSkillSources();
		if (existing.length > 0) return;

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
			const scored = skills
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
