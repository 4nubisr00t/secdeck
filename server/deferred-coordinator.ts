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
	private isSessionBusy: ((sessionId: string) => boolean) | null = null;
	private pendingQueues = new Map<string, DeferredTaskRow[]>();
	private coalesceTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private deliveringSessions = new Set<string>();
	/** Tasks already handed to deliverHandler but not yet settled; DB delivered flag is still 0 until it resolves. */
	private inFlightTaskIds = new Set<string>();
	private retryTimer: ReturnType<typeof setInterval> | null = null;

	setDeliverHandler(handler: DeferredDeliveryHandler): void {
		this.deliverHandler = handler;
	}

	/** Busy probe: while the target session streams, finished tasks stay queued (never followUp-dripped). */
	setIsSessionBusy(probe: (sessionId: string) => boolean): void {
		this.isSessionBusy = probe;
	}

	/**
	 * Called when the target session's current turn ends: one merged `<deferred_results count="N">`
	 * wake prompt is delivered for everything that accumulated while busy.
	 */
	notifySessionIdle(sessionId: string): void {
		if (!this.deliverHandler) return;
		void this.deliverSessionBatch(sessionId).catch((err) => {
			console.warn("[deferred-coordinator] idle flush failed", err instanceof Error ? err.message : String(err));
		});
	}

	start(): void {
		if (this.retryTimer) return;
		this.retryTimer = setInterval(() => {
			this.flushPending().catch((err) => {
				console.warn("[deferred-coordinator] periodic flush failed", err instanceof Error ? err.message : String(err));
			});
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
		// In-flight ids belong to deliverSessionBatch() calls that are still awaiting deliverHandler; they are
		// released in that call's finally block. Clearing them here could re-open the duplicate-delivery window.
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
		// Duplicate completion events for a task already being delivered must not reset its timer or re-queue it.
		if (this.inFlightTaskIds.has(task.id)) return;
		// A late duplicate completion event for an already delivered row is a no-op as well.
		if (task.delivered === 1) return;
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
			this.deliverSessionBatch(sessionId).catch((err) => {
				console.warn("[deferred-coordinator] coalesced flush failed", err instanceof Error ? err.message : String(err));
			});
		}, COALESCE_WINDOW_MS);
		timer.unref?.();
		this.coalesceTimers.set(sessionId, timer);
	}

	/** Arm one timer for this session if none is armed; existing debounce/retry timers win. */
	private scheduleDelivery(sessionId: string, delayMs: number): void {
		if (this.coalesceTimers.has(sessionId)) return;
		const timer = setTimeout(() => {
			this.coalesceTimers.delete(sessionId);
			void this.deliverSessionBatch(sessionId).catch((err) => {
				console.warn("[deferred-coordinator] scheduled flush failed", err instanceof Error ? err.message : String(err));
			});
		}, delayMs);
		timer.unref?.();
		this.coalesceTimers.set(sessionId, timer);
	}

	/** True when this session has queued rows that are not already being delivered. */
	private hasDeliverableQueued(sessionId: string): boolean {
		return (this.pendingQueues.get(sessionId) ?? []).some((t) => !this.inFlightTaskIds.has(t.id));
	}

	private async deliverSessionBatch(sessionId: string): Promise<void> {
		if (!this.deliverHandler) return;
		if (this.deliveringSessions.has(sessionId)) return;
		if (this.isSessionBusy?.(sessionId)) {
			this.scheduleBusyRetry(sessionId);
			return;
		}

		const queued = this.pendingQueues.get(sessionId);
		if (!queued || queued.length === 0) return;
		const batch = queued.filter((t) => !this.inFlightTaskIds.has(t.id));
		if (batch.length === 0) {
			this.pendingQueues.delete(sessionId);
			return;
		}

		this.pendingQueues.delete(sessionId);
		this.deliveringSessions.add(sessionId);
		// Mark before the first await: the DB row stays delivered=0 until deliverHandler resolves (8~30s),
		// so only this in-memory guard stops flushPending()/enqueueForDelivery() from sending the batch twice.
		for (const t of batch) this.inFlightTaskIds.add(t.id);
		let deliveredCount = 0;
		try {
			const message = buildBatchedWakeupMessage(batch);
			await this.deliverHandler(sessionId, message, batch[batch.length - 1]);
			for (const t of batch) {
				updateDeferredTask(t.id, { delivered: 1 });
				deliveredCount += 1;
				this.inFlightTaskIds.delete(t.id);
			}
		} catch (err) {
			console.warn(
				"[deferred-coordinator] delivery failed; re-queuing batch for retry",
				err instanceof Error ? err.message : String(err),
			);
			// Roll back only the rows not yet marked delivered, then merge with anything enqueued meanwhile.
			const retryBatch = batch.slice(deliveredCount);
			for (const t of retryBatch) this.inFlightTaskIds.delete(t.id);
			if (retryBatch.length > 0) {
				const current = this.pendingQueues.get(sessionId) ?? [];
				const retryIds = new Set(retryBatch.map((t) => t.id));
				const merged = [...retryBatch, ...current.filter((t) => !retryIds.has(t.id))];
				this.pendingQueues.set(sessionId, merged);
				// Re-queue on failure so the coalesced timer / periodic flushPending() retries cleanly.
				this.scheduleDelivery(sessionId, COALESCE_WINDOW_MS);
			}
		} finally {
			for (const t of batch) this.inFlightTaskIds.delete(t.id);
			this.deliveringSessions.delete(sessionId);
			// A new task whose timer fired while we awaited deliverHandler was skipped because the session was
			// delivering; arm the next round now that this session is free again.
			if (this.hasDeliverableQueued(sessionId)) this.scheduleDelivery(sessionId, 0);
		}
	}

	/** While the session is still busy, keep a short bounded retry alive so a batch is never stranded. */
	private scheduleBusyRetry(sessionId: string): void {
		if (this.coalesceTimers.has(sessionId)) return;
		const timer = setTimeout(() => {
			this.coalesceTimers.delete(sessionId);
			void this.deliverSessionBatch(sessionId).catch((err) => {
				console.warn("[deferred-coordinator] busy retry failed", err instanceof Error ? err.message : String(err));
			});
		}, 250);
		timer.unref?.();
		this.coalesceTimers.set(sessionId, timer);
	}

	async flushPending(): Promise<void> {
		if (!this.deliverHandler) return;
		const undelivered = listUndeliveredDeferredTasks();
		const bySession = new Set<string>();
		for (const row of undelivered) {
			if (row.status !== "resolved" && row.status !== "failed" && row.status !== "aborted") continue;
			// The DB row is still delivered=0 while deliverHandler is in flight: never pick it up twice.
			if (this.inFlightTaskIds.has(row.id)) continue;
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
			if (this.deliveringSessions.has(sessionId)) continue;
			if (this.coalesceTimers.has(sessionId)) continue;
			if (this.isSessionBusy?.(sessionId)) {
				this.scheduleBusyRetry(sessionId);
				continue;
			}
			await this.deliverSessionBatch(sessionId);
		}
	}
}
