import { ignoreExpectedError } from "./ignore-expected-error.js";
import { execFile, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	type BashOperations,
	type ExtensionFactory,
	type ToolDefinition,
	createBashToolDefinition,
	createLocalBashOperations,
	defineTool,
} from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import type { ScopeConfig } from "./approval-gateway.js";
import { generateDockerScopeFirewallScript } from "./scope-firewall.js";
import type { ExecBackendType, WorkspaceRow } from "./db.js";
import { getWorkspaceScopePath } from "./workspace-manager.js";

export interface ExecBackendConfig {
	wslDistro?: string;
	wslWorkdir?: string;
	dockerContainer?: string;
	dockerImage?: string;
	dockerWorkdir?: string;
	dockerNetwork?: "bridge" | "host" | "none";
	mountWorkspace?: boolean;
	mountTargetSourceRo?: boolean;
}

export type ResolvedExecBackendConfig = Required<ExecBackendConfig>;

export interface DockerContainerInfo {
	name: string;
	image: string;
	status: string;
	state: string;
	managed: boolean;
}

export interface ExecutionEnvProbe {
	platform: string;
	wslAvailable: boolean;
	wslDistros: string[];
	dockerAvailable: boolean;
	dockerVersion: string;
	dockerContainers: DockerContainerInfo[];
}

export interface WorkspaceExecStatus {
	backend: ExecBackendType;
	config: ResolvedExecBackendConfig;
	ready: boolean;
	summary: string;
	containerState?: "running" | "exited" | "missing";
	containerManaged?: boolean;
}

const DISTRO_RE = /^[a-zA-Z0-9_.-]{1,64}$/;
const CONTAINER_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const IMAGE_RE = /^[a-zA-Z0-9._:/@-]{1,160}$/;
const CONTAINER_PATH_RE = /^\/[^\0\r\n]{0,240}$/;

function execFileAsync(
	file: string,
	args: string[],
	timeoutMs = 1800,
	extraEnv?: Record<string, string>,
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null }> {
	return new Promise((resolve) => {
		execFile(
			file,
			args,
			{
				timeout: timeoutMs,
				windowsHide: true,
				encoding: "buffer",
				maxBuffer: 512 * 1024,
				...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
			},
			(err, stdoutBuf, stderrBuf) => {
				const rawOut = Buffer.isBuffer(stdoutBuf) ? stdoutBuf : Buffer.from(String(stdoutBuf || ""));
				const rawErr = Buffer.isBuffer(stderrBuf) ? stderrBuf : Buffer.from(String(stderrBuf || ""));
				const cleanOut = rawOut.toString("utf8").replace(/\u0000/g, "").replace(/^\uFEFF/, "");
				const cleanErr = rawErr.toString("utf8").replace(/\u0000/g, "").replace(/^\uFEFF/, "");
				if (err) {
					const code = typeof (err as { code?: unknown }).code === "number"
						? Number((err as { code?: unknown }).code)
						: null;
					resolve({ ok: false, stdout: cleanOut, stderr: cleanErr || err.message, code });
					return;
				}
				resolve({ ok: true, stdout: cleanOut, stderr: cleanErr, code: 0 });
			},
		);
	});
}

function parseWslDistroLines(stdout: string): string[] {
	return stdout
		.split(/\r?\n/)
		.map((s) => s.replace(/^\uFEFF/, "").replace(/\u0000/g, "").trim())
		.filter(Boolean);
}

function parseWslVerboseDistros(stdout: string): string[] {
	const out: string[] = [];
	for (const rawLine of stdout.split(/\r?\n/)) {
		const line = rawLine.replace(/^\uFEFF/, "").replace(/\u0000/g, "").trim();
		if (!line || /^NAME\s+STATE/i.test(line)) continue;
		const cleaned = line.replace(/^\*\s*/, "").trim();
		const name = cleaned.split(/\s+/)[0]?.trim();
		if (name && DISTRO_RE.test(name)) out.push(name);
	}
	return out;
}

async function probeWslDistrosOnWin32(): Promise<{ ok: boolean; distros: string[] }> {
	// Windows WslService cold-start after sleep/idle routinely takes 2-5s; allow 6s + 1 retry.
	const wslEnv = { WSL_UTF8: "1" };
	let res = await execFileAsync("wsl.exe", ["-l", "-q"], 6000, wslEnv);
	let distros = res.ok ? parseWslDistroLines(res.stdout) : [];
	if (distros.length > 0) return { ok: true, distros };

	// Retry once on cold-start timeout / transient empty stdout, falling back to `-l -v`.
	res = await execFileAsync("wsl.exe", ["-l", "-q"], 5000, wslEnv);
	distros = res.ok ? parseWslDistroLines(res.stdout) : [];
	if (distros.length > 0) return { ok: true, distros };

	const verbose = await execFileAsync("wsl.exe", ["-l", "-v"], 5000, wslEnv);
	distros = verbose.ok ? parseWslVerboseDistros(verbose.stdout) : [];
	return { ok: verbose.ok && distros.length > 0, distros };
}

