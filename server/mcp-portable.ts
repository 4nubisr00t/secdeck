import { ignoreExpectedError } from "./ignore-expected-error.js";
// Portable path expansion & command resolution helpers shared by MCP probe (B)
// and toolpack one-click binding (C).
//
// Design rules for portable MCP command/path expansion:
// - Pure functions: filesystem probing only, never a shell call. That keeps the
//   helpers deterministic and unit-testable without spawning processes.
// - Nothing here may contain a machine-specific absolute path or user name.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type PortableCommandKind = "builtin" | "resolved" | "unresolved";

export interface PortableCommandResolution {
	command: string;
	kind: PortableCommandKind;
}

/** `builtin://x`, `http://host/...`, `file://...` — never treated as a filesystem path. */
const URL_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
/** A drive-absolute path (a single drive letter, a colon, then a slash), anchored at a token boundary. */
const DRIVE_ABSOLUTE_RE = /(?:^|[\s"'(=,;])[A-Za-z]:[\\/]/;
/** macOS home paths are machine specific. */
const POSIX_HOME_RE = /^\/Users\//;

const DEFAULT_PATH_EXT = ".COM;.EXE;.BAT;.CMD";

function readEnv(env: NodeJS.ProcessEnv | undefined, name: string): string | undefined {
	if (!env) return undefined;
	const direct = env[name];
	if (typeof direct === "string" && direct.trim().length > 0) return direct;
	const lowered = name.toLowerCase();
	for (const [key, value] of Object.entries(env)) {
		if (key.toLowerCase() !== lowered) continue;
		if (typeof value === "string" && value.trim().length > 0) return value;
	}
	return undefined;
}

function homeDir(env?: NodeJS.ProcessEnv): string {
	try {
		const resolved = os.homedir();
		if (resolved && resolved.length > 1) return resolved;
	} catch (err) {
		ignoreExpectedError("mcp-portable: os.homedir fallback to env", err);
	}
	return readEnv(env, "USERPROFILE") || readEnv(env, "HOME") || "";
}

/**
 * Expand a portable path placeholder into a concrete path for the current host.
 *
 * - `~`, `~/...`, `~\...` → the platform home directory
 * - `%USERPROFILE%` (case-insensitive) → env.USERPROFILE || home
 * - `$HOME` / `${HOME}` → env.HOME || env.USERPROFILE || home
 * - any other `%NAME%` / `$NAME` / `${NAME}` → env[NAME], kept verbatim when the
 *   variable is undefined (never collapse to an empty string: that silently
 *   turns a path into a different path).
 * - URL-like values (`builtin://`, `http://`, ...) are returned untouched.
 */
export function expandPortablePath(value: string, env: NodeJS.ProcessEnv = process.env): string {
	if (typeof value !== "string" || value.length === 0) return value;
	if (URL_SCHEME_RE.test(value)) return value;

	if (value === "~") return homeDir(env) || value;
	if (value.startsWith("~/") || value.startsWith("~\\")) {
		const home = homeDir(env);
		const rest = value.slice(2);
		if (!home) return value;
		if (!rest) return home;
		return path.join(home, rest);
	}

	let out = value;

	const profile = readEnv(env, "USERPROFILE") || homeDir(env);
	out = out.replace(/%USERPROFILE%/gi, () => profile || "%USERPROFILE%");

	const home = readEnv(env, "HOME") || profile;
	out = out.replace(/\$\{HOME\}/g, () => home || "${HOME}").replace(/\$HOME\b/g, () => home || "$HOME");

	out = out.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (match, name: string) => readEnv(env, name) ?? match);
	out = out.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) => readEnv(env, name) ?? match);
	out = out.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (match, name: string) => readEnv(env, name) ?? match);

	return out;
}

/** True when a template string is free of machine-specific absolute paths. */
export function isPortableTemplate(value: string): boolean {
	if (typeof value !== "string") return false;
	if (DRIVE_ABSOLUTE_RE.test(value)) return false;
	if (POSIX_HOME_RE.test(value)) return false;
	return true;
}

function executableCandidates(target: string, env: NodeJS.ProcessEnv): string[] {
	const candidates = [target];
	if (process.platform !== "win32") return candidates;
	if (path.extname(target)) return candidates;
	const pathext = readEnv(env, "PATHEXT") || DEFAULT_PATH_EXT;
	for (const raw of pathext.split(";")) {
		const ext = raw.trim();
		if (!ext) continue;
		if (ext.startsWith(".")) {
			candidates.push(`${target}${ext.toLowerCase()}`);
			candidates.push(`${target}${ext.toUpperCase()}`);
		}
	}
	return candidates;
}

function findExistingFile(target: string, env: NodeJS.ProcessEnv): string | undefined {
	for (const candidate of executableCandidates(target, env)) {
		try {
			if (fs.statSync(candidate).isFile()) return candidate;
		} catch (err) {
			ignoreExpectedError("mcp-portable: PATHEXT candidate stat miss", err);
		}
	}
	return undefined;
}

/**
 * Resolve a (possibly portable) command to something spawnable.
 *
 * - `builtin://...` → kind "builtin" (host-internal runtime, not spawnable)
 * - path-like command (separator or drive) → existence check, plus PATHEXT
 *   suffix probing on Windows when no extension was given
 * - bare command → PATH lookup using `env.PATH` (Windows honours PATHEXT, so
 *   `npx` finds `npx.cmd`)
 * - anything not found → kind "unresolved" with the original command
 */
