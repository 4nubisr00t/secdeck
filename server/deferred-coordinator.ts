import {
	type DeferredTaskRow,
	insertDeferredTask,
	listUndeliveredDeferredTasks,
	updateDeferredTask,
} from "./db.js";

export type DeferredDeliveryHandler = (
	parentSessionId: string,
	message: string,
	task: DeferredTaskRow,
) => Promise<void>;

const COALESCE_WINDOW_MS = 800;
const RETRY_INTERVAL_MS = 10_000;

function formatTaskSummaryBlock(task: DeferredTaskRow): string {
	const header = `[${task.kind}] ${task.label} (${task.id}) -> ${task.status}`;
	if (task.status === "resolved") {
		const body = (task.result_text || "(no output)").trim();
		return `${header}\n${body.length > 4000 ? `${body.slice(0, 4000)}\n...[truncated]` : body}`;
	}
	return `${header}\nError: ${task.error || "Unknown error"}`;
}

function buildBatchedWakeupMessage(tasks: DeferredTaskRow[]): string {
	if (tasks.length === 1) {
		const t = tasks[0];
		return `<deferred_result task_id="${t.id}" kind="${t.kind}" status="${t.status}">\n${formatTaskSummaryBlock(t)}\n</deferred_result>`;
	}
	const blocks = tasks.map((t, idx) => `--- Task ${idx + 1}/${tasks.length} ---\n${formatTaskSummaryBlock(t)}`);
	return `<deferred_results count="${tasks.length}">\n${blocks.join("\n\n")}\n</deferred_results>`;
}

export class DeferredResultCoordinator {
	private deliverHandler: DeferredDeliveryHandler | null = null;
	private pendingQueues = new Map<string, DeferredTaskRow[]>();
	private coalesceTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private deliveringSessions = new Set<string>();
	private retryTimer: ReturnType<typeof setInterval> | null = null;

	setDeliverHandler(handler: DeferredDeliveryHandler): void {
		this.deliverHandler = handler;
	}

	start(): void {
		if (this.retryTimer) return;
		this.retryTimer = setInterval(() => {
			this.flushPending().catch(() => {});
		}, RETRY_INTERVAL_MS);
		this.retryTimer.unref?.();
	}

	stop(): void {
		if (this.retryTimer) {
			clearInterval(this.retryTimer);
			this.retryTimer = null;
		}
		for (const timer of this.coalesceTimers.values()) {
			clearTimeout(timer);
		}
		this.coalesceTimers.clear();
		this.pendingQueues.clear();
	}

	createTask(opts: {
		workspaceId: string;
		parentSessionId: string;
		kind: string;
		label: string;
		triggerParentTurn?: boolean;
	}): DeferredTaskRow {
		return insertDeferredTask({
			workspace_id: opts.workspaceId,
			parent_session_id: opts.parentSessionId,
			kind: opts.kind,
			label: opts.label,
			trigger_parent_turn: opts.triggerParentTurn !== false,
		});
	}

	async completeTask(taskId: string, resultText: string): Promise<DeferredTaskRow | undefined> {
		const row = updateDeferredTask(taskId, {
			status: "resolved",
			result_text: resultText,
			completed_at: Date.now(),
		});
		if (row) this.enqueueForDelivery(row);
		return row;
	}

	async failTask(taskId: string, error: string, aborted = false): Promise<DeferredTaskRow | undefined> {
		const row = updateDeferredTask(taskId, {
			status: aborted ? "aborted" : "failed",
			error,
			completed_at: Date.now(),
		});
		if (row) this.enqueueForDelivery(row);
		return row;
	}

	private enqueueForDelivery(task: DeferredTaskRow): void {
		if (!task.trigger_parent_turn) {
			updateDeferredTask(task.id, { delivered: 1 });
			return;
		}
		const sessionId = task.parent_session_id;
		const queue = this.pendingQueues.get(sessionId) ?? [];
		if (!queue.some((t) => t.id === task.id)) {
			queue.push(task);
			this.pendingQueues.set(sessionId, queue);
		}

		const existingTimer = this.coalesceTimers.get(sessionId);
		if (existingTimer) clearTimeout(existingTimer);
		const timer = setTimeout(() => {
			this.coalesceTimers.delete(sessionId);
			this.deliverSessionBatch(sessionId).catch(() => {});
		}, COALESCE_WINDOW_MS);
		timer.unref?.();
		this.coalesceTimers.set(sessionId, timer);
	}

	private async deliverSessionBatch(sessionId: string): Promise<void> {
		if (!this.deliverHandler) return;
		if (this.deliveringSessions.has(sessionId)) return;

		const batch = this.pendingQueues.get(sessionId);
		if (!batch || batch.length === 0) return;

		this.pendingQueues.delete(sessionId);
		this.deliveringSessions.add(sessionId);
		try {
			const message = buildBatchedWakeupMessage(batch);
			await this.deliverHandler(sessionId, message, batch[batch.length - 1]);
			for (const t of batch) {
				updateDeferredTask(t.id, { delivered: 1 });
			}
		} catch {
			// Re-queue on failure so periodic flushPending() retries cleanly
			const current = this.pendingQueues.get(sessionId) ?? [];
			this.pendingQueues.set(sessionId, [...batch, ...current]);
		} finally {
			this.deliveringSessions.delete(sessionId);
			if ((this.pendingQueues.get(sessionId)?.length ?? 0) > 0 && !this.coalesceTimers.has(sessionId)) {
				this.deliverSessionBatch(sessionId).catch(() => {});
			}
		}
	}

	async flushPending(): Promise<void> {
		if (!this.deliverHandler) return;
		const undelivered = listUndeliveredDeferredTasks();
		const bySession = new Set<string>();
		for (const row of undelivered) {
			if (row.status !== "resolved" && row.status !== "failed" && row.status !== "aborted") continue;
			if (!row.trigger_parent_turn) {
				updateDeferredTask(row.id, { delivered: 1 });
				continue;
			}
			const queue = this.pendingQueues.get(row.parent_session_id) ?? [];
			if (!queue.some((t) => t.id === row.id)) {
				queue.push(row);
				this.pendingQueues.set(row.parent_session_id, queue);
			}
			bySession.add(row.parent_session_id);
		}
		for (const sessionId of bySession) {
			await this.deliverSessionBatch(sessionId);
		}
	}
}