const WSL_STUB_BASH_RE = /[\\/](?:system32|sysnative|windowsapps)[\\/]bash\.exe$/i;
let cachedWindowsGitBash: string | null | undefined;

/**
 * Locate native Windows Git Bash while explicitly rejecting Windows' WSL stub
 * (`C:\Windows\System32\bash.exe` / `WindowsApps\bash.exe`). Running WSL's bash.exe
 * inside `host` backend causes split-brain path errors (`G:/...` vs `/mnt/g/...`)
 * and Windows `WslService` E_UNEXPECTED crashes under concurrent subagents.
 */
export function findWindowsGitBash(forceRefresh = false): string | null {
	if (process.platform !== "win32") return null;
	if (!forceRefresh && cachedWindowsGitBash !== undefined) return cachedWindowsGitBash;

	const candidates: string[] = [];
	const pushIfSafe = (p?: string | null) => {
		const clean = String(p || "").trim();
		if (!clean || WSL_STUB_BASH_RE.test(clean)) return;
		if (!candidates.includes(clean)) candidates.push(clean);
	};

	pushIfSafe(process.env.SECDECK_GIT_BASH);
	const progFiles = process.env.ProgramFiles || "C:\\Program Files";
	const progFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
	const localAppData = process.env.LOCALAPPDATA || "";

	for (const base of [
		"D:\\Git",
		path.join(progFiles, "Git"),
		path.join(progFilesX86, "Git"),
		localAppData ? path.join(localAppData, "Programs", "Git") : "",
		"C:\\Git",
	]) {
		if (!base) continue;
		pushIfSafe(path.join(base, "bin", "bash.exe"));
		pushIfSafe(path.join(base, "usr", "bin", "bash.exe"));
	}

	try {
		const out = execFileSync("where.exe", ["git.exe"], {
			timeout: 1500,
			windowsHide: true,
			encoding: "utf8",
		});
		for (const rawLine of out.split(/\r?\n/)) {
			const gitPath = rawLine.trim();
			if (!gitPath) continue;
			const gitRoot = path.resolve(path.dirname(gitPath), "..");
			pushIfSafe(path.join(gitRoot, "bin", "bash.exe"));
			pushIfSafe(path.join(gitRoot, "usr", "bin", "bash.exe"));
		}
	} catch (err) {
		ignoreExpectedError("execution-backend: git not on PATH", err);
	}

	for (const candidate of candidates) {
		try {
			if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
				cachedWindowsGitBash = candidate;
				return candidate;
			}
		} catch (err) {
			ignoreExpectedError("execution-backend: inaccessible git bash candidate", err);
		}
	}
	cachedWindowsGitBash = null;
	return null;
}

function killWindowsProcessTree(pid: number): void {
	try {
		const proc = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
			windowsHide: true,
			stdio: "ignore",
		});
		proc.unref();
	} catch (err) {
		ignoreExpectedError("execution-backend: best-effort helper process launch", err);
	}
}

function shellSingleQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

function formatLinuxCd(dir: string): string {
	const trimmed = dir.trim();
	if (trimmed === "~") return "cd \"$HOME\"";
	if (trimmed.startsWith("~/")) {
		return `cd "$HOME"/${shellSingleQuote(trimmed.slice(2))}`;
	}
	return `cd ${shellSingleQuote(trimmed)}`;
}

export function parseExecConfig(ws: Pick<WorkspaceRow, "slug" | "exec_config_json">): ResolvedExecBackendConfig {
	let raw: Partial<ExecBackendConfig> = {};
	if (ws.exec_config_json) {
		try {
			const parsed = JSON.parse(ws.exec_config_json);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				raw = parsed as Partial<ExecBackendConfig>;
			}
		} catch (err) {
			console.warn("[execution-backend] malformed exec_config_json; using defaults", err instanceof Error ? err.message : String(err));
		}
	}
	const safeSlug = ws.slug.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 40) || "workspace";
	const network = raw.dockerNetwork === "host" || raw.dockerNetwork === "none" ? raw.dockerNetwork : "bridge";
	return {
		wslDistro: typeof raw.wslDistro === "string" && raw.wslDistro.trim() ? raw.wslDistro.trim() : "kali-linux",
		wslWorkdir: typeof raw.wslWorkdir === "string" ? raw.wslWorkdir.trim() : "",
		dockerContainer:
			typeof raw.dockerContainer === "string" && raw.dockerContainer.trim()
				? raw.dockerContainer.trim()
				: `secdeck-${safeSlug}`,
		dockerImage:
			typeof raw.dockerImage === "string" && raw.dockerImage.trim()
				? raw.dockerImage.trim()
				: "kalilinux/kali-rolling",
		dockerWorkdir:
			typeof raw.dockerWorkdir === "string" && raw.dockerWorkdir.trim()
				? raw.dockerWorkdir.trim()
				: "/workspace",
		dockerNetwork: network,
		mountWorkspace: raw.mountWorkspace !== false,
		mountTargetSourceRo: raw.mountTargetSourceRo !== false,
	};
}

