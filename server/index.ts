import { ignoreExpectedError } from "./ignore-expected-error.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { type Context, Hono } from "hono";
import { CLIENT_DIST_DIR, HOST, PORT } from "./config.js";
import {
	closeDatabase,
	listSessionsByWorkspace,
	listWorkspaces,
	recoverZombieRuns,
} from "./db.js";
import {
	buildSessionCookie,
	createSecurityGuardMiddleware,
	getDefaultLocalAuthToken,
	injectAuthMetaIntoHtml,
} from "./http-security.js";
import { registerArsenalRoutes } from "./routes/arsenal-routes.js";
import type { RouteContext } from "./routes/context.js";
import { registerFoxProfileRoutes } from "./routes/foxprofile-routes.js";
import { registerOpsRoutes } from "./routes/ops-routes.js";
import { registerProviderRoutes } from "./routes/providers-routes.js";
import { registerRuntimeRoutes } from "./routes/runtime-routes.js";
import { registerWorkspaceRoutes } from "./routes/workspaces-routes.js";
import { registerWebSocketRoutes } from "./routes/ws-routes.js";
import { SessionRuntimeManager } from "./session-runtime.js";
import { ensureDefaultWorkspace } from "./workspace-manager.js";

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

// ── Domain Route Modules ──

const routeCtx: RouteContext = {
	runtime,
	getLocalAuthToken,
};

registerProviderRoutes(app, routeCtx);
registerWorkspaceRoutes(app, routeCtx);
registerArsenalRoutes(app, routeCtx);
registerOpsRoutes(app, routeCtx);
registerRuntimeRoutes(app, routeCtx);
registerFoxProfileRoutes(app, routeCtx);
registerWebSocketRoutes(app, routeCtx, upgradeWebSocket);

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

// ── Entry-point guard & Graceful Shutdown ──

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

	const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
		console.log(`[workbench] listening on http://${HOST}:${info.port}`);
		const firstWs = listWorkspaces()[0];
		if (firstWs) {
			runtime.kbManager.ensureDefaultSources(firstWs.id);
			runtime
				.warmupSkills(firstWs.id)
				.then((n) => console.log(`[workbench] skills cache warmed (${n} skills)`))
				.catch(() => {});
		}
	});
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
				} catch (err) {
					ignoreExpectedError("index: closing websocket clients during shutdown", err);
				}
			}
		} catch (err) {
			ignoreExpectedError("index: closing websocket server during shutdown", err);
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

export { app, runtime, injectWebSocket, wss, getLocalAuthToken, setSecurityTokenEnforcement };
