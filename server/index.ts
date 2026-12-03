import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { rollbackCheckpoint } from "./checkpoint-store.js";
import { CLIENT_DIST_DIR, HOST, IDAPRO_MCP_PATH, PORT } from "./config.js";
import {
	type ApprovalMode,
	type ExecBackendType,
	type McpTransport,
	type MemoryKind,
	deleteMcpServerRow,
	deleteMemoryItem,
	getMcpServerById,
	getSessionById,
	getWorkspaceById,
	insertMcpServer,
	insertMemoryItem,
	listAuditLogsByWorkspace,
	listCheckpointsByWorkspace,
	listDeferredTasksBySession,
	listMemoryItems,
	listSessionsByWorkspace,
	listSubagentRunsBySession,
	listWorkflowRunsByWorkspace,
	listWorkspaces,
	updateMcpServer,
	updateSession,
	upsertOpsEdge,
} from "./db.js";
import { type OpsNodeType, isPentestPhase } from "./ops-graph.js";
import { type ExecBackendConfig, validateExecBackendUpdate } from "./execution-backend.js";
import {
	type RoleSkillMode,
	getEffectiveRoleProfile,
	getModelTierRouting,
	listRoleProfiles,
	saveModelTierRouting,
	saveRoleProfileOverride,
} from "./role-profiles.js";
import { SessionRuntimeManager } from "./session-runtime.js";
import { abortSubagentRun } from "./subagent-runner.js";
import { type TerminalHandle, type TerminalProfile, spawnWorkspaceTerminal } from "./terminal-manager.js";
import type { WorkflowStepSpec } from "./workflow-engine.js";
import {
	createWorkspace,
	ensureDefaultWorkspace,
	listTargetSourceFiles,
	listWorkspaceFiles,
	patchWorkspace,
	readTargetSourceFile,
	readWorkspaceFile,
	removeWorkspace,
	searchTargetSource,
	writeWorkspaceFile,
} from "./workspace-manager.js";

const app = new Hono();
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
const runtime = new SessionRuntimeManager();

const defaultWs = ensureDefaultWorkspace();
if (listSessionsByWorkspace(defaultWs.id).length === 0) {
	runtime.createSessionRecord(defaultWs, "Session 1");
}

// ── Health, Models & Providers ──

app.get("/api/health", (c) => {
	return c.json({ ok: true, workspaces: listWorkspaces().length });
});

app.get("/api/models", (c) => {
	return c.json({ models: runtime.listModels() });
});

app.get("/api/providers", (c) => {
	return c.json({ providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry) });
});

app.get("/api/providers/:id/api-key", async (c) => {
	const apiKey = await runtime.providerManager.getRawApiKey(
		c.req.param("id"),
		runtime.authStorage,
		runtime.modelRegistry,
	);
	return c.json({ apiKey });
});

app.post("/api/providers/test", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as {
		id?: string;
		baseUrl?: string;
		api?: string;
		apiKey?: string;
		headers?: Record<string, string>;
		modelId?: string;
	};
	const result = await runtime.providerManager.testProviderConnection(
		runtime.authStorage,
		runtime.modelRegistry,
		body,
	);
	return c.json(result);
});

app.post("/api/providers/fetch-models", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as {
		id?: string;
		baseUrl?: string;
		api?: string;
		apiKey?: string;
		headers?: Record<string, string>;
	};
	if (!body.id?.trim()) {
		return c.json({ error: "id is required" }, 400);
	}
	const result = await runtime.providerManager.fetchRemoteModels(
		runtime.authStorage,
		runtime.modelRegistry,
		{
			id: body.id.trim(),
			baseUrl: body.baseUrl,
			api: body.api,
			apiKey: body.apiKey,
			headers: body.headers,
		},
	);
	return c.json({
		...result,
		providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
	});
});

app.put("/api/providers/:id", async (c) => {
	const id = c.req.param("id");
	const body = (await c.req.json().catch(() => ({}))) as {
		displayName?: string;
		baseUrl?: string;
		api?: string;
		apiKey?: string;
		clearApiKey?: boolean;
		headers?: Record<string, string>;
		isCustom?: boolean;
		seedDefaultModels?: boolean;
	};
	if (!body.baseUrl?.trim()) {
		return c.json({ error: "baseUrl is required" }, 400);
	}
	runtime.providerManager.upsertProvider(runtime.authStorage, runtime.modelRegistry, {
		id,
		displayName: body.displayName,
		baseUrl: body.baseUrl,
		api: body.api || "openai-completions",
		apiKey: body.apiKey,
		clearApiKey: body.clearApiKey,
		headers: body.headers,
		isCustom: body.isCustom,
		seedDefaultModels: body.seedDefaultModels,
	});
	return c.json({
		providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
		models: runtime.listModels(),
	});
});

app.delete("/api/providers/:id", (c) => {
	runtime.providerManager.deleteProvider(runtime.authStorage, runtime.modelRegistry, c.req.param("id"));
	return c.json({
		providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
		models: runtime.listModels(),
	});
});

