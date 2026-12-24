import * as crypto from "node:crypto";
import * as fs from "node:fs";
import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import {
	SessionManager,
	type AgentSessionEvent,
	type ToolDefinition,
	defineTool,
} from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import type { AgentSessionFactory } from "./agent-factory.js";
import {
	type OpsNodeRow,
	type SubagentRunRow,
	type WorkspaceRow,
	appendOpsNodeHint,
	db,
	getOpsNodeById,
	getSubagentRunById,
	getWorkspaceById,
	insertSubagentRun,
	listSubagentRunsBySession,
	updateOpsNodeRow,
	updateSubagentRun,
	upsertOpsEdge,
	upsertOpsNode,
} from "./db.js";
import type { DeferredResultCoordinator } from "./deferred-coordinator.js";
import {
	buildBranchProjection,
	renderBranchProjectionPrompt,
} from "./graph-projection.js";
import { OpsGraphManager } from "./ops-graph.js";
import { getEffectiveRoleProfile, resolveArchetypeAndPacks } from "./role-profiles.js";
import { sharedRunScheduler } from "./runtime/run-scheduler.js";
import { autoIngestSecurityToolOutput } from "./runtime/tool-output-parsers.js";
import { RunTraceRecorder } from "./runtime/trace-recorder.js";
import type { SubagentSpawnMode } from "./types-canvas.js";
import { getWorkspaceRunScratchDir, getWorkspaceSubagentsDir } from "./workspace-manager.js";

export interface SubagentRunnerDeps {
	workspaceId: string;
	parentSessionId: string;
	agentFactory: AgentSessionFactory;
	deferredCoordinator: DeferredResultCoordinator;
	emitToParent: (event: unknown) => void;
	/** Broadcast an event to every live WebSocket subscriber of the workspace (canvas / node sub-windows). */
	broadcastWorkspaceEvent?: (workspaceId: string, event: unknown) => void;
}

interface ActiveSubagent {
	runId: string;
	nodeId: string | null;
	parentSessionId: string;
	workspaceId: string;
	aborted: boolean;
	abort: () => Promise<void>;
	steer: (message: string) => Promise<void>;
	emitWorkspace?: (event: unknown) => void;
}

const DEFAULT_SUBAGENT_TIMEOUT_MS = 5 * 60 * 1000;
const BRANCH_NODE_PLACEHOLDER_SUMMARY = "子代理分支运行中…";

const VALID_SPAWN_MODES: SubagentSpawnMode[] = ["deep_dive", "verify", "parallel_explore"];

const activeSubagents = new Map<string, ActiveSubagent>();
const opsGraphManager = new OpsGraphManager();

function normalizeSpawnMode(raw: unknown): SubagentSpawnMode {
	return VALID_SPAWN_MODES.includes(raw as SubagentSpawnMode) ? (raw as SubagentSpawnMode) : "deep_dive";
}

function buildGraphSnapshot(workspaceId: string): unknown {
	try {
		return opsGraphManager.getWorkspaceGraph(workspaceId);
	} catch {
		return undefined;
	}
}

function emitWorkspaceEvent(deps: SubagentRunnerDeps, workspaceId: string, event: unknown): void {
	if (deps.broadcastWorkspaceEvent) {
		try {
			deps.broadcastWorkspaceEvent(workspaceId, event);
			return;
		} catch {
			/* fall through to parent emit */
		}
	}
	try {
		deps.emitToParent(event);
	} catch {
		/* ignore listener error */
	}
}

function emitGraphUpdated(deps: SubagentRunnerDeps, workspaceId: string): void {
	const graph = buildGraphSnapshot(workspaceId);
	const event = graph
		? { type: "ops_graph_updated", workspaceId, graph }
		: { type: "ops_graph_updated", workspaceId };
	emitWorkspaceEvent(deps, workspaceId, event);
}

function toPlainRows<T>(rows: unknown): T[] {
	if (!Array.isArray(rows)) return [];
	return rows.map((row) => ({ ...(row as Record<string, unknown>) }) as unknown as T);
}

function querySubagentRunsByNode(node: OpsNodeRow): SubagentRunRow[] {
	try {
		const rows = db
			.prepare(
				"SELECT * FROM subagent_runs WHERE workspace_id = ? AND (branch_node_id = ? OR id = ?) ORDER BY started_at DESC",
			)
			.all(node.workspace_id, node.id, node.subagent_run_id ?? "__none__");
		return toPlainRows<SubagentRunRow>(rows);
	} catch {
		return [];
	}
}

function truncateSingleLine(value: string, maxLen: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > maxLen ? compact.slice(0, maxLen) : compact;
}

function isPlaceholderNodeSummary(summary: string | null | undefined): boolean {
	const compact = (summary ?? "").trim();
	return compact === "" || compact === BRANCH_NODE_PLACEHOLDER_SUMMARY;
}

function nodeStatusForRunStatus(runStatus: string): string {
	if (runStatus === "completed") return "completed";
	if (runStatus === "aborted") return "dead_end";
	return "failed";
}

function finalizeBoundNode(
	workspaceId: string,
	nodeId: string | null,
	runStatus: string,
	summaryText: string,
): void {
	if (!nodeId) return;
	const node = getOpsNodeById(nodeId);
	if (!node || node.workspace_id !== workspaceId) return;
	const patch: Partial<Pick<OpsNodeRow, "status" | "summary">> = {
		status: nodeStatusForRunStatus(runStatus),
	};
	const compactSummary = summaryText.replace(/\s+$/, "");
	if (isPlaceholderNodeSummary(node.summary) && compactSummary) {
		patch.summary = compactSummary.length > 2000 ? `${compactSummary.slice(0, 1997)}...` : compactSummary;
	}
	updateOpsNodeRow(nodeId, patch);
}

function extractLastAssistantText(messages: ReadonlyArray<{ role?: string; content?: unknown }>): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role !== "assistant") continue;
		if (typeof m.content === "string") return m.content;
		if (Array.isArray(m.content)) {
			const texts = m.content
				.filter((part): part is { type?: string; text?: string } => Boolean(part && typeof part === "object"))
				.filter((part) => part.type === "text" && typeof part.text === "string")
				.map((part) => part.text ?? "");
			if (texts.length > 0) return texts.join("\n").trim();
		}
	}
	return "(no assistant output)";
}

