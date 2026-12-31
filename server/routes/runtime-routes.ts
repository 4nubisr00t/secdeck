import type { Hono } from "hono";
import {
	getSessionById,
	getWorkspaceById,
	listDeferredTasksBySession,
	listSessionsByWorkspace,
	listSubagentRunsBySession,
	listWorkflowRunsByWorkspace,
	setAppSetting,
	updateSession,
} from "../db.js";
import { getEffectiveRoleProfile } from "../role-profiles.js";
import { listWorkspaceTraces } from "../runtime/trace-recorder.js";
import {
	exportSessionBundle,
	exportSubagentBundle,
	parseExportQueryOptions,
} from "../session-exporter.js";
import { abortSubagentRun, getSubagentRunTranscript, steerNodeSubagent } from "../subagent-runner.js";
import type { WorkflowStepSpec } from "../types-runtime.js";
import type { RouteContext } from "./context.js";

export function registerRuntimeRoutes(app: Hono, ctx: RouteContext): void {
	const { runtime } = ctx;

	// ── Workflows ──

	app.get("/api/workspaces/:id/workflows", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		return c.json({ runs: listWorkflowRunsByWorkspace(ws.id) });
	});

	app.post("/api/workspaces/:id/workflows/run", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			sessionId?: string | null;
			name?: string;
			input?: string;
			resumeFromRunId?: string;
			steps?: WorkflowStepSpec[];
		};
		if (!body.name || !Array.isArray(body.steps) || body.steps.length === 0) {
			return c.json({ error: "name and steps[] are required" }, 400);
		}
		const run = await runtime.workflowEngine.runWorkflow({
			workspaceId: ws.id,
			sessionId: body.sessionId ?? null,
			name: body.name,
			input: body.input,
			resumeFromRunId: body.resumeFromRunId,
			steps: body.steps,
			agentFactory: runtime.agentFactory,
			emit: (ev) => runtime.broadcastWorkspaceEvent(ws.id, ev),
			deferredCoordinator: runtime.deferredCoordinator,
			asyncTask: true,
		});
		return c.json({ run }, 202);
	});

	app.post("/api/workflows/:runId/abort", async (c) => {
		const ok = await runtime.workflowEngine.abortWorkflow(c.req.param("runId"));
		return c.json({ ok });
	});

	app.post("/api/workflows/:runId/resume", async (c) => {
		const runId = c.req.param("runId");
		try {
			const run = await runtime.workflowEngine.resumeWorkflow({
				runId,
				agentFactory: runtime.agentFactory,
				emit: (ev) => {
					if (ev && typeof ev === "object" && "run" in ev) {
						const r = (ev as { run?: { workspace_id?: string } }).run;
						if (r?.workspace_id) runtime.broadcastWorkspaceEvent(r.workspace_id, ev);
					}
				},
				deferredCoordinator: runtime.deferredCoordinator,
				asyncTask: true,
			});
			return c.json({ run }, 202);
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
	});

	// ── Built-in Browser ──

	app.get("/api/workspaces/:id/browser/state", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		try {
			return c.json({ state: await runtime.browserManager.getState(ws) });
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
		}
	});

	app.post("/api/workspaces/:id/browser/navigate", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as { url?: string };
		if (!body.url?.trim()) return c.json({ error: "url is required" }, 400);
		try {
			return c.json({ state: await runtime.browserManager.navigate(ws, body.url) });
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
	});

	app.post("/api/workspaces/:id/browser/reload", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		return c.json({ state: await runtime.browserManager.reload(ws) });
	});

	app.post("/api/workspaces/:id/browser/back", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		return c.json({ state: await runtime.browserManager.goBack(ws) });
	});

	app.post("/api/workspaces/:id/browser/click", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as { x?: number; y?: number; selector?: string };
		if (typeof body.x === "number" && typeof body.y === "number") {
			return c.json({ state: await runtime.browserManager.clickPoint(ws, body.x, body.y) });
		}
		if (body.selector) {
			return c.json({ state: await runtime.browserManager.clickSelector(ws, body.selector) });
		}
		return c.json({ error: "x/y or selector required" }, 400);
	});

	app.post("/api/workspaces/:id/browser/type", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			text?: string;
			selector?: string;
			pressEnter?: boolean;
		};
		if (typeof body.text !== "string") return c.json({ error: "text is required" }, 400);
		return c.json({
			state: await runtime.browserManager.typeText(ws, body.text, body.selector, Boolean(body.pressEnter)),
		});
	});

	app.post("/api/workspaces/:id/browser/key", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as { key?: string };
		if (!body.key) return c.json({ error: "key is required" }, 400);
		return c.json({ state: await runtime.browserManager.pressKey(ws, body.key) });
	});

	app.post("/api/workspaces/:id/browser/scroll", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as { deltaY?: number };
		return c.json({ state: await runtime.browserManager.scroll(ws, Number(body.deltaY) || 300) });
	});

	app.post("/api/workspaces/:id/browser/snapshot", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		return c.json({ snapshot: await runtime.browserManager.snapshot(ws) });
	});

	app.post("/api/workspaces/:id/browser/close", async (c) => {
		await runtime.browserManager.close(c.req.param("id"));
		return c.json({ ok: true });
	});

	// ── Sessions ──

	app.get("/api/workspaces/:id/sessions/search", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const q = c.req.query("q") || "";
		const results = runtime.searchWorkspaceSessions(ws.id, q);
		return c.json({ query: q, results });
	});

	app.get("/api/workspaces/:id/sessions", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		return c.json({ sessions: listSessionsByWorkspace(ws.id) });
	});

	app.post("/api/workspaces/:id/sessions", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			title?: string;
			roleProfile?: string;
			enableRecommendedToolpacks?: boolean;
		};
		const session = runtime.createSessionRecord(ws, body.title, body.roleProfile || "worker");
		let toolpacks;
		if (body.enableRecommendedToolpacks) {
			const eff = getEffectiveRoleProfile(session.role_profile);
			for (const packId of eff.recommendedToolpacks) {
				await runtime.toolpackManager.updateWorkspaceToolpack(ws.id, packId, { enabled: true });
			}
			toolpacks = await runtime.toolpackManager.listWorkspaceToolpacks(ws.id);
		}
		return c.json({ session, toolpacks }, 201);
	});

	app.post("/api/sessions/:id/fork", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as { title?: string };
		try {
			const session = runtime.forkSession(c.req.param("id"), body.title);
			return c.json({ session }, 201);
		} catch (err) {
			const status = (err as { status?: number }).status === 409 ? 409 : 400;
			return c.json({ error: err instanceof Error ? err.message : String(err) }, status);
		}
	});

	app.patch("/api/sessions/:id", async (c) => {
		const id = c.req.param("id");
		const body = (await c.req.json().catch(() => ({}))) as {
			title?: string;
			archived?: boolean | number;
		};
		const patch: { title?: string; archived?: number } = {};
		if (body.title !== undefined) {
			if (typeof body.title !== "string") return c.json({ error: "title must be a string" }, 400);
			const trimmed = body.title.trim();
			if (!trimmed) return c.json({ error: "title cannot be empty" }, 400);
			patch.title = trimmed.slice(0, 200);
		}
		if (body.archived !== undefined) {
			patch.archived = body.archived ? 1 : 0;
		}
		const updated = updateSession(id, patch);
		if (!updated) return c.json({ error: "Session not found" }, 404);
		return c.json({ session: updated });
	});

	app.get("/api/sessions/:id/export", (c) => {
		const id = c.req.param("id");
		const row = getSessionById(id);
		if (!row) return c.json({ error: "Session not found" }, 404);
		const opts = parseExportQueryOptions({
			format: c.req.query("format"),
			includeSubagents: c.req.query("includeSubagents"),
			includeThinking: c.req.query("includeThinking"),
			includeToolOutputs: c.req.query("includeToolOutputs"),
			includeOpsGraph: c.req.query("includeOpsGraph"),
			download: c.req.query("download"),
		});
		if (!opts.format) {
			return c.json({ error: "Unsupported export format. Allowed: markdown, html, json, jsonl" }, 400);
		}
		try {
			const bundle = exportSessionBundle(id, {
				format: opts.format,
				includeSubagents: opts.includeSubagents,
				includeThinking: opts.includeThinking,
				includeToolOutputs: opts.includeToolOutputs,
				includeOpsGraph: opts.includeOpsGraph,
			});
			if (opts.download) {
				const encoded = encodeURIComponent(bundle.filename);
				c.header("Content-Type", bundle.mimeType);
				c.header("Content-Disposition", `attachment; filename*=UTF-8''${encoded}`);
				return c.body(bundle.content);
			}
			return c.json({
				filename: bundle.filename,
				mimeType: bundle.mimeType,
				format: bundle.format,
				content: bundle.content,
				stats: bundle.stats,
			});
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
	});

	app.delete("/api/sessions/:id", (c) => {
		const id = c.req.param("id");
		try {
			const ok = runtime.deleteSession(id);
			if (!ok) return c.json({ error: "Session not found" }, 404);
			return c.json({ ok: true });
		} catch (err) {
			const status = (err as { status?: number }).status === 409 ? 409 : 400;
			return c.json({ error: err instanceof Error ? err.message : String(err) }, status);
		}
	});

	app.get("/api/sessions/:id/history", async (c) => {
		const id = c.req.param("id");
		if (!getSessionById(id)) return c.json({ error: "Session not found" }, 404);
		const snapshot = await runtime.getHistory(id);
		return c.json(snapshot);
	});

	app.get("/api/sessions/:id/subagents", (c) => {
		const id = c.req.param("id");
		if (!getSessionById(id)) return c.json({ error: "Session not found" }, 404);
		return c.json({ runs: listSubagentRunsBySession(id) });
	});

	app.get("/api/sessions/:id/deferred", (c) => {
		const id = c.req.param("id");
		if (!getSessionById(id)) return c.json({ error: "Session not found" }, 404);
		return c.json({ tasks: listDeferredTasksBySession(id) });
	});

	app.get("/api/subagents/:runId/transcript", (c) => {
		const runId = c.req.param("runId");
		const transcript = getSubagentRunTranscript(runId);
		if (!transcript.run) return c.json({ error: "Subagent run not found" }, 404);
		return c.json(transcript);
	});

	app.get("/api/subagents/:runId/export", (c) => {
		const runId = c.req.param("runId");
		const opts = parseExportQueryOptions({
			format: c.req.query("format"),
			includeThinking: c.req.query("includeThinking"),
			includeToolOutputs: c.req.query("includeToolOutputs"),
			download: c.req.query("download"),
		});
		if (!opts.format) {
			return c.json({ error: "Unsupported export format. Allowed: markdown, html, json, jsonl" }, 400);
		}
		try {
			const bundle = exportSubagentBundle(runId, {
				format: opts.format,
				includeThinking: opts.includeThinking,
				includeToolOutputs: opts.includeToolOutputs,
			});
			if (opts.download) {
				const encoded = encodeURIComponent(bundle.filename);
				c.header("Content-Type", bundle.mimeType);
				c.header("Content-Disposition", `attachment; filename*=UTF-8''${encoded}`);
				return c.body(bundle.content);
			}
			return c.json({
				filename: bundle.filename,
				mimeType: bundle.mimeType,
				format: bundle.format,
				content: bundle.content,
				stats: bundle.stats,
			});
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			return c.json({ error: msg }, msg.includes("not found") ? 404 : 400);
		}
	});

	app.post("/api/subagents/:runId/steer", async (c) => {
		const runId = c.req.param("runId");
		const body = (await c.req.json().catch(() => ({}))) as { message?: string };
		const message = typeof body.message === "string" ? body.message.trim() : "";
		if (!message) return c.json({ error: "message is required" }, 400);
		const res = await steerNodeSubagent(runId, message, { recordHint: true, author: "human" });
		if (!res.runId) return c.json({ error: "Subagent run not found" }, 404);
		return c.json({ ok: res.steered, ...res });
	});

	app.post("/api/subagents/:runId/abort", async (c) => {
		const ok = await abortSubagentRun(c.req.param("runId"));
		return c.json({ ok });
	});

	// ── Approvals ──

	app.post("/api/approvals/:approvalId", async (c) => {
		const approvalId = c.req.param("approvalId");
		const body = (await c.req.json().catch(() => ({}))) as { approved?: boolean; rememberForSession?: boolean };
		const ok = runtime.approvalGateway.resolveApproval(approvalId, Boolean(body.approved), {
			rememberForSession: Boolean(body.rememberForSession),
		});
		if (!ok) return c.json({ error: "Pending approval not found or already resolved" }, 404);
		return c.json({ ok: true });
	});

	// ── Concurrency Scheduler & Budgets ──

	app.get("/api/runtime/scheduler", (c) => {
		return c.json({
			engine: {
				id: runtime.agentFactory.getEngineAdapter().id,
				label: runtime.agentFactory.getEngineAdapter().label,
			},
			scheduler: runtime.runScheduler.getSnapshot(),
			activeBrowsers: runtime.browserManager.getActiveSlotKeys(),
		});
	});

	app.put("/api/runtime/scheduler/config", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as {
			maxGlobalConcurrent?: number;
			defaultPerProviderConcurrent?: number;
			maxPerWorkspaceConcurrent?: number;
			providerLimits?: Record<string, number>;
		};
		const config = runtime.runScheduler.updateConfig(body);
		setAppSetting("runtime_scheduler_config", config);
		return c.json({ config, scheduler: runtime.runScheduler.getSnapshot() });
	});

	app.put("/api/workspaces/:id/budget", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			maxTokens?: number | null;
			maxCostUsd?: number | null;
		};
		const budget = runtime.runScheduler.setWorkspaceBudget(ws.id, body);
		return c.json({ workspaceId: ws.id, budget, scheduler: runtime.runScheduler.getSnapshot() });
	});

	// ── Execution Traces & Offline Eval Telemetry ──

	app.get("/api/workspaces/:id/traces", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") || 30)));
		return c.json({ traces: listWorkspaceTraces(ws, limit) });
	});
}
