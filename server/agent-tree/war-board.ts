import {
	type OpsNodeRow,
	type SessionRow,
	type SubagentRunRow,
	getSessionById,
	getSubagentRunById,
	getWorkspaceBoardRev,
	listOpsBoardFacts,
	listOpsNodesByWorkspace,
	listSubagentRunsBySession,
} from "../db.js";
import { parseNodeMeta } from "./board-mirror.js";
import {
	type ActiveNodeHandle,
	getMailbox,
	getNodeRuntimeStats,
	hydrateRuntimeFromRunRow,
	listActiveNodes,
	readRunRowsBySession,
} from "./node-registry.js";

export const PATROL_HELP_GAP_MIN_MS = 5 * 60 * 1000;
export const STALL_TURN_THRESHOLD = 8;
export const STALL_COOLDOWN_MS = 5 * 60 * 1000;
export const WAR_BOARD_MAX_LINES = 79;

export interface WarBoardSummary {
	workspaceId: string;
	sessionId: string;
	rev: number;
	lineCount: number;
	runs: number;
	running: number;
	flagsRecorded: number;
	flagsSubmitted: number;
	flagsRejected: number;
	openProofGaps: number;
	unresolvedHelp: number;
}

function compact(value: unknown, max: number): string {
	return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function shortId(id: string | null | undefined, max = 12): string {
	const s = String(id || "-");
	return s.length > max ? s.slice(0, max) : s;
}

function formatElapsed(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
	return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
}

function canonicalMode(mode: string): "spawn" | "fork" {
	return mode === "fork" ? "fork" : "spawn";
}

function collectFacts(workspaceId: string, sessionId?: string | null): OpsNodeRow[] {
	const all = listOpsBoardFacts(workspaceId);
	const sid = typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : null;
	if (!sid) return all;
	return all.filter((n) => n.session_id === sid);
}

export function renderWarBoard(workspaceId: string, sessionId: string, now = Date.now()): string {
	const runs = readRunRowsBySession(sessionId);
	const facts = collectFacts(workspaceId, sessionId);
	const activeByRun = new Map(listActiveNodes().map((a) => [a.runId, a]));
	const flagCounts = { recorded: 0, submitted: 0, rejected: 0 };
	let openProofGaps = 0;
	const helpFacts: OpsNodeRow[] = [];
	const factsByRun = new Map<string, OpsNodeRow[]>();
	for (const n of facts) {
		const meta = parseNodeMeta(n);
		if (meta.kind === "flag") {
			if (meta.flag_status === "submitted") flagCounts.submitted += 1;
			else if (meta.flag_status === "rejected") flagCounts.rejected += 1;
			else flagCounts.recorded += 1;
		}
		if (meta.closure_state === "open_proof_gap") openProofGaps += 1;
		if (meta.kind === "help" && meta.closure_state !== "ruled_out") helpFacts.push(n);
		const runId = String(meta.runId || n.subagent_run_id || "");
		if (runId) {
			const list = factsByRun.get(runId) ?? [];
			list.push(n);
			factsByRun.set(runId, list);
		}
	}

	let running = 0;
	for (const r of runs) {
		if (r.status === "running" || activeByRun.has(r.id)) running += 1;
	}
	const session = getSessionById(sessionId);
	const patrol = session?.autonomous_patrol ? `patrol/${Math.round((session.patrol_interval_ms || 180000) / 1000)}s` : "event";
	const lines: string[] = [
		`WAR BOARD ws=${shortId(workspaceId, 16)} session=${shortId(sessionId, 16)} rev=${getWorkspaceBoardRev(workspaceId)} mode=${patrol}`,
		`runs=${runs.length} running=${running} flags(recorded/submitted/rejected)=${flagCounts.recorded}/${flagCounts.submitted}/${flagCounts.rejected} open_proof_gap=${openProofGaps} help=${helpFacts.length}`,
		"ID           ROLE           MODE  DEPTH PARENT       STATUS    TURNS ELAPSED FACT_AGE TOOL           TASK",
	];

	const maxRows = 48;
	const overflow = Math.max(0, runs.length - maxRows);
	const visible = runs.slice(Math.max(0, runs.length - maxRows));
	for (const run of visible) {
		const active = activeByRun.get(run.id);
		const stats = getNodeRuntimeStats(run.id) ?? hydrateRuntimeFromRunRow(run);
		const lastFactAt = stats.lastFactAt || factsByRun.get(run.id)?.reduce((m, n) => Math.max(m, n.updated_at), 0) || 0;
		const status = active ? "running" : run.status === "running" ? "inactive" : run.status;
		const elapsedMs = (run.ended_at || now) - run.started_at;
		const factAge = lastFactAt > 0 ? formatElapsed(Math.max(0, now - lastFactAt)) : "-";
		const tool = compact(active?.lastTool || stats.lastTool || "-", 13);
		const row = [
			shortId(run.id, 12).padEnd(12),
			compact(run.role, 14).padEnd(14),
			canonicalMode(run.spawn_mode).padEnd(5),
			String(run.depth || 1).padEnd(5),
			shortId(run.parent_run_id, 12).padEnd(12),
			status.padEnd(9),
			String(stats.turns || 0).padEnd(5),
			formatElapsed(elapsedMs).padEnd(7),
			factAge.padEnd(8),
			tool.padEnd(13),
			compact(run.task, 36),
		].join(" ");
		lines.push(row);
	}
	if (overflow > 0) lines.push(`... ${overflow} older branches omitted from table (still tracked in SQLite)`);

	for (const n of helpFacts.slice(0, 3)) {
		lines.push(`HELP ${shortId(n.id, 24)}: ${compact(n.label, 90)} — ${compact(n.summary, 110)}`);
	}
	const pendingMailHelp: string[] = [];
	for (const active of activeByRun.values()) {
		for (const msg of getMailbox(active.runId)) {
			if (/\[HELP\]|\[\s*HELP\s*\]/i.test(msg.content) && pendingMailHelp.length < 2) {
				pendingMailHelp.push(`${shortId(active.runId, 12)}: ${compact(msg.content, 100)}`);
			}
		}
	}
	for (const line of pendingMailHelp) lines.push(`MAIL ${line}`);
	lines.push(`END flags_recorded=${flagCounts.recorded} flags_submitted=${flagCounts.submitted} open_proof_gap=${openProofGaps}`);

	while (lines.length > WAR_BOARD_MAX_LINES) {
		const idx = lines.findIndex((l) => l.startsWith("..."));
		if (idx >= 0) lines.splice(idx, 1);
		else lines.splice(3, 1);
	}
	return lines.join("\n");
}

export function summarizeWarBoard(workspaceId: string, sessionId: string, now = Date.now()): WarBoardSummary {
	const text = renderWarBoard(workspaceId, sessionId, now);
	const runs = readRunRowsBySession(sessionId);
	const active = listActiveNodes();
	const facts = collectFacts(workspaceId, sessionId);
	let recorded = 0;
	let submitted = 0;
	let rejected = 0;
	let gaps = 0;
	let help = 0;
	for (const n of facts) {
		const m = parseNodeMeta(n);
		if (m.kind === "flag") {
			if (m.flag_status === "submitted") submitted += 1;
			else if (m.flag_status === "rejected") rejected += 1;
			else recorded += 1;
		}
		if (m.closure_state === "open_proof_gap") gaps += 1;
		if (m.kind === "help" && m.closure_state !== "ruled_out") help += 1;
	}
	return {
		workspaceId,
		sessionId,
		rev: getWorkspaceBoardRev(workspaceId),
		lineCount: text.split("\n").length,
		runs: runs.length,
		running: runs.filter((r) => r.status === "running" || active.some((a) => a.runId === r.id)).length,
		flagsRecorded: recorded,
		flagsSubmitted: submitted,
		flagsRejected: rejected,
		openProofGaps: gaps,
		unresolvedHelp: help,
	};
}

export interface WarBoardHost {
	wakeRoot(workspaceId: string, sessionId: string, reason: string, boardText: string, meta?: Record<string, unknown>): void | Promise<void>;
	isRootIdle(sessionId: string): boolean;
	getPatrolConfig(sessionId: string): { enabled: boolean; intervalMs: number };
	getActiveChildCount?(sessionId: string): number;
	/**
	 * Route a depth>=2 node's stall to its DIRECT parent run (scheduleParentWake).
	 * Returns true when the direct parent accepted it; false when the parent is dead/missing so the caller wakes Root.
	 */
	notifyChildStall?(active: ActiveNodeHandle, meta: Record<string, unknown>): boolean;
}

interface PatrolState {
	enabled: boolean;
	intervalMs: number;
	lastWakeAt: number;
	initializedAt: number;
}

/**
 * Two-track Root observer:
 *  - Track 1 (always-on, event-driven): child settle/fail, [HELP]/send_message, high-value facts, deterministic stalls.
 *  - Track 2 (opt-in patrol): only with session.autonomous_patrol && >=1 active child && idle root.
 */
export class WarBoardManager {
	private patrol = new Map<string, PatrolState>();
	private notifiedSettled = new Set<string>();
	private stallWakeAt = new Map<string, number>();

	constructor(private readonly host: WarBoardHost) {}

	configurePatrolSession(sessionId: string, enabled: boolean, intervalMs = 180_000, now = Date.now()): void {
		const prev = this.patrol.get(sessionId);
		const normalizedInterval = Math.max(10_000, Math.floor(intervalMs || 180_000));
		if (!enabled) {
			this.patrol.delete(sessionId);
			return;
		}
		this.patrol.set(sessionId, {
			enabled: true,
			intervalMs: normalizedInterval,
			lastWakeAt: prev?.lastWakeAt ?? now,
			initializedAt: prev?.initializedAt ?? now,
		});
	}

	notifyChildSettled(runOrId: SubagentRunRow | string, reason = "child_settled"): boolean {
		const run = typeof runOrId === "string" ? getSubagentRunById(runOrId) : runOrId;
		if (!run) return false;
		const key = `${run.id}:${run.status}`;
		if (this.notifiedSettled.has(key)) return false;
		this.notifiedSettled.add(key);
		const board = renderWarBoard(run.workspace_id, run.parent_session_id);
		void this.host.wakeRoot(run.workspace_id, run.parent_session_id, reason, board, {
			runId: run.id,
			status: run.status,
		});
		return true;
	}

	notifyAgentMessage(fromRunId: string | null | undefined, message: string): boolean {
		if (!fromRunId) return false;
		const run = getSubagentRunById(fromRunId);
		if (!run) return false;
		const isHelp = /\[HELP\]|\[\s*HELP\s*\]/i.test(message);
		const board = renderWarBoard(run.workspace_id, run.parent_session_id);
		void this.host.wakeRoot(run.workspace_id, run.parent_session_id, isHelp ? "agent_help" : "agent_message", board, {
			runId: run.id,
			message: compact(message, 240),
		});
		return true;
	}

	notifyFact(input: { workspaceId: string; sessionId?: string | null; runId?: string | null; kind: string; nodeId?: string }): boolean {
		if (!["cred", "vuln", "flag"].includes(input.kind)) return false;
		if (!input.runId) return false;
		const run = getSubagentRunById(input.runId);
		if (!run) return false;
		const sessionId = input.sessionId || run.parent_session_id;
		const board = renderWarBoard(input.workspaceId, sessionId);
		void this.host.wakeRoot(input.workspaceId, sessionId, "high_value_fact", board, {
			runId: run.id,
			kind: input.kind,
			nodeId: input.nodeId,
		});
		return true;
	}

	/** Deterministic loop-stall signal from LoopDetector; Root decides whether to redirect, never hard-kill. */
	notifyLoopStall(
		runId: string,
		signal?: { toolName?: string; argsPrefix?: string; count?: number; errorSignature?: string },
	): boolean {
		const run = getSubagentRunById(runId);
		if (!run) return false;
		const board = renderWarBoard(run.workspace_id, run.parent_session_id);
		void this.host.wakeRoot(run.workspace_id, run.parent_session_id, "loop_stall", board, {
			runId,
			toolName: signal?.toolName ?? "",
			argsPrefix: compact(signal?.argsPrefix || "", 160),
			count: signal?.count ?? 0,
			...(signal?.errorSignature ? { errorSignature: compact(signal.errorSignature, 160) } : {}),
		});
		return true;
	}

	checkStall(now = Date.now()): number {
		let wakes = 0;
		const actives = listActiveNodes();
		for (const active of actives) {
			// A Sub-Root that is actively supervising its own direct children is waiting, not stalled.
			const supervisingChild = actives.some((other) => other.runId !== active.runId && other.parentRunId === active.runId);
			if (supervisingChild) continue;
			const lastMeaningful = Math.max(active.lastMeaningfulAt || 0, active.lastFactAt || 0, active.lastSubBranchAt || 0);
			// Only turns since the last meaningful action (Fact / sub-branch / child report) count toward stall.
			const stalledByTurns = (active.turnsSinceMeaningful ?? active.turns) >= STALL_TURN_THRESHOLD;
			const stalledByTime = lastMeaningful > 0 && now - lastMeaningful >= PATROL_HELP_GAP_MIN_MS;
			if (!stalledByTurns && !stalledByTime) continue;
			const lastWake = this.stallWakeAt.get(active.runId) ?? 0;
			if (lastWake > 0 && now - lastWake < STALL_COOLDOWN_MS) continue;
			this.stallWakeAt.set(active.runId, now);
			const meta = { runId: active.runId, turns: active.turns };
			// Hierarchy routing: depth>=2 stalls go to the direct parent first; Root is woken only when the
			// direct parent is dead/missing (notifyChildStall returns false) or the node itself is depth=1.
			if (active.parentRunId && this.host.notifyChildStall?.(active, meta)) {
				wakes += 1;
				continue;
			}
			const board = renderWarBoard(active.workspaceId, active.parentSessionId, now);
			void this.host.wakeRoot(active.workspaceId, active.parentSessionId, "stall", board, meta);
			wakes += 1;
		}
		return wakes;
	}

	/** Root just handled a prompt/wake: push the patrol clock forward so patrol does not re-wake seconds later. */
	touchPatrolActivity(sessionId: string, now = Date.now()): void {
		const state = this.patrol.get(sessionId);
		if (state) state.lastWakeAt = now;
	}

	patrolTick(sessionId: string, now = Date.now()): boolean {
		const cfg = this.host.getPatrolConfig(sessionId);
		if (!cfg.enabled) {
			this.patrol.delete(sessionId);
			return false;
		}
		const interval = Math.max(10_000, Math.floor(cfg.intervalMs || 180_000));
		let state = this.patrol.get(sessionId);
		if (!state) {
			this.patrol.set(sessionId, { enabled: true, intervalMs: interval, lastWakeAt: now, initializedAt: now });
			return false;
		}
		state.enabled = true;
		state.intervalMs = interval;
		const activeChildren =
			this.host.getActiveChildCount?.(sessionId) ??
			listSubagentRunsBySession(sessionId).filter((r) => r.status === "running").length;
		// Track 2 hard gate: zero active children => zero wake, zero token.
		if (activeChildren < 1) return false;
		if (!this.host.isRootIdle(sessionId)) return false;
		if (now - state.lastWakeAt < interval) return false;
		const session = getSessionById(sessionId);
		const workspaceId = session?.workspace_id || "";
		if (!workspaceId) return false;
		state.lastWakeAt = now;
		const board = renderWarBoard(workspaceId, sessionId, now);
		void this.host.wakeRoot(workspaceId, sessionId, "patrol", board, { intervalMs: interval });
		return true;
	}

	tickPatrolAll(now = Date.now()): number {
		let wakes = 0;
		for (const sessionId of Array.from(this.patrol.keys())) {
			if (this.patrolTick(sessionId, now)) wakes += 1;
		}
		wakes += this.checkStall(now);
		return wakes;
	}

	getTrackState(sessionId: string): { patrolEnabled: boolean; patrolIntervalMs: number; lastPatrolWakeAt: number } {
		const p = this.patrol.get(sessionId);
		return {
			patrolEnabled: Boolean(p?.enabled),
			patrolIntervalMs: p?.intervalMs ?? 180_000,
			lastPatrolWakeAt: p?.lastWakeAt ?? 0,
		};
	}
}

/** Compatibility aliases for callers/tests naming the observer differently. */
export { WarBoardManager as WarBoardObserver };
export { WarBoardManager as WarBoardController };

export function activeSessionPatrolConfig(session: Pick<SessionRow, "autonomous_patrol" | "patrol_interval_ms">): {
	enabled: boolean;
	intervalMs: number;
} {
	return { enabled: Boolean(session.autonomous_patrol), intervalMs: session.patrol_interval_ms || 180_000 };
}
