import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-mcp-resilience-"));
process.env.WORKBENCH_DATA_DIR = tempHome;
process.env.PI_CODING_AGENT_DIR = path.join(tempHome, "pi-agent");

const dbMod = await import("../server/db.js");
const mcpMod = await import("../server/mcp-manager.js");

after(() => {
	try {
		dbMod.closeDatabase();
	} catch {
		/* ignore */
	}
	try {
		fs.rmSync(tempHome, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
});

test("McpManager: deduplicates concurrent connect, serializes stdio calls, and auto-recovers from 'Connection closed'", async () => {
	dbMod.applySchemaMigrations();

	const wsDir = path.join(tempHome, "ws");
	fs.mkdirSync(wsDir, { recursive: true });
	const stateFile = path.join(tempHome, "fixture-state.json");
	const fixtureScript = path.join(tempHome, "flaky-stdio-mcp.mjs");

	// Fixture records spawn count & max in-flight call overlap, and simulates mcp-reva's
	// "Connection closed" zombie bridge on its first tool call after spawn #1.
	fs.writeFileSync(
		fixtureScript,
		`import fs from "node:fs";
import readline from "node:readline";

const stateFile = ${JSON.stringify(stateFile)};
function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); }
  catch { return { spawns: 0, activeCalls: 0, maxOverlap: 0, callLog: [] }; }
}
function writeState(s) { fs.writeFileSync(stateFile, JSON.stringify(s), "utf8"); }

const st0 = readState();
st0.spawns += 1;
const mySpawnId = st0.spawns;
writeState(st0);

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "flaky-ghidra", version: "1.0.0" } } });
    return;
  }
  if (msg.method === "notifications/initialized") return;
  if (msg.method === "tools/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [
      { name: "decompile", description: "Simulated decompiler", inputSchema: { type: "object", properties: { fn: { type: "string" }, triggerClose: { type: "boolean" } } } }
    ] } });
    return;
  }
  if (msg.method === "tools/call") {
    const args = msg.params?.arguments || {};
    const s = readState();
    s.activeCalls += 1;
    if (s.activeCalls > s.maxOverlap) s.maxOverlap = s.activeCalls;
    s.callLog.push({ spawn: mySpawnId, fn: args.fn, proxy: process.env.HTTP_PROXY || null, noProxy: process.env.NO_PROXY || "" });
    writeState(s);

    setTimeout(() => {
      const s2 = readState();
      s2.activeCalls = Math.max(0, s2.activeCalls - 1);
      writeState(s2);
      if (args.triggerClose && mySpawnId === 1) {
        send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "Connection closed" }], isError: true } });
        return;
      }
      send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "ok:spawn=" + mySpawnId + ":fn=" + (args.fn || "") }], isError: false } });
    }, 60);
  }
});
`,
		"utf8",
	);

	const ws = dbMod.insertWorkspace({
		id: "ws_mcp_resilience",
		name: "MCP Resilience WS",
		slug: "mcp-resilience-ws",
		description: "",
		root_dir: wsDir,
		target_source_dir: "",
		approval_mode: "supervised",
		exec_backend: "host",
		exec_config_json: "{}",
	});

	const prevProxy = process.env.HTTP_PROXY;
	process.env.HTTP_PROXY = "http://127.0.0.1:7890";

	dbMod.insertMcpServer({
		workspace_id: ws.id,
		name: "ghidra-reva-mcp",
		transport: "stdio",
		command: process.execPath,
		args: [fixtureScript],
		env: {},
		url: null,
		headers: {},
		enabled: true,
	});

	const mgr = new mcpMod.McpManager();
	try {
		// 1. Concurrent ensureWorkspaceServers must coalesce into a single spawn (no duplicate mcp-reva).
		const [toolsA, toolsB, toolsC] = await Promise.all([
			mgr.getWorkspaceMcpTools(ws.id, wsDir),
			mgr.getWorkspaceMcpTools(ws.id, wsDir),
			mgr.getWorkspaceMcpTools(ws.id, wsDir),
		]);
		assert.equal(toolsA.length, 1);
		assert.equal(toolsB.length, 1);
		assert.equal(toolsC.length, 1);

		const afterConnect = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
			spawns: number;
			maxOverlap: number;
			callLog: Array<{ spawn: number; fn: string; proxy: string | null; noProxy: string }>;
		};
		assert.equal(afterConnect.spawns, 1, "concurrent connects must spawn exactly 1 stdio process");

		// 2. Concurrent tool calls across sessions/turns must serialize (maxOverlap === 1) and strip HTTP_PROXY.
		const tool = toolsA[0] as unknown as {
			execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
		};
		const [r1, r2, r3] = await Promise.all([
			tool.execute("c1", { fn: "f1" }),
			tool.execute("c2", { fn: "f2" }),
			tool.execute("c3", { fn: "f3" }),
		]);
		assert.equal(r1.content[0].text, "ok:spawn=1:fn=f1");
		assert.equal(r2.content[0].text, "ok:spawn=1:fn=f2");
		assert.equal(r3.content[0].text, "ok:spawn=1:fn=f3");

		const afterParallel = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
			spawns: number;
			maxOverlap: number;
			callLog: Array<{ spawn: number; fn: string; proxy: string | null; noProxy: string }>;
		};
		assert.equal(afterParallel.maxOverlap, 1, "stdio tool calls must serialize cleanly without overlapping");
		assert.equal(afterParallel.callLog[0].proxy, null, "loopback stdio MCP must strip inherited HTTP_PROXY");
		assert.ok(afterParallel.callLog[0].noProxy.includes("127.0.0.1"), "NO_PROXY must protect localhost");

		// 3. Simulated mcp-reva 'Connection closed' triggers transparent restart + retry even via an existing tool closure!
		const healed = await tool.execute("c4", { fn: "f_after_close", triggerClose: true });
		assert.equal(healed.isError, false);
		assert.equal(healed.content[0].text, "ok:spawn=2:fn=f_after_close");

		const afterHeal = JSON.parse(fs.readFileSync(stateFile, "utf8")) as { spawns: number };
		assert.equal(afterHeal.spawns, 2, "must restart once on Connection closed and succeed on spawn #2");
	} finally {
		await mgr.disconnectAll();
		if (prevProxy === undefined) delete process.env.HTTP_PROXY;
		else process.env.HTTP_PROXY = prevProxy;
	}
});
