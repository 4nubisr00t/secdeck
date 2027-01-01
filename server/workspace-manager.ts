import { ignoreExpectedError } from "./ignore-expected-error.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { canonicalFilesystemPathSync } from "../hanako/shared/link-aware-fs.js";
import { WORKSPACES_DIR } from "./config.js";
import {
	type ApprovalMode,
	type ExecBackendType,
	type WorkspaceRow,
	deleteWorkspaceRow,
	getWorkspaceById,
	getWorkspaceBySlug,
	insertWorkspace,
	listWorkspaces,
	updateWorkspace,
} from "./db.js";

export interface WorkspaceFileEntry {
	name: string;
	path: string;
	kind: "file" | "dir";
	size: number;
	updatedAt: number;
}

const DEFAULT_SCOPE_JSON = {
	enabled: false,
	strictMode: false,
	allowedDomains: ["localhost", "*.local", "*.lab", "*.ctf", "*.internal"],
	allowedIPs: ["127.0.0.1", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
	blockedTargets: ["169.254.169.254", "metadata.google.internal"],
	ignoredHostTokens: ["kali-linux", "pentest-workspace", "pentest-skills"],
};

function defaultAgentsMd(name: string, slug: string): string {
	return `# Workspace: ${name} (${slug})

## Isolation & Working Rhythm
- Working directory: this workspace root (\`.secdeck/state/\` holds structured state; put temporary scripts in \`.scratch/\` or \`/tmp\`).
- Target scope is enforced deterministically by \`scope.json\` via ApprovalGateway.
- Work aloud and build the OpsGraph live as a branching investigation tree (assets -> analysis/hypotheses -> verification/findings) instead of grinding silently and summarizing only at the end.
`;
}

function slugify(input: string): string {
	const base = input
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);
	return base || `ws-${Date.now().toString(36)}`;
}

export function isManagedWorkspaceDir(rootDir: string): boolean {
	const resolved = path.resolve(rootDir);
	const managedRoot = path.resolve(WORKSPACES_DIR);
	return resolved === managedRoot || resolved.startsWith(managedRoot + path.sep);
}

export function getWorkspaceMetaDir(ws: Pick<WorkspaceRow, "root_dir">): string {
	const dotDir = path.join(ws.root_dir, ".secdeck");
	if (fs.existsSync(dotDir) || !isManagedWorkspaceDir(ws.root_dir)) {
		return dotDir;
	}
	return ws.root_dir;
}

export function getWorkspaceScopePath(ws: Pick<WorkspaceRow, "root_dir">): string {
	const dotScope = path.join(ws.root_dir, ".secdeck", "scope.json");
	if (fs.existsSync(dotScope)) return dotScope;
	const rootScope = path.join(ws.root_dir, "scope.json");
	if (fs.existsSync(rootScope)) return rootScope;
	return path.join(getWorkspaceMetaDir(ws), "scope.json");
}

export function getWorkspaceSessionsDir(ws: Pick<WorkspaceRow, "root_dir">): string {
	return path.join(getWorkspaceMetaDir(ws), "sessions");
}

export function getWorkspaceSubagentsDir(ws: Pick<WorkspaceRow, "root_dir">): string {
	return path.join(getWorkspaceMetaDir(ws), "subagents");
}

export function getWorkspaceWorkflowsDir(ws: Pick<WorkspaceRow, "root_dir">): string {
	return path.join(getWorkspaceMetaDir(ws), "workflows");
}

export function getWorkspaceStateDir(ws: Pick<WorkspaceRow, "root_dir">): string {
	return path.join(getWorkspaceMetaDir(ws), "state");
}

/**
 * Returns an isolated scratch directory inside the workspace metadata root for a
 * single concurrent subagent or workflow step run so parallel agents never clobber
 * each other's temporary scripts or output artifacts.
 */