function contentToText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return content === null || content === undefined ? "" : String(content);
	const parts: string[] = [];
	for (const rawPart of content) {
		if (typeof rawPart === "string") {
			parts.push(rawPart);
			continue;
		}
		if (!rawPart || typeof rawPart !== "object") continue;
		const part = rawPart as Record<string, unknown>;
		const type = typeof part.type === "string" ? part.type : "";
		if (type === "text" && typeof part.text === "string") {
			parts.push(part.text);
		} else if (type === "thinking" && typeof part.thinking === "string") {
			parts.push(`[thinking] ${part.thinking}`);
		} else if (type === "toolCall" || type === "tool_use") {
			const name = typeof part.name === "string" ? part.name : "tool";
			const args = part.arguments ?? part.input;
			const argText = args === undefined ? "" : typeof args === "string" ? args : JSON.stringify(args);
			parts.push(`[tool_call ${name}] ${argText}`);
		} else if (type === "image") {
			parts.push("[image]");
		} else if (typeof part.text === "string") {
			parts.push(part.text);
		}
	}
	return parts.join("\n").trim();
}

function buildBranchStreamEvent(
	workspaceId: string,
	nodeId: string | null,
	runId: string,
	ev: AgentSessionEvent,
): Record<string, unknown> | null {
	if (ev.type === "message_update") {
		const ame = ev.assistantMessageEvent as unknown as { type?: string; delta?: string } | undefined;
		if (!ame || typeof ame.delta !== "string" || ame.delta.length === 0) return null;
		const event: Record<string, unknown> = {
			type: "branch_stream_event",
			workspaceId,
			nodeId,
			runId,
			eventType: ev.type,
			deltaText: ame.delta,
			timestamp: Date.now(),
		};
		if (typeof ame.type === "string") event.deltaKind = ame.type;
		return event;
	}
	if (ev.type === "tool_execution_update") return null;

	const event: Record<string, unknown> = {
		type: "branch_stream_event",
		workspaceId,
		nodeId,
		runId,
		eventType: ev.type,
		timestamp: Date.now(),
	};
	if (ev.type === "tool_execution_start" || ev.type === "tool_execution_end") {
		const toolName = ev.toolName || "";
		event.toolName = toolName;
		event.message = ev.type === "tool_execution_start" ? `调用工具 ${toolName}` : `工具 ${toolName} 执行结束`;
	} else if (ev.type === "message_end") {
		const message = ev.message as unknown as { content?: unknown };
		const text = contentToText(message?.content);
		if (text) event.message = text.length > 2000 ? `${text.slice(0, 1997)}...` : text;
	} else if (ev.type === "agent_start") {
		event.message = "子代理开始执行";
	} else if (ev.type === "agent_end") {
		event.message = "子代理本轮输出结束";
	} else if (ev.type === "turn_start") {
		event.message = "开始新一轮推理";
	} else if (ev.type === "turn_end") {
		event.message = "本轮推理结束";
	} else if (ev.type === "message_start") {
		const message = ev.message as unknown as { role?: string } | undefined;
		if (typeof message?.role === "string") event.message = `消息开始 (${message.role})`;
	}
	return event;
}

export async function abortSubagentRun(runId: string): Promise<boolean> {
	const active = activeSubagents.get(runId);
	if (!active) return false;
	active.aborted = true;
	await active.abort();
	const updated = updateSubagentRun(runId, {
		status: "aborted",
		error: "Aborted by operator",
		ended_at: Date.now(),
	});
	if (updated) {
		finalizeBoundNode(active.workspaceId, active.nodeId, "aborted", "子代理已中止");
		if (active.nodeId && active.emitWorkspace) {
			active.emitWorkspace({
				type: "branch_event",
				action: "aborted",
				workspaceId: active.workspaceId,
				nodeId: active.nodeId,
				runId,
				role: updated.role,
				run: updated,
			});
			const graph = buildGraphSnapshot(active.workspaceId);
			active.emitWorkspace(
				graph
					? { type: "ops_graph_updated", workspaceId: active.workspaceId, graph }
					: { type: "ops_graph_updated", workspaceId: active.workspaceId },
			);
		}
	}
	return Boolean(updated);
}

export async function abortAllActiveSubagents(reason = "Interrupted by server shutdown"): Promise<void> {
	const entries = Array.from(activeSubagents.entries());
	await Promise.allSettled(
		entries.map(async ([runId, active]) => {
			active.aborted = true;
			try {
				await active.abort();
			} catch {
				/* ignore */
			}
			try {
				updateSubagentRun(runId, {
					status: "interrupted",
					error: reason,
					ended_at: Date.now(),
				});
				finalizeBoundNode(active.workspaceId, active.nodeId, "failed", "服务关闭导致子代理中断");
			} catch {
				/* ignore */
			}
		}),
	);
	activeSubagents.clear();
}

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
	focusPacks?: string[];
	provider?: string;
	model?: string;
	thinkingLevel?: string;
	readOnly?: boolean;
	timeoutMs: number;
	signal?: AbortSignal;
	deferredTaskId?: string | null;
}

interface RunChildSessionResult {
	ok: boolean;
	runId: string;
	role: string;
	status: string;
	error: string;
	summary: string;
}

