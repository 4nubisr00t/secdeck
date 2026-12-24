import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { type Context, Hono } from "hono";
import { rollbackCheckpoint } from "./checkpoint-store.js";
import { CLIENT_DIST_DIR, HOST, IDAPRO_MCP_PATH, PORT } from "./config.js";
import {
	type ApprovalMode,
	type CapabilityItemPatch,
	type ExecBackendType,
	type McpTransport,
	type MemoryKind,
	type WorkspaceRow,
	appendOpsNodeHint,
	closeDatabase,
	deleteCapabilityItem,
	deleteMcpServerRow,
	deleteMemoryItem,
	getCapabilityItemById,
	getFrontierCellById,
	getMcpServerById,
	getOpsNodeById,
	getSessionById,
	getWorkspaceById,
	insertMcpServer,
	insertMemoryItem,
	listAuditLogsByWorkspace,
	listCapabilitiesByWorkspace,
	listCheckpointsByWorkspace,
	listDeferredTasksBySession,
	listFrontierByWorkspace,
	listMemoryItems,
	listOpsEdgesByWorkspace,
	listOpsNodesByWorkspace,
	listSessionsByWorkspace,
	listSubagentRunsBySession,
	listWorkflowRunsByWorkspace,
	listWorkspaces,
	recoverZombieRuns,
	setOpsGroupCollapsed,
	setOpsNodeGroup,
	setOpsNodeVerdict,
	updateCapabilityItem,
	updateFrontierCell,
	updateMcpServer,
	updateSession,
	upsertCapabilityItem,
	upsertFrontierCell,
	upsertOpsEdge,
	upsertOpsNode,
} from "./db.js";
import {
	buildSessionCookie,
	createSecurityGuardMiddleware,
	getDefaultLocalAuthToken,
	injectAuthMetaIntoHtml,
} from "./http-security.js";
import { buildBranchProjection, computeHotColdSets } from "./graph-projection.js";
import { type OpsNodeType, isPentestPhase } from "./ops-graph.js";
import {
	type UserPreferences,
	getUserPreferences,
	updateUserPreferences,
} from "./provider-manager.js";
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
import {
	type SubagentRunnerDeps,
	abortSubagentRun,
	continueNodeSubSession,
	getNodeSubSessionHistory,
	launchNodeBranchSubagent,
	steerNodeSubagent,
} from "./subagent-runner.js";
import type {
	CapabilityKind,
	CapabilityStatus,
	FrontierState,
	HumanVerdict,
	SubagentSpawnMode,
} from "./types-canvas.js";
import { type TerminalHandle, type TerminalProfile, spawnWorkspaceTerminal } from "./terminal-manager.js";
import type { WorkflowStepSpec } from "./workflow-engine.js";
import { diagnoseServer } from "./mcp-diagnostics.js";
import { PackBindError } from "./toolpack-manager.js";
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

let securityTokenEnforcementEnabled = false;

function getLocalAuthToken(): string {
	return getDefaultLocalAuthToken();
}

function setSecurityTokenEnforcement(enabled: boolean): void {
	securityTokenEnforcementEnabled = enabled;
}

const app = new Hono();
app.use(
	"*",
	createSecurityGuardMiddleware({
		configuredHost: HOST,
		getAuthToken: () => getLocalAuthToken(),
		isTokenEnforcementEnabled: () => securityTokenEnforcementEnabled,
	}),
);
app.onError((err, c) => {
	const message = err instanceof Error ? err.message : String(err);
	console.error("[workbench] unhandled route error:", message);
	return c.json({ error: message || "Internal server error" }, 500);
});

const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app });
const runtime = new SessionRuntimeManager();

const defaultWs = ensureDefaultWorkspace();
if (listSessionsByWorkspace(defaultWs.id).length === 0) {
	runtime.createSessionRecord(defaultWs, "Session 1");
}

// ── Health, Auth Bootstrap, Models & Providers ──

app.get("/api/health", (c) => {
	return c.json({ ok: true, workspaces: listWorkspaces().length });
});

app.get("/api/auth/bootstrap", (c) => {
	const token = getLocalAuthToken();
	c.header("Set-Cookie", buildSessionCookie(token));
	c.header("Cache-Control", "no-store");
	return c.json({ token });
});

app.get("/api/models", (c) => {
	return c.json({ models: runtime.listModels() });
});

