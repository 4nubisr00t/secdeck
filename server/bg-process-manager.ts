import { ignoreExpectedError } from "./ignore-expected-error.js";
import { type ChildProcess, spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import type { ExecBackendType, WorkspaceRow } from "./db.js";
import type { DeferredResultCoordinator } from "./deferred-coordinator.js";
import { detectDangerousRootScan, parseExecConfig } from "./execution-backend.js";

export type BgJobStatus = "running" | "exited" | "failed" | "stopped" | "timed_out";

export interface BgJobSummary {
	id: string;
	workspaceId: string;
	sessionId: string;
	label: string;
	command: string;
	backend: ExecBackendType;
	pid: number | null;
	logPath: string;
	status: BgJobStatus;
	exitCode: number | null;
	startedAt: number;
	endedAt: number | null;
	bytesCaptured: number;
	notifyOnExit: boolean;
	matchRegex: string | null;
	matchTriggered: boolean;
}

interface ActiveBgJob {
	summary: BgJobSummary;
	child: ChildProcess | null;
	tailBuffer: string;
	logStream: fs.WriteStream | null;
	compiledRegex: RegExp | null;
	timeoutHandle: ReturnType<typeof setTimeout> | null;
	stoppedByUser: boolean;
	emit?: (event: unknown) => void;
}

const MAX_ACTIVE_JOBS_PER_SESSION = 8;
const MAX_TAIL_BUFFER_CHARS = 48_000;
/** Default 0 = unlimited wall-clock duration for long-running SRC/competition daemons (opt-in cap via maxDurationSec). */
const DEFAULT_MAX_DURATION_SEC = 0;
const HARD_MAX_DURATION_SEC = 7 * 24 * 3600;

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
				ignoreExpectedError("bg-process: SIGKILL fallback for already-exited job", err);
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
			ignoreExpectedError("bg-process: SIGKILL fallback for already-exited job", err);
		}
	}
}

function tailLinesFromBuffer(buf: string, maxLines = 40, maxChars = 4000): string {
	const clean = buf.replace(/\r\n/g, "\n").trim();
	if (!clean) return "(暂无输出)";
	const lines = clean.split("\n");
	const sliced = lines.slice(-Math.max(1, Math.min(200, maxLines))).join("\n");
	return sliced.length > maxChars ? `...[truncated]\n${sliced.slice(-maxChars)}` : sliced;
}

/**
 * Native cross-backend (Host / WSL2 / Docker) background process pool.
 * Lets Solo operators and Swarm Coordinators run long-running daemons, watchers,
 * builds, or heavy scripts asynchronously without hitting the 120s foreground bash timeout,
 * with automatic wakeup via DeferredResultCoordinator on exit or regex match.
 */
export class BgProcessManager {
	private readonly jobs = new Map<string, ActiveBgJob>();

	constructor(
		private readonly deps: {
			deferredCoordinator: DeferredResultCoordinator;
		},
	) {}

	listSessionJobs(sessionId: string): BgJobSummary[] {
		const out: BgJobSummary[] = [];
		for (const job of this.jobs.values()) {
			if (job.summary.sessionId === sessionId) {
				out.push({ ...job.summary });
			}
		}
		return out.sort((a, b) => b.startedAt - a.startedAt);
	}

