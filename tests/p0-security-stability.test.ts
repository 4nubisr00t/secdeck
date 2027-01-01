// P0 Security & Stability Hardening tests:
// - Host allowlist (DNS Rebinding defense)
// - Origin & Sec-Fetch-Site allowlist (CSWSH / CSRF defense)
// - Per-boot local session token (Header / HttpOnly SameSite=Strict Cookie / Query)
// - Live HTTP/WS upgrade rejection on unauthorized Origin or missing token
// - SQLite PRAGMA busy_timeout / WAL & transactional zombie-run recovery
// - Runtime graceful shutdown
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-p0-sec-test-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const arsenalDir = path.join(tmpRoot, "arsenal");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(piDir, { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "skills"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "kb"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "packs"), { recursive: true });

process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.HOST = "127.0.0.1";
process.env.PORT = "0";

const securityMod = await import("../server/http-security.ts");
const dbMod = await import("../server/db.ts");
const indexMod = await import("../server/index.ts");

const { app, runtime, getLocalAuthToken, setSecurityTokenEnforcement } = indexMod;

after(async () => {
	setSecurityTokenEnforcement(false);
	await runtime.shutdown();
	dbMod.closeDatabase();
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* ignore cleanup race on Windows */
	}
});

// ── 1. Unit tests for http-security helpers ──

test("http-security helpers: Host & Origin validation, cookies, HTML meta injection", () => {
	assert.equal(securityMod.isAllowedHostHeader("127.0.0.1:4100", "127.0.0.1"), true);
	assert.equal(securityMod.isAllowedHostHeader("localhost:5173", "127.0.0.1"), true);
	assert.equal(securityMod.isAllowedHostHeader("[::1]:4100", "127.0.0.1"), true);
	assert.equal(securityMod.isAllowedHostHeader("evil.attacker:4100", "127.0.0.1"), false);
	assert.equal(securityMod.isAllowedHostHeader("127.0.0.1.evil.com:4100", "127.0.0.1"), false);
	assert.equal(securityMod.isAllowedHostHeader("127.0.0.1@evil.com", "127.0.0.1"), false);

	assert.equal(securityMod.isAllowedOriginHeader(undefined, "127.0.0.1"), true);
	assert.equal(securityMod.isAllowedOriginHeader("http://127.0.0.1:4100", "127.0.0.1"), true);
	assert.equal(securityMod.isAllowedOriginHeader("http://localhost:5173", "127.0.0.1"), true);
	assert.equal(securityMod.isAllowedOriginHeader("http://[::1]:4100", "127.0.0.1"), true);
	assert.equal(securityMod.isAllowedOriginHeader("https://evil.attacker", "127.0.0.1"), false);
	assert.equal(securityMod.isAllowedOriginHeader("null", "127.0.0.1"), false);
	assert.equal(securityMod.isAllowedOriginHeader("file:///etc/passwd", "127.0.0.1"), false);

	assert.equal(securityMod.parseCookieValue("foo=bar; secdeck_token=abc123; z=1", "secdeck_token"), "abc123");
	assert.equal(securityMod.parseCookieValue("foo=bar", "secdeck_token"), null);
	assert.equal(securityMod.constantTimeEqual("secret-token", "secret-token"), true);
	assert.equal(securityMod.constantTimeEqual("secret-token", "secret-tokeN"), false);

	const html = "<!doctype html><html><head><title>SecDeck</title></head><body></body></html>";
	const injected = securityMod.injectAuthMetaIntoHtml(html, "tok_12345");
	assert.ok(injected.includes('<meta name="secdeck-token" content="tok_12345">'));
	assert.ok(injected.indexOf('meta name="secdeck-token"') < injected.indexOf("</head>"));
});

// ── 2. Route-level Host / Origin / Sec-Fetch-Site guards ──

test("route security: rejects DNS rebinding Host, cross-site Sec-Fetch-Site, and foreign Origin", async () => {
	// Valid loopback request carries defensive response headers
	const okRes = await app.request("/api/health", {
		headers: { Host: "127.0.0.1:4100" },
	});
	assert.equal(okRes.status, 200);
	assert.equal(okRes.headers.get("x-content-type-options"), "nosniff");
	assert.equal(okRes.headers.get("x-frame-options"), "DENY");
	assert.equal(okRes.headers.get("referrer-policy"), "no-referrer");

	// DNS Rebinding attempt via forged Host header
	const badHost = await app.request("/api/health", {
		headers: { Host: "rebind.evil.attacker:4100" },
	});
	assert.equal(badHost.status, 403);
	const badHostJson = (await badHost.json()) as { code?: string };
	assert.equal(badHostJson.code, "HOST_NOT_ALLOWED");

	// Cross-site Fetch Metadata
	const crossSite = await app.request("/api/health", {
		headers: { Host: "127.0.0.1:4100", "Sec-Fetch-Site": "cross-site" },
	});
	assert.equal(crossSite.status, 403);
	const crossSiteJson = (await crossSite.json()) as { code?: string };
	assert.equal(crossSiteJson.code, "CROSS_SITE_BLOCKED");

	// Foreign Origin CSWSH attempt on /ws/terminal
	const badOriginWs = await app.request("/ws/terminal?workspaceId=ws_1", {
		headers: { Host: "127.0.0.1:4100", Origin: "https://evil.attacker" },
	});
	assert.equal(badOriginWs.status, 403);
	const badOriginJson = (await badOriginWs.json()) as { code?: string };
	assert.equal(badOriginJson.code, "ORIGIN_NOT_ALLOWED");

	// Opaque Origin: null
	const nullOrigin = await app.request("/api/auth/bootstrap", {
		headers: { Host: "127.0.0.1:4100", Origin: "null" },
	});
	assert.equal(nullOrigin.status, 403);
});