app.post("/api/providers/:id/models", async (c) => {
	const provider = c.req.param("id");
	const body = (await c.req.json().catch(() => ({}))) as {
		modelId?: string;
		displayName?: string;
		reasoning?: boolean;
		vision?: boolean;
		contextWindow?: number;
		maxTokens?: number;
		enabled?: boolean;
	};
	if (!body.modelId?.trim()) {
		return c.json({ error: "modelId is required" }, 400);
	}
	runtime.providerManager.addModel(runtime.authStorage, runtime.modelRegistry, {
		provider,
		modelId: body.modelId,
		displayName: body.displayName,
		reasoning: body.reasoning,
		vision: body.vision,
		contextWindow: body.contextWindow,
		maxTokens: body.maxTokens,
		enabled: body.enabled,
	});
	return c.json({
		providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
		models: runtime.listModels(),
	}, 201);
});

app.put("/api/providers/:id/models/:modelId", async (c) => {
	const provider = c.req.param("id");
	const modelId = decodeURIComponent(c.req.param("modelId"));
	const body = (await c.req.json().catch(() => ({}))) as {
		displayName?: string;
		reasoning?: boolean;
		vision?: boolean;
		contextWindow?: number;
		maxTokens?: number;
		enabled?: boolean;
	};
	runtime.providerManager.updateModel(runtime.authStorage, runtime.modelRegistry, {
		provider,
		modelId,
		displayName: body.displayName,
		reasoning: body.reasoning,
		vision: body.vision,
		contextWindow: body.contextWindow,
		maxTokens: body.maxTokens,
		enabled: body.enabled,
	});
	return c.json({
		providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
		models: runtime.listModels(),
	});
});

app.patch("/api/models/toggle", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as {
		provider?: string;
		modelId?: string;
		enabled?: boolean;
	};
	if (!body.provider || !body.modelId) {
		return c.json({ error: "provider and modelId are required" }, 400);
	}
	runtime.providerManager.toggleModel(
		runtime.authStorage,
		runtime.modelRegistry,
		body.provider,
		body.modelId,
		Boolean(body.enabled),
	);
	return c.json({
		providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
		models: runtime.listModels(),
	});
});

app.delete("/api/providers/:id/models/:modelId", (c) => {
	runtime.providerManager.removeModel(
		runtime.authStorage,
		runtime.modelRegistry,
		c.req.param("id"),
		decodeURIComponent(c.req.param("modelId")),
	);
	return c.json({
		providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry),
		models: runtime.listModels(),
	});
});

// ── Workspaces ──

app.get("/api/workspaces/sessions", (c) => {
	const workspaces = listWorkspaces();
	const sessionsByWorkspace: Record<string, ReturnType<typeof listSessionsByWorkspace>> = {};
	for (const ws of workspaces) {
		sessionsByWorkspace[ws.id] = listSessionsByWorkspace(ws.id);
	}
	return c.json({ sessionsByWorkspace });
});

app.get("/api/fs/browse", (c) => {
	const homePath = os.homedir();
	const requested = (c.req.query("path") || "").trim();
	let targetDir = requested ? path.resolve(requested) : homePath;

	if (!fs.existsSync(targetDir)) {
		targetDir = homePath;
	}
	try {
		if (!fs.statSync(targetDir).isDirectory()) {
			targetDir = path.dirname(targetDir);
		}
	} catch {
		targetDir = homePath;
	}

	const parent = path.dirname(targetDir);
	const parentPath = parent && parent !== targetDir ? parent : null;

	const entries: Array<{ name: string; path: string; hasSecdeck: boolean; hasGit: boolean }> = [];
	try {
		const rawEntries = fs.readdirSync(targetDir, { withFileTypes: true });
		for (const entry of rawEntries) {
			if (!entry.isDirectory()) continue;
			if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "$RECYCLE.BIN" || entry.name === "System Volume Information") {
				continue;
			}
			const full = path.join(targetDir, entry.name);
			let hasSecdeck = false;
			let hasGit = false;
			try {
				hasSecdeck = fs.existsSync(path.join(full, ".secdeck"));
				hasGit = fs.existsSync(path.join(full, ".git"));
			} catch {
				/* ignore permission errors */
			}
			entries.push({ name: entry.name, path: full, hasSecdeck, hasGit });
		}
		entries.sort((a, b) => a.name.localeCompare(b.name));
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "Failed to read directory" }, 403);
	}

	return c.json({ currentPath: targetDir, parentPath, homePath, entries });
});

app.get("/api/workspaces", (c) => {
	const items = listWorkspaces().map((ws) => ({
		...ws,
		sessionCount: listSessionsByWorkspace(ws.id).length,
	}));
	return c.json({ workspaces: items });
});