async function runSubagentSession(options: RunChildSessionOptions): Promise<RunChildSessionResult> {
	const { deps, ws, runRow, nodeId, role, sessionManager } = options;
	const scheduledProvider = options.provider || runRow.provider || ws.default_provider || "default";
	const scratchDir = getWorkspaceRunScratchDir(ws, runRow.id);

	return sharedRunScheduler.run(
		{
			runId: runRow.id,
			workspaceId: ws.id,
			provider: scheduledProvider,
			priority: runRow.spawn_mode === "verify" ? 20 : 10,
			signal: options.signal,
		},
		async (): Promise<RunChildSessionResult> => {
			const { session: childSession } = await deps.agentFactory.createSession({
				mode: "subagent",
				workspace: ws,
				sessionId: options.parentSessionId,
				subagentRunId: runRow.id,
				sessionManager,
				workingDir: scratchDir,
				focusPacks: options.focusPacks,
				emit: deps.emitToParent,
				roleProfileId: options.roleProfileId,
				provider: options.provider,
				modelId: options.model,
				thinkingLevel: options.thinkingLevel as ThinkingLevel | undefined,
				readOnly: options.readOnly,
			});

			const emitWorkspace = (event: unknown) => emitWorkspaceEvent(deps, ws.id, event);
			const activeHandle: ActiveSubagent = {
				runId: runRow.id,
				nodeId,
				parentSessionId: options.parentSessionId,
				workspaceId: ws.id,
				aborted: false,
				abort: () => childSession.abort(),
				steer: (message: string) => childSession.prompt(message, { streamingBehavior: "steer" }),
				emitWorkspace,
			};
			activeSubagents.set(runRow.id, activeHandle);

			const trace = new RunTraceRecorder(ws, runRow.id);
			trace.append({
				kind: "run_start",
				detail: {
					role,
					archetype: options.roleProfileId,
					packs: options.focusPacks ?? [],
					nodeId,
				},
			});
			const toolStartTimes = new Map<string, number>();

			const unsubProgress = childSession.subscribe((ev) => {
				if (ev.type === "tool_execution_start") {
					const tcId = String((ev as { toolCallId?: string }).toolCallId || "");
					const toolName = (ev as { toolName?: string }).toolName || "";
					if (tcId) toolStartTimes.set(tcId, Date.now());
					trace.append({ kind: "tool_start", toolName });
					deps.emitToParent({
						type: "subagent_progress",
						runId: runRow.id,
						role,
						eventType: ev.type,
						toolName,
					});
				} else if (ev.type === "tool_execution_end") {
					const tcId = String((ev as { toolCallId?: string }).toolCallId || "");
					const toolName = (ev as { toolName?: string }).toolName || "";
					const isError = Boolean((ev as { isError?: boolean }).isError);
					const startedAt = tcId ? toolStartTimes.get(tcId) : undefined;
					if (tcId) toolStartTimes.delete(tcId);
					trace.append({
						kind: "tool_end",
						toolName,
						isError,
						durationMs: startedAt ? Date.now() - startedAt : undefined,
					});
					const resultObj = (ev as { result?: { content?: Array<{ text?: string }>; details?: Record<string, unknown> } }).result;
					if (resultObj?.details?.evidenceGateDowngraded) {
						trace.append({ kind: "evidence_gate_downgrade", toolName });
					}
					if (!isError && toolName === "bash" && Array.isArray(resultObj?.content)) {
						const outText = resultObj.content.map((c) => c?.text || "").join("\n");
						if (outText.length > 20) {
							const ingested = autoIngestSecurityToolOutput({
								workspaceId: ws.id,
								stdout: outText,
							});
							if (ingested.nodesUpserted > 0) {
								trace.append({
									kind: "auto_ingest",
									toolName,
									detail: {
										parser: ingested.parser,
										nodesUpserted: ingested.nodesUpserted,
										frontierUpserted: ingested.frontierUpserted,
									},
								});
								emitGraphUpdated(deps, ws.id);
							}
						}
					}
					deps.emitToParent({
						type: "subagent_progress",
						runId: runRow.id,
						role,
						eventType: ev.type,
						toolName,
					});
				}
				const streamEvent = buildBranchStreamEvent(ws.id, nodeId, runRow.id, ev);
				if (streamEvent) emitWorkspace(streamEvent);
			});

			let timedOut = false;
			const timeoutTimer = setTimeout(() => {
				timedOut = true;
				activeHandle.aborted = true;
				childSession.abort().catch(() => {});
			}, options.timeoutMs);

			const onAbortSignal = () => {
				activeHandle.aborted = true;
				childSession.abort().catch(() => {});
			};
			if (options.signal) {
				options.signal.addEventListener("abort", onAbortSignal, { once: true });
			}

			const recordStats = (failed: boolean) => {
				try {
					const st = childSession.getSessionStats() as {
						tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number };
						cost?: number;
					};
					sharedRunScheduler.recordUsage(ws.id, {
						inputTokens: st?.tokens?.input,
						outputTokens: st?.tokens?.output,
						totalTokens: st?.tokens?.total,
						costUsd: st?.cost,
						failed,
					});
					trace.append({
						kind: "usage_snapshot",
						inputTokens: st?.tokens?.input ?? 0,
						outputTokens: st?.tokens?.output ?? 0,
						cacheReadTokens: st?.tokens?.cacheRead ?? 0,
						cacheWriteTokens: st?.tokens?.cacheWrite ?? 0,
						costUsd: st?.cost ?? 0,
					});
					trace.append({ kind: "run_end", isError: failed });
				} catch {
					/* ignore stats read errors */
				}
			};

			try {
				const scratchBanner = `[Isolated Run Scratch Directory: ${scratchDir} — save temporary scripts/outputs here to avoid colliding with parallel subagents; workspace root remains ${ws.root_dir}]\n\n`;
				await childSession.prompt(`${scratchBanner}${options.initialPrompt}`);

				if (timedOut) {
					throw new Error(`Subagent timed out after ${Math.round(options.timeoutMs / 1000)}s`);
				}

				const summary = extractLastAssistantText(
					childSession.messages as Array<{ role?: string; content?: unknown }>,
				);
				const finalStatus = activeHandle.aborted ? "aborted" : "completed";
				recordStats(finalStatus !== "completed");
				const updated = updateSubagentRun(runRow.id, {
					status: finalStatus,
					summary,
					provider: childSession.model?.provider ?? runRow.provider,
					model: childSession.model?.id ?? runRow.model,
					ended_at: Date.now(),
				});
				finalizeBoundNode(ws.id, nodeId, finalStatus, summary);
				deps.emitToParent({ type: "subagent_event", action: finalStatus, run: updated });
				if (nodeId) {
					emitWorkspace({
						type: "branch_event",
						action: finalStatus,
						workspaceId: ws.id,
						nodeId,
						runId: runRow.id,
						role,
						run: updated,
					});
				}
				emitGraphUpdated(deps, ws.id);

				if (options.deferredTaskId) {
					const doneTask = await deps.deferredCoordinator.completeTask(options.deferredTaskId, summary);
					deps.emitToParent({ type: "deferred_task_event", task: doneTask });
				}

				return {
					ok: finalStatus === "completed",
					runId: runRow.id,
					role,
					status: finalStatus,
					error: "",
					summary,
				};
			} catch (err) {
				const errMsg = err instanceof Error ? err.message : String(err);
				const finalStatus = activeHandle.aborted && !timedOut ? "aborted" : "failed";
				recordStats(true);
				const updated = updateSubagentRun(runRow.id, {
					status: finalStatus,
					error: errMsg,
					provider: childSession.model?.provider ?? runRow.provider,
					model: childSession.model?.id ?? runRow.model,
					ended_at: Date.now(),
				});
				finalizeBoundNode(
					ws.id,
					nodeId,
					finalStatus,
					finalStatus === "failed" ? `子代理失败：${errMsg}` : "子代理已中止",
				);
				deps.emitToParent({ type: "subagent_event", action: finalStatus, run: updated });
				if (nodeId) {
					emitWorkspace({
						type: "branch_event",
						action: finalStatus,
						workspaceId: ws.id,
						nodeId,
						runId: runRow.id,
						role,
						run: updated,
					});
				}
				emitGraphUpdated(deps, ws.id);

				if (options.deferredTaskId) {
					const failTask = await deps.deferredCoordinator.failTask(
						options.deferredTaskId,
						errMsg,
						finalStatus === "aborted",
					);
					deps.emitToParent({ type: "deferred_task_event", task: failTask });
				}

				return {
					ok: false,
					runId: runRow.id,
					role,
					status: finalStatus,
					error: errMsg,
					summary: "",
				};
			} finally {
				clearTimeout(timeoutTimer);
				if (options.signal) {
					options.signal.removeEventListener("abort", onAbortSignal);
				}
				unsubProgress();
				activeSubagents.delete(runRow.id);
				childSession.dispose();
				await deps.agentFactory.releaseRunResources(ws.id, runRow.id).catch(() => {});
			}
		},
	);
}

