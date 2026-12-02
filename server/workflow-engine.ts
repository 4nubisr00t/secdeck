import * as path from "node:path";
import {
	type AuthStorage,
	DefaultResourceLoader,
	type ModelRegistry,
	SessionManager,
	SettingsManager,
	type ToolDefinition,
	createAgentSession,
	defineTool,
} from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { createLimiter } from "../hanako/lib/workflow/concurrency.js";
import { WorkflowJournal } from "../hanako/lib/workflow/journal.js";
import { createIdleWatchdog, normalizeRunLimits } from "../hanako/lib/workflow/run-limits.js";
import { EXTRA_SKILLS_DIRS, PI_AGENT_DIR } from "./config.js";
import {
	type WorkflowRunRow,
	getWorkflowRunById,
	getWorkspaceById,
	insertWorkflowRun,
	updateWorkflowRun,
} from "./db.js";
import type { ApprovalGateway } from "./approval-gateway.js";
import type { DeferredResultCoordinator } from "./deferred-coordinator.js";

export interface WorkflowStepSpec {
	id: string;
	role: string;
	promptTemplate: string;
	provider?: string;
	model?: string;
	readOnly?: boolean;
	expectJson?: boolean;
}

export interface WorkflowStepJournal {
	id: string;
	role: string;
	status: "pending" | "running" | "completed" | "failed" | "aborted";
	output?: string;
	parsedJson?: unknown;
	error?: string;
	durationMs?: number;
}

const MAX_STEPS = 12;

function extractAssistantText(messages: ReadonlyArray<{ role?: string; content?: unknown }>): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role !== "assistant") continue;
		if (typeof m.content === "string") return m.content;
		if (Array.isArray(m.content)) {
			const texts = m.content
				.filter((p): p is { type?: string; text?: string } => Boolean(p && typeof p === "object"))
				.filter((p) => p.type === "text" && typeof p.text === "string")
				.map((p) => p.text ?? "");
			if (texts.length > 0) return texts.join("\n").trim();
		}
	}
	return "";
}

function tryExtractJson(text: string): unknown {
	const fenced = text.match(/```json\s*([\s\S]*?)```/i);
	const candidate = fenced ? fenced[1].trim() : text.trim();
	try {
		return JSON.parse(candidate);
	} catch {
		return null;
	}
}

function interpolateTemplate(
	tpl: string,
	ctx: { input: string; prev: string; steps: Record<string, string> },
): string {
	return tpl
		.replace(/\{\{input\}\}/g, ctx.input)
		.replace(/\{\{prev\}\}/g, ctx.prev)
		.replace(/\{\{step\.([a-zA-Z0-9_-]+)\}\}/g, (_m, id: string) => ctx.steps[id] ?? "");
}

export class WorkflowEngine {
	private activeAborts = new Map<string, () => Promise<void>>();

	async abortWorkflow(runId: string): Promise<boolean> {
		const fn = this.activeAborts.get(runId);
		if (!fn) return false;
		await fn();
		updateWorkflowRun(runId, {
			status: "aborted",
			error: "Aborted by operator",
			ended_at: Date.now(),
		});
		return true;
	}