app.get("/api/providers", (c) => {
	return c.json({ providers: runtime.providerManager.getProvidersSummary(runtime.modelRegistry) });
});

app.get("/api/preferences", (c) => {
	return c.json({ preferences: getUserPreferences() });
});

app.put("/api/preferences", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
	const raw =
		body && typeof body.preferences === "object" && body.preferences !== null && !Array.isArray(body.preferences)
			? (body.preferences as Partial<UserPreferences>)
			: (body as Partial<UserPreferences>);
	try {
		const preferences = updateUserPreferences(raw);
		return c.json({ preferences });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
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

app.post("/api/providers/:id/quick-setup", async (c) => {
	const id = c.req.param("id");
	const body = (await c.req.json().catch(() => ({}))) as {
		displayName?: string;
		baseUrl?: string;
		api?: string;
		apiKey?: string;
		headers?: Record<string, string>;
		autoEnableCount?: number;
	};
	try {
		const result = await runtime.providerManager.quickSetupProvider(
			id,
			{
				displayName: body.displayName,
				baseUrl: body.baseUrl,
				api: body.api,
				apiKey: body.apiKey,
				headers: body.headers,
				autoEnableCount: body.autoEnableCount,
			},
			runtime.authStorage,
			runtime.modelRegistry,
		);
		return c.json(result);
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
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

// ── MCP Probe & Diagnostics (P0-1 §2) ──

app.post("/api/mcp/:id/probe", async (c) => {
	const id = c.req.param("id");
	const row = getMcpServerById(id);
	if (!row) return c.json({ error: "MCP server not found" }, 404);
	const ws = getWorkspaceById(row.workspace_id);
	const cwd = ws?.root_dir;
	try {
		const res = await runtime.mcpManager.probeServer(row, { cwd });
		return c.json({ server: res.state });
	} catch (err) {
		// 探测失败仍返回 200：回落到最近一次持久化快照，不伪造连接状态。
		console.warn(
			`[workbench] MCP probe failed for ${id}: ${err instanceof Error ? err.message : String(err)}`,
		);
		const server =
			runtime.mcpManager.listWorkspaceServerStates(row.workspace_id).find((s) => s.server.id === id) ?? null;
		return c.json({ server });
	}
});

app.post("/api/mcp/probe-all", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as {
		workspaceId?: string;
		concurrency?: number;
		timeoutMs?: number;
	};
	const workspaceId = body.workspaceId || listWorkspaces()[0]?.id;
	if (!workspaceId || !getWorkspaceById(workspaceId)) return c.json({ error: "Workspace not found" }, 404);
	const result = await runtime.mcpManager.probeAllServers(workspaceId, {
		concurrency: body.concurrency,
		timeoutMs: body.timeoutMs,
	});
	return c.json({ result });
});

app.post("/api/mcp/:id/diagnose", async (c) => {
	const id = c.req.param("id");
	const row = getMcpServerById(id);
	if (!row) return c.json({ error: "MCP server not found" }, 404);
	const ws = getWorkspaceById(row.workspace_id);
	const report = await diagnoseServer(row, { manager: runtime.mcpManager, cwd: ws?.root_dir });
	return c.json({ report });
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

// P0-1 §2：一键绑定能力包的推荐 MCP（推荐清单由 mcp-presets.ts 提供）
app.post("/api/toolpacks/:id/bind-mcp", async (c) => {
	const body = (await c.req.json().catch(() => ({}))) as { workspaceId?: string; serverName?: string };
	const workspaceId = body.workspaceId || listWorkspaces()[0]?.id;
	if (!workspaceId || !getWorkspaceById(workspaceId)) return c.json({ error: "Workspace not found" }, 404);
	try {
		const res = await runtime.toolpackManager.bindRecommendedMcp(workspaceId, c.req.param("id"), {
			serverName: body.serverName,
		});
		if (!res) return c.json({ error: "Toolpack not found" }, 404);
		runtime.refreshWorkspaceSessions(workspaceId);
		const servers = runtime.mcpManager.listWorkspaceServerStates(workspaceId);
		return c.json({ binding: res.binding, toolpacks: res.toolpacks, servers });
	} catch (err) {
		if (err instanceof PackBindError) return c.json({ error: err.message }, 400);
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
	}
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

// ── Canvas-First Branch Orchestration (Node Sub-Sessions, Groups, Cold Fold, Ledger, Frontier) ──

const VALID_HUMAN_VERDICTS = new Set<HumanVerdict>(["unreviewed", "confirmed", "refuted", "waived"]);
const VALID_CAPABILITY_KINDS = new Set<CapabilityKind>([
	"credential",
	"session",
	"key",
	"offset",
	"primitive",
	"endpoint",
	"symbol",
	"other",
]);
const VALID_CAPABILITY_STATUSES = new Set<CapabilityStatus>(["active", "revoked"]);
const VALID_FRONTIER_STATES = new Set<FrontierState>([
	"untested",
	"running",
	"verified_clean",
	"vulnerable",
	"out_of_scope",
	"waived",
]);
const VALID_SPAWN_MODES = new Set<SubagentSpawnMode>(["deep_dive", "verify", "parallel_explore"]);

function broadcastOpsGraph(workspaceId: string) {
	const graph = runtime.opsGraph.getWorkspaceGraph(workspaceId);
	runtime.broadcastWorkspaceEvent(workspaceId, { type: "ops_graph_updated", workspaceId, graph });
	return graph;
}

function findWorkspaceNode(workspaceId: string, nodeId: string) {
	const node = getOpsNodeById(nodeId);
	if (!node || node.workspace_id !== workspaceId) return undefined;
	return node;
}

function resolveNodeParentSessionId(ws: WorkspaceRow, requested?: string | null): string {
	if (requested) {
		const session = getSessionById(requested);
		if (session && session.workspace_id === ws.id) return session.id;
	}
	const existing = listSessionsByWorkspace(ws.id);
	if (existing.length > 0) return existing[0].id;
	const created = runtime.createSessionRecord(ws, `${ws.name} · Canvas`, "general");
	return created.id;
}

function makeNodeRunnerDeps(ws: WorkspaceRow, parentSessionId: string): SubagentRunnerDeps {
	return {
		workspaceId: ws.id,
		parentSessionId,
		agentFactory: runtime.agentFactory,
		deferredCoordinator: runtime.deferredCoordinator,
		emitToParent: (event) => runtime.broadcastWorkspaceEvent(ws.id, event),
		broadcastWorkspaceEvent: (workspaceId, event) => runtime.broadcastWorkspaceEvent(workspaceId, event),
	};
}

function createOrUpdateOpsGroup(
	workspaceId: string,
	input: {
		id?: string;
		label: string;
		summary?: string;
		nodeIds: string[];
		collapsed?: boolean;
		parentIds?: string[];
		extraMeta?: Record<string, unknown>;
	},
): { groupId: string; memberIds: string[] } {
	const groupId = input.id?.trim() || `group_${crypto.randomUUID().slice(0, 10)}`;
	const existing = getOpsNodeById(groupId);
	const memberIds = [
		...new Set(
			(input.nodeIds || [])
				.map((id) => String(id).trim())
				.filter((id) => id && id !== groupId)
				.filter((id) => {
					const node = getOpsNodeById(id);
					return Boolean(node && node.workspace_id === workspaceId);
				}),
		),
	];

	const byType: Record<string, number> = {};
	const byStatus: Record<string, number> = {};
	const bySeverity: Record<string, number> = {};
	for (const memberId of memberIds) {
		const member = getOpsNodeById(memberId);
		if (!member) continue;
		byType[member.node_type] = (byType[member.node_type] || 0) + 1;
		byStatus[member.status] = (byStatus[member.status] || 0) + 1;
		if (member.severity) bySeverity[member.severity] = (bySeverity[member.severity] || 0) + 1;
	}

	upsertOpsNode({
		id: groupId,
		workspace_id: workspaceId,
		node_type: "group",
		subtype: existing?.subtype || "group",
		label: input.label,
		status: existing?.status || "covered",
		summary: input.summary ?? existing?.summary ?? `已归组 ${memberIds.length} 个节点`,
		body_md: existing?.body_md ?? "",
		is_collapsed: input.collapsed !== undefined ? (input.collapsed ? 1 : 0) : undefined,
		meta: {
			memberIds,
			memberCount: memberIds.length,
			existingCount: memberIds.length,
			aggregate: { byType, byStatus, bySeverity },
			byType,
			byStatus,
			bySeverity,
			...(input.extraMeta ?? {}),
		},
	});
	setOpsNodeGroup(memberIds, groupId);
	for (const rawParent of input.parentIds ?? []) {
		const parentId = String(rawParent).trim();
		if (!parentId || parentId === groupId) continue;
		const parent = findWorkspaceNode(workspaceId, parentId);
		if (!parent) continue;
		upsertOpsEdge({
			workspace_id: workspaceId,
			source_id: parentId,
			target_id: groupId,
			relation: "contains",
			label: "分组",
		});
	}
	return { groupId, memberIds };
}

app.get("/api/workspaces/:id/ops/nodes/:nodeId/session", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
	if (!node) return c.json({ error: "Node not found" }, 404);
	const history = getNodeSubSessionHistory(node.id);
	const projection = buildBranchProjection(ws.id, node.id);
	return c.json({ ...history, projection, branchProjection: projection });
});

app.post("/api/workspaces/:id/ops/nodes/:nodeId/spawn", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
	if (!node) return c.json({ error: "Node not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		role?: string;
		task?: string;
		spawnMode?: string;
		roleProfile?: string;
		provider?: string;
		model?: string;
		thinkingLevel?: string;
		readOnly?: boolean;
		timeoutSeconds?: number;
		async?: boolean;
		parentSessionId?: string;
		anchorNodeId?: string;
		branchTitle?: string;
	};
	const spawnMode: SubagentSpawnMode = VALID_SPAWN_MODES.has(body.spawnMode as SubagentSpawnMode)
		? (body.spawnMode as SubagentSpawnMode)
		: "deep_dive";
	const role = body.role?.trim() || (spawnMode === "verify" ? "verifier" : "branch-explorer");
	const task =
		body.task?.trim() ||
		`围绕画布节点「${node.label}」(${node.node_type}/${node.status}) 开展${
			spawnMode === "verify" ? "独立复核验证" : spawnMode === "parallel_explore" ? "并行探索" : "定向深挖"
		}，将关键证据与结论回写到画布节点。`;
	const parentSessionId = resolveNodeParentSessionId(ws, body.parentSessionId ?? null);
	const anchorNodeId =
		body.anchorNodeId && findWorkspaceNode(ws.id, body.anchorNodeId) ? body.anchorNodeId : node.id;
	const deps = makeNodeRunnerDeps(ws, parentSessionId);
	const result = await launchNodeBranchSubagent(deps, {
		role,
		task,
		spawnMode,
		roleProfile: body.roleProfile,
		provider: body.provider,
		model: body.model,
		thinkingLevel: body.thinkingLevel,
		readOnly: body.readOnly,
		timeoutSeconds: body.timeoutSeconds,
		async: body.async !== false,
		anchorNodeId,
		branchTitle: body.branchTitle,
	});
	if (!result.ok) {
		return c.json({ ...result, error: result.error || "Failed to spawn branch subagent" }, 400);
	}
	broadcastOpsGraph(ws.id);
	return c.json({
		ok: true,
		runId: result.runId,
		branchNodeId: result.branchNodeId,
		anchorNodeId: result.anchorNodeId,
		role: result.role,
		status: result.status,
		spawnMode: result.spawnMode,
	});
});

app.post("/api/workspaces/:id/ops/nodes/:nodeId/message", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
	if (!node) return c.json({ error: "Node not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		message?: string;
		text?: string;
		roleProfile?: string;
		provider?: string;
		model?: string;
		thinkingLevel?: string;
		parentSessionId?: string;
	};
	const message = (body.message ?? body.text ?? "").trim();
	if (!message) return c.json({ error: "message is required" }, 400);
	const parentSessionId = resolveNodeParentSessionId(ws, body.parentSessionId ?? null);
	const deps = makeNodeRunnerDeps(ws, parentSessionId);
	try {
		const result = await continueNodeSubSession(deps, {
			workspaceId: ws.id,
			parentSessionId,
			nodeId: node.id,
			message,
			roleProfile: body.roleProfile,
			provider: body.provider,
			model: body.model,
			thinkingLevel: body.thinkingLevel,
		});
		const graph = broadcastOpsGraph(ws.id);
		return c.json({ ...result, graph });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
	}
});

app.post("/api/workspaces/:id/ops/nodes/:nodeId/hints", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
	if (!node) return c.json({ error: "Node not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		text?: string;
		steerIfRunning?: boolean;
		author?: string;
	};
	const text = (body.text ?? "").trim();
	if (!text) return c.json({ error: "text is required" }, 400);
	const author: "human" | "planner" = body.author === "planner" ? "planner" : "human";
	const updated = appendOpsNodeHint(node.id, { text, author });
	if (!updated) return c.json({ error: "Node not found" }, 404);
	let steered = false;
	let live = false;
	let runId: string | null = null;
	if (body.steerIfRunning !== false) {
		const steerResult = await steerNodeSubagent(node.id, text, { recordHint: false, author });
		steered = steerResult.steered;
		live = steerResult.live;
		runId = steerResult.runId;
	}
	const graph = broadcastOpsGraph(ws.id);
	return c.json({
		ok: true,
		node: getOpsNodeById(node.id) ?? updated,
		steered,
		live,
		runId,
		graph,
	});
});

app.patch("/api/workspaces/:id/ops/nodes/:nodeId/verdict", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
	if (!node) return c.json({ error: "Node not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as { verdict?: string };
	if (!body.verdict || !VALID_HUMAN_VERDICTS.has(body.verdict as HumanVerdict)) {
		return c.json({ error: "Invalid verdict. Allowed: unreviewed, confirmed, refuted, waived" }, 400);
	}
	const updated = setOpsNodeVerdict(node.id, body.verdict as HumanVerdict);
	if (!updated) return c.json({ error: "Node not found" }, 404);
	const graph = broadcastOpsGraph(ws.id);
	return c.json({ ok: true, node: updated, graph });
});

app.post("/api/workspaces/:id/ops/groups", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		label?: string;
		summary?: string;
		nodeIds?: string[];
		node_ids?: string[];
		collapsed?: boolean;
		groupId?: string;
		parentIds?: string[];
	};
	const label = body.label?.trim();
	const rawNodeIds = Array.isArray(body.nodeIds)
		? body.nodeIds
		: Array.isArray(body.node_ids)
			? body.node_ids
			: [];
	if (!label) return c.json({ error: "label is required" }, 400);
	if (rawNodeIds.length === 0) return c.json({ error: "nodeIds[] is required" }, 400);
	const { groupId, memberIds } = createOrUpdateOpsGroup(ws.id, {
		id: body.groupId?.trim(),
		label,
		summary: body.summary,
		nodeIds: rawNodeIds.map(String),
		collapsed: Boolean(body.collapsed),
		parentIds: Array.isArray(body.parentIds) ? body.parentIds.map(String) : undefined,
	});
	const graph = broadcastOpsGraph(ws.id);
	return c.json({ ok: true, groupId, group: getOpsNodeById(groupId) ?? null, memberIds, graph }, 201);
});

app.patch("/api/workspaces/:id/ops/groups/:groupId/collapse", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const group = findWorkspaceNode(ws.id, c.req.param("groupId"));
	if (!group) return c.json({ error: "Group not found" }, 404);
	if (group.node_type !== "group") return c.json({ error: "Node is not a group macro node" }, 400);
	const body = (await c.req.json().catch(() => ({}))) as { collapsed?: boolean };
	if (typeof body.collapsed !== "boolean") {
		return c.json({ error: "collapsed boolean is required" }, 400);
	}
	const updated = setOpsGroupCollapsed(group.id, body.collapsed);
	const graph = broadcastOpsGraph(ws.id);
	return c.json({ ok: true, group: updated, graph });
});

app.post("/api/workspaces/:id/ops/cold-fold", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const nodes = listOpsNodesByWorkspace(ws.id);
	const edges = listOpsEdgesByWorkspace(ws.id);
	const sets = computeHotColdSets(nodes, edges);
	const existingGroups = nodes.filter((node) => node.node_type === "group");

	const foldedGroups: Array<{
		groupId: string;
		label: string;
		rootParentId: string | null;
		memberIds: string[];
	}> = [];

	for (const cluster of sets.coldClusters) {
		if (cluster.memberIds.length < 2) continue;
		const foldKey = cluster.rootParentId ?? [...cluster.memberIds].sort().join("|");
		let existingGroupId: string | undefined;
		for (const group of existingGroups) {
			try {
				const meta = JSON.parse(group.meta_json || "{}") as Record<string, unknown>;
				if (meta.coldFoldKey === foldKey) {
					existingGroupId = group.id;
					break;
				}
			} catch {
				/* ignore malformed meta */
			}
		}

		let memberIds = cluster.memberIds.filter((id) => {
			const node = getOpsNodeById(id);
			return Boolean(node && node.workspace_id === ws.id);
		});
		if (existingGroupId) {
			const existingGroup = getOpsNodeById(existingGroupId);
			if (existingGroup) {
				try {
					const meta = JSON.parse(existingGroup.meta_json || "{}") as { memberIds?: unknown };
					if (Array.isArray(meta.memberIds)) {
						const previous = meta.memberIds
							.map(String)
							.filter((id) => {
								const node = getOpsNodeById(id);
								return Boolean(node && node.workspace_id === ws.id) && !sets.hotIds.has(id);
							});
						memberIds = [...new Set([...previous, ...memberIds])];
					}
				} catch {
					/* ignore malformed meta */
				}
			}
		}

		const groupId =
			existingGroupId ||
			`group_cold_${crypto.createHash("sha1").update(`${ws.id}:${foldKey}`).digest("hex").slice(0, 10)}`;
		const result = createOrUpdateOpsGroup(ws.id, {
			id: groupId,
			label: cluster.suggestedLabel,
			summary: `自动冷分支折叠：共同父节点 ${cluster.rootParentId ?? "无"}，成员 ${memberIds.length} 个`,
			nodeIds: memberIds,
			collapsed: true,
			extraMeta: {
				coldFold: true,
				coldFoldKey: foldKey,
				rootParentId: cluster.rootParentId,
			},
		});
		foldedGroups.push({
			groupId: result.groupId,
			label: cluster.suggestedLabel,
			rootParentId: cluster.rootParentId,
			memberIds: result.memberIds,
		});
	}

	const snapshot = runtime.opsGraph.getWorkspaceGraph(ws.id);
	runtime.broadcastWorkspaceEvent(ws.id, { type: "ops_graph_updated", workspaceId: ws.id, graph: snapshot });
	return c.json({
		ok: true,
		foldedClusters: foldedGroups.length,
		foldedNodes: foldedGroups.reduce((sum, group) => sum + group.memberIds.length, 0),
		hotCount: sets.hotIds.size,
		coldCandidateCount: sets.coldCandidateIds.size,
		hotIds: [...sets.hotIds],
		coldCandidateIds: [...sets.coldCandidateIds],
		groups: foldedGroups,
		snapshot,
		graph: snapshot,
	});
});

app.get("/api/workspaces/:id/ops/capabilities", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	return c.json({ capabilities: listCapabilitiesByWorkspace(ws.id) });
});

app.post("/api/workspaces/:id/ops/capabilities", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		kind?: string;
		holder?: string;
		verb?: string;
		object?: string;
		value_summary?: string;
		evidence?: string;
		source_node_id?: string | null;
		verified?: boolean;
		pinned?: boolean;
		status?: string;
	};
	if (!body.kind || !VALID_CAPABILITY_KINDS.has(body.kind as CapabilityKind)) {
		return c.json(
			{ error: "Invalid kind. Allowed: credential, session, key, offset, primitive, endpoint, symbol, other" },
			400,
		);
	}
	if (!body.holder?.trim() || !body.verb?.trim() || !body.object?.trim()) {
		return c.json({ error: "holder, verb and object are required" }, 400);
	}
	if (body.status !== undefined && !VALID_CAPABILITY_STATUSES.has(body.status as CapabilityStatus)) {
		return c.json({ error: "Invalid status. Allowed: active, revoked" }, 400);
	}
	const capability = upsertCapabilityItem({
		workspace_id: ws.id,
		kind: body.kind as CapabilityKind,
		holder: body.holder.trim(),
		verb: body.verb.trim(),
		object: body.object.trim(),
		value_summary: body.value_summary ?? "",
		evidence: body.evidence ?? "",
		source_node_id: body.source_node_id ?? null,
		verified: body.verified,
		pinned: body.pinned,
		status: body.status as CapabilityStatus | undefined,
	});
	const graph = broadcastOpsGraph(ws.id);
	return c.json({ capability, capabilities: listCapabilitiesByWorkspace(ws.id), graph }, 201);
});

app.patch("/api/workspaces/:id/ops/capabilities/:capId", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const existing = getCapabilityItemById(c.req.param("capId"));
	if (!existing || existing.workspace_id !== ws.id) {
		return c.json({ error: "Capability not found" }, 404);
	}
	const body = (await c.req.json().catch(() => ({}))) as {
		source_node_id?: string | null;
		kind?: string;
		holder?: string;
		verb?: string;
		object?: string;
		value_summary?: string;
		evidence?: string;
		verified?: boolean;
		pinned?: boolean;
		status?: string;
	};
	const patch: CapabilityItemPatch = {};
	if (body.source_node_id !== undefined) patch.source_node_id = body.source_node_id;
	if (body.kind !== undefined) {
		if (!VALID_CAPABILITY_KINDS.has(body.kind as CapabilityKind)) {
			return c.json({ error: "Invalid kind" }, 400);
		}
		patch.kind = body.kind as CapabilityKind;
	}
	if (body.holder !== undefined) patch.holder = String(body.holder);
	if (body.verb !== undefined) patch.verb = String(body.verb);
	if (body.object !== undefined) patch.object = String(body.object);
	if (body.value_summary !== undefined) patch.value_summary = String(body.value_summary);
	if (body.evidence !== undefined) patch.evidence = String(body.evidence);
	if (body.verified !== undefined) patch.verified = body.verified ? 1 : 0;
	if (body.pinned !== undefined) patch.pinned = body.pinned ? 1 : 0;
	if (body.status !== undefined) {
		if (!VALID_CAPABILITY_STATUSES.has(body.status as CapabilityStatus)) {
			return c.json({ error: "Invalid status" }, 400);
		}
		patch.status = body.status as CapabilityStatus;
	}
	const capability = updateCapabilityItem(existing.id, patch);
	const graph = broadcastOpsGraph(ws.id);
	return c.json({ ok: true, capability, graph });
});