export interface LaunchNodeBranchParams {
	role: string;
	task: string;
	provider?: string;
	model?: string;
	thinkingLevel?: string;
	/** Orthogonal execution mode: explore (read-only/fast) | worker (isolated/reasoning) | verify (independent/critic). */
	mode?: "explore" | "worker" | "verify" | string;
	/** Focus Toolpack IDs to scope subagent context & SOP (Context Hygiene). */
	packs?: string[];
	roleProfile?: string;
	readOnly?: boolean;
	timeoutSeconds?: number;
	async?: boolean;
	anchorNodeId?: string | null;
	branchTitle?: string;
	spawnMode?: SubagentSpawnMode | string;
	reuseNodeId?: string | null;
	signal?: AbortSignal;
	deferNotifyParent?: boolean;
}

export interface LaunchNodeBranchResult {
	ok: boolean;
	runId: string;
	branchNodeId: string | null;
	anchorNodeId: string | null;
	role: string;
	status: string;
	error: string;
	summary: string;
	deferredTaskId: string | null;
	roleProfile: string;
	spawnMode: SubagentSpawnMode;
}

export async function launchNodeBranchSubagent(
	deps: SubagentRunnerDeps,
	params: LaunchNodeBranchParams,
): Promise<LaunchNodeBranchResult> {
	const ws = getWorkspaceById(deps.workspaceId);
	const spawnMode = normalizeSpawnMode(params.spawnMode);
	const role = params.role.trim() || (spawnMode === "verify" ? "verifier" : "subagent");
	const task = params.task;
	if (!ws) {
		return {
			ok: false,
			runId: "",
			branchNodeId: null,
			anchorNodeId: params.anchorNodeId?.trim() || null,
			role,
			status: "failed",
			error: "Workspace not found.",
			summary: "",
			deferredTaskId: null,
			roleProfile: spawnMode === "verify" ? "verifier" : "general",
			spawnMode,
		};
	}

	const rawMode = String(params.mode || "").trim().toLowerCase();
	const inferredArchetype =
		rawMode === "explore" || rawMode === "worker" || rawMode === "verify"
			? rawMode
			: params.roleProfile?.trim() ||
				(spawnMode === "verify" ? "verify" : spawnMode === "parallel_explore" ? "explore" : "worker");
	const resolvedArchetype = resolveArchetypeAndPacks(inferredArchetype, params.packs);
	const profile = resolvedArchetype.profile;
	const focusPacks = resolvedArchetype.focusPacks.length > 0 ? resolvedArchetype.focusPacks : undefined;
	const readOnly =
		params.readOnly !== undefined
			? params.readOnly
			: resolvedArchetype.archetypeId === "explore"
				? true
				: Boolean(profile.readOnlySubagentDefault);

	const rawAnchorNodeId = params.anchorNodeId?.trim() || null;
	let anchorNode: OpsNodeRow | undefined = rawAnchorNodeId ? getOpsNodeById(rawAnchorNodeId) : undefined;
	if (anchorNode && anchorNode.workspace_id !== ws.id) anchorNode = undefined;
	const effectiveAnchorNodeId = anchorNode ? anchorNode.id : rawAnchorNodeId;

	const reuseNodeId = params.reuseNodeId?.trim() || null;
	const existingReuseNode = reuseNodeId ? getOpsNodeById(reuseNodeId) : undefined;
	if (existingReuseNode && existingReuseNode.workspace_id !== ws.id) {
		return {
			ok: false,
			runId: "",
			branchNodeId: reuseNodeId,
			anchorNodeId: effectiveAnchorNodeId,
			role,
			status: "failed",
			error: "reuseNodeId belongs to another workspace.",
			summary: "",
			deferredTaskId: null,
			roleProfile: profile.id,
			spawnMode,
		};
	}
	const reuseValid = existingReuseNode;
	const branchNodeId = reuseNodeId ?? `branch_${crypto.randomUUID().slice(0, 10)}`;

	// Build the projection BEFORE inserting the new run so this branch is not listed as its own sibling.
	const projectionAnchor = effectiveAnchorNodeId ?? reuseNodeId;
	const projection = buildBranchProjection(ws.id, projectionAnchor);
	const projectionPrompt = renderBranchProjectionPrompt(projection);

	const subagentsDir = getWorkspaceSubagentsDir(ws);
	fs.mkdirSync(subagentsDir, { recursive: true });
	const sessionManager = SessionManager.create(ws.root_dir, subagentsDir);
	const sessionFile = sessionManager.getSessionFile() ?? null;

	const runRow = insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: deps.parentSessionId,
		role,
		task,
		provider: params.provider ?? ws.default_provider ?? null,
		model: params.model ?? ws.default_model ?? null,
		session_file: sessionFile,
		anchor_node_id: effectiveAnchorNodeId,
		branch_node_id: branchNodeId,
		spawn_mode: spawnMode,
	});

	const branchTitle = params.branchTitle?.trim();
	const defaultLabel = `${role}: ${truncateSingleLine(task, 40)}`;
	const nodeType = spawnMode === "verify" ? "step" : "intent";

	if (reuseValid) {
		updateOpsNodeRow(reuseValid.id, {
			status: "in_progress",
			subagent_run_id: runRow.id,
			branch_session_id: runRow.id,
			...(branchTitle ? { label: branchTitle } : {}),
		});
	} else {
		upsertOpsNode({
			id: branchNodeId,
			workspace_id: ws.id,
			node_type: nodeType,
			subtype: spawnMode,
			label: branchTitle || defaultLabel,
			status: "in_progress",
			summary: BRANCH_NODE_PLACEHOLDER_SUMMARY,
			body_md: "",
			subagent_run_id: runRow.id,
			branch_session_id: runRow.id,
			meta: {
				branch: true,
				spawnMode,
				role,
				runId: runRow.id,
				anchorNodeId: effectiveAnchorNodeId,
			},
		});
		if (anchorNode && anchorNode.id !== branchNodeId) {
			upsertOpsEdge({
				workspace_id: ws.id,
				source_id: anchorNode.id,
				target_id: branchNodeId,
				relation: "spawns",
				label: role,
			});
		}
	}

	// Immediate graph + branch events so the canvas reflects the new branch instantaneously.
	emitGraphUpdated(deps, ws.id);
	emitWorkspaceEvent(deps, ws.id, {
		type: "branch_event",
		action: "started",
		workspaceId: ws.id,
		nodeId: branchNodeId,
		anchorNodeId: effectiveAnchorNodeId,
		runId: runRow.id,
		role,
		spawnMode,
		run: runRow,
	});

	const isAsync = Boolean(params.async);
	let deferredTaskId: string | null = null;
	if (isAsync && params.deferNotifyParent !== false) {
		const deferredTask = deps.deferredCoordinator.createTask({
			workspaceId: ws.id,
			parentSessionId: deps.parentSessionId,
			kind: "subagent",
			label: `${role} (${runRow.id})`,
			triggerParentTurn: true,
		});
		deferredTaskId = deferredTask.id;
		deps.emitToParent({ type: "deferred_task_event", task: deferredTask });
	}

	const timeoutMs = Math.min(
		Math.max(10_000, Math.floor((params.timeoutSeconds ?? DEFAULT_SUBAGENT_TIMEOUT_MS / 1000) * 1000)),
		30 * 60 * 1000,
	);

	const systemHint = [
		`You are a focused subagent (${role}) operating inside workspace "${ws.name}".`,
		`Spawn mode: ${spawnMode}.`,
		`You are bound to Ops Graph branch node: ${branchNodeId}.`,
		`Attach key milestone results under this branch node with canvas_upsert_node / canvas_group_nodes / canvas_record_capability using parent_ids: ["${branchNodeId}"] so the canvas subtree stays coherent.`,
		`Return a concise, factual summary of what you observed, exact file/line or request/response evidence, and any Ops Graph updates performed.`,
	].join("\n");
	const initialPrompt = `${systemHint}\n\n${projectionPrompt}\n\nTask:\n${task}`;

	const executeChild = (): Promise<RunChildSessionResult> =>
		runSubagentSession({
			deps,
			ws,
			runRow,
			nodeId: branchNodeId,
			role,
			parentSessionId: deps.parentSessionId,
			sessionManager,
			initialPrompt,
			roleProfileId: profile.id,
			focusPacks,
			provider: params.provider,
			model: params.model,
			thinkingLevel: params.thinkingLevel,
			readOnly,
			timeoutMs,
			signal: params.signal,
			deferredTaskId,
		});

	if (isAsync) {
		executeChild().catch(() => {});
		return {
			ok: true,
			runId: runRow.id,
			branchNodeId,
			anchorNodeId: effectiveAnchorNodeId,
			role,
			status: "running",
			error: "",
			summary: "",
			deferredTaskId,
			roleProfile: profile.id,
			spawnMode,
		};
	}

	const result = await executeChild();
	return {
		ok: result.ok,
		runId: runRow.id,
		branchNodeId,
		anchorNodeId: effectiveAnchorNodeId,
		role,
		status: result.status,
		error: result.error,
		summary: result.summary,
		deferredTaskId,
		roleProfile: profile.id,
		spawnMode,
	};
}

