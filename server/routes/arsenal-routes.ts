import * as fs from "node:fs";
import * as path from "node:path";
import type { Hono } from "hono";
import { HOST, IDAPRO_MCP_PATH, PORT } from "../config.js";
import { isAllowedOriginHeader } from "../http-security.js";
import {
	type McpTransport,
	deleteMcpServerRow,
	getMcpServerById,
	getWorkspaceById,
	insertMcpServer,
	listWorkspaces,
	updateMcpServer,
} from "../db.js";
import { diagnoseServer } from "../mcp-diagnostics.js";
import {
	type RoleSkillMode,
	getEffectiveRoleProfile,
	getModelTierRouting,
	listRoleProfiles,
	saveModelTierRouting,
	saveRoleProfileOverride,
} from "../role-profiles.js";
import { PackBindError } from "../toolpack-manager.js";
import type { RouteContext } from "./context.js";

export function registerArsenalRoutes(app: Hono, ctx: RouteContext): void {
	const { runtime } = ctx;

	// ── Skills ──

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

	// ── MCP Servers, Probing & Diagnostics ──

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
			env?: Record<string, string>;
			url?: string;
			headers?: Record<string, string>;
			enabled?: boolean;
			is_global?: boolean;
		};
		if (!body.name?.trim()) return c.json({ error: "MCP server name is required" }, 400);
		const row = insertMcpServer({
			workspace_id: ws.id,
			name: body.name,
			transport: body.transport === "http" ? "http" : "stdio",
			command: body.command ?? null,
			args: Array.isArray(body.args) ? body.args : [],
			env: body.env && typeof body.env === "object" && !Array.isArray(body.env) ? body.env : {},
			url: body.url ?? null,
			headers: body.headers ?? {},
			enabled: body.enabled !== false,
			is_global: Boolean(body.is_global),
		});
		const state = await runtime.mcpManager.connectServer(row, ws.root_dir);
		if (row.is_global) {
			for (const other of listWorkspaces()) runtime.refreshWorkspaceSessions(other.id);
		}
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
			is_global?: boolean;
			name?: string;
			env?: Record<string, string>;
			headers?: Record<string, string>;
			disabled_tools?: string[];
		};
		const updated = updateMcpServer(id, {
			name: body.name,
			enabled: body.enabled !== undefined ? (body.enabled ? 1 : 0) : undefined,
			is_global: body.is_global !== undefined ? (body.is_global ? 1 : 0) : undefined,
			env_json:
				body.env && typeof body.env === "object" && !Array.isArray(body.env)
					? JSON.stringify(body.env)
					: undefined,
			headers_json:
				body.headers && typeof body.headers === "object" && !Array.isArray(body.headers)
					? JSON.stringify(body.headers)
					: undefined,
			disabled_tools_json: Array.isArray(body.disabled_tools)
				? JSON.stringify([...new Set(body.disabled_tools.map(String).filter(Boolean))])
				: undefined,
		})!;
		const state =
			body.enabled === undefined &&
			body.name === undefined &&
			body.headers === undefined &&
			body.env === undefined
				? (await runtime.mcpManager.ensureWorkspaceServers(ws.id, ws.root_dir)).find((s) => s.server.id === id) ||
					runtime.mcpManager.listWorkspaceServerStates(ws.id).find((s) => s.server.id === id)!
				: await runtime.mcpManager.connectServer(updated, ws.root_dir);
		if (body.is_global !== undefined || updated.is_global) {
			for (const other of listWorkspaces()) runtime.refreshWorkspaceSessions(other.id);
		} else {
			runtime.refreshWorkspaceSessions(ws.id);
		}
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
			: parsed) as Record<
			string,
			{
				command?: string;
				args?: string[];
				env?: Record<string, string>;
				url?: string;
				headers?: Record<string, string>;
				enabled?: boolean;
			}
		>;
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
				env: !isHttp && cfg.env && typeof cfg.env === "object" && !Array.isArray(cfg.env) ? cfg.env : {},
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

	app.post("/api/mcp/:id/reconnect", async (c) => {
		const existing = getMcpServerById(c.req.param("id"));
		if (!existing) return c.json({ error: "MCP server not found" }, 404);
		const ws = getWorkspaceById(existing.workspace_id);
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const state = await runtime.mcpManager.connectServer(existing, ws.root_dir);
		return c.json({ server: state });
	});

	app.post("/api/mcp/:id/oauth/start", async (c) => {
		const existing = getMcpServerById(c.req.param("id"));
		if (!existing) return c.json({ error: "MCP server not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as { origin?: string };
		let baseOrigin = "";
		if (body.origin && isAllowedOriginHeader(body.origin, HOST)) {
			baseOrigin = body.origin.trim().replace(/\/+$/, "");
		} else {
			const reqHost = c.req.header("host")?.trim() || `127.0.0.1:${PORT}`;
			baseOrigin = `http://${reqHost}`;
		}
		const redirectUri = `${baseOrigin}/api/mcp/oauth/callback`;
		try {
			const result = await runtime.mcpManager.startOAuthLogin(existing, redirectUri);
			return c.json(result);
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
	});

	app.get("/api/mcp/oauth/callback", async (c) => {
		const state = c.req.query("state") || "";
		const code = c.req.query("code") || "";
		const error = c.req.query("error") || "";
		const errorDescription = c.req.query("error_description") || "";
		console.log(
			`[mcp-oauth] callback hit: hasState=${Boolean(state)} hasCode=${Boolean(code)} error=${error || "none"}`,
		);

		const escapeHtml = (text: string) =>
			String(text || "")
				.replace(/&/g, "&amp;")
				.replace(/</g, "&lt;")
				.replace(/>/g, "&gt;")
				.replace(/"/g, "&quot;");

		try {
			const result = await runtime.mcpManager.completeOAuthCallback({
				state,
				code,
				error,
				errorDescription,
				resolveCwd: (wsId) => getWorkspaceById(wsId)?.root_dir || process.cwd(),
			});
			runtime.refreshWorkspaceSessions(result.workspaceId);
			const payload = JSON.stringify({
				type: "secdeck_mcp_oauth_complete",
				ok: true,
				serverId: result.serverId,
				workspaceId: result.workspaceId,
				serverName: result.serverName,
				connected: result.state.connected,
				toolCount: result.state.toolCount,
			}).replace(/</g, "\\u003c");
			const title = escapeHtml(result.serverName);
			const summary = result.state.connected
				? `已成功授权并连接，发现 ${result.state.toolCount} 个工具。此窗口即将自动关闭…`
				: `授权令牌已保存，但连接状态为：${escapeHtml(result.state.error || result.state.probeStatus)}`;
			return c.html(
				`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>SecDeck MCP OAuth</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b1020;color:#e6edf7;font-family:system-ui,-apple-system,sans-serif}.card{max-width:440px;padding:24px 28px;border-radius:14px;border:1px solid rgba(148,163,184,.25);background:#11192e;box-shadow:0 20px 50px rgba(0,0,0,.45)}h2{margin:0 0 8px;font-size:18px;color:#34d399}p{margin:0;line-height:1.6;color:#cbd5e1;font-size:14px}</style></head><body><div class="card"><h2>✓ ${title} OAuth 授权完成</h2><p>${summary}</p></div><script>try{if(window.opener){window.opener.postMessage(${payload},window.location.origin);}}catch(e){void 0}setTimeout(function(){window.close();},900);</script></body></html>`,
			);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			const payload = JSON.stringify({
				type: "secdeck_mcp_oauth_complete",
				ok: false,
				error: msg,
			}).replace(/</g, "\\u003c");
			return c.html(
				`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>SecDeck MCP OAuth 失败</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b1020;color:#e6edf7;font-family:system-ui,-apple-system,sans-serif}.card{max-width:460px;padding:24px 28px;border-radius:14px;border:1px solid rgba(248,113,113,.35);background:#11192e}h2{margin:0 0 8px;font-size:18px;color:#f87171}p{margin:0;line-height:1.6;color:#cbd5e1;font-size:14px;word-break:break-word}</style></head><body><div class="card"><h2>✗ MCP OAuth 授权失败</h2><p>${escapeHtml(msg)}</p></div><script>try{if(window.opener){window.opener.postMessage(${payload},window.location.origin);}}catch(e){void 0}</script></body></html>`,
				400,
			);
		}
	});

	app.post("/api/mcp/:id/oauth/disconnect", async (c) => {
		const id = c.req.param("id");
		const existing = getMcpServerById(id);
		if (!existing) return c.json({ error: "MCP server not found" }, 404);
		const state = await runtime.mcpManager.disconnectOAuth(id);
		runtime.refreshWorkspaceSessions(existing.workspace_id);
		return c.json({ server: state });
	});

	app.delete("/api/mcp/:id", async (c) => {
		const id = c.req.param("id");
		await runtime.mcpManager.disconnectServer(id);
		const ok = deleteMcpServerRow(id);
		return ok ? c.json({ ok: true }) : c.json({ error: "MCP server not found" }, 404);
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

	const buildEnrichedRoleProfiles = (workspaceId?: string) => {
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
	};

	app.get("/api/role-profiles", (c) => {
		const workspaceId = c.req.query("workspaceId") || undefined;
		const profiles = buildEnrichedRoleProfiles(workspaceId);
		return c.json({
			profiles,
			archetypes: profiles,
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
			criticModel?: string;
			reasoningFallbacks?: string[];
			fastFallbacks?: string[];
			criticFallbacks?: string[];
		};
		const modelRouting = saveModelTierRouting(body);
		return c.json({ modelRouting });
	});
}