export function validateExecBackendUpdate(
	ws: WorkspaceRow,
	backend?: string,
	rawConfig?: Partial<ExecBackendConfig>,
): { backend: ExecBackendType; config: ResolvedExecBackendConfig } {
	const nextBackend: ExecBackendType =
		backend === "wsl" || backend === "docker" || backend === "host"
			? backend
			: ws.exec_backend || "host";

	const curCfg = parseExecConfig(ws);
	const merged: ResolvedExecBackendConfig = {
		wslDistro: rawConfig?.wslDistro !== undefined ? String(rawConfig.wslDistro).trim() || "kali-linux" : curCfg.wslDistro,
		wslWorkdir: rawConfig?.wslWorkdir !== undefined ? String(rawConfig.wslWorkdir).trim() : curCfg.wslWorkdir,
		dockerContainer:
			rawConfig?.dockerContainer !== undefined
				? String(rawConfig.dockerContainer).trim() || curCfg.dockerContainer
				: curCfg.dockerContainer,
		dockerImage:
			rawConfig?.dockerImage !== undefined
				? String(rawConfig.dockerImage).trim() || curCfg.dockerImage
				: curCfg.dockerImage,
		dockerWorkdir:
			rawConfig?.dockerWorkdir !== undefined
				? String(rawConfig.dockerWorkdir).trim() || "/workspace"
				: curCfg.dockerWorkdir,
		dockerNetwork:
			rawConfig?.dockerNetwork === "host" || rawConfig?.dockerNetwork === "none" || rawConfig?.dockerNetwork === "bridge"
				? rawConfig.dockerNetwork
				: curCfg.dockerNetwork,
		mountWorkspace:
			rawConfig?.mountWorkspace !== undefined ? Boolean(rawConfig.mountWorkspace) : curCfg.mountWorkspace,
		mountTargetSourceRo:
			rawConfig?.mountTargetSourceRo !== undefined ? Boolean(rawConfig.mountTargetSourceRo) : curCfg.mountTargetSourceRo,
	};

	if (!DISTRO_RE.test(merged.wslDistro)) {
		throw new Error("WSL 发行版名称格式无效，仅允许字母、数字及 _ . -");
	}
	if (merged.wslWorkdir.includes("\0") || merged.wslWorkdir.includes("\n") || merged.wslWorkdir.includes("\r")) {
		throw new Error("WSL 工作目录包含非法控制字符");
	}
	if (!CONTAINER_RE.test(merged.dockerContainer)) {
		throw new Error("Docker 容器名称无效（仅允许字母、数字、下划线、点或连字符）");
	}
	if (!IMAGE_RE.test(merged.dockerImage)) {
		throw new Error("Docker 镜像名称格式无效");
	}
	if (!CONTAINER_PATH_RE.test(merged.dockerWorkdir)) {
		throw new Error("Docker 容器工作目录必须为以 / 开头的绝对路径");
	}

	return { backend: nextBackend, config: merged };
}

export const DEFAULT_BASH_TIMEOUT_SEC = 120;
export const MAX_BASH_TIMEOUT_SEC = 300;

export function resolveEffectiveBashTimeoutSec(requestedTimeout?: number): number {
	if (typeof requestedTimeout === "number" && Number.isFinite(requestedTimeout) && requestedTimeout > 0) {
		return Math.min(Math.max(1, Math.ceil(requestedTimeout)), MAX_BASH_TIMEOUT_SEC);
	}
	return DEFAULT_BASH_TIMEOUT_SEC;
}

/**
 * Guard against accidental whole-filesystem root scans under WSL2 (where `/` traverses
 * Windows DrvFs `/mnt/c..g` and stalls the shell for 15-30 minutes).
 */