export interface SteerNodeSubagentResult {
	steered: boolean;
	live: boolean;
	runId: string | null;
	nodeId: string | null;
}

function findLiveSubagentForNode(nodeId: string): ActiveSubagent | undefined {
	const node = getOpsNodeById(nodeId);
	if (node?.subagent_run_id) {
		const byRun = activeSubagents.get(node.subagent_run_id);
		if (byRun && byRun.nodeId === nodeId) return byRun;
	}
	for (const active of activeSubagents.values()) {
		if (active.nodeId === nodeId) return active;
	}
	return undefined;
}

export async function steerNodeSubagent(
	targetNodeIdOrRunId: string,
	message: string,
	opts?: { recordHint?: boolean; author?: "human" | "planner" },
): Promise<SteerNodeSubagentResult> {
	const target = targetNodeIdOrRunId.trim();
	let active: ActiveSubagent | undefined;
	let runId: string | null = null;
	let nodeId: string | null = null;

	// 1. Resolve by runId first.
	active = activeSubagents.get(target);
	if (active) {
		runId = active.runId;
		nodeId = active.nodeId;
	} else {
		// 2. Resolve by nodeId through ops_nodes.subagent_run_id (or any live handle bound to the node).
		const node = getOpsNodeById(target);
		if (node) {
			nodeId = node.id;
			const candidateRunId = node.subagent_run_id;
			if (candidateRunId) {
				runId = candidateRunId;
				const byRun = activeSubagents.get(candidateRunId);
				if (byRun) active = byRun;
			}
			if (!active) {
				for (const candidate of activeSubagents.values()) {
					if (candidate.nodeId === node.id) {
						active = candidate;
						runId = candidate.runId;
						break;
					}
				}
			}
			if (!runId) {
				const runs = querySubagentRunsByNode(node);
				if (runs.length > 0) runId = runs[0].id;
			}
		} else {
			const run = getSubagentRunById(target);
			if (run) {
				runId = run.id;
				nodeId = run.branch_node_id ?? null;
			}
		}
	}

	if (!nodeId && runId) {
		const run = getSubagentRunById(runId);
		if (run?.branch_node_id) nodeId = run.branch_node_id;
	}

	const author: "human" | "planner" = opts?.author === "planner" ? "planner" : "human";
	if (opts?.recordHint !== false && nodeId) {
		const targetNodeId = nodeId;
		const node = getOpsNodeById(targetNodeId);
		if (node) {
			appendOpsNodeHint(targetNodeId, { text: message, author });
			const emit =
				active?.emitWorkspace ??
				(() => {
					const live = findLiveSubagentForNode(targetNodeId);
					return live?.emitWorkspace;
				})();
			if (emit) {
				const graph = buildGraphSnapshot(node.workspace_id);
				try {
					emit(
						graph
							? { type: "ops_graph_updated", workspaceId: node.workspace_id, graph }
							: { type: "ops_graph_updated", workspaceId: node.workspace_id },
					);
				} catch {
					/* ignore broadcast error */
				}
			}
		}
	}

	if (active) {
		try {
			await active.steer(message);
			return { steered: true, live: true, runId: active.runId, nodeId: active.nodeId ?? nodeId };
		} catch {
			return { steered: false, live: true, runId: active.runId, nodeId: active.nodeId ?? nodeId };
		}
	}
	return { steered: false, live: false, runId, nodeId };
}

