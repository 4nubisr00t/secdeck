import { ignoreExpectedError } from "./ignore-expected-error.js";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Api, Model } from "@mariozechner/pi-ai";
import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import {
	type AgentSession,
	AuthStorage,
	ModelRegistry,
	SessionManager,
	type ToolDefinition,
	estimateTokens,
} from "@mariozechner/pi-coding-agent";
import {
	STREAM_RETRY_DELAYS_MS,
	isTransientStreamError,
} from "../hanako/lib/pi-sdk/stream-guard.js";
import { AgentSessionFactory } from "./agent-factory.js";
import { ApprovalGateway } from "./approval-gateway.js";
import { BgProcessManager } from "./bg-process-manager.js";
import { BrowserManager } from "./browser-manager.js";
import { PI_AGENT_DIR } from "./config.js";
import {
	type SessionRow,
	type WorkspaceRow,
	deleteSessionRow,
	getAppSetting,
	getSessionById,
	getSubagentRunById,
	getWorkspaceById,
	insertSession,
	listDeferredTasksBySession,
	listSessionsByWorkspace,
	listSubagentRunsBySession,
	listWorkspaces,
	touchSession,
	updateSession,
} from "./db.js";
import { DeferredResultCoordinator } from "./deferred-coordinator.js";
import { ExecutionBackendManager } from "./execution-backend.js";
import { FoxProfileManager } from "./foxprofile-manager.js";
import { KbManager } from "./kb-manager.js";
import { McpManager } from "./mcp-manager.js";
import { MonitorManager } from "./monitor-manager.js";
import { OpsGraphManager } from "./ops-graph.js";
import { ProviderManager } from "./provider-manager.js";
import { PtySessionManager } from "./pty-session-manager.js";
import {
	getEffectiveRoleProfile,
	isLocalOnlyProvider,
	resolveModelForTier,
} from "./role-profiles.js";
import {
	type ExportBundleResult,
	type SessionExportOptions,
	exportSessionBundle,
} from "./session-exporter.js";
import { acquireSessionLock } from "./session-lock.js";
import { SkillRegistry } from "./skill-registry.js";
import { SessionStreamStore } from "./stream-store.js";
import { abortAllActiveSubagents, createSubagentTools } from "./subagent-runner.js";
import { aggregateUsageTree, type TreeUsageSummary } from "./agent-tree/usage.js";
import { listActiveNodes, syncSessionSubagentsModel, touchNodeMeaningful } from "./agent-tree/node-registry.js";
import { WarBoardManager, renderWarBoard } from "./agent-tree/war-board.js";
import { scheduleParentWake } from "./agent-tree/parent-wake.js";
import type { SubagentRunnerDeps } from "./agent-tree/types.js";
import { asProviderError, classifyProviderFailure, sanitizeProviderMessage } from "./runtime/provider-errors.js";
import { disposeAllWorkspaceTerminals } from "./terminal-manager.js";
import { extractLatestTodosFromMessages } from "./todo-tool.js";
import { ToolpackManager } from "./toolpack-manager.js";
import { type OpsGraphDeltaPatch, WorkspaceEventBus } from "./runtime/event-bus.js";
import { recordToolExecutionReceipt } from "./runtime/evidence-gate.js";
import { sharedRunScheduler } from "./runtime/run-scheduler.js";
import { RunTraceRecorder } from "./runtime/trace-recorder.js";
import type {
	ContextUsageEstimate,
	ModelSummary,
	SkillSummary,
	WorkspaceSessionSearchResult,
} from "./types-runtime.js";
import { getWorkspaceSessionsDir } from "./workspace-manager.js";

export type {
	ContextUsageEstimate,
	ModelSummary,
	SkillSummary,
	WorkspaceSessionSearchResult,
};

/** Non-urgent Root War Board wakes are coalesced behind this cooldown measured from the Root's last activity. */
export const ROOT_NON_URGENT_WAKE_COOLDOWN_MS = 30_000;
/** Urgent reasons bypass the cooldown; `child_settled` is urgent only when meta.status === "failed". */
const URGENT_WAKE_REASONS = new Set(["agent_help", "loop_stall", "child_settled"]);
const SUPERSEDABLE_WAKE_REASONS = new Set(["high_value_fact", "agent_message", "stall"]);

interface ActiveSessionEntry {
	sessionId: string;
	workspaceId: string;
	agentSession: AgentSession;
	sessionManager: SessionManager;
	subscribers: Set<(event: unknown) => void>;
	unsubscribePi: () => void;
}

export class SessionRuntimeManager {
	readonly authStorage: AuthStorage;
	readonly modelRegistry: ModelRegistry;
	readonly approvalGateway = new ApprovalGateway();
	readonly streamStore = new SessionStreamStore();
	readonly deferredCoordinator = new DeferredResultCoordinator();
	readonly foxProfileManager = new FoxProfileManager();
	readonly mcpManager = new McpManager();
	readonly browserManager = new BrowserManager();
	readonly providerManager = new ProviderManager();
	readonly skillRegistry = new SkillRegistry();
	readonly kbManager = new KbManager();
	readonly opsGraph = new OpsGraphManager();
	readonly toolpackManager = new ToolpackManager();
	readonly executionBackend = new ExecutionBackendManager();
	readonly eventBus = new WorkspaceEventBus();
	readonly runScheduler = sharedRunScheduler;
	readonly bgProcessManager: BgProcessManager;
	readonly monitorManager: MonitorManager;
	readonly ptySessionManager = new PtySessionManager();
	readonly agentFactory: AgentSessionFactory;
	readonly warBoard: WarBoardManager;

	private active = new Map<string, ActiveSessionEntry>();
	private loading = new Map<string, Promise<ActiveSessionEntry>>();
	private retryAbortControllers = new Map<string, AbortController>();
	private abortedSessions = new Set<string>();
	private lastHumanPromptAt = new Map<string, number>();
	private pendingRootWakes = new Map<
		string,
		{ workspaceId: string; reason: string; meta: Record<string, unknown>; at: number }
	>();
	/** Timestamp of the Root's last completed activity (prompt / wake / deferred delivery), per session. */
	private lastRootActivityAt = new Map<string, number>();
	/** Single-flight cooldown flush timers for coalesced non-urgent Root wakes, per session. */
	private wakeCooldownTimers = new Map<string, ReturnType<typeof setTimeout>>();
	/** Cooldown for non-urgent Root wakes (overridable in tests). */
	rootNonUrgentWakeCooldownMs: number = ROOT_NON_URGENT_WAKE_COOLDOWN_MS;
	private patrolTimer: ReturnType<typeof setInterval> | null = null;

