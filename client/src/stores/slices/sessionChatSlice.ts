import { api } from "../../api";
import type {
	ApprovalRequest,
	AuditLog,
	Checkpoint,
	ContextUsageInfo,
	DeferredTask,
	OpsGraphSnapshot,
	SessionLiveStatus,
	SessionUsageStats,
	SubagentRun,
	ThinkingLevel,
	TodoItem,
} from "../../types";
import { applyStreamEventToTurns, messagesToTurns } from "../chat-helpers";
import type { OpsGraphDeltaPatch } from "../ops-delta";
import type { SessionChatSlice, WorkbenchSliceCreator } from "./types";

const CHAT_RETRY_FALLBACK_REASON = "流式响应中断，正在重试";
let opsGraphRefreshTimer: ReturnType<typeof setTimeout> | null = null;

const EMPTY_LIVE_STATUS: SessionLiveStatus = {
	streaming: false,
	activeSubagents: 0,
	pendingApprovals: 0,
	unreadDone: false,
};
const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set(["running", "waiting_children"]);
/** runId → 父会话 id（只登记活跃子代理运行，用于按会话精确计数）。 */
const activeRunSessionIds = new Map<string, string>();
const completedRunSeen = new Set<string>();
/** approvalId → 会话 id（把 approval_resolved 归位到对应会话）。 */
const approvalOwnerSessionIds = new Map<string, string>();

function isActiveRunStatus(status: unknown): boolean {
	return typeof status === "string" && ACTIVE_RUN_STATUSES.has(status);
}

function countActiveRunsForSession(sessionId: string): number {
	let count = 0;
	for (const sid of activeRunSessionIds.values()) {
		if (sid === sessionId) count += 1;
	}
	return count;
}

function syncActiveRunsFromSnapshot(sessionId: string, runs: SubagentRun[]): void {
	for (const [runId, sid] of [...activeRunSessionIds.entries()]) {
		if (sid === sessionId) activeRunSessionIds.delete(runId);
	}
	for (const run of runs) {
		if (run && run.id && isActiveRunStatus(run.status)) activeRunSessionIds.set(run.id, sessionId);
	}
}

function withLiveStatus(
	prev: Record<string, SessionLiveStatus>,
	sessionId: string,
	patch: Partial<SessionLiveStatus>,
): Record<string, SessionLiveStatus> {
	if (!sessionId) return prev;
	return { ...prev, [sessionId]: { ...(prev[sessionId] ?? EMPTY_LIVE_STATUS), ...patch } };
}

function scheduleOpsGraphRefresh(get: () => { refreshActiveOpsGraph: () => Promise<void> }): void {
	if (opsGraphRefreshTimer) clearTimeout(opsGraphRefreshTimer);
	opsGraphRefreshTimer = setTimeout(() => {
		opsGraphRefreshTimer = null;
		void get().refreshActiveOpsGraph();
	}, 120);
}

function filterSessionDeltaPatch(
	patch: OpsGraphDeltaPatch,
	activeSessionId: string | null,
	currentNodes: Array<{ id: string; session_id?: string | null; node_type: string; parent_scope_id?: string | null }>,
): OpsGraphDeltaPatch {
	if (!activeSessionId) return patch;
	const allowed = (n: { session_id?: string | null; node_type: string; parent_scope_id?: string | null }) =>
		n.session_id === activeSessionId || (n.node_type === "scope" && !n.parent_scope_id);
	const upsertNodes = (patch.upsertNodes ?? []).filter(allowed);
	const knownIds = new Set(currentNodes.map((n) => n.id));
	for (const n of upsertNodes) knownIds.add(n.id);
	const upsertEdges = (patch.upsertEdges ?? []).filter((e) => knownIds.has(e.source_id) && knownIds.has(e.target_id));
	return {
		...patch,
		...(patch.upsertNodes ? { upsertNodes } : {}),
		...(patch.upsertEdges ? { upsertEdges } : {}),
	};
}

