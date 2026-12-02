import { spawn as spawnChild } from "node:child_process";
import * as pty from "node-pty";
import { assertExecutionCwd } from "../hanako/lib/shell/execution-cwd.js";
import { TerminalSessionManager } from "../hanako/lib/terminal/terminal-session-manager.js";
import { DATA_DIR } from "./config.js";
import type { WorkspaceRow } from "./db.js";

export type TerminalProfile = "pwsh" | "kali";

export interface TerminalHandle {
	terminalId: string;
	write: (data: string) => void;
	resize: (cols: number, rows: number) => void;
	dispose: () => void;
}

const dataListeners = new Map<string, (data: string) => void>();
const exitListeners = new Map<string, (code: number) => void>();
const resizeHandlers = new Map<string, (cols: number, rows: number) => void>();

function killWindowsProcessTree(pid: number): void {
	try {
		const proc = spawnChild("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
			windowsHide: true,
			stdio: "ignore",
		});
		proc.unref();
	} catch {
		/* ignore */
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
			const isKali = spec.command === "kali";
			const file = isKali
				? "wsl.exe"
				: process.platform === "win32"
					? "pwsh.exe"
					: "bash";
			const args = isKali
				? ["-d", "kali-linux", "--", "bash", "-l"]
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
				} catch {
					/* ignore */
				}
			});

			return {
				write: (chars: string) => proc.write(chars),
				dispose: () => {
					resizeHandlers.delete(spec.terminalId);
					try {
						dataSub.dispose();
						exitSub.dispose();
					} catch {
						/* ignore */
					}
					if (process.platform === "win32" && Number.isFinite(proc.pid) && proc.pid > 0) {
						killWindowsProcessTree(proc.pid);
					} else {
						try {
							proc.kill();
						} catch {
							/* ignore */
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
	const started = await sharedTerminalManager.start({
		sessionPath: sessionKey,
		agentId: opts.workspace.id,
		cwd: safeCwd,
		command: opts.profile,
		label: opts.profile === "kali" ? "WSL2 kali-linux" : "Windows PowerShell",
		cols: opts.cols ?? 100,
		rows: opts.rows ?? 28,
	});

	const terminalId = started.terminalId;
	dataListeners.set(terminalId, opts.onData);
	exitListeners.set(terminalId, opts.onExit);

	return {
		terminalId,
		write: (data: string) => {
			sharedTerminalManager.write({ sessionPath: sessionKey, terminalId, chars: data });
		},
		resize: (nextCols: number, nextRows: number) => {
			resizeHandlers.get(terminalId)?.(nextCols, nextRows);
		},
		dispose: () => {
			dataListeners.delete(terminalId);
			exitListeners.delete(terminalId);
			resizeHandlers.delete(terminalId);
			try {
				sharedTerminalManager.close({ sessionPath: sessionKey, terminalId });
			} catch {
				/* already exited */
			}
		},
	};
}