export function getWorkspaceRunScratchDir(ws: Pick<WorkspaceRow, "root_dir">, runId: string): string {
	const safeRunId =
		String(runId || "run")
			.replace(/[^a-zA-Z0-9._-]+/g, "_")
			.slice(0, 80) || "run";
	const dir = path.join(getWorkspaceMetaDir(ws), "runs", safeRunId);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

export function initializeWorkspaceDirs(
	rootDir: string,
	name: string,
	slug: string,
	options?: { useDotDir?: boolean },
): void {
	const hasLegacyRootScope = fs.existsSync(path.join(rootDir, "scope.json"));
	const hasDotDir = fs.existsSync(path.join(rootDir, ".secdeck"));
	const useDot =
		options?.useDotDir !== undefined
			? options.useDotDir
			: hasDotDir || (!hasLegacyRootScope && !isManagedWorkspaceDir(rootDir));
	const metaDir = useDot ? path.join(rootDir, ".secdeck") : rootDir;

	const dirs = [
		rootDir,
		metaDir,
		path.join(metaDir, "state"),
		path.join(metaDir, "sessions"),
		path.join(metaDir, "subagents"),
	];
	for (const d of dirs) {
		fs.mkdirSync(d, { recursive: true });
	}

	const agentsPath = path.join(metaDir, "AGENTS.md");
	if (!fs.existsSync(agentsPath)) {
		fs.writeFileSync(agentsPath, defaultAgentsMd(name, slug), "utf8");
	}

	const scopePath = path.join(metaDir, "scope.json");
	if (!fs.existsSync(scopePath)) {
		fs.writeFileSync(scopePath, JSON.stringify(DEFAULT_SCOPE_JSON, null, 2) + "\n", "utf8");
	}

	const assetsPath = path.join(metaDir, "state", "assets.json");
	if (!fs.existsSync(assetsPath)) {
		fs.writeFileSync(
			assetsPath,
			JSON.stringify(
				{ workspace: slug, updated_at: "", subdomains: [], ports: [], endpoints: [], technologies: [] },
				null,
				2,
			) + "\n",
			"utf8",
		);
	}

	const testedPath = path.join(metaDir, "state", "tested.txt");
	if (!fs.existsSync(testedPath)) {
		fs.writeFileSync(testedPath, "# Tested vectors ledger\n", "utf8");
	}

	const findingsPath = path.join(metaDir, "state", "findings.md");
	if (!fs.existsSync(findingsPath)) {
		fs.writeFileSync(findingsPath, `# Verified Findings (${name})\n\n`, "utf8");
	}
}

export function ensureDefaultWorkspace(): WorkspaceRow {
	const all = listWorkspaces();
	if (all.length > 0) {
		for (const ws of all) {
			initializeWorkspaceDirs(ws.root_dir, ws.name, ws.slug);
		}
		return all[0];
	}
	return createWorkspace({
		name: "Default Lab",
		slug: "default-lab",
		description: "Primary isolated agent workspace",
		approval_mode: "supervised",
	});
}

export function createWorkspace(input: {
	name: string;
	slug?: string;
	description?: string;
	root_dir?: string;
	target_source_dir?: string;
	approval_mode?: ApprovalMode;
	exec_backend?: ExecBackendType;
	exec_config_json?: string;
	default_provider?: string | null;
	default_model?: string | null;
	default_thinking?: string | null;
}): WorkspaceRow {
	const cleanSourceDir = validateTargetSourceDir(input.target_source_dir);
	let slug = slugify(input.slug || input.name);
	if (getWorkspaceBySlug(slug)) {
		slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
	}
	let rootDir = path.join(WORKSPACES_DIR, slug);
	const customRoot = (input.root_dir ?? "").trim();
	if (customRoot) {
		const resolved = path.resolve(customRoot);
		if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
			throw new Error(`工作区目录路径不是有效的文件夹: ${customRoot}`);
		}
		fs.mkdirSync(resolved, { recursive: true });
		rootDir = resolved;
	}
	initializeWorkspaceDirs(rootDir, input.name, slug, { useDotDir: true });
	return insertWorkspace({
		name: input.name.trim() || slug,
		slug,
		description: input.description ?? "",
		root_dir: rootDir,
		target_source_dir: cleanSourceDir,
		approval_mode: input.approval_mode ?? "supervised",
		exec_backend: input.exec_backend ?? "host",
		exec_config_json: input.exec_config_json ?? "{}",
		default_provider: input.default_provider ?? null,
		default_model: input.default_model ?? null,
		default_thinking: input.default_thinking ?? "medium",
	});
}