	startJob(opts: {
		ws: WorkspaceRow;
		sessionId: string;
		command: string;
		label?: string;
		notifyOnExit?: boolean;
		matchRegex?: string;
		maxDurationSec?: number;
		emit?: (event: unknown) => void;
	}): BgJobSummary {
		const runningCount = Array.from(this.jobs.values()).filter(
			(j) => j.summary.sessionId === opts.sessionId && j.summary.status === "running",
		).length;
		if (runningCount >= MAX_ACTIVE_JOBS_PER_SESSION) {
			throw new Error(`当前会话后台进程已达上限 (${MAX_ACTIVE_JOBS_PER_SESSION})，请先用 bg_stop 结束旧任务。`);
		}

		const backend: ExecBackendType = opts.ws.exec_backend || "host";
		const rootScanBlock = detectDangerousRootScan(opts.command, backend);
		if (rootScanBlock) {
			throw new Error(rootScanBlock);
		}

		let compiledRegex: RegExp | null = null;
		const cleanRegex = opts.matchRegex?.trim() || "";
		if (cleanRegex) {
			try {
				compiledRegex = new RegExp(cleanRegex, "m");
			} catch (err) {
				throw new Error(`matchRegex 正则语法无效: ${err instanceof Error ? err.message : String(err)}`);
			}
		}

		const id = `bg_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
		const logsDir = path.join(opts.ws.root_dir, ".scratch", "bg_jobs");
		fs.mkdirSync(logsDir, { recursive: true });
		const logPath = path.join(logsDir, `${id}.log`);
		fs.writeFileSync(logPath, "", { flag: "a" });
		const logStream = fs.createWriteStream(logPath, { flags: "a" });

		const config = parseExecConfig(opts.ws);
		let child: ChildProcess;
		if (backend === "wsl") {
			const wslArgs = config.wslWorkdir
				? ["-d", config.wslDistro, "--exec", "bash", "-lc", `${formatLinuxCd(config.wslWorkdir)} && ${opts.command}`]
				: ["-d", config.wslDistro, "--cd", opts.ws.root_dir, "--exec", "bash", "-lc", opts.command];
			child = spawn("wsl.exe", wslArgs, {
				cwd: opts.ws.root_dir,
				windowsHide: true,
				detached: false,
				stdio: ["ignore", "pipe", "pipe"],
			});
		} else if (backend === "docker") {
			const dockerArgs = [
				"exec",
				"-i",
				"-w",
				config.dockerWorkdir,
				config.dockerContainer,
				"sh",
				"-c",
				'if command -v bash >/dev/null 2>&1; then exec bash -lc "$1"; else exec sh -c "$1"; fi',
				"_",
				opts.command,
			];
			child = spawn("docker", dockerArgs, {
				cwd: opts.ws.root_dir,
				windowsHide: true,
				detached: process.platform !== "win32",
				stdio: ["ignore", "pipe", "pipe"],
			});
		} else {
			child = spawn(opts.command, [], {
				cwd: opts.ws.root_dir,
				shell: true,
				windowsHide: true,
				detached: process.platform !== "win32",
				stdio: ["ignore", "pipe", "pipe"],
			});
		}

		const maxDurationSec =
			typeof opts.maxDurationSec === "number" && Number.isFinite(opts.maxDurationSec) && opts.maxDurationSec > 0
				? Math.max(5, Math.min(HARD_MAX_DURATION_SEC, Math.floor(opts.maxDurationSec)))
				: DEFAULT_MAX_DURATION_SEC;

		const summary: BgJobSummary = {
			id,
			workspaceId: opts.ws.id,
			sessionId: opts.sessionId,
			label: (opts.label || opts.command.slice(0, 48)).trim(),
			command: opts.command,
			backend,
			pid: child.pid ?? null,
			logPath,
			status: "running",
			exitCode: null,
			startedAt: Date.now(),
			endedAt: null,
			bytesCaptured: 0,
			notifyOnExit: opts.notifyOnExit !== false,
			matchRegex: cleanRegex || null,
			matchTriggered: false,
		};

		const rec: ActiveBgJob = {
			summary,
			child,
			tailBuffer: "",
			logStream,
			compiledRegex,
			timeoutHandle: null,
			stoppedByUser: false,
			emit: opts.emit,
		};
		this.jobs.set(id, rec);

		const onChunk = (chunk: Buffer) => {
			const text = chunk.toString("utf8");
			rec.summary.bytesCaptured += chunk.byteLength;
			try {
				rec.logStream?.write(chunk);
			} catch (err) {
				console.warn("[bg-process] log stream write failed", err instanceof Error ? err.message : String(err));
			}
			rec.tailBuffer += text;
			if (rec.tailBuffer.length > MAX_TAIL_BUFFER_CHARS) {
				rec.tailBuffer = rec.tailBuffer.slice(-MAX_TAIL_BUFFER_CHARS);
			}
			if (rec.compiledRegex && !rec.summary.matchTriggered && rec.compiledRegex.test(rec.tailBuffer)) {
				rec.summary.matchTriggered = true;
				const task = this.deps.deferredCoordinator.createTask({
					workspaceId: rec.summary.workspaceId,
					parentSessionId: rec.summary.sessionId,
					kind: "bg_process_match",
					label: `${rec.summary.label} 命中匹配`,
					triggerParentTurn: true,
				});
				const body = [
					`[Background Job Match] ${rec.summary.label} (${rec.summary.id}) 命中正则 /${rec.summary.matchRegex}/`,
					`Log: ${rec.summary.logPath}`,
					"",
					tailLinesFromBuffer(rec.tailBuffer, 30, 3000),
				].join("\n");
				void this.deps.deferredCoordinator.completeTask(task.id, body);
				rec.emit?.({ type: "bg_job_event", action: "matched", job: { ...rec.summary } });
			}
		};

		child.stdout?.on("data", onChunk);
		child.stderr?.on("data", onChunk);

		if (maxDurationSec > 0) {
			rec.timeoutHandle = setTimeout(() => {
				if (rec.summary.status !== "running") return;
				rec.summary.status = "timed_out";
				if (child.pid) killProcessTree(child.pid);
			}, maxDurationSec * 1000);
			rec.timeoutHandle.unref?.();
		}

		const finalize = (code: number | null, spawnErr?: Error) => {
			if (rec.timeoutHandle) {
				clearTimeout(rec.timeoutHandle);
				rec.timeoutHandle = null;
			}
			try {
				rec.logStream?.end();
			} catch (err) {
				ignoreExpectedError("bg-process: closing job log stream", err);
			}
			rec.logStream = null;
			rec.child = null;
			if (rec.summary.endedAt !== null) return;

			rec.summary.endedAt = Date.now();
			rec.summary.exitCode = code;
			if (rec.stoppedByUser) {
				rec.summary.status = "stopped";
			} else if (rec.summary.status === "timed_out") {
				// keep timed_out
			} else if (spawnErr || (code !== null && code !== 0)) {
				rec.summary.status = "failed";
			} else {
				rec.summary.status = "exited";
			}
			rec.emit?.({ type: "bg_job_event", action: rec.summary.status, job: { ...rec.summary } });

			if (rec.summary.notifyOnExit && !rec.stoppedByUser) {
				const task = this.deps.deferredCoordinator.createTask({
					workspaceId: rec.summary.workspaceId,
					parentSessionId: rec.summary.sessionId,
					kind: "bg_process",
					label: `${rec.summary.label} (${rec.summary.status})`,
					triggerParentTurn: true,
				});
				const elapsedSec = ((rec.summary.endedAt - rec.summary.startedAt) / 1000).toFixed(1);
				const outputBody = [
					`[Background Job Finished] ${rec.summary.label} (${rec.summary.id})`,
					`Status: ${rec.summary.status} | exitCode: ${code ?? "null"} | Duration: ${elapsedSec}s | Log: ${rec.summary.logPath}`,
					spawnErr ? `Spawn Error: ${spawnErr.message}` : "",
					"",
					tailLinesFromBuffer(rec.tailBuffer, 35, 3400),
				]
					.filter(Boolean)
					.join("\n");
				if (rec.summary.status === "exited") {
					void this.deps.deferredCoordinator.completeTask(task.id, outputBody);
				} else {
					void this.deps.deferredCoordinator.failTask(task.id, outputBody, false);
				}
			}
		};

		child.once("error", (err) => finalize(null, err));
		child.once("close", (code) => finalize(code));

		rec.emit?.({ type: "bg_job_event", action: "started", job: { ...summary } });
		return { ...summary };
	}

	getJobOutput(sessionId: string, jobId: string, tailLines = 40): { ok: boolean; text: string; job?: BgJobSummary } {
		const rec = this.jobs.get(jobId.trim());
		if (!rec || rec.summary.sessionId !== sessionId) {
			return { ok: false, text: `未找到后台任务 ${jobId}` };
		}
		const elapsedSec = (((rec.summary.endedAt ?? Date.now()) - rec.summary.startedAt) / 1000).toFixed(1);
		const text = [
			`[${rec.summary.id}] ${rec.summary.label} | ${rec.summary.status} | exit=${rec.summary.exitCode ?? "-"} | ${elapsedSec}s | ${rec.summary.bytesCaptured}B`,
			`Log: ${rec.summary.logPath}`,
			"",
			tailLinesFromBuffer(rec.tailBuffer, tailLines),
		].join("\n");
		return { ok: true, text, job: { ...rec.summary } };
	}

	stopJob(sessionId: string, jobId: string): { ok: boolean; message: string } {
		const rec = this.jobs.get(jobId.trim());
		if (!rec || rec.summary.sessionId !== sessionId) {
			return { ok: false, message: `未找到后台任务 ${jobId}` };
		}
		if (rec.summary.status !== "running") {
			return { ok: true, message: `后台任务 ${rec.summary.id} 已处于 ${rec.summary.status} 状态。` };
		}
		rec.stoppedByUser = true;
		rec.summary.status = "stopped";
		if (rec.timeoutHandle) {
			clearTimeout(rec.timeoutHandle);
			rec.timeoutHandle = null;
		}
		if (rec.child?.pid) {
			killProcessTree(rec.child.pid);
		}
		rec.emit?.({ type: "bg_job_event", action: "stopped", job: { ...rec.summary } });
		return { ok: true, message: `已终止后台任务 ${rec.summary.label} (${rec.summary.id})。` };
	}

	disposeSession(sessionId: string): void {
		for (const [id, rec] of this.jobs.entries()) {
			if (rec.summary.sessionId !== sessionId) continue;
			if (rec.summary.status === "running") {
				rec.stoppedByUser = true;
				if (rec.timeoutHandle) clearTimeout(rec.timeoutHandle);
				if (rec.child?.pid) killProcessTree(rec.child.pid);
			}
			try {
				rec.logStream?.end();
			} catch (err) {
				ignoreExpectedError("bg-process: closing job log stream", err);
			}
			this.jobs.delete(id);
		}
	}

	shutdown(): void {
		for (const [id, rec] of this.jobs.entries()) {
			if (rec.summary.status === "running") {
				rec.stoppedByUser = true;
				if (rec.timeoutHandle) clearTimeout(rec.timeoutHandle);
				if (rec.child?.pid) killProcessTree(rec.child.pid);
			}
			try {
				rec.logStream?.end();
			} catch (err) {
				ignoreExpectedError("bg-process: closing job log stream", err);
			}
			this.jobs.delete(id);
		}
	}

	createTools(ws: WorkspaceRow, sessionId: string, emit?: (event: unknown) => void): ToolDefinition[] {
		const self = this;

		const bgExec = defineTool({
			name: "bg_exec",
			label: "启动后台命令",
			description:
				"在当前工作区执行后端（Host/WSL2/Docker）中以后台异步方式启动长耗时命令或守护脚本，立即返回 jobId 与日志路径（不受 120s 前台超时限制）。默认进程退出时或输出首次命中 matchRegex 时自动唤醒当前会话。",
			parameters: Type.Object({
				command: Type.String({ description: "Shell command to run in the background." }),
				label: Type.Optional(Type.String({ description: "Short human label for tracking this job." })),
				notifyOnExit: Type.Optional(
					Type.Boolean({ description: "Auto-wake session when process exits (default true)." }),
				),
				matchRegex: Type.Optional(
					Type.String({ description: "Optional regex pattern: wake session immediately when output matches." }),
				),
				maxDurationSec: Type.Optional(
					Type.Number({ description: "Safety timeout in seconds (default 3600, max 21600)." }),
				),
			}),
			async execute(_id, params) {
				try {
					const job = self.startJob({
						ws,
						sessionId,
						command: params.command,
						label: params.label,
						notifyOnExit: params.notifyOnExit,
						matchRegex: params.matchRegex,
						maxDurationSec: params.maxDurationSec,
						emit,
					});
					const details: { ok: boolean; job?: BgJobSummary; error?: string } = { ok: true, job };
					return {
						content: [
							{
								type: "text",
								text: `已启动后台任务 ${job.id} (${job.label}, backend=${job.backend}, pid=${job.pid ?? "-"})。\n日志文件：${job.logPath}\n可用 bg_status(jobId="${job.id}") 查看输出，或等待其结束/命中正则后自动唤醒。`,
							},
						],
						details,
					};
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					const details: { ok: boolean; job?: BgJobSummary; error?: string } = { ok: false, error: msg };
					return {
						content: [{ type: "text", text: `启动后台任务失败：${msg}` }],
						details,
						isError: true,
					};
				}
			},
		});

		const bgStatus = defineTool({
			name: "bg_status",
			label: "查看后台任务与日志",
			description: "List all background jobs in this session, or read the latest output tail of a specific jobId.",
			parameters: Type.Object({
				jobId: Type.Optional(Type.String({ description: "Optional jobId to inspect output tail." })),
				tailLines: Type.Optional(Type.Number({ description: "Number of tail lines to show (default 40)." })),
			}),
			async execute(_id, params) {
				if (params.jobId?.trim()) {
					const res = self.getJobOutput(sessionId, params.jobId.trim(), params.tailLines ?? 40);
					const details: { ok: boolean; job?: BgJobSummary; jobs?: BgJobSummary[] } = {
						ok: res.ok,
						job: res.job,
					};
					return {
						content: [{ type: "text", text: res.text }],
						details,
						isError: !res.ok,
					};
				}
				const list = self.listSessionJobs(sessionId);
				const details: { ok: boolean; job?: BgJobSummary; jobs?: BgJobSummary[] } = {
					ok: true,
					jobs: list,
				};
				if (list.length === 0) {
					return {
						content: [{ type: "text", text: "当前会话暂无后台任务。" }],
						details,
					};
				}
				const lines = list.map((j) => {
					const sec = (((j.endedAt ?? Date.now()) - j.startedAt) / 1000).toFixed(1);
					return `- [${j.id}] ${j.label} | ${j.status} | exit=${j.exitCode ?? "-"} | ${sec}s | ${j.bytesCaptured}B`;
				});
				return {
					content: [{ type: "text", text: lines.join("\n") }],
					details,
				};
			},
		});

		const bgStop = defineTool({
			name: "bg_stop",
			label: "终止后台任务",
			description: "Kill a running background job and its child process tree by jobId.",
			parameters: Type.Object({
				jobId: Type.String({ description: "Background jobId returned by bg_exec or bg_status." }),
			}),
			async execute(_id, params) {
				const res = self.stopJob(sessionId, params.jobId);
				return {
					content: [{ type: "text", text: res.message }],
					details: res,
					isError: !res.ok,
				};
			},
		});

		return [
			bgExec as unknown as ToolDefinition,
			bgStatus as unknown as ToolDefinition,
			bgStop as unknown as ToolDefinition,
		];
	}
}