export function detectDangerousRootScan(command: string, backend: ExecBackendType): string | null {
	if (backend !== "wsl") return null;
	const raw = String(command || "").trim();
	if (!raw) return null;

	const stripped = raw
		.replace(/'[^']*'/g, "''")
		.replace(/"(?:\\.|[^"\\])*"/g, '""');

	const segments = stripped.split(/(?:&&|\|\||[;|\n])+/);
	for (const seg of segments) {
		const s = seg.trim();
		if (!s) continue;

		if (/(?:^|\s)(?:sudo\s+)?find\s+(?:-[HLP]\s+)*\/(?:\s|$)/.test(s)) {
			const hasSafeGuard =
				/(?:^|\s)-(?:xdev|mount)\b/.test(s) ||
				/\/mnt\b[\s\S]*-prune\b/.test(s) ||
				/-maxdepth\s+[01]\b/.test(s);
			if (!hasSafeGuard) {
				return (
					"安全超时拦截（WSL2 防扫根保护）：检测到在 WSL2 下对根目录 `/` 执行无限制 `find /`。" +
					"WSL2 的 `/` 包含 Windows 磁盘挂载点 `/mnt/c..g`，全盘扫描会导致终端卡死 10-30 分钟。" +
					"请改用限定目录（如 `find .`、`find /tmp`、`find /usr`）或加上 `-xdev` 参数。"
				);
			}
		}

		if (/(?:^|\s)(?:sudo\s+)?(?:grep|egrep|fgrep)\b/.test(s)) {
			const isRecursive = /(?:^|\s)-[a-zA-Z]*[rR][a-zA-Z]*\b/.test(s) || /--recursive\b/.test(s);
			const targetsRoot = /(?:^|\s)\/(?:\s|$)/.test(s);
			const excludesMnt = /--exclude-dir(?:=|\s+)['"]?\/?mnt\b/.test(raw);
			if (isRecursive && targetsRoot && !excludesMnt) {
				return (
					"安全超时拦截（WSL2 防扫根保护）：检测到在 WSL2 下对根目录 `/` 执行递归 `grep -r/-R ... /`。" +
					"这会递归扫描 Windows 挂载盘 `/mnt/c..g` 并导致命令长时间挂死。" +
					"请将搜索路径缩小到工作区 `.` 或具体目录（如 `/etc`、`/tmp`），或添加 `--exclude-dir=/mnt`。"
				);
			}
		}

		if (/(?:^|\s)(?:sudo\s+)?rg\b/.test(s)) {
			const targetsRoot = /(?:^|\s)\/(?:\s|$)/.test(s);
			const hasOneFs = /--one-file-system\b/.test(s) || /(?:^|\s)-[a-zA-Z]*x[a-zA-Z]*\b/.test(s);
			if (targetsRoot && !hasOneFs) {
				return (
					"安全超时拦截（WSL2 防扫根保护）：检测到在 WSL2 下对根目录 `/` 执行 `rg ... /`。" +
					"请将路径缩小到具体目录，或加上 `--one-file-system`。"
				);
			}
		}
	}

	return null;
}

function spawnStreamingCommand(
	file: string,
	args: string[],
	cwd: string,
	options: {
		onData: (data: Buffer) => void;
		signal?: AbortSignal;
		timeout?: number;
		env?: NodeJS.ProcessEnv;
	},
): Promise<{ exitCode: number | null }> {
	return new Promise((resolve, reject) => {
		const child = spawn(file, args, {
			cwd,
			windowsHide: true,
			detached: process.platform !== "win32",
			env: options.env ?? process.env,
			stdio: ["ignore", "pipe", "pipe"],
		});

		let timedOut = false;
		let timeoutHandle: NodeJS.Timeout | undefined;
		let settled = false;
		const effectiveTimeoutSec = resolveEffectiveBashTimeoutSec(options.timeout);

		const killChild = () => {
			if (!child.pid) return;
			if (process.platform === "win32") {
				killWindowsProcessTree(child.pid);
			} else {
				try {
					process.kill(-child.pid, "SIGTERM");
				} catch {
					try {
						child.kill("SIGKILL");
					} catch (err) {
						ignoreExpectedError("execution-backend: SIGKILL child already exited", err);
					}
				}
			}
		};

		timeoutHandle = setTimeout(() => {
			timedOut = true;
			killChild();
		}, effectiveTimeoutSec * 1000);

		child.stdout?.on("data", (chunk: Buffer) => options.onData(chunk));
		child.stderr?.on("data", (chunk: Buffer) => options.onData(chunk));

		const onAbort = () => {
			killChild();
		};
		if (options.signal) {
			if (options.signal.aborted) onAbort();
			else options.signal.addEventListener("abort", onAbort, { once: true });
		}

		const cleanup = () => {
			if (timeoutHandle) clearTimeout(timeoutHandle);
			if (options.signal) options.signal.removeEventListener("abort", onAbort);
		};

		child.once("error", (err) => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(err);
		});

		child.once("close", (code) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (options.signal?.aborted) {
				reject(new Error("aborted"));
				return;
			}
			if (timedOut) {
				reject(new Error(`timeout:${effectiveTimeoutSec}`));
				return;
			}
			resolve({ exitCode: code });
		});
	});
}