	constructor() {
		fs.mkdirSync(PI_AGENT_DIR, { recursive: true });
		this.authStorage = AuthStorage.create(path.join(PI_AGENT_DIR, "auth.json"));
		this.modelRegistry = ModelRegistry.create(this.authStorage, path.join(PI_AGENT_DIR, "models.json"));
		this.providerManager.applyToRegistry(this.authStorage, this.modelRegistry);
		this.mcpManager.setFoxProfileManager(this.foxProfileManager);

		// Hydrate persisted concurrency scheduler limits (including per-provider overrides) on boot
		const savedSched = getAppSetting<Record<string, unknown>>("runtime_scheduler_config");
		if (savedSched && typeof savedSched === "object") {
			this.runScheduler.updateConfig(savedSched);
		}

		this.bgProcessManager = new BgProcessManager({
			deferredCoordinator: this.deferredCoordinator,
		});
		this.monitorManager = new MonitorManager({
			executionBackend: this.executionBackend,
			deferredCoordinator: this.deferredCoordinator,
		});

		this.agentFactory = new AgentSessionFactory({
			authStorage: this.authStorage,
			modelRegistry: this.modelRegistry,
			approvalGateway: this.approvalGateway,
			executionBackend: this.executionBackend,
			skillRegistry: this.skillRegistry,
			toolpackManager: this.toolpackManager,
			opsGraph: this.opsGraph,
			kbManager: this.kbManager,
			browserManager: this.browserManager,
			foxProfileManager: this.foxProfileManager,
			mcpManager: this.mcpManager,
			bgProcessManager: this.bgProcessManager,
			monitorManager: this.monitorManager,
			ptySessionManager: this.ptySessionManager,
			broadcastWorkspaceEvent: (workspaceId, event) => this.broadcastWorkspaceEvent(workspaceId, event),
			handleProviderFailure: (input) => this.handleProviderFailureForSession(input),
		});
		this.warBoard = new WarBoardManager({
			wakeRoot: (workspaceId, sessionId, reason, board, meta) =>
				this.emitWarBoardWake(workspaceId, sessionId, reason, board, meta),
			isRootIdle: (sessionId) => this.isRootIdle(sessionId),
			getPatrolConfig: (sessionId) => {
				const row = getSessionById(sessionId);
				return {
					enabled: Boolean(row?.autonomous_patrol),
					intervalMs: row?.patrol_interval_ms || 180_000,
				};
			},
			getActiveChildCount: (sessionId) =>
				listSubagentRunsBySession(sessionId).filter((r) => ["running", "waiting_children"].includes(r.status)).length,
			// Hierarchy routing for stalls: a depth>=2 node wakes its DIRECT parent run; only a dead/missing
			// parent returns false so the caller falls back to waking Root.
			notifyChildStall: (active, meta) => {
				const parentRunId = active.parentRunId;
				if (!parentRunId) return false;
				const parent = getSubagentRunById(parentRunId);
				if (!parent || !["waiting_children", "completed", "running"].includes(parent.status)) return false;
				scheduleParentWake(
					this.buildParentWakeDeps(active.workspaceId, active.parentSessionId),
					parentRunId,
					`[子节点卡顿告警] run=${active.runId} 已连续 ${String(meta.turns ?? active.turns)} 轮无 Fact/子分支进展，请巡视并纠偏或收尾。`,
				);
				return true;
			},
		});
		this.patrolTimer = setInterval(() => {
			try {
				this.warBoard.tickPatrolAll();
			} catch (err) {
				console.warn("[session-runtime] war-board patrol tick failed", err instanceof Error ? err.message : String(err));
			}
		}, 15_000);
		this.patrolTimer.unref?.();

		this.deferredCoordinator.setDeliverHandler(async (parentSessionId, message) => {
			// Dedupe: same runId just landed a flag then completed -> deferred_result supersedes the queued war-board wake.
			const pendingWake = this.pendingRootWakes.get(parentSessionId);
			if (pendingWake && message.includes("<deferred_result")) {
				const wakeRunId = typeof pendingWake.meta.runId === "string" ? pendingWake.meta.runId : "";
				const within60s = Date.now() - pendingWake.at < 60_000;
				const superseded = SUPERSEDABLE_WAKE_REASONS.has(String(pendingWake.reason || ""));
				if (wakeRunId && within60s && superseded && message.includes(`(${wakeRunId})`)) {
					this.pendingRootWakes.delete(parentSessionId);
					this.clearWakeCooldownTimer(parentSessionId);
				}
			}
			const entry = await this.getOrLoadSession(parentSessionId);
			if (entry.agentSession.isStreaming) throw new Error("session busy; deferred batch stays queued");
			await entry.agentSession.prompt(message);
			this.markRootActivity(parentSessionId);
		});
		this.deferredCoordinator.setIsSessionBusy((sessionId) => this.isSessionBusy(sessionId));
		this.deferredCoordinator.start();
	}

	listModels(): ModelSummary[] {
		return this.providerManager.listChatModels(this.modelRegistry);
	}

	async warmupSkills(workspaceId: string): Promise<number> {
		this.skillRegistry.ensureSeeded();
		return this.skillRegistry.listWorkspaceSkillBundles(workspaceId).skills.length;
	}

	refreshWorkspaceSessions(workspaceId: string): void {
		for (const entry of this.active.values()) {
			if (entry.workspaceId !== workspaceId || entry.agentSession.isStreaming) continue;
			if (entry.subscribers.size === 0) {
				this.disposeSession(entry.sessionId);
				continue;
			}
			// Reload in-place preserving live WebSocket subscribers so settings/toolpack/backend changes
			// take effect immediately without silently dropping connected clients.
			this.reloadSessionPreservingSubscribers(entry.sessionId).catch(() => {});
		}
	}

	private async reloadSessionPreservingSubscribers(sessionId: string): Promise<ActiveSessionEntry> {
		const entry = this.active.get(sessionId);
		if (!entry) return this.getOrLoadSession(sessionId);

		const preservedSubs = new Set(entry.subscribers);
		entry.unsubscribePi();
		entry.subscribers.clear();
		entry.agentSession.dispose();
		this.active.delete(sessionId);

		const reloadPromise = this.loadSessionInternal(sessionId, preservedSubs).finally(() => {
			this.loading.delete(sessionId);
		});
		this.loading.set(sessionId, reloadPromise);
		const reloaded = await reloadPromise;

		const snapshot = {
			type: "session_snapshot",
			state: this.getSessionSnapshot(reloaded),
			pendingApprovals: this.approvalGateway.listPendingForSession(sessionId),
			subagents: listSubagentRunsBySession(sessionId),
			deferredTasks: listDeferredTasksBySession(sessionId),
			bufferedEvents: [],
		};
		for (const sub of reloaded.subscribers) {
			try {
				sub(snapshot);
			} catch (err) {
				console.warn("[session-runtime] reloaded session subscriber threw", err instanceof Error ? err.message : String(err));
			}
		}
		return reloaded;
	}

	createSessionRecord(workspace: WorkspaceRow, title?: string, roleProfile = "worker"): SessionRow {
		const sessionsDir = getWorkspaceSessionsDir(workspace);
		fs.mkdirSync(sessionsDir, { recursive: true });
		const sm = SessionManager.create(workspace.root_dir, sessionsDir);
		const sessionFile = sm.getSessionFile() || path.join(sessionsDir, `${Date.now()}.jsonl`);
		const profile = getEffectiveRoleProfile(roleProfile);
		const tierModel = resolveModelForTier(this.modelRegistry, profile.defaultTier);

		let finalTitle = title?.trim() || "";
		if (!finalTitle) {
			const existing = listSessionsByWorkspace(workspace.id, true);
			const now = new Date();
			const hh = String(now.getHours()).padStart(2, "0");
			const mm = String(now.getMinutes()).padStart(2, "0");
			finalTitle = `会话 #${existing.length + 1} · ${hh}:${mm}`;
		}

		return insertSession({
			workspace_id: workspace.id,
			title: finalTitle,
			session_file: sessionFile,
			provider: tierModel?.provider ?? workspace.default_provider,
			model: tierModel?.id ?? workspace.default_model,
			thinking_level: workspace.default_thinking || "medium",
			role_profile: profile.id,
		});
	}

	forkSession(sessionId: string, title?: string): SessionRow {
		const release = acquireSessionLock(sessionId, "fork");
		try {
			const source = getSessionById(sessionId);
			if (!source) throw new Error(`Session not found: ${sessionId}`);
			const ws = getWorkspaceById(source.workspace_id);
			if (!ws) throw new Error(`Workspace not found: ${source.workspace_id}`);

			const sessionsDir = getWorkspaceSessionsDir(ws);
			fs.mkdirSync(sessionsDir, { recursive: true });

			let targetFile: string;
			if (source.session_file && fs.existsSync(source.session_file)) {
				const forkedSm = SessionManager.forkFrom(source.session_file, ws.root_dir, sessionsDir);
				targetFile = forkedSm.getSessionFile() || path.join(sessionsDir, `fork_${Date.now()}.jsonl`);
			} else {
				const newSm = SessionManager.create(ws.root_dir, sessionsDir);
				targetFile = newSm.getSessionFile() || path.join(sessionsDir, `fork_${Date.now()}.jsonl`);
			}

			const forkTitle = title?.trim() || `${source.title} (Fork)`;
			return insertSession({
				workspace_id: ws.id,
				title: forkTitle,
				session_file: targetFile,
				provider: source.provider,
				model: source.model,
				thinking_level: source.thinking_level,
				role_profile: source.role_profile,
			});
		} finally {
			release();
		}
	}

