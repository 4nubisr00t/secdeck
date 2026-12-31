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
import type { CanvasObserver } from "./canvas-observer.js";
import {
	applyWorkerStructuredReportToBoard,
	buildBoardSnapshotPrompt,
	parseWorkerStructuredReport,
} from "./board-protocol.js";
import {
	type OpsNodeRow,
	type SubagentRunRow,
	type WorkspaceRow,
	appendOpsNodeHint,
	claimOpsIntentAtomic,
	db,
	getOpsNodeById,
	getSubagentRunById,
	getWorkspaceById,
	insertSubagentRun,
	listCapabilitiesByWorkspace,
	listOpsNodesByWorkspace,
	listSubagentRunsBySession,
	releaseOpsIntentClaim,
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
import { recordToolExecutionReceipt } from "./runtime/evidence-gate.js";
import { autoIngestSecurityToolOutput } from "./runtime/tool-output-parsers.js";
import { RunTraceRecorder } from "./runtime/trace-recorder.js";
import type { SkillTier } from "./skill-registry.js";
import type { SubagentSpawnMode } from "./types-canvas.js";
import { getWorkspaceRunScratchDir, getWorkspaceSubagentsDir } from "./workspace-manager.js";

/** Runaway fork-bomb safety ceiling for recursive tree orchestration (Leader & Worker are dual faces of every tree node). */
export const MAX_ORCHESTRATION_DEPTH = 5;
/** Token threshold separating clean in-place promotion vs lossless distilled Evidence Pack promotion. */
export const PROMOTION_CLEAN_TOKEN_THRESHOLD = 40_000;

export type PromotionTrack = "in_place_clean" | "distilled_evidence_pack";

export function canSpawnLeaderAtDepth(depth: number): boolean {
	return depth === 0;
}

export function evaluatePromotionTrack(estimatedTokens: number): PromotionTrack {
	return estimatedTokens < PROMOTION_CLEAN_TOKEN_THRESHOLD ? "in_place_clean" : "distilled_evidence_pack";
}

export function estimateSessionFileTokens(sessionFile: string | null | undefined): number {
	if (!sessionFile) return 0;
	try {
		const stat = fs.statSync(sessionFile);
		if (!stat.isFile()) return 0;
		// Conservative JSONL-to-token ratio (~3.5 UTF-8 bytes per token including tool payloads)
		return Math.ceil(stat.size / 3.5);
	} catch {
		return 0;
	}
}

export function buildDistilledEvidencePack(opts: {
	workspaceId: string;
	sourceRun: SubagentRunRow;
	domain?: string;
	mission: string;
	track: PromotionTrack;
	estimatedTokens: number;
}): string {
	const facts = listCapabilitiesByWorkspace(opts.workspaceId)
		.filter((c) => c.status === "active")
		.slice(0, 12);
	const allNodes = listOpsNodesByWorkspace(opts.workspaceId);
	const deadEnds = allNodes
		.filter((n) => n.status === "dead_end" || n.status === "false_positive")
		.slice(0, 8);
	const sourceNode = opts.sourceRun.branch_node_id ? getOpsNodeById(opts.sourceRun.branch_node_id) : undefined;

	const lines: string[] = [
		`<distilled_evidence_pack track="${opts.track}" source_run="${opts.sourceRun.id}" source_tokens_est="${opts.estimatedTokens}"${opts.domain ? ` domain="${opts.domain}"` : ""}>`,
		`- 晋升交接任务：${opts.mission}`,
		`- 原 Worker 角色：${opts.sourceRun.role} (${opts.sourceRun.status})${sourceNode ? ` | 锚点节点：${sourceNode.label} (${sourceNode.id})` : ""}`,
	];

	if (facts.length > 0) {
		lines.push("- **已证实核心原语（Facts，严禁丢精度）**：");
		for (const f of facts) {
			lines.push(
				`  - [${f.kind}] ${f.object}: \`${f.value_summary || f.verb}\`${f.evidence ? ` (ref: ${f.evidence})` : ""}`,
			);
		}
	}
	if (deadEnds.length > 0) {
		lines.push("- **已证伪死胡同（Dead-Ends，勿重复投入）**：");
		for (const d of deadEnds) {
			lines.push(`  - [${d.id}] ${d.label}${d.summary ? ` — ${d.summary.slice(0, 120)}` : ""}`);
		}
	}
	if (opts.sourceRun.summary?.trim()) {
		const clipped = opts.sourceRun.summary.trim().slice(0, 2600);
		lines.push("- **原 Worker 精炼结案报告与发现**：", clipped);
	}
	lines.push("</distilled_evidence_pack>");
	return lines.join("\n");
}

export interface SubagentRunnerDeps {
	workspaceId: string;
	parentSessionId: string;
	/** Direct parent subagent run ID when spawned recursively by another subagent (null for root session). */
	parentRunId?: string | null;
	/** Current recursion depth in the agent tree (0 = Root session, 1 = direct child, 2+ = nested descendant). */
	depth?: number;
	/** Owning branch/leader node ID for attribution on child Board nodes. */
	ownerLeaderId?: string | null;
	agentFactory: AgentSessionFactory;
	deferredCoordinator: DeferredResultCoordinator;
	canvasObserver?: CanvasObserver;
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
	turns: number;
	toolCalls: number;
	lastTool: string;
	abort: () => Promise<void>;
	steer: (message: string) => Promise<void>;
	emitWorkspace?: (event: unknown) => void;
}

/** Default 0 = no wall-clock timeout for long-running SRC/CTF subagents (opt-in via explicit timeoutSeconds). */
const DEFAULT_SUBAGENT_TIMEOUT_MS = 0;
const DEFAULT_INTENT_LEASE_MS = 24 * 60 * 60 * 1000;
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

function extractLastAssistantOutcome(
	messages: ReadonlyArray<{ role?: string; content?: unknown; stopReason?: string; errorMessage?: string }>,
): { text: string; isError: boolean; errorMessage: string } {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role !== "assistant") continue;
		let text = "";
		if (typeof m.content === "string") {
			text = m.content.trim();
		} else if (Array.isArray(m.content)) {
			const texts = m.content
				.filter((part): part is { type?: string; text?: string } => Boolean(part && typeof part === "object"))
				.filter((part) => part.type === "text" && typeof part.text === "string")
				.map((part) => part.text ?? "");
			text = texts.join("\n").trim();
		}
		if (m.stopReason === "error" || (!text && typeof m.errorMessage === "string" && m.errorMessage.trim())) {
			return {
				text,
				isError: true,
				errorMessage: (m.errorMessage || "Subagent model returned stopReason=error").trim(),
			};
		}
		if (text) return { text, isError: false, errorMessage: "" };
	}
	return { text: "(no assistant output)", isError: false, errorMessage: "" };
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

