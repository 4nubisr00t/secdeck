import { ignoreExpectedError } from "./ignore-expected-error.js";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface EnvFingerprint {
	backend: string;
	osLabel: string;
	workspaceDir: string;
	wslWorkspaceDir: string | null;
	availableTools: string[];
	topFiles: string[];
	probedAt: number;
}

const HOST_PROBE_TOOLS = [
	"python3",
	"python",
	"gdb",
	"lldb",
	"objdump",
	"readelf",
	"strings",
	"r2",
	"radare2",
	"checksec",
	"gcc",
	"clang",
	"node",
	"java",
	"jdb",
	"go",
	"curl",
	"nmap",
	"nc",
	"socat",
	"docker",
	"wsl",
];

const LINUX_PROBE_TOOLS = [
	"python3",
	"gdb",
	"lldb",
	"objdump",
	"readelf",
	"strings",
	"r2",
	"checksec",
	"gcc",
	"clang",
	"node",
	"java",
	"jdb",
	"curl",
	"nmap",
	"nc",
	"socat",
	"file",
	"upx",
];

const fingerprintCache = new Map<string, EnvFingerprint>();

export function clearEnvFingerprintCache(): void {
	fingerprintCache.clear();
}

function toWslPath(winPath: string): string | null {
	if (process.platform !== "win32") return null;
	const m = /^([a-zA-Z]):\\(.*)$/.exec(path.resolve(winPath));
	if (!m) return null;
	return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}`;
}

/**
 * Zero-fork PATH probe on Host (< 3ms): checks executable availability without spawning
 * 20 separate child processes, guaranteeing zero startup latency and deterministic caching.
 */
function probeHostToolsZeroFork(): string[] {
	const rawPath = process.env.PATH || process.env.Path || "";
	const dirs = rawPath
		.split(path.delimiter)
		.map((d) => d.trim().replace(/^"|"$/g, ""))
		.filter(Boolean);
	const exts =
		process.platform === "win32"
			? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM")
					.split(";")
					.map((e) => e.trim().toLowerCase())
					.filter(Boolean)
			: [""];

	const found: string[] = [];
	const seen = new Set<string>();
	for (const tool of HOST_PROBE_TOOLS) {
		if (seen.has(tool)) continue;
		let hit = false;
		for (const dir of dirs) {
			for (const ext of exts) {
				const candidate = path.join(dir, `${tool}${ext}`);
				try {
					if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
						hit = true;
						break;
					}
				} catch (err) {
					ignoreExpectedError("env-fingerprint: unreadable PATH entry", err);
				}
			}
			if (hit) break;
		}
		if (hit) {
			seen.add(tool);
			found.push(tool);
		}
	}
	return found;
}

function probeRemoteLinuxTools(
	backend: "wsl" | "docker",
	opts: { wslDistro?: string; dockerContainer?: string },
): { osLabel: string; tools: string[] } {
	const probeScript = [
		"uname -sm 2>/dev/null || echo linux",
		`for c in ${LINUX_PROBE_TOOLS.join(" ")}; do command -v "$c" >/dev/null 2>&1 && printf "%s " "$c"; done`,
		'python3 -c "import pwn" >/dev/null 2>&1 && printf "pwntools "',
		'python3 -c "import z3" >/dev/null 2>&1 && printf "z3 "',
		'echo ""',
	].join("; ");

	try {
		const res =
			backend === "wsl"
				? spawnSync(
						"wsl.exe",
						[
							...(opts.wslDistro ? ["-d", opts.wslDistro] : []),
							"--exec",
							"sh",
							"-c",
							probeScript,
						],
						{ windowsHide: true, encoding: "utf8", timeout: 1500 },
					)
				: spawnSync(
						"docker",
						["exec", opts.dockerContainer || "", "sh", "-c", probeScript],
						{ windowsHide: true, encoding: "utf8", timeout: 1500 },
					);
		if (res.status === 0 && res.stdout) {
			const lines = res.stdout
				.split(/\r?\n/)
				.map((l) => l.trim())
				.filter(Boolean);
			const osLabel = lines[0] || `linux (${backend})`;
			const tools = (lines[1] || "")
				.split(/\s+/)
				.map((t) => t.trim())
				.filter(Boolean);
			return { osLabel, tools: Array.from(new Set(tools)) };
		}
	} catch (err) {
		console.warn("[env-fingerprint] backend tool probe failed; using fallback fingerprint", err instanceof Error ? err.message : String(err));
	}
	return { osLabel: `${backend} (probe-fallback)`, tools: [] };
}

function listWorkspaceTopFiles(rootDir: string, limit = 10): string[] {
	if (!rootDir || !fs.existsSync(rootDir)) return [];
	try {
		const entries = fs
			.readdirSync(rootDir, { withFileTypes: true })
			.filter(
				(d) =>
					!d.name.startsWith(".") &&
					d.name !== "node_modules" &&
					d.name !== "__pycache__" &&
					d.name !== "dist",
			)
			.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
		const out = entries.slice(0, limit).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
		if (entries.length > limit) out.push(`...+${entries.length - limit}`);
		return out;
	} catch {
		return [];
	}
}

/**
 * Probes and caches a compact Turn-0 environment fingerprint per (workspaceRootDir, execBackend).
 * Cached in-memory so repeated calls in the same process return byte-identical results (preserving KV cache).
 */
export function probeEnvironmentFingerprint(opts: {
	workspaceRootDir: string;
	execBackend?: string;
	wslDistro?: string;
	dockerContainer?: string;
}): EnvFingerprint {
	const backend = (opts.execBackend || "host").toLowerCase();
	const absRoot = path.resolve(opts.workspaceRootDir);
	const cacheKey = `${absRoot}::${backend}::${opts.wslDistro || ""}::${opts.dockerContainer || ""}`;
	const cached = fingerprintCache.get(cacheKey);
	if (cached) return cached;

	let osLabel = `${process.platform}/${process.arch}`;
	let availableTools: string[] = [];
	if (backend === "wsl" && process.platform === "win32") {
		const remote = probeRemoteLinuxTools("wsl", { wslDistro: opts.wslDistro });
		osLabel = remote.osLabel;
		availableTools = remote.tools;
	} else if (backend === "docker" && opts.dockerContainer) {
		const remote = probeRemoteLinuxTools("docker", { dockerContainer: opts.dockerContainer });
		osLabel = remote.osLabel;
		availableTools = remote.tools;
	} else {
		osLabel = `${process.platform}/${process.arch} (${os.release().split(".")[0]})`;
		availableTools = probeHostToolsZeroFork();
	}

	const fp: EnvFingerprint = {
		backend,
		osLabel,
		workspaceDir: absRoot,
		wslWorkspaceDir: backend === "wsl" ? toWslPath(absRoot) : null,
		availableTools,
		topFiles: listWorkspaceTopFiles(absRoot, 10),
		probedAt: Date.now(),
	};
	fingerprintCache.set(cacheKey, fp);
	return fp;
}

/**
 * Renders a concise, byte-immutable Turn-0 `<env_fingerprint>` block (~180-360 chars)
 * so agents immediately know OS, workspace paths, ready CLI binaries, and top files
 * without wasting Turns 1-3 running `uname -a / which gdb / ls -la`.
 */
export function buildEnvFingerprintPrompt(opts: {
	workspaceRootDir?: string;
	execBackend?: string;
	wslDistro?: string;
	dockerContainer?: string;
}): string {
	if (!opts.workspaceRootDir || !opts.workspaceRootDir.trim()) return "";
	const fp = probeEnvironmentFingerprint({
		workspaceRootDir: opts.workspaceRootDir,
		execBackend: opts.execBackend,
		wslDistro: opts.wslDistro,
		dockerContainer: opts.dockerContainer,
	});
	const lines: string[] = [`<env_fingerprint backend="${fp.backend}" os="${fp.osLabel}">`];
	const dirText = fp.wslWorkspaceDir ? `${fp.workspaceDir} (WSL: ${fp.wslWorkspaceDir})` : fp.workspaceDir;
	lines.push(`- 工作目录: ${dirText}`);
	if (fp.availableTools.length > 0) {
		lines.push(`- 已就绪工具: ${fp.availableTools.join(", ")}`);
	}
	if (fp.topFiles.length > 0) {
		lines.push(`- 顶层文件: ${fp.topFiles.join(", ")}`);
	}
	lines.push("</env_fingerprint>");
	return lines.join("\n");
}