export interface ContinueNodeSubSessionOptions {
	workspaceId: string;
	parentSessionId: string;
	nodeId: string;
	message: string;
	roleProfile?: string;
	provider?: string;
	model?: string;
	thinkingLevel?: string;
}

export interface ContinueNodeSubSessionResult {
	ok: boolean;
	mode: "steered" | "continued" | "error";
	steered: boolean;
	live: boolean;
	runId: string | null;
	branchNodeId: string;
	status: string;
	error?: string;
}

export async function continueNodeSubSession(
	deps: SubagentRunnerDeps,
	opts: ContinueNodeSubSessionOptions,
): Promise<ContinueNodeSubSessionResult> {
	const ws = getWorkspaceById(opts.workspaceId);
	if (!ws) throw new Error("Workspace not found");
	const node = getOpsNodeById(opts.nodeId);
	if (!node || node.workspace_id !== ws.id) throw new Error(`Node not found: ${opts.nodeId}`);
	const message = opts.message.trim();
	if (!message) throw new Error("message is required");

	// 1. If a subagent is already live on this node, steer it in-flight.
	const liveHandle = findLiveSubagentForNode(node.id);
	if (liveHandle) {
		const steered = await steerNodeSubagent(node.id, message, { recordHint: true, author: "human" });
		return {
			ok: true,
			mode: "steered",
			steered: steered.steered,
			live: true,
			runId: steered.runId ?? liveHandle.runId,
			branchNodeId: node.id,
			status: "running",
		};
	}

	// 2. Resume the persisted JSONL session if available, otherwise create a new persistent one.
	const subagentsDir = getWorkspaceSubagentsDir(ws);
	fs.mkdirSync(subagentsDir, { recursive: true });
	const previousRuns = querySubagentRunsByNode(node);
	let latestRun: SubagentRunRow | undefined = previousRuns[0];
	if (!latestRun && node.subagent_run_id) latestRun = getSubagentRunById(node.subagent_run_id);
	const sessionFileCandidates: string[] = [];
	if (latestRun?.session_file) sessionFileCandidates.push(latestRun.session_file);
	for (const run of previousRuns) {
		if (run.session_file && !sessionFileCandidates.includes(run.session_file)) {
			sessionFileCandidates.push(run.session_file);
		}
	}
	const resumeFile = sessionFileCandidates.find((file) => fs.existsSync(file)) ?? null;
	let sessionManager: SessionManager;
	let resuming = false;
	if (resumeFile) {
		sessionManager = SessionManager.open(resumeFile, subagentsDir, ws.root_dir);
		resuming = true;
	} else {
		sessionManager = SessionManager.create(ws.root_dir, subagentsDir);
	}
	const sessionFile = sessionManager.getSessionFile() ?? resumeFile;

	// 3. Persist the human follow-up as a node hint before building the prompt.
	appendOpsNodeHint(node.id, { text: message, author: "human" });

	const role = opts.roleProfile?.trim() || latestRun?.role || "branch-followup";
	const profileId =
		opts.roleProfile?.trim() || (node.node_type === "step" ? "verifier" : "general");
	const profile = getEffectiveRoleProfile(profileId);

	const runRow = insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: opts.parentSessionId,
		role,
		task: message,
		provider: opts.provider ?? latestRun?.provider ?? ws.default_provider ?? null,
		model: opts.model ?? latestRun?.model ?? ws.default_model ?? null,
		session_file: sessionFile,
		anchor_node_id: latestRun?.anchor_node_id ?? null,
		branch_node_id: node.id,
		spawn_mode: (latestRun?.spawn_mode ?? "deep_dive") as SubagentSpawnMode,
	});

	updateOpsNodeRow(node.id, {
		status: "in_progress",
		subagent_run_id: runRow.id,
		branch_session_id: runRow.id,
	});

	emitGraphUpdated(deps, ws.id);
	emitWorkspaceEvent(deps, ws.id, {
		type: "branch_event",
		action: "continued",
		workspaceId: ws.id,
		nodeId: node.id,
		anchorNodeId: latestRun?.anchor_node_id ?? null,
		runId: runRow.id,
		role,
		run: runRow,
	});

	const systemHint = [
		`You are continuing a persistent branch sub-session (${role}) bound to Ops Graph node ${node.id} in workspace "${ws.name}".`,
		`Use canvas_upsert_node / canvas_group_nodes / canvas_record_capability with parent_ids: ["${node.id}"] to attach milestone results.`,
		`Return a concise factual update with evidence and any Ops Graph updates performed.`,
	].join("\n");

	let initialPrompt: string;
	if (resuming) {
		initialPrompt = `${systemHint}\n\nOperator follow-up:\n${message}`;
	} else {
		const projection = buildBranchProjection(ws.id, node.id);
		const projectionPrompt = renderBranchProjectionPrompt(projection);
		initialPrompt = `${systemHint}\n\n${projectionPrompt}\n\nOperator follow-up:\n${message}`;
	}

	// 4. Run the deep follow-up round in the background, bound to this node.
	runSubagentSession({
		deps,
		ws,
		runRow,
		nodeId: node.id,
		role,
		parentSessionId: opts.parentSessionId,
		sessionManager,
		initialPrompt,
		roleProfileId: profile.id,
		provider: opts.provider,
		model: opts.model,
		thinkingLevel: opts.thinkingLevel,
		timeoutMs: DEFAULT_SUBAGENT_TIMEOUT_MS,
	}).catch(() => {});

	return {
		ok: true,
		mode: "continued",
		steered: false,
		live: false,
		runId: runRow.id,
		branchNodeId: node.id,
		status: "running",
	};
}