// ── 3. Local session token enforcement (Header / Cookie / Query / Bootstrap) ──

test("token guard: enforces token on /api/* and /ws*, accepts header/cookie/query, bootstraps SameSite=Strict cookie", async () => {
	setSecurityTokenEnforcement(true);
	try {
		const expectedToken = getLocalAuthToken();
		assert.ok(expectedToken.length >= 32);

		// /api/health remains accessible without token
		const healthRes = await app.request("/api/health", {
			headers: { Host: "127.0.0.1:4100" },
		});
		assert.equal(healthRes.status, 200);

		// /api/auth/bootstrap returns token + HttpOnly SameSite=Strict cookie
		const bootRes = await app.request("/api/auth/bootstrap", {
			headers: { Host: "127.0.0.1:4100", Origin: "http://127.0.0.1:5173" },
		});
		assert.equal(bootRes.status, 200);
		assert.equal(bootRes.headers.get("cache-control"), "no-store");
		const setCookie = bootRes.headers.get("set-cookie") || "";
		assert.ok(setCookie.includes("secdeck_token="));
		assert.ok(setCookie.includes("HttpOnly"));
		assert.ok(setCookie.includes("SameSite=Strict"));
		const bootJson = (await bootRes.json()) as { token?: string };
		assert.equal(bootJson.token, expectedToken);

		// Missing token blocked on /api/* and /ws*
		const unauthApi = await app.request("/api/workspaces", {
			headers: { Host: "127.0.0.1:4100" },
		});
		assert.equal(unauthApi.status, 403);
		assert.equal(((await unauthApi.json()) as { code?: string }).code, "AUTH_TOKEN_REQUIRED");

		const unauthApiKey = await app.request("/api/providers/deepseek/api-key", {
			headers: { Host: "127.0.0.1:4100" },
		});
		assert.equal(unauthApiKey.status, 403);

		const unauthWs = await app.request("/ws/terminal?workspaceId=default", {
			headers: { Host: "127.0.0.1:4100", Origin: "http://127.0.0.1:4100" },
		});
		assert.equal(unauthWs.status, 403);

		// Wrong token rejected
		const wrongTok = await app.request("/api/workspaces", {
			headers: { Host: "127.0.0.1:4100", "X-SecDeck-Token": "wrong-token-value" },
		});
		assert.equal(wrongTok.status, 403);

		// Valid token via X-SecDeck-Token header
		const byHeader = await app.request("/api/workspaces", {
			headers: { Host: "127.0.0.1:4100", "X-SecDeck-Token": expectedToken },
		});
		assert.equal(byHeader.status, 200);

		// Valid token via HttpOnly cookie
		const byCookie = await app.request("/api/workspaces", {
			headers: { Host: "127.0.0.1:4100", Cookie: `secdeck_token=${expectedToken}` },
		});
		assert.equal(byCookie.status, 200);

		// Valid token via query param
		const byQuery = await app.request(`/api/workspaces?token=${encodeURIComponent(expectedToken)}`, {
			headers: { Host: "127.0.0.1:4100" },
		});
		assert.equal(byQuery.status, 200);
	} finally {
		setSecurityTokenEnforcement(false);
	}
});

// ── 4. Live HTTP Upgrade rejection (CSWSH proof on real TCP socket) ──