	broadcastWorkspaceEvent(workspaceId: string, event: unknown): void {
		if (event && typeof event === "object" && !Array.isArray(event)) {
			const rec = event as Record<string, unknown>;
			if (rec.type === "board_fact_committed" && typeof rec.runId === "string" && rec.runId) {
				touchNodeMeaningful(rec.runId);
				const kind = String(rec.kind || "");
				const factRun = getSubagentRunById(rec.runId);
				if (factRun?.parent_run_id) {
					// depth>=2 leaf: its direct parent Sub-Root aggregates; Root is notified ONLY for an explicit help request.
					scheduleParentWake(
						this.buildParentWakeDeps(workspaceId, factRun.parent_session_id),
						factRun.parent_run_id,
						`[子节点黑板事件] ${kind}: ${String(rec.title || "")} (${String(rec.nodeId || "")})`,
					);
					if (kind === "help") {
						this.warBoard.notifyAgentMessage(rec.runId, `[HELP] ${String(rec.title || "")}`);
					}
					const envelope = this.eventBus.publish(workspaceId, event);
					this.emitEnvelopeToSubscribers(workspaceId, envelope.event);
					return;
				}
				if (kind === "help") {
					this.warBoard.notifyAgentMessage(rec.runId, `[HELP] ${String(rec.title || "")}`);
				} else {
					this.warBoard.notifyFact({
						workspaceId,
						sessionId: typeof rec.sessionId === "string" ? rec.sessionId : null,
						runId: rec.runId,
						kind,
						nodeId: typeof rec.nodeId === "string" ? rec.nodeId : undefined,
					});
				}
			}
			if (rec.type === "loop_stall" && typeof rec.runId === "string" && rec.runId) {
				const stalledRun = getSubagentRunById(rec.runId);
				if (stalledRun?.parent_run_id) {
					scheduleParentWake(
						this.buildParentWakeDeps(workspaceId, stalledRun.parent_session_id),
						stalledRun.parent_run_id,
						`[循环/卡顿告警] run=${rec.runId} tool=${String(rec.toolName || "-")} count=${String(rec.count ?? "?")}`,
					);
					const envelope = this.eventBus.publish(workspaceId, event);
					this.emitEnvelopeToSubscribers(workspaceId, envelope.event);
					return;
				}
				this.warBoard.notifyLoopStall(rec.runId, {
					toolName: typeof rec.toolName === "string" ? rec.toolName : undefined,
					argsPrefix: typeof rec.argsPrefix === "string" ? rec.argsPrefix : undefined,
					count: typeof rec.count === "number" ? rec.count : undefined,
					errorSignature: typeof rec.errorSignature === "string" ? rec.errorSignature : undefined,
				});
			}
		}
		const envelope = this.eventBus.publish(workspaceId, event);
		this.emitEnvelopeToSubscribers(workspaceId, envelope.event);
	}

	private emitEnvelopeToSubscribers(workspaceId: string, event: unknown): void {
		for (const entry of this.active.values()) {
			if (entry.workspaceId !== workspaceId) continue;
			for (const cb of entry.subscribers) {
				try {
					cb(event);
				} catch (err) {
					console.warn("[session-runtime] session event subscriber threw", err instanceof Error ? err.message : String(err));
				}
			}
		}
	}

	private buildParentWakeDeps(workspaceId: string, parentSessionId: string): SubagentRunnerDeps {
		return this.createSubagentRunnerDeps({ workspaceId, parentSessionId });
	}

	/** Live SessionManager of a loaded Root/parent session, used by fork snapshots. */
	getParentSessionManager(sessionId: string): SessionManager | undefined {
		return this.active.get(sessionId)?.sessionManager;
	}

	isRootIdle(sessionId: string): boolean {
		if (this.loading.has(sessionId)) return false;
		const entry = this.active.get(sessionId);
		if (entry?.agentSession.isStreaming) return false;
		const lastHuman = this.lastHumanPromptAt.get(sessionId) ?? 0;
		return Date.now() - lastHuman > 5_000;
	}

	/** Busy probe for DeferredResultCoordinator (streaming / loading = queue batches, never followUp-drip). */
	isSessionBusy(sessionId: string): boolean {
		if (this.loading.has(sessionId)) return true;
		const entry = this.active.get(sessionId);
		return Boolean(entry?.agentSession.isStreaming);
	}

	/** Used by send_message for direct child -> parent live steering, or cold wake when idle. */
	async wakeSession(sessionId: string, message: string): Promise<void> {
		const entry = await this.getOrLoadSession(sessionId);
		await entry.agentSession.prompt(message, entry.agentSession.isStreaming ? { streamingBehavior: "steer" } : undefined);
		this.markRootActivity(sessionId);
	}

	/** Root just completed a turn/wake: push the cooldown + patrol clocks forward for this session only. */
	private markRootActivity(sessionId: string, now = Date.now()): void {
		this.lastRootActivityAt.set(sessionId, now);
		this.warBoard.touchPatrolActivity(sessionId, now);
	}

	private isUrgentWake(reason: string, meta?: Record<string, unknown>): boolean {
		if (reason === "child_settled") return meta?.status === "failed";
		return URGENT_WAKE_REASONS.has(reason);
	}

	private clearWakeCooldownTimer(sessionId: string): void {
		const timer = this.wakeCooldownTimers.get(sessionId);
		if (timer) {
			clearTimeout(timer);
			this.wakeCooldownTimers.delete(sessionId);
		}
	}

	private scheduleRootWakeCooldownFlush(sessionId: string, delayMs: number): void {
		if (this.wakeCooldownTimers.has(sessionId)) return;
		const timer = setTimeout(() => {
			this.wakeCooldownTimers.delete(sessionId);
			this.flushPendingRootWakes(sessionId);
		}, Math.max(0, delayMs));
		timer.unref?.();
		this.wakeCooldownTimers.set(sessionId, timer);
	}

	private async emitWarBoardWake(
		workspaceId: string,
		sessionId: string,
		reason: string,
		_board: string,
		meta?: Record<string, unknown>,
	): Promise<void> {
		// Lazy War Board: only the latest queued wake per session is kept (new event overwrites old queue);
		// renderWarBoard() runs at delivery time so the snapshot is never stale.
		if (this.isSessionBusy(sessionId) || !this.isRootIdle(sessionId)) {
			this.pendingRootWakes.set(sessionId, { workspaceId, reason, meta: meta ?? {}, at: Date.now() });
			return;
		}
		await this.deliverWarBoardWake(sessionId, { workspaceId, reason, meta: meta ?? {}, at: Date.now() });
	}

	private flushPendingRootWakes(sessionId: string): void {
		const slot = this.pendingRootWakes.get(sessionId);
		if (!slot) return;
		void this.deliverWarBoardWake(sessionId, slot).catch((err) => {
			console.warn("[session-runtime] pending war-board wake failed", err instanceof Error ? err.message : String(err));
		});
	}

	private async deliverWarBoardWake(
		sessionId: string,
		slot: { workspaceId: string; reason: string; meta: Record<string, unknown>; at: number },
	): Promise<void> {
		let entry = this.active.get(sessionId);
		if (!entry) {
			try {
				entry = await this.getOrLoadSession(sessionId);
			} catch (err) {
				console.warn("[session-runtime] failed to load session for war-board wake", err instanceof Error ? err.message : String(err));
				return;
			}
		}
		if (!entry || entry.agentSession.isStreaming || !this.isRootIdle(sessionId)) {
			if (!this.pendingRootWakes.has(sessionId)) this.pendingRootWakes.set(sessionId, slot);
			return;
		}
		// Non-urgent wakes (high_value_fact / agent_message / stall / patrol / healthy child_settled) are merged
		// into one pending slot and delivered only after the cooldown measured from the Root's last activity.
		if (!this.isUrgentWake(slot.reason, slot.meta)) {
			const lastActivity = this.lastRootActivityAt.get(sessionId) ?? 0;
			const remaining = lastActivity + this.rootNonUrgentWakeCooldownMs - Date.now();
			if (lastActivity > 0 && remaining > 0) {
				this.pendingRootWakes.set(sessionId, slot);
				this.scheduleRootWakeCooldownFlush(sessionId, remaining);
				return;
			}
		}
		this.pendingRootWakes.delete(sessionId);
		this.clearWakeCooldownTimer(sessionId);
		const board = renderWarBoard(slot.workspaceId, sessionId);
		this.broadcastWorkspaceEvent(slot.workspaceId, {
			type: "war_board_wake",
			workspaceId: slot.workspaceId,
			sessionId,
			reason: slot.reason,
			meta: slot.meta,
			board,
		});
		const message = `[Root War Board wake · ${slot.reason}]\n${board}`;
		try {
			await entry.agentSession.prompt(message);
			this.markRootActivity(sessionId);
		} catch (err) {
			console.warn("[session-runtime] best-effort war-board wake prompt failed", err instanceof Error ? err.message : String(err));
			if (!this.pendingRootWakes.has(sessionId)) this.pendingRootWakes.set(sessionId, slot);
		}
	}

	updateSessionPatrol(
		sessionId: string,
		patch: { autonomousPatrol?: boolean | number; patrolIntervalMs?: number },
	): SessionRow | undefined {
		const row = getSessionById(sessionId);
		if (!row) return undefined;
		const enabled =
			patch.autonomousPatrol !== undefined ? Boolean(patch.autonomousPatrol) : Boolean(row.autonomous_patrol);
		const intervalRaw = patch.patrolIntervalMs ?? row.patrol_interval_ms ?? 180_000;
		const intervalMs = Number.isFinite(intervalRaw) ? Math.max(10_000, Math.floor(intervalRaw)) : 180_000;
		const updated = updateSession(sessionId, {
			autonomous_patrol: enabled ? 1 : 0,
			patrol_interval_ms: intervalMs,
		});
		this.warBoard.configurePatrolSession(sessionId, enabled, intervalMs);
		const entry = this.active.get(sessionId);
		if (entry) {
			for (const cb of entry.subscribers) {
				try {
					cb({ type: "session_patrol_updated", session: updated });
				} catch (err) {
					console.warn("[session-runtime] patrol-updated subscriber threw", err instanceof Error ? err.message : String(err));
				}
			}
		}
		return updated;
	}

