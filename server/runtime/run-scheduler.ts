export interface RunSchedulerConfig {
	maxGlobalConcurrent: number;
	defaultPerProviderConcurrent: number;
	maxPerWorkspaceConcurrent: number;
	providerLimits?: Record<string, number>;
}

export interface WorkspaceBudgetConfig {
	maxTokens: number | null;
	maxCostUsd: number | null;
}

export interface WorkspaceUsageCounters {
	totalTokens: number;
	inputTokens: number;
	outputTokens: number;
	totalCostUsd: number;
	completedRuns: number;
	failedRuns: number;
}

export interface RunScheduleRequest {
	runId?: string;
	workspaceId: string;
	provider?: string | null;
	priority?: number;
	signal?: AbortSignal;
}

export interface ProviderSchedulerStats {
	provider: string;
	active: number;
	limit: number;
	queued: number;
	rateLimitStreak: number;
	cooldownUntil: number | null;
	cooldownRemainingMs: number;
}

export interface RunSchedulerSnapshot {
	globalActive: number;
	globalLimit: number;
	queuedCount: number;
	defaultPerProviderLimit: number;
	maxPerWorkspaceLimit: number;
	providers: ProviderSchedulerStats[];
	workspaces: Record<
		string,
		{
			active: number;
			usage: WorkspaceUsageCounters;
			budget: WorkspaceBudgetConfig;
		}
	>;
}

interface QueuedEntry {
	id: string;
	workspaceId: string;
	provider: string;
	priority: number;
	enqueuedAt: number;
	signal?: AbortSignal;
	onAbort?: () => void;
	resolve: (release: () => void) => void;
	reject: (err: Error) => void;
}

export class BudgetExceededError extends Error {
	readonly code = "BUDGET_EXCEEDED";
	constructor(message: string) {
		super(message);
		this.name = "BudgetExceededError";
	}
}

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
	if (!Number.isFinite(raw)) return fallback;
	return Math.max(min, Math.min(max, Math.floor(raw as number)));
}

function normalizeProvider(provider?: string | null): string {
	const v = String(provider || "").trim().toLowerCase();
	return v || "default";
}

function parseEnvInt(name: string, fallback: number, min: number, max: number): number {
	const raw = process.env[name];
	if (!raw) return fallback;
	return clampInt(Number(raw), fallback, min, max);
}

/**
 * Provider-aware, workspace-fair concurrency scheduler with 429 cooldown backoff
 * and optional per-workspace token/cost budgets.
 */
export class RunScheduler {
	private config: RunSchedulerConfig;
	private globalActive = 0;
	private activeByProvider = new Map<string, number>();
	private activeByWorkspace = new Map<string, number>();
	private cooldownByProvider = new Map<string, { until: number; streak: number }>();
	private usageByWorkspace = new Map<string, WorkspaceUsageCounters>();
	private budgetByWorkspace = new Map<string, WorkspaceBudgetConfig>();
	private queue: QueuedEntry[] = [];
	private wakeupTimer: ReturnType<typeof setTimeout> | null = null;
	private nextSeq = 1;

	constructor(partial?: Partial<RunSchedulerConfig>) {
		this.config = {
			maxGlobalConcurrent: clampInt(
				partial?.maxGlobalConcurrent,
				parseEnvInt("SECDECK_MAX_CONCURRENT_RUNS", 12, 1, 32),
				1,
				32,
			),
			defaultPerProviderConcurrent: clampInt(
				partial?.defaultPerProviderConcurrent,
				parseEnvInt("SECDECK_PROVIDER_CONCURRENCY", 5, 1, 16),
				1,
				16,
			),
			maxPerWorkspaceConcurrent: clampInt(
				partial?.maxPerWorkspaceConcurrent,
				parseEnvInt("SECDECK_WORKSPACE_CONCURRENCY", 8, 1, 32),
				1,
				32,
			),
			providerLimits: { ...(partial?.providerLimits || {}) },
		};
	}