export { generateDockerScopeFirewallScript } from "./scope-firewall.js";

export class ExecutionBackendManager {
	private cachedPreferredDefault: { backend: ExecBackendType; wslDistro?: string; checkedAt: number } | null = null;

	/**
	 * Auto-select WSL2 as the default execution backend on Windows whenever a real Linux
	 * WSL2 distro (e.g. kali-linux / Ubuntu) is installed, safely falling back to `host`
	 * on macOS/Linux or Windows machines without WSL2.
	 */
	async resolvePreferredDefaultExecBackend(): Promise<{ backend: ExecBackendType; wslDistro?: string }> {
		if (process.platform !== "win32") {
			return { backend: "host" };
		}
		const now = Date.now();
		if (this.cachedPreferredDefault && now - this.cachedPreferredDefault.checkedAt < 60_000) {
			return {
				backend: this.cachedPreferredDefault.backend,
				wslDistro: this.cachedPreferredDefault.wslDistro,
			};
		}
		const probe = await probeWslDistrosOnWin32();
		const realDistros = probe.ok
			? probe.distros.filter((d) => d !== "docker-desktop" && d !== "docker-desktop-data")
			: [];
		const result: { backend: ExecBackendType; wslDistro?: string } =
			realDistros.length > 0
				? { backend: "wsl", wslDistro: realDistros[0] }
				: { backend: "host" };
		this.cachedPreferredDefault = { ...result, checkedAt: now };
		return result;
	}

	async probeEnvironment(): Promise<ExecutionEnvProbe> {
		const [wslProbe, dockerVerRes, dockerPsRes] = await Promise.all([
			process.platform === "win32"
				? probeWslDistrosOnWin32()
				: Promise.resolve({ ok: false, distros: [] as string[] }),
			execFileAsync("docker", ["--version"], 3000),
			execFileAsync(
				"docker",
				["ps", "-a", "--format", "{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.State}}\t{{.Label \"secdeck.managed\"}}"],
				4000,
			),
		]);

		const allDistros = wslProbe.ok ? wslProbe.distros : [];
		const filteredDistros = allDistros.filter(
			(d) => d !== "docker-desktop" && d !== "docker-desktop-data",
		);
		const wslDistros = filteredDistros.length > 0 ? filteredDistros : allDistros;

		const dockerContainers: DockerContainerInfo[] = [];
		if (dockerPsRes.ok) {
			for (const line of dockerPsRes.stdout.split(/\r?\n/)) {
				if (!line.trim()) continue;
				const [name = "", image = "", status = "", state = "", managedFlag = ""] = line.split("\t");
				if (!name.trim()) continue;
				dockerContainers.push({
					name: name.trim(),
					image: image.trim(),
					status: status.trim(),
					state: state.trim(),
					managed: managedFlag.trim() === "true",
				});
			}
		}

		return {
			platform: process.platform,
			wslAvailable: process.platform === "win32" && wslProbe.ok && wslDistros.length > 0,
			wslDistros,
			dockerAvailable: dockerVerRes.ok,
			dockerVersion: dockerVerRes.ok ? dockerVerRes.stdout.trim() : "",
			dockerContainers,
		};
	}

	async getWorkspaceStatus(ws: WorkspaceRow, env?: ExecutionEnvProbe): Promise<WorkspaceExecStatus> {
		const probe = env ?? (await this.probeEnvironment());
		const backend: ExecBackendType = ws.exec_backend || "host";
		const config = parseExecConfig(ws);

		if (backend === "host") {
			const hostShellLabel =
				process.platform === "win32"
					? findWindowsGitBash()
						? "宿主机 Git Bash 就绪"
						: "宿主机 PowerShell 就绪"
					: "宿主机 Shell 就绪";
			return {
				backend,
				config,
				ready: true,
				summary: hostShellLabel,
			};
		}

		if (backend === "wsl") {
			if (process.platform !== "win32") {
				return { backend, config, ready: false, summary: "WSL2 仅支持 Windows 宿主机" };
			}
			const hasDistro = probe.wslDistros.includes(config.wslDistro);
			return {
				backend,
				config,
				ready: hasDistro,
				summary: hasDistro
					? `WSL2 (${config.wslDistro}) 就绪`
					: `未检测到 WSL2 发行版 ${config.wslDistro}`,
			};
		}

		const container = probe.dockerContainers.find((c) => c.name === config.dockerContainer);
		if (!probe.dockerAvailable) {
			return {
				backend,
				config,
				ready: false,
				summary: "Docker CLI / Daemon 未就绪",
				containerState: "missing",
			};
		}
		if (!container) {
			return {
				backend,
				config,
				ready: false,
				summary: `容器 ${config.dockerContainer} 尚未创建`,
				containerState: "missing",
			};
		}
		const isRunning = container.state.toLowerCase() === "running";
		return {
			backend,
			config,
			ready: isRunning,
			summary: isRunning
				? `Docker 容器 ${container.name} 运行中 (${container.image})`
				: `Docker 容器 ${container.name} 已停止 (${container.state})`,
			containerState: isRunning ? "running" : "exited",
			containerManaged: container.managed,
		};
	}