	getAggregatedUsage(sessionId: string): TreeUsageSummary {
		const entry = this.active.get(sessionId);
		let rootStats: unknown = null;
		if (entry) {
			try {
				rootStats = entry.agentSession.getSessionStats();
			} catch {
				rootStats = null;
			}
		}
		return aggregateUsageTree(sessionId, rootStats);
	}

	getActiveToolNames(sessionId: string): string[] {
		const entry = this.active.get(sessionId);
		try {
			const names = entry?.agentSession.getActiveToolNames?.() ?? [];
			return Array.isArray(names) ? names.map(String) : [];
		} catch {
			return [];
		}
	}

	handleProviderFailureForSession(input: {
		provider?: string | null;
		model?: string | null;
		error: unknown;
		workspaceId?: string;
		sessionId?: string;
	}): ReturnType<ProviderManager["handleRuntimeFailure"]> | undefined {
		if (!input.provider) return undefined;
		const result = this.providerManager.handleRuntimeFailure(this.authStorage, this.modelRegistry, {
			provider: input.provider,
			model: input.model ?? undefined,
			error: input.error,
		});
		if (result.rotated && result.event && !result.deduplicated) {
			const row = input.sessionId ? getSessionById(input.sessionId) : undefined;
			const workspaceId = input.workspaceId ?? row?.workspace_id;
			if (workspaceId) {
				this.broadcastWorkspaceEvent(workspaceId, {
					...result.event,
					workspaceId,
					sessionId: input.sessionId ?? null,
				});
			}
		}
		return result;
	}

	/** Shared deps factory for HTTP routes launching/continuing canvas branch subagents. */
	createSubagentRunnerDeps(opts: {
		workspaceId: string;
		parentSessionId: string;
		parentRunId?: string | null;
		depth?: number;
		ownerLeaderId?: string | null;
	}): import("./agent-tree/node-launcher.js").SubagentRunnerDeps {
		return {
			workspaceId: opts.workspaceId,
			parentSessionId: opts.parentSessionId,
			parentRunId: opts.parentRunId ?? null,
			depth: opts.depth,
			ownerLeaderId: opts.ownerLeaderId ?? null,
			agentFactory: this.agentFactory,
			deferredCoordinator: this.deferredCoordinator,
			emitToParent: (event) => this.broadcastWorkspaceEvent(opts.workspaceId, event),
			broadcastWorkspaceEvent: (workspaceId, event) => this.broadcastWorkspaceEvent(workspaceId, event),
			skillRegistry: this.skillRegistry,
			getParentSessionManager: (sessionId) => this.getParentSessionManager(sessionId),
			wakeSession: (sessionId, message) => this.wakeSession(sessionId, message),
			onChildSettled: (run) => this.warBoard.notifyChildSettled(run),
			onAgentMessage: (fromRunId, message) => this.warBoard.notifyAgentMessage(fromRunId, message),
			onProviderFailure: (input) =>
				this.handleProviderFailureForSession({ ...input, workspaceId: opts.workspaceId, sessionId: opts.parentSessionId }),
		};
	}

	broadcastWorkspaceDelta(workspaceId: string, patch: OpsGraphDeltaPatch): void {
		const envelope = this.eventBus.publishOpsDelta(workspaceId, patch);
		for (const entry of this.active.values()) {
			if (entry.workspaceId !== workspaceId) continue;
			for (const cb of entry.subscribers) {
				try {
					cb(envelope.event);
				} catch (err) {
					console.warn("[session-runtime] session event subscriber threw", err instanceof Error ? err.message : String(err));
				}
			}
		}
	}

	/** Publish a FoxProfile event to every workspace bound to that profile. */
	broadcastFoxprofileEvent(profileName: string, event: Record<string, unknown>): void {
		const name = String(profileName || "").trim();
		if (!name) return;
		const all = listWorkspaces();
		const bound = all.filter((ws) => String(ws.foxprofile_name || "").trim() === name);
		const targets = bound.length > 0 ? bound : all;
		for (const ws of targets) {
			this.broadcastWorkspaceEvent(ws.id, {
				...event,
				workspaceId: ws.id,
				profileName: name,
			});
		}
	}

	async getOrLoadSession(sessionId: string): Promise<ActiveSessionEntry> {
		const existing = this.active.get(sessionId);
		if (existing) return existing;

		const inflight = this.loading.get(sessionId);
		if (inflight) return inflight;

		const promise = this.loadSessionInternal(sessionId).finally(() => {
			this.loading.delete(sessionId);
		});
		this.loading.set(sessionId, promise);
		return promise;
	}

	private async loadSessionInternal(
		sessionId: string,
		preservedSubscribers?: Set<(event: unknown) => void>,
	): Promise<ActiveSessionEntry> {
		const row = getSessionById(sessionId);
		if (!row) throw new Error(`Session not found: ${sessionId}`);
		const ws = getWorkspaceById(row.workspace_id);
		if (!ws) throw new Error(`Workspace not found for session: ${row.workspace_id}`);

		const sessionsDir = getWorkspaceSessionsDir(ws);
		fs.mkdirSync(sessionsDir, { recursive: true });

		const sessionManager = fs.existsSync(row.session_file)
			? SessionManager.open(row.session_file, sessionsDir, ws.root_dir)
			: SessionManager.create(ws.root_dir, sessionsDir);

		const effectiveFile = sessionManager.getSessionFile();
		if (effectiveFile && effectiveFile !== row.session_file) {
			updateSession(row.id, { session_file: effectiveFile });
		}

		const subscribers = preservedSubscribers ?? new Set<(event: unknown) => void>();
		const emit = (event: unknown) => {
			this.streamStore.recordEvent(row.id, event);
			for (const cb of subscribers) {
				try {
					cb(event);
				} catch (err) {
					console.warn("[session-runtime] session event subscriber threw", err instanceof Error ? err.message : String(err));
				}
			}
		};

		const orchestrationTools: ToolDefinition[] = createSubagentTools({
			workspaceId: ws.id,
			parentSessionId: row.id,
			agentFactory: this.agentFactory,
			deferredCoordinator: this.deferredCoordinator,
			emitToParent: emit,
			broadcastWorkspaceEvent: (workspaceId, event) => this.broadcastWorkspaceEvent(workspaceId, event),
			skillRegistry: this.skillRegistry,
			getParentSessionManager: (sessionId) => this.getParentSessionManager(sessionId),
			wakeSession: (sessionId, message) => this.wakeSession(sessionId, message),
			onChildSettled: (run) => this.warBoard.notifyChildSettled(run),
			onAgentMessage: (fromRunId, message) => this.warBoard.notifyAgentMessage(fromRunId, message),
			onProviderFailure: (input) =>
				this.handleProviderFailureForSession({ ...input, workspaceId: ws.id, sessionId: row.id }),
		});

		const { session: agentSession } = await this.agentFactory.createSession({
			mode: "main",
			workspace: ws,
			sessionId: row.id,
			subagentRunId: null,
			sessionManager,
			emit,
			getRoleProfileId: () => getSessionById(row.id)?.role_profile || "general",
			provider: row.provider || ws.default_provider,
			modelId: row.model || ws.default_model,
			thinkingLevel: (row.thinking_level as ThinkingLevel | null) || (ws.default_thinking as ThinkingLevel | null) || "medium",
			extraTools: orchestrationTools,
		});

		let activeTrace: RunTraceRecorder | null = null;
		const toolStartTimes = new Map<string, number>();

		const unsubscribePi = agentSession.subscribe((event) => {
			if (event.type === "agent_start") {
				activeTrace = new RunTraceRecorder(ws, `${row.id}_${Date.now()}`);
				toolStartTimes.clear();
				activeTrace.append({
					kind: "run_start",
					detail: {
						sessionId: row.id,
						roleProfile: getSessionById(row.id)?.role_profile || "general",
					},
				});
			} else if (event.type === "tool_execution_start") {
				const ev = event as { toolCallId?: string; toolName?: string };
				if (ev.toolCallId) toolStartTimes.set(ev.toolCallId, Date.now());
				activeTrace?.append({ kind: "tool_start", toolName: ev.toolName || "unknown" });
			} else if (event.type === "tool_execution_end") {
				const ev = event as {
					toolCallId?: string;
					toolName?: string;
					isError?: boolean;
					result?: { content?: Array<{ text?: string }> };
				};
				const startedAt = ev.toolCallId ? toolStartTimes.get(ev.toolCallId) : undefined;
				if (ev.toolCallId) toolStartTimes.delete(ev.toolCallId);
				const outText = Array.isArray(ev.result?.content)
					? ev.result!.content.map((c) => c?.text || "").join("\n")
					: "";
				recordToolExecutionReceipt({
					workspaceId: ws.id,
					sessionId: row.id,
					toolName: ev.toolName || "unknown",
					outputText: outText,
					isError: Boolean(ev.isError),
				});
				activeTrace?.append({
					kind: "tool_end",
					toolName: ev.toolName || "unknown",
					isError: Boolean(ev.isError),
					durationMs: startedAt ? Date.now() - startedAt : undefined,
				});
			} else if (event.type === "agent_end") {
				touchSession(row.id);
				const updatedFile = agentSession.sessionFile;
				if (updatedFile && updatedFile !== row.session_file) {
					updateSession(row.id, { session_file: updatedFile });
				}
				const stats = agentSession.getSessionStats();
				if (activeTrace) {
					activeTrace.append({
						kind: "usage_snapshot",
						inputTokens: stats?.tokens?.input ?? 0,
						outputTokens: stats?.tokens?.output ?? 0,
						cacheReadTokens: stats?.tokens?.cacheRead ?? 0,
						cacheWriteTokens: stats?.tokens?.cacheWrite ?? 0,
						costUsd: stats?.cost ?? 0,
					});
					activeTrace.append({ kind: "run_end" });
					activeTrace = null;
				}
				emit({
					type: "usage_updated",
					contextUsage: buildContextUsage(agentSession),
					stats,
				});
				// Session turn ended: release coalesced deferred batches as ONE merged wakeup.
				// Slight defer lets Pi flip `isStreaming` to false before the busy probe runs.
				const idleNotifyTimer = setTimeout(() => {
					try {
						this.deferredCoordinator.notifySessionIdle(row.id);
					} catch (err) {
						console.warn("[session-runtime] deferred idle notify failed", err instanceof Error ? err.message : String(err));
					}
				}, 40);
				idleNotifyTimer.unref?.();
				const timer = setTimeout(() => this.flushPendingRootWakes(row.id), 150);
				timer.unref?.();
			}
			emit(event);
		});

		// Disable Pi's built-in silent auto-retry in memory only (never persisted to settings.json).
		// The harness owns retries so frontend clients receive cancellable `stream_retry` events.
		try {
			agentSession.settingsManager.applyOverrides({ retry: { enabled: false } });
		} catch (err) {
			ignoreExpectedError("session-runtime: retry override API unavailable", err);
		}

		const entry: ActiveSessionEntry = {
			sessionId: row.id,
			workspaceId: ws.id,
			agentSession,
			sessionManager,
			subscribers,
			unsubscribePi,
		};
		this.active.set(row.id, entry);
		this.warBoard.configurePatrolSession(
			row.id,
			Boolean(row.autonomous_patrol),
			row.patrol_interval_ms || 180_000,
		);
		return entry;
	}