app.delete("/api/workspaces/:id/ops/capabilities/:capId", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const existing = getCapabilityItemById(c.req.param("capId"));
	if (!existing || existing.workspace_id !== ws.id) {
		return c.json({ error: "Capability not found" }, 404);
	}
	const ok = deleteCapabilityItem(existing.id);
	const graph = broadcastOpsGraph(ws.id);
	return c.json({ ok, graph });
});

app.get("/api/workspaces/:id/ops/frontier", (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	return c.json({ frontier: listFrontierByWorkspace(ws.id) });
});

app.post("/api/workspaces/:id/ops/frontier", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const body = (await c.req.json().catch(() => ({}))) as {
		surface?: string;
		risk_area?: string;
		vector?: string;
		actor?: string;
		state?: string;
		linked_node_id?: string | null;
		notes?: string;
	};
	if (!body.surface?.trim() || !body.risk_area?.trim()) {
		return c.json({ error: "surface and risk_area are required" }, 400);
	}
	if (body.state !== undefined && !VALID_FRONTIER_STATES.has(body.state as FrontierState)) {
		return c.json(
			{ error: "Invalid state. Allowed: untested, running, verified_clean, vulnerable, out_of_scope, waived" },
			400,
		);
	}
	const cell = upsertFrontierCell({
		workspace_id: ws.id,
		surface: body.surface.trim(),
		risk_area: body.risk_area.trim(),
		vector: body.vector ?? "",
		actor: body.actor ?? "",
		state: body.state as FrontierState | undefined,
		linked_node_id: body.linked_node_id ?? null,
		notes: body.notes ?? "",
	});
	const graph = broadcastOpsGraph(ws.id);
	return c.json({ cell, frontier: listFrontierByWorkspace(ws.id), graph }, 201);
});