function normalizeContextUsage(raw: unknown): ContextUsageInfo | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	const contextWindowRaw = Number(r.contextWindow ?? r.context_window ?? 0);
	const contextWindow = Number.isFinite(contextWindowRaw) && contextWindowRaw > 0 ? contextWindowRaw : 0;
	const tokensRaw = r.tokens ?? r.estimatedTokens ?? r.estimated_tokens;
	const tokens =
		typeof tokensRaw === "number" && Number.isFinite(tokensRaw) ? Math.max(0, Math.round(tokensRaw)) : null;
	const estimatedRaw = r.estimatedTokens ?? r.estimated_tokens ?? tokens ?? 0;
	const estimatedNum = Number(estimatedRaw);
	const estimatedTokens = Number.isFinite(estimatedNum) ? Math.max(0, Math.round(estimatedNum)) : 0;
	const ratioRaw = Number(r.ratio);
	const ratio =
		Number.isFinite(ratioRaw) && r.ratio !== undefined && r.ratio !== null
			? ratioRaw
			: contextWindow > 0
				? estimatedTokens / contextWindow
				: 0;
	const percentRaw = r.percent;
	const percent =
		typeof percentRaw === "number" && Number.isFinite(percentRaw)
			? percentRaw
			: contextWindow > 0
				? ratio * 100
				: null;
	return { estimatedTokens, contextWindow, ratio, tokens, percent };
}

