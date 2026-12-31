import * as crypto from "node:crypto";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import type { WorkspaceRow } from "./db.js";
import type { DeferredResultCoordinator } from "./deferred-coordinator.js";
import type { ExecutionBackendManager } from "./execution-backend.js";

export type MonitorMode = "diff" | "match" | "always";
export type MonitorStatus = "active" | "stopped" | "completed";

export interface MonitorSummary {
	id: string;
	workspaceId: string;
	sessionId: string;
	name: string;
	command: string;
	intervalSec: number;
	mode: MonitorMode;
	matchRegex: string | null;
	maxTriggers: number;
	status: MonitorStatus;
	pollCount: number;
	triggerCount: number;
	createdAt: number;
	lastPolledAt: number | null;
	lastTriggeredAt: number | null;
	lastError: string | null;
}

interface ActiveMonitorRecord {
	summary: MonitorSummary;
	ws: WorkspaceRow;
	compiledRegex: RegExp | null;
	notifyInitial: boolean;
	initialized: boolean;
	lastNormalizedOutput: string;
	lastMatchedKey: string;
	running: boolean;
	timer: ReturnType<typeof setInterval> | null;
	abortController: AbortController | null;
	emit?: (event: unknown) => void;
}

const MAX_MONITORS_PER_SESSION = 8;
const POLL_TIMEOUT_SEC = 30;
const MAX_DIFF_CHARS = 2400;

function normalizePollOutput(raw: string): string {
	return raw
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((l) => l.trimEnd())
		.join("\n")
		.trim();
}

function computeLineDiffSnippet(prev: string, next: string): string {
	if (!prev) {
		return next.length > MAX_DIFF_CHARS ? `${next.slice(0, MAX_DIFF_CHARS)}\n...[truncated]` : next;
	}
	const prevLines = new Set(prev.split("\n").filter(Boolean));
	const nextLines = next.split("\n").filter(Boolean);
	const added = nextLines.filter((l) => !prevLines.has(l));
	const body =
		added.length > 0
			? `新增/变化行 (${added.length}):\n${added.join("\n")}`
			: `最新输出:\n${next}`;
	return body.length > MAX_DIFF_CHARS ? `${body.slice(0, MAX_DIFF_CHARS)}\n...[truncated]` : body;
}

/**
 * Zero-idle-token periodic change-detection Monitor Manager.
 * Runs a lightweight shell probe across Host/WSL2/Docker on a fixed interval;
 * burns 0 LLM tokens while output is unchanged, and auto-wakes the parent session
 * via DeferredResultCoordinator only when stdout diffs or matches `matchRegex`.
 */
export class MonitorManager {
	private readonly monitors = new Map<string, ActiveMonitorRecord>();
	private readonly minIntervalMs: number;

	constructor(
		private readonly deps: {
			executionBackend: ExecutionBackendManager;
			deferredCoordinator: DeferredResultCoordinator;
			/** Override minimum interval in ms (defaults to 5_000ms; tests may pass 25ms). */
			minIntervalMs?: number;
		},
	) {
		this.minIntervalMs = Math.max(20, deps.minIntervalMs ?? 5_000);
	}

	listSessionMonitors(sessionId: string): MonitorSummary[] {
		const out: MonitorSummary[] = [];
		for (const rec of this.monitors.values()) {
			if (rec.summary.sessionId === sessionId) {
				out.push({ ...rec.summary });
			}
		}
		return out.sort((a, b) => b.createdAt - a.createdAt);
	}

