// Real streamable-HTTP MCP fixture for local tests: legacy handshake over POST /mcp
// responding application/json (plus an SSE event-stream variant), used to exercise
// the HTTP probe path end-to-end without external network.
import http from "node:http";

const port = Number(process.argv[2] || 0);
const mode = process.argv[3] || "json"; // json | sse | slow
const sessions = new Set();
let nextId = 1;

function readBody(req) {
	return new Promise((resolve, reject) => {
		let raw = "";
		req.on("data", (c) => {
			raw += c;
			if (raw.length > 1_000_000) reject(new Error("too large"));
		});
		req.on("end", () => resolve(raw));
		req.on("error", reject);
	});
}

function rpcResponse(msg, sessionId) {
	const id = msg.id;
	if (msg.method === "initialize") {
		const newSession = `s-${nextId++}`;
		sessions.add(newSession);
		return {
			sessionId: newSession,
			result: {
				jsonrpc: "2.0",
				id,
				result: {
					protocolVersion: msg.params?.protocolVersion || "2025-11-25",
					capabilities: { tools: {} },
					serverInfo: { name: "http-fixture", version: "1.0.0" },
				},
			},
		};
	}
	if (msg.method === "tools/list") {
		return {
			result: {
				jsonrpc: "2.0",
				id,
				result: {
					tools: [
						{
							name: "http_echo",
							description: "Echo via HTTP fixture",
							inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
						},
					],
				},
			},
		};
	}
	if (msg.method === "tools/call") {
		return {
			result: {
				jsonrpc: "2.0",
				id,
				result: { content: [{ type: "text", text: `http-echo: ${JSON.stringify(msg.params?.arguments ?? {})}` }] },
			},
		};
	}
	if (msg.id !== undefined) {
		return { result: { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } } };
	}
	return { result: null };
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url || "/", `http://127.0.0.1:${server.address().port}`);
	if (req.method === "GET" && url.pathname === "/health") {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ ok: true }));
		return;
	}
	if (req.method === "GET" && url.pathname === "/sse") {
		// legacy SSE endpoint event stream: announces the POST endpoint
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
		res.write("event: endpoint\ndata: /messages?sessionId=legacy-1\n\n");
		return;
	}
	if (req.method === "DELETE") {
		res.writeHead(200);
		res.end();
		return;
	}
	if (req.method !== "POST") {
		res.writeHead(404, { "content-type": "text/plain" });
		res.end("not found");
		return;
	}
	let msg;
	try {
		const raw = await readBody(req);
		msg = JSON.parse(raw);
	} catch {
		res.writeHead(400, { "content-type": "text/plain" });
		res.end("bad json");
		return;
	}
	if (mode === "slow") {
		// never respond: exercise timeout
		return;
	}
	const reply = rpcResponse(msg, req.headers["mcp-session-id"]);
	if (!reply || reply.result == null) {
		// notifications get 202 Accepted
		res.writeHead(202);
		res.end();
		return;
	}
	if (reply.sessionId) res.setHeader("mcp-session-id", reply.sessionId);
	if (mode === "sse") {
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
		res.end(`event: message\ndata: ${JSON.stringify(reply.result)}\n\n`);
		return;
	}
	res.writeHead(200, { "content-type": "application/json" });
	res.end(JSON.stringify(reply.result));
});

server.listen(port, "127.0.0.1", () => {
	const addr = server.address();
	const actual = typeof addr === "object" && addr ? addr.port : port;
	console.log(`HTTP_FIXTURE_PORT=${actual}`);
});