	async runWorkflow(opts: {
		workspaceId: string;
		sessionId: string | null;
		name: string;
		input?: string;
		steps: WorkflowStepSpec[];
		authStorage: AuthStorage;
		modelRegistry: ModelRegistry;
		approvalGateway: ApprovalGateway;
		emit?: (ev: unknown) => void;
		deferredCoordinator?: DeferredResultCoordinator;
		asyncTask?: boolean;
	}): Promise<WorkflowRunRow> {
		if (opts.steps.length === 0 || opts.steps.length > MAX_STEPS) {
			throw new Error(`Workflow must contain between 1 and ${MAX_STEPS} steps.`);
		}
		const ws = getWorkspaceById(opts.workspaceId);
		if (!ws) throw new Error(`Workspace not found: ${opts.workspaceId}`);

		const journal: WorkflowStepJournal[] = opts.steps.map((s) => ({
			id: s.id,
			role: s.role,
			status: "pending",
		}));

		const runRow = insertWorkflowRun({
			workspace_id: ws.id,
			session_id: opts.sessionId,
			name: opts.name,
			steps_json: JSON.stringify(journal),
		});

		const deferredTask = opts.asyncTask && opts.sessionId && opts.deferredCoordinator
			? opts.deferredCoordinator.createTask({
					workspaceId: ws.id,
					parentSessionId: opts.sessionId,
					kind: "workflow",
					label: opts.name,
					triggerParentTurn: true,
				})
			: null;

		const executeChain = async (): Promise<WorkflowRunRow> => {
			let aborted = false;
			let activeChildAbort: (() => Promise<void>) | null = null;
			this.activeAborts.set(runRow.id, async () => {
				aborted = true;
				if (activeChildAbort) await activeChildAbort();
			});

			const journalFile = path.join(ws.root_dir, "workflows", `${runRow.id}.jsonl`);
			const wfJournal = new WorkflowJournal(journalFile);
			const limits = normalizeRunLimits({});
			const limiter = createLimiter({ maxConcurrent: limits.maxConcurrent, maxTotal: MAX_STEPS * 2 });
			const watchdog = createIdleWatchdog({
				idleTimeoutMs: limits.idleTimeoutMs,
				onIdleTimeout: () => {
					aborted = true;
					activeChildAbort?.().catch(() => {});
				},
			});
			watchdog.start();

			const stepOutputs: Record<string, string> = {};
			let prevOutput = opts.input ?? "";

			try {
				for (let idx = 0; idx < opts.steps.length; idx++) {
					if (aborted) throw new Error("Workflow aborted");
					watchdog.feed();

					const step = opts.steps[idx];
					journal[idx].status = "running";
					updateWorkflowRun(runRow.id, {
						current_step: idx,
						steps_json: JSON.stringify(journal),
					});
					opts.emit?.({ type: "workflow_event", run: getWorkflowRunById(runRow.id) });

					const started = Date.now();
					const prompt = interpolateTemplate(step.promptTemplate, {
						input: opts.input ?? "",
						prev: prevOutput,
						steps: stepOutputs,
					});

					const provider = step.provider || ws.default_provider || null;
					const modelId = step.model || ws.default_model || null;
					const cacheKey = WorkflowJournal.computeKey(prompt, {
						stepId: step.id,
						role: step.role,
						provider,
						modelId,
						readOnly: Boolean(step.readOnly),
					});

					const outText = String(await limiter.run(async (): Promise<string> => {
						const model = provider && modelId ? opts.modelRegistry.find(provider, modelId) : undefined;
						const settingsManager = SettingsManager.create(ws.root_dir, PI_AGENT_DIR);
						const loader = new DefaultResourceLoader({
							cwd: ws.root_dir,
							agentDir: PI_AGENT_DIR,
							settingsManager,
							additionalSkillPaths: EXTRA_SKILLS_DIRS,
							extensionFactories: [
								opts.approvalGateway.createExtensionFactory({
									workspaceId: ws.id,
									sessionId: opts.sessionId || runRow.id,
									subagentRunId: `${runRow.id}:${step.id}`,
									emit: opts.emit ?? (() => {}),
								}),
							],
						});
						await loader.reload();

						const sm = SessionManager.create(ws.root_dir, path.join(ws.root_dir, "subagents"));
						const { session: child } = await createAgentSession({
							cwd: ws.root_dir,
							agentDir: PI_AGENT_DIR,
							authStorage: opts.authStorage,
							modelRegistry: opts.modelRegistry,
							model,
							tools: step.readOnly
								? ["read", "grep", "find", "ls"]
								: ["read", "bash", "edit", "write", "grep", "find", "ls"],
							resourceLoader: loader,
							sessionManager: sm,
							settingsManager,
						});

						activeChildAbort = () => child.abort();
						try {
							await child.prompt(`Role: ${step.role}\n\n${prompt}`);
							return extractAssistantText(child.messages as Array<{ role?: string; content?: unknown }>);
						} finally {
							activeChildAbort = null;
							child.dispose();
						}
					}));

					watchdog.feed();
					wfJournal.record(idx + 1, cacheKey, outText, aborted ? "aborted" : "ok");
					journal[idx].status = aborted ? "aborted" : "completed";
					journal[idx].output = outText;
					journal[idx].durationMs = Date.now() - started;
					if (step.expectJson) {
						journal[idx].parsedJson = tryExtractJson(outText);
					}
					stepOutputs[step.id] = outText;
					prevOutput = outText;

					updateWorkflowRun(runRow.id, {
						current_step: idx + 1,
						steps_json: JSON.stringify(journal),
					});
				}

				const finalRow = updateWorkflowRun(runRow.id, {
					status: "completed",
					steps_json: JSON.stringify(journal),
					output_json: JSON.stringify({ final: prevOutput, steps: stepOutputs }),
					ended_at: Date.now(),
				})!;
				opts.emit?.({ type: "workflow_event", run: finalRow });

				if (deferredTask && opts.deferredCoordinator) {
					await opts.deferredCoordinator.completeTask(deferredTask.id, prevOutput.slice(0, 4000));
				}
				return finalRow;
			} catch (err) {
				const errMsg = err instanceof Error ? err.message : String(err);
				const failedRow = updateWorkflowRun(runRow.id, {
					status: aborted ? "aborted" : "failed",
					steps_json: JSON.stringify(journal),
					error: errMsg,
					ended_at: Date.now(),
				})!;
				opts.emit?.({ type: "workflow_event", run: failedRow });
				if (deferredTask && opts.deferredCoordinator) {
					await opts.deferredCoordinator.failTask(deferredTask.id, errMsg, aborted);
				}
				return failedRow;
			} finally {
				watchdog.stop();
				this.activeAborts.delete(runRow.id);
			}
		};

		if (opts.asyncTask) {
			executeChain().catch(() => {});
			return runRow;
		}
		return executeChain();
	}