app.patch("/api/workspaces/:id/ops/frontier/:cellId", async (c) => {
	const ws = getWorkspaceById(c.req.param("id"));
	if (!ws) return c.json({ error: "Workspace not found" }, 404);
	const existing = getFrontierCellById(c.req.param("cellId"));
	if (!existing || existing.workspace_id !== ws.id) {
		return c.json({ error: "Frontier cell not found" }, 404);
	}
	const body = (await c.req.json().catch(() => ({}))) as {
		surface?: string;
		risk_area?: string;
		vector?: string;
		actor?: string;
		state?: string;
		linked_node_id?: string | null;
		notes?: string;
	};
	const patch: {
		surface?: string;
		risk_area?: string;
		vector?: string;
		actor?: string;
		state?: FrontierState;
		linked_node_id?: string | null;
		notes?: string;
	} = {};
	if (body.surface !== undefined) patch.surface = String(body.surface);
	if (body.risk_area !== undefined) patch.risk_area = String(body.risk_area);
	if (body.vector !== undefined) patch.vector = String(body.vector);
	if (body.actor !== undefined) patch.actor = String(body.actor);
	if (body.state !== undefined) {
		if (!VALID_FRONTIER_STATES.has(body.state as FrontierState)) {
			return c.json({ error: "Invalid state" }, 400);
		}
		patch.state = body.state as FrontierState;
	}
	if (body.linked_node_id !== undefined) patch.linked_node_id = body.linked_node_id;
	if (body.notes !== undefined) patch.notes = String(body.notes);
	const cell = updateFrontierCell(existing.id, patch);
	const graph = broadcastOpsGraph(ws.id);
	return c.json({ ok: true, cell, graph });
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
	const format = (c.req.query("format") || "markdown").toLowerCase();
	if (format !== "markdown" && format !== "md") {
		return c.json({ error: "Unsupported export format. Allowed: markdown" }, 400);
	}
	try {
		const content = runtime.exportSessionMarkdown(id);
		const baseName =
			String(row.title || "session")
				.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, 80) || `session-${row.id}`;
		return c.json({ filename: `${baseName}.md`, content });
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

function serveIndexHtml(c: Context, indexPath: string) {
	const token = getLocalAuthToken();
	const rawHtml = fs.readFileSync(indexPath, "utf8");
	const html = injectAuthMetaIntoHtml(rawHtml, token);
	c.header("Set-Cookie", buildSessionCookie(token));
	c.header("Cache-Control", "no-store");
	return c.html(html);
}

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
		if (ext === ".html") {
			return serveIndexHtml(c, candidate);
		}
		const mime = MIME_TYPES[ext] || "application/octet-stream";
		return c.body(fs.readFileSync(candidate), 200, { "Content-Type": mime });
	}

	const indexFile = path.join(distRoot, "index.html");
	if (fs.existsSync(indexFile)) {
		return serveIndexHtml(c, indexFile);
	}
	return c.text("Not Found", 404);
});