export function validateTargetSourceDir(raw?: string): string {
	const trimmed = (raw ?? "").trim();
	if (!trimmed) return "";
	const resolved = path.resolve(trimmed);
	if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
		throw new Error(`目标源码目录不存在或不是目录: ${trimmed}`);
	}
	return resolved;
}

export function patchWorkspace(
	id: string,
	patch: Partial<Pick<WorkspaceRow, "name" | "description" | "target_source_dir" | "foxprofile_name" | "approval_mode" | "exec_backend" | "exec_config_json" | "default_provider" | "default_model" | "default_thinking">>,
): WorkspaceRow | undefined {
	const nextPatch = { ...patch };
	if (nextPatch.target_source_dir !== undefined) {
		nextPatch.target_source_dir = validateTargetSourceDir(nextPatch.target_source_dir);
	}
	return updateWorkspace(id, nextPatch);
}

export function removeWorkspace(id: string): boolean {
	const ws = getWorkspaceById(id);
	if (!ws) return false;
	const ok = deleteWorkspaceRow(id);
	// Only remove managed workspace folders inside data/workspaces; never delete user-bound project folders
	if (ok && isManagedWorkspaceDir(ws.root_dir) && fs.existsSync(ws.root_dir)) {
		fs.rmSync(ws.root_dir, { recursive: true, force: true });
	}
	return ok;
}

export function resolveSafeWorkspacePath(ws: WorkspaceRow, relPath: string): string {
	const root = path.resolve(ws.root_dir);
	const clean = relPath.replace(/^[/\\]+/, "");
	const target = path.resolve(root, clean);
	if (target !== root && !target.startsWith(root + path.sep)) {
		throw new Error(`Path traversal rejected: ${relPath}`);
	}
	return target;
}

export function listWorkspaceFiles(ws: WorkspaceRow, relDir = ""): WorkspaceFileEntry[] {
	const dir = resolveSafeWorkspacePath(ws, relDir);
	if (!fs.existsSync(dir)) return [];
	const entries = fs.readdirSync(dir, { withFileTypes: true });
	const results: WorkspaceFileEntry[] = [];
	const cleanRel = relDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	for (const entry of entries) {
		// Hide raw session/subagent jsonl dirs from clutter at root or inside .secdeck/
		if ((cleanRel === "" || cleanRel === ".secdeck") && (entry.name === "sessions" || entry.name === "subagents" || entry.name === "workflows")) {
			continue;
		}
		const full = path.join(dir, entry.name);
		const st = fs.statSync(full);
		results.push({
			name: entry.name,
			path: path.relative(ws.root_dir, full).replace(/\\/g, "/"),
			kind: entry.isDirectory() ? "dir" : "file",
			size: st.size,
			updatedAt: st.mtimeMs,
		});
	}
	return results.sort((a, b) => {
		if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
		return a.name.localeCompare(b.name);
	});
}

export function readWorkspaceFile(ws: WorkspaceRow, relPath: string): string {
	let target = resolveSafeWorkspacePath(ws, relPath);
	if ((!fs.existsSync(target) || fs.statSync(target).isDirectory()) && relPath === "scope.json") {
		const fallback = getWorkspaceScopePath(ws);
		if (fs.existsSync(fallback) && !fs.statSync(fallback).isDirectory()) {
			target = fallback;
		}
	}
	if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
		throw new Error(`File not found: ${relPath}`);
	}
	return fs.readFileSync(target, "utf8");
}

export function writeWorkspaceFile(ws: WorkspaceRow, relPath: string, content: string): void {
	const target = resolveSafeWorkspacePath(ws, relPath);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.writeFileSync(target, content, "utf8");
}

// ── Read-Only Target Source Helpers ──

const SOURCE_SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", "__pycache__", ".venv", "target"]);
const BINARY_EXTENSIONS = new Set([
	".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf",
	".zip", ".tar", ".gz", ".7z", ".exe", ".dll", ".so", ".dylib", ".bin", ".dex",
	".apk", ".wxapkg", ".class", ".jar", ".pdf", ".db", ".sqlite",
]);

