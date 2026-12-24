import * as fs from "node:fs";
import * as path from "node:path";
import {
	SessionManager,
	type ToolDefinition,
	defineTool,
} from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { createLimiter } from "../hanako/lib/workflow/concurrency.js";
import { WorkflowJournal } from "../hanako/lib/workflow/journal.js";
import { createIdleWatchdog, normalizeRunLimits } from "../hanako/lib/workflow/run-limits.js";
import { createStructuredOutputTool } from "../hanako/lib/workflow/structured-output.js";
import type { AgentSessionFactory } from "./agent-factory.js";
import {
	type WorkflowRunRow,
	getWorkflowRunById,
	getWorkspaceById,
	insertWorkflowRun,
	updateWorkflowRun,
} from "./db.js";
import type { DeferredResultCoordinator } from "./deferred-coordinator.js";
import { isRoleProfileId } from "./role-profiles.js";
import { sharedRunScheduler } from "./runtime/run-scheduler.js";
import type { PersistedWorkflowSpec, WorkflowStepJournal, WorkflowStepSpec } from "./types-runtime.js";
import {
	getWorkspaceRunScratchDir,
	getWorkspaceSubagentsDir,
	getWorkspaceWorkflowsDir,
} from "./workspace-manager.js";

export type { WorkflowStepJournal, WorkflowStepSpec };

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

