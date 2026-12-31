import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Hono } from "hono";
import { rollbackCheckpoint } from "../checkpoint-store.js";
import {
	type ApprovalMode,
	type ExecBackendType,
	type MemoryKind,
	deleteMemoryItem,
	getWorkspaceById,
	insertMemoryItem,
	listAuditLogsByWorkspace,
	listCheckpointsByWorkspace,
	listMemoryItems,
	listSessionsByWorkspace,
	listWorkspaces,
} from "../db.js";
import { type ExecBackendConfig, validateExecBackendUpdate } from "../execution-backend.js";
import {
	createWorkspace,
	listTargetSourceFiles,
	listWorkspaceFiles,
	patchWorkspace,
	readTargetSourceFile,
	readWorkspaceFile,
	removeWorkspace,
	searchTargetSource,
	writeWorkspaceFile,
} from "../workspace-manager.js";
import type { RouteContext } from "./context.js";

export function registerWorkspaceRoutes(app: Hono, ctx: RouteContext): void {
	const { runtime } = ctx;

	app.get("/api/workspaces/sessions", (c) => {
		const workspaces = listWorkspaces();
		const sessionsByWorkspace: Record<string, ReturnType<typeof listSessionsByWorkspace>> = {};
		for (const ws of workspaces) {
			sessionsByWorkspace[ws.id] = listSessionsByWorkspace(ws.id);
		}
		return c.json({ sessionsByWorkspace });
	});

	app.get("/api/fs/browse", async (c) => {
		const homePath = os.homedir();
		const requested = (c.req.query("path") || "").trim();
		let targetDir = requested ? path.resolve(requested) : homePath;
		let warning: string | null = null;

		if (requested && !fs.existsSync(targetDir)) {
			return c.json({ error: `目录不存在：${targetDir}` }, 404);
		}
		if (!fs.existsSync(targetDir)) {
			targetDir = homePath;
		}
		try {
			if (!fs.statSync(targetDir).isDirectory()) {
				targetDir = path.dirname(targetDir);
			}
		} catch {
			targetDir = homePath;
			warning = "无法访问目标目录，已回退到主目录";
		}

		const parent = path.dirname(targetDir);
		const parentPath = parent && parent !== targetDir ? parent : null;

		// Detect available drives on Windows so users can jump between C:, D:, F:, G: in 1 click.
		const drives: string[] = [];
		if (process.platform === "win32") {
			for (let code = 65; code <= 90; code++) {
				const driveRoot = `${String.fromCharCode(code)}:\\`;
				try {
					if (fs.existsSync(driveRoot)) drives.push(driveRoot);
				} catch {
					/* ignore inaccessible drive */
				}
			}
		}

		// Curated quick-jump shortcuts (Home / Desktop / Downloads / Documents + existing workspace parent roots).
		const quickPaths: Array<{ label: string; path: string }> = [];
		const seenQuick = new Set<string>();
		const pushQuick = (label: string, candidate: string) => {
			if (!candidate) return;
			const resolved = path.resolve(candidate);
			const key = resolved.toLowerCase();
			if (seenQuick.has(key)) return;
			try {
				if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
					seenQuick.add(key);
					quickPaths.push({ label, path: resolved });
				}
			} catch {
				/* ignore */
			}
		};
		pushQuick("主目录", homePath);
		pushQuick("桌面", path.join(homePath, "Desktop"));
		pushQuick("下载", path.join(homePath, "Downloads"));
		pushQuick("文档", path.join(homePath, "Documents"));
		for (const ws of listWorkspaces()) {
			const wsParent = path.dirname(ws.root_dir);
			if (wsParent && wsParent !== ws.root_dir) {
				const base = path.basename(wsParent) || wsParent;
				pushQuick(base, wsParent);
			}
			if (quickPaths.length >= 8) break;
		}

		const entries: Array<{ name: string; path: string; hasSecdeck: boolean; hasGit: boolean }> = [];
		try {
			const rawEntries = fs.readdirSync(targetDir, { withFileTypes: true });
			for (const entry of rawEntries) {
				if (!entry.isDirectory()) continue;
				if (
					entry.name.startsWith(".") ||
					entry.name === "node_modules" ||
					entry.name === "$RECYCLE.BIN" ||
					entry.name === "System Volume Information"
				) {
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

		const preferredExec = await runtime.executionBackend
			.resolvePreferredDefaultExecBackend()
			.catch(() => ({ backend: "host" as ExecBackendType }));

		return c.json({
			currentPath: targetDir,
			parentPath,
			homePath,
			drives,
			quickPaths,
			warning,
			defaultExecBackend: preferredExec.backend,
			entries,
		});
	});

	app.post("/api/fs/mkdir", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as { parentPath?: string; name?: string };
		const parentPath = (body.parentPath || "").trim();
		const name = (body.name || "").trim();
		if (!parentPath || !name) {
			return c.json({ error: "parentPath 和文件夹名称不能为空" }, 400);
		}
		if (/[\\/:*?"<>|]/.test(name) || name === "." || name === "..") {
			return c.json({ error: "文件夹名称包含非法字符" }, 400);
		}
		const resolvedParent = path.resolve(parentPath);
		if (!fs.existsSync(resolvedParent) || !fs.statSync(resolvedParent).isDirectory()) {
			return c.json({ error: "父目录不存在" }, 404);
		}
		const target = path.join(resolvedParent, name);
		try {
			fs.mkdirSync(target, { recursive: true });
			return c.json({ ok: true, path: target, name }, 201);
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : "创建目录失败" }, 500);
		}
	});

	app.post("/api/fs/pick-native", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as { initialPath?: string };
		const initialPath = (body.initialPath || "").trim();

		const runPicker = (cmd: string, args: string[], timeoutMs = 120_000): Promise<string | null> =>
			new Promise((resolve, reject) => {
				execFile(cmd, args, { timeout: timeoutMs, windowsHide: false, maxBuffer: 256 * 1024 }, (err, stdout) => {
					if (err) {
						reject(err);
						return;
					}
					const picked = String(stdout || "").trim();
					resolve(picked || null);
				});
			});

		try {
			if (process.platform === "win32") {
				const safeInit = initialPath && fs.existsSync(initialPath) ? path.resolve(initialPath) : "";
				const psScript = [
					"Add-Type -AssemblyName System.Windows.Forms",
					"$d = New-Object System.Windows.Forms.FolderBrowserDialog",
					"$d.Description = '选择 SecDeck 工作区文件夹'",
					"$d.UseDescriptionForTitle = $true",
					"$d.ShowNewFolderButton = $true",
					safeInit ? `$d.SelectedPath = '${safeInit.replace(/'/g, "''")}'` : "",
					"$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }",
					"$owner.Show(); $owner.Activate()",
					"$res = $d.ShowDialog($owner)",
					"$owner.Dispose()",
					"if ($res -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output $d.SelectedPath }",
				]
					.filter(Boolean)
					.join("; ");
				const picked = await runPicker("powershell.exe", ["-NoProfile", "-STA", "-Command", psScript]);
				return c.json({ supported: true, cancelled: !picked, path: picked });
			}
			if (process.platform === "darwin") {
				const picked = await runPicker("osascript", [
					"-e",
					'POSIX path of (choose folder with prompt "选择 SecDeck 工作区文件夹")',
				]);
				return c.json({ supported: true, cancelled: !picked, path: picked });
			}
			// Linux desktop fallback (zenity)
			const picked = await runPicker("zenity", ["--file-selection", "--directory", "--title=选择 SecDeck 工作区文件夹"]);
			return c.json({ supported: true, cancelled: !picked, path: picked });
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			return c.json({ supported: false, cancelled: true, path: null, error: msg });
		}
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
			let resolvedBackend = body.exec_backend;
			let resolvedConfigJson: string | undefined;
			if (!resolvedBackend) {
				const preferred = await runtime.executionBackend
					.resolvePreferredDefaultExecBackend()
					.catch(() => ({ backend: "host" as ExecBackendType, wslDistro: undefined }));
				resolvedBackend = preferred.backend;
				if (preferred.backend === "wsl" && preferred.wslDistro) {
					resolvedConfigJson = JSON.stringify({ wslDistro: preferred.wslDistro });
				}
			}
			const ws = createWorkspace({
				name: body.name,
				slug: body.slug,
				description: body.description,
				root_dir: body.root_dir,
				target_source_dir: body.target_source_dir,
				approval_mode: body.approval_mode,
				exec_backend: resolvedBackend,
				exec_config_json: resolvedConfigJson,
				default_provider: body.default_provider,
				default_model: body.default_model,
				default_thinking: body.default_thinking,
			});
			const initialSession = runtime.createSessionRecord(ws, "新会话", body.role_profile || "worker");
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
		runtime.eventBus.clearWorkspace(id);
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

	// ── Workspace Files & Read-Only Target Source ──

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

	// ── Audit, Checkpoints & Memory ──

	app.get("/api/workspaces/:id/audit", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const limit = Math.min(Number(c.req.query("limit") || 100), 300);
		return c.json({ logs: listAuditLogsByWorkspace(ws.id, limit) });
	});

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
}
