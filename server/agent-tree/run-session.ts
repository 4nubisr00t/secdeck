import * as fs from "node:fs";
import * as path from "node:path";
import type { Api, Model } from "@mariozechner/pi-ai";
import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import type { SessionManager, ToolDefinition } from "@mariozechner/pi-coding-agent";
import {
	type SubagentRunRow,
	type WorkspaceRow,
	type OpsNodeRow,
	getOpsNodeById,
	getSubagentRunById,
	listActiveChildRuns,
	listOpsNodesByWorkspace,
	listSubagentRunsByScope,
	releaseOpsIntentClaim,
	updateOpsNodeRow,
	updateSubagentRun,
} from "../db.js";
import type { DeferredResultCoordinator } from "../deferred-coordinator.js";
import { recordToolExecutionReceipt } from "../runtime/evidence-gate.js";
import { classifyProviderFailure, sanitizeProviderMessage } from "../runtime/provider-errors.js";
import { sharedRunScheduler } from "../runtime/run-scheduler.js";
import { RunTraceRecorder } from "../runtime/trace-recorder.js";
import type { SkillTier } from "../skill-registry.js";
import { parseNodeMeta } from "./board-mirror.js";
import { buildToolBrief, cleanSettlementSummary, sanitizePulseText } from "./live-pulse.js";
import {
	type ActiveNodeHandle,
	type LivePulse,
	emptyUsage,
	ensureRuntimeStats,
	findNearestActiveAncestor,
	getActiveNode,
	normalizeUsage,
	clearPendingDeferredTask,
	recordRunUsage,
	registerActiveNode,
	unregisterActiveNode,
	updateActiveNode,
} from "./node-registry.js";
import {
	buildBranchStreamEvent,
	emitGraphUpdated,
	emitWorkspaceEvent,
	extractPlainAssistantText,
	extractLastAssistantOutcome,
	extractOrange,
	finalizeBoundNode,
	truncateSingleLine,
} from "./shared.js";
import { scheduleParentWake } from "./parent-wake.js";
import type { SubagentRunnerDeps } from "./types.js";

interface RunChildSessionOptions {
	deps: SubagentRunnerDeps;
	ws: WorkspaceRow;
	runRow: SubagentRunRow;
	nodeId: string | null;
	role: string;
	parentSessionId: string;
	sessionManager: SessionManager;
	initialPrompt: string;
	roleProfileId: string;
	workingDir: string;
	forkPrefixLen: number;
	hierarchyTier?: SkillTier;
	domain?: string;
	taskQuery?: string;
	focusPacks?: string[];
	extraTools?: ToolDefinition[];
	toolGroups?: ("source" | "ops" | "toolpack" | "kb" | "browser" | "mcp" | "todo")[];
	provider?: string;
	model?: string;
	/** Current session model (real-time source of truth) used as the first fallback inside agent-factory. */
	sessionFallbackModel?: { provider: string; modelId: string } | null;
	thinkingLevel?: string;
	readOnly?: boolean;
	timeoutMs: number;
	maxTurns?: number;
	maxTokens?: number;
	signal?: AbortSignal;
	deferredTaskId?: string | null;
}

export interface RunChildSessionResult {
	ok: boolean;
	runId: string;
	role: string;
	status: string;
	error: string;
	summary: string;
}