	async startWorkspaceContainer(
		ws: WorkspaceRow,
	): Promise<{ ok: boolean; action: string; message: string }> {
		const config = parseExecConfig(ws);
		const inspect = await execFileAsync(
			"docker",
			["inspect", "--format", "{{.State.Running}}", config.dockerContainer],
			2500,
		);
		if (inspect.ok) {
			if (inspect.stdout.trim() === "true") {
				return { ok: true, action: "already_running", message: `容器 ${config.dockerContainer} 已在运行` };
			}
			const started = await execFileAsync("docker", ["start", config.dockerContainer], 15_000);
			if (!started.ok) {
				throw new Error(started.stderr || `启动容器失败 (${config.dockerContainer})`);
			}
			return { ok: true, action: "started", message: `已启动容器 ${config.dockerContainer}` };
		}

		const args: string[] = [
			"run",
			"-d",
			"--name",
			config.dockerContainer,
			"--label",
			"secdeck.managed=true",
			"--label",
			`secdeck.workspace=${ws.id}`,
			"--memory=2g",
			"--pids-limit=256",
			"--network",
			config.dockerNetwork,
			"-w",
			config.dockerWorkdir,
		];

		if (config.mountWorkspace) {
			args.push("-v", `${ws.root_dir}:${config.dockerWorkdir}`);
		}
		if (config.mountTargetSourceRo && ws.target_source_dir && fs.existsSync(ws.target_source_dir)) {
			args.push("-v", `${ws.target_source_dir}:/target-src:ro`);
		}
		args.push(config.dockerImage, "sleep", "infinity");

		const created = await execFileAsync("docker", args, 120_000);
		if (!created.ok) {
			throw new Error(created.stderr || `创建容器失败 (${config.dockerContainer})`);
		}
		return {
			ok: true,
			action: "created",
			message: `已创建并启动工作区容器 ${config.dockerContainer} (${config.dockerImage})`,
		};
	}

	async stopWorkspaceContainer(ws: WorkspaceRow): Promise<{ ok: boolean; message: string }> {
		const config = parseExecConfig(ws);
		const res = await execFileAsync("docker", ["stop", "-t", "5", config.dockerContainer], 15_000);
		if (!res.ok) {
			throw new Error(res.stderr || `停止容器失败 (${config.dockerContainer})`);
		}
		return { ok: true, message: `已停止容器 ${config.dockerContainer}` };
	}

	async removeWorkspaceContainer(ws: WorkspaceRow): Promise<{ ok: boolean; message: string }> {
		const config = parseExecConfig(ws);
		const labelCheck = await execFileAsync(
			"docker",
			["inspect", "--format", "{{index .Config.Labels \"secdeck.managed\"}}", config.dockerContainer],
			2500,
		);
		if (!labelCheck.ok) {
			throw new Error(`容器 ${config.dockerContainer} 不存在或无法访问`);
		}
		if (labelCheck.stdout.trim() !== "true") {
			throw new Error(`安全保护：仅允许删除由 SecDeck 创建并托管的容器 (${config.dockerContainer})`);
		}
		const res = await execFileAsync("docker", ["rm", "-f", config.dockerContainer], 15_000);
		if (!res.ok) {
			throw new Error(res.stderr || `删除容器失败 (${config.dockerContainer})`);
		}
		return { ok: true, message: `已删除托管容器 ${config.dockerContainer}` };
	}