// ── Entry-point guard ──
// `node --import tsx/esm --test` (or any other module) may import this file;
// only bind the HTTP port when this file is the executed entry point
// (`npm run dev:server` / `npm start` / `node dist/server/index.js`).
// Tests import `app` and drive `app.request()` without opening a socket.
function isDirectExecution(): boolean {
	const entry = process.argv[1];
	if (!entry) return false;
	try {
		const resolvedEntry = path.resolve(entry);
		const selfPath = fileURLToPath(import.meta.url);
		return process.platform === "win32"
			? resolvedEntry.toLowerCase() === selfPath.toLowerCase()
			: resolvedEntry === selfPath;
	} catch {
		return false;
	}
}

if (isDirectExecution()) {
	setSecurityTokenEnforcement(true);
	const recovered = recoverZombieRuns();
	if (
		recovered.subagents > 0 ||
		recovered.workflows > 0 ||
		recovered.deferredTasks > 0 ||
		recovered.nodes > 0
	) {
		console.log(
			`[workbench] recovered zombie runs on startup: subagents=${recovered.subagents}, workflows=${recovered.workflows}, deferred=${recovered.deferredTasks}, nodes=${recovered.nodes}`,
		);
	}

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

	let shuttingDown = false;
	const gracefulShutdown = async (signal: string) => {
		if (shuttingDown) return;
		shuttingDown = true;
		console.log(`[workbench] received ${signal}, shutting down gracefully...`);

		const forceExitTimer = setTimeout(() => {
			console.error("[workbench] graceful shutdown timed out; forcing exit.");
			process.exit(0);
		}, 8000);
		forceExitTimer.unref();

		try {
			for (const client of wss.clients) {
				try {
					client.close(1001, "Server shutting down");
				} catch {
					/* ignore */
				}
			}
		} catch {
			/* ignore */
		}

		await new Promise<void>((resolve) => {
			try {
				server.close(() => resolve());
			} catch {
				resolve();
			}
		});

		try {
			await runtime.shutdown();
		} catch (err) {
			console.error("[workbench] runtime shutdown error:", err instanceof Error ? err.message : String(err));
		}

		closeDatabase();
		clearTimeout(forceExitTimer);
		process.exit(0);
	};

	process.once("SIGINT", () => {
		void gracefulShutdown("SIGINT");
	});
	process.once("SIGTERM", () => {
		void gracefulShutdown("SIGTERM");
	});
}

// Exported for tests: route integration tests drive `app.request()` without
// binding a port, and can stop the deferred coordinator to release timers.
export { app, runtime, getLocalAuthToken, setSecurityTokenEnforcement };