function renderCompletionReport(
	runRow: SubagentRunRow,
	status: string,
	summary: string,
	workingDir: string,
): string {
	const facts = listOpsNodesByWorkspace(runRow.workspace_id).filter((n) => {
		const m = parseNodeMeta(n);
		return m.fact === true && (m.runId === runRow.id || n.subagent_run_id === runRow.id);
	});
	const byKind = (kinds: string[]) => facts.filter((n) => kinds.includes(String(parseNodeMeta(n).kind || "")));
	const artifacts = new Set<string>();
	for (const n of facts) {
		const m = parseNodeMeta(n);
		for (const a of Array.isArray(m.artifacts) ? m.artifacts : []) artifacts.add(String(a));
	}
	if (workingDir) {
		try {
			const walk = (dir: string, depth: number) => {
				if (depth > 2 || artifacts.size >= 16) return;
				for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
					if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
					const full = path.join(dir, entry.name);
					if (entry.isDirectory()) walk(full, depth + 1);
					else if (artifacts.size < 16) artifacts.add(full);
				}
			};
			walk(workingDir, 0);
		} catch (err) {
			console.warn("[run-session] artifact scan of working dir failed", err instanceof Error ? err.message : String(err));
		}
	}
	const normalize = (nodes: OpsNodeRow[]) =>
		nodes.map((n) => {
			const m = parseNodeMeta(n);
			return `- [${m.kind || n.subtype}][${m.closure_state || n.status}] ${n.label}: ${n.summary || m.description || ""}`;
		});
	const deadEnds = byKind(["dead_end", "hypothesis"]).filter((n) => {
		const m = parseNodeMeta(n);
		return m.kind === "dead_end" || m.closure_state === "ruled_out";
	});
	const flags = byKind(["flag"]);
	const gaps = facts.filter((n) => parseNodeMeta(n).closure_state === "open_proof_gap");
	const others = facts.filter((n) => ![...deadEnds, ...flags, ...gaps].includes(n));
	const lines = [
		`== Completion report from ${runRow.role} (${runRow.id}) ==`,
		`Status: ${status === "completed" ? "SUCCESS" : "FAILED"}`,
		`Time: ${new Date().toISOString()}`,
		`Task: ${truncateSingleLine(runRow.task || "", 400)}`,
		`Scope: ${runRow.board_scope_id || "-"}`,
		`WorkingDir: ${workingDir || runRow.working_dir || "-"}`,
		"",
		"Summary:",
		summary || "(none)",
		"",
		"Authoritative board facts:",
		...(others.length ? normalize(others) : flags.length ? normalize(flags) : ["- (none)"]),
		"",
		"Dead ends / ruled out:",
		...(deadEnds.length ? normalize(deadEnds) : ["- (none)"]),
		"",
		"Flags (authoritative):",
		...(flags.length
			? flags.map((n) => `- [${parseNodeMeta(n).flag_status || "recorded"}] ${n.label}: ${n.summary}`)
			: ["- (none)"]),
		"",
		"Open proof gaps:",
		...(gaps.length ? normalize(gaps) : ["- (none)"]),
		"",
		"Output paths:",
		...(artifacts.size ? Array.from(artifacts).map((a) => `- ${a}`) : ["- (none recorded)"]),
	];
	return lines.join("\n");
}

export { renderCompletionReport };

function settleScopeNodeStatus(workspaceId: string, scopeId: string | null | undefined, finalStatus: string): void {
	if (!scopeId) return;
	const scopeNode = getOpsNodeById(scopeId);
	if (!scopeNode || scopeNode.node_type !== "scope" || !scopeNode.parent_scope_id) return;
	const stillActive = listSubagentRunsByScope(workspaceId, scopeId).some((r) =>
		["running", "waiting_children"].includes(r.status),
	);
	if (stillActive) return;
	const nextStatus =
		finalStatus === "completed" ? "completed" : finalStatus === "aborted" ? "failed" : finalStatus;
	updateOpsNodeRow(scopeNode.id, { status: nextStatus });
}

async function routeSettlementReport(
	deps: SubagentRunnerDeps,
	run: SubagentRunRow,
	report: string,
	hasDeferredTask = false,
): Promise<void> {
	// Direct parent exists -> coalesced route to that parent (never skips it while alive).
	if (run.parent_run_id) {
		scheduleParentWake(deps, run.parent_run_id, report);
		return;
	}
	// Root parent: completion wake is owned EXCLUSIVELY by DeferredResultCoordinator (no duplicate wake).
	if (hasDeferredTask) return;
	deps.emitToParent({ type: "subagent_completion_report", run, report });
}

