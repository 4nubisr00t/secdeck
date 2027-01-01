import { type SubagentRunRow, getSubagentRunById } from "../db.js";
import { getActiveNode } from "./node-registry.js";
import type { SubagentRunnerDeps } from "./types.js";

/** 800ms coalescing window for concurrent child events targeting the same direct parent. */
export const PARENT_WAKE_WINDOW_MS = 800;
/** Short retry while the parent is starting up / already being woken / waiting for its active handle. */
export const WAKE_RETRY_MS = 150;
const SLOW_RETRY_MS = 1000;
const MAX_FAST_RETRIES = 20;

export type ParentWakeResumer = (
	deps: SubagentRunnerDeps,
	parentRun: SubagentRunRow,
	message: string,
) => Promise<void> | void;

let resumer: ParentWakeResumer | null = null;

export function setParentWakeResumer(fn: ParentWakeResumer): void {
	resumer = fn;
}

/** Test-only accessor so suites can temporarily swap the resumer and restore it. */
export function getParentWakeResumer(): ParentWakeResumer | null {
	return resumer;
}

interface PendingParentWake {
	deps: SubagentRunnerDeps;
	messages: string[];
	timer: ReturnType<typeof setTimeout> | null;
	attempts: number;
}

const pendingByParent = new Map<string, PendingParentWake>();
/** Parents for which a cold resume is currently in flight (single-flight guard per runId). */
const wakingParents = new Set<string>();

function retryDelay(attempts: number): number {
	return attempts > MAX_FAST_RETRIES ? SLOW_RETRY_MS : WAKE_RETRY_MS;
}

function armTimer(parentRunId: string, entry: PendingParentWake, delayMs: number): void {
	if (entry.timer) clearTimeout(entry.timer);
	entry.timer = setTimeout(() => {
		entry.timer = null;
		void flushParentWake(parentRunId);
	}, delayMs);
	entry.timer.unref?.();
	pendingByParent.set(parentRunId, entry);
}

function requeueWake(parentRunId: string, deps: SubagentRunnerDeps, messages: string[], attempts: number): void {
	const existing = pendingByParent.get(parentRunId);
	if (existing) {
		// Older messages first, then anything that arrived while we were deciding.
		existing.messages = [...messages, ...existing.messages];
		existing.deps = deps;
		existing.attempts = Math.max(existing.attempts, attempts);
		armTimer(parentRunId, existing, retryDelay(existing.attempts));
		return;
	}
	const entry: PendingParentWake = { deps, messages: [...messages], timer: null, attempts };
	armTimer(parentRunId, entry, retryDelay(attempts));
}

/**
 * Routes one child event to its DIRECT parent (never jumps over it while the parent is alive):
 * - live parent with an active handle -> light steer;
 * - waiting_children / completed parent -> single-flight coalesced cold wake reusing the same runId;
 * - parent currently starting (`running` without active handle) or already waking -> re-buffered and retried
 *   until its active handle is ready (steer) or its status settles;
 * - killed/failed/aborted/missing parent -> fallback to Root session wake.
 */
export function scheduleParentWake(
	deps: SubagentRunnerDeps,
	parentRunId: string | null | undefined,
	message: string,
	windowMs = PARENT_WAKE_WINDOW_MS,
): void {
	const id = String(parentRunId || "").trim();
	if (!id) return;
	const existing = pendingByParent.get(id);
	if (existing) {
		existing.messages.push(message);
		return;
	}
	const entry: PendingParentWake = { deps, messages: [message], timer: null, attempts: 0 };
	armTimer(id, entry, windowMs);
}

export async function flushParentWake(parentRunId: string): Promise<void> {
	const entry = pendingByParent.get(parentRunId);
	if (!entry) return;
	if (wakingParents.has(parentRunId)) {
		// A cold wake for this runId is already in flight: keep the message buffered and retry shortly.
		entry.attempts += 1;
		armTimer(parentRunId, entry, retryDelay(entry.attempts));
		return;
	}
	pendingByParent.delete(parentRunId);
	if (entry.timer) clearTimeout(entry.timer);
	const parent = getSubagentRunById(parentRunId);
	const message = entry.messages.join("\n\n---\n\n");
	if (!parent) {
		await routeFallbackToRoot(entry.deps, parentRunId, message);
		return;
	}
	const active = getActiveNode(parentRunId);
	if (active) {
		try {
			await active.steer(message);
			return;
		} catch (err) {
			console.warn("[parent-wake] direct parent steer failed; keeping message buffered for retry", err instanceof Error ? err.message : String(err));
			requeueWake(parentRunId, entry.deps, entry.messages, entry.attempts + 1);
			return;
		}
	}
	const revivable = ["waiting_children", "running", "completed"].includes(parent.status);
	if (!revivable || !resumer) {
		await routeFallbackToRoot(entry.deps, parentRunId, message);
		return;
	}
	if (parent.status === "running") {
		// Parent is still starting up (resumer flipped status before registering its active handle,
		// or the handle is not registered yet): NEVER launch a second session for the same runId.
		requeueWake(parentRunId, entry.deps, entry.messages, entry.attempts + 1);
		return;
	}
	wakingParents.add(parentRunId);
	let resumeFailed = false;
	try {
		await resumer(entry.deps, parent, message);
	} catch (err) {
		resumeFailed = true;
		console.warn("[parent-wake] cold wake of direct parent failed; falling back to Root", err instanceof Error ? err.message : String(err));
	} finally {
		wakingParents.delete(parentRunId);
	}
	if (resumeFailed) await routeFallbackToRoot(entry.deps, parentRunId, message);
}

async function routeFallbackToRoot(deps: SubagentRunnerDeps, parentRunId: string, message: string): Promise<void> {
	const parent = getSubagentRunById(parentRunId);
	const sessionId = parent?.parent_session_id || deps.parentSessionId;
	if (deps.wakeSession) {
		try {
			await deps.wakeSession(sessionId, message);
			return;
		} catch (err) {
			console.warn("[parent-wake] root fallback wake failed; emitting event only", err instanceof Error ? err.message : String(err));
		}
	}
	deps.emitToParent({ type: "subagent_completion_report", parentRunId, report: message });
}

/** Test helper: number of parents with buffered wake windows. */
export function pendingParentWakeCount(): number {
	return pendingByParent.size;
}

/** Test helper: whether a parent cold resume is currently in flight. */
export function wakingParentCount(): number {
	return wakingParents.size;
}

/** Test helper: clear all buffered windows and in-flight markers without firing. */
export function resetParentWakes(): void {
	for (const entry of pendingByParent.values()) {
		if (entry.timer) clearTimeout(entry.timer);
	}
	pendingByParent.clear();
	wakingParents.clear();
}
