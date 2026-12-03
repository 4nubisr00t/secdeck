import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import {
	type BashOperations,
	type ExtensionFactory,
	type ToolDefinition,
	createBashToolDefinition,
	createLocalBashOperations,
} from "@mariozechner/pi-coding-agent";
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
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null }> {
	return new Promise((resolve) => {
		execFile(
			file,
			args,
			{ timeout: timeoutMs, windowsHide: true, encoding: "buffer", maxBuffer: 512 * 1024 },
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

function killWindowsProcessTree(pid: number): void {
	try {
		const proc = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
			windowsHide: true,
			stdio: "ignore",
		});
		proc.unref();
	} catch {
		/* ignore */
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
		} catch {
			/* ignore malformed config json */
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
					} catch {
						/* ignore */
					}
				}
			}
		};

		if (options.timeout !== undefined && options.timeout > 0) {
			timeoutHandle = setTimeout(() => {
				timedOut = true;
				killChild();
			}, options.timeout * 1000);
		}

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
				reject(new Error(`timeout:${options.timeout}`));
				return;
			}
			resolve({ exitCode: code });
		});
	});
}

export { generateDockerScopeFirewallScript } from "./scope-firewall.js";

export class ExecutionBackendManager {
	async probeEnvironment(): Promise<ExecutionEnvProbe> {
		const [wslRes, dockerVerRes, dockerPsRes] = await Promise.all([
			process.platform === "win32"
				? execFileAsync("wsl.exe", ["-l", "-q"], 1500)
				: Promise.resolve({ ok: false, stdout: "", stderr: "", code: null }),
			execFileAsync("docker", ["--version"], 1500),
			execFileAsync(
				"docker",
				["ps", "-a", "--format", "{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.State}}\t{{.Label \"secdeck.managed\"}}"],
				2000,
			),
		]);

		const allDistros = wslRes.ok
			? wslRes.stdout
					.split(/\r?\n/)
					.map((s) => s.trim())
					.filter(Boolean)
			: [];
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
			wslAvailable: process.platform === "win32" && wslRes.ok && wslDistros.length > 0,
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
			return {
				backend,
				config,
				ready: true,
				summary: process.platform === "win32" ? "宿主机 PowerShell 就绪" : "宿主机 Shell 就绪",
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
			return createLocalBashOperations();
		}

		if (backend === "wsl") {
			return {
				exec: async (command, cwd, options) => {
					const wslArgs = config.wslWorkdir
						? ["-d", config.wslDistro, "--", "bash", "-lc", `${formatLinuxCd(config.wslWorkdir)} && ${command}`]
						: ["-d", config.wslDistro, "--cd", cwd, "--", "bash", "-lc", command];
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

	createBashToolForWorkspace(ws: WorkspaceRow): ToolDefinition | null {
		const backend: ExecBackendType = ws.exec_backend || "host";
		if (backend === "host") return null;
		return createBashToolDefinition(ws.root_dir, {
			operations: this.createBashOperations(ws),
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
					lines.push(
						`当前命令执行后端：宿主机（${process.platform === "win32" ? "Windows PowerShell / Win32 Shell" : "Local Shell"}）。工作目录：${ws.root_dir}。`,
					);
				} else if (backend === "wsl") {
					lines.push(
						`当前命令执行后端：WSL2 Linux（发行版：${config.wslDistro}）。`,
						`bash 工具已自动将命令路由到 WSL2 (${config.wslDistro}) 中运行，请直接编写原生 Linux 命令（无需再套 wsl.exe 前缀）。`,
						"网络视角提示：http_inspect 与内置浏览器运行在宿主机进程；若目标仅在 WSL2 内部网络可达，请直接在 bash 中使用 curl/Python 发包。",
						config.wslWorkdir
							? `默认工作目录：${config.wslWorkdir}。`
							: `当前工作区已自动映射为命令工作目录（扫描产物建议写至 ~/pentest-workspace/output/）。`,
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
			} catch {
				/* use safe default */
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
				? "echo SECDECK_HOST_OK && node -v && cd"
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