export async function runSubagentSession(options: RunChildSessionOptions): Promise<RunChildSessionResult> {
	const { deps, ws, runRow, nodeId, role, sessionManager, workingDir } = options;
	const scheduledProvider = options.provider || runRow.provider || ws.default_provider || "default";
	return sharedRunScheduler.run(
		{ runId: runRow.id, workspaceId: ws.id, provider: scheduledProvider, priority: runRow.spawn_mode === "verify" ? 20 : 10, signal: options.signal },
		async (): Promise<RunChildSessionResult> => {
			const { session: childSession } = await deps.agentFactory.createSession({
				mode: "subagent",
				workspace: ws,
				sessionId: options.parentSessionId,
				subagentRunId: runRow.id,
				sessionManager,
				workingDir,
				focusPacks: options.focusPacks,
				hierarchyTier: options.hierarchyTier,
				domain: options.domain,
				taskQuery: options.taskQuery,
				extraTools: options.extraTools,
				toolGroups: options.toolGroups,
				emit: deps.emitToParent,
				roleProfileId: options.roleProfileId,
				provider: options.provider,
				modelId: options.model,
				sessionFallbackModel: options.sessionFallbackModel ?? null,
				thinkingLevel: options.thinkingLevel as ThinkingLevel | undefined,
				readOnly: options.readOnly,
				guards: {
					...(typeof options.maxTurns === "number" && options.maxTurns > 0 ? { maxTurns: options.maxTurns } : {}),
					...(typeof options.maxTokens === "number" && options.maxTokens > 0 ? { maxTokens: options.maxTokens } : {}),
				},
			});

			const emitWorkspace = (event: unknown) => emitWorkspaceEvent(deps, ws.id, event);
			const now = Date.now();
			const activeHandle: ActiveNodeHandle = {
				runId: runRow.id,
				nodeId,
				parentSessionId: options.parentSessionId,
				parentRunId: deps.parentRunId ?? null,
				workspaceId: ws.id,
				depth: runRow.depth || 1,
				spawnMode: runRow.spawn_mode,
				role,
				task: runRow.task,
				workingDir,
				startedAt: now,
				turns: 0,
				turnsSinceMeaningful: 0,
				toolCalls: 0,
				lastTool: "",
				lastActivityAt: now,
				lastFactAt: 0,
				lastMeaningfulAt: now,
				lastSubBranchAt: 0,
				status: "running",
				aborted: false,
				interrupted: false,
				usage: emptyUsage(),
				sessionManager,
				sessionFile: sessionManager.getSessionFile() ?? runRow.session_file,
				abort: () => childSession.abort(),
				interruptCurrentTurn: () => childSession.abort(),
				steer: (message: string) => childSession.prompt(message, { streamingBehavior: "steer" }),
				emitWorkspace,
				provider: childSession.model?.provider ?? runRow.provider ?? null,
				modelId: childSession.model?.id ?? runRow.model ?? null,
				setModel: async (nextModel: Model<Api>) => {
					await childSession.setModel(nextModel);
					updateActiveNode(runRow.id, { provider: nextModel.provider, modelId: nextModel.id });
					const updated = updateSubagentRun(runRow.id, { provider: nextModel.provider, model: nextModel.id });
					if (updated) deps.emitToParent({ type: "subagent_event", action: "updated", run: updated });
				},
			};
			registerActiveNode(activeHandle);
			if (childSession.model?.provider || childSession.model?.id) {
				const resolved = updateSubagentRun(runRow.id, {
					provider: childSession.model?.provider ?? runRow.provider,
					model: childSession.model?.id ?? runRow.model,
				});
				if (resolved) deps.emitToParent({ type: "subagent_event", action: "updated", run: resolved });
			}

			const trace = new RunTraceRecorder(ws, runRow.id);
			trace.append({ kind: "run_start", detail: { role, mode: runRow.spawn_mode, nodeId, workingDir, forkPrefixLen: options.forkPrefixLen } });
			const toolStartTimes = new Map<string, number>();
			const runStartedAt = Date.now();
			let turnsCompleted = 0;
			let toolCallsCompleted = 0;
			const taskSnippet = sanitizePulseText(runRow.task || role, 36) || role;
			let currentTool = "";
			let currentToolBrief = "";
			let latestText = "";

			const persistNodeMeta = (patch: Record<string, unknown>) => {
				if (!nodeId) return;
				const currentNode = getOpsNodeById(nodeId);
				if (!currentNode || currentNode.workspace_id !== ws.id) return;
				const merged = { ...parseNodeMeta(currentNode), ...patch };
				updateOpsNodeRow(nodeId, { meta_json: JSON.stringify(merged) });
			};
			const buildPulse = (): LivePulse => ({
				taskSnippet,
				...(currentTool ? { toolName: currentTool } : {}),
				...(currentToolBrief ? { toolBrief: currentToolBrief } : {}),
				...(latestText ? { latestText } : {}),
				turns: turnsCompleted,
				startedAt: runStartedAt,
			});
			const pushLivePulse = (eventType: string) => {
				const pulse = buildPulse();
				updateActiveNode(runRow.id, { livePulse: pulse });
				persistNodeMeta({ taskSnippet, livePulse: pulse, ...(latestText ? { latestText } : {}) });
				deps.emitToParent({ type: "subagent_progress", runId: runRow.id, role, eventType, toolName: pulse.toolName || "", livePulse: pulse });
				if (nodeId) {
					emitWorkspace({ type: "branch_event", action: "progress", workspaceId: ws.id, nodeId, runId: runRow.id, role, livePulse: pulse });
				}
			};
			// Seed taskSnippet + initial pulse on the freshly created ● Agent node.
			updateActiveNode(runRow.id, { livePulse: buildPulse() });
			persistNodeMeta({ taskSnippet, livePulse: buildPulse() });

			const unsubProgress = childSession.subscribe((ev) => {
				if (ev.type === "turn_end") {
					turnsCompleted += 1;
					const turnText = extractPlainAssistantText((ev as { message?: { content?: unknown } }).message?.content);
					if (turnText) latestText = sanitizePulseText(turnText, 48);
					const liveTurnsSinceMeaningful = getActiveNode(runRow.id)?.turnsSinceMeaningful ?? 0;
					updateActiveNode(runRow.id, {
						turns: turnsCompleted,
						turnsSinceMeaningful: liveTurnsSinceMeaningful + 1,
						lastActivityAt: Date.now(),
					});
					pushLivePulse("turn_end");
					if (turnsCompleted > 0 && turnsCompleted % 25 === 0) {
						const milestone = {
							type: "subagent_milestone",
							workspaceId: ws.id,
							runId: runRow.id,
							nodeId,
							role,
							turns: turnsCompleted,
							toolCalls: toolCallsCompleted,
							elapsedSec: Math.round((Date.now() - runStartedAt) / 1000),
						};
						deps.emitToParent(milestone);
						emitWorkspace(milestone);
					}
				} else if (ev.type === "message_end") {
					const msg = (ev as { message?: { role?: string; content?: unknown } }).message;
					if (msg?.role === "assistant") {
						const text = extractPlainAssistantText(msg.content);
						const nextText = text ? sanitizePulseText(text, 48) : "";
						if (nextText) {
							latestText = nextText;
							pushLivePulse("message_end");
						}
					}
				} else if (ev.type === "tool_execution_start") {
					const tcId = String((ev as { toolCallId?: string }).toolCallId || "");
					const toolName = (ev as { toolName?: string }).toolName || "";
					const toolArgs = (ev as { args?: unknown }).args;
					currentTool = toolName;
					currentToolBrief = buildToolBrief(toolName, toolArgs);
					updateActiveNode(runRow.id, { lastTool: toolName, lastActivityAt: Date.now() });
					if (tcId) toolStartTimes.set(tcId, Date.now());
					trace.append({ kind: "tool_start", toolName });
					pushLivePulse(ev.type);
				} else if (ev.type === "tool_execution_end") {
					toolCallsCompleted += 1;
					const tcId = String((ev as { toolCallId?: string }).toolCallId || "");
					const toolName = (ev as { toolName?: string }).toolName || "";
					const isError = Boolean((ev as { isError?: boolean }).isError);
					const startedAt = tcId ? toolStartTimes.get(tcId) : undefined;
					if (tcId) toolStartTimes.delete(tcId);
					updateActiveNode(runRow.id, { toolCalls: toolCallsCompleted, lastTool: toolName, lastActivityAt: Date.now() });
					trace.append({ kind: "tool_end", toolName, isError, durationMs: startedAt ? Date.now() - startedAt : undefined });
					const resultObj = (ev as { result?: { content?: Array<{ text?: string }>; details?: Record<string, unknown> } }).result;
					const outText = Array.isArray(resultObj?.content) ? resultObj!.content.map((c) => c?.text || "").join("\n") : "";
					recordToolExecutionReceipt({ workspaceId: ws.id, sessionId: options.parentSessionId, runId: runRow.id, toolName, outputText: outText, isError });
					deps.emitToParent({ type: "subagent_progress", runId: runRow.id, role, eventType: ev.type, toolName });
				}
				const streamEvent = buildBranchStreamEvent(ws.id, nodeId, runRow.id, ev);
				if (streamEvent) emitWorkspace(streamEvent);
			});

			let timedOut = false;
			const timeoutTimer =
				options.timeoutMs > 0
					? setTimeout(() => {
							timedOut = true;
							updateActiveNode(runRow.id, { aborted: true });
							childSession.abort().catch(() => {});
						}, options.timeoutMs)
					: null;
			const onAbortSignal = () => {
				updateActiveNode(runRow.id, { aborted: true });
				childSession.abort().catch(() => {});
			};
			options.signal?.addEventListener("abort", onAbortSignal, { once: true });

			const snapshotUsage = () => {
				try {
					const stats = childSession.getSessionStats();
					const usage = normalizeUsage(stats);
					recordRunUsage(runRow.id, usage);
					sharedRunScheduler.recordUsage(ws.id, {
						inputTokens: usage.inputTokens,
						outputTokens: usage.outputTokens,
						totalTokens: usage.totalTokens,
						costUsd: usage.costUsd,
						failed: false,
					});
					trace.append({
						kind: "usage_snapshot",
						inputTokens: usage.inputTokens,
						outputTokens: usage.outputTokens,
						cacheReadTokens: usage.cacheReadTokens,
						cacheWriteTokens: usage.cacheWriteTokens,
						costUsd: usage.costUsd,
					});
					return usage;
				} catch {
					return normalizeUsage(null);
				}
			};

			let settledStatus = "failed";
			try {
				await childSession.prompt(options.initialPrompt);
				if (timedOut) throw new Error(`Subagent timed out after ${Math.round(options.timeoutMs / 1000)}s`);
				const allMessages = childSession.messages as ReadonlyArray<unknown>;
				const newMessages = options.forkPrefixLen > 0 ? allMessages.slice(options.forkPrefixLen) : allMessages;
				const outcome = extractLastAssistantOutcome(newMessages.length ? newMessages : allMessages);
				if (outcome.isError && !activeHandle.aborted && !activeHandle.interrupted) {
					const current = getActiveNode(runRow.id) ?? activeHandle;
					const usedProvider = childSession.model?.provider || scheduledProvider;
					const classified = classifyProviderFailure(outcome.errorMessage, childSession.model?.contextWindow);
					if (classified.category === "rate_limit" || classified.category === "transient_network") {
						sharedRunScheduler.reportRateLimit(usedProvider, 45_000);
					}
					throw new Error(classified.message || safeError(outcome.errorMessage));
				}
				const rawSummary = outcome.text;
				const candidateStatus = (getActiveNode(runRow.id)?.interrupted)
					? "interrupted"
					: getActiveNode(runRow.id)?.aborted || activeHandle.aborted
						? "aborted"
						: "completed";
				// waiting_children: turn ended but direct children are still active -> 0-token suspend,
				// never mark completed and never report completion upward.
				if (candidateStatus === "completed") {
					const activeChildren = listActiveChildRuns(runRow.id);
					if (activeChildren.length > 0) {
						settledStatus = "waiting_children";
						const waitingSummary = `等待 ${activeChildren.length} 个直属子节点结案（0 Token 休眠，runId=${runRow.id}）`;
						snapshotUsage();
						trace.append({ kind: "run_end", detail: { waitingChildren: activeChildren.length } });
						const waitingRow = updateSubagentRun(runRow.id, {
							status: "waiting_children",
							summary: waitingSummary,
							provider: childSession.model?.provider ?? runRow.provider,
							model: childSession.model?.id ?? runRow.model,
							session_file: childSession.sessionFile ?? runRow.session_file,
						});
						finalizeBoundNode(ws.id, nodeId, "waiting_children", waitingSummary);
						if (nodeId) {
							releaseOpsIntentClaim({ workspaceId: ws.id, nodeId, runId: runRow.id });
						}
						if (waitingRow) {
							deps.emitToParent({ type: "subagent_event", action: "waiting_children", run: waitingRow });
							if (nodeId) {
								emitWorkspace({ type: "branch_event", action: "waiting_children", workspaceId: ws.id, nodeId, runId: runRow.id, role, run: waitingRow });
							}
							emitGraphUpdated(deps, ws.id);
						}
						return { ok: true, runId: runRow.id, role, status: "waiting_children", error: "", summary: waitingSummary };
					}
				}
				const finalStatus = candidateStatus;
				settledStatus = finalStatus;
				const summary = rawSummary;
				const cleanedSummary = cleanSettlementSummary(summary, 160) || "子代理已结案（详见运行记录）";
				snapshotUsage();
				trace.append({ kind: "run_end", isError: finalStatus !== "completed" });
				latestText = cleanedSummary;
				persistNodeMeta({ latestText: cleanedSummary });
				const updated = updateSubagentRun(runRow.id, {
					status: finalStatus,
					summary,
					provider: childSession.model?.provider ?? runRow.provider,
					model: childSession.model?.id ?? runRow.model,
					session_file: childSession.sessionFile ?? runRow.session_file,
					ended_at: Date.now(),
				});
				finalizeBoundNode(ws.id, nodeId, finalStatus, cleanedSummary, summary);
				settleScopeNodeStatus(ws.id, runRow.board_scope_id, finalStatus);
				if (nodeId) {
					releaseOpsIntentClaim({ workspaceId: ws.id, nodeId, runId: runRow.id });
				}
				if (updated) {
					deps.emitToParent({ type: "subagent_event", action: finalStatus, run: updated });
					if (nodeId) emitWorkspace({ type: "branch_event", action: finalStatus, workspaceId: ws.id, nodeId, runId: runRow.id, role, run: updated });
					emitGraphUpdated(deps, ws.id);
					const report = renderCompletionReport(updated, finalStatus, summary, workingDir);
					await routeSettlementReport(deps, updated, report, Boolean(options.deferredTaskId));
					if (!runRow.parent_run_id && !options.deferredTaskId) deps.onChildSettled?.(updated);
					if (options.deferredTaskId) {
						const doneTask = await deps.deferredCoordinator.completeTask(options.deferredTaskId, report);
						clearPendingDeferredTask(runRow.id);
						deps.emitToParent({ type: "deferred_task_event", task: doneTask });
					}
				}
				return { ok: finalStatus === "completed", runId: runRow.id, role, status: finalStatus, error: "", summary };
			} catch (err) {
				const activeNow = getActiveNode(runRow.id) ?? activeHandle;
				const classified = classifyProviderFailure(err, childSession.model?.contextWindow);
				let rotation: { rotated?: boolean; toProvider?: string; toModel?: string | null; keyIndex?: number } | undefined;
				if (
					(classified.category === "auth" || classified.category === "billing_quota") &&
					deps.onProviderFailure
				) {
					try {
						rotation = (await deps.onProviderFailure({
							provider: childSession.model?.provider ?? runRow.provider,
							model: childSession.model?.id ?? runRow.model,
							error: err,
						})) as typeof rotation;
					} catch (err) {
						console.warn("[run-session] provider failure rotation callback failed", err instanceof Error ? err.message : String(err));
					}
				}
				const errMsg = sanitizeProviderMessage(err instanceof Error ? err.message : err);
				const finalStatus = activeNow.interrupted
					? "interrupted"
					: activeNow.aborted && !timedOut
						? "aborted"
						: "failed";
				settledStatus = finalStatus;
				snapshotUsage();
				trace.append({ kind: "run_end", isError: true, detail: { category: classified.category, retryable: classified.retryable } });
				const updated = updateSubagentRun(runRow.id, {
					status: finalStatus,
					error: rotation?.rotated
						? `${errMsg} [provider rotated -> ${rotation.toProvider}/${rotation.toModel ?? "-"}]`
						: errMsg,
					provider: rotation?.rotated
						? (rotation.toProvider ?? runRow.provider)
						: (childSession.model?.provider ?? runRow.provider),
					model: rotation?.rotated
						? (rotation.toModel ?? runRow.model)
						: (childSession.model?.id ?? runRow.model),
					session_file: childSession.sessionFile ?? runRow.session_file,
					ended_at: Date.now(),
				});
				finalizeBoundNode(ws.id, nodeId, finalStatus, finalStatus === "failed" ? `子代理失败：${errMsg}` : "子代理当前轮次已中止（可冷唤醒）");
				settleScopeNodeStatus(ws.id, runRow.board_scope_id, finalStatus);
				if (updated) {
					deps.emitToParent({ type: "subagent_event", action: finalStatus, run: updated });
					if (nodeId) emitWorkspace({ type: "branch_event", action: finalStatus, workspaceId: ws.id, nodeId, runId: runRow.id, role, run: updated });
					emitGraphUpdated(deps, ws.id);
					const report = renderCompletionReport(updated, finalStatus, `Error: ${errMsg}`, workingDir);
					await routeSettlementReport(deps, updated, report, Boolean(options.deferredTaskId));
					if (!runRow.parent_run_id && !options.deferredTaskId) deps.onChildSettled?.(updated);
					if (options.deferredTaskId) {
						const failTask = await deps.deferredCoordinator.failTask(options.deferredTaskId, errMsg, finalStatus === "aborted");
						clearPendingDeferredTask(runRow.id);
						deps.emitToParent({ type: "deferred_task_event", task: failTask });
					}
				}
				return { ok: false, runId: runRow.id, role, status: finalStatus, error: errMsg, summary: "" };
			} finally {
				if (timeoutTimer) clearTimeout(timeoutTimer);
				options.signal?.removeEventListener("abort", onAbortSignal);
				unsubProgress();
				unregisterActiveNode(runRow.id, settledStatus);
				if (nodeId) {
					releaseOpsIntentClaim({ workspaceId: ws.id, nodeId, runId: runRow.id });
				}
				childSession.dispose();
				await deps.agentFactory.releaseRunResources(ws.id, runRow.id).catch(() => {});
			}
		},
	);
}

function safeError(value: unknown): string {
	return sanitizeProviderMessage(value);
}