	/**
	 * Instant (~2-5ms) read-only snapshot from SQLite + persisted JSONL session file
	 * for cold sessions not yet warmed in memory. Lets the UI render conversation history
	 * immediately while the full AgentSession + MCP tools warm in the background.
	 */
	getFastSessionSnapshot(sessionId: string): Record<string, unknown> | null {
		if (this.active.has(sessionId)) return null;
		const row = getSessionById(sessionId);
		if (!row) return null;
		const ws = getWorkspaceById(row.workspace_id);
		if (!ws) return null;

		let messages: unknown[] = [];
		if (row.session_file && fs.existsSync(row.session_file)) {
			try {
				const sessionsDir = getWorkspaceSessionsDir(ws);
				const sm = SessionManager.open(row.session_file, sessionsDir, ws.root_dir);
				messages = sm.buildSessionContext().messages;
			} catch {
				messages = readPersistedSessionMessages(row.session_file);
			}
		}

		const targetProvider = row.provider || ws.default_provider || null;
		const targetModelId = row.model || ws.default_model || null;
		const resolvedModel =
			targetProvider && targetModelId
				? this.modelRegistry.find(targetProvider, targetModelId)
				: undefined;

		return {
			type: "session_snapshot",
			preliminary: true,
			state: {
				sessionId: row.id,
				workspaceId: row.workspace_id,
				title: row.title ?? "新会话",
				roleProfile: row.role_profile || "general",
				autonomousPatrol: Boolean(row.autonomous_patrol),
				patrolIntervalMs: row.patrol_interval_ms || 180000,
				isStreaming: false,
				thinkingLevel:
					(row.thinking_level as ThinkingLevel | null) ||
					(ws.default_thinking as ThinkingLevel | null) ||
					"medium",
				model: resolvedModel
					? {
							provider: resolvedModel.provider,
							id: resolvedModel.id,
							name: resolvedModel.name,
							reasoning: Boolean(resolvedModel.reasoning),
						}
					: targetProvider && targetModelId
						? { provider: targetProvider, id: targetModelId, name: targetModelId, reasoning: false }
						: null,
				messages,
				contextUsage: null,
				stats: null,
				todos: extractLatestTodosFromMessages(messages),
			},
			pendingApprovals: this.approvalGateway.listPendingForSession(sessionId),
			subagents: listSubagentRunsBySession(sessionId),
			deferredTasks: listDeferredTasksBySession(sessionId),
			bufferedEvents: [],
			workspaceEventSeq: this.eventBus.getLatestSeq(row.workspace_id),
		};
	}

	async subscribe(sessionId: string, listener: (event: unknown) => void): Promise<() => void> {
		const entry = await this.getOrLoadSession(sessionId);
		entry.subscribers.add(listener);
		listener({
			type: "session_snapshot",
			state: this.getSessionSnapshot(entry),
			pendingApprovals: this.approvalGateway.listPendingForSession(sessionId),
			subagents: listSubagentRunsBySession(sessionId),
			deferredTasks: listDeferredTasksBySession(sessionId),
			bufferedEvents: entry.agentSession.isStreaming ? this.streamStore.getBufferedEvents(sessionId) : [],
			workspaceEventSeq: this.eventBus.getLatestSeq(entry.workspaceId),
		});
		return () => {
			entry.subscribers.delete(listener);
		};
	}

	getSessionSnapshot(entry: ActiveSessionEntry) {
		const s = entry.agentSession;
		const row = getSessionById(entry.sessionId);
		return {
			sessionId: entry.sessionId,
			workspaceId: entry.workspaceId,
			title: row?.title ?? "新会话",
			roleProfile: row?.role_profile || "general",
			autonomousPatrol: Boolean(row?.autonomous_patrol),
			patrolIntervalMs: row?.patrol_interval_ms || 180000,
			isStreaming: s.isStreaming,
			thinkingLevel: s.thinkingLevel,
			model: s.model
				? { provider: s.model.provider, id: s.model.id, name: s.model.name, reasoning: s.model.reasoning }
				: null,
			messages: s.messages,
			contextUsage: buildContextUsage(s),
			stats: s.getSessionStats(),
			todos: extractLatestTodosFromMessages(s.messages),
		};
	}

	async getHistory(sessionId: string) {
		const entry = await this.getOrLoadSession(sessionId);
		return this.getSessionSnapshot(entry);
	}

	async sendPrompt(
		sessionId: string,
		text: string,
		streamingBehavior?: "steer" | "followUp",
		images?: Array<{ type: "image"; data: string; mimeType: string }>,
	): Promise<void> {
		const entry = await this.getOrLoadSession(sessionId);
		const row = getSessionById(sessionId);
		if (row && (row.title === "New Session" || row.title === "新会话" || !row.title.trim()) && text.trim()) {
			const autoTitle = text.trim().replace(/\s+/g, " ").slice(0, 48);
			updateSession(sessionId, { title: autoTitle });
		}
		touchSession(sessionId);
		this.lastHumanPromptAt.set(sessionId, Date.now());
		this.pendingRootWakes.delete(sessionId);
		this.abortedSessions.delete(sessionId);
		// A fresh prompt supersedes any pending retry backoff for this session.
		this.cancelPendingRetry(sessionId);
		const opts: {
			streamingBehavior?: "steer" | "followUp";
			images?: Array<{ type: "image"; data: string; mimeType: string }>;
		} = {};
		if (streamingBehavior) opts.streamingBehavior = streamingBehavior;
		if (images && images.length > 0) opts.images = images;
		const promptOptions = Object.keys(opts).length > 0 ? opts : undefined;
		await this.executePromptWithRetries(entry, sessionId, text, promptOptions);
		this.markRootActivity(sessionId);
	}

