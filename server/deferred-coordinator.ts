import * as path from "node:path";
import { DeferredResultCoordinator as HanakoDeferredCoordinator } from "../hanako/lib/deferred-result-coordinator.js";
import { normalizeDeferredResolveResult } from "../hanako/lib/deferred-result-payload.js";
import { DeferredResultStore } from "../hanako/lib/deferred-result-store.js";
import { DATA_DIR } from "./config.js";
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

export class DeferredResultCoordinator {
	private store: InstanceType<typeof DeferredResultStore>;
	private coordinator: InstanceType<typeof HanakoDeferredCoordinator>;
	private deliverHandler: DeferredDeliveryHandler | null = null;
	private tasksById = new Map<string, DeferredTaskRow>();

	constructor() {
		this.store = new DeferredResultStore(
			null,
			path.join(DATA_DIR, "deferred-results.json"),
			{ getSessionIdForPath: (sessionId: string) => sessionId },
		);

		this.coordinator = new HanakoDeferredCoordinator({
			store: this.store,
			retryIntervalMs: 5000,
			sessionCoordinator: {
				isRunnableSessionPath: () => Boolean(this.deliverHandler),
				deliverCustomMessage: async (sessionId: string, customMsg: { content?: string; taskId?: string }) => {
					if (!this.deliverHandler) {
						throw new Error("No delivery handler registered");
					}
					const taskId = customMsg?.taskId || "";
					const row = this.tasksById.get(taskId)
						?? listUndeliveredDeferredTasks().find((t) => t.id === taskId);
					if (!row) {
						return { mode: "suppressed" };
					}
					await this.deliverHandler(sessionId, customMsg?.content || "", row);
					updateDeferredTask(row.id, { delivered: 1 });
					this.tasksById.delete(row.id);
					return { mode: "delivered" };
				},
			},
			recordCustomEntry: async (_sessionPath: string, _type: string, data: { taskId?: string }) => {
				if (data?.taskId) {
					updateDeferredTask(data.taskId, { delivered: 1 });
					this.tasksById.delete(data.taskId);
				}
			},
		});
	}

	setDeliverHandler(handler: DeferredDeliveryHandler): void {
		this.deliverHandler = handler;
	}

	start(): void {
		this.coordinator.start();
	}

	stop(): void {
		this.coordinator.dispose();
		this.store.dispose();
	}

	createTask(opts: {
		workspaceId: string;
		parentSessionId: string;
		kind: string;
		label: string;
		triggerParentTurn?: boolean;
	}): DeferredTaskRow {
		const row = insertDeferredTask({
			workspace_id: opts.workspaceId,
			parent_session_id: opts.parentSessionId,
			kind: opts.kind,
			label: opts.label,
			trigger_parent_turn: opts.triggerParentTurn !== false,
		});
		this.tasksById.set(row.id, row);
		this.store.defer(row.id, opts.parentSessionId, {
			kind: opts.kind,
			label: opts.label,
			triggerParentTurn: opts.triggerParentTurn !== false,
			deliveryIntent: opts.triggerParentTurn === false ? "notify_ui_only" : "trigger_parent_turn",
		});
		return row;
	}

	async completeTask(taskId: string, resultText: string): Promise<DeferredTaskRow | undefined> {
		const row = updateDeferredTask(taskId, {
			status: "resolved",
			result_text: resultText,
			completed_at: Date.now(),
		});
		if (row) this.tasksById.set(taskId, row);
		this.store.resolve(taskId, normalizeDeferredResolveResult({ result: resultText }));
		await this.coordinator.deliverTask(taskId);
		return row;
	}

	async failTask(taskId: string, error: string, aborted = false): Promise<DeferredTaskRow | undefined> {
		const row = updateDeferredTask(taskId, {
			status: aborted ? "aborted" : "failed",
			error,
			completed_at: Date.now(),
		});
		if (row) this.tasksById.set(taskId, row);
		if (aborted) {
			this.store.abort(taskId, error);
		} else {
			this.store.fail(taskId, error);
		}
		await this.coordinator.deliverTask(taskId);
		return row;
	}

	async flushPending(): Promise<void> {
		await this.coordinator.flushUndelivered();
	}
}