	updateConfig(patch: Partial<RunSchedulerConfig>): RunSchedulerConfig {
		if (patch.maxGlobalConcurrent !== undefined) {
			this.config.maxGlobalConcurrent = clampInt(patch.maxGlobalConcurrent, this.config.maxGlobalConcurrent, 1, 32);
		}
		if (patch.defaultPerProviderConcurrent !== undefined) {
			this.config.defaultPerProviderConcurrent = clampInt(
				patch.defaultPerProviderConcurrent,
				this.config.defaultPerProviderConcurrent,
				1,
				16,
			);
		}
		if (patch.maxPerWorkspaceConcurrent !== undefined) {
			this.config.maxPerWorkspaceConcurrent = clampInt(
				patch.maxPerWorkspaceConcurrent,
				this.config.maxPerWorkspaceConcurrent,
				1,
				32,
			);
		}
		if (patch.providerLimits) {
			const next: Record<string, number> = { ...(this.config.providerLimits || {}) };
			for (const [k, v] of Object.entries(patch.providerLimits)) {
				const key = normalizeProvider(k);
				next[key] = clampInt(v, this.config.defaultPerProviderConcurrent, 1, 16);
			}
			this.config.providerLimits = next;
		}
		this.drain();
		return { ...this.config, providerLimits: { ...(this.config.providerLimits || {}) } };
	}

	getProviderLimit(provider: string): number {
		const key = normalizeProvider(provider);
		return this.config.providerLimits?.[key] ?? this.config.defaultPerProviderConcurrent;
	}

	/**
	 * Returns true when a provider is currently in 429 cooldown OR has reached its
	 * per-provider concurrency ceiling (used by multi-provider fallback overflow pools).
	 */
	isProviderSaturatedOrCooling(provider: string): boolean {
		const key = normalizeProvider(provider);
		const cd = this.cooldownByProvider.get(key);
		if (cd && cd.until > Date.now()) return true;
		const active = this.activeByProvider.get(key) ?? 0;
		return active >= this.getProviderLimit(key);
	}

	setWorkspaceBudget(workspaceId: string, budget: Partial<WorkspaceBudgetConfig>): WorkspaceBudgetConfig {
		const prev = this.budgetByWorkspace.get(workspaceId) ?? { maxTokens: null, maxCostUsd: null };
		const next: WorkspaceBudgetConfig = {
			maxTokens:
				budget.maxTokens === undefined
					? prev.maxTokens
					: budget.maxTokens === null
						? null
						: Math.max(1000, Math.floor(budget.maxTokens)),
			maxCostUsd:
				budget.maxCostUsd === undefined
					? prev.maxCostUsd
					: budget.maxCostUsd === null
						? null
						: Math.max(0.01, Number(budget.maxCostUsd)),
		};
		this.budgetByWorkspace.set(workspaceId, next);
		return next;
	}

	assertWithinBudget(workspaceId: string): void {
		const budget = this.budgetByWorkspace.get(workspaceId);
		if (!budget) return;
		const usage = this.getOrCreateUsage(workspaceId);
		if (budget.maxTokens !== null && usage.totalTokens >= budget.maxTokens) {
			throw new BudgetExceededError(
				`Workspace ${workspaceId} reached token budget (${usage.totalTokens}/${budget.maxTokens}).`,
			);
		}
		if (budget.maxCostUsd !== null && usage.totalCostUsd >= budget.maxCostUsd) {
			throw new BudgetExceededError(
				`Workspace ${workspaceId} reached cost budget ($${usage.totalCostUsd.toFixed(4)}/$${budget.maxCostUsd.toFixed(4)}).`,
			);
		}
	}

