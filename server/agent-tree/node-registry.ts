import { ignoreExpectedError } from "../ignore-expected-error.js";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Api, Model } from "@mariozechner/pi-ai";
import type { SessionManager, ToolDefinition } from "@mariozechner/pi-coding-agent";
import {
	type SubagentRunRow,
	type SubagentSpawnMode,
	getSubagentRunById,
	listSubagentRunsBySession,
	updateSubagentRun,
} from "../db.js";
import { SAFETY_MAX_DEPTH } from "./tree-quota.js";

/** Legacy alias kept for existing callers; M6A's runaway safety ceiling is SAFETY_MAX_DEPTH (12). */
export const MAX_ORCHESTRATION_DEPTH = SAFETY_MAX_DEPTH;

export interface NodeUsage {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	totalTokens: number;
	costUsd: number;
}

export interface AgentMailMessage {
	id: string;
	fromRunId: string | null;
	toRunId: string;
	content: string;
	kind: "message" | "help" | "report" | "wake" | "completion";
	createdAt: number;
}

export interface LivePulse {
	taskSnippet: string;
	toolName?: string;
	toolBrief?: string;
	latestText?: string;
	turns: number;
	startedAt: number;
}

export interface ActiveNodeHandle {
	runId: string;
	nodeId: string | null;
	parentSessionId: string;
	parentRunId: string | null;
	workspaceId: string;
	depth: number;
	spawnMode: SubagentSpawnMode;
	role: string;
	task: string;
	workingDir: string;
	startedAt: number;
	turns: number;
	/** Turns completed since the last meaningful action (Fact / sub-branch / parent report); drives stall detection. */
	turnsSinceMeaningful: number;
	toolCalls: number;
	lastTool: string;
	lastActivityAt: number;
	lastFactAt: number;
	lastMeaningfulAt: number;
	lastSubBranchAt: number;
	livePulse?: LivePulse;
	status: "running" | "inactive";
	aborted: boolean;
	interrupted: boolean;
	usage: NodeUsage;
	sessionManager?: SessionManager;
	sessionFile?: string | null;
	abort: () => Promise<void>;
	steer: (message: string) => Promise<void>;
	interruptCurrentTurn?: () => Promise<void>;
	emitWorkspace?: (event: unknown) => void;
	/** Provider/model currently bound to this live child session (M6C hot model sync). */
	provider?: string | null;
	modelId?: string | null;
	/** Hot-switch the child session's model without killing its in-flight HTTP turn. */
	setModel?: (model: Model<Api>) => Promise<void>;
}

export interface NodeRuntimeStats {
	runId: string;
	parentSessionId: string;
	parentRunId: string | null;
	nodeId: string | null;
	workspaceId: string;
	depth: number;
	spawnMode: SubagentSpawnMode;
	role: string;
	task: string;
	workingDir: string;
	startedAt: number;
	status: string;
	turns: number;
	turnsSinceMeaningful: number;
	toolCalls: number;
	lastTool: string;
	lastActivityAt: number;
	lastFactAt: number;
	lastMeaningfulAt: number;
	lastSubBranchAt: number;
	livePulse?: LivePulse;
	usage: NodeUsage;
}

export function emptyUsage(): NodeUsage {
	return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: 0 };
}

export function normalizeUsage(raw: unknown): NodeUsage {
	const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	const tokens = (r.tokens && typeof r.tokens === "object" ? r.tokens : r) as Record<string, unknown>;
	const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
	const inputTokens = num(tokens.input ?? tokens.inputTokens ?? r.inputTokens ?? r.input);
	const outputTokens = num(tokens.output ?? tokens.outputTokens ?? r.outputTokens ?? r.output);
	const cacheReadTokens = num(tokens.cacheRead ?? tokens.cacheReadTokens ?? r.cacheReadTokens ?? r.cacheRead);
	const cacheWriteTokens = num(tokens.cacheWrite ?? tokens.cacheWriteTokens ?? r.cacheWriteTokens ?? r.cacheWrite);
	const totalTokens = num(tokens.total ?? r.totalTokens ?? inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens);
	return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens, costUsd: num(r.costUsd ?? r.cost) };
}

const activeNodes = new Map<string, ActiveNodeHandle>();
const runtimeByRunId = new Map<string, NodeRuntimeStats>();
const mailboxes = new Map<string, AgentMailMessage[]>();
const pendingDeferredByRun = new Map<string, string>();
let childToolFactory: ((deps: unknown) => ToolDefinition[]) | null = null;

