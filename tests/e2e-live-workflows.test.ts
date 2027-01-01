// Real end-to-end live server + WebSocket integration tests:
// 1. Distinct auto-named sessions & isolated switching snapshots
// 2. Live WebSocket thinking_level changes persisted in SQLite & restored on reconnect
// 3. Live human-verdict API write emitting ops_graph_delta over WS + per-session graph isolation
import assert from "node:assert/strict";
import * as fs from "node:fs";
import type * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { serve } from "@hono/node-server";
import WebSocket from "ws";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-e2e-live-"));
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

const dbMod = await import("../server/db.ts");
const indexMod = await import("../server/index.ts");
const { app, runtime, injectWebSocket, wss, getLocalAuthToken } = indexMod;

let server: http.Server | null = null;
let port = 0;

async function ensureServerStarted(): Promise<number> {
	if (server && port > 0) return port;
	await new Promise<void>((resolve) => {
		const srv = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, (info) => {
			port = info.port;
			resolve();
		});
		server = srv as unknown as http.Server;
		injectWebSocket(srv);
	});
	return port;
}

function waitForWsMessage(
	ws: WebSocket,
	predicate: (msg: Record<string, unknown>) => boolean,
	timeoutMs = 5000,
): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			ws.off("message", onMsg);
			reject(new Error("Timed out waiting for matching WS message"));
		}, timeoutMs);
		const onMsg = (raw: WebSocket.RawData) => {
			try {
				const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
				if (predicate(parsed)) {
					clearTimeout(timer);
					ws.off("message", onMsg);
					resolve(parsed);
				}
			} catch {
				/* ignore malformed */
			}
		};
		ws.on("message", onMsg);
	});
}

function connectSessionWs(
	livePort: number,
	sessionId: string,
	token: string,
): Promise<{ ws: WebSocket; snapshot: Record<string, unknown> }> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(
			`ws://127.0.0.1:${livePort}/ws?sessionId=${encodeURIComponent(sessionId)}&token=${encodeURIComponent(token)}`,
			{ headers: { Origin: `http://127.0.0.1:${livePort}` } },
		);
		const timer = setTimeout(() => {
			ws.terminate();
			reject(new Error("Timed out waiting for session_snapshot"));
		}, 6000);
		ws.on("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
		ws.on("message", (raw) => {
			try {
				const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
				if (parsed.type === "session_snapshot") {
					clearTimeout(timer);
					resolve({ ws, snapshot: parsed });
				}
			} catch {
				/* ignore */
			}
		});
	});
}

after(async () => {
	try {
		for (const client of wss.clients) {
			client.terminate();
		}
	} catch {
		/* ignore */
	}
	if (server) {
		server.closeAllConnections?.();
		await new Promise<void>((r) => server?.close(() => r()));
		server = null;
	}
	await runtime.shutdown();
	dbMod.closeDatabase();
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* ignore Windows temp cleanup race */
	}
});