export interface NodeSubSessionMessage {
	role: string;
	content: string;
	timestamp: number | string | null;
	toolName?: string;
	isError?: boolean;
	entryType?: string;
}

export interface NodeSubSessionHistory {
	node: OpsNodeRow | null;
	activeRun: SubagentRunRow | null;
	runs: SubagentRunRow[];
	messages: NodeSubSessionMessage[];
	isLive: boolean;
}

function parseSessionFileMessages(sessionFile: string): NodeSubSessionMessage[] {
	const messages: NodeSubSessionMessage[] = [];
	let raw: string;
	try {
		raw = fs.readFileSync(sessionFile, "utf8");
	} catch {
		return messages;
	}
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (!parsed || typeof parsed !== "object") continue;
		const entry = parsed as Record<string, unknown>;
		const entryTimestamp =
			typeof entry.timestamp === "string" || typeof entry.timestamp === "number" ? entry.timestamp : null;
		const rawMessage =
			entry.type === "message" && entry.message && typeof entry.message === "object"
				? (entry.message as Record<string, unknown>)
				: typeof entry.role === "string" && (entry.content !== undefined || entry.message !== undefined)
					? entry
					: null;
		if (rawMessage) {
			const role = typeof rawMessage.role === "string" ? rawMessage.role : "unknown";
			const timestamp =
				typeof rawMessage.timestamp === "number" || typeof rawMessage.timestamp === "string"
					? rawMessage.timestamp
					: entryTimestamp;
			const item: NodeSubSessionMessage = {
				role,
				content: contentToText(rawMessage.content),
				timestamp,
			};
			if (role === "toolResult") {
				if (typeof rawMessage.toolName === "string") item.toolName = rawMessage.toolName;
				if (typeof rawMessage.isError === "boolean") item.isError = rawMessage.isError;
			}
			messages.push(item);
		} else if (entry.type === "custom_message") {
			messages.push({
				role: "system",
				content: contentToText(entry.content),
				timestamp: entryTimestamp,
				entryType: "custom_message",
			});
		}
	}
	return messages;
}

export function getNodeSubSessionHistory(nodeId: string): NodeSubSessionHistory {
	const node = getOpsNodeById(nodeId);
	if (!node) {
		return { node: null, activeRun: null, runs: [], messages: [], isLive: false };
	}
	const runs = querySubagentRunsByNode(node);
	const liveHandle = findLiveSubagentForNode(node.id);
	let activeRun: SubagentRunRow | null = null;
	if (liveHandle) {
		activeRun =
			getSubagentRunById(liveHandle.runId) ?? runs.find((run) => run.id === liveHandle.runId) ?? null;
	}
	if (!activeRun) {
		activeRun = runs.find((run) => run.status === "running") ?? null;
	}
	const isLive = Boolean(liveHandle) || activeRun?.status === "running";

	const sessionFileCandidates: string[] = [];
	if (activeRun?.session_file) sessionFileCandidates.push(activeRun.session_file);
	for (const run of runs) {
		if (run.session_file && !sessionFileCandidates.includes(run.session_file)) {
			sessionFileCandidates.push(run.session_file);
		}
	}
	const existingFile = sessionFileCandidates.find((file) => fs.existsSync(file)) ?? null;
	const messages = existingFile ? parseSessionFileMessages(existingFile) : [];

	return { node, activeRun, runs, messages, isLive };
}