export function setPendingDeferredTask(runId: string, taskId: string | null): void {
	if (!taskId) pendingDeferredByRun.delete(runId);
	else pendingDeferredByRun.set(runId, taskId);
}

export function getPendingDeferredTask(runId: string): string | null {
	return pendingDeferredByRun.get(runId) ?? null;
}

export function clearPendingDeferredTask(runId: string): void {
	pendingDeferredByRun.delete(runId);
}

export function setChildToolFactory(factory: (deps: unknown) => ToolDefinition[]): void {
	childToolFactory = factory;
}

export function buildRegisteredChildTools<TDeps>(deps: TDeps): ToolDefinition[] {
	return childToolFactory ? childToolFactory(deps) : [];
}

export function sanitizeRunDirName(runId: string): string {
	return String(runId || "run").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 96) || "run";
}

export function ensureRunWorkingDir(workspaceRootDir: string, runId: string): string {
	const dir = path.join(workspaceRootDir, ".secdeck", "runs", sanitizeRunDirName(runId));
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

function runtimeFromHandle(h: ActiveNodeHandle): NodeRuntimeStats {
	return {
		runId: h.runId,
		parentSessionId: h.parentSessionId,
		parentRunId: h.parentRunId,
		nodeId: h.nodeId,
		workspaceId: h.workspaceId,
		depth: h.depth,
		spawnMode: h.spawnMode,
		role: h.role,
		task: h.task,
		workingDir: h.workingDir,
		startedAt: h.startedAt,
		status: h.status,
		turns: h.turns,
		turnsSinceMeaningful: h.turnsSinceMeaningful ?? 0,
		toolCalls: h.toolCalls,
		lastTool: h.lastTool,
		lastActivityAt: h.lastActivityAt,
		lastFactAt: h.lastFactAt,
		lastMeaningfulAt: h.lastMeaningfulAt,
		lastSubBranchAt: h.lastSubBranchAt,
		...(h.livePulse ? { livePulse: { ...h.livePulse } } : {}),
		usage: h.usage,
	};
}

export function registerActiveNode(handle: ActiveNodeHandle): void {
	activeNodes.set(handle.runId, handle);
	runtimeByRunId.set(handle.runId, runtimeFromHandle(handle));
}

export function getActiveNode(runId: string): ActiveNodeHandle | undefined {
	return activeNodes.get(runId);
}

export function findActiveNodeByNodeId(nodeId: string): ActiveNodeHandle | undefined {
	for (const node of activeNodes.values()) {
		if (node.nodeId === nodeId) return node;
	}
	return undefined;
}

export function getActiveNodeByRunOrNode(idOrNodeId: string): ActiveNodeHandle | undefined {
	const direct = activeNodes.get(idOrNodeId);
	if (direct) return direct;
	return findActiveNodeByNodeId(idOrNodeId);
}

export function updateActiveNode(runId: string, patch: Partial<ActiveNodeHandle>): ActiveNodeHandle | undefined {
	const cur = activeNodes.get(runId);
	if (!cur) return undefined;
	const next = { ...cur, ...patch };
	activeNodes.set(runId, next);
	runtimeByRunId.set(runId, runtimeFromHandle(next));
	return next;
}

export function unregisterActiveNode(runId: string, finalStatus: string): void {
	const cur = activeNodes.get(runId);
	if (cur) {
		cur.status = "inactive";
		runtimeByRunId.set(runId, { ...runtimeFromHandle(cur), status: finalStatus });
	}
	activeNodes.delete(runId);
}

export function isSubagentActive(runId: string): boolean {
	return activeNodes.has(runId);
}

export function listActiveNodes(): ActiveNodeHandle[] {
	return Array.from(activeNodes.values());
}

export function getNodeRuntimeStats(runId: string): NodeRuntimeStats | undefined {
	const active = activeNodes.get(runId);
	return active ? runtimeFromHandle(active) : runtimeByRunId.get(runId);
}

export function ensureRuntimeStats(input: {
	runId: string;
	parentSessionId: string;
	parentRunId?: string | null;
	nodeId?: string | null;
	workspaceId: string;
	depth?: number;
	spawnMode?: SubagentSpawnMode;
	role?: string;
	task?: string;
	workingDir?: string;
	startedAt?: number;
	status?: string;
}, reset = false): NodeRuntimeStats {
	const existing = runtimeByRunId.get(input.runId);
	if (existing && !reset) return existing;
	const now = Date.now();
	const stats: NodeRuntimeStats = {
		runId: input.runId,
		parentSessionId: input.parentSessionId,
		parentRunId: input.parentRunId ?? null,
		nodeId: input.nodeId ?? null,
		workspaceId: input.workspaceId,
		depth: input.depth ?? 1,
		spawnMode: input.spawnMode ?? "spawn",
		role: input.role ?? "worker",
		task: input.task ?? "",
		workingDir: input.workingDir ?? "",
		startedAt: input.startedAt ?? now,
		status: input.status ?? "inactive",
		turns: 0,
		turnsSinceMeaningful: 0,
		toolCalls: 0,
		lastTool: "",
		lastActivityAt: now,
		lastFactAt: 0,
		lastMeaningfulAt: now,
		lastSubBranchAt: 0,
		usage: emptyUsage(),
	};
	runtimeByRunId.set(input.runId, stats);
	return stats;
}

export function hydrateRuntimeFromRunRow(row: SubagentRunRow): NodeRuntimeStats {
	const existing = runtimeByRunId.get(row.id);
	if (existing) return existing;
	const stats = ensureRuntimeStats({
		runId: row.id,
		parentSessionId: row.parent_session_id,
		parentRunId: row.parent_run_id,
		nodeId: row.branch_node_id,
		workspaceId: row.workspace_id,
		depth: row.depth,
		spawnMode: row.spawn_mode,
		role: row.role,
		task: row.task,
		workingDir: row.working_dir ?? "",
		startedAt: row.started_at,
		status: row.status,
	});
	if (row.ended_at) stats.lastActivityAt = row.ended_at;
	return stats;
}

export function recordRunUsage(runId: string, rawUsage: unknown): NodeUsage {
	const usage = normalizeUsage(rawUsage);
	const active = activeNodes.get(runId);
	if (active) {
		active.usage = { ...usage };
		runtimeByRunId.set(runId, runtimeFromHandle(active));
		return usage;
	}
	const stats = runtimeByRunId.get(runId);
	if (stats) {
		stats.usage = { ...usage };
		return usage;
	}
	return usage;
}

export function touchNodeMeaningful(runId: string, at = Date.now()): void {
	const active = activeNodes.get(runId);
	if (active) {
		active.lastFactAt = at;
		active.lastMeaningfulAt = at;
		active.turnsSinceMeaningful = 0;
		runtimeByRunId.set(runId, runtimeFromHandle(active));
		return;
	}
	const stats = runtimeByRunId.get(runId);
	if (stats) {
		stats.lastFactAt = at;
		stats.lastMeaningfulAt = at;
		stats.turnsSinceMeaningful = 0;
	}
}

export function touchNodeSubBranch(parentRunId: string | null | undefined, at = Date.now()): void {
	if (!parentRunId) return;
	const active = activeNodes.get(parentRunId);
	if (active) {
		active.lastSubBranchAt = at;
		active.lastMeaningfulAt = at;
		active.turnsSinceMeaningful = 0;
		runtimeByRunId.set(parentRunId, runtimeFromHandle(active));
		return;
	}
	const stats = runtimeByRunId.get(parentRunId);
	if (stats) {
		stats.lastSubBranchAt = at;
		stats.lastMeaningfulAt = at;
		stats.turnsSinceMeaningful = 0;
	}
}

/** A child settled/reported to its parent: the parent is making progress again, so its stall counter resets. */
export function resetNodeStallCounter(runId: string, at = Date.now()): void {
	const active = activeNodes.get(runId);
	if (active) {
		active.turnsSinceMeaningful = 0;
		active.lastMeaningfulAt = at;
		runtimeByRunId.set(runId, runtimeFromHandle(active));
		return;
	}
	const stats = runtimeByRunId.get(runId);
	if (stats) {
		stats.turnsSinceMeaningful = 0;
		stats.lastMeaningfulAt = at;
	}
}

/**
 * Hot-switch every live subagent owned by one session (never touches other sessions' children).
 * Per-node failures are logged and skipped; returns the runIds that switched successfully.
 */
export async function syncSessionSubagentsModel(
	sessionId: string,
	model: Parameters<NonNullable<ActiveNodeHandle["setModel"]>>[0],
): Promise<string[]> {
	const synced: string[] = [];
	const targets = listActiveNodes().filter(
		(node) => node.parentSessionId === sessionId && typeof node.setModel === "function",
	);
	for (const node of targets) {
		try {
			await node.setModel!(model);
			synced.push(node.runId);
		} catch (err) {
			console.warn(
				`[node-registry] failed to hot-switch model for subagent ${node.runId}`,
				err instanceof Error ? err.message : String(err),
			);
		}
	}
	return synced;
}

export function enqueueMailbox(runId: string, input: Omit<AgentMailMessage, "id" | "toRunId" | "createdAt">): AgentMailMessage {
	const item: AgentMailMessage = {
		id: `msg_${crypto.randomUUID().slice(0, 10)}`,
		toRunId: runId,
		fromRunId: input.fromRunId ?? null,
		content: input.content,
		kind: input.kind || "message",
		createdAt: Date.now(),
	};
	const list = mailboxes.get(runId) ?? [];
	list.push(item);
	mailboxes.set(runId, list);
	return item;
}

export function getMailbox(runId: string): AgentMailMessage[] {
	return [...(mailboxes.get(runId) ?? [])];
}

export function drainMailbox(runId: string): AgentMailMessage[] {
	const list = mailboxes.get(runId) ?? [];
	mailboxes.set(runId, []);
	return [...list];
}

export function mailboxRecoveryDescriptor(row: Pick<SubagentRunRow, "id" | "session_file" | "working_dir" | "parent_session_id">): {
	runId: string;
	sessionFile: string | null;
	workingDir: string | null;
	parentSessionId: string;
} {
	return {
		runId: row.id,
		sessionFile: row.session_file,
		workingDir: row.working_dir,
		parentSessionId: row.parent_session_id,
	};
}

export function readRunRowsBySession(sessionId: string): SubagentRunRow[] {
	return listSubagentRunsBySession(sessionId).sort((a, b) => a.started_at - b.started_at);
}

export function readRunLineage(runId: string): SubagentRunRow[] {
	const chain: SubagentRunRow[] = [];
	const visited = new Set<string>();
	let cursor: SubagentRunRow | undefined = getSubagentRunById(runId);
	while (cursor && !visited.has(cursor.id)) {
		visited.add(cursor.id);
		chain.unshift(cursor);
		cursor = cursor.parent_run_id ? getSubagentRunById(cursor.parent_run_id) : undefined;
	}
	return chain;
}

export function findNearestActiveAncestor(runId: string): { run?: SubagentRunRow; active?: ActiveNodeHandle; rootSessionId?: string } {
	const row = getSubagentRunById(runId);
	if (!row) return {};
	let cursor: SubagentRunRow | undefined = row;
	const visited = new Set<string>();
	while (cursor && !visited.has(cursor.id)) {
		visited.add(cursor.id);
		if (cursor.id !== runId) {
			const active = activeNodes.get(cursor.id);
			if (active) return { run: cursor, active, rootSessionId: row.parent_session_id };
		}
		cursor = cursor.parent_run_id ? getSubagentRunById(cursor.parent_run_id) : undefined;
	}
	return { rootSessionId: row.parent_session_id };
}

export async function interruptRegisteredAgent(targetRunIdOrNodeId: string): Promise<{
	ok: boolean;
	runId: string | null;
	nodeId: string | null;
	wasLive: boolean;
}> {
	const active = getActiveNodeByRunOrNode(targetRunIdOrNodeId);
	if (active) {
		active.interrupted = true;
		try {
			await (active.interruptCurrentTurn ?? active.abort)();
		} catch (err) {
			ignoreExpectedError("node-registry: interrupt already settling", err);
		}
		return { ok: true, runId: active.runId, nodeId: active.nodeId, wasLive: true };
	}
	const row = getSubagentRunById(targetRunIdOrNodeId);
	if (row) return { ok: true, runId: row.id, nodeId: row.branch_node_id ?? null, wasLive: false };
	return { ok: false, runId: null, nodeId: null, wasLive: false };
}

export function markRunStatus(runId: string, patch: Partial<Pick<SubagentRunRow, "status" | "summary" | "error" | "ended_at">>): SubagentRunRow | undefined {
	return updateSubagentRun(runId, patch);
}