export function resolvePortableCommand(
	command: string,
	env: NodeJS.ProcessEnv = process.env,
): PortableCommandResolution {
	const raw = typeof command === "string" ? command.trim() : "";
	if (!raw) return { command: raw, kind: "unresolved" };
	if (raw.startsWith("builtin://")) return { command: raw, kind: "builtin" };

	const expanded = expandPortablePath(raw, env);
	const hasSeparator = expanded.includes("/") || expanded.includes("\\");
	const hasDrive = /^[A-Za-z]:/.test(expanded);

	if (hasDrive || hasSeparator) {
		let absolute: string;
		try {
			absolute = path.isAbsolute(expanded) ? expanded : path.resolve(expanded);
		} catch {
			return { command: expanded, kind: "unresolved" };
		}
		const hit = findExistingFile(absolute, env);
		return hit ? { command: hit, kind: "resolved" } : { command: expanded, kind: "unresolved" };
	}

	const pathValue = readEnv(env, "PATH") || "";
	for (const dir of pathValue.split(path.delimiter)) {
		const clean = dir.trim().replace(/^"(.*)"$/, "$1");
		if (!clean) continue;
		let candidate: string;
		try {
			candidate = path.join(clean, expanded);
		} catch {
			continue;
		}
		const hit = findExistingFile(candidate, env);
		if (hit) return { command: hit, kind: "resolved" };
	}

	return { command: raw, kind: "unresolved" };
}

/**
 * One-off sanitisation helper for `sec-arsenal` pack manifests: map a legacy
 * machine-absolute tool path onto a portable placeholder (command name or a
 * `%SEC_*%` directory placeholder). Only basenames and tool layout fragments
 * appear below — never a real drive letter or host path.
 */
export function toPortablePackPath(rawAbsolute: string): string {
	const raw = (rawAbsolute || "").trim();
	if (!raw) return raw;
	const posix = raw.replace(/\\/g, "/");

	const homeLocalBin = posix.match(/(?:^|\/)(?:Users\/[^/]+|home\/[^/]+|~)\/\.local\/bin\/([^/]+)$/i);
	if (homeLocalBin) return `~/.local/bin/${homeLocalBin[1]}`;

	const pythonScript = posix.match(/\/Python\d+\/Scripts\/([^/]+)\.exe$/i);
	if (pythonScript) return pythonScript[1].toLowerCase();

	if (/\/Python\d+\/python\.exe$/i.test(posix)) return "python";
	if (/\/nodejs\/node\.exe$/i.test(posix)) return "node";
	if (/\/Eclipse Adoptium\/[^/]+\/bin\/java\.exe$/i.test(posix)) return "java";
	if (/\/Docker\/Docker\/resources\/bin\/docker\.exe$/i.test(posix)) return "docker";
	if (/\/Windows\/system32\/([^/]+)\.exe$/i.test(posix)) {
		return (posix.match(/\/Windows\/system32\/([^/]+)\.exe$/i)?.[1] || "").toLowerCase();
	}
	if (/\/llvm-mingw[^/]*\/bin\/(?:readelf|strings)\.exe$/i.test(posix)) {
		return (posix.match(/\/bin\/([^/]+)\.exe$/i)?.[1] || "").toLowerCase();
	}
	if (/\/Wireshark\/(tshark|wireshark)\.exe$/i.test(posix)) {
		return (posix.match(/\/Wireshark\/([^/]+)\.exe$/i)?.[1] || "").toLowerCase();
	}
	if (/\/ctf_tools\/reversing\/IDA\/(ida|idat)\.exe$/i.test(posix)) {
		return (posix.match(/\/IDA\/([^/]+)\.exe$/i)?.[1] || "").toLowerCase();
	}
	if (/\/ctf_tools\/reversing\/[^/]*ghidra[^/]*\/ghidraRun\.bat$/i.test(posix)) return "ghidraRun";
	if (/\/ctf_tools\/reversing\/x64dbg\/release\/[^/]+\/x64dbg\.exe$/i.test(posix)) return "x64dbg";
	if (/\/ctf_tools\/codec\/[^/]+\/CyberChef_[^/]+\.html$/i.test(posix)) {
		return `%SEC_CODEC_DIR%/${posix.split("/").pop() ?? "CyberChef.html"}`;
	}
	if (/\/ctf_tools\/codec\/.*\.exe$/i.test(posix) && /ctf/i.test(path.posix.basename(posix))) {
		return "%SEC_CODEC_DIR%/ctfcodec.exe";
	}
	if (/\/ctf_tools\/reversing\/[^/]*ghidra[^/]*$/i.test(posix)) return "%SEC_GHIDRA_HOME%";

	if (!(DRIVE_ABSOLUTE_RE.test(raw) || POSIX_HOME_RE.test(posix))) return raw;

	const base = path.posix.basename(posix);
	if (/\.exe$/i.test(base)) return base.replace(/\.exe$/i, "").toLowerCase();
	if (/\.(bat|cmd)$/i.test(base)) return base.replace(/\.(bat|cmd)$/i, "");
	return base;
}