test("live WS upgrade: rejects foreign Origin and missing token with HTTP 403 before handshake", async () => {
	setSecurityTokenEnforcement(true);
	const { injectWebSocket } = createNodeWebSocket({ app });
	let server: ReturnType<typeof serve> | null = null;
	try {
		const port = await new Promise<number>((resolve) => {
			server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
				resolve(info.port);
			});
			injectWebSocket(server);
		});

		const rawUpgradeStatus = (reqPath: string, headers: Record<string, string>) =>
			new Promise<number>((resolve, reject) => {
				const req = http.request({
					host: "127.0.0.1",
					port,
					path: reqPath,
					method: "GET",
					agent: false,
					headers: {
						Connection: "Upgrade",
						Upgrade: "websocket",
						"Sec-WebSocket-Version": "13",
						"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
						...headers,
					},
				});
				req.on("response", (res) => {
					res.resume();
					resolve(res.statusCode || 0);
				});
				req.on("upgrade", (_res, socket) => {
					socket.destroy();
					resolve(101);
				});
				req.on("error", reject);
				req.end();
			});

		const foreignOriginStatus = await rawUpgradeStatus(
			`/ws/terminal?workspaceId=ws_1&token=${encodeURIComponent(getLocalAuthToken())}`,
			{ Origin: "https://evil.attacker" },
		);
		assert.equal(foreignOriginStatus, 403);

		const missingTokenStatus = await rawUpgradeStatus("/ws/terminal?workspaceId=ws_1", {
			Origin: `http://127.0.0.1:${port}`,
		});
		assert.equal(missingTokenStatus, 403);
	} finally {
		setSecurityTokenEnforcement(false);
		if (server) {
			const s = server as http.Server;
			s.closeAllConnections?.();
			await new Promise<void>((resolve) => s.close(() => resolve()));
		}
	}
});

// ── 5. SQLite PRAGMA busy_timeout & transactional zombie-run recovery ──

test("SQLite hardening: busy_timeout >= 5000, WAL enabled, and recoverZombieRuns marks stale running rows", () => {
	const busyRow = dbMod.db.prepare("PRAGMA busy_timeout").get() as Record<string, unknown>;
	const busyVal = Number(Object.values(busyRow)[0] ?? 0);
	assert.ok(busyVal >= 5000, `expected busy_timeout >= 5000, got ${busyVal}`);

	const journalRow = dbMod.db.prepare("PRAGMA journal_mode").get() as Record<string, unknown>;
	const journalVal = String(Object.values(journalRow)[0] ?? "").toLowerCase();
	assert.equal(journalVal, "wal");

	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws, "default workspace must exist");
	const session = dbMod.listSessionsByWorkspace(ws.id)[0];
	assert.ok(session, "default session must exist");

	const subRun = dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: session.id,
		role: "recon",
		task: "simulated interrupted scan",
		spawn_mode: "deep_dive",
	});
	const branchNode = dbMod.upsertOpsNode({
		id: "node_zombie_test_1",
		workspace_id: ws.id,
		node_type: "hypothesis",
		subtype: "recon",
		label: "Zombie Node",
		status: "in_progress",
		summary: "running before crash",
		subagent_run_id: subRun.id,
	});
	dbMod.updateSubagentRun(subRun.id, { branch_node_id: branchNode.id });

	// Workflow CRUD exports were retired after M1; simulate a legacy running row directly.
	const wfRunId = "wf_zombie_test_1";
	dbMod.db
		.prepare(
			"INSERT INTO workflow_runs (id, workspace_id, session_id, name, status, steps_json, current_step, started_at) VALUES (?, ?, ?, ?, 'running', ?, 0, ?)",
		)
		.run(wfRunId, ws.id, session.id, "Zombie Workflow", JSON.stringify([{ id: "s1", role: "recon", status: "running" }]), Date.now());

	const defTask = dbMod.insertDeferredTask({
		workspace_id: ws.id,
		parent_session_id: session.id,
		kind: "subagent",
		label: "Zombie Deferred",
		trigger_parent_turn: true,
	});

	const summary = dbMod.recoverZombieRuns();
	assert.equal(summary.subagents, 1);
	assert.equal(summary.workflows, 1);
	assert.equal(summary.deferredTasks, 1);
	assert.ok(summary.nodes >= 1);

	const recoveredSub = dbMod.getSubagentRunById(subRun.id);
	assert.equal(recoveredSub?.status, "interrupted");
	assert.match(recoveredSub?.error || "", /restart/i);
	assert.ok(typeof recoveredSub?.ended_at === "number");

	const recoveredWf = dbMod.db
		.prepare("SELECT status, ended_at FROM workflow_runs WHERE id = ?")
		.get(wfRunId) as { status?: string; ended_at?: number } | undefined;
	assert.equal(recoveredWf?.status, "interrupted");
	assert.ok(typeof recoveredWf?.ended_at === "number");
	assert.equal((dbMod as Record<string, unknown>).insertWorkflowRun, undefined, "workflow_runs CRUD exports must be removed");

	const recoveredNode = dbMod.getOpsNodeById(branchNode.id);
	assert.equal(recoveredNode?.status, "failed");

	const recoveredDef = dbMod.listDeferredTasksBySession(session.id).find((t) => t.id === defTask.id);
	assert.equal(recoveredDef?.status, "interrupted");
	assert.equal(recoveredDef?.delivered, 1);

	// Idempotent second call
	const second = dbMod.recoverZombieRuns();
	assert.deepEqual(second, { subagents: 0, workflows: 0, deferredTasks: 0, nodes: 0 });
});
