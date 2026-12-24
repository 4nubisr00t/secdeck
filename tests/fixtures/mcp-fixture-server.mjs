// Real stdio MCP JSON-RPC fixture for the P0-1 probe/diagnostics unit tests.
//
// Line-delimited JSON-RPC over stdin/stdout (the handshake era this client
// speaks, protocol 2025-11-25). Behaviour is selected by the first positional
// argument or `MCP_FIXTURE_MODE`:
//
//   normal         initialize / notifications\/initialized / tools\/list / tools\/call
//   noise-then-ok  prints non-JSON stdout noise, then answers normally
//   slow           never answers (times out), exits on stdin EOF
//   noise          prints non-JSON stdout noise and never answers
//   crash          answers nothing: writes 3 stderr lines, exits 1
//   hang-exit      alias of `slow` (kept for readability of the回收 test)
//
// `--pidfile=<path>` (or `MCP_FIXTURE_PIDFILE`) records `started pid=…` at
// startup and `exited pid=… code=…` on exit, so a test can prove the probe
// really reaped the child process. Only node builtins are used.
import fs from "node:fs";

const argv = process.argv.slice(2);
const positional = argv.filter((arg) => !arg.startsWith("--"));
const mode = String(positional[0] || process.env.MCP_FIXTURE_MODE || "normal").trim();
const pidfileArg = argv.find((arg) => arg.startsWith("--pidfile="));
const pidfile = String(
	(pidfileArg ? pidfileArg.slice("--pidfile=".length) : process.env.MCP_FIXTURE_PIDFILE) || "",
).trim();

const isCrash = mode === "crash";
const isSlow = mode === "slow" || mode === "hang-exit";
const isNoise = mode === "noise" || mode === "noise-then-ok";
const respondNormally = !isCrash && !isSlow && mode !== "noise";

let exitMarked = false;

function mark(line) {
	if (!pidfile) return;
	try {
		fs.appendFileSync(pidfile, `${line}\n`, "utf8");
	} catch {
		// a broken pidfile must never change fixture behaviour
	}
}

function markExit(code) {
	if (exitMarked) return;
	exitMarked = true;
	mark(`exited pid=${process.pid} code=${code}`);
}

mark(`started pid=${process.pid} mode=${mode}`);

process.on("exit", (code) => markExit(typeof code === "number" ? code : 0));

function send(payload) {
	process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function reply(id, result) {
	send({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
	send({ jsonrpc: "2.0", id, error: { code, message } });
}

function shutdown(code) {
	try {
		process.stderr.write("");
	} catch {
		// ignore
	}
	process.exit(code);
}

if (isNoise) {
	process.stdout.write("starting fixture (stdout is not JSON here)...\n");
	process.stdout.write("WARN: noise line from fixture stdout\n");
	process.stdout.write("noise: this line is not JSON-RPC at all\n");
}

function crashWithStderr() {
	const lines = [
		"fixture-crash: cannot load native module (simulated)",
		"fixture-crash: dependency 'libmissing.so' not found",
		"fixture-crash: aborting before JSON-RPC handshake",
	];
	process.stderr.write(`${lines.join("\n")}\n`, () => {
		// Give the parent a beat to drain the stderr pipe before terminating.
		setTimeout(() => shutdown(1), 80);
	});
}

function handleMessage(message) {
	if (!message || typeof message !== "object" || Array.isArray(message)) return;
	const method = typeof message.method === "string" ? message.method : "";
	const hasId = message.id !== undefined && message.id !== null;

	if (method === "notifications/initialized") return; // notification: never answer
	if (!method) return;
	if (hasId === false && method.startsWith("notifications/")) return;

	if (isCrash) {
		if (method === "initialize") crashWithStderr();
		return;
	}
	if (isSlow) return; // never answer: the caller must hit its own timeout
	if (mode === "noise") return; // polluted stdout + no answer

	const params = message.params && typeof message.params === "object" ? message.params : {};

	if (method === "initialize") {
		if (!hasId) return;
		reply(message.id, {
			protocolVersion: "2025-11-25",
			capabilities: { tools: {} },
			serverInfo: { name: "fixture", version: "1.0.0" },
		});
		return;
	}
	if (method === "tools/list") {
		if (!hasId) return;
		reply(message.id, {
			tools: [
				{
					name: "echo",
					description: "Echo text back (fixture)",
					inputSchema: {
						type: "object",
						properties: { text: { type: "string" } },
						required: ["text"],
					},
				},
				{
					name: "ping",
					description: "Ping (fixture)",
					inputSchema: { type: "object", properties: {} },
				},
			],
		});
		return;
	}
	if (method === "tools/call") {
		if (!hasId) return;
		const name = typeof params.name === "string" ? params.name : "";
		const toolArgs = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
		if (name === "echo") {
			reply(message.id, {
				content: [{ type: "text", text: `echo: ${String(toolArgs.text ?? "")}` }],
				isError: false,
			});
			return;
		}
		if (name === "ping") {
			reply(message.id, { content: [{ type: "text", text: "pong (fixture)" }], isError: false });
			return;
		}
		if (hasId) {
			replyError(message.id, -32602, `Unknown tool (fixture): ${name}`);
		}
		return;
	}
	if (hasId) replyError(message.id, -32601, `Method not found (fixture): ${method}`);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += String(chunk);
	let idx = buffer.indexOf("\n");
	while (idx !== -1) {
		const line = buffer.slice(0, idx).replace(/\r$/, "").trim();
		buffer = buffer.slice(idx + 1);
		if (line) {
			let parsed;
			try {
				parsed = JSON.parse(line);
			} catch {
				parsed = null; // ignore malformed inbound input
			}
			if (parsed) handleMessage(parsed);
		}
		idx = buffer.indexOf("\n");
	}
});

// The probe closes stdin first; both `end` and `close` mean "shut down cleanly".
process.stdin.on("end", () => shutdown(0));
process.stdin.on("close", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));

process.stdout.on("error", () => shutdown(0));
process.stderr.on("error", () => {});