	startMonitor(opts: {
		ws: WorkspaceRow;
		sessionId: string;
		name: string;
		command: string;
		intervalSec?: number;
		mode?: MonitorMode;
		matchRegex?: string;
		maxTriggers?: number;
		notifyInitial?: boolean;
		emit?: (event: unknown) => void;
	}): MonitorSummary {
		const activeCount = Array.from(this.monitors.values()).filter(
			(r) => r.summary.sessionId === opts.sessionId && r.summary.status === "active",
		).length;
		if (activeCount >= MAX_MONITORS_PER_SESSION) {
			throw new Error(`当前会话活跃监控已达上限 (${MAX_MONITORS_PER_SESSION})，请先用 monitor_stop 停止旧监控。`);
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

		const mode: MonitorMode =
			opts.mode === "match" || opts.mode === "always" || opts.mode === "diff"
				? opts.mode
				: compiledRegex
					? "match"
					: "diff";
		const rawIntervalSec = typeof opts.intervalSec === "number" && Number.isFinite(opts.intervalSec) ? opts.intervalSec : 30;
		const intervalMs = Math.max(this.minIntervalMs, Math.min(3_600_000, Math.round(rawIntervalSec * 1000)));
		const effectiveIntervalSec = Number((intervalMs / 1000).toFixed(2));
		const maxTriggers =
			typeof opts.maxTriggers === "number" && Number.isFinite(opts.maxTriggers) && opts.maxTriggers > 0
				? Math.floor(opts.maxTriggers)
				: 0;

		const id = `mon_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
		const summary: MonitorSummary = {
			id,
			workspaceId: opts.ws.id,
			sessionId: opts.sessionId,
			name: opts.name.trim() || "monitor",
			command: opts.command,
			intervalSec: effectiveIntervalSec,
			mode,
			matchRegex: cleanRegex || null,
			maxTriggers,
			status: "active",
			pollCount: 0,
			triggerCount: 0,
			createdAt: Date.now(),
			lastPolledAt: null,
			lastTriggeredAt: null,
			lastError: null,
		};

		const rec: ActiveMonitorRecord = {
			summary,
			ws: opts.ws,
			compiledRegex,
			notifyInitial: Boolean(opts.notifyInitial),
			initialized: false,
			lastNormalizedOutput: "",
			lastMatchedKey: "",
			running: false,
			timer: null,
			abortController: null,
			emit: opts.emit,
		};
		this.monitors.set(id, rec);

		// Establish baseline immediately, then poll on interval
		void this.pollOnce(rec);
		rec.timer = setInterval(() => {
			void this.pollOnce(rec);
		}, intervalMs);
		rec.timer.unref?.();

		rec.emit?.({ type: "monitor_event", action: "started", monitor: { ...summary } });
		return { ...summary };
	}

	private async pollOnce(rec: ActiveMonitorRecord): Promise<void> {
		if (rec.summary.status !== "active" || rec.running) return;
		rec.running = true;
		const ac = new AbortController();
		rec.abortController = ac;
		const chunks: Buffer[] = [];

		try {
			const ops = this.deps.executionBackend.createBashOperations(rec.ws);
			const res = await ops.exec(rec.summary.command, rec.ws.root_dir, {
				onData: (chunk) => {
					if (chunks.length < 128) chunks.push(chunk);
				},
				signal: ac.signal,
				timeout: POLL_TIMEOUT_SEC,
			});
			rec.summary.pollCount += 1;
			rec.summary.lastPolledAt = Date.now();
			const rawOut = Buffer.concat(chunks).toString("utf8");
			const normalized = normalizePollOutput(rawOut);

			if (res.exitCode !== 0 && !normalized) {
				rec.summary.lastError = `exitCode=${res.exitCode}`;
				return;
			}
			rec.summary.lastError = null;

			let shouldTrigger = false;
			let payload = "";

			if (rec.summary.mode === "diff") {
				if (!rec.initialized) {
					rec.initialized = true;
					rec.lastNormalizedOutput = normalized;
					if (rec.notifyInitial && normalized) {
						shouldTrigger = true;
						payload = computeLineDiffSnippet("", normalized);
					}
				} else if (normalized !== rec.lastNormalizedOutput) {
					payload = computeLineDiffSnippet(rec.lastNormalizedOutput, normalized);
					rec.lastNormalizedOutput = normalized;
					shouldTrigger = true;
				}
			} else if (rec.summary.mode === "match") {
				rec.initialized = true;
				const matched = rec.compiledRegex ? rec.compiledRegex.test(normalized) : Boolean(normalized);
				if (matched && normalized !== rec.lastMatchedKey) {
					rec.lastMatchedKey = normalized;
					payload = computeLineDiffSnippet(rec.lastNormalizedOutput, normalized);
					rec.lastNormalizedOutput = normalized;
					shouldTrigger = true;
				} else {
					rec.lastNormalizedOutput = normalized;
				}
			} else {
				// always mode: wake on any non-empty output
				rec.initialized = true;
				if (normalized) {
					payload = computeLineDiffSnippet("", normalized);
					rec.lastNormalizedOutput = normalized;
					shouldTrigger = true;
				}
			}

			if (shouldTrigger && rec.summary.status === "active") {
				rec.summary.triggerCount += 1;
				rec.summary.lastTriggeredAt = Date.now();
				const task = this.deps.deferredCoordinator.createTask({
					workspaceId: rec.summary.workspaceId,
					parentSessionId: rec.summary.sessionId,
					kind: "monitor",
					label: `${rec.summary.name} (#${rec.summary.triggerCount})`,
					triggerParentTurn: true,
				});
				const msg = [
					`[Monitor Triggered] ${rec.summary.name} (${rec.summary.id}, mode=${rec.summary.mode}, trigger #${rec.summary.triggerCount})`,
					`Command: ${rec.summary.command}`,
					"",
					payload,
				].join("\n");
				await this.deps.deferredCoordinator.completeTask(task.id, msg);
				rec.emit?.({ type: "monitor_event", action: "triggered", monitor: { ...rec.summary } });

				if (rec.summary.maxTriggers > 0 && rec.summary.triggerCount >= rec.summary.maxTriggers) {
					this.stopMonitorInternal(rec, "completed");
				}
			}
		} catch (err) {
			rec.summary.lastPolledAt = Date.now();
			rec.summary.lastError = err instanceof Error ? err.message : String(err);
		} finally {
			rec.running = false;
			if (rec.abortController === ac) rec.abortController = null;
		}
	}

	private stopMonitorInternal(rec: ActiveMonitorRecord, nextStatus: "stopped" | "completed"): void {
		if (rec.timer) {
			clearInterval(rec.timer);
			rec.timer = null;
		}
		rec.abortController?.abort();
		rec.abortController = null;
		rec.summary.status = nextStatus;
		rec.emit?.({ type: "monitor_event", action: nextStatus, monitor: { ...rec.summary } });
	}

	stopMonitor(sessionId: string, monitorId: string): { ok: boolean; message: string } {
		const rec = this.monitors.get(monitorId.trim());
		if (!rec || rec.summary.sessionId !== sessionId) {
			return { ok: false, message: `未找到监控任务 ${monitorId}` };
		}
		if (rec.summary.status !== "active") {
			return { ok: true, message: `监控 ${rec.summary.name} (${rec.summary.id}) 已处于 ${rec.summary.status} 状态。` };
		}
		this.stopMonitorInternal(rec, "stopped");
		return { ok: true, message: `已停止监控 ${rec.summary.name} (${rec.summary.id})。` };
	}

	disposeSession(sessionId: string): void {
		for (const [id, rec] of this.monitors.entries()) {
			if (rec.summary.sessionId !== sessionId) continue;
			if (rec.summary.status === "active") {
				this.stopMonitorInternal(rec, "stopped");
			}
			this.monitors.delete(id);
		}
	}

	shutdown(): void {
		for (const [id, rec] of this.monitors.entries()) {
			if (rec.summary.status === "active") {
				this.stopMonitorInternal(rec, "stopped");
			}
			this.monitors.delete(id);
		}
	}

	createTools(ws: WorkspaceRow, sessionId: string, emit?: (event: unknown) => void): ToolDefinition[] {
		const self = this;

		const monitorStart = defineTool({
			name: "monitor_start",
			label: "启动变更监控",
			description:
				"启动零空耗后台定时监控：每隔 intervalSec 秒执行轻量命令，默认仅在输出出现变化（diff）或命中 matchRegex 时自动唤醒主会话；无变化时 0 token 消耗。适合监控新任务/新文件/服务状态/任务队列变化。",
			parameters: Type.Object({
				name: Type.String({ description: "Short monitor label (e.g. 'new-targets-watch', 'port-watch')." }),
				command: Type.String({ description: "Lightweight command run on the workspace execution backend." }),
				intervalSec: Type.Optional(
					Type.Number({ description: "Polling interval in seconds (default 30, min 5)." }),
				),
				mode: Type.Optional(
					Type.String({ description: "diff (default: wake only on stdout change) | match (wake on matchRegex) | always" }),
				),
				matchRegex: Type.Optional(
					Type.String({ description: "Optional regex pattern for match mode." }),
				),
				maxTriggers: Type.Optional(
					Type.Number({ description: "Optional auto-stop after N triggers (default 0 = continuous)." }),
				),
				notifyInitial: Type.Optional(
					Type.Boolean({ description: "If true in diff mode, also fire on initial non-empty baseline output." }),
				),
			}),
			async execute(_id, params) {
				try {
					const mon = self.startMonitor({
						ws,
						sessionId,
						name: params.name,
						command: params.command,
						intervalSec: params.intervalSec,
						mode: params.mode as MonitorMode | undefined,
						matchRegex: params.matchRegex,
						maxTriggers: params.maxTriggers,
						notifyInitial: params.notifyInitial,
						emit,
					});
					const details: { ok: boolean; monitor?: MonitorSummary; error?: string } = { ok: true, monitor: mon };
					return {
						content: [
							{
								type: "text",
								text: `已启动监控 ${mon.id} (${mon.name})：每 ${mon.intervalSec}s 巡检一次，模式=${mon.mode}。输出无变化时 0 token 消耗，出现变化将自动唤醒本会话。`,
							},
						],
						details,
					};
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					const details: { ok: boolean; monitor?: MonitorSummary; error?: string } = { ok: false, error: msg };
					return {
						content: [{ type: "text", text: `启动监控失败：${msg}` }],
						details,
						isError: true,
					};
				}
			},
		});

		const monitorList = defineTool({
			name: "monitor_list",
			label: "查看监控列表",
			description: "List all active and stopped monitors for the current session.",
			parameters: Type.Object({}),
			async execute() {
				const list = self.listSessionMonitors(sessionId);
				if (list.length === 0) {
					return {
						content: [{ type: "text", text: "当前会话暂无监控任务。" }],
						details: { monitors: [] },
					};
				}
				const lines = list.map(
					(m) =>
						`- [${m.id}] ${m.name} | ${m.status} | 每 ${m.intervalSec}s (${m.mode}) | 巡检 ${m.pollCount} 次 / 触发 ${m.triggerCount} 次${m.lastError ? ` | 最近错误: ${m.lastError}` : ""}`,
				);
				return {
					content: [{ type: "text", text: lines.join("\n") }],
					details: { monitors: list },
				};
			},
		});

		const monitorStop = defineTool({
			name: "monitor_stop",
			label: "停止监控",
			description: "Stop an active background monitor by monitorId.",
			parameters: Type.Object({
				monitorId: Type.String({ description: "Monitor ID returned by monitor_start or monitor_list." }),
			}),
			async execute(_id, params) {
				const res = self.stopMonitor(sessionId, params.monitorId);
				return {
					content: [{ type: "text", text: res.message }],
					details: res,
					isError: !res.ok,
				};
			},
		});

		return [
			monitorStart as unknown as ToolDefinition,
			monitorList as unknown as ToolDefinition,
			monitorStop as unknown as ToolDefinition,
		];
	}
}