export function createSubagentTools(deps: SubagentRunnerDeps): ToolDefinition[] {
	const spawnTool = defineTool({
		name: "spawn_subagent",
		label: "Spawn Subagent",
		description:
			"Delegate a bounded subtask to an isolated child AgentSession using an orthogonal execution mode (explore=read-only/fast, worker=isolated-rw/reasoning, verify=independent-critic) and optional focus `packs` for context hygiene.",
		parameters: Type.Object({
			role: Type.String({
				description: "Short task label for canvas tracking (e.g., 'source-auditor', 'heap-poc', 'poc-verifier').",
			}),
			task: Type.String({
				description: "Clear, self-contained task prompt for the child agent.",
			}),
			mode: Type.Optional(
				Type.String({
					description:
						"Orthogonal execution archetype: explore (read-only/fast), worker (isolated scratch+browser/reasoning), or verify (independent/critic model).",
				}),
			),
			packs: Type.Optional(
				Type.Array(Type.String(), {
					description:
						"Optional Toolpack IDs to focus this subagent's context & SOP (e.g. ['re-binary-pack'], ['pwn-pack'], ['web-pentest-pack']).",
				}),
			),
			provider: Type.Optional(
				Type.String({ description: "Optional provider override (e.g., 'local-fast', 'deepseek')." }),
			),
			model: Type.Optional(
				Type.String({ description: "Optional model ID override (e.g., 'qwen2.5-coder:7b')." }),
			),
			thinkingLevel: Type.Optional(
				Type.String({ description: "Optional thinking level: off, minimal, low, medium, high." }),
			),
			roleProfile: Type.Optional(
				Type.String({
					description:
						"Optional execution archetype ID (explore, worker, verify, general; legacy domain IDs auto-map to archetype+packs).",
				}),
			),
			readOnly: Type.Optional(
				Type.Boolean({ description: "If true, restrict subagent to read-only tools." }),
			),
			timeoutSeconds: Type.Optional(
				Type.Number({ description: "Optional timeout in seconds (default 300, max 1800)." }),
			),
			async: Type.Optional(
				Type.Boolean({
					description: "If true, run in background and auto-wake the parent session when completed.",
				}),
			),
			anchorNodeId: Type.Optional(
				Type.String({
					description: "Ops Graph node ID to anchor this spawned branch under (creates a child branch node + spawns edge).",
				}),
			),
			branchTitle: Type.Optional(
				Type.String({
					description: "Branch node title (defaults to '<role>: <first 40 chars of task>').",
				}),
			),
			spawnMode: Type.Optional(
				Type.String({
					description: "Branch spawn mode: deep_dive | verify | parallel_explore.",
				}),
			),
		}),
		async execute(_toolCallId, params, signal) {
			const res = await launchNodeBranchSubagent(deps, {
				role: params.role,
				task: params.task,
				mode: params.mode,
				packs: params.packs,
				provider: params.provider,
				model: params.model,
				thinkingLevel: params.thinkingLevel,
				roleProfile: params.roleProfile,
				readOnly: params.readOnly,
				timeoutSeconds: params.timeoutSeconds,
				async: params.async,
				anchorNodeId: params.anchorNodeId,
				branchTitle: params.branchTitle,
				spawnMode: params.spawnMode,
				signal,
			});

			if (!res.ok && res.status === "failed" && !res.runId) {
				return {
					content: [{ type: "text" as const, text: res.error || "Failed to spawn subagent." }],
					details: {
						ok: false,
						runId: "",
						role: params.role,
						status: "failed",
						error: res.error || "Failed to spawn subagent.",
						branchNodeId: res.branchNodeId,
						anchorNodeId: res.anchorNodeId,
						spawnMode: res.spawnMode,
					},
					isError: true,
				};
			}

			if (params.async) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Started background subagent ${res.runId} (role=${params.role}, branch=${res.branchNodeId}, task=${res.deferredTaskId}). Parent session will be notified automatically upon completion.`,
						},
					],
					details: {
						ok: res.ok,
						runId: res.runId,
						role: params.role,
						status: res.status,
						error: res.error,
						branchNodeId: res.branchNodeId,
						anchorNodeId: res.anchorNodeId,
						spawnMode: res.spawnMode,
					},
				};
			}

			if (!res.ok) {
				return {
					content: [
						{
							type: "text" as const,
							text: `[subagent ${res.runId} | ${params.role} | ${res.status}] ${res.error}`,
						},
					],
					details: {
						ok: false,
						runId: res.runId,
						role: params.role,
						status: res.status,
						error: res.error,
						branchNodeId: res.branchNodeId,
						anchorNodeId: res.anchorNodeId,
						spawnMode: res.spawnMode,
					},
					isError: true,
				};
			}

			return {
				content: [
					{
						type: "text" as const,
						text: `[subagent ${res.runId} | ${params.role} | ${res.status}]\n${res.summary}`,
					},
				],
				details: {
					ok: true,
					runId: res.runId,
					role: params.role,
					status: res.status,
					error: "",
					branchNodeId: res.branchNodeId,
					anchorNodeId: res.anchorNodeId,
					spawnMode: res.spawnMode,
				},
			};
		},
	});

	const listTool = defineTool({
		name: "list_subagents",
		label: "List Subagents",
		description: "List subagent runs created by the current parent session.",
		parameters: Type.Object({}),
		async execute() {
			const runs = listSubagentRunsBySession(deps.parentSessionId);
			if (runs.length === 0) {
				return {
					content: [{ type: "text", text: "No subagent runs recorded in this session." }],
					details: { runs: [] },
				};
			}
			const lines = runs.map((r) => {
				const dur = r.ended_at ? `${((r.ended_at - r.started_at) / 1000).toFixed(1)}s` : "running";
				const branch = r.branch_node_id ? ` branch=${r.branch_node_id}` : "";
				return `${r.id} | role=${r.role} | status=${r.status} | model=${r.provider ?? "-"}/${r.model ?? "-"} | ${dur}${branch}`;
			});
			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details: { runs },
			};
		},
	});

	const abortTool = defineTool({
		name: "abort_subagent",
		label: "Abort Subagent",
		description: "Abort a currently running subagent by run_id.",
		parameters: Type.Object({
			run_id: Type.String({ description: "Subagent run ID (e.g., sub_xxxx)." }),
		}),
		async execute(_toolCallId, params) {
			const existing = getSubagentRunById(params.run_id);
			if (!existing) {
				return {
					content: [{ type: "text", text: `Subagent run "${params.run_id}" not found.` }],
					details: { ok: false, runId: params.run_id },
					isError: true,
				};
			}
			const aborted = await abortSubagentRun(params.run_id);
			if (aborted) {
				deps.emitToParent({ type: "subagent_event", action: "aborted", run: getSubagentRunById(params.run_id) });
			}
			return {
				content: [
					{
						type: "text",
						text: aborted ? `Aborted subagent ${params.run_id}.` : `Subagent ${params.run_id} is not active.`,
					},
				],
				details: { ok: aborted, runId: params.run_id },
			};
		},
	});

	const steerTool = defineTool({
		name: "steer_subagent",
		label: "Steer Running Subagent",
		description: "Send mid-flight steering guidance to a currently running subagent without aborting it.",
		parameters: Type.Object({
			run_id: Type.String({ description: "Active subagent run ID (e.g., sub_xxxx)." }),
			message: Type.String({ description: "Concise steering instruction or updated constraint." }),
		}),
		async execute(_toolCallId, params) {
			const active = activeSubagents.get(params.run_id);
			if (!active) {
				return {
					content: [{ type: "text", text: `Subagent ${params.run_id} is not currently running.` }],
					details: { ok: false, runId: params.run_id },
					isError: true,
				};
			}
			await active.steer(params.message);
			return {
				content: [{ type: "text", text: `Sent steering guidance to subagent ${params.run_id}.` }],
				details: { ok: true, runId: params.run_id },
			};
		},
	});

	return [
		spawnTool as unknown as ToolDefinition,
		listTool as unknown as ToolDefinition,
		abortTool as unknown as ToolDefinition,
		steerTool as unknown as ToolDefinition,
	];
}