	private async executePromptWithRetries(
		entry: ActiveSessionEntry,
		sessionId: string,
		text: string,
		opts: { streamingBehavior?: "steer" | "followUp"; images?: Array<{ type: "image"; data: string; mimeType: string }> } | undefined,
	): Promise<void> {
		const MAX_RETRIES = 2;
		let attempt = 0;
		let lastThrown: unknown = null;
		let failure: string | null = null;
		let promptApplied = false;

		try {
			await entry.agentSession.prompt(text, opts);
			promptApplied = true;
		} catch (err) {
			lastThrown = err;
			failure = err instanceof Error ? err.message : String(err);
		}
		if (!failure) failure = extractAgentErrorMessage(entry.agentSession);

		const isTransientProviderFailure = (reason: string | null): boolean => {
			if (!reason) return false;
			return classifyProviderFailure(reason).retryable || isTransientStreamError(reason);
		};
		let rotatedOnce = false;
		while (failure && attempt < MAX_RETRIES && !this.isRetryCancelled(sessionId) && !this.abortedSessions.has(sessionId)) {
			if (/\babort(?:ed|ing|error)?\b/i.test(failure)) break;
			let shouldRetry = isTransientProviderFailure(failure);
			if (!shouldRetry && !rotatedOnce) {
				const cls = classifyProviderFailure(failure, entry.agentSession.model?.contextWindow);
				if (cls.category === "auth" || cls.category === "billing_quota") {
					rotatedOnce = true;
					const rotation = await this.handleProviderFailureForSession({
						provider: entry.agentSession.model?.provider,
						model: entry.agentSession.model?.id,
						error: failure,
						workspaceId: entry.workspaceId,
						sessionId,
					});
					if (rotation?.rotated && rotation.toProvider && rotation.toModel) {
						const nextModel = this.modelRegistry.find(rotation.toProvider, rotation.toModel);
						if (nextModel) {
							try {
								await entry.agentSession.setModel(nextModel);
								shouldRetry = true;
							} catch (err) {
								console.warn("[session-runtime] failed to switch model during retry; keeping original failure", err instanceof Error ? err.message : String(err));
							}
						}
					}
				}
			}
			if (!shouldRetry) break;
			attempt += 1;
			const delayMs =
				STREAM_RETRY_DELAYS_MS[Math.min(attempt - 1, STREAM_RETRY_DELAYS_MS.length - 1)] ?? 4000;
			this.emitSessionEvent(entry, {
				type: "stream_retry",
				sessionId,
				attempt,
				maxAttempts: MAX_RETRIES,
				reason: sanitizeProviderMessage(failure),
				delayMs,
			});
			const proceeded = await this.waitForRetryBackoff(sessionId, delayMs);
			if (!proceeded) {
				// User aborted during backoff: stop immediately and never retry.
				return;
			}
			lastThrown = null;
			try {
				if (!promptApplied) {
					// Preflight throw before any user message entered the agent transcript.
					await entry.agentSession.prompt(text, opts);
					promptApplied = true;
				} else {
					// Retry the same turn without duplicating the user message.
					stripTrailingErrorAssistant(entry.agentSession);
					await entry.agentSession.agent.continue();
					await new Promise((resolve) => setTimeout(resolve, 0));
				}
			} catch (err) {
				lastThrown = err;
				failure = err instanceof Error ? err.message : String(err);
				continue;
			}
			failure = extractAgentErrorMessage(entry.agentSession);
		}

		if (this.abortedSessions.has(sessionId)) {
			return;
		}
		if (failure && lastThrown) {
			const classification = classifyProviderFailure(failure, entry.agentSession.model?.contextWindow);
			if (!classification.retryable || attempt >= MAX_RETRIES) {
				throw asProviderError(lastThrown, entry.agentSession.model?.contextWindow);
			}
		}
	}

	private isRetryCancelled(sessionId: string): boolean {
		const controller = this.retryAbortControllers.get(sessionId);
		return Boolean(controller?.signal.aborted);
	}

	private cancelPendingRetry(sessionId: string): void {
		const controller = this.retryAbortControllers.get(sessionId);
		if (controller) {
			controller.abort();
			this.retryAbortControllers.delete(sessionId);
		}
	}

	private waitForRetryBackoff(sessionId: string, delayMs: number): Promise<boolean> {
		return new Promise((resolve) => {
			const controller = new AbortController();
			this.retryAbortControllers.set(sessionId, controller);
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | null = null;
			const finish = (proceeded: boolean) => {
				if (settled) return;
				settled = true;
				if (timer) clearTimeout(timer);
				controller.signal.removeEventListener("abort", onAbort);
				if (this.retryAbortControllers.get(sessionId) === controller) {
					this.retryAbortControllers.delete(sessionId);
				}
				resolve(proceeded);
			};
			const onAbort = () => finish(false);
			if (controller.signal.aborted) {
				finish(false);
				return;
			}
			controller.signal.addEventListener("abort", onAbort, { once: true });
			timer = setTimeout(() => finish(true), Math.max(0, delayMs));
		});
	}

	private emitSessionEvent(entry: ActiveSessionEntry, event: unknown): void {
		this.streamStore.recordEvent(entry.sessionId, event);
		for (const cb of entry.subscribers) {
			try {
				cb(event);
			} catch (err) {
				console.warn("[session-runtime] session event subscriber threw", err instanceof Error ? err.message : String(err));
			}
		}
	}

	async abort(sessionId: string): Promise<void> {
		const entry = this.active.get(sessionId);
		this.abortedSessions.add(sessionId);
		this.pendingRootWakes.delete(sessionId);
		this.clearWakeCooldownTimer(sessionId);
		this.approvalGateway.denyAllForSession(sessionId);
		this.cancelPendingRetry(sessionId);
		if (entry) {
			let timer: ReturnType<typeof setTimeout> | null = null;
			try {
				await Promise.race([
					entry.agentSession.abort(),
					new Promise<void>((resolve) => {
						timer = setTimeout(resolve, 1500);
						timer.unref?.();
					}),
				]);
			} catch (err) {
				console.warn("[session-runtime] abort raised error", err instanceof Error ? err.message : String(err));
			} finally {
				if (timer) clearTimeout(timer);
			}
			this.emitSessionEvent(entry, { type: "stream_aborted", sessionId });
		}
	}

	/**
	 * Live-steer any currently streaming main session in a workspace (e.g. when
	 * the operator drops a canvas Hint or Verdict on a node that has no running
	 * branch subagent, using the canvas branch as a direct marker/reminder for
	 * the main session).
	 */
	async steerRunningWorkspaceMainSessions(
		workspaceId: string,
		message: string,
	): Promise<{ steered: boolean; steeredSessionIds: string[] }> {
		const steeredSessionIds: string[] = [];
		for (const entry of this.active.values()) {
			if (entry.workspaceId !== workspaceId) continue;
			if (!entry.agentSession.isStreaming) continue;
			try {
				await entry.agentSession.prompt(message, { streamingBehavior: "steer" });
				steeredSessionIds.push(entry.sessionId);
			} catch (err) {
				console.warn("[session-runtime] failed to steer running session", err instanceof Error ? err.message : String(err));
			}
		}
		return {
			steered: steeredSessionIds.length > 0,
			steeredSessionIds,
		};
	}

	async compact(sessionId: string) {
		const release = acquireSessionLock(sessionId, "compact");
		try {
			const entry = await this.getOrLoadSession(sessionId);
			await entry.agentSession.compact();
			const contextUsage = buildContextUsage(entry.agentSession);
			const stats = entry.agentSession.getSessionStats();
			for (const sub of entry.subscribers) {
				try {
					sub({ type: "usage_updated", contextUsage, stats });
				} catch (err) {
					console.warn("[session-runtime] usage-updated subscriber threw", err instanceof Error ? err.message : String(err));
				}
			}
			return { contextUsage, stats };
		} finally {
			release();
		}
	}

	async setModel(sessionId: string, provider: string, modelId: string): Promise<ModelSummary> {
		const entry = await this.getOrLoadSession(sessionId);
		const model = this.modelRegistry.find(provider, modelId);
		if (!model) {
			throw new Error(`Model not found: ${provider}/${modelId}`);
		}
		await entry.agentSession.setModel(model);
		updateSession(sessionId, { provider: model.provider, model: model.id });
		// M6C: every active subagent owned by THIS session follows the switch (other sessions untouched).
		await syncSessionSubagentsModel(sessionId, model);
		return {
			provider: model.provider,
			id: model.id,
			name: model.name || model.id,
			reasoning: Boolean(model.reasoning),
			input: Array.isArray(model.input) ? model.input : ["text"],
			contextWindow: model.contextWindow ?? 128000,
			hasAuth: this.modelRegistry.hasConfiguredAuth(model),
		};
	}

