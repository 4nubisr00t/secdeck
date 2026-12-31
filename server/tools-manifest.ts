import * as fs from "node:fs";
import * as path from "node:path";
import { getArsenalPaths } from "./config.js";

function toWslPathHint(winPath: string): string {
	if (process.platform !== "win32") return winPath;
	const m = /^([a-zA-Z]):\\(.*)$/.exec(path.resolve(winPath));
	if (!m) return winPath;
	return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}`;
}

function listDirectoryPreview(dirPath: string, limit = 14): string[] {
	if (!dirPath || !fs.existsSync(dirPath)) return [];
	try {
		const entries = fs
			.readdirSync(dirPath, { withFileTypes: true })
			.filter((d) => !d.name.startsWith(".") && d.name !== "node_modules" && d.name !== "__pycache__")
			.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
		const names = entries.slice(0, limit).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
		if (entries.length > limit) names.push(`...+${entries.length - limit}`);
		return names;
	} catch {
		return [];
	}
}

/**
 * Builds a concise, byte-stable filesystem-first local tools & scripts directory manifest
 * (~150-350 chars). Lets the agent discover local tools/scripts/wordlists/docs directly
 * via `bash`/`read`/`grep` without bloating Turn-1 JSON tool schemas.
 */
export function buildLocalToolsManifest(opts: {
	workspaceRootDir?: string;
	execBackend?: string;
}): string {
	const lines: string[] = [];
	const fmtDir = (dir: string) =>
		opts.execBackend === "wsl" && process.platform === "win32"
			? `${dir} (WSL: ${toWslPathHint(dir)})`
			: dir;

	if (opts.workspaceRootDir) {
		for (const candidate of [".tools", "tools", "scripts"]) {
			const full = path.join(opts.workspaceRootDir, candidate);
			const items = listDirectoryPreview(full, 12);
			if (items.length > 0) {
				lines.push(`- 工作区工具目录 \`${fmtDir(full)}\`: ${items.join(", ")}`);
			}
		}
	}

	const arsenal = getArsenalPaths();
	if (fs.existsSync(arsenal.root)) {
		const subdirs: string[] = [];
		for (const sub of ["tools", "scripts", "skills", "kb", "wordlists"]) {
			const full = path.join(arsenal.root, sub);
			if (fs.existsSync(full)) {
				const count = listDirectoryPreview(full, 50).length;
				if (count > 0) subdirs.push(`${sub}/`);
			}
		}
		if (subdirs.length > 0) {
			lines.push(`- 外部武器与知识目录 \`${fmtDir(arsenal.root)}\`: ${subdirs.join(", ")}（直接用 bash/read/grep 按需调用或查阅）`);
		}
	}

	if (lines.length === 0) return "";
	return ["<local_tools_directory>", ...lines, "</local_tools_directory>"].join("\n");
}