export const createSessionChatSlice: WorkbenchSliceCreator<SessionChatSlice> = (set, get) => ({
	wsConnected: false,
	sessionLoading: false,
	turnsLoadedSessionId: null,
	turnsCache: {},
	currentModel: null,
	thinkingLevel: "medium",
	currentRoleProfile: "worker",
	isStreaming: false,
	streamingTurnId: null,
	turns: [],
	todos: [],
	contextUsage: null,
	sessionStats: null,
	pendingApprovals: [],
	subagents: [],
	activeSubagentRunId: null,
	subagentProgress: {},
	deferredTasks: [],
	streamRetryNotice: null,
	sessionLiveStatus: {},

	setWsConnected: (connected) => set({ wsConnected: connected }),
	resetSessionRuntimeState: (nextSessionId) =>
		set((s) => {
			const targetId = nextSessionId !== undefined ? nextSessionId : s.activeSessionId;
			const nextCache =
				s.turnsLoadedSessionId && s.turns.length > 0
					? { ...s.turnsCache, [s.turnsLoadedSessionId]: s.turns }
					: { ...s.turnsCache };
			const cacheKeys = Object.keys(nextCache);
			if (cacheKeys.length > 14) {
				for (const oldKey of cacheKeys.slice(0, cacheKeys.length - 14)) {
					if (oldKey !== targetId) delete nextCache[oldKey];
				}
			}
			const cached = targetId ? nextCache[targetId] : undefined;
			const liveCleared =
				targetId && s.sessionLiveStatus[targetId]?.unreadDone
					? withLiveStatus(s.sessionLiveStatus, targetId, { unreadDone: false })
					: s.sessionLiveStatus;
			return {
				turns: cached ?? [],
				turnsCache: nextCache,
				sessionLoading: Boolean(targetId && !cached),
				turnsLoadedSessionId: cached && targetId ? targetId : null,
				todos: [],
				contextUsage: null,
				activeSubagentRunId: null,
				sessionStats: null,
				subagents: [],
				subagentProgress: {},
				deferredTasks: [],
				pendingApprovals: [],
				streamingTurnId: null,
				isStreaming: false,
				streamRetryNotice: null,
				sessionLiveStatus: liveCleared,
			};
		}),

	handleWsMessage: (msg) => {
		const seqNum = typeof msg._seq === "number" ? msg._seq : null;
		const msgWsId = typeof msg.workspaceId === "string" ? msg.workspaceId : null;
		if (seqNum !== null && (!msgWsId || msgWsId === get().activeWsId)) {
			get().recordWorkspaceEventSeq(seqNum);
		}

		switch (msg.type) {
			case "stream_retry": {
				const attemptRaw = Number(msg.attempt);
				const maxAttemptsRaw = Number(msg.maxAttempts);
				const delayRaw = Number(msg.delayMs ?? msg.delay_ms);
				set({
					streamRetryNotice: {
						attempt: Number.isFinite(attemptRaw) && attemptRaw > 0 ? Math.floor(attemptRaw) : 1,
						maxAttempts:
							Number.isFinite(maxAttemptsRaw) && maxAttemptsRaw > 0
								? Math.floor(maxAttemptsRaw)
								: Math.max(1, Number.isFinite(attemptRaw) ? Math.floor(attemptRaw) : 1),
						reason:
							typeof msg.reason === "string" && msg.reason.trim()
								? msg.reason
								: typeof msg.error === "string" && msg.error.trim()
									? msg.error
									: typeof msg.message === "string" && msg.message.trim()
										? msg.message
										: CHAT_RETRY_FALLBACK_REASON,
						delayMs: Number.isFinite(delayRaw) && delayRaw > 0 ? Math.round(delayRaw) : 0,
					},
				});
				break;
			}
			case "context_usage": {
				const rawUsage = msg.contextUsage ?? msg.usage ?? msg;
				set({ contextUsage: normalizeContextUsage(rawUsage) });
				break;
			}
			case "session_model_changed": {
				const evSessionId = typeof msg.sessionId === "string" ? msg.sessionId : null;
				const activeId = get().activeSessionId;
				if (evSessionId && activeId && evSessionId !== activeId) break;
				const nextModel = msg.model as { provider: string; id: string; name?: string } | null | undefined;
				if (nextModel && typeof nextModel.provider === "string" && typeof nextModel.id === "string") {
					set({ currentModel: nextModel });
				}
				break;
			}
			case "session_snapshot": {
				const st = msg.state as {
					sessionId?: string;
					isStreaming: boolean;
					thinkingLevel: ThinkingLevel;
					roleProfile?: string;
					model: { provider: string; id: string; name?: string } | null;
					messages: unknown[];
					contextUsage?: ContextUsageInfo | null;
					stats?: SessionUsageStats | null;
					todos?: TodoItem[];
				};
				const activeId = get().activeSessionId;
				const snapSessionId = st.sessionId || activeId || null;
				if (snapSessionId && activeId && snapSessionId !== activeId) break;

				let turns = messagesToTurns(st.messages || []);
				let streamingTurnId: string | null = null;
				let isStreaming = Boolean(st.isStreaming);
				const buffered = (msg.bufferedEvents as Array<Record<string, unknown>> | undefined) || [];
				for (const b of buffered) {
					const next = applyStreamEventToTurns(turns, b, streamingTurnId);
					turns = next.turns;
					streamingTurnId = next.streamingTurnId;
					if (next.isStreaming !== undefined) isStreaming = next.isStreaming;
				}
				// If the session is actively streaming but bufferedEvents were empty or evicted before
				// the next delta arrives, attach a live placeholder bubble immediately so the UI shows
				// live progress and accepts incoming deltas without waiting for agent_end.
				if (isStreaming && !streamingTurnId) {
					const ensured = applyStreamEventToTurns(turns, { type: "agent_start" }, null);
					turns = ensured.turns;
					streamingTurnId = ensured.streamingTurnId;
				}
				const wsSeq = typeof msg.workspaceEventSeq === "number" ? msg.workspaceEventSeq : undefined;
				const snapshotApprovals = (msg.pendingApprovals as ApprovalRequest[]) || [];
				const snapshotSubagents = (msg.subagents as SubagentRun[]) || [];
				set((s) => {
					// If we already rendered identical turns (from cache or fast JSONL preview),
					// preserve the existing array reference to avoid re-mounting or flickering.
					let resolvedTurns = turns;
					if (
						snapSessionId &&
						s.turnsLoadedSessionId === snapSessionId &&
						!isStreaming &&
						s.turns.length === turns.length &&
						s.turns.length > 0
					) {
						const prevLast = s.turns[s.turns.length - 1];
						const nextLast = turns[turns.length - 1];
						if (
							prevLast.role === nextLast.role &&
							prevLast.text === nextLast.text &&
							(prevLast.thinking || "") === (nextLast.thinking || "") &&
							(prevLast.tools?.length || 0) === (nextLast.tools?.length || 0) &&
							!prevLast.isStreaming
						) {
							resolvedTurns = s.turns;
						}
					}
					const nextCache =
						snapSessionId && resolvedTurns.length > 0
							? { ...s.turnsCache, [snapSessionId]: resolvedTurns }
							: s.turnsCache;
					if (snapSessionId) {
						syncActiveRunsFromSnapshot(snapSessionId, snapshotSubagents);
						for (const apr of snapshotApprovals) {
							if (apr?.approvalId) approvalOwnerSessionIds.set(apr.approvalId, snapSessionId);
						}
					}
					const snapshotLive: SessionLiveStatus = {
						streaming: isStreaming,
						activeSubagents: snapSessionId ? countActiveRunsForSession(snapSessionId) : 0,
						pendingApprovals: snapshotApprovals.length,
						unreadDone: false,
					};
					return {
						sessionLoading: false,
						turnsLoadedSessionId: snapSessionId,
						turnsCache: nextCache,
						isStreaming,
						streamingTurnId,
						thinkingLevel: st.thinkingLevel || "medium",
						currentRoleProfile: st.roleProfile || "worker",
						currentModel: st.model || null,
						turns: resolvedTurns,
						todos: Array.isArray(st.todos) ? st.todos : [],
						contextUsage: st.contextUsage !== undefined ? normalizeContextUsage(st.contextUsage) : null,
						sessionStats: st.stats ?? null,
						pendingApprovals: snapshotApprovals,
						subagents: snapshotSubagents,
						deferredTasks: (msg.deferredTasks as DeferredTask[]) || [],
						streamRetryNotice: null,
						workspaceEventSeq: wsSeq !== undefined ? Math.max(s.workspaceEventSeq, wsSeq) : s.workspaceEventSeq,
						...(snapSessionId ? { sessionLiveStatus: { ...s.sessionLiveStatus, [snapSessionId]: snapshotLive } } : {}),
					};
				});
				break;
			}
			case "agent_start":
			case "message_start":
			case "message_update":
			case "tool_execution_start":
			case "tool_execution_update":
			case "tool_execution_end": {
				set((s) => {
					const next = applyStreamEventToTurns(s.turns, msg, s.streamingTurnId);
					const nextStreaming = next.isStreaming !== undefined ? next.isStreaming : s.isStreaming;
					const sid = s.activeSessionId;
					return {
						turns: next.turns,
						streamingTurnId: next.streamingTurnId,
						isStreaming: nextStreaming,
						...(msg.type === "message_update" ? { streamRetryNotice: null } : {}),
						...(sid
							? {
									sessionLiveStatus: withLiveStatus(s.sessionLiveStatus, sid, {
										streaming: nextStreaming,
										...(nextStreaming ? { unreadDone: false } : {}),
									}),
								}
							: {}),
					};
				});
				break;
			}
			case "stream_aborted": {
				set((s) => {
					const next = applyStreamEventToTurns(s.turns, { type: "agent_end" }, s.streamingTurnId);
					const sid = s.activeSessionId;
					return {
						turns: next.turns,
						turnsCache: sid && next.turns.length > 0 ? { ...s.turnsCache, [sid]: next.turns } : s.turnsCache,
						streamingTurnId: null,
						isStreaming: false,
						streamRetryNotice: null,
						...(sid
							? { sessionLiveStatus: withLiveStatus(s.sessionLiveStatus, sid, { streaming: false, unreadDone: false }) }
							: {}),
					};
				});
				break;
			}
			case "agent_end": {
				set((s) => {
					const next = applyStreamEventToTurns(s.turns, msg, s.streamingTurnId);
					const sid = s.activeSessionId;
					return {
						turns: next.turns,
						turnsCache: sid && next.turns.length > 0 ? { ...s.turnsCache, [sid]: next.turns } : s.turnsCache,
						streamingTurnId: null,
						isStreaming: false,
						streamRetryNotice: null,
						...(sid
							? { sessionLiveStatus: withLiveStatus(s.sessionLiveStatus, sid, { streaming: false, unreadDone: false }) }
							: {}),
					};
				});
				const wsId = get().activeWsId;
				if (wsId) {
					api
						.listSessions(wsId)
						.then((r) => set({ sessions: r.sessions }))
						.catch(() => {});
				}
				break;
			}
			case "approval_request": {
				const apr = msg.approval as ApprovalRequest;
				const ownerSessionId = apr?.sessionId || get().activeSessionId || "";
				if (apr?.approvalId && ownerSessionId) approvalOwnerSessionIds.set(apr.approvalId, ownerSessionId);
				set((s) => ({
					pendingApprovals: [...s.pendingApprovals, apr],
					...(ownerSessionId
						? {
								sessionLiveStatus: withLiveStatus(s.sessionLiveStatus, ownerSessionId, {
									pendingApprovals: (s.sessionLiveStatus[ownerSessionId]?.pendingApprovals ?? 0) + 1,
								}),
							}
						: {}),
				}));
				break;
			}
			case "approval_resolved": {
				const id = String(msg.approvalId);
				const ownerSessionId = approvalOwnerSessionIds.get(id) ?? get().activeSessionId ?? "";
				approvalOwnerSessionIds.delete(id);
				set((s) => ({
					pendingApprovals: s.pendingApprovals.filter((a) => a.approvalId !== id),
					...(ownerSessionId
						? {
								sessionLiveStatus: withLiveStatus(s.sessionLiveStatus, ownerSessionId, {
									pendingApprovals: Math.max(0, (s.sessionLiveStatus[ownerSessionId]?.pendingApprovals ?? 1) - 1),
								}),
							}
						: {}),
				}));
				break;
			}
			case "checkpoint_created": {
				const chk = msg.checkpoint as Checkpoint | undefined;
				if (chk) set((s) => ({ checkpoints: [chk, ...s.checkpoints].slice(0, 50) }));
				break;
			}
			case "subagent_progress": {
				const runId = String(msg.runId || "");
				if (!runId) break;
				set((s) => ({
					subagentProgress: {
						...s.subagentProgress,
						[runId]: {
							role: String(msg.role || "subagent"),
							toolName: String(msg.toolName || ""),
							eventType: String(msg.eventType || ""),
							...(msg.livePulse && typeof msg.livePulse === "object"
								? { livePulse: msg.livePulse as NonNullable<SessionChatSlice["subagentProgress"][string]["livePulse"]> }
								: {}),
						},
					},
				}));
				break;
			}
			case "subagent_event": {
				const run = msg.run as SubagentRun | undefined;
				if (!run) break;
				const runSessionId = run.parent_session_id || get().activeSessionId || "";
				const activeNow = isActiveRunStatus(run.status);
				if (activeNow) activeRunSessionIds.set(run.id, runSessionId);
				else activeRunSessionIds.delete(run.id);
				const freshCompletion = !activeNow && !completedRunSeen.has(run.id);
				if (freshCompletion) {
					completedRunSeen.add(run.id);
					if (completedRunSeen.size > 200) {
						const oldest = completedRunSeen.values().next().value;
						if (oldest !== undefined) completedRunSeen.delete(oldest);
					}
				}
				const markUnread = freshCompletion && Boolean(runSessionId) && runSessionId !== get().activeSessionId;
				set((s) => {
					const idx = s.subagents.findIndex((r) => r.id === run.id);
					const nextProgress = { ...s.subagentProgress };
					if (run.status !== "running") delete nextProgress[run.id];
					let nextSubagents: SubagentRun[];
					if (idx >= 0) {
						nextSubagents = [...s.subagents];
						nextSubagents[idx] = run;
					} else {
						nextSubagents = [run, ...s.subagents];
					}
					if (!runSessionId) return { subagents: nextSubagents, subagentProgress: nextProgress };
					return {
						subagents: nextSubagents,
						subagentProgress: nextProgress,
						sessionLiveStatus: withLiveStatus(s.sessionLiveStatus, runSessionId, {
							activeSubagents: countActiveRunsForSession(runSessionId),
							...(markUnread ? { unreadDone: true } : {}),
						}),
					};
				});
				break;
			}
			case "deferred_task_event": {
				const task = msg.task as DeferredTask | undefined;
				if (!task) break;
				set((s) => {
					const idx = s.deferredTasks.findIndex((t) => t.id === task.id);
					if (idx >= 0) {
						const copy = [...s.deferredTasks];
						copy[idx] = task;
						return { deferredTasks: copy };
					}
					return { deferredTasks: [task, ...s.deferredTasks] };
				});
				break;
			}
			case "audit_log": {
				const log = msg.log as AuditLog | undefined;
				if (log) set((s) => ({ auditLogs: [log, ...s.auditLogs].slice(0, 100) }));
				break;
			}
			case "todo_updated": {
				const todos = Array.isArray(msg.todos) ? (msg.todos as TodoItem[]) : [];
				set({ todos });
				break;
			}
			case "usage_updated": {
				set({
					contextUsage: normalizeContextUsage(msg.contextUsage),
					sessionStats: (msg.stats as SessionUsageStats | null) ?? null,
				});
				break;
			}
			case "branch_stream_event": {
				const nodeId = typeof msg.nodeId === "string" ? msg.nodeId : "";
				if (!nodeId) break;
				const wsId = typeof msg.workspaceId === "string" ? msg.workspaceId : "";
				if (wsId && get().activeWsId && wsId !== get().activeWsId) break;
				const ts =
					typeof msg.ts === "number"
						? msg.ts
						: typeof msg.timestamp === "number"
							? msg.timestamp
							: Date.now();
				get().ingestBranchStreamEvent({
					ts,
					workspaceId: wsId || get().activeWsId || "",
					nodeId,
					runId: typeof msg.runId === "string" ? msg.runId : "",
					eventType: typeof msg.eventType === "string" ? msg.eventType : "",
					...(typeof msg.toolName === "string" ? { toolName: msg.toolName } : {}),
					...(typeof msg.deltaText === "string" ? { deltaText: msg.deltaText } : {}),
					...(typeof msg.message === "string" ? { message: msg.message } : {}),
					...(typeof msg.deltaKind === "string" ? { deltaKind: msg.deltaKind } : {}),
				});
				break;
			}
			case "branch_event": {
				const wsId = typeof msg.workspaceId === "string" ? msg.workspaceId : get().activeWsId;
				if (!wsId || wsId !== get().activeWsId) break;
				const action = typeof msg.action === "string" ? msg.action : "";
				const nodeId = typeof msg.nodeId === "string" ? msg.nodeId : "";
				const runId = typeof msg.runId === "string" ? msg.runId : "";
				if (
					nodeId &&
					(action === "started" ||
						action === "continued" ||
						action === "completed" ||
						action === "failed" ||
						action === "aborted")
				) {
					const isTerminal = action === "completed" || action === "failed" || action === "aborted";
					set((s) => {
						const prev = s.branchLiveStreams[nodeId];
						if (isTerminal) {
							if (!prev) return {};
							if (runId && prev.runId && prev.runId !== runId) return {};
							return {
								branchLiveStreams: {
									...s.branchLiveStreams,
									[nodeId]: {
										...prev,
										isLive: false,
										activeTool: "",
										updatedAt: Date.now(),
									},
								},
							};
						}
						const sameRun = Boolean(prev && (!runId || prev.runId === runId));
						return {
							branchLiveStreams: {
								...s.branchLiveStreams,
								[nodeId]: {
									runId: runId || prev?.runId || "",
									isLive: true,
									activeTool: "",
									streamingText: sameRun && prev ? prev.streamingText : "",
									events: sameRun && prev ? prev.events : [],
									updatedAt: Date.now(),
								},
							},
						};
					});
				}
				if (get().opsGraphScope === "session") {
					void get().refreshActiveOpsGraph();
				} else if (msg.graph && typeof msg.graph === "object") {
					get().setOpsGraph(msg.graph as OpsGraphSnapshot);
				} else {
					api
						.getOpsGraph(wsId)
						.then((res) => {
							if (get().activeWsId === wsId && res.graph) {
								get().setOpsGraph(res.graph);
							}
						})
						.catch(() => {});
				}
				break;
			}
			case "ops_graph_delta": {
				if (msg.workspaceId === get().activeWsId && msg.patch && typeof msg.patch === "object") {
					const evSessionId = typeof msg.sessionId === "string" ? msg.sessionId : null;
					if (get().opsGraphScope === "session") {
						const activeSessionId = get().activeSessionId;
						if (evSessionId && activeSessionId && evSessionId !== activeSessionId) break;
						if (get().opsGraph && activeSessionId) {
							const filtered = filterSessionDeltaPatch(
								msg.patch as OpsGraphDeltaPatch,
								activeSessionId,
								get().opsGraph!.nodes,
							);
							get().applyOpsDelta(filtered);
						}
						scheduleOpsGraphRefresh(get);
					} else if (get().opsGraph) {
						get().applyOpsDelta(msg.patch as OpsGraphDeltaPatch);
					} else {
						void get().refreshActiveOpsGraph();
					}
				}
				break;
			}
			case "ops_graph_updated": {
				if (msg.workspaceId === get().activeWsId) {
					const evSessionId = typeof msg.sessionId === "string" ? msg.sessionId : null;
					if (get().opsGraphScope === "session") {
						const activeSessionId = get().activeSessionId;
						if (evSessionId && activeSessionId && evSessionId !== activeSessionId) break;
						const graph = msg.graph as OpsGraphSnapshot | undefined;
						const isThisSessionSlice =
							Boolean(evSessionId && activeSessionId && evSessionId === activeSessionId) &&
							Boolean(graph) &&
							graph!.nodes.every(
								(n) => n.session_id === activeSessionId || (n.node_type === "scope" && !n.parent_scope_id),
							);
						if (isThisSessionSlice) {
							get().setOpsGraph(graph!);
						} else {
							// Never overwrite the session canvas with a workspace-wide snapshot.
							scheduleOpsGraphRefresh(get);
						}
					} else if (msg.graph) {
						get().setOpsGraph(msg.graph as OpsGraphSnapshot);
					}
				}
				break;
			}
			case "model_changed": {
				const m = msg.model as { provider: string; id: string; name?: string };
				set({ currentModel: m });
				get().showToast(`已切换模型：${m.provider}/${m.id}`);
				break;
			}
			case "thinking_level_changed":
				set({ thinkingLevel: msg.level as ThinkingLevel });
				break;
			case "role_profile_changed": {
				const roleProfile = String(msg.roleProfile || "general");
				const model = msg.model as { provider: string; id: string; name?: string } | null | undefined;
				set((s) => ({
					currentRoleProfile: roleProfile,
					currentModel: model || s.currentModel,
				}));
				const modeLabel =
					roleProfile === "worker"
						? "单兵模式"
						: roleProfile === "general"
							? "集群模式"
							: get().roleProfiles.find((r) => r.id === roleProfile)?.name || roleProfile;
				get().showToast(
					model ? `已切换为${modeLabel}（${model.provider}/${model.id}）` : `已切换为${modeLabel}`,
				);
				break;
			}
			case "compacted": {
				if (msg.contextUsage !== undefined || msg.stats !== undefined) {
					set({
						contextUsage:
							msg.contextUsage !== undefined ? normalizeContextUsage(msg.contextUsage) : get().contextUsage,
						sessionStats: (msg.stats as SessionUsageStats | null) ?? get().sessionStats,
					});
				}
				get().showToast("上下文压缩完成");
				break;
			}
			case "error":
				set({ isStreaming: false, sessionLoading: false });
				get().showToast(`错误：${String(msg.message || "未知错误")}`);
				break;
		}
	},

	appendUserTurn: (text, images) =>
		set((s) => {
			const nextTurns = [
				...s.turns,
				{
					id: `u-${Date.now()}`,
					role: "user" as const,
					text,
					images: images && images.length > 0 ? images : undefined,
					timestamp: Date.now(),
				},
			];
			const sid = s.activeSessionId;
			return {
				turns: nextTurns,
				sessionLoading: false,
				turnsLoadedSessionId: sid,
				turnsCache: sid ? { ...s.turnsCache, [sid]: nextTurns } : s.turnsCache,
			};
		}),
	setSubagents: (fn) => set((s) => ({ subagents: fn(s.subagents) })),
	setActiveSubagentRunId: (activeSubagentRunId) => set({ activeSubagentRunId }),
	setCurrentRoleProfile: (currentRoleProfile) => set({ currentRoleProfile }),
	markSessionOpened: (sessionId) =>
		set((s) => {
			if (!sessionId) return {};
			const live = s.sessionLiveStatus[sessionId];
			if (!live || !live.unreadDone) return {};
			return { sessionLiveStatus: { ...s.sessionLiveStatus, [sessionId]: { ...live, unreadDone: false } } };
		}),
});