	/**
	 * M6C: after a provider/model registry edit, hot-refresh every loaded Root and live subagent whose model
	 * belongs to (or was invalidated by) that provider. Gentle hot-switch: in-flight HTTP turns are never killed;
	 * the fresh Model instance (new baseUrl / api / headers / maxTokens) takes effect on the next LLM request.
	 */
	async refreshProviderInLiveSessions(providerId: string): Promise<{ sessionsUpdated: number; subagentsUpdated: number }> {
		const pid = String(providerId || "").trim();
		let sessionsUpdated = 0;
		let subagentsUpdated = 0;
		if (!pid) return { sessionsUpdated, subagentsUpdated };
		const registry = this.modelRegistry;
		const available = () => registry.getAvailable();
		const pickFresh = (
			curProvider: string | null | undefined,
			curModelId: string | null | undefined,
			preferredProvider?: string,
		): Model<Api> | undefined => {
			// 1) exact same provider/model, refreshed instance from the latest registry
			const exact = curProvider && curModelId ? registry.find(curProvider, curModelId) : undefined;
			if (exact && registry.hasConfiguredAuth(exact)) return exact;
			// 2) old model deleted/disabled: first authenticated model of the SAME provider
			const sameProvider = curProvider ? available().find((m) => m.provider === curProvider) : undefined;
			if (sameProvider) return sameProvider;
			// 3) the edited provider's first available model (only when it differs from the caller's provider)
			if (preferredProvider && preferredProvider !== curProvider) {
				const preferred = available().find((m) => m.provider === preferredProvider);
				if (preferred) return preferred;
			}
			// 4) provider gone entirely: first non-local authenticated model
			return available().find((m) => !isLocalOnlyProvider(m.provider));
		};

		for (const entry of Array.from(this.active.values())) {
			const liveModel = entry.agentSession.model;
			const row = getSessionById(entry.sessionId);
			const curProvider = liveModel?.provider ?? row?.provider ?? null;
			const curModelId = liveModel?.id ?? row?.model ?? null;
			if (!curProvider && !curModelId) continue;
			const exact = curProvider && curModelId ? registry.find(curProvider, curModelId) : undefined;
			const exactUsable = Boolean(exact && registry.hasConfiguredAuth(exact));
			if (curProvider !== pid && exactUsable) continue;
			const freshModel = pickFresh(curProvider, curModelId, pid);
			if (!freshModel) continue;
			if (liveModel === freshModel) continue;
			try {
				await entry.agentSession.setModel(freshModel);
			} catch (err) {
				console.warn(
					`[session-runtime] hot refresh model failed for session ${entry.sessionId}`,
					err instanceof Error ? err.message : String(err),
				);
				continue;
			}
			updateSession(entry.sessionId, { provider: freshModel.provider, model: freshModel.id });
			this.emitSessionEvent(entry, {
				type: "session_model_changed",
				sessionId: entry.sessionId,
				model: {
					provider: freshModel.provider,
					id: freshModel.id,
					name: freshModel.name || freshModel.id,
					reasoning: Boolean(freshModel.reasoning),
				},
			});
			sessionsUpdated += 1;
		}

		for (const node of listActiveNodes()) {
			const nodeProvider = node.provider ?? null;
			const nodeModelId = node.modelId ?? null;
			const exact = nodeProvider && nodeModelId ? registry.find(nodeProvider, nodeModelId) : undefined;
			const exactUsable = Boolean(exact && registry.hasConfiguredAuth(exact));
			if (nodeProvider !== pid && exactUsable) continue;
			if (typeof node.setModel !== "function") continue;
			let freshModel: Model<Api> | undefined;
			const parentLive = this.active.get(node.parentSessionId)?.agentSession.model;
			const nodeProviderStillExists = Boolean(nodeProvider && registry.getAll().some((m) => m.provider === nodeProvider));
			// Prefer the owning session's freshly refreshed model instance, except when the subagent is pinned to
			// the edited provider (still present) while its parent session runs on a different provider.
			const preferParentModel =
				Boolean(parentLive && parentLive.provider === nodeProvider) || !nodeProviderStillExists || nodeProvider !== pid;
			if (preferParentModel && parentLive) {
				const parentModel = registry.find(parentLive.provider, parentLive.id);
				if (parentModel && registry.hasConfiguredAuth(parentModel)) freshModel = parentModel;
			}
			if (!freshModel) freshModel = pickFresh(nodeProvider, nodeModelId, pid);
			if (!freshModel) continue;
			try {
				await node.setModel(freshModel);
				subagentsUpdated += 1;
			} catch (err) {
				console.warn(
					`[session-runtime] hot refresh model failed for subagent ${node.runId}`,
					err instanceof Error ? err.message : String(err),
				);
			}
		}
		return { sessionsUpdated, subagentsUpdated };
	}

	async setThinkingLevel(sessionId: string, level: ThinkingLevel): Promise<ThinkingLevel> {
		const entry = await this.getOrLoadSession(sessionId);
		entry.agentSession.setThinkingLevel(level);
		updateSession(sessionId, { thinking_level: entry.agentSession.thinkingLevel });
		return entry.agentSession.thinkingLevel;
	}

	async setRoleProfile(
		sessionId: string,
		profileId: string,
	): Promise<{
		roleProfile: string;
		model: { provider: string; id: string; name: string; reasoning: boolean } | null;
	}> {
		const prevRow = getSessionById(sessionId);
		if (!prevRow) throw new Error(`Session not found: ${sessionId}`);
		const prevProfile = getEffectiveRoleProfile(prevRow.role_profile);
		const profile = getEffectiveRoleProfile(profileId);
		updateSession(sessionId, { role_profile: profile.id });
		const tierModel = resolveModelForTier(this.modelRegistry, profile.defaultTier);
		if (tierModel) {
			updateSession(sessionId, { provider: tierModel.provider, model: tierModel.id });
		}

		// Fast path: main sessions dynamically read `getRoleProfileId()` on every turn via
		// `turn-context.ts` and share identical toolsets/guards across archetypes. Updating DB
		// and live model in-place finishes in <5ms instead of tearing down and re-querying MCPs.
		const existing = this.active.get(sessionId);
		let activeModel = existing?.agentSession.model ?? null;
		if (existing) {
			if (tierModel) {
				await existing.agentSession.setModel(tierModel);
				activeModel = existing.agentSession.model ?? tierModel;
			}
			const topologyChanged = (prevProfile.id === "general") !== (profile.id === "general");
			const skillConfigChanged =
				prevProfile.skillMode !== profile.skillMode ||
				(profile.skillMode === "custom" &&
					prevProfile.customSkills.join(",") !== profile.customSkills.join(","));
			if ((topologyChanged || skillConfigChanged) && !existing.agentSession.isStreaming) {
				await this.reloadSessionPreservingSubscribers(sessionId).catch(() => {});
			}
		} else if (tierModel) {
			activeModel = tierModel;
		}

		return {
			roleProfile: profile.id,
			model: activeModel
				? {
						provider: activeModel.provider,
						id: activeModel.id,
						name: activeModel.name,
						reasoning: Boolean(activeModel.reasoning),
					}
				: null,
		};
	}

	/**
	 * Export persisted session + subagent logs in Markdown / HTML / JSON / JSONL format.
	 */
	exportSession(sessionId: string, options?: SessionExportOptions): ExportBundleResult {
		return exportSessionBundle(sessionId, options);
	}

	/**
	 * Export persisted JSONL session messages into a clean, structured Markdown document.
	 */
	exportSessionMarkdown(sessionId: string, options?: Omit<SessionExportOptions, "format">): string {
		return exportSessionBundle(sessionId, { ...options, format: "markdown" }).content;
	}

	/**
	 * Cross-session search across a workspace: matches session titles and persisted
	 * message content, returning a short context snippet around the first hit.
	 */
	searchWorkspaceSessions(workspaceId: string, query: string): WorkspaceSessionSearchResult[] {
		const needle = String(query || "").trim().toLowerCase();
		if (!needle) return [];
		const sessions = listSessionsByWorkspace(workspaceId, true);
		const results: WorkspaceSessionSearchResult[] = [];
		for (const session of sessions) {
			const title = session.title || "";
			const titleHit = title.toLowerCase().includes(needle);
			const messages = readPersistedSessionMessages(session.session_file);
			const fullText = buildSearchableSessionText(messages).replace(/\s+/g, " ").trim();
			const contentIndex = fullText.toLowerCase().indexOf(needle);
			const contentHit = contentIndex >= 0;
			if (!titleHit && !contentHit) continue;
			const snippet = contentHit
				? buildSearchSnippet(fullText, contentIndex, needle.length)
				: buildSearchSnippet(title, 0, needle.length);
			results.push({
				id: session.id,
				sessionId: session.id,
				workspaceId: session.workspace_id,
				title,
				archived: Boolean(session.archived),
				updatedAt: session.updated_at,
				matchedIn: titleHit && contentHit ? "title+content" : titleHit ? "title" : "content",
				snippet,
			});
			if (results.length >= 50) break;
		}
		results.sort((a, b) => b.updatedAt - a.updatedAt);
		return results;
	}