export function isSubagentActive(runId: string): boolean {
	return activeSubagents.has(runId);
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
	hierarchyTier?: SkillTier;
	domain?: string;
	taskQuery?: string;
	focusPacks?: string[];
	extraTools?: ToolDefinition[];
	toolGroups?: ("source" | "ops" | "toolpack" | "kb" | "memory" | "browser" | "mcp" | "todo")[];
	provider?: string;
	model?: string;
	thinkingLevel?: string;
	readOnly?: boolean;
	timeoutMs: number;
	maxTurns?: number;
	maxTokens?: number;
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
				workingDir: ws.root_dir,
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
				thinkingLevel: options.thinkingLevel as ThinkingLevel | undefined,
				readOnly: options.readOnly,
				guards: {
					...(typeof options.maxTurns === "number" && options.maxTurns > 0 ? { maxTurns: options.maxTurns } : {}),
					...(typeof options.maxTokens === "number" && options.maxTokens > 0 ? { maxTokens: options.maxTokens } : {}),
				},
			});

			const emitWorkspace = (event: unknown) => emitWorkspaceEvent(deps, ws.id, event);
			const activeHandle: ActiveSubagent = {
				runId: runRow.id,
				nodeId,
				parentSessionId: options.parentSessionId,
				workspaceId: ws.id,
				aborted: false,
				turns: 0,
				toolCalls: 0,
				lastTool: "",
				abort: () => childSession.abort(),
				steer: (message: string) => childSession.prompt(message, { streamingBehavior: "steer" }),
				emitWorkspace,
			};
			activeSubagents.set(runRow.id, activeHandle);

			// Immediately persist resolved provider/model onto subagent_runs so list_subagents & UI show real model while running
			if (childSession.model?.provider || childSession.model?.id) {
				const resolvedRun = updateSubagentRun(runRow.id, {
					provider: childSession.model?.provider ?? runRow.provider,
					model: childSession.model?.id ?? runRow.model,
				});
				if (resolvedRun) {
					deps.emitToParent({ type: "subagent_event", action: "updated", run: resolvedRun });
				}
			}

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
			const runStartedAt = Date.now();
			let turnsCompleted = 0;
			let toolCallsCompleted = 0;
			const observerTargetOpts = {
				streamKey: runRow.id,
				preferredParentNodeId: nodeId,
				roleLabel: role,
			};

			const unsubProgress = childSession.subscribe((ev) => {
				if (ev.type === "turn_end") {
					turnsCompleted += 1;
					activeHandle.turns = turnsCompleted;
					// Non-blocking milestone heartbeat every 25 turns so Leader/Operator can inspect or steer
					// without the harness ever force-killing productive long-horizon workers.
					if (turnsCompleted > 0 && turnsCompleted % 25 === 0) {
						const milestoneEvent = {
							type: "subagent_milestone",
							workspaceId: ws.id,
							runId: runRow.id,
							nodeId,
							role,
							turns: turnsCompleted,
							toolCalls: toolCallsCompleted,
							elapsedSec: Math.round((Date.now() - runStartedAt) / 1000),
							message: `子代理 ${role} 已持续推进 ${turnsCompleted} 轮（累计调用工具 ${toolCallsCompleted} 次，未硬杀，由总控/操作员按需纠偏或终止）`,
						};
						deps.emitToParent(milestoneEvent);
						emitWorkspace(milestoneEvent);
					}
				} else if (ev.type === "tool_execution_start") {
					const tcId = String((ev as { toolCallId?: string }).toolCallId || "");
					const toolName = (ev as { toolName?: string }).toolName || "";
					activeHandle.lastTool = toolName;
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
					toolCallsCompleted += 1;
					activeHandle.toolCalls = toolCallsCompleted;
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
					const outTextForReceipt = Array.isArray(resultObj?.content)
						? resultObj.content.map((c) => c?.text || "").join("\n")
						: "";
					recordToolExecutionReceipt({
						workspaceId: ws.id,
						sessionId: options.parentSessionId,
						runId: runRow.id,
						toolName,
						outputText: outTextForReceipt,
						isError,
					});
					if (resultObj?.details?.evidenceGateDowngraded) {
						trace.append({ kind: "evidence_gate_downgrade", toolName });
					}
					if (!isError && toolName === "bash" && outTextForReceipt.length > 20) {
						const ingested = autoIngestSecurityToolOutput({
							workspaceId: ws.id,
							stdout: outTextForReceipt,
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
					if (!isError) {
						deps.canvasObserver?.onToolComplete(
							ws.id,
							options.parentSessionId,
							toolName,
							() => childSession.messages,
							() => childSession.model,
							observerTargetOpts,
						);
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
			const timeoutTimer =
				options.timeoutMs > 0
					? setTimeout(() => {
							timedOut = true;
							activeHandle.aborted = true;
							childSession.abort().catch(() => {});
						}, options.timeoutMs)
					: null;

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

				const outcome = extractLastAssistantOutcome(
					childSession.messages as Array<{
						role?: string;
						content?: unknown;
						stopReason?: string;
						errorMessage?: string;
					}>,
				);
				if (outcome.isError && !activeHandle.aborted) {
					const usedProvider = childSession.model?.provider || scheduledProvider;
					if (/429|rate|stall|timeout|502|503|504|network|econn|socket|overloaded/i.test(outcome.errorMessage)) {
						sharedRunScheduler.reportRateLimit(usedProvider, 45_000);
					}
					throw new Error(outcome.errorMessage);
				}
				const rawSummary = outcome.text;
				const finalStatus = activeHandle.aborted ? "aborted" : "completed";
				deps.canvasObserver?.onTurnEnd(
					ws.id,
					options.parentSessionId,
					() => childSession.messages,
					() => childSession.model,
					observerTargetOpts,
				);

				// Parse & deterministically commit structured Worker report onto Shared Board (zero info loss)
				let summary = rawSummary;
				const parsedReport = parseWorkerStructuredReport(rawSummary);
				if (parsedReport) {
					const boardRes = applyWorkerStructuredReportToBoard({
						workspaceId: ws.id,
						sessionId: options.parentSessionId,
						parentNodeId: nodeId,
						ownerLeaderId: options.parentSessionId,
						runId: runRow.id,
						role,
						report: parsedReport,
						opsGraph: new OpsGraphManager(),
					});
					if (boardRes.proposals.length > 0) {
						const proposalLines = boardRes.proposals.map(
							(p, idx) =>
								`${idx + 1}. [${p.action || "split_worker"}${p.domain ? ` / ${p.domain}` : ""}] ${p.title}${p.rationale ? ` — ${p.rationale}` : ""}`,
						);
						summary = `${rawSummary}\n\n[Board 已自动落盘: Facts=${boardRes.appliedFacts}, Artifacts=${boardRes.appliedArtifacts}, DeadEnds=${boardRes.appliedDeadEnds}, rev=${boardRes.boardRev}]\n[Worker 启发提案 next_proposals]\n${proposalLines.join("\n")}`;
					}
				}

				recordStats(finalStatus !== "completed");
				const updated = updateSubagentRun(runRow.id, {
					status: finalStatus,
					summary,
					provider: childSession.model?.provider ?? runRow.provider,
					model: childSession.model?.id ?? runRow.model,
					ended_at: Date.now(),
				});
				finalizeBoundNode(ws.id, nodeId, finalStatus, summary);
				if (nodeId) {
					releaseOpsIntentClaim({
						workspaceId: ws.id,
						nodeId,
						runId: runRow.id,
					});
				}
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

				const directParentLive = deps.parentRunId ? activeSubagents.get(deps.parentRunId) : undefined;
				if (directParentLive) {
					const clipped = summary.length > 3200 ? `${summary.slice(0, 3197)}...` : summary;
					const settlementNote = `Background child subagent ${runRow.id} (role=${role}, status=${finalStatus}) settled.\nIts closing summary:\n${clipped}`;
					await directParentLive.steer(settlementNote).catch(() => {});
					if (options.deferredTaskId) {
						const doneTask = await deps.deferredCoordinator.completeTask(options.deferredTaskId, summary);
						deps.emitToParent({ type: "deferred_task_event", task: doneTask });
					}
				} else if (options.deferredTaskId) {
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
				if (timeoutTimer) clearTimeout(timeoutTimer);
				if (options.signal) {
					options.signal.removeEventListener("abort", onAbortSignal);
				}
				unsubProgress();
				deps.canvasObserver?.disposeSession(runRow.id);
				activeSubagents.delete(runRow.id);
				releaseOpsIntentClaim({ workspaceId: ws.id, nodeId: nodeId ?? undefined, runId: runRow.id });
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
	/** Optional specialization domain (reverse / pwn / web / crypto / mobile / misc). */
	domain?: string;
	/** Explicit role-tiered skill level override. */
	hierarchyTier?: SkillTier;
	/** Explicit node_type override on the Shared Board (e.g. "leader"). */
	nodeTypeOverride?: "intent" | "step" | "leader";
	/** Optional relation override for anchor edge (e.g. "provides_artifact"). */
	edgeRelationOverride?: string;
	/** Optional extra tools granted to a Depth-1 Domain Leader (never to Depth-2 Workers). */
	extraTools?: ToolDefinition[];
	/** Optional restricted tool groups (e.g. read-only KB scout). */
	toolGroups?: ("source" | "ops" | "toolpack" | "kb" | "memory" | "browser" | "mcp" | "todo")[];
	/** Optional extra metadata merged onto the branch OpsNode. */
	extraNodeMeta?: Record<string, unknown>;
	roleProfile?: string;
	readOnly?: boolean;
	timeoutSeconds?: number;
	maxTurns?: number;
	maxTokens?: number;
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
	if (!anchorNode && deps.parentRunId) {
		const parentRun = getSubagentRunById(deps.parentRunId);
		if (parentRun?.branch_node_id) {
			const parentBranchNode = getOpsNodeById(parentRun.branch_node_id);
			if (parentBranchNode && parentBranchNode.workspace_id === ws.id) {
				anchorNode = parentBranchNode;
			}
		}
	}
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

	const childDepth = (deps.depth ?? 0) + 1;
	const runRow = insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: deps.parentSessionId,
		parent_run_id: deps.parentRunId ?? null,
		depth: childDepth,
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
	const nodeType = params.nodeTypeOverride ?? (spawnMode === "verify" ? "step" : "intent");
	const effectiveOwnerLeaderId =
		nodeType === "leader" ? branchNodeId : deps.ownerLeaderId || deps.parentSessionId;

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
			session_id: deps.parentSessionId,
			owner_leader_id: effectiveOwnerLeaderId,
			node_type: nodeType,
			subtype: params.domain?.trim() || spawnMode,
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
				domain: params.domain || null,
				depth: nodeType === "leader" ? 1 : Math.min(MAX_ORCHESTRATION_DEPTH, (deps.depth ?? 0) + 1),
				runId: runRow.id,
				anchorNodeId: effectiveAnchorNodeId,
				...(params.extraNodeMeta ?? {}),
			},
		});
		if (anchorNode && anchorNode.id !== branchNodeId) {
			upsertOpsEdge({
				workspace_id: ws.id,
				source_id: anchorNode.id,
				target_id: branchNodeId,
				relation: params.edgeRelationOverride || "spawns",
				label: role,
			});
		} else {
			// Always connect top-level spawned branch/leader nodes to the workspace root so the canvas
			// renders a coherent live command tree instead of disconnected floating islands.
			opsGraphManager.ensureScopeNodes(ws.id);
			const rootId = opsGraphManager.getScopeRootId(ws.id);
			if (rootId && rootId !== branchNodeId) {
				upsertOpsEdge({
					workspace_id: ws.id,
					source_id: rootId,
					target_id: branchNodeId,
					relation: params.edgeRelationOverride || "spawns",
					label: role,
				});
			}
		}
	}

	const timeoutMs =
		typeof params.timeoutSeconds === "number" && Number.isFinite(params.timeoutSeconds) && params.timeoutSeconds > 0
			? Math.max(10_000, Math.floor(params.timeoutSeconds * 1000))
			: DEFAULT_SUBAGENT_TIMEOUT_MS;

	// Atomically claim Intent lock on this branch node so sibling parallel workers never collide
	claimOpsIntentAtomic({
		workspaceId: ws.id,
		nodeId: branchNodeId,
		runId: runRow.id,
		role,
		leaseMs: timeoutMs > 0 ? timeoutMs + 60_000 : DEFAULT_INTENT_LEASE_MS,
		ownerLeaderId: effectiveOwnerLeaderId,
	});

	// Immediate graph + subagent + branch events so BOTH the canvas AND chat subagent switcher update at 0ms!
	deps.emitToParent({ type: "subagent_event", action: "started", run: runRow });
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
	const notifyRootViaDeferred = !deps.parentRunId;
	if (isAsync && params.deferNotifyParent !== false) {
		const deferredTask = deps.deferredCoordinator.createTask({
			workspaceId: ws.id,
			parentSessionId: deps.parentSessionId,
			kind: "subagent",
			label: `${role} (${runRow.id})`,
			triggerParentTurn: notifyRootViaDeferred,
		});
		deferredTaskId = deferredTask.id;
		deps.emitToParent({ type: "deferred_task_event", task: deferredTask });
	}

	// Recursive tree ("Leader & Worker 一体两面"): every non-read-only agent below the runaway
	// recursion ceiling natively receives subagent orchestration tools so it can branch out
	// parallel sub-directions (e.g., multiple stego/exploit hypotheses) without waiting on root.
	const recursiveChildTools =
		!readOnly && childDepth < MAX_ORCHESTRATION_DEPTH
			? createSubagentTools({
					...deps,
					parentRunId: runRow.id,
					depth: childDepth,
					ownerLeaderId: branchNodeId,
				})
			: [];
	const mergedExtraToolsMap = new Map<string, ToolDefinition>();
	for (const t of recursiveChildTools) mergedExtraToolsMap.set(t.name, t);
	for (const t of params.extraTools ?? []) mergedExtraToolsMap.set(t.name, t);
	const effectiveExtraTools = Array.from(mergedExtraToolsMap.values());

	// Default 0 = uncapped long-horizon execution (no arbitrary turn-count kill);
	// explicit positive params.maxTurns is still honored if a caller/test opts in.
	const effectiveMaxTurns =
		typeof params.maxTurns === "number" && Number.isFinite(params.maxTurns) && params.maxTurns > 0
			? Math.floor(params.maxTurns)
			: 0;
	const effectiveMaxTokens =
		typeof params.maxTokens === "number" && Number.isFinite(params.maxTokens) && params.maxTokens > 0
			? Math.floor(params.maxTokens)
			: undefined;

	const boardSnap = buildBoardSnapshotPrompt(ws.id, {
		sessionId: deps.parentSessionId,
		excludeRunId: runRow.id,
	});

	const budgetNote = effectiveMaxTurns > 0 ? ` (explicit turn limit: ${effectiveMaxTurns})` : " (no hard turn cap)";
	const canBranchChildren = effectiveExtraTools.some((t) => t.name === "spawn_subagent");
	const systemHint = [
		`You are a tree-node Agent (${role}, mode=${profile.id}, depth=${childDepth}) inside workspace "${ws.name}", bound to Board node \`${branchNodeId}\`${budgetNote}.`,
		canBranchChildren
			? `**一体两面（递归树能力）**：你既是执行者也是子分支统筹者。单线清晰时直接推进；一旦出现多个互不依赖的假设/方向（如多种隐写通道、多个服务入口/二进制），无需干等汇报，可直接调用 \`spawn_subagent(async: true)\` 在你当前节点下并行分叉子代理分头探索并汇总结果。`
			: "",
		`当前工作目录直接为工作区根目录（与 read/write/ls 路径一致）；临时产物写入 Isolated Run Scratch Directory。若需查看 PNG/JPG/WEBP 图片（截图、频谱图、视频帧），直接用 \`read\` 肉眼查看。`,
		`中途拿到关键精确突破（密钥/偏移/凭据/入口/核心函数或明确死胡同）时，直接调 1 次 \`board_commit_fact\` 立刻同步共享画布。若收到旁路观察者发来的 \`<observer_advisory>\`，结合战况自主决策。`,
		`任务结束时，除精炼人话结论外，务必在回复末尾附一个 \`\`\`secdeck-report\`\`\` JSON 块（包含 \`outcome\`, \`facts\`[含精确 value 与 evidence_ref], \`artifacts\`[磁盘产物路径], \`dead_ends\`, \`next_proposals\`），确保精确坐标零丢失。`,
	]
		.filter(Boolean)
		.join("\n");
	const initialPrompt = [systemHint, boardSnap.text, projectionPrompt, `Task:\n${task}`]
		.filter(Boolean)
		.join("\n\n");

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
			hierarchyTier: params.hierarchyTier ?? (nodeType === "leader" ? "leader" : "worker"),
			domain: params.domain,
			taskQuery: task.slice(0, 240),
			focusPacks,
			extraTools: effectiveExtraTools.length > 0 ? effectiveExtraTools : undefined,
			toolGroups: params.toolGroups,
			provider: params.provider,
			model: params.model,
			thinkingLevel: params.thinkingLevel,
			readOnly,
			timeoutMs,
			maxTurns: effectiveMaxTurns,
			maxTokens: effectiveMaxTokens,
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
	toolCallId?: string;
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
				if (typeof rawMessage.toolCallId === "string") item.toolCallId = rawMessage.toolCallId;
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

export interface SubagentTranscriptMessage {
	role: string;
	content: string;
	thinking?: string;
	toolCalls?: Array<{ id?: string; name: string; argsText: string }>;
	timestamp: number | string | null;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	entryType?: string;
}

export interface SubagentRunTranscript {
	run: SubagentRunRow | null;
	isLive: boolean;
	messages: SubagentTranscriptMessage[];
	siblings: SubagentRunRow[];
}

function parseRichSubagentMessages(sessionFile: string): SubagentTranscriptMessage[] {
	const messages: SubagentTranscriptMessage[] = [];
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
			const parts = Array.isArray(rawMessage.content) ? rawMessage.content : null;
			const textChunks: string[] = [];
			const thinkingChunks: string[] = [];
			const toolCalls: Array<{ id?: string; name: string; argsText: string }> = [];

			if (parts) {
				for (const part of parts) {
					if (!part || typeof part !== "object") continue;
					const p = part as Record<string, unknown>;
					if (p.type === "thinking" && typeof p.thinking === "string" && p.thinking.trim()) {
						thinkingChunks.push(p.thinking.trim());
					} else if (p.type === "text" && typeof p.text === "string" && p.text.trim()) {
						textChunks.push(p.text);
					} else if (p.type === "toolCall" && typeof p.name === "string") {
						let argsText = "";
						try {
							argsText = JSON.stringify(p.arguments ?? {}, null, 2);
						} catch {
							argsText = String(p.arguments ?? "");
						}
						toolCalls.push({
							id: typeof p.id === "string" ? p.id : undefined,
							name: p.name,
							argsText: argsText.slice(0, 2000),
						});
					}
				}
			} else {
				const fallback = contentToText(rawMessage.content);
				if (fallback) textChunks.push(fallback);
			}

			const item: SubagentTranscriptMessage = {
				role,
				content: textChunks.join("\n").trim(),
				timestamp,
			};
			if (thinkingChunks.length > 0) item.thinking = thinkingChunks.join("\n\n");
			if (toolCalls.length > 0) item.toolCalls = toolCalls;
			if (role === "toolResult") {
				if (typeof rawMessage.toolCallId === "string") item.toolCallId = rawMessage.toolCallId;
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

export function getSubagentRunTranscript(runId: string): SubagentRunTranscript {
	const run = getSubagentRunById(runId) ?? null;
	if (!run) {
		return { run: null, isLive: false, messages: [], siblings: [] };
	}
	const isLive = activeSubagents.has(run.id) || run.status === "running";
	const messages =
		run.session_file && fs.existsSync(run.session_file)
			? parseRichSubagentMessages(run.session_file)
			: [];
	const siblings = listSubagentRunsBySession(run.parent_session_id);
	return { run, isLive, messages, siblings };
}

export interface LaunchDomainLeaderParams {
	domain: string;
	mission: string;
	title?: string;
	sourceNodeId?: string | null;
	packs?: string[];
	provider?: string;
	model?: string;
	thinkingLevel?: string;
	timeoutSeconds?: number;
	maxTurns?: number;
	async?: boolean;
	signal?: AbortSignal;
	extraNodeMeta?: Record<string, unknown>;
}

/**
 * Spawns a Depth-1 Domain Leader (hard ceiling: only Root/Planner at depth=0 may invoke).
 * Creates a deterministic `node_type: "leader"` branch head on the Shared Board and equips
 * the Leader with Depth-1 orchestration tools (`spawn_subagent` for Depth-2 Workers + `spawn_kb_scout`,
 * strictly excluding `spawn_leader` and `promote_to_leader`).
 */
export async function launchDomainLeader(
	deps: SubagentRunnerDeps,
	params: LaunchDomainLeaderParams,
): Promise<LaunchNodeBranchResult> {
	const currentDepth = deps.depth ?? 0;
	const domain = params.domain.trim().toLowerCase() || "general";
	if (!canSpawnLeaderAtDepth(currentDepth)) {
		return {
			ok: false,
			runId: "",
			branchNodeId: null,
			anchorNodeId: params.sourceNodeId?.trim() || null,
			role: `leader-${domain}`,
			status: "failed",
			error: `Depth ceiling reached (current depth=${currentDepth}, max=${MAX_ORCHESTRATION_DEPTH}): only Root/Planner (depth=0) may spawn a Domain Leader.`,
			summary: "",
			deferredTaskId: null,
			roleProfile: "general",
			spawnMode: "deep_dive",
		};
	}

	const leaderNodeId = `leader_${crypto.randomUUID().slice(0, 10)}`;
	const leaderChildTools = createSubagentTools({
		...deps,
		depth: 1,
		ownerLeaderId: leaderNodeId,
	});
	const title = params.title?.trim() || `[Leader:${domain}] ${truncateSingleLine(params.mission, 36)}`;
	const leaderDirective = [
		`你是领域指挥官 Domain Leader（domain=${domain}，depth=1，不可再建 Leader，可按需用 spawn_subagent 派发最多并行 Depth-2 Workers；逆风卡壳/连续 3 次报错时用 spawn_kb_scout 查静态知识库）。`,
		`你的职责：统筹本领域攻击面拆解、给 Worker 明确边界、避免重复试错、把关键精确原语通过 board_commit_fact 落到共享画布，并在结案时附 \`\`\`secdeck-report\`\`\` 汇总。`,
		"",
		`领域任务目标：\n${params.mission}`,
	].join("\n");

	return launchNodeBranchSubagent(deps, {
		role: `leader-${domain}`,
		task: leaderDirective,
		mode: "worker",
		roleProfile: "general",
		hierarchyTier: "leader",
		domain,
		packs: params.packs,
		provider: params.provider,
		model: params.model,
		thinkingLevel: params.thinkingLevel,
		timeoutSeconds: params.timeoutSeconds,
		maxTurns: params.maxTurns,
		async: params.async,
		anchorNodeId: params.sourceNodeId ?? null,
		reuseNodeId: leaderNodeId,
		branchTitle: title,
		spawnMode: "deep_dive",
		nodeTypeOverride: "leader",
		edgeRelationOverride: params.sourceNodeId ? "provides_artifact" : undefined,
		extraTools: leaderChildTools,
		extraNodeMeta: {
			isDomainLeader: true,
			domain,
			...(params.extraNodeMeta ?? {}),
		},
		signal: params.signal,
	});
}

export interface PromoteWorkerToLeaderParams {
	sourceRunId: string;
	domain: string;
	mission: string;
	title?: string;
	packs?: string[];
	async?: boolean;
	signal?: AbortSignal;
}

export interface PromoteWorkerToLeaderResult extends LaunchNodeBranchResult {
	promotionTrack?: PromotionTrack;
	estimatedTokens?: number;
}

/**
 * Dual-track Worker -> Domain Leader promotion (v4):
 * - `< 40,000` estimated tokens: `in_place_clean` fast promotion (clean summary + Facts/Artifacts handoff)
 * - `>= 40,000` estimated tokens: `distilled_evidence_pack` lossless fresh Depth-1 Leader spawn
 * Always places the promoted Leader at sibling Depth 1 (never exceeds Depth 2).
 */
export async function promoteWorkerToLeader(
	deps: SubagentRunnerDeps,
	params: PromoteWorkerToLeaderParams,
): Promise<PromoteWorkerToLeaderResult> {
	const currentDepth = deps.depth ?? 0;
	const domain = params.domain.trim().toLowerCase() || "general";
	if (!canSpawnLeaderAtDepth(currentDepth)) {
		return {
			ok: false,
			runId: "",
			branchNodeId: null,
			anchorNodeId: null,
			role: `leader-${domain}`,
			status: "failed",
			error: `Depth ceiling reached (current depth=${currentDepth}): only Root/Planner (depth=0) may promote a Worker to Domain Leader.`,
			summary: "",
			deferredTaskId: null,
			roleProfile: "general",
			spawnMode: "deep_dive",
		};
	}

	const sourceRun = getSubagentRunById(params.sourceRunId.trim());
	if (!sourceRun || sourceRun.workspace_id !== deps.workspaceId) {
		return {
			ok: false,
			runId: "",
			branchNodeId: null,
			anchorNodeId: null,
			role: `leader-${domain}`,
			status: "failed",
			error: `Source worker run not found in workspace: ${params.sourceRunId}`,
			summary: "",
			deferredTaskId: null,
			roleProfile: "general",
			spawnMode: "deep_dive",
		};
	}

	const estimatedTokens = estimateSessionFileTokens(sourceRun.session_file);
	const promotionTrack = evaluatePromotionTrack(estimatedTokens);
	const evidencePack = buildDistilledEvidencePack({
		workspaceId: deps.workspaceId,
		sourceRun,
		domain,
		mission: params.mission,
		track: promotionTrack,
		estimatedTokens,
	});

	const promotedMission = [
		`你由原 Worker (${sourceRun.id} / ${sourceRun.role}) 通过双轨升格机制（track=${promotionTrack}, est_tokens=${estimatedTokens}）晋升为全新干净的 Depth-1 领域指挥官。`,
		`下方已为你无损移交所有已证实原语、产物路径、已排除死胡同与结案发现——请直接基于这些精确证据统筹后续多分支推进，切勿重复原 Worker 的原始探索。`,
		"",
		evidencePack,
	].join("\n");

	const res = await launchDomainLeader(deps, {
		domain,
		mission: promotedMission,
		title: params.title?.trim() || `[Leader:${domain}] 升格接管 · ${truncateSingleLine(params.mission, 28)}`,
		sourceNodeId: sourceRun.branch_node_id ?? null,
		packs: params.packs,
		async: params.async,
		signal: params.signal,
		extraNodeMeta: {
			promotedFromRunId: sourceRun.id,
			promotionTrack,
			sourceEstimatedTokens: estimatedTokens,
		},
	});

	return {
		...res,
		promotionTrack,
		estimatedTokens,
	};
}

export function createSubagentTools(deps: SubagentRunnerDeps): ToolDefinition[] {
	const currentDepth = deps.depth ?? 0;
	// Hard depth ceiling: Depth-2 Workers NEVER receive spawning tools.
	if (currentDepth >= MAX_ORCHESTRATION_DEPTH) {
		return [];
	}

	const spawnTool = defineTool({
		name: "spawn_subagent",
		label: "Spawn Subagent",
		description:
			"派发独立隔离上下文的轻量子代理分担高噪或可并行的子任务，完成后仅向主会话带回精炼结论（保持主会话上下文干净不膨胀）。高频适用场景：(1) mode='explore' 只读快扫大目录/大源码/批量静态特征；(2) mode='worker' 并行验证多个独立假设、拆解多个子模块/二进制、或跑耗时求解/动态脚本；(3) mode='verify' 独立对抗复现结论。只需传 role、task、mode 即可启动，其余参数全可选。",
		parameters: Type.Object({
			role: Type.String({
				description: "Short task label (e.g., 'binary-triage', 'crypto-solver', 'poc-verify').",
			}),
			task: Type.String({
				description: "Clear, self-contained task prompt and exact deliverable expected back.",
			}),
			mode: Type.Optional(
				Type.String({
					description:
						"Execution mode: explore (read-only/fast triage), worker (isolated rw/reasoning deep dive), or verify (independent critic).",
				}),
			),
			packs: Type.Optional(
				Type.Array(Type.String(), {
					description:
						"Optional Toolpack IDs to focus this subagent's context & SOP (e.g. ['re-binary-pack'], ['pwn-pack'], ['web-pentest-pack']).",
				}),
			),
			provider: Type.Optional(
				Type.String({ description: "Optional provider override (omit to inherit configured tier routing, e.g., 'opencode-go', 'helunox')." }),
			),
			model: Type.Optional(
				Type.String({ description: "Optional model ID override (omit to inherit configured tier routing)." }),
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
				Type.Number({ description: "Optional wall-clock timeout in seconds (omit or 0 for unlimited long-running tasks)." }),
			),
			maxTurns: Type.Optional(
				Type.Number({ description: "Optional turn limit (omit or 0 for unlimited long-horizon runs; platform emits non-blocking milestone reports instead of force-killing)." }),
			),
			maxTokens: Type.Optional(
				Type.Number({ description: "Optional hard context token budget for this worker." }),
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
				maxTurns: params.maxTurns,
				maxTokens: params.maxTokens,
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
				const live = activeSubagents.get(r.id);
				const dur = r.ended_at
					? `${((r.ended_at - r.started_at) / 1000).toFixed(1)}s`
					: `${((Date.now() - r.started_at) / 1000).toFixed(0)}s (running)`;
				const liveInfo = live
					? ` | turns=${live.turns} tools=${live.toolCalls}${live.lastTool ? ` last=${live.lastTool}` : ""}`
					: "";
				const treeInfo = `${r.parent_run_id ? ` parent=${r.parent_run_id}` : ""} depth=${r.depth || 1}`;
				const branch = r.branch_node_id ? ` branch=${r.branch_node_id}` : "";
				return `${r.id} | role=${r.role} | status=${r.status} | model=${r.provider ?? "-"}/${r.model ?? "-"} | ${dur}${liveInfo}${treeInfo}${branch}`;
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

	const kbScoutTool = defineTool({
		name: "spawn_kb_scout",
		label: "Disadvantage KB Scout",
		description:
			"逆风局/卡壳专用的低成本只读静态知识库侦察兵（顺风推进时严禁调用）。当遭遇连续报错死循环、多方向死胡同、或不熟悉的底层保护/协议机制时，派发只读快模型 Worker 检索本地静态知识库（kb_search/kb_read），仅带回 2-3 条全新替代假设与精确条目引用，不污染当前主上下文。",
		parameters: Type.Object({
			symptom: Type.String({
				description: "Current stall symptom, dead-end summary, or unfamiliar mechanism/error.",
			}),
			keywords: Type.Optional(
				Type.Array(Type.String(), {
					description: "Optional focused search terms (e.g. ['glibc 2.39', 'house of apple', 'upx custom']).",
				}),
			),
			anchorNodeId: Type.Optional(
				Type.String({ description: "Optional Board node ID where the stall occurred." }),
			),
		}),
		async execute(_toolCallId, params, signal) {
			const kwLine =
				Array.isArray(params.keywords) && params.keywords.length > 0
					? `建议优先检索关键词：${params.keywords.join(", ")}`
					: "";
			const scoutTask = [
				"你是逆风局只读静态知识库侦察兵（KB Scout）。严禁执行任何渗透命令、修改文件或联网。",
				"请仅使用 kb_list / kb_search / kb_read（以及必要时只读 grep）检索工作区已挂载的静态知识库，针对下方卡壳症状提取 2-3 条具体可落地的新思路/绕过方法与精确文件路径引用，严禁大段粘贴原文。",
				kwLine,
				`当前卡壳症状 / 阻塞点：\n${params.symptom}`,
			]
				.filter(Boolean)
				.join("\n\n");

			const res = await launchNodeBranchSubagent(deps, {
				role: "kb-scout",
				task: scoutTask,
				mode: "explore",
				readOnly: true,
				toolGroups: ["kb", "memory"],
				hierarchyTier: "starter",
				async: false,
				anchorNodeId: params.anchorNodeId ?? null,
				branchTitle: `KB 侦察: ${truncateSingleLine(params.symptom, 32)}`,
				spawnMode: "parallel_explore",
				signal,
			});

			if (!res.ok) {
				return {
					content: [{ type: "text" as const, text: `[kb-scout ${res.runId} | ${res.status}] ${res.error}` }],
					details: { ok: false, runId: res.runId, branchNodeId: res.branchNodeId, status: res.status },
					isError: true,
				};
			}
			return {
				content: [{ type: "text" as const, text: `[kb-scout ${res.runId}]\n${res.summary}` }],
				details: { ok: true, runId: res.runId, branchNodeId: res.branchNodeId, status: res.status },
			};
		},
	});

	const tools: ToolDefinition[] = [
		spawnTool as unknown as ToolDefinition,
		kbScoutTool as unknown as ToolDefinition,
		listTool as unknown as ToolDefinition,
		abortTool as unknown as ToolDefinition,
		steerTool as unknown as ToolDefinition,
	];

	if (canSpawnLeaderAtDepth(currentDepth)) {
		const spawnLeaderTool = defineTool({
			name: "spawn_leader",
			label: "Spawn Domain Leader",
			description:
				"由根控（depth=0）拉起一个独立的 Depth-1 领域指挥官（Domain Leader，例如 reverse/pwn/web/crypto/mobile）。仅当存在独立跨领域攻击面或需要专职多分支统筹时使用（硬上限 depth ≤ 2，Leader 下方只可派发 Depth-2 Worker，不可再套娃建 Leader）。",
			parameters: Type.Object({
				domain: Type.String({
					description: "Domain specialization (e.g. 'reverse', 'pwn', 'web', 'crypto', 'mobile', 'misc').",
				}),
				mission: Type.String({
					description: "Clear mission objective, target scope, and expected deliverables for this Domain Leader.",
				}),
				title: Type.Optional(Type.String({ description: "Optional Board leader node title." })),
				sourceNodeId: Type.Optional(
					Type.String({ description: "Optional artifact/discovery node ID triggering this Domain Leader." }),
				),
				packs: Type.Optional(Type.Array(Type.String(), { description: "Optional focused Toolpack IDs." })),
				maxTurns: Type.Optional(Type.Number({ description: "Optional turn budget (default 40)." })),
				async: Type.Optional(
					Type.Boolean({ description: "Run asynchronously and auto-wake Planner upon completion." }),
				),
			}),
			async execute(_toolCallId, params, signal) {
				const res = await launchDomainLeader(deps, {
					domain: params.domain,
					mission: params.mission,
					title: params.title,
					sourceNodeId: params.sourceNodeId,
					packs: params.packs,
					maxTurns: params.maxTurns,
					async: params.async,
					signal,
				});
				if (!res.ok) {
					return {
						content: [{ type: "text" as const, text: res.error || "Failed to spawn domain leader." }],
						details: { ok: false, runId: res.runId, branchNodeId: res.branchNodeId, status: res.status },
						isError: true,
					};
				}
				return {
					content: [
						{
							type: "text" as const,
							text: params.async
								? `Started Domain Leader ${res.runId} (domain=${params.domain}, leaderNode=${res.branchNodeId}, task=${res.deferredTaskId}).`
								: `[Domain Leader ${res.runId} | ${params.domain} | ${res.status}]\n${res.summary}`,
						},
					],
					details: { ok: true, runId: res.runId, branchNodeId: res.branchNodeId, status: res.status },
				};
			},
		});

		const promoteToLeaderTool = defineTool({
			name: "promote_to_leader",
			label: "Promote Worker to Domain Leader",
			description:
				"当某 Worker 在探索中挖出重大独立方向（如从 Web 挖出定制二进制/内网凭据）且建议升格统筹时，由根控（depth=0）将其双轨升格为平级 Depth-1 Domain Leader：<40K Token 快速清爽升格，≥40K Token 自动切换无损蒸馏证据包（Facts+Artifacts+Dead-Ends）拉起干净新 Leader，确保零精度丢失且严守 depth ≤ 2。",
			parameters: Type.Object({
				sourceRunId: Type.String({ description: "Completed/active Worker run ID (sub_xxxx) to promote." }),
				domain: Type.String({ description: "Target domain for the promoted Leader (e.g. 'reverse', 'pwn', 'web')." }),
				mission: Type.String({ description: "Clear follow-up mission for the promoted Domain Leader." }),
				title: Type.Optional(Type.String({ description: "Optional Board leader node title." })),
				packs: Type.Optional(Type.Array(Type.String(), { description: "Optional focused Toolpack IDs." })),
				async: Type.Optional(Type.Boolean({ description: "Run asynchronously (default false)." })),
			}),
			async execute(_toolCallId, params, signal) {
				const res = await promoteWorkerToLeader(deps, {
					sourceRunId: params.sourceRunId,
					domain: params.domain,
					mission: params.mission,
					title: params.title,
					packs: params.packs,
					async: params.async,
					signal,
				});
				if (!res.ok) {
					return {
						content: [{ type: "text" as const, text: res.error || "Failed to promote worker." }],
						details: {
							ok: false,
							runId: res.runId,
							branchNodeId: res.branchNodeId,
							promotionTrack: res.promotionTrack ?? null,
							estimatedTokens: res.estimatedTokens ?? 0,
						},
						isError: true,
					};
				}
				return {
					content: [
						{
							type: "text" as const,
							text: params.async
								? `Promoted worker ${params.sourceRunId} -> Domain Leader ${res.runId} (track=${res.promotionTrack}, estTokens=${res.estimatedTokens}, leaderNode=${res.branchNodeId}).`
								: `[Promoted Leader ${res.runId} | track=${res.promotionTrack} | estTokens=${res.estimatedTokens}]\n${res.summary}`,
						},
					],
					details: {
						ok: true,
						runId: res.runId,
						branchNodeId: res.branchNodeId,
						promotionTrack: res.promotionTrack ?? null,
						estimatedTokens: res.estimatedTokens ?? 0,
					},
				};
			},
		});

		tools.splice(1, 0, spawnLeaderTool as unknown as ToolDefinition, promoteToLeaderTool as unknown as ToolDefinition);
	}

	return tools;
}
