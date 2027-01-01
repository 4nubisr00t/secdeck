import { ignoreExpectedError } from "./ignore-expected-error.js";
import { spawn as spawnChild } from "node:child_process";
import * as pty from "node-pty";
import { assertExecutionCwd } from "../hanako/lib/shell/execution-cwd.js";
import { TerminalSessionManager } from "../hanako/lib/terminal/terminal-session-manager.js";
import { DATA_DIR } from "./config.js";
import { type WorkspaceRow } from "./db.js";
import { parseExecConfig } from "./execution-backend.js";

export type TerminalProfile = "pwsh" | "kali" | "docker";

export interface TerminalHandle {
	terminalId: string;
	write: (data: string) => void;
	resize: (cols: number, rows: number) => void;
	dispose: () => void;
}

const dataListeners = new Map<string, (data: string) => void>();
const exitListeners = new Map<string, (code: number) => void>();
const resizeHandlers = new Map<string, (cols: number, rows: number) => void>();
const activeHandles = new Set<TerminalHandle>();

function killWindowsProcessTree(pid: number): void {
	try {
		const proc = spawnChild("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
			windowsHide: true,
			stdio: "ignore",
		});
		proc.unref();
	} catch (err) {
		ignoreExpectedError("terminal-manager: best-effort helper launch", err);
	}
}

const sharedTerminalManager = new TerminalSessionManager({
	hanakoHome: DATA_DIR,
	createBackend: () => ({
		spawn(spec: {
			terminalId: string;
			command?: string;
			cwd: string;
			cols?: number;
			rows?: number;
			env?: Record<string, string>;
			onData: (data: string) => void;
			onExit: (ev: { exitCode: number; signal?: number }) => void;
		}) {
			const rawCmd = spec.command || "pwsh";
			const isDocker = rawCmd.startsWith("docker:");
			const isKali = rawCmd === "kali" || rawCmd.startsWith("kali:");
			let dockerContainer = "secdeck-default";
			let dockerWorkdir = "/workspace";
			let wslDistro = "kali-linux";
			if (isDocker) {
				const parts = rawCmd.split(":");
				dockerContainer = parts[1] || dockerContainer;
				dockerWorkdir = parts.slice(2).join(":") || dockerWorkdir;
			} else if (isKali && rawCmd.includes(":")) {
				wslDistro = rawCmd.slice("kali:".length) || wslDistro;
			}
			const file = isDocker
				? "docker"
				: isKali
					? "wsl.exe"
					: process.platform === "win32"
						? "pwsh.exe"
						: "bash";
			const args = isDocker
				? [
						"exec",
						"-it",
						"-w",
						dockerWorkdir,
						dockerContainer,
						"sh",
						"-c",
						"if command -v bash >/dev/null 2>&1; then exec bash -l; else exec sh; fi",
					]
				: isKali
					? ["-d", wslDistro, "--", "bash", "-l"]
					: process.platform === "win32"
						? ["-NoLogo"]
						: [];

			const proc = pty.spawn(file, args, {
				name: "xterm-256color",
				cols: Math.max(20, Math.min(spec.cols ?? 100, 400)),
				rows: Math.max(8, Math.min(spec.rows ?? 28, 120)),
				cwd: spec.cwd,
				env: (spec.env || process.env) as Record<string, string>,
			});

			const dataSub = proc.onData((data) => {
				spec.onData(data);
				dataListeners.get(spec.terminalId)?.(data);
			});
			const exitSub = proc.onExit((ev) => {
				spec.onExit({ exitCode: ev.exitCode, signal: ev.signal });
				exitListeners.get(spec.terminalId)?.(ev.exitCode);
			});
			resizeHandlers.set(spec.terminalId, (cols: number, rows: number) => {
				try {
					proc.resize(Math.max(20, cols), Math.max(8, rows));
				} catch (err) {
					ignoreExpectedError("terminal-manager: resize on exited terminal", err);
				}
			});

			return {
				write: (chars: string) => proc.write(chars),
				dispose: () => {
					resizeHandlers.delete(spec.terminalId);
					try {
						dataSub.dispose();
						exitSub.dispose();
					} catch (err) {
						ignoreExpectedError("terminal-manager: dispose listeners on exited terminal", err);
					}
					if (process.platform === "win32" && Number.isFinite(proc.pid) && proc.pid > 0) {
						killWindowsProcessTree(proc.pid);
					} else {
						try {
							proc.kill();
						} catch (err) {
							ignoreExpectedError("terminal-manager: kill already-exited terminal", err);
						}
					}
				},
			};
		},
	}),
});

export async function spawnWorkspaceTerminal(opts: {
	workspace: WorkspaceRow;
	profile: TerminalProfile;
	cols?: number;
	rows?: number;
	onData: (data: string) => void;
	onExit: (code: number) => void;
}): Promise<TerminalHandle> {
	const safeCwd = assertExecutionCwd(opts.workspace.root_dir);
	const sessionKey = `ws:${opts.workspace.id}`;
	const execCfg = parseExecConfig(opts.workspace);
	const encodedCommand =
		opts.profile === "docker"
			? `docker:${execCfg.dockerContainer}:${execCfg.dockerWorkdir}`
			: opts.profile === "kali"
				? `kali:${execCfg.wslDistro}`
				: "pwsh";
	const started = await sharedTerminalManager.start({
		sessionPath: sessionKey,
		agentId: opts.workspace.id,
		cwd: safeCwd,
		command: encodedCommand,
		label:
			opts.profile === "docker"
				? "Docker 容器终端"
				: opts.profile === "kali"
					? "WSL2 Linux"
					: "Windows PowerShell",
		cols: opts.cols ?? 100,
		rows: opts.rows ?? 28,
	});

	const terminalId = started.terminalId;
	dataListeners.set(terminalId, opts.onData);

	const handle: TerminalHandle = {
		terminalId,
		write: (data: string) => {
			sharedTerminalManager.write({ sessionPath: sessionKey, terminalId, chars: data });
		},
		resize: (nextCols: number, nextRows: number) => {
			resizeHandlers.get(terminalId)?.(nextCols, nextRows);
		},
		dispose: () => {
			activeHandles.delete(handle);
			dataListeners.delete(terminalId);
			exitListeners.delete(terminalId);
			resizeHandlers.delete(terminalId);
			try {
				sharedTerminalManager.close({ sessionPath: sessionKey, terminalId });
			} catch (err) {
				ignoreExpectedError("terminal-manager: close already-exited terminal", err);
			}
		},
	};

	exitListeners.set(terminalId, (code: number) => {
		activeHandles.delete(handle);
		dataListeners.delete(terminalId);
		exitListeners.delete(terminalId);
		resizeHandlers.delete(terminalId);
		opts.onExit(code);
	});

	activeHandles.add(handle);
	return handle;
}

export function disposeAllWorkspaceTerminals(): void {
	for (const handle of Array.from(activeHandles)) {
		try {
			handle.dispose();
		} catch (err) {
			ignoreExpectedError("terminal-manager: dispose terminal handles on shutdown", err);
		}
	}
	activeHandles.clear();
}
