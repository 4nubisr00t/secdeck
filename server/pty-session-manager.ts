import { ignoreExpectedError } from "./ignore-expected-error.js";
import { type ChildProcess, spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import type { ExecBackendType, WorkspaceRow } from "./db.js";
import { detectDangerousRootScan, parseExecConfig } from "./execution-backend.js";
import { spillLargeToolOutput } from "./runtime/tool-output-spill.js";

export type PtySessionStatus = "running" | "exited" | "stopped" | "failed";

export interface PtySessionSummary {
	id: string;
	workspaceId: string;
	sessionId: string;
	label: string;
	command: string;
	backend: ExecBackendType;
	pid: number | null;
	status: PtySessionStatus;
	exitCode: number | null;
	logPath: string;
	startedAt: number;
	lastActivityAt: number;
	endedAt: number | null;
	bytesCaptured: number;
}

interface ActivePtySession {
	summary: PtySessionSummary;
	wsRootDir: string;
	child: ChildProcess | null;
	buffer: string;
	readCursor: number;
	logStream: fs.WriteStream | null;
	stoppedByUser: boolean;
	waiters: Set<() => void>;
}

const MAX_ACTIVE_PTY_PER_SESSION = 6;
const MAX_BUFFER_CHARS = 128_000;
const IDLE_REAP_MS = 20 * 60 * 1000;
const SPILL_DELTA_THRESHOLD_CHARS = 12_000;
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

function stripAnsi(raw: string): string {
	return raw.replace(ANSI_ESCAPE_RE, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function formatLinuxCd(dir: string): string {
	return `cd '${dir.replace(/'/g, "'\\''")}'`;
}

function killProcessTree(pid: number): void {
	if (!pid || pid <= 0) return;
	if (process.platform === "win32") {
		try {
			const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
				windowsHide: true,
				stdio: "ignore",
			});
			killer.unref();
		} catch {
			try {
				process.kill(pid, "SIGKILL");
			} catch (err) {
				ignoreExpectedError("pty: SIGKILL fallback for already-exited process", err);
			}
		}
		return;
	}
	try {
		process.kill(-pid, "SIGTERM");
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch (err) {
			ignoreExpectedError("pty: SIGKILL fallback for already-exited process", err);
		}
	}
}

/**
 * Wraps a POSIX interactive command inside a lightweight Python PTY bridge when python3 is present
 * (falling back to `stdbuf -i0 -o0 -e0` / direct `sh -c`) so interactive debuggers (`gdb`, `lldb`,
 * `pdb`, `jdb`, `r2`, `nc`) see a real TTY and flush prompts immediately without buffering deadlocks.
 */
function buildPosixInteractiveWrapper(command: string): string {
	const pyBridge = [
		"import os,pty,select,sys,signal",
		"pid,fd=pty.fork()",
		"if pid==0: os.execvp('sh',['sh','-lc',sys.argv[1]])",
		"def _h(s,f): os.kill(pid,signal.SIGTERM)",
		"signal.signal(signal.SIGTERM,_h)",
		"try:",
		" while True:",
		"  r,_,_=select.select([fd,0],[],[],0.1)",
		"  if fd in r:",
		"   try: d=os.read(fd,4096)",
		"   except OSError: break",
		"   if not d: break",
		"   os.write(1,d)",
		"  if 0 in r:",
		"   d=os.read(0,4096)",
		"   if not d: break",
		"   os.write(fd,d)",
		"except Exception: pass",
		"_,st=os.waitpid(pid,0)",
		"sys.exit(os.waitstatus_to_exitcode(st) if hasattr(os,'waitstatus_to_exitcode') else (st>>8))",
	].join("\n");
	const b64Py = Buffer.from(pyBridge, "utf8").toString("base64");
	const b64Cmd = Buffer.from(command, "utf8").toString("base64");
	return `if command -v python3 >/dev/null 2>&1; then exec python3 -u -c "$(printf '%s' '${b64Py}' | base64 -d)" "$(printf '%s' '${b64Cmd}' | base64 -d)"; elif command -v stdbuf >/dev/null 2>&1; then exec stdbuf -i0 -o0 -e0 sh -lc "$(printf '%s' '${b64Cmd}' | base64 -d)"; else exec sh -lc "$(printf '%s' '${b64Cmd}' | base64 -d)"; fi`;
}

/**
 * Native cross-backend (Host / WSL2 / Docker) persistent interactive terminal session pool (M3).
 * Keeps stateful CLI tools (`gdb`, `lldb`, `python -i`, `pdb`, `jdb`, `r2`, `nc`, interactive shells)
 * alive across turns with incremental delta output, optional expectRegex waits, and automatic idle reaping.
 */
export class PtySessionManager {
	private readonly sessions = new Map<string, ActivePtySession>();
	private readonly reapInterval: ReturnType<typeof setInterval>;

	constructor() {
		this.reapInterval = setInterval(() => this.reapIdleSessions(), 60_000);
		if (typeof this.reapInterval.unref === "function") {
			this.reapInterval.unref();
		}
	}

	private reapIdleSessions(): void {
		const now = Date.now();
		for (const item of this.sessions.values()) {
			if (item.summary.status === "running" && now - item.summary.lastActivityAt > IDLE_REAP_MS) {
				this.stopSession(item.summary.id);
			}
		}
	}

	private notifyWaiters(item: ActivePtySession): void {
		for (const fn of item.waiters) {
			try {
				fn();
			} catch (err) {
				console.warn("[pty-session-manager] pty waiter callback threw", err instanceof Error ? err.message : String(err));
			}
		}
	}

	private appendChunk(item: ActivePtySession, chunk: Buffer | string): void {
		const raw = typeof chunk === "string" ? chunk : chunk.toString("utf8");
		const text = stripAnsi(raw);
		if (!text) return;
		item.summary.bytesCaptured += Buffer.byteLength(text, "utf8");
		item.summary.lastActivityAt = Date.now();
		item.logStream?.write(text);
		item.buffer += text;
		if (item.buffer.length > MAX_BUFFER_CHARS) {
			const trimCount = item.buffer.length - MAX_BUFFER_CHARS;
			item.buffer = item.buffer.slice(trimCount);
			item.readCursor = Math.max(0, item.readCursor - trimCount);
		}
		this.notifyWaiters(item);
	}

	private waitForOutput(
		item: ActivePtySession,
		startCursor: number,
		opts: { waitMs: number; expectRegex?: RegExp | null; settleMs?: number },
	): Promise<{ matchedExpect: boolean; timedOut: boolean }> {
		const deadline = Date.now() + opts.waitMs;
		const settleMs = Math.min(opts.settleMs ?? 220, opts.waitMs);

		return new Promise((resolve) => {
			let settled = false;
			let settleTimer: ReturnType<typeof setTimeout> | null = null;
			let hardTimer: ReturnType<typeof setTimeout> | null = null;

			const finish = (matchedExpect: boolean, timedOut: boolean) => {
				if (settled) return;
				settled = true;
				if (settleTimer) clearTimeout(settleTimer);
				if (hardTimer) clearTimeout(hardTimer);
				item.waiters.delete(check);
				resolve({ matchedExpect, timedOut });
			};

			const check = () => {
				if (settled) return;
				const delta = item.buffer.slice(startCursor);
				if (opts.expectRegex && opts.expectRegex.test(delta)) {
					finish(true, false);
					return;
				}
				if (item.summary.status !== "running") {
					finish(Boolean(opts.expectRegex && opts.expectRegex.test(delta)), false);
					return;
				}
				// When no explicit expectRegex is waiting, return shortly after output settles
				if (!opts.expectRegex && delta.length > 0) {
					if (settleTimer) clearTimeout(settleTimer);
					settleTimer = setTimeout(() => finish(false, false), settleMs);
				}
			};

			item.waiters.add(check);
			hardTimer = setTimeout(() => {
				const delta = item.buffer.slice(startCursor);
				finish(Boolean(opts.expectRegex && opts.expectRegex.test(delta)), true);
			}, Math.max(20, deadline - Date.now()));
			check();
		});
	}

	private drainDelta(item: ActivePtySession, maxChars = 16_000): { text: string; spilledPath: string | null } {
		const rawDelta = item.buffer.slice(item.readCursor);
		item.readCursor = item.buffer.length;
		if (!rawDelta) return { text: "", spilledPath: null };
		if (rawDelta.length > Math.min(SPILL_DELTA_THRESHOLD_CHARS, maxChars)) {
			const spilled = spillLargeToolOutput({
				text: rawDelta,
				toolName: `pty_${item.summary.id}`,
				workspaceRootDir: item.wsRootDir,
			});
			if (spilled.spilled) {
				return { text: spilled.text, spilledPath: spilled.filePath ?? null };
			}
		}
		if (rawDelta.length > maxChars) {
			return { text: `...[truncated ${rawDelta.length - maxChars} chars]\n${rawDelta.slice(-maxChars)}`, spilledPath: null };
		}
		return { text: rawDelta, spilledPath: null };
	}

	async startSession(opts: {
		ws: WorkspaceRow;
		sessionId: string;
		command: string;
		label?: string;
		waitMs?: number;
	}): Promise<{ summary: PtySessionSummary; initialOutput: string; spilledPath: string | null }> {
		const liveCount = Array.from(this.sessions.values()).filter(
			(s) => s.summary.sessionId === opts.sessionId && s.summary.status === "running",
		).length;
		if (liveCount >= MAX_ACTIVE_PTY_PER_SESSION) {
			throw new Error(`当前会话活跃交互终端已达上限 (${MAX_ACTIVE_PTY_PER_SESSION})，请先用 pty_stop 释放旧会话。`);
		}

		const backend: ExecBackendType = opts.ws.exec_backend || "host";
		const rootScanBlock = detectDangerousRootScan(opts.command, backend);
		if (rootScanBlock) {
			throw new Error(rootScanBlock);
		}

		const id = `pty_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
		const logsDir = path.join(opts.ws.root_dir, ".scratch", "pty_sessions");
		fs.mkdirSync(logsDir, { recursive: true });
		const logPath = path.join(logsDir, `${id}.log`);
		fs.writeFileSync(logPath, "", { flag: "a" });
		const logStream = fs.createWriteStream(logPath, { flags: "a" });

		const config = parseExecConfig(opts.ws);
		let child: ChildProcess;
		if (backend === "wsl") {
			const wrapped = buildPosixInteractiveWrapper(opts.command);
			const fullCmd = config.wslWorkdir ? `${formatLinuxCd(config.wslWorkdir)} && ${wrapped}` : wrapped;
			const wslArgs = config.wslWorkdir
				? ["-d", config.wslDistro, "--exec", "sh", "-lc", fullCmd]
				: ["-d", config.wslDistro, "--cd", opts.ws.root_dir, "--exec", "sh", "-lc", fullCmd];
			child = spawn("wsl.exe", wslArgs, {
				cwd: opts.ws.root_dir,
				windowsHide: true,
				stdio: ["pipe", "pipe", "pipe"],
			});
		} else if (backend === "docker") {
			const wrapped = buildPosixInteractiveWrapper(opts.command);
			child = spawn(
				"docker",
				["exec", "-i", "-w", config.dockerWorkdir, config.dockerContainer, "sh", "-c", wrapped],
				{
					cwd: opts.ws.root_dir,
					windowsHide: true,
					detached: process.platform !== "win32",
					stdio: ["pipe", "pipe", "pipe"],
				},
			);
		} else if (process.platform === "win32") {
			child = spawn(opts.command, [], {
				cwd: opts.ws.root_dir,
				shell: true,
				windowsHide: true,
				env: {
					...process.env,
					PYTHONUNBUFFERED: "1",
					FORCE_COLOR: "0",
					NO_COLOR: "1",
				},
				stdio: ["pipe", "pipe", "pipe"],
			});
		} else {
			const wrapped = buildPosixInteractiveWrapper(opts.command);
			child = spawn("sh", ["-lc", wrapped], {
				cwd: opts.ws.root_dir,
				detached: true,
				env: {
					...process.env,
					PYTHONUNBUFFERED: "1",
					TERM: "dumb",
				},
				stdio: ["pipe", "pipe", "pipe"],
			});
		}

		const now = Date.now();
		const summary: PtySessionSummary = {
			id,
			workspaceId: opts.ws.id,
			sessionId: opts.sessionId,
			label: opts.label?.trim() || opts.command.trim().slice(0, 48),
			command: opts.command,
			backend,
			pid: child.pid ?? null,
			status: "running",
			exitCode: null,
			logPath,
			startedAt: now,
			lastActivityAt: now,
			endedAt: null,
			bytesCaptured: 0,
		};

		const item: ActivePtySession = {
			summary,
			wsRootDir: opts.ws.root_dir,
			child,
			buffer: "",
			readCursor: 0,
			logStream,
			stoppedByUser: false,
			waiters: new Set(),
		};
		this.sessions.set(id, item);

		child.stdout?.on("data", (d: Buffer) => this.appendChunk(item, d));
		child.stderr?.on("data", (d: Buffer) => this.appendChunk(item, d));
		child.on("error", (err) => {
			this.appendChunk(item, `\n[pty_error] ${err.message}\n`);
			item.summary.status = "failed";
			item.summary.endedAt = Date.now();
			item.child = null;
			item.logStream?.end();
			this.notifyWaiters(item);
		});
		child.on("close", (code) => {
			item.summary.exitCode = typeof code === "number" ? code : null;
			item.summary.endedAt = Date.now();
			if (item.stoppedByUser) item.summary.status = "stopped";
			else if (item.summary.status === "running") item.summary.status = "exited";
			item.child = null;
			item.logStream?.end();
			this.notifyWaiters(item);
		});

		const waitMs = Math.max(50, Math.min(5000, Math.floor(opts.waitMs ?? 600)));
		await this.waitForOutput(item, 0, { waitMs, settleMs: 180 });
		const drained = this.drainDelta(item);
		return {
			summary: { ...item.summary },
			initialOutput: drained.text,
			spilledPath: drained.spilledPath,
		};
	}

	async sendInput(opts: {
		ptyId: string;
		input?: string;
		pressEnter?: boolean;
		ctrl?: "c" | "d" | "z" | string;
		waitMs?: number;
		expectRegex?: string;
	}): Promise<{
		ok: boolean;
		summary: PtySessionSummary | null;
		delta: string;
		matchedExpect: boolean;
		spilledPath: string | null;
		error?: string;
	}> {
		const item = this.sessions.get(opts.ptyId.trim());
		if (!item) {
			return {
				ok: false,
				summary: null,
				delta: "",
				matchedExpect: false,
				spilledPath: null,
				error: `PTY session not found: ${opts.ptyId}`,
			};
		}
		if (item.summary.status !== "running" || !item.child?.stdin?.writable) {
			const drained = this.drainDelta(item);
			return {
				ok: false,
				summary: { ...item.summary },
				delta: drained.text,
				matchedExpect: false,
				spilledPath: drained.spilledPath,
				error: `PTY session ${opts.ptyId} is not running (status=${item.summary.status}, exitCode=${item.summary.exitCode}).`,
			};
		}

		let compiledExpect: RegExp | null = null;
		if (opts.expectRegex?.trim()) {
			try {
				compiledExpect = new RegExp(opts.expectRegex.trim(), "m");
			} catch (err) {
				return {
					ok: false,
					summary: { ...item.summary },
					delta: "",
					matchedExpect: false,
					spilledPath: null,
					error: `Invalid expectRegex: ${err instanceof Error ? err.message : String(err)}`,
				};
			}
		}

		// Sync cursor before sending so delta only captures new output triggered by this send
		const startCursor = item.buffer.length;
		item.readCursor = startCursor;

		let payload = "";
		const ctrlKey = (opts.ctrl || "").trim().toLowerCase();
		if (ctrlKey === "c") payload = "\x03";
		else if (ctrlKey === "d") payload = "\x04";
		else if (ctrlKey === "z") payload = "\x1a";
		else {
			const rawInput = opts.input ?? "";
			payload = opts.pressEnter === false ? rawInput : `${rawInput}\n`;
		}

		item.summary.lastActivityAt = Date.now();
		item.child.stdin.write(payload);

		const waitMs = Math.max(50, Math.min(30_000, Math.floor(opts.waitMs ?? 1200)));
		const waitRes = await this.waitForOutput(item, startCursor, {
			waitMs,
			expectRegex: compiledExpect,
			settleMs: 220,
		});
		const drained = this.drainDelta(item);
		return {
			ok: true,
			summary: { ...item.summary },
			delta: drained.text,
			matchedExpect: waitRes.matchedExpect,
			spilledPath: drained.spilledPath,
		};
	}

	readDelta(ptyId: string, maxChars = 16_000): {
		ok: boolean;
		summary: PtySessionSummary | null;
		delta: string;
		spilledPath: string | null;
		error?: string;
	} {
		const item = this.sessions.get(ptyId.trim());
		if (!item) {
			return {
				ok: false,
				summary: null,
				delta: "",
				spilledPath: null,
				error: `PTY session not found: ${ptyId}`,
			};
		}
		const drained = this.drainDelta(item, maxChars);
		return {
			ok: true,
			summary: { ...item.summary },
			delta: drained.text,
			spilledPath: drained.spilledPath,
		};
	}

	listSessions(sessionId: string): PtySessionSummary[] {
		const out: PtySessionSummary[] = [];
		for (const item of this.sessions.values()) {
			if (item.summary.sessionId === sessionId) {
				out.push({ ...item.summary });
			}
		}
		return out.sort((a, b) => b.startedAt - a.startedAt);
	}

	stopSession(ptyId: string): { ok: boolean; summary: PtySessionSummary | null } {
		const item = this.sessions.get(ptyId.trim());
		if (!item) return { ok: false, summary: null };
		item.stoppedByUser = true;
		if (item.child?.pid) {
			killProcessTree(item.child.pid);
		} else if (item.child) {
			try {
				item.child.kill("SIGKILL");
			} catch (err) {
				ignoreExpectedError("pty: kill child during cleanup", err);
			}
		}
		if (item.summary.status === "running") {
			item.summary.status = "stopped";
			item.summary.endedAt = Date.now();
		}
		item.child = null;
		item.logStream?.end();
		this.notifyWaiters(item);
		return { ok: true, summary: { ...item.summary } };
	}

	disposeSession(sessionId: string): void {
		for (const [id, item] of this.sessions.entries()) {
			if (item.summary.sessionId !== sessionId) continue;
			if (item.summary.status === "running") {
				this.stopSession(id);
			}
			this.sessions.delete(id);
		}
	}

	shutdown(): void {
		clearInterval(this.reapInterval);
		for (const id of Array.from(this.sessions.keys())) {
			this.stopSession(id);
		}
		this.sessions.clear();
	}

	createTools(ws: WorkspaceRow, sessionId: string): ToolDefinition[] {
		const self = this;

		const startTool = defineTool({
			name: "pty_start",
			label: "Start Stateful PTY Session",
			description:
				"启动持久化有状态交互终端会话（跨 Host/WSL/Docker，支持 lldb/gdb/python -i/pdb/jdb/r2/nc/交互式 shell）。跨轮次保持进程与状态不丢失，比无状态 bash 更适合交互式动态调试与远程交互；不再使用时请调用 pty_stop 释放。",
			parameters: Type.Object({
				command: Type.String({
					description: "Interactive command to launch (e.g. 'python3 -u -i', 'lldb ./chall', 'jdb -attach 5005', 'nc 127.0.0.1 9999').",
				}),
				label: Type.Optional(Type.String({ description: "Short label for this interactive session." })),
				waitMs: Type.Optional(
					Type.Number({ description: "Initial ms to wait for startup banner/prompt (default 600, max 5000)." }),
				),
			}),
			async execute(_id, params) {
				try {
					const res = await self.startSession({
						ws,
						sessionId,
						command: params.command,
						label: params.label,
						waitMs: params.waitMs,
					});
					const text = [
						`Started PTY session \`${res.summary.id}\` (backend=${res.summary.backend}, pid=${res.summary.pid ?? "-"}, status=${res.summary.status})`,
						`Log: ${res.summary.logPath}`,
						res.initialOutput ? `\n--- Initial Output ---\n${res.initialOutput}` : "(暂无初始输出)",
					].join("\n");
					return {
						content: [{ type: "text" as const, text }],
						details: {
							ok: true,
							ptyId: res.summary.id,
							status: res.summary.status,
							error: "",
						},
					};
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					return {
						content: [{ type: "text" as const, text: `Failed to start PTY session: ${msg}` }],
						details: { ok: false, ptyId: "", status: "failed", error: msg },
						isError: true,
					};
				}
			},
		});

		const sendTool = defineTool({
			name: "pty_send",
			label: "Send Input to PTY Session",
			description:
				"向已启动的有状态 pty_session 发送命令或控制键（如 ctrl='c'），并只返回本次触发的增量输出（支持 expectRegex 等待特定提示符/断点命中）。",
			parameters: Type.Object({
				ptyId: Type.String({ description: "PTY session ID returned by pty_start." }),
				input: Type.Optional(Type.String({ description: "Text/command to write to stdin." })),
				pressEnter: Type.Optional(Type.Boolean({ description: "Append newline (default true)." })),
				ctrl: Type.Optional(Type.String({ description: "Optional control key: 'c' (Ctrl-C), 'd' (EOF), or 'z'." })),
				waitMs: Type.Optional(Type.Number({ description: "Max ms to wait for output (default 1200, max 30000)." })),
				expectRegex: Type.Optional(
					Type.String({ description: "Optional JS regex to stop waiting early as soon as matched (e.g. '\\(lldb\\)|>>>|flag\\{')." }),
				),
			}),
			async execute(_id, params) {
				const res = await self.sendInput({
					ptyId: params.ptyId,
					input: params.input,
					pressEnter: params.pressEnter,
					ctrl: params.ctrl,
					waitMs: params.waitMs,
					expectRegex: params.expectRegex,
				});
				if (!res.ok) {
					return {
						content: [
							{
								type: "text" as const,
								text: `${res.error || "pty_send failed"}${res.delta ? `\n\n--- Trailing Output ---\n${res.delta}` : ""}`,
							},
						],
						details: {
							ok: false,
							ptyId: params.ptyId,
							status: res.summary?.status ?? "missing",
							matchedExpect: false,
						},
						isError: true,
					};
				}
				const header = `[pty ${params.ptyId} | status=${res.summary?.status ?? "unknown"}${params.expectRegex ? ` | expectMatched=${res.matchedExpect}` : ""}]`;
				return {
					content: [{ type: "text" as const, text: `${header}\n${res.delta || "(无新增输出)"}` }],
					details: {
						ok: true,
						ptyId: params.ptyId,
						status: res.summary?.status ?? "running",
						matchedExpect: res.matchedExpect,
					},
				};
			},
		});

		const readTool = defineTool({
			name: "pty_read",
			label: "Read Incremental PTY Output",
			description: "读取指定 pty_session 尚未消费的新增输出，不向进程发送输入。",
			parameters: Type.Object({
				ptyId: Type.String({ description: "PTY session ID." }),
				maxChars: Type.Optional(Type.Number({ description: "Optional max chars to return (default 16000)." })),
			}),
			async execute(_id, params) {
				const res = self.readDelta(params.ptyId, params.maxChars);
				if (!res.ok) {
					return {
						content: [{ type: "text" as const, text: res.error || "PTY session not found." }],
						details: { ok: false, ptyId: params.ptyId, status: "missing" },
						isError: true,
					};
				}
				return {
					content: [
						{
							type: "text" as const,
							text: `[pty ${params.ptyId} | status=${res.summary?.status ?? "unknown"}]\n${res.delta || "(暂无未读输出)"}`,
						},
					],
					details: { ok: true, ptyId: params.ptyId, status: res.summary?.status ?? "running" },
				};
			},
		});

		const listTool = defineTool({
			name: "pty_list",
			label: "List PTY Sessions",
			description: "列出当前会话中所有持久化交互终端（pty_session）。",
			parameters: Type.Object({}),
			async execute() {
				const items = self.listSessions(sessionId);
				if (items.length === 0) {
					return {
						content: [{ type: "text" as const, text: "当前会话暂无 pty_session。" }],
						details: { count: 0 },
					};
				}
				const now = Date.now();
				const lines = items.map((s) => {
					const idleSec = Math.max(0, Math.round((now - s.lastActivityAt) / 1000));
					return `${s.id} | ${s.status} | backend=${s.backend} | pid=${s.pid ?? "-"} | idle=${idleSec}s | ${s.label}`;
				});
				return {
					content: [{ type: "text" as const, text: lines.join("\n") }],
					details: { count: items.length },
				};
			},
		});

		const stopTool = defineTool({
			name: "pty_stop",
			label: "Stop PTY Session",
			description: "终止并清理指定持久化交互终端进程树。",
			parameters: Type.Object({
				ptyId: Type.String({ description: "PTY session ID to terminate." }),
			}),
			async execute(_id, params) {
				const res = self.stopSession(params.ptyId);
				if (!res.ok) {
					return {
						content: [{ type: "text" as const, text: `PTY session "${params.ptyId}" not found.` }],
						details: { ok: false, ptyId: params.ptyId },
						isError: true,
					};
				}
				return {
					content: [{ type: "text" as const, text: `Stopped PTY session ${params.ptyId} (${res.summary?.label || ""}).` }],
					details: { ok: true, ptyId: params.ptyId },
				};
			},
		});

		return [
			startTool as unknown as ToolDefinition,
			sendTool as unknown as ToolDefinition,
			readTool as unknown as ToolDefinition,
			listTool as unknown as ToolDefinition,
			stopTool as unknown as ToolDefinition,
		];
	}
}