export function resolveSafeTargetSourcePath(ws: WorkspaceRow, relPath = ""): { root: string; target: string } {
	const sourceDir = (ws.target_source_dir || "").trim();
	if (!sourceDir) {
		throw new Error("当前工作区未挂载目标源码目录");
	}
	const canonicalRoot = canonicalFilesystemPathSync(path.resolve(sourceDir));
	const clean = relPath.replace(/^[/\\]+/, "");
	const candidate = clean ? path.resolve(canonicalRoot, clean) : canonicalRoot;
	const canonicalTarget = canonicalFilesystemPathSync(candidate);
	if (canonicalTarget !== canonicalRoot && !canonicalTarget.startsWith(canonicalRoot + path.sep)) {
		throw new Error(`Target source path traversal rejected: ${relPath}`);
	}
	return { root: canonicalRoot, target: canonicalTarget };
}

export function listTargetSourceFiles(ws: WorkspaceRow, relDir = ""): WorkspaceFileEntry[] {
	if (!(ws.target_source_dir || "").trim()) return [];
	const { root, target } = resolveSafeTargetSourcePath(ws, relDir);
	if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) return [];
	const entries = fs.readdirSync(target, { withFileTypes: true });
	const results: WorkspaceFileEntry[] = [];
	for (const entry of entries) {
		if (SOURCE_SKIP_DIRS.has(entry.name)) continue;
		const full = path.join(target, entry.name);
		let st: fs.Stats;
		try {
			st = fs.statSync(full);
		} catch {
			continue;
		}
		results.push({
			name: entry.name,
			path: path.relative(root, full).replace(/\\/g, "/"),
			kind: entry.isDirectory() ? "dir" : "file",
			size: st.size,
			updatedAt: st.mtimeMs,
		});
	}
	return results.sort((a, b) => {
		if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
		return a.name.localeCompare(b.name);
	});
}

export function readTargetSourceFile(
	ws: WorkspaceRow,
	relPath: string,
	startLine = 1,
	endLine = 250,
): { path: string; content: string; totalLines: number } {
	const { root, target } = resolveSafeTargetSourcePath(ws, relPath);
	if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
		throw new Error(`Target source file not found: ${relPath}`);
	}
	const raw = fs.readFileSync(target, "utf8");
	const lines = raw.split(/\r?\n/);
	const from = Math.max(1, startLine);
	const to = Math.min(lines.length, Math.max(from, endLine));
	const sliced = lines.slice(from - 1, to).join("\n");
	return {
		path: path.relative(root, target).replace(/\\/g, "/"),
		content: sliced,
		totalLines: lines.length,
	};
}

export function searchTargetSource(
	ws: WorkspaceRow,
	query: string,
	limit = 40,
): Array<{ path: string; line: number; text: string }> {
	const needle = query.trim().toLowerCase();
	if (!needle) return [];
	const { root } = resolveSafeTargetSourcePath(ws, "");
	const hits: Array<{ path: string; line: number; text: string }> = [];
	let scannedFiles = 0;

	const walk = (dir: string) => {
		if (hits.length >= limit || scannedFiles >= 450) return;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (hits.length >= limit || scannedFiles >= 450) break;
			if (SOURCE_SKIP_DIRS.has(entry.name)) continue;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile()) {
				const ext = path.extname(entry.name).toLowerCase();
				if (BINARY_EXTENSIONS.has(ext)) continue;
				let st: fs.Stats;
				try {
					st = fs.statSync(full);
				} catch {
					continue;
				}
				if (st.size > 1024 * 1024) continue;
				scannedFiles++;
				try {
					const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
					for (let i = 0; i < lines.length; i++) {
						if (lines[i].toLowerCase().includes(needle)) {
							hits.push({
								path: path.relative(root, full).replace(/\\/g, "/"),
								line: i + 1,
								text: lines[i].trim().slice(0, 220),
							});
							if (hits.length >= limit) break;
						}
					}
				} catch (err) {
					ignoreExpectedError("workspace-manager: unreadable file during content search", err);
				}
			}
		}
	};

	walk(root);
	return hits;
}