	createWorkflowTool(deps: {
		workspaceId: string;
		sessionId: string;
		authStorage: AuthStorage;
		modelRegistry: ModelRegistry;
		approvalGateway: ApprovalGateway;
		emit: (ev: unknown) => void;
		deferredCoordinator: DeferredResultCoordinator;
	}): ToolDefinition {
		const engine = this;
		const tool = defineTool({
			name: "run_workflow",
			label: "Run Deterministic Workflow",
			description:
				"Execute a multi-step deterministic agent workflow with step journaling and {{input}} / {{prev}} / {{step.<id>}} interpolation.",
			parameters: Type.Object({
				name: Type.String({ description: "Workflow name." }),
				input: Type.Optional(Type.String({ description: "Initial input passed as {{input}}." })),
				async: Type.Optional(Type.Boolean({ description: "If true, run in background and auto-notify when finished." })),
				steps: Type.Array(
					Type.Object({
						id: Type.String(),
						role: Type.String(),
						promptTemplate: Type.String(),
						provider: Type.Optional(Type.String()),
						model: Type.Optional(Type.String()),
						readOnly: Type.Optional(Type.Boolean()),
						expectJson: Type.Optional(Type.Boolean()),
					}),
				),
			}),
			async execute(_toolCallId, params) {
				const run = await engine.runWorkflow({
					workspaceId: deps.workspaceId,
					sessionId: deps.sessionId,
					name: params.name,
					input: params.input,
					steps: params.steps,
					authStorage: deps.authStorage,
					modelRegistry: deps.modelRegistry,
					approvalGateway: deps.approvalGateway,
					emit: deps.emit,
					deferredCoordinator: deps.deferredCoordinator,
					asyncTask: Boolean(params.async),
				});
				if (params.async) {
					return {
						content: [{ type: "text", text: `Workflow ${run.id} (${run.name}) started asynchronously.` }],
						details: { ok: true, runId: run.id, status: run.status },
					};
				}
				const out = run.output_json ? (JSON.parse(run.output_json) as { final?: string }).final || "" : run.error || "";
				return {
					content: [{ type: "text", text: `[workflow ${run.id} | ${run.status}]\n${out}` }],
					details: { ok: run.status === "completed", runId: run.id, status: run.status },
					isError: run.status !== "completed",
				};
			},
		});
		return tool as unknown as ToolDefinition;
	}
}