	recordUsage(
		workspaceId: string,
		usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number; costUsd?: number; failed?: boolean },
	): WorkspaceUsageCounters {
		const counters = this.getOrCreateUsage(workspaceId);
		const inp = Math.max(0, Math.floor(Number(usage.inputTokens) || 0));
		const out = Math.max(0, Math.floor(Number(usage.outputTokens) || 0));
		const total = Math.max(inp + out, Math.floor(Number(usage.totalTokens) || 0));
		counters.inputTokens += inp;
		counters.outputTokens += out;
		counters.totalTokens += total;
		counters.totalCostUsd += Math.max(0, Number(usage.costUsd) || 0);
		if (usage.failed) counters.failedRuns += 1;
		else counters.completedRuns += 1;
		return { ...counters };
	}

	reportRateLimit(provider?: string | null, retryAfterMs?: number): number {
		const key = normalizeProvider(provider);
		const prev = this.cooldownByProvider.get(key);
		const streak = (prev?.streak ?? 0) + 1;
		const computed =
			retryAfterMs && Number.isFinite(retryAfterMs) && retryAfterMs > 0
				? retryAfterMs
				: Math.min(60_000, 1500 * 2 ** Math.min(streak - 1, 5));
		const delayMs = Math.max(500, Math.min(60_000, Math.round(computed)));
		const until = Date.now() + delayMs;
		this.cooldownByProvider.set(key, { until, streak });
		this.scheduleWakeup(delayMs);
		return delayMs;
	}

	reportSuccess(provider?: string | null): void {
		const key = normalizeProvider(provider);
		const cur = this.cooldownByProvider.get(key);
		if (cur && cur.until <= Date.now()) {
			this.cooldownByProvider.delete(key);
		} else if (cur) {
			cur.streak = 0;
		}
	}

	async acquire(req: RunScheduleRequest): Promise<() => void> {
		this.assertWithinBudget(req.workspaceId);
		if (req.signal?.aborted) {
			throw new Error("Scheduled run aborted before execution.");
		}

		const provider = normalizeProvider(req.provider);
		const priority = Number.isFinite(req.priority) ? Number(req.priority) : 0;

		if (this.canDispatch(req.workspaceId, provider, Date.now())) {
			return this.allocateSlot(req.workspaceId, provider);
		}

		return new Promise<() => void>((resolve, reject) => {
			const entry: QueuedEntry = {
				id: req.runId || `sched_${this.nextSeq++}`,
				workspaceId: req.workspaceId,
				provider,
				priority,
				enqueuedAt: Date.now(),
				signal: req.signal,
				resolve,
				reject,
			};

			if (req.signal) {
				const onAbort = () => {
					const idx = this.queue.indexOf(entry);
					if (idx >= 0) {
						this.queue.splice(idx, 1);
						reject(new Error("Scheduled run aborted while queued."));
					}
				};
				entry.onAbort = onAbort;
				req.signal.addEventListener("abort", onAbort, { once: true });
			}

			// Insert sorted by priority desc, FIFO tie-break
			let insertAt = this.queue.length;
			for (let i = 0; i < this.queue.length; i++) {
				if (this.queue[i].priority < entry.priority) {
					insertAt = i;
					break;
				}
			}
			this.queue.splice(insertAt, 0, entry);
			this.scheduleNextCooldownWakeup();
		});
	}

	async run<T>(req: RunScheduleRequest, fn: () => Promise<T>): Promise<T> {
		const release = await this.acquire(req);
		try {
			const res = await fn();
			this.reportSuccess(req.provider);
			return res;
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (/\b429\b|rate[_\s-]?limit|too many requests/i.test(msg)) {
				this.reportRateLimit(req.provider);
			}
			throw err;
		} finally {
			release();
		}
	}

	getSnapshot(): RunSchedulerSnapshot {
		const now = Date.now();
		const providerSet = new Set<string>([
			...this.activeByProvider.keys(),
			...this.cooldownByProvider.keys(),
			...Object.keys(this.config.providerLimits || {}),
			...this.queue.map((q) => q.provider),
		]);
		const providers: ProviderSchedulerStats[] = [];
		for (const provider of Array.from(providerSet).sort()) {
			const cd = this.cooldownByProvider.get(provider);
			const remaining = cd ? Math.max(0, cd.until - now) : 0;
			providers.push({
				provider,
				active: this.activeByProvider.get(provider) ?? 0,
				limit: this.getProviderLimit(provider),
				queued: this.queue.filter((q) => q.provider === provider).length,
				rateLimitStreak: cd?.streak ?? 0,
				cooldownUntil: remaining > 0 && cd ? cd.until : null,
				cooldownRemainingMs: remaining,
			});
		}

		const wsSet = new Set<string>([
			...this.activeByWorkspace.keys(),
			...this.usageByWorkspace.keys(),
			...this.budgetByWorkspace.keys(),
		]);
		const workspaces: RunSchedulerSnapshot["workspaces"] = {};
		for (const wsId of wsSet) {
			workspaces[wsId] = {
				active: this.activeByWorkspace.get(wsId) ?? 0,
				usage: { ...this.getOrCreateUsage(wsId) },
				budget: { ...(this.budgetByWorkspace.get(wsId) ?? { maxTokens: null, maxCostUsd: null }) },
			};
		}

		return {
			globalActive: this.globalActive,
			globalLimit: this.config.maxGlobalConcurrent,
			queuedCount: this.queue.length,
			defaultPerProviderLimit: this.config.defaultPerProviderConcurrent,
			maxPerWorkspaceLimit: this.config.maxPerWorkspaceConcurrent,
			providers,
			workspaces,
		};
	}

	shutdown(): void {
		if (this.wakeupTimer) {
			clearTimeout(this.wakeupTimer);
			this.wakeupTimer = null;
		}
		while (this.queue.length > 0) {
			const entry = this.queue.shift()!;
			if (entry.signal && entry.onAbort) {
				entry.signal.removeEventListener("abort", entry.onAbort);
			}
			entry.reject(new Error("Scheduler shutting down."));
		}
	}

	private getOrCreateUsage(workspaceId: string): WorkspaceUsageCounters {
		let cur = this.usageByWorkspace.get(workspaceId);
		if (!cur) {
			cur = {
				totalTokens: 0,
				inputTokens: 0,
				outputTokens: 0,
				totalCostUsd: 0,
				completedRuns: 0,
				failedRuns: 0,
			};
			this.usageByWorkspace.set(workspaceId, cur);
		}
		return cur;
	}

	private canDispatch(workspaceId: string, provider: string, now: number): boolean {
		if (this.globalActive >= this.config.maxGlobalConcurrent) return false;
		const providerActive = this.activeByProvider.get(provider) ?? 0;
		if (providerActive >= this.getProviderLimit(provider)) return false;
		const wsActive = this.activeByWorkspace.get(workspaceId) ?? 0;
		if (wsActive >= this.config.maxPerWorkspaceConcurrent) return false;
		const cd = this.cooldownByProvider.get(provider);
		if (cd && cd.until > now) return false;
		return true;
	}

	private allocateSlot(workspaceId: string, provider: string): () => void {
		this.globalActive += 1;
		this.activeByProvider.set(provider, (this.activeByProvider.get(provider) ?? 0) + 1);
		this.activeByWorkspace.set(workspaceId, (this.activeByWorkspace.get(workspaceId) ?? 0) + 1);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.globalActive = Math.max(0, this.globalActive - 1);
			const nextProv = Math.max(0, (this.activeByProvider.get(provider) ?? 1) - 1);
			if (nextProv === 0) this.activeByProvider.delete(provider);
			else this.activeByProvider.set(provider, nextProv);

			const nextWs = Math.max(0, (this.activeByWorkspace.get(workspaceId) ?? 1) - 1);
			if (nextWs === 0) this.activeByWorkspace.delete(workspaceId);
			else this.activeByWorkspace.set(workspaceId, nextWs);

			this.drain();
		};
	}

	private drain(): void {
		const now = Date.now();
		for (let i = 0; i < this.queue.length; ) {
			const entry = this.queue[i];
			if (!this.canDispatch(entry.workspaceId, entry.provider, now)) {
				i += 1;
				continue;
			}
			this.queue.splice(i, 1);
			if (entry.signal && entry.onAbort) {
				entry.signal.removeEventListener("abort", entry.onAbort);
			}
			try {
				this.assertWithinBudget(entry.workspaceId);
			} catch (err) {
				entry.reject(err instanceof Error ? err : new Error(String(err)));
				continue;
			}
			const release = this.allocateSlot(entry.workspaceId, entry.provider);
			entry.resolve(release);
		}
		this.scheduleNextCooldownWakeup();
	}

	private scheduleNextCooldownWakeup(): void {
		if (this.queue.length === 0) return;
		const now = Date.now();
		let earliest = Number.POSITIVE_INFINITY;
		for (const entry of this.queue) {
			const cd = this.cooldownByProvider.get(entry.provider);
			if (cd && cd.until > now && cd.until < earliest) {
				earliest = cd.until;
			}
		}
		if (Number.isFinite(earliest)) {
			this.scheduleWakeup(Math.max(50, earliest - now + 10));
		}
	}

	private scheduleWakeup(delayMs: number): void {
		if (this.wakeupTimer) {
			clearTimeout(this.wakeupTimer);
		}
		this.wakeupTimer = setTimeout(() => {
			this.wakeupTimer = null;
			this.drain();
		}, delayMs);
		this.wakeupTimer.unref();
	}
}

export const sharedRunScheduler = new RunScheduler();