app.post("/api/workspaces", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as {
		name?: string;
		slug?: string;
		description?: string;
		root_dir?: string;
		target_source_dir?: string;
		approval_mode?: ApprovalMode;
		exec_backend?: ExecBackendType;
		role_profile?: string;
		default_provider?: string | null;
		default_model?: string | null;
		default_thinking?: string | null;
	};
	if (!body.name || !body.name.trim()) {
		return c.json({ error: "Workspace name is required" }, 400);
	}
	try {
		const ws = createWorkspace({
			name: body.name,
			slug: body.slug,
			description: body.description,
			root_dir: body.root_dir,
			target_source_dir: body.target_source_dir,
			approval_mode: body.approval_mode,
			exec_backend: body.exec_backend,
			default_provider: body.default_provider,
			default_model: body.default_model,
			default_thinking: body.default_thinking,
		});
		const initialSession = runtime.createSessionRecord(ws, "新会话", body.role_profile || "general");
		return c.json({ workspace: ws, initialSession }, 201);
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.patch("/api/workspaces/:id", async (c) => {
	const id = c.req.param("id");
	const body = (await c.req.json().catch(() => ({}))) as {
		name?: string;
		description?: string;
		target_source_dir?: string;
		approval_mode?: ApprovalMode;
		default_provider?: string | null;
		default_model?: string | null;
		default_thinking?: string | null;
	};
	try {
		const updated = patchWorkspace(id, body);
		if (!updated) return c.json({ error: "Workspace not found" }, 404);
		return c.json({ workspace: updated });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.delete("/api/workspaces/:id", async (c) => {
	const id = c.req.param("id");
	const all = listWorkspaces();
	if (all.length <= 1) {
		return c.json({ error: "Cannot delete the last remaining workspace" }, 400);
	}
	for (const ses of listSessionsByWorkspace(id, true)) {
		runtime.disposeSession(ses.id);
	}
	await runtime.browserManager.close(id);
	const ok = removeWorkspace(id);
	if (!ok) return c.json({ error: "Workspace not found" }, 404);
	return c.json({ ok: true });
});

// ── Execution Backends (Host / WSL2 / Docker) ──

app.get("/api/execution/env", async (c) => {
	const env = await runtime.executionBackend.probeEnvironment();
	return c.json({ env });
});

app.get("/api/workspaces/:id/execution", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const env = await runtime.executionBackend.probeEnvironment();
	const status = await runtime.executionBackend.getWorkspaceStatus(ws, env);
	return c.json({ env, status });
});

app.patch("/api/workspaces/:id/execution", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		backend?: string;
		config?: Partial<ExecBackendConfig>;
	};
	try {
		const validated = validateExecBackendUpdate(ws, body.backend, body.config);
		const updated = patchWorkspace(ws.id, {
			exec_backend: validated.backend,
			exec_config_json: JSON.stringify(validated.config),
		});
		if (!updated) return c.json({ error: "Workspace not found" }, 404);
		runtime.refreshWorkspaceSessions(ws.id);
		const status = await runtime.executionBackend.getWorkspaceStatus(updated);
		return c.json({ workspace: updated, status });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.post("/api/workspaces/:id/execution/container", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		action?: "start" | "stop" | "remove";
	};
	try {
		let result: { ok: boolean; action?: string; message: string };
		if (body.action === "start") {
			result = await runtime.executionBackend.startWorkspaceContainer(ws);
		} else if (body.action === "stop") {
			result = await runtime.executionBackend.stopWorkspaceContainer(ws);
		} else if (body.action === "remove") {
			result = await runtime.executionBackend.removeWorkspaceContainer(ws);
		} else {
			return c.json({ error: "Unsupported container action" }, 400);
		}
		const env = await runtime.executionBackend.probeEnvironment();
		const status = await runtime.executionBackend.getWorkspaceStatus(ws, env);
		return c.json({ ...result, env, status });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.post("/api/workspaces/:id/execution/docker/apply-firewall", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const res = await runtime.executionBackend.applyDockerScopeFirewall(ws);
	return c.json(res, res.ok ? 200 : 400);
});

app.post("/api/workspaces/:id/execution/test", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const result = await runtime.executionBackend.testExecution(ws);
	return c.json({ result });
});

app.get("/api/workspaces/:id/files", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const dir = c.req.query("dir") || "";
	try {
		return c.json({ files: listWorkspaceFiles(ws, dir) });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.get("/api/workspaces/:id/file", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const relPath = c.req.query("path");
	if (!relPath) return c.json({ error: "Missing path query parameter" }, 400);
	try {
		return c.json({ path: relPath, content: readWorkspaceFile(ws, relPath) });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
	}
});

app.put("/api/workspaces/:id/file", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as { path?: string; content?: string };
	if (!body.path || typeof body.content !== "string") {
		return c.json({ error: "path and content are required" }, 400);
	}
	try {
		writeWorkspaceFile(ws, body.path, body.content);
		return c.json({ ok: true, path: body.path });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

// ── Read-Only Target Source Mount ──

app.get("/api/workspaces/:id/source/files", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const dir = c.req.query("dir") || "";
	try {
		return c.json({ root: ws.target_source_dir || "", files: listTargetSourceFiles(ws, dir) });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.get("/api/workspaces/:id/source/file", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const relPath = c.req.query("path") || "";
	const startLine = Number(c.req.query("startLine") || 1);
	const endLine = Number(c.req.query("endLine") || 400);
	if (!relPath) return c.json({ error: "Missing path query parameter" }, 400);
	try {
		return c.json(readTargetSourceFile(ws, relPath, startLine, endLine));
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
	}
});

app.post("/api/workspaces/:id/source/search", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as { query?: string; limit?: number };
	try {
		return c.json({ hits: searchTargetSource(ws, body.query || "", body.limit ?? 40) });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.get("/api/workspaces/:id/skills", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	return c.json(runtime.skillRegistry.listWorkspaceSkillBundles(ws.id));
});

app.patch("/api/workspaces/:id/skills/toggle", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as { skillName?: string; enabled?: boolean };
	if (!body.skillName) return c.json({ error: "skillName is required" }, 400);
	runtime.skillRegistry.toggleSkill(ws.id, body.skillName, Boolean(body.enabled));
	runtime.refreshWorkspaceSessions(ws.id);
	return c.json(runtime.skillRegistry.listWorkspaceSkillBundles(ws.id));
});

app.patch("/api/workspaces/:id/skills/bundle-toggle", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as { bundleId?: string; enabled?: boolean };
	if (!body.bundleId) return c.json({ error: "bundleId is required" }, 400);
	runtime.skillRegistry.toggleBundle(ws.id, body.bundleId, Boolean(body.enabled));
	runtime.refreshWorkspaceSessions(ws.id);
	return c.json(runtime.skillRegistry.listWorkspaceSkillBundles(ws.id));
});

app.post("/api/skills/import-path", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as {
		workspaceId?: string;
		rootPath?: string;
		bundleName?: string;
		mode?: "reference" | "copy";
		defaultEnabled?: boolean;
	};
	if (!body.rootPath?.trim()) return c.json({ error: "rootPath is required" }, 400);
	try {
		const res = runtime.skillRegistry.importFromPath({
			rootPath: body.rootPath,
			bundleName: body.bundleName,
			mode: body.mode,
			defaultEnabled: body.defaultEnabled,
		});
		if (body.workspaceId) runtime.refreshWorkspaceSessions(body.workspaceId);
		return c.json(res, 201);
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.post("/api/skills/import-archive", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as {
		workspaceId?: string;
		filename?: string;
		base64Data?: string;
		bundleName?: string;
		defaultEnabled?: boolean;
	};
	if (!body.base64Data) return c.json({ error: "base64Data is required" }, 400);
	try {
		const res = runtime.skillRegistry.importFromArchive({
			filename: body.filename || "skills.zip",
			base64Data: body.base64Data,
			bundleName: body.bundleName,
			defaultEnabled: body.defaultEnabled,
		});
		if (body.workspaceId) runtime.refreshWorkspaceSessions(body.workspaceId);
		return c.json(res, 201);
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.delete("/api/skills/sources/:id", (c) => {
	const ok = runtime.skillRegistry.removeSource(c.req.param("id"));
	return ok ? c.json({ ok: true }) : c.json({ error: "Skill source not found or built-in" }, 400);
});

app.get("/api/workspaces/:id/audit", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const limit = Math.min(Number(c.req.query("limit") || 100), 300);
	return c.json({ logs: listAuditLogsByWorkspace(ws.id, limit) });
});

// ── Checkpoints ──

app.get("/api/workspaces/:id/checkpoints", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	return c.json({ checkpoints: listCheckpointsByWorkspace(ws.id) });
});

app.post("/api/checkpoints/:id/rollback", async (c) => {
	try {
		return c.json(await rollbackCheckpoint(c.req.param("id")));
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
	}
});

// ── Memory ──

app.get("/api/workspaces/:id/memory", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	return c.json({ items: listMemoryItems(ws.id) });
});

app.post("/api/workspaces/:id/memory", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		kind?: MemoryKind;
		category?: string;
		content?: string;
		source_session_id?: string | null;
	};
	if (!body.content || !body.content.trim()) {
		return c.json({ error: "Memory content is required" }, 400);
	}
	const item = insertMemoryItem({
		workspace_id: ws.id,
		kind: body.kind === "pinned" ? "pinned" : "fact",
		category: body.category,
		content: body.content,
		source_session_id: body.source_session_id ?? null,
	});
	return c.json({ item }, 201);
});

app.delete("/api/memory/:id", (c) => {
	const ok = deleteMemoryItem(c.req.param("id"));
	return ok ? c.json({ ok: true }) : c.json({ error: "Memory item not found" }, 404);
});

// ── MCP Servers ──

app.get("/api/workspaces/:id/mcp", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	return c.json({ servers: runtime.mcpManager.listWorkspaceServerStates(ws.id) });
});

app.post("/api/workspaces/:id/mcp", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		name?: string;
		transport?: McpTransport;
		command?: string;
		args?: string[];
		url?: string;
		headers?: Record<string, string>;
		enabled?: boolean;
	};
	if (!body.name?.trim()) return c.json({ error: "MCP server name is required" }, 400);
	const row = insertMcpServer({
		workspace_id: ws.id,
		name: body.name,
		transport: body.transport === "http" ? "http" : "stdio",
		command: body.command ?? null,
		args: Array.isArray(body.args) ? body.args : [],
		url: body.url ?? null,
		headers: body.headers ?? {},
		enabled: body.enabled !== false,
	});
	const state = await runtime.mcpManager.connectServer(row, ws.root_dir);
	return c.json({ server: state }, 201);
});

app.patch("/api/mcp/:id", async (c) => {
	const id = c.req.param("id");
	const existing = getMcpServerById(id);
	if (!existing) return c.json({ error: "MCP server not found" }, 404);
	const ws = getWorkspaceById(existing.workspace_id);
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		enabled?: boolean;
		name?: string;
		disabled_tools?: string[];
	};
	const updated = updateMcpServer(id, {
		name: body.name,
		enabled: body.enabled !== undefined ? (body.enabled ? 1 : 0) : undefined,
		disabled_tools_json: Array.isArray(body.disabled_tools)
			? JSON.stringify([...new Set(body.disabled_tools.map(String).filter(Boolean))])
			: undefined,
	})!;
	const state =
		body.enabled === undefined && body.name === undefined
			? (await runtime.mcpManager.ensureWorkspaceServers(ws.id, ws.root_dir)).find((s) => s.server.id === id) ||
				runtime.mcpManager.listWorkspaceServerStates(ws.id).find((s) => s.server.id === id)!
			: await runtime.mcpManager.connectServer(updated, ws.root_dir);
	runtime.refreshWorkspaceSessions(ws.id);
	return c.json({ server: state });
});

app.get("/api/mcp/presets", (c) => {
	const presets: Array<{
		id: string;
		name: string;
		transport: "stdio" | "http";
		command?: string;
		args?: string[];
		url?: string;
		description: string;
		available: boolean;
	}> = [];
	const idaEntry = IDAPRO_MCP_PATH;
	presets.push({
		id: "ida-pro",
		name: "idapro",
		transport: "stdio",
		command: "node",
		args: [idaEntry || "/path/to/mcp-server-idapro/dist/index.js"],
		description: "Local IDA Pro remote reverse engineering MCP server",
		available: Boolean(idaEntry && fs.existsSync(idaEntry)),
	});
	return c.json({ presets });
});

app.post("/api/workspaces/:id/mcp/import-json", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as { json?: string };
	if (!body.json?.trim()) return c.json({ error: "json string is required" }, 400);
	let parsed: Record<string, unknown>;
	try {
		parsed = JSON.parse(body.json) as Record<string, unknown>;
	} catch (err) {
		return c.json({ error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` }, 400);
	}
	const map = (parsed.mcpServers && typeof parsed.mcpServers === "object"
		? parsed.mcpServers
		: parsed) as Record<string, { command?: string; args?: string[]; url?: string; headers?: Record<string, string>; enabled?: boolean }>;
	const added = [];
	for (const [name, cfg] of Object.entries(map)) {
		if (!cfg || typeof cfg !== "object") continue;
		const isHttp = Boolean(cfg.url);
		if (!isHttp && !cfg.command) continue;
		const row = insertMcpServer({
			workspace_id: ws.id,
			name,
			transport: isHttp ? "http" : "stdio",
			command: isHttp ? null : String(cfg.command),
			args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
			url: isHttp ? String(cfg.url) : null,
			headers: cfg.headers || {},
			enabled: cfg.enabled !== false,
		});
		const state = await runtime.mcpManager.connectServer(row, ws.root_dir);
		added.push(state);
	}
	runtime.refreshWorkspaceSessions(ws.id);
	return c.json({ added, servers: runtime.mcpManager.listWorkspaceServerStates(ws.id) }, 201);
});

// ── Knowledge Base ──

app.get("/api/kb/presets", (c) => {
	return c.json({ presets: runtime.kbManager.getPresets() });
});

app.get("/api/workspaces/:id/kb", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	return c.json({ sources: runtime.kbManager.listSources(ws.id) });
});

app.post("/api/workspaces/:id/kb", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		name?: string;
		rootPath?: string;
		kind?: string;
		enabled?: boolean;
	};
	if (!body.rootPath?.trim()) return c.json({ error: "rootPath is required" }, 400);
	try {
		const source = runtime.kbManager.mountSource(ws.id, {
			name: body.name || path.basename(body.rootPath),
			rootPath: body.rootPath,
			kind: body.kind,
			enabled: body.enabled !== false,
		});
		return c.json({ source }, 201);
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.patch("/api/kb/:id", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as { enabled?: boolean };
	const source = runtime.kbManager.toggleSource(c.req.param("id"), Boolean(body.enabled));
	if (!source) return c.json({ error: "KB source not found" }, 404);
	return c.json({ source });
});

app.delete("/api/kb/:id", (c) => {
	const ok = runtime.kbManager.removeSource(c.req.param("id"));
	return ok ? c.json({ ok: true }) : c.json({ error: "KB source not found" }, 404);
});

app.post("/api/workspaces/:id/kb/search", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as { query?: string; sourceId?: string; limit?: number };
	const hits = runtime.kbManager.searchWorkspaceKb(ws.id, body.query || "", {
		sourceId: body.sourceId,
		limit: body.limit,
	});
	return c.json({ hits });
});

app.get("/api/kb/:id/file", (c) => {
	const relPath = c.req.query("path") || "";
	const startLine = Number(c.req.query("startLine") || 1);
	const endLine = Number(c.req.query("endLine") || 160);
	try {
		return c.json(runtime.kbManager.readKbFile(c.req.param("id"), relPath, startLine, endLine));
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
	}
});

// ── Toolpacks & Role Profiles ──

app.get("/api/workspaces/:id/toolpacks", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const toolpacks = await runtime.toolpackManager.listWorkspaceToolpacks(ws.id);
	return c.json({ toolpacks });
});

app.patch("/api/workspaces/:id/toolpacks/:packId", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		enabled?: boolean;
		config?: Record<string, unknown>;
	};
	const toolpack = await runtime.toolpackManager.updateWorkspaceToolpack(ws.id, c.req.param("packId"), body);
	if (!toolpack) return c.json({ error: "Toolpack not found" }, 404);
	runtime.refreshWorkspaceSessions(ws.id);
	const toolpacks = await runtime.toolpackManager.listWorkspaceToolpacks(ws.id);
	return c.json({ toolpack, toolpacks });
});

function buildEnrichedRoleProfiles(workspaceId?: string) {
	const targetWsId = workspaceId || listWorkspaces()[0]?.id || "";
	return listRoleProfiles().map((base) => {
		const eff = getEffectiveRoleProfile(base.id);
		const skillInfo = targetWsId
			? runtime.skillRegistry.getSkillsForRole(targetWsId, base.id)
			: { matchedNames: [] as string[], skillMode: eff.skillMode };
		return {
			id: eff.id,
			name: eff.name,
			shortLabel: eff.shortLabel,
			description: eff.description,
			defaultTier: eff.defaultTier,
			recommendedToolpacks: eff.recommendedToolpacks,
			skillMode: eff.skillMode,
			customSkills: eff.customSkills,
			activeSkills: skillInfo.matchedNames,
			activeSkillCount: skillInfo.matchedNames.length,
			promptAddon: eff.promptAddon,
		};
	});
}

app.get("/api/role-profiles", (c) => {
	const workspaceId = c.req.query("workspaceId") || undefined;
	return c.json({
		profiles: buildEnrichedRoleProfiles(workspaceId),
		modelRouting: getModelTierRouting(),
	});
});

app.put("/api/role-profiles/:id", async (c) => {
	const profileId = c.req.param("id");
	const body = (await c.req.json().catch(() => ({}))) as {
		skillMode?: RoleSkillMode;
		customSkills?: string[];
		promptAddon?: string;
		workspaceId?: string;
	};
	try {
		saveRoleProfileOverride(profileId, {
			skillMode: body.skillMode,
			customSkills: body.customSkills,
			promptAddon: body.promptAddon,
		});
		for (const ws of listWorkspaces()) {
			runtime.refreshWorkspaceSessions(ws.id);
		}
		return c.json({
			profiles: buildEnrichedRoleProfiles(body.workspaceId),
			modelRouting: getModelTierRouting(),
		});
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.put("/api/model-routing", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as {
		reasoningModel?: string;
		fastModel?: string;
	};
	const modelRouting = saveModelTierRouting(body);
	return c.json({ modelRouting });
});

app.post("/api/mcp/:id/reconnect", async (c) => {
	const existing = getMcpServerById(c.req.param("id"));
	if (!existing) return c.json({ error: "MCP server not found" }, 404);
	const ws = getWorkspaceById(existing.workspace_id);
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const state = await runtime.mcpManager.connectServer(existing, ws.root_dir);
	return c.json({ server: state });
});

app.delete("/api/mcp/:id", async (c) => {
	const id = c.req.param("id");
	await runtime.mcpManager.disconnectServer(id);
	const ok = deleteMcpServerRow(id);
	return ok ? c.json({ ok: true }) : c.json({ error: "MCP server not found" }, 404);
});

// ── Ops Graph (Campaign, Asset & Scope Map + Phase Reports) ──

app.get("/api/workspaces/:id/ops-graph", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	return c.json({ graph: runtime.opsGraph.getWorkspaceGraph(ws.id) });
});

app.put("/api/workspaces/:id/ops-graph/phase", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as { phase?: string };
	if (!isPentestPhase(body.phase)) {
		return c.json({ error: "Invalid phase. Allowed: recon, attack_surface, exploitation, verification, reporting" }, 400);
	}
	const graph = runtime.opsGraph.setWorkspacePhase(ws.id, body.phase);
	runtime.broadcastWorkspaceEvent(ws.id, { type: "ops_graph_updated", workspaceId: ws.id, graph });
	return c.json({ graph });
});

app.post("/api/workspaces/:id/ops-graph/launch-campaign", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as { sessionId?: string | null; input?: string };
	const scope = runtime.opsGraph.getScopeConfig(ws.id);
	const defaultInput =
		body.input?.trim() ||
		`授权域名: ${scope.allowedDomains.join(", ")} | 授权IP: ${scope.allowedIPs.join(", ")} | 种子目标: ${scope.seedTargets.join(", ") || "请从工作区与scope.json发现"}`;
	runtime.opsGraph.setWorkspacePhase(ws.id, "recon");
	runtime.broadcastWorkspaceEvent(ws.id, {
		type: "ops_graph_updated",
		workspaceId: ws.id,
		graph: runtime.opsGraph.getWorkspaceGraph(ws.id),
	});
	const steps = runtime.opsGraph.buildStandardPentestCampaignSteps(ws.id);
	const run = await runtime.workflowEngine.runWorkflow({
		workspaceId: ws.id,
		sessionId: body.sessionId ?? null,
		name: `标准五阶段渗透战役 (${ws.name})`,
		input: defaultInput,
		steps,
		agentFactory: runtime.agentFactory,
		emit: (ev) => runtime.broadcastWorkspaceEvent(ws.id, ev),
		deferredCoordinator: runtime.deferredCoordinator,
		asyncTask: true,
	});
	return c.json({ run }, 202);
});

app.put("/api/workspaces/:id/ops-graph/scope", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
	const graph = runtime.opsGraph.saveScopeConfig(ws.id, body);
	runtime.broadcastWorkspaceEvent(ws.id, { type: "ops_graph_updated", workspaceId: ws.id, graph });
	return c.json({ graph });
});

app.post("/api/workspaces/:id/ops-graph/nodes", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		id?: string;
		node_type?: OpsNodeType;
		subtype?: string;
		label?: string;
		status?: string;
		severity?: string | null;
		priority?: string | null;
		summary?: string;
		body_md?: string;
		parentId?: string;
		relation?: string;
		edgeLabel?: string;
	};
	if (!body.node_type || !body.label?.trim()) {
		return c.json({ error: "node_type and label are required" }, 400);
	}
	const graph = runtime.opsGraph.upsertManualNode(ws.id, {
		id: body.id,
		node_type: body.node_type,
		subtype: body.subtype,
		label: body.label.trim(),
		status: body.status,
		severity: body.severity,
		priority: body.priority,
		summary: body.summary,
		body_md: body.body_md,
		parentId: body.parentId,
		relation: body.relation,
		edgeLabel: body.edgeLabel,
	});
	runtime.broadcastWorkspaceEvent(ws.id, { type: "ops_graph_updated", workspaceId: ws.id, graph });
	return c.json({ graph }, 201);
});

app.patch("/api/workspaces/:id/ops-graph/nodes/:nodeId", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		label?: string;
		subtype?: string;
		status?: string;
		severity?: string | null;
		priority?: string | null;
		summary?: string;
		body_md?: string;
	};
	try {
		const graph = runtime.opsGraph.updateManualNode(ws.id, c.req.param("nodeId"), body);
		runtime.broadcastWorkspaceEvent(ws.id, { type: "ops_graph_updated", workspaceId: ws.id, graph });
		return c.json({ graph });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
	}
});

app.delete("/api/workspaces/:id/ops-graph/nodes/:nodeId", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	try {
		const graph = runtime.opsGraph.deleteManualNode(ws.id, c.req.param("nodeId"));
		runtime.broadcastWorkspaceEvent(ws.id, { type: "ops_graph_updated", workspaceId: ws.id, graph });
		return c.json({ graph });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.post("/api/workspaces/:id/ops-graph/edges", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		sourceId?: string;
		targetId?: string;
		relation?: string;
		label?: string;
	};
	if (!body.sourceId || !body.targetId) {
		return c.json({ error: "sourceId and targetId are required" }, 400);
	}
	upsertOpsEdge({
		workspace_id: ws.id,
		source_id: body.sourceId,
		target_id: body.targetId,
		relation: body.relation || "relates",
		label: body.label || "",
	});
	const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
	runtime.broadcastWorkspaceEvent(ws.id, { type: "ops_graph_updated", workspaceId: ws.id, graph });
	return c.json({ graph }, 201);
});

app.get("/api/workspaces/:id/ops-graph/export", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const rawFmt = (c.req.query("format") || "markdown").toLowerCase();
	const format = rawFmt === "html" || rawFmt === "sarif" ? rawFmt : "markdown";
	return c.json(runtime.opsGraph.exportReport(ws.id, format));
});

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
	const body = (await c.req.json().catch(() => ({}))) as { text?: string; selector?: string; pressEnter?: boolean };
	if (typeof body.text !== "string") return c.json({ error: "text is required" }, 400);
	return c.json({ state: await runtime.browserManager.typeText(ws, body.text, body.selector, Boolean(body.pressEnter)) });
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
	const session = runtime.createSessionRecord(ws, body.title, body.roleProfile || "general");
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
	const body = (await c.req.json().catch(() => ({}))) as { title?: string; archived?: number };
	const updated = updateSession(id, body);
	if (!updated) return c.json({ error: "Session not found" }, 404);
	return c.json({ session: updated });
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

// ── WebSocket Stream (Agent Session) ──

app.get(
	"/ws",
	upgradeWebSocket((c) => {
		const sessionId = c.req.query("sessionId") || "";
		let unsubscribe: (() => void) | null = null;
		let closed = false;

		return {
			onOpen(_event, ws) {
				if (!sessionId || !getSessionById(sessionId)) {
					ws.send(JSON.stringify({ type: "error", message: "Invalid or missing sessionId" }));
					ws.close(1008, "Invalid sessionId");
					return;
				}
				runtime
					.subscribe(sessionId, (payload) => {
						try {
							ws.send(JSON.stringify(payload));
						} catch {
							/* ignore closed socket */
						}
					})
					.then((unsub) => {
						if (closed) {
							unsub();
						} else {
							unsubscribe = unsub;
						}
					})
					.catch((err) => {
						try {
							ws.send(
								JSON.stringify({
									type: "error",
									message: err instanceof Error ? err.message : String(err),
								}),
							);
						} catch {
							/* ignore closed socket */
						}
					});
			},
			async onMessage(event, ws) {
				if (!sessionId) return;
				let msg: Record<string, unknown>;
				try {
					msg = JSON.parse(String(event.data));
				} catch {
					return;
				}
				try {
					const images = Array.isArray(msg.images)
						? (msg.images as Array<Record<string, unknown>>)
								.filter(
									(img) =>
										img &&
										img.type === "image" &&
										typeof img.data === "string" &&
										typeof img.mimeType === "string",
								)
								.map((img) => ({
									type: "image" as const,
									data: String(img.data),
									mimeType: String(img.mimeType),
								}))
						: undefined;
					const text = typeof msg.text === "string" ? msg.text : "";

					switch (msg.type) {
						case "prompt":
							if (text.trim() || (images && images.length > 0)) {
								await runtime.sendPrompt(sessionId, text || "[图片输入]", undefined, images);
							}
							break;
						case "steer":
							if (text.trim() || (images && images.length > 0)) {
								await runtime.sendPrompt(sessionId, text || "[图片输入]", "steer", images);
							}
							break;
						case "followUp":
							if (text.trim() || (images && images.length > 0)) {
								await runtime.sendPrompt(sessionId, text || "[图片输入]", "followUp", images);
							}
							break;
						case "abort":
							await runtime.abort(sessionId);
							break;
						case "compact": {
							const res = await runtime.compact(sessionId);
							ws.send(JSON.stringify({ type: "compacted", ...res }));
							break;
						}
						case "set_model":
							if (typeof msg.provider === "string" && typeof msg.modelId === "string") {
								const model = await runtime.setModel(sessionId, msg.provider, msg.modelId);
								ws.send(JSON.stringify({ type: "model_changed", model }));
							}
							break;
						case "set_thinking_level":
							if (typeof msg.level === "string") {
								const level = await runtime.setThinkingLevel(sessionId, msg.level as ThinkingLevel);
								ws.send(JSON.stringify({ type: "thinking_level_changed", level }));
							}
							break;
						case "set_role_profile":
							if (typeof msg.profileId === "string") {
								const res = await runtime.setRoleProfile(sessionId, msg.profileId);
								ws.send(JSON.stringify({ type: "role_profile_changed", ...res }));
							}
							break;
					}
				} catch (err) {
					ws.send(
						JSON.stringify({
							type: "error",
							message: err instanceof Error ? err.message : String(err),
						}),
					);
				}
			},
			onClose() {
				closed = true;
				if (unsubscribe) {
					unsubscribe();
					unsubscribe = null;
				}
			},
		};
	}),
);

// ── WebSocket Stream (Embedded PTY Terminal) ──

app.get(
	"/ws/terminal",
	upgradeWebSocket((c) => {
		const workspaceId = c.req.query("workspaceId") || "";
		const rawProfile = c.req.query("profile");
		const profile = (
			rawProfile === "docker" ? "docker" : rawProfile === "kali" ? "kali" : "pwsh"
		) as TerminalProfile;
		const cols = Number(c.req.query("cols") || 100);
		const rows = Number(c.req.query("rows") || 28);
		let handle: TerminalHandle | null = null;
		let closed = false;

		return {
			onOpen(_event, ws) {
				const workspace = getWorkspaceById(workspaceId);
				if (!workspace) {
					ws.send(JSON.stringify({ type: "error", message: "Invalid workspaceId" }));
					ws.close(1008, "Invalid workspaceId");
					return;
				}
				spawnWorkspaceTerminal({
					workspace,
					profile,
					cols,
					rows,
					onData: (data) => {
						try {
							ws.send(JSON.stringify({ type: "data", data }));
						} catch {
							/* ignore */
						}
					},
					onExit: (code) => {
						try {
							ws.send(JSON.stringify({ type: "exit", code }));
							ws.close();
						} catch {
							/* ignore */
						}
					},
				})
					.then((h) => {
						if (closed) {
							h.dispose();
						} else {
							handle = h;
						}
					})
					.catch((err) => {
						try {
							ws.send(
								JSON.stringify({
									type: "error",
									message: err instanceof Error ? err.message : String(err),
								}),
							);
							ws.close();
						} catch {
							/* ignore */
						}
					});
			},
			onMessage(event) {
				if (!handle) return;
				try {
					const msg = JSON.parse(String(event.data)) as {
						type?: string;
						data?: string;
						cols?: number;
						rows?: number;
					};
					if (msg.type === "input" && typeof msg.data === "string") {
						handle.write(msg.data);
					} else if (msg.type === "resize" && typeof msg.cols === "number" && typeof msg.rows === "number") {
						handle.resize(msg.cols, msg.rows);
					}
				} catch {
					/* ignore */
				}
			},
			onClose() {
				closed = true;
				if (handle) {
					handle.dispose();
					handle = null;
				}
			},
		};
	}),
);

// ── Static Frontend Serving ──

const MIME_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
};

app.get("*", (c) => {
	if (!fs.existsSync(CLIENT_DIST_DIR)) {
		return c.text("Client bundle not built yet. Run npm run build:client or use Vite dev server.", 404);
	}
	const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
	const cleanPath = reqPath.replace(/^\/+/, "");
	const candidate = path.resolve(CLIENT_DIST_DIR, cleanPath);
	const distRoot = path.resolve(CLIENT_DIST_DIR);

	if (candidate.startsWith(distRoot + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
		const ext = path.extname(candidate).toLowerCase();
		const mime = MIME_TYPES[ext] || "application/octet-stream";
		return c.body(fs.readFileSync(candidate), 200, { "Content-Type": mime });
	}

	const indexFile = path.join(distRoot, "index.html");
	if (fs.existsSync(indexFile)) {
		return c.html(fs.readFileSync(indexFile, "utf8"));
	}
	return c.text("Not Found", 404);
});

const server = serve(
	{ fetch: app.fetch, port: PORT, hostname: HOST },
	(info) => {
		console.log(`[workbench] listening on http://${HOST}:${info.port}`);
		const firstWs = listWorkspaces()[0];
		if (firstWs) {
			runtime.kbManager.ensureDefaultSources(firstWs.id);
			runtime
				.warmupSkills(firstWs.id)
				.then((n) => console.log(`[workbench] skills cache warmed (${n} skills)`))
				.catch(() => {});
		}
	},
);
injectWebSocket(server);
