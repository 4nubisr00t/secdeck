import * as fs from "node:fs";
import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import {
	SessionManager,
	type ToolDefinition,
	defineTool,
} from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { createLimiter } from "../hanako/lib/workflow/concurrency.js";
import type { AgentSessionFactory } from "./agent-factory.js";
import {
	type WorkspaceRow,
	getSubagentRunById,
	getWorkspaceById,
	insertSubagentRun,
	listSubagentRunsBySession,
	updateSubagentRun,
} from "./db.js";
import type { DeferredResultCoordinator } from "./deferred-coordinator.js";
import { getEffectiveRoleProfile } from "./role-profiles.js";
import { getWorkspaceSubagentsDir } from "./workspace-manager.js";

interface ActiveSubagent {
	runId: string;
	aborted: boolean;
	abort: () => Promise<void>;
	steer: (message: string) => Promise<void>;
}

const DEFAULT_SUBAGENT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_CONCURRENT_SUBAGENTS = 3;

const activeSubagents = new Map<string, ActiveSubagent>();
const subagentLimiter = createLimiter({
	maxConcurrent: MAX_CONCURRENT_SUBAGENTS,
	maxTotal: Number.MAX_SAFE_INTEGER,
});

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
	return Boolean(updated);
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

export function createSubagentTools(deps: {
	workspaceId: string;
	parentSessionId: string;
	agentFactory: AgentSessionFactory;
	deferredCoordinator: DeferredResultCoordinator;
	emitToParent: (event: unknown) => void;
}): ToolDefinition[] {
	const spawnTool = defineTool({
		name: "spawn_subagent",
		label: "Spawn Subagent",
		description:
			"Delegate a bounded subtask to an isolated child AgentSession using a unified Role Assistant preset (general, web-audit, whitebox, miniprogram, mobile-re, verifier) with its curated skills, role-specific domain tools, prompt addon, model tier routing, runtime guards, and inherited workspace safety boundaries.",
		parameters: Type.Object({
			role: Type.String({
				description: "Short task role label for tracking (e.g., 'recon-parser', 'source-auditor', 'poc-verifier').",
			}),
			task: Type.String({
				description: "Clear, self-contained task prompt for the child assistant.",
			}),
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
						"Unified Role Assistant ID (general, web-audit, whitebox, miniprogram, mobile-re, verifier). Applies the assistant's prompt addon, curated active skills, domain tool groups, read-only defaults, and model tier routing.",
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
		}),
		async execute(_toolCallId, params, signal) {
			const ws: WorkspaceRow | undefined = getWorkspaceById(deps.workspaceId);
			if (!ws) {
				return {
					content: [{ type: "text", text: "Workspace not found." }],
					details: { ok: false, runId: "", role: params.role, status: "failed", error: "Workspace not found." },
					isError: true,
				};
			}

			const profile = params.roleProfile ? getEffectiveRoleProfile(params.roleProfile) : null;
			const subagentsDir = getWorkspaceSubagentsDir(ws);
			fs.mkdirSync(subagentsDir, { recursive: true });
			const sessionManager = SessionManager.create(ws.root_dir, subagentsDir);
			const sessionFile = sessionManager.getSessionFile() ?? null;

			const runRow = insertSubagentRun({
				workspace_id: ws.id,
				parent_session_id: deps.parentSessionId,
				role: params.role,
				task: params.task,
				provider: params.provider ?? ws.default_provider ?? null,
				model: params.model ?? ws.default_model ?? null,
				session_file: sessionFile,
			});

			deps.emitToParent({ type: "subagent_event", action: "started", run: runRow });

			const deferredTask = params.async
				? deps.deferredCoordinator.createTask({
						workspaceId: ws.id,
						parentSessionId: deps.parentSessionId,
						kind: "subagent",
						label: `${params.role} (${runRow.id})`,
						triggerParentTurn: true,
					})
				: null;

			if (deferredTask) {
				deps.emitToParent({ type: "deferred_task_event", task: deferredTask });
			}

			const timeoutMs = Math.min(
				Math.max(10_000, Math.floor((params.timeoutSeconds ?? DEFAULT_SUBAGENT_TIMEOUT_MS / 1000) * 1000)),
				30 * 60 * 1000,
			);

			interface SubagentToolResult {
				content: Array<{ type: "text"; text: string }>;
				details: { ok: boolean; runId: string; role: string; status: string; error: string };
				isError?: boolean;
			}

			const executeChild = async (): Promise<SubagentToolResult> => {
				return (await subagentLimiter.run(async (): Promise<SubagentToolResult> => {
					const { session: childSession } = await deps.agentFactory.createSession({
						mode: "subagent",
						workspace: ws,
						sessionId: deps.parentSessionId,
						subagentRunId: runRow.id,
						sessionManager,
						emit: deps.emitToParent,
						roleProfileId: profile?.id ?? "general",
						provider: params.provider,
						modelId: params.model,
						thinkingLevel: params.thinkingLevel as ThinkingLevel | undefined,
						readOnly: params.readOnly,
					});

					const activeHandle: ActiveSubagent = {
						runId: runRow.id,
						aborted: false,
						abort: () => childSession.abort(),
						steer: (message: string) =>
							childSession.prompt(message, { streamingBehavior: "steer" }),
					};
					activeSubagents.set(runRow.id, activeHandle);

					const unsubProgress = childSession.subscribe((ev) => {
						if (ev.type === "tool_execution_start" || ev.type === "tool_execution_end") {
							deps.emitToParent({
								type: "subagent_progress",
								runId: runRow.id,
								role: params.role,
								eventType: ev.type,
								toolName: (ev as { toolName?: string }).toolName || "",
							});
						}
					});

					let timedOut = false;
					const timeoutTimer = setTimeout(() => {
						timedOut = true;
						activeHandle.aborted = true;
						childSession.abort().catch(() => {});
					}, timeoutMs);

					const onAbortSignal = () => {
						activeHandle.aborted = true;
						childSession.abort().catch(() => {});
					};
					if (!params.async) {
						signal?.addEventListener("abort", onAbortSignal, { once: true });
					}

					try {
						const systemHint = [
							`You are a focused subagent (${params.role}) operating inside workspace "${ws.name}".`,
							`Return a concise, factual summary of what you observed, exact file/line or request/response evidence, and any Ops Graph updates performed.`,
						].join("\n");

						await childSession.prompt(`${systemHint}\n\nTask:\n${params.task}`);

						if (timedOut) {
							throw new Error(`Subagent timed out after ${Math.round(timeoutMs / 1000)}s`);
						}

						const summary = extractLastAssistantText(
							childSession.messages as Array<{ role?: string; content?: unknown }>,
						);
						const finalStatus = activeHandle.aborted ? "aborted" : "completed";
						const updated = updateSubagentRun(runRow.id, {
							status: finalStatus,
							summary,
							provider: childSession.model?.provider ?? runRow.provider,
							model: childSession.model?.id ?? runRow.model,
							ended_at: Date.now(),
						});
						deps.emitToParent({ type: "subagent_event", action: finalStatus, run: updated });

						if (deferredTask) {
							const doneTask = await deps.deferredCoordinator.completeTask(deferredTask.id, summary);
							deps.emitToParent({ type: "deferred_task_event", task: doneTask });
						}

						return {
							content: [
								{
									type: "text" as const,
									text: `[subagent ${runRow.id} | ${params.role} | ${finalStatus}]\n${summary}`,
								},
							],
							details: {
								ok: finalStatus === "completed",
								runId: runRow.id,
								role: params.role,
								status: finalStatus,
								error: "",
							},
						};
					} catch (err) {
						const errMsg = err instanceof Error ? err.message : String(err);
						const finalStatus = activeHandle.aborted && !timedOut ? "aborted" : "failed";
						const updated = updateSubagentRun(runRow.id, {
							status: finalStatus,
							error: errMsg,
							provider: childSession.model?.provider ?? runRow.provider,
							model: childSession.model?.id ?? runRow.model,
							ended_at: Date.now(),
						});
						deps.emitToParent({ type: "subagent_event", action: finalStatus, run: updated });

						if (deferredTask) {
							const failTask = await deps.deferredCoordinator.failTask(
								deferredTask.id,
								errMsg,
								finalStatus === "aborted",
							);
							deps.emitToParent({ type: "deferred_task_event", task: failTask });
						}

						return {
							content: [
								{
									type: "text" as const,
									text: `[subagent ${runRow.id} | ${params.role} | ${finalStatus}] ${errMsg}`,
								},
							],
							details: {
								ok: false,
								runId: runRow.id,
								role: params.role,
								status: finalStatus,
								error: errMsg,
							},
							isError: true,
						};
					} finally {
						clearTimeout(timeoutTimer);
						if (!params.async) {
							signal?.removeEventListener("abort", onAbortSignal);
						}
						unsubProgress();
						activeSubagents.delete(runRow.id);
						childSession.dispose();
					}
				})) as SubagentToolResult;
			};

			if (params.async) {
				executeChild().catch(() => {});
				return {
					content: [
						{
							type: "text",
							text: `Started background subagent ${runRow.id} (role=${params.role}, task=${deferredTask?.id}). Parent session will be notified automatically upon completion.`,
						},
					],
					details: { ok: true, runId: runRow.id, role: params.role, status: "running", error: "" },
				};
			}

			return executeChild();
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
				return `${r.id} | role=${r.role} | status=${r.status} | model=${r.provider ?? "-"}/${r.model ?? "-"} | ${dur}`;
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