	disposeSession(sessionId: string): void {
		this.approvalGateway.denyAllForSession(sessionId);
		this.cancelPendingRetry(sessionId);
		this.clearWakeCooldownTimer(sessionId);
		this.pendingRootWakes.delete(sessionId);
		this.lastRootActivityAt.delete(sessionId);
		this.bgProcessManager.disposeSession(sessionId);
		this.monitorManager.disposeSession(sessionId);
		this.ptySessionManager.disposeSession(sessionId);
		this.streamStore.clear(sessionId);
		const entry = this.active.get(sessionId);
		if (!entry) return;
		entry.unsubscribePi();
		entry.subscribers.clear();
		entry.agentSession.dispose();
		this.active.delete(sessionId);
	}

	async shutdown(): Promise<void> {
		if (this.patrolTimer) {
			clearInterval(this.patrolTimer);
			this.patrolTimer = null;
		}
		this.bgProcessManager.shutdown();
		this.monitorManager.shutdown();
		this.ptySessionManager.shutdown();
		this.deferredCoordinator.stop();
		for (const sessionId of Array.from(this.retryAbortControllers.keys())) {
			this.cancelPendingRetry(sessionId);
		}
		for (const sessionId of Array.from(this.wakeCooldownTimers.keys())) {
			this.clearWakeCooldownTimer(sessionId);
		}
		this.pendingRootWakes.clear();
		await Promise.allSettled([abortAllActiveSubagents("Interrupted by server shutdown")]);
		for (const sessionId of Array.from(this.active.keys())) {
			this.disposeSession(sessionId);
		}
		this.loading.clear();
		this.eventBus.clearAll();
		this.runScheduler.shutdown();
		disposeAllWorkspaceTerminals();
		await Promise.allSettled([
			this.browserManager.closeAll(),
			this.mcpManager.disconnectAll(),
			this.foxProfileManager.shutdown(),
		]);
	}

	deleteSession(sessionId: string): boolean {
		const release = acquireSessionLock(sessionId, "delete");
		try {
			const row = getSessionById(sessionId);
			if (!row) return false;
			this.disposeSession(sessionId);
			const ok = deleteSessionRow(sessionId);
			if (ok && row.session_file && fs.existsSync(row.session_file)) {
				try {
					fs.unlinkSync(row.session_file);
				} catch (err) {
					ignoreExpectedError("session-runtime: unlink session file cleanup", err);
				}
			}
			return ok;
		} finally {
			release();
		}
	}
}

function buildContextUsage(agentSession: AgentSession): ContextUsageEstimate | null {
	let usage: { tokens: number | null; contextWindow: number; percent: number | null } | null | undefined;
	try {
		usage = agentSession.getContextUsage() ?? null;
	} catch {
		return null;
	}
	if (!usage) return null;
	let estimatedTokens = usage.tokens;
	if (estimatedTokens === null || estimatedTokens === undefined) {
		try {
			let sum = 0;
			for (const message of agentSession.messages) {
				sum += estimateTokens(message as Parameters<typeof estimateTokens>[0]);
			}
			estimatedTokens = sum;
		} catch {
			estimatedTokens = 0;
		}
	}
	const contextWindow = usage.contextWindow || 0;
	const estimated = Math.max(0, Math.round(Number(estimatedTokens) || 0));
	const ratio = contextWindow > 0 ? estimated / contextWindow : 0;
	const percent = usage.percent ?? (contextWindow > 0 ? ratio * 100 : null);
	return {
		tokens: usage.tokens,
		contextWindow,
		percent,
		estimatedTokens: estimated,
		ratio,
	};
}

function extractAgentErrorMessage(agentSession: AgentSession): string | null {
	const messages = agentSession.messages || [];
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i] as { role?: string; stopReason?: string; errorMessage?: string };
		if (!msg || msg.role !== "assistant") continue;
		if (msg.stopReason === "error" && typeof msg.errorMessage === "string" && msg.errorMessage.trim()) {
			return msg.errorMessage.trim();
		}
		return null;
	}
	return null;
}

function stripTrailingErrorAssistant(agentSession: AgentSession): void {
	const state = agentSession.agent.state;
	const messages = state.messages;
	if (!Array.isArray(messages) || messages.length === 0) return;
	const last = messages[messages.length - 1] as { role?: string; stopReason?: string };
	if (last?.role === "assistant" && last.stopReason === "error") {
		state.messages = messages.slice(0, -1);
	}
}

interface PersistedSessionMessage {
	role?: string;
	content?: unknown;
	summary?: string;
	command?: string;
	output?: string;
	toolName?: string;
	tool_name?: string;
	isError?: boolean;
	is_error?: boolean;
	errorMessage?: string;
	customType?: string;
	[key: string]: unknown;
}

interface ContentBlockLike {
	type?: string;
	text?: string;
	thinking?: string;
	name?: string;
	id?: string;
	arguments?: unknown;
	mimeType?: string;
}

function readPersistedSessionMessages(sessionFile: string): PersistedSessionMessage[] {
	if (!sessionFile || !fs.existsSync(sessionFile)) return [];
	let raw: string;
	try {
		raw = fs.readFileSync(sessionFile, "utf8");
	} catch {
		return [];
	}
	const messages: PersistedSessionMessage[] = [];
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
		const rec = parsed as Record<string, unknown>;
		if (rec.type === "message" && rec.message && typeof rec.message === "object") {
			messages.push(rec.message as PersistedSessionMessage);
		} else if (rec.type === "compaction" && typeof rec.summary === "string") {
			messages.push({ role: "compactionSummary", summary: rec.summary });
		} else if (typeof rec.role === "string") {
			messages.push(rec as PersistedSessionMessage);
		}
	}
	return messages;
}

function renderTextContent(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const raw of content) {
		if (typeof raw === "string") {
			if (raw.trim()) parts.push(raw.trim());
			continue;
		}
		if (!raw || typeof raw !== "object") continue;
		const block = raw as ContentBlockLike;
		if (block.type === "text" && typeof block.text === "string") {
			if (block.text.trim()) parts.push(block.text.trim());
		} else if (block.type === "image") {
			parts.push(`[Image / 图片: ${block.mimeType || "image"}]`);
		}
	}
	return parts.join("\n\n");
}

function extractMessageSearchText(message: PersistedSessionMessage): string {
	const role = String(message.role || "");
	if (role === "assistant") {
		const parts: string[] = [];
		const content = message.content;
		if (typeof content === "string") {
			if (content.trim()) parts.push(content.trim());
		} else if (Array.isArray(content)) {
			for (const raw of content) {
				if (typeof raw === "string") {
					if (raw.trim()) parts.push(raw.trim());
					continue;
				}
				if (!raw || typeof raw !== "object") continue;
				const block = raw as ContentBlockLike;
				if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
					parts.push(block.text.trim());
				} else if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
					parts.push(block.thinking.trim());
				} else if (block.type === "toolCall") {
					parts.push(`${block.name || "tool"} ${safeJsonStringify(block.arguments)}`);
				}
			}
		}
		if (typeof message.errorMessage === "string" && message.errorMessage.trim()) {
			parts.push(message.errorMessage.trim());
		}
		return parts.join("\n");
	}
	if (role === "toolResult" || role === "tool_result" || role === "user" || role === "custom") {
		return renderTextContent(message.content);
	}
	if (role === "bashExecution") {
		return `${message.command || ""}\n${message.output || ""}`;
	}
	if (role === "compactionSummary" || role === "branchSummary") {
		return String(message.summary || "");
	}
	return renderTextContent(message.content);
}

function safeJsonStringify(value: unknown): string {
	try {
		return JSON.stringify(value ?? {});
	} catch {
		return String(value ?? "");
	}
}

function buildSearchableSessionText(messages: PersistedSessionMessage[]): string {
	return messages
		.map((m) => extractMessageSearchText(m).trim())
		.filter(Boolean)
		.join("\n\n");
}

function buildSearchSnippet(text: string, index: number, matchLength: number): string {
	if (!text) return "";
	const radius = 60;
	const start = Math.max(0, index - radius);
	const end = Math.min(text.length, index + matchLength + 120);
	let snippet = text.slice(start, end).trim();
	if (start > 0) snippet = `...${snippet}`;
	if (end < text.length) snippet = `${snippet}...`;
	return snippet;
}