test("E2E live: distinct auto-named sessions, thinking persistence across WS reconnect, and live ops_graph_delta", async () => {
	const livePort = await ensureServerStarted();
	const token = getLocalAuthToken();
	const baseUrl = `http://127.0.0.1:${livePort}`;
	const headers = {
		"Content-Type": "application/json",
		"X-SecDeck-Token": token,
	};

	// 1. Create a real workspace
	const wsCreateRes = await fetch(`${baseUrl}/api/workspaces`, {
		method: "POST",
		headers,
		body: JSON.stringify({ name: "Live-E2E-Target", exec_backend: "host" }),
	});
	assert.ok(wsCreateRes.status === 200 || wsCreateRes.status === 201, `Unexpected status ${wsCreateRes.status}`);
	const wsPayload = (await wsCreateRes.json()) as {
		workspace: { id: string; name: string };
		initialSession: { id: string; title: string };
	};
	const wsId = wsPayload.workspace.id;
	const ses1 = wsPayload.initialSession;

	// 2. Create two additional unnamed sessions -> verify distinct auto-generated titles
	const s2Res = await fetch(`${baseUrl}/api/workspaces/${wsId}/sessions`, {
		method: "POST",
		headers,
		body: JSON.stringify({ roleProfile: "general" }),
	});
	assert.ok(s2Res.status === 200 || s2Res.status === 201, `Unexpected status ${s2Res.status}`);
	const ses2 = ((await s2Res.json()) as { session: { id: string; title: string } }).session;

	const s3Res = await fetch(`${baseUrl}/api/workspaces/${wsId}/sessions`, {
		method: "POST",
		headers,
		body: JSON.stringify({ roleProfile: "general" }),
	});
	assert.ok(s3Res.status === 200 || s3Res.status === 201, `Unexpected status ${s3Res.status}`);
	const ses3 = ((await s3Res.json()) as { session: { id: string; title: string } }).session;

	assert.notEqual(ses2.id, ses3.id);
	assert.notEqual(ses2.title, ses3.title, "Unnamed sessions must get distinct auto-titles");
	assert.match(ses2.title, /会话 #/);
	assert.match(ses3.title, /会话 #/);

	// 3. Connect live WS to ses2, verify session_snapshot & thinking_level persistence
	const conn1 = await connectSessionWs(livePort, ses2.id, token);
	const state1 = conn1.snapshot.state as { thinkingLevel: string; messages: unknown[] };
	assert.equal(Array.isArray(state1.messages), true);
	assert.equal(state1.messages.length, 0);

	// Change thinking level to "high" -> verify live WS reply AND SQLite persistence
	const waitHigh = waitForWsMessage(conn1.ws, (m) => m.type === "thinking_level_changed");
	conn1.ws.send(JSON.stringify({ type: "set_thinking_level", level: "high" }));
	const highReply = await waitHigh;
	// Note: if default model is non-reasoning in isolated test env, Pi clamps to "off"; otherwise "high".
	const persistedLevel = String(highReply.level);
	const rowAfterHigh = dbMod.getSessionById(ses2.id);
	assert.equal(rowAfterHigh?.thinking_level, persistedLevel);

	// 4. Trigger live human verdict API write while WS is open -> verify live ops_graph_delta
	const liveNodeA = dbMod.upsertOpsNode({
		id: "e2e_live_asset_1",
		workspace_id: wsId,
		session_id: ses2.id,
		node_type: "asset",
		subtype: "host",
		label: "10.10.20.8:22",
		status: "covered",
	});
	dbMod.upsertOpsNode({
		id: "e2e_live_asset_2",
		workspace_id: wsId,
		session_id: ses2.id,
		node_type: "asset",
		subtype: "service",
		label: "8443/tcp https nginx 1.25.4",
		status: "covered",
	});
	const waitDelta = waitForWsMessage(
		conn1.ws,
		(m) =>
			(m.type === "ops_graph_delta" &&
				Array.isArray((m.patch as { upsertNodes?: unknown[] } | undefined)?.upsertNodes)) ||
			m.type === "ops_graph_updated",
	);
	const verdictRes = await fetch(`${baseUrl}/api/workspaces/${wsId}/ops/nodes/${liveNodeA.id}/verdict`, {
		method: "PATCH",
		headers,
		body: JSON.stringify({ verdict: "confirmed" }),
	});
	assert.equal(verdictRes.status, 200, "human verdict route must succeed");
	const verdictBody = (await verdictRes.json()) as { ok: boolean; node: { human_verdict: string } };
	assert.equal(verdictBody.ok, true);
	assert.equal(verdictBody.node.human_verdict, "confirmed");
	const deltaMsg = await waitDelta;
	assert.equal(deltaMsg.workspaceId, wsId);
	if (deltaMsg.type === "ops_graph_delta") {
		const upserted = (deltaMsg.patch as { upsertNodes?: Array<{ id: string }> }).upsertNodes ?? [];
		assert.ok(upserted.some((n) => n.id === liveNodeA.id));
	}

	// 4b. Verify per-session OpsGraph isolation vs workspace-wide aggregation
	const gSes2Res = await fetch(
		`${baseUrl}/api/workspaces/${wsId}/ops-graph?sessionId=${encodeURIComponent(ses2.id)}&scope=session`,
		{ headers },
	);
	const gSes2 = ((await gSes2Res.json()) as { graph: { nodes: Array<{ node_type: string }> } }).graph;
	assert.ok(gSes2.nodes.length >= 3, `Expected ses2 canvas to contain scope + 2 assets, got ${gSes2.nodes.length}`);

	const gSes3Res = await fetch(
		`${baseUrl}/api/workspaces/${wsId}/ops-graph?sessionId=${encodeURIComponent(ses3.id)}&scope=session`,
		{ headers },
	);
	const gSes3 = ((await gSes3Res.json()) as { graph: { nodes: Array<{ node_type: string }> } }).graph;
	assert.equal(gSes3.nodes.length, 1, "Brand-new ses3 session canvas must only contain its scope root node");
	assert.equal(gSes3.nodes[0].node_type, "scope");

	const gWsRes = await fetch(`${baseUrl}/api/workspaces/${wsId}/ops-graph?scope=workspace`, { headers });
	const gWs = ((await gWsRes.json()) as { graph: { nodes: Array<{ node_type: string }> } }).graph;
	assert.ok(gWs.nodes.length >= 3, "Workspace-wide graph must include ses2 nodes");

	conn1.ws.close();

	// 5. Reconnect fresh WS to ses2 -> verify persisted thinking level matches DB, and switching to ses1 works cleanly
	const conn2 = await connectSessionWs(livePort, ses2.id, token);
	assert.equal((conn2.snapshot.state as { thinkingLevel: string }).thinkingLevel, persistedLevel);
	conn2.ws.close();

	const conn3 = await connectSessionWs(livePort, ses1.id, token);
	assert.equal(Array.isArray((conn3.snapshot.state as { messages: unknown[] }).messages), true);
	conn3.ws.close();
});