	createBashOperations(ws: WorkspaceRow): BashOperations {
		const backend: ExecBackendType = ws.exec_backend || "host";
		const config = parseExecConfig(ws);

		if (backend === "host") {
			if (process.platform === "win32") {
				const gitBash = findWindowsGitBash();
				if (gitBash) {
					return {
						exec: (command, cwd, options) =>
							spawnStreamingCommand(gitBash, ["-c", command], cwd, {
								...options,
								timeout: resolveEffectiveBashTimeoutSec(options.timeout),
							}),
					};
				}
				return {
					exec: (command, cwd, options) =>
						spawnStreamingCommand(
							"powershell.exe",
							["-NoProfile", "-NonInteractive", "-Command", command],
							cwd,
							{
								...options,
								timeout: resolveEffectiveBashTimeoutSec(options.timeout),
							},
						),
				};
			}
			const localOps = createLocalBashOperations();
			return {
				exec: (command, cwd, options) =>
					localOps.exec(command, cwd, {
						...options,
						timeout: resolveEffectiveBashTimeoutSec(options.timeout),
					}),
			};
		}

		if (backend === "wsl") {
			return {
				exec: async (command, cwd, options) => {
					const rootScanBlock = detectDangerousRootScan(command, "wsl");
					if (rootScanBlock) {
						options.onData(Buffer.from(`${rootScanBlock}\n`, "utf8"));
						return { exitCode: 126 };
					}
					// Use `--exec` (execve directly) rather than `--` so wsl.exe never runs an extra outer shell
					// that prematurely expands `$?`, `\"`, or heredoc variables.
					const wslArgs = config.wslWorkdir
						? ["-d", config.wslDistro, "--exec", "bash", "-lc", `${formatLinuxCd(config.wslWorkdir)} && ${command}`]
						: ["-d", config.wslDistro, "--cd", cwd, "--exec", "bash", "-lc", command];
					return spawnStreamingCommand("wsl.exe", wslArgs, cwd, options);
				},
			};
		}

		return {
			exec: async (command, cwd, options) => {
				const dockerArgs = [
					"exec",
					"-i",
					"-w",
					config.dockerWorkdir,
					config.dockerContainer,
					"sh",
					"-c",
					"if command -v bash >/dev/null 2>&1; then exec bash -lc \"$1\"; else exec sh -c \"$1\"; fi",
					"_",
					command,
				];
				return spawnStreamingCommand("docker", dockerArgs, cwd, options);
			},
		};
	}

	createBashToolForWorkspace(
		ws: WorkspaceRow,
		opts?: { cwd?: string; tempDir?: string },
	): ToolDefinition | null {
		const cwd = opts?.cwd || ws.root_dir;
		const tempDir = opts?.tempDir || cwd;
		const operations = this.createBashOperations(ws);
		// Keep full output here so SpillPolicy (not Pi's 50KB tool truncation) bounds it and
		// preserves the complete raw text at the documented spill path.
		return defineTool({
			name: "bash",
			label: "bash",
			description:
				"Execute a bash command in the node working directory. Large results are bounded by SpillPolicy and stored in full on disk.",
			parameters: Type.Object({
				command: Type.String({ description: "Shell command to execute." }),
				timeout: Type.Optional(Type.Number({ description: "Optional timeout in seconds." })),
			}),
			async execute(_toolCallId, params, signal) {
				let output = "";
				const res = await operations.exec(params.command, cwd, {
					onData: (chunk) => {
						output += chunk.toString("utf8");
						if (output.length > 4 * 1024 * 1024) output = output.slice(-4 * 1024 * 1024);
					},
					signal,
					timeout: resolveEffectiveBashTimeoutSec(params.timeout),
					env: { ...process.env, TMPDIR: tempDir, TEMP: tempDir, TMP: tempDir },
				});
				return {
					content: [{ type: "text" as const, text: output }],
					details: { exitCode: res.exitCode, cwd, tempDir },
				};
			},
		}) as unknown as ToolDefinition;
	}