export function evaluateWhenCondition(
	whenExpr: string | undefined,
	ctx: { input: string; prev: string; steps: Record<string, string> },
): boolean {
	if (!whenExpr || !whenExpr.trim()) return true;
	const expr = whenExpr.trim();
	if (expr.toLowerCase() === "always" || expr.toLowerCase() === "true") return true;
	if (expr.toLowerCase() === "never" || expr.toLowerCase() === "false") return false;

	const notContainsMatch = expr.match(/^(.+?)\s+not_contains\s+(.+)$/i);
	if (notContainsMatch) {
		const left = interpolateTemplate(notContainsMatch[1].trim(), ctx).toLowerCase();
		const right = notContainsMatch[2].trim().replace(/^["']|["']$/g, "").toLowerCase();
		return !left.includes(right);
	}

	const containsMatch = expr.match(/^(.+?)\s+contains\s+(.+)$/i);
	if (containsMatch) {
		const left = interpolateTemplate(containsMatch[1].trim(), ctx).toLowerCase();
		const right = containsMatch[2].trim().replace(/^["']|["']$/g, "").toLowerCase();
		return left.includes(right);
	}

	const existsMatch = expr.match(/^(.+?)\s+exists$/i);
	if (existsMatch) {
		const left = interpolateTemplate(existsMatch[1].trim(), ctx).trim();
		return left.length > 0;
	}

	return interpolateTemplate(expr, ctx).trim().length > 0;
}

export function validateDagSteps(steps: WorkflowStepSpec[]): void {
	const ids = new Set<string>();
	for (const s of steps) {
		if (!s.id || !s.id.trim()) throw new Error("Workflow step id cannot be empty.");
		if (ids.has(s.id)) throw new Error(`Duplicate workflow step id: "${s.id}".`);
		ids.add(s.id);
	}
	for (const s of steps) {
		for (const dep of s.dependsOn ?? []) {
			if (!ids.has(dep)) {
				throw new Error(`Workflow step "${s.id}" depends on unknown step "${dep}".`);
			}
			if (dep === s.id) {
				throw new Error(`Workflow step "${s.id}" cannot depend on itself.`);
			}
		}
	}
	// Cycle detection (DFS 3-color)
	const byId = new Map(steps.map((s) => [s.id, s]));
	const state = new Map<string, 1 | 2>();
	const visit = (id: string) => {
		const st = state.get(id);
		if (st === 1) throw new Error(`Workflow DAG contains a cycle involving step "${id}".`);
		if (st === 2) return;
		state.set(id, 1);
		for (const dep of byId.get(id)?.dependsOn ?? []) {
			visit(dep);
		}
		state.set(id, 2);
	};
	for (const s of steps) visit(s.id);
}

export function reconstructWorkflowResumeSpec(prior: WorkflowRunRow): {
	input: string;
	steps: WorkflowStepSpec[];
	fromPersistedSpec: boolean;
} {
	if (prior.spec_json) {
		try {
			const parsed = JSON.parse(prior.spec_json) as Partial<PersistedWorkflowSpec>;
			if (Array.isArray(parsed.steps) && parsed.steps.length > 0) {
				return {
					input: typeof parsed.input === "string" ? parsed.input : "",
					steps: parsed.steps,
					fromPersistedSpec: true,
				};
			}
		} catch {
			/* fall through to legacy steps_json reconstruction */
		}
	}

	let parsedSteps: WorkflowStepJournal[] = [];
	try {
		parsedSteps = JSON.parse(prior.steps_json) as WorkflowStepJournal[];
	} catch {
		throw new Error(`Corrupted steps_json in workflow run ${prior.id}`);
	}
	if (!Array.isArray(parsedSteps) || parsedSteps.length === 0) {
		throw new Error(`No steps found in workflow run ${prior.id}`);
	}

	const specs: WorkflowStepSpec[] = parsedSteps.map((s, idx) => ({
		id: s.id,
		role: s.role,
		dependsOn: s.dependsOn ?? (idx > 0 ? [parsedSteps[idx - 1].id] : []),
		promptTemplate: `Resume step "${s.id}" (role: ${s.role}). Previous context:\n{{prev}}`,
	}));
	return { input: "", steps: specs, fromPersistedSpec: false };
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

	async abortAll(reason = "Interrupted by server shutdown"): Promise<void> {
		const entries = Array.from(this.activeAborts.entries());
		await Promise.allSettled(
			entries.map(async ([runId, fn]) => {
				try {
					await fn();
				} catch {
					/* ignore */
				}
				try {
					updateWorkflowRun(runId, {
						status: "interrupted",
						error: reason,
						ended_at: Date.now(),
					});
				} catch {
					/* ignore */
				}
			}),
		);
		this.activeAborts.clear();
	}

	async resumeWorkflow(opts: {
		runId: string;
		agentFactory: AgentSessionFactory;
		emit?: (ev: unknown) => void;
		deferredCoordinator?: DeferredResultCoordinator;
		asyncTask?: boolean;
	}): Promise<WorkflowRunRow> {
		const prior = getWorkflowRunById(opts.runId);
		if (!prior) throw new Error(`Workflow run not found: ${opts.runId}`);

		const reconstructed = reconstructWorkflowResumeSpec(prior);

		return this.runWorkflow({
			workspaceId: prior.workspace_id,
			sessionId: prior.session_id,
			name: `${prior.name} (Resume)`,
			input: reconstructed.input,
			steps: reconstructed.steps,
			resumeFromRunId: prior.id,
			agentFactory: opts.agentFactory,
			emit: opts.emit,
			deferredCoordinator: opts.deferredCoordinator,
			asyncTask: opts.asyncTask,
		});
	}

	async runWorkflow(opts: {
		workspaceId: string;
		sessionId: string | null;
		name: string;
		input?: string;
		steps: WorkflowStepSpec[];
		resumeFromRunId?: string;
		agentFactory: AgentSessionFactory;
		emit?: (ev: unknown) => void;
		deferredCoordinator?: DeferredResultCoordinator;
		asyncTask?: boolean;
	}): Promise<WorkflowRunRow> {
		if (opts.steps.length === 0 || opts.steps.length > MAX_STEPS) {
			throw new Error(`Workflow must contain between 1 and ${MAX_STEPS} steps.`);
		}
		validateDagSteps(opts.steps);

		const ws = getWorkspaceById(opts.workspaceId);
		if (!ws) throw new Error(`Workspace not found: ${opts.workspaceId}`);

		const journal: WorkflowStepJournal[] = opts.steps.map((s) => ({
			id: s.id,
			role: s.role,
			dependsOn: s.dependsOn,
			status: "pending",
		}));

		const persistedSpec: PersistedWorkflowSpec = {
			input: opts.input ?? "",
			steps: opts.steps,
		};

		const runRow = insertWorkflowRun({
			workspace_id: ws.id,
			session_id: opts.sessionId,
			name: opts.name,
			steps_json: JSON.stringify(journal),
			spec_json: JSON.stringify(persistedSpec),
		});

		const deferredTask =
			opts.asyncTask && opts.sessionId && opts.deferredCoordinator
				? opts.deferredCoordinator.createTask({
						workspaceId: ws.id,
						parentSessionId: opts.sessionId,
						kind: "workflow",
						label: opts.name,
						triggerParentTurn: true,
					})
				: null;

		const executeDag = async (): Promise<WorkflowRunRow> => {
			let aborted = false;
			const activeChildren = new Set<() => Promise<void>>();
			this.activeAborts.set(runRow.id, async () => {
				aborted = true;
				await Promise.allSettled(Array.from(activeChildren).map((fn) => fn()));
			});

			const workflowsDir = getWorkspaceWorkflowsDir(ws);
			const subagentsDir = getWorkspaceSubagentsDir(ws);
			fs.mkdirSync(workflowsDir, { recursive: true });
			fs.mkdirSync(subagentsDir, { recursive: true });

			const journalFile = path.join(workflowsDir, `${runRow.id}.jsonl`);
			const wfJournal = new WorkflowJournal(journalFile);
			const priorJournal = opts.resumeFromRunId
				? WorkflowJournal.load(path.join(workflowsDir, `${opts.resumeFromRunId}.jsonl`))
				: null;

			const limits = normalizeRunLimits({});
			const limiter = createLimiter({ maxConcurrent: Math.max(2, limits.maxConcurrent), maxTotal: MAX_STEPS * 3 });
			const watchdog = createIdleWatchdog({
				idleTimeoutMs: limits.idleTimeoutMs,
				onIdleTimeout: () => {
					aborted = true;
					for (const fn of activeChildren) fn().catch(() => {});
				},
			});
			watchdog.start();

			const stepOutputs: Record<string, string> = {};
			const stepIndexById = new Map(opts.steps.map((s, idx) => [s.id, idx]));
			const completedSet = new Set<string>();
			const failedSet = new Set<string>();
			let completedCount = 0;

			// If no explicit dependsOn is provided anywhere, preserve sequential chaining as default
			const hasAnyExplicitDeps = opts.steps.some((s) => Array.isArray(s.dependsOn));
			const effectiveDeps = new Map<string, string[]>();
			for (let i = 0; i < opts.steps.length; i++) {
				const s = opts.steps[i];
				if (hasAnyExplicitDeps) {
					effectiveDeps.set(s.id, s.dependsOn ?? []);
				} else {
					effectiveDeps.set(s.id, i > 0 ? [opts.steps[i - 1].id] : []);
				}
			}

			const runSingleStep = async (idx: number): Promise<void> => {
				if (aborted) throw new Error("Workflow aborted");
				const step = opts.steps[idx];
				const deps = effectiveDeps.get(step.id) ?? [];
				const prevOutput =
					deps.length > 0
						? deps.map((d) => stepOutputs[d] ?? "").filter(Boolean).join("\n\n---\n\n")
						: opts.input ?? "";

				if (step.when && !evaluateWhenCondition(step.when, { input: opts.input ?? "", prev: prevOutput, steps: stepOutputs })) {
					journal[idx].status = "skipped";
					journal[idx].durationMs = 0;
					stepOutputs[step.id] = "";
					completedSet.add(step.id);
					completedCount += 1;
					updateWorkflowRun(runRow.id, {
						current_step: completedCount,
						steps_json: JSON.stringify(journal),
					});
					opts.emit?.({ type: "workflow_event", run: getWorkflowRunById(runRow.id) });
					return;
				}

				journal[idx].status = "running";
				updateWorkflowRun(runRow.id, {
					current_step: completedCount,
					steps_json: JSON.stringify(journal),
				});
				opts.emit?.({ type: "workflow_event", run: getWorkflowRunById(runRow.id) });

				const started = Date.now();
				const prompt = interpolateTemplate(step.promptTemplate, {
					input: opts.input ?? "",
					prev: prevOutput,
					steps: stepOutputs,
				});

				const roleProfileId =
					step.roleProfile && isRoleProfileId(step.roleProfile)
						? step.roleProfile
						: isRoleProfileId(step.role)
							? step.role
							: "general";

				const cacheKey = WorkflowJournal.computeKey(prompt, {
					stepId: step.id,
					role: step.role,
					roleProfileId,
					provider: step.provider || ws.default_provider || null,
					modelId: step.model || ws.default_model || null,
					readOnly: Boolean(step.readOnly),
					expectJson: Boolean(step.expectJson || step.outputSchema),
				});

				const replayHit = priorJournal?.tryReplay(idx + 1, cacheKey);
				if (replayHit && typeof replayHit.result === "string") {
					wfJournal.record(idx + 1, cacheKey, replayHit.result, "ok", { attempts: 0 });
					journal[idx].status = "completed";
					journal[idx].output = replayHit.result;
					journal[idx].replayed = true;
					journal[idx].durationMs = 0;
					if (step.expectJson || step.outputSchema) {
						journal[idx].parsedJson = tryExtractJson(replayHit.result);
					}
					stepOutputs[step.id] = replayHit.result;
					completedSet.add(step.id);
					completedCount += 1;
					updateWorkflowRun(runRow.id, {
						current_step: completedCount,
						steps_json: JSON.stringify(journal),
					});
					return;
				}

				const maxAttempts = Math.min(3, Math.max(1, (step.retries ?? 0) + 1));
				let lastErr: unknown = null;
				let outText = "";
				let structuredResult: unknown = undefined;
				let attempts = 0;

				for (let attempt = 1; attempt <= maxAttempts; attempt++) {
					if (aborted) throw new Error("Workflow aborted");
					attempts = attempt;
					watchdog.feed();

					const useStructured = Boolean(step.outputSchema || step.expectJson);
					const structuredHelper = useStructured
						? createStructuredOutputTool(step.outputSchema ?? { type: "object" })
						: null;

					try {
						const stepRunKey = `${runRow.id}:${step.id}`;
						const stepScratchDir = getWorkspaceRunScratchDir(ws, `${runRow.id}_${step.id}`);
						outText = String(
							await limiter.run(async (): Promise<string> =>
								sharedRunScheduler.run(
									{
										runId: stepRunKey,
										workspaceId: ws.id,
										provider: step.provider || ws.default_provider || "default",
										priority: 5,
									},
									async (): Promise<string> => {
										const sm = SessionManager.create(ws.root_dir, subagentsDir);
										const { session: child } = await opts.agentFactory.createSession({
											mode: "workflow",
											workspace: ws,
											sessionId: opts.sessionId || runRow.id,
											subagentRunId: stepRunKey,
											sessionManager: sm,
											workingDir: stepScratchDir,
											emit: opts.emit ?? (() => {}),
											roleProfileId,
											provider: step.provider,
											modelId: step.model,
											readOnly: step.readOnly,
											...(structuredHelper
												? { extraTools: [structuredHelper.tool as unknown as ToolDefinition] }
												: {}),
										});

										const abortChild = () => child.abort();
										activeChildren.add(abortChild);
										try {
											const structuredHint = structuredHelper
												? "\n\nIMPORTANT: Call the `structured_output` tool once with the final JSON result before finishing."
												: "";
											const scratchHint = `[Isolated Step Scratch Directory: ${stepScratchDir} | Workspace Root: ${ws.root_dir}]\n\n`;
											await child.prompt(`${scratchHint}Role: ${step.role}\n\n${prompt}${structuredHint}`);
											return extractAssistantText(
												child.messages as Array<{ role?: string; content?: unknown }>,
											);
										} finally {
											activeChildren.delete(abortChild);
											child.dispose();
											await opts.agentFactory.releaseRunResources(ws.id, stepRunKey).catch(() => {});
										}
									},
								),
							),
						);
						structuredResult = structuredHelper?.getResult();
						if (structuredResult !== undefined && !outText.trim()) {
							outText = JSON.stringify(structuredResult, null, 2);
						}
						lastErr = null;
						break;
					} catch (err) {
						lastErr = err;
						if (attempt < maxAttempts && !aborted) {
							continue;
						}
					}
				}

				if (lastErr) {
					const errMsg = lastErr instanceof Error ? lastErr.message : String(lastErr);
					wfJournal.record(idx + 1, cacheKey, "", aborted ? "aborted" : "error", {
						error: errMsg,
						attempts,
					});
					journal[idx].status = aborted ? "aborted" : "failed";
					journal[idx].error = errMsg;
					journal[idx].attempts = attempts;
					journal[idx].durationMs = Date.now() - started;
					failedSet.add(step.id);
					throw lastErr;
				}

				watchdog.feed();
				wfJournal.record(idx + 1, cacheKey, outText, aborted ? "aborted" : "ok", { attempts });
				journal[idx].status = aborted ? "aborted" : "completed";
				journal[idx].output = outText;
				journal[idx].attempts = attempts;
				journal[idx].durationMs = Date.now() - started;
				if (structuredResult !== undefined) {
					journal[idx].parsedJson = structuredResult;
				} else if (step.expectJson || step.outputSchema) {
					journal[idx].parsedJson = tryExtractJson(outText);
				}
				stepOutputs[step.id] = outText;
				completedSet.add(step.id);
				completedCount += 1;

				updateWorkflowRun(runRow.id, {
					current_step: completedCount,
					steps_json: JSON.stringify(journal),
				});
			};

			try {
				const remaining = new Set(opts.steps.map((s) => s.id));
				while (remaining.size > 0) {
					if (aborted) throw new Error("Workflow aborted");

					const readyIds = Array.from(remaining).filter((id) => {
						const deps = effectiveDeps.get(id) ?? [];
						return deps.every((d) => completedSet.has(d));
					});

					if (readyIds.length === 0) {
						throw new Error("No executable workflow steps remaining (upstream dependency failed).");
					}

					for (const id of readyIds) remaining.delete(id);

					await Promise.all(
						readyIds.map((id) => runSingleStep(stepIndexById.get(id)!)),
					);
				}

				const sinkSteps = opts.steps.filter(
					(s) => !opts.steps.some((other) => (effectiveDeps.get(other.id) ?? []).includes(s.id)),
				);
				const finalOutput =
					sinkSteps.length > 0
						? sinkSteps.map((s) => stepOutputs[s.id] ?? "").filter(Boolean).join("\n\n---\n\n")
						: stepOutputs[opts.steps[opts.steps.length - 1].id] ?? "";

				const finalRow = updateWorkflowRun(runRow.id, {
					status: "completed",
					current_step: opts.steps.length,
					steps_json: JSON.stringify(journal),
					output_json: JSON.stringify({ final: finalOutput, steps: stepOutputs }),
					ended_at: Date.now(),
				})!;
				opts.emit?.({ type: "workflow_event", run: finalRow });

				if (deferredTask && opts.deferredCoordinator) {
					await opts.deferredCoordinator.completeTask(deferredTask.id, finalOutput.slice(0, 4000));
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
			executeDag().catch(() => {});
			return runRow;
		}
		return executeDag();
	}

	createWorkflowTool(deps: {
		workspaceId: string;
		sessionId: string;
		agentFactory: AgentSessionFactory;
		emit: (ev: unknown) => void;
		deferredCoordinator: DeferredResultCoordinator;
	}): ToolDefinition {
		const engine = this;
		const tool = defineTool({
			name: "run_workflow",
			label: "Run Deterministic DAG Workflow",
			description:
				"Execute a multi-step DAG agent workflow with parallel branches (`dependsOn`), step journaling/resume (`resumeFromRunId`), retries, structured output schemas, and {{input}} / {{prev}} / {{step.<id>}} interpolation.",
			parameters: Type.Object({
				name: Type.String({ description: "Workflow name." }),
				input: Type.Optional(Type.String({ description: "Initial input passed as {{input}}." })),
				resumeFromRunId: Type.Optional(
					Type.String({ description: "Optional prior workflow run ID to replay completed steps from journal." }),
				),
				async: Type.Optional(Type.Boolean({ description: "If true, run in background and auto-notify when finished." })),
				steps: Type.Array(
					Type.Object({
						id: Type.String(),
						role: Type.String(),
						roleProfile: Type.Optional(
							Type.String({
								description: "Optional unified Role Assistant ID (general, web-audit, whitebox, miniprogram, mobile-re, verifier).",
							}),
						),
						dependsOn: Type.Optional(
							Type.Array(Type.String(), {
								description: "Optional upstream step IDs. Omit for sequential chaining, or pass [] for parallel root steps.",
							}),
						),
						when: Type.Optional(Type.String({ description: "Optional condition expression, e.g. '{{step.recon}} contains http' or '{{prev}} not_contains 404'." })),
						retries: Type.Optional(Type.Number({ description: "Optional retry count on step failure (0-2)." })),
						promptTemplate: Type.String(),
						provider: Type.Optional(Type.String()),
						model: Type.Optional(Type.String()),
						readOnly: Type.Optional(Type.Boolean()),
						expectJson: Type.Optional(Type.Boolean()),
						outputSchema: Type.Optional(
							Type.Record(Type.String(), Type.Unknown(), {
								description: "Optional JSON Schema enforced via structured_output tool.",
							}),
						),
					}),
				),
			}),
			async execute(_toolCallId, params) {
				const run = await engine.runWorkflow({
					workspaceId: deps.workspaceId,
					sessionId: deps.sessionId,
					name: params.name,
					input: params.input,
					resumeFromRunId: params.resumeFromRunId,
					steps: params.steps,
					agentFactory: deps.agentFactory,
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