	createExtensionFactory(
		workspaceId: string,
		getWorkspace: (id: string) => WorkspaceRow | undefined,
	): ExtensionFactory {
		return (pi) => {
			pi.on("before_agent_start", (event) => {
				const ws = getWorkspace(workspaceId);
				if (!ws) return;
				const backend: ExecBackendType = ws.exec_backend || "host";
				const config = parseExecConfig(ws);
				const lines: string[] = [`<execution_backend type="${backend}">`];

				if (backend === "host") {
					const winShellHint = findWindowsGitBash()
						? `Windows 宿主机 Git Bash（原生 Windows 路径如 ${ws.root_dir.replace(/\\/g, "/")}，与 read/write/ls 路径完全一致，非 WSL /mnt/...；不要对普通短命令绕路用 bg_exec）`
						: "Windows PowerShell / Win32 Shell";
					lines.push(
						`当前命令执行后端：宿主机（${process.platform === "win32" ? winShellHint : "Local Shell"}）。工作目录：${ws.root_dir}。`,
					);
				} else if (backend === "wsl") {
					lines.push(
						`当前命令执行后端：WSL2 Linux（发行版：${config.wslDistro}）。`,
						`bash 工具已自动将命令路由到 WSL2 (${config.wslDistro}) 中运行，请直接编写原生 Linux 命令（无需再套 wsl.exe 前缀）。`,
						"网络视角提示：http_inspect 与内置浏览器运行在宿主机进程；若目标仅在 WSL2 内部网络可达，请直接在 bash 中使用 curl/Python 发包。",
						config.wslWorkdir
							? `默认工作目录：${config.wslWorkdir}。`
							: `当前工作区已自动映射为 bash 工作目录（对应宿主目录 ${ws.root_dir}）；用 write/edit 工具写临时脚本时请写到工作区内（如 .scratch/solve.py），用 bash 重定向大文件时请写到 /tmp 或 ~/pentest-workspace/output/。`,
					);
				} else {
					lines.push(
						`当前命令执行后端：Docker 隔离容器（容器：${config.dockerContainer}，工作目录：${config.dockerWorkdir}）。`,
						"bash 工具已在持久化 Linux 容器内执行，请直接运行原生 Linux 安全工具命令（若提示容器未运行，请提醒用户在 工作区设置 -> 执行后端 点击启动容器）。",
						"网络视角提示：http_inspect 与内置浏览器运行在宿主机进程；若目标仅在 Docker 容器内网可达，请直接在 bash 中使用 curl/Python 发包。",
					);
					if (config.mountTargetSourceRo && ws.target_source_dir) {
						lines.push(`目标源码已以容器内只读卷挂载于 /target-src（也可结合 source_list/source_read/source_grep 工具检索）。`);
					}
				}
				lines.push("</execution_backend>");
				return {
					systemPrompt: `${event.systemPrompt}\n\n${lines.join("\n")}`,
				};
			});
		};
	}

	async applyDockerScopeFirewall(ws: WorkspaceRow): Promise<{ ok: boolean; message: string; script: string }> {
		const config = parseExecConfig(ws);
		const scopePath = getWorkspaceScopePath(ws);
		let scope: ScopeConfig = { enabled: true, strictMode: true, allowedIPs: ["127.0.0.1"], blockedTargets: ["169.254.169.254"] };
		if (fs.existsSync(scopePath)) {
			try {
				scope = JSON.parse(fs.readFileSync(scopePath, "utf8")) as ScopeConfig;
			} catch (err) {
				console.warn("[execution-backend] invalid scope config; using safe default", err instanceof Error ? err.message : String(err));
			}
		}
		const script = generateDockerScopeFirewallScript(scope);
		if ((ws.exec_backend || "host") !== "docker") {
			return { ok: false, message: "当前工作区未启用 Docker 执行后端", script };
		}
		const res = await execFileAsync("docker", ["exec", "-u", "0", config.dockerContainer, "sh", "-c", script], 12_000);
		if (!res.ok) {
			return {
				ok: false,
				message: res.stderr || "容器需开启 NET_ADMIN 权限并安装 iptables 才能应用内核级出口防火墙",
				script,
			};
		}
		return { ok: true, message: `已对容器 ${config.dockerContainer} 应用 scope.json 内核级出口白名单`, script };
	}

	async testExecution(ws: WorkspaceRow): Promise<{
		ok: boolean;
		exitCode: number | null;
		output: string;
		durationMs: number;
	}> {
		const backend: ExecBackendType = ws.exec_backend || "host";
		const ops = this.createBashOperations(ws);
		const testCmd = backend === "host"
			? process.platform === "win32"
				? findWindowsGitBash()
					? "echo SECDECK_HOST_OK && node -v && pwd"
					: "echo SECDECK_HOST_OK; node -v; (Get-Location).Path"
				: "uname -a && pwd"
			: "uname -a && id && pwd";
		const chunks: Buffer[] = [];
		const started = Date.now();
		try {
			const res = await ops.exec(testCmd, ws.root_dir, {
				onData: (chunk) => chunks.push(chunk),
				timeout: 10,
			});
			const output = Buffer.concat(chunks).toString("utf8").trim();
			return {
				ok: res.exitCode === 0,
				exitCode: res.exitCode,
				output: output || `(exitCode=${res.exitCode})`,
				durationMs: Date.now() - started,
			};
		} catch (err) {
			const output = Buffer.concat(chunks).toString("utf8").trim();
			const errMsg = err instanceof Error ? err.message : String(err);
			return {
				ok: false,
				exitCode: null,
				output: output ? `${output}\n${errMsg}` : errMsg,
				durationMs: Date.now() - started,
			};
		}
	}
}
