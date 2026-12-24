// P0-1 MCP probe / diagnostics / binding / route integration tests.
//
// Everything runs against a throw-away WORKBENCH_DATA_DIR + a throw-away
// SEC_ARSENAL_DIR; MCP servers are real child processes (the stdio fixture) or
// real TCP probes against a closed loopback port. No mocks of the manager.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// ── 1. Isolate every persisted artifact BEFORE importing server modules ──
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-mcp-probe-test-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const arsenalDir = path.join(tmpRoot, "arsenal");
const packsDir = path.join(arsenalDir, "packs");

function writeMockPack(id: string, manifest: Record<string, unknown>): void {
	const dir = path.join(packsDir, id);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "pack.json"), JSON.stringify({ id, name: id, ...manifest }, null, 2), "utf8");
}

fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(piDir, { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "skills"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "kb"), { recursive: true });
// Only the packs the binding tests look up are needed; the builtin packs
// (codec/wmpf/mobile-re/http) are always present in code.
writeMockPack("web-pentest-pack", { name: "Web Pentest Pack", description: "mock pack for binding tests", tools: [] });
writeMockPack("re-binary-pack", { name: "RE Binary Pack", description: "mock pack for binding tests", tools: [] });
writeMockPack("empty-pack", { name: "Empty Pack", description: "pack without recommended MCP", tools: [] });

process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.HOST = "127.0.0.1";
process.env.PORT = "0";

const FIXTURE = fileURLToPath(new URL("./fixtures/mcp-fixture-server.mjs", import.meta.url));
const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

// Dynamic imports happen AFTER the env above is set (server/config.ts reads it at load).
const dbMod = await import("../server/db.ts");
const managerMod = await import("../server/mcp-manager.ts");
const diagnosticsMod = await import("../server/mcp-diagnostics.ts");
const portableMod = await import("../server/mcp-portable.ts");
const presetsMod = await import("../server/mcp-presets.ts");
const toolpackMod = await import("../server/toolpack-manager.ts");
const workspaceMod = await import("../server/workspace-manager.ts");
const indexMod = await import("../server/index.ts");

const { app, runtime } = indexMod;
const manager = runtime.mcpManager;
const toolpackManager = runtime.toolpackManager;

const defaultWs = dbMod.listWorkspaces()[0] ?? workspaceMod.ensureDefaultWorkspace();
assert.ok(defaultWs, "default workspace must exist after importing server/index.ts");

after(async () => {
	try {
		runtime.deferredCoordinator.stop();
	} catch {
		/* ignore */
	}
	try {
		dbMod.db.close();
	} catch {
		/* ignore */
	}
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* best-effort temp cleanup (child handles may linger briefly on Windows) */
	}
});

// ── helpers ──

function insertFixtureServer(
	workspaceId: string,
	mode: string,
	opts: { enabled?: boolean } = {},
): { row: any; pidfile: string } {
	const unique = `${mode}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	const pidfile = path.join(tmpRoot, `pid-${unique}.log`);
	const row = dbMod.insertMcpServer({
		workspace_id: workspaceId,
		name: `fixture-${unique}`,
		transport: "stdio",
		command: process.execPath,
		args: [FIXTURE, mode, `--pidfile=${pidfile}`],
		enabled: opts.enabled !== false,
	});
	return { row, pidfile };
}

function readMarker(pidfile: string): string {
	try {
		return fs.readFileSync(pidfile, "utf8");
	} catch {
		return "";
	}
}

async function waitForMarker(pidfile: string, needle: string, timeoutMs = 3000): Promise<string> {
	const deadline = Date.now() + timeoutMs;
	let text = readMarker(pidfile);
	while (!text.includes(needle) && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 25));
		text = readMarker(pidfile);
	}
	return text;
}

function assertMarkerShowsExit(pidfile: string, expectedMode: string): void {
	const text = readMarker(pidfile);
	assert.match(text, new RegExp(`started pid=\\d+ mode=${expectedMode}`), `fixture should have started; marker=${text}`);
	assert.match(text, /exited pid=\d+ code=0/, `fixture should have exited; marker=${text}`);
}

function checkOf(report: any, step: string): any {
	const found = report.checks.find((c: any) => c.step === step);
	assert.ok(found, `diagnostic check ${step} must exist`);
	return found;
}

async function closedLoopbackPort(): Promise<number> {
	return await new Promise<number>((resolve, reject) => {
		const srv = net.createServer();
		srv.once("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const addr = srv.address();
			const port = typeof addr === "object" && addr ? addr.port : 0;
			srv.close(() => resolve(port));
		});
	});
}

async function isListening(port: number, host = "127.0.0.1"): Promise<boolean> {
	return await new Promise<boolean>((resolve) => {
		let settled = false;
		const finish = (value: boolean) => {
			if (settled) return;
			settled = true;
			try {
				sock.destroy();
			} catch {
				/* ignore */
			}
			resolve(value);
		};
		const sock = net.connect({ host, port });
		sock.setTimeout(500, () => finish(false));
		sock.once("connect", () => finish(true));
		sock.once("error", () => finish(false));
	});
}

async function postJson(urlPath: string, body?: unknown): Promise<{ status: number; json: any }> {
	const init: RequestInit = { method: "POST", headers: { "content-type": "application/json" } };
	if (body !== undefined) init.body = JSON.stringify(body);
	const res = await app.request(urlPath, init);
	const text = await res.text();
	let json: any = null;
	try {
		json = JSON.parse(text);
	} catch {
		json = text;
	}
	return { status: res.status, json };
}

// ── 1. portable helpers ──

test("portable: expandPortablePath 展开 ~ / %USERPROFILE% / $HOME / ${HOME}，未定义变量保留，isPortableTemplate 拒绝盘符与 /Users/", () => {
	const env = { USERPROFILE: "/fake/home", HOME: "/fake/home", MY_TOOL_DIR: "/opt/tools" } as NodeJS.ProcessEnv;

	assert.equal(portableMod.expandPortablePath("~/x", env), path.join(os.homedir(), "x"));
	assert.equal(portableMod.expandPortablePath("~", env), os.homedir());
	assert.equal(portableMod.expandPortablePath("%USERPROFILE%/y", env), "/fake/home/y");
	assert.equal(portableMod.expandPortablePath("$HOME/z", env), "/fake/home/z");
	assert.equal(portableMod.expandPortablePath("${HOME}/w", env), "/fake/home/w");
	assert.equal(portableMod.expandPortablePath("%MY_TOOL_DIR%/bin/tool.exe", env), "/opt/tools/bin/tool.exe");
	assert.equal(portableMod.expandPortablePath("$MISSING_VAR/q", env), "$MISSING_VAR/q");
	assert.equal(portableMod.expandPortablePath("%MISSING_VAR%/q", env), "%MISSING_VAR%/q");
	assert.equal(portableMod.expandPortablePath("${MISSING_VAR}/q", env), "${MISSING_VAR}/q");
	assert.equal(portableMod.expandPortablePath("http://127.0.0.1:11432/sse", env), "http://127.0.0.1:11432/sse");
	assert.equal(portableMod.expandPortablePath("builtin://cyberchef", env), "builtin://cyberchef");

	// 合成盘符路径（不是本机真实路径），仅用于验证可移植性判定
	const drivePath = ["C:", "tools", "x.exe"].join("\\");
	const macHomePath = ["", "Users", "demo", ".local", "bin", "x"].join("/");
	assert.equal(portableMod.isPortableTemplate(drivePath), false);
	assert.equal(portableMod.isPortableTemplate(macHomePath), false);
	assert.equal(portableMod.isPortableTemplate("~/.local/bin/ida-pro-mcp.exe"), true);
	assert.equal(portableMod.isPortableTemplate("npx"), true);
	assert.equal(portableMod.isPortableTemplate("http://127.0.0.1:9094/sse"), true);
	assert.equal(portableMod.isPortableTemplate("builtin://cyberchef"), true);

	// resolvePortableCommand：builtin / 未找到 / 真实可执行文件
	assert.equal(portableMod.resolvePortableCommand("builtin://cyberchef", env).kind, "builtin");
	assert.equal(portableMod.resolvePortableCommand("definitely-missing-cmd-xyz-123", env).kind, "unresolved");
	const self = portableMod.resolvePortableCommand(process.execPath, process.env);
	assert.equal(self.kind, "resolved");
});

// ── 2. classifyProbeError ──

test("classifyProbeError: timeout/spawn/exit/auth/network/protocol/invalid_config/unknown 与 rawDetail 组装", () => {
	const withCode = (msg: string, code: string) => Object.assign(new Error(msg), { code });
	const withStatus = (msg: string, status: number) => Object.assign(new Error(msg), { status });

	assert.equal(managerMod.classifyProbeError(new Error("MCP stdio 握手（node） timed out after 600ms")).category, "timeout");
	assert.equal(managerMod.classifyProbeError(withCode("spawn node ENOENT", "ENOENT")).category, "spawn_failed");
	assert.equal(managerMod.classifyProbeError(new Error("MCP server exited (1)")).category, "process_exited");
	assert.equal(managerMod.classifyProbeError(withStatus("HTTP 401 Unauthorized", 401)).category, "auth_failed");
	assert.equal(managerMod.classifyProbeError(new Error("HTTP 403 Forbidden")).category, "auth_failed");
	assert.equal(
		managerMod.classifyProbeError(new Error("connect ECONNREFUSED 127.0.0.1:9")).category,
		"network_error",
	);
	assert.equal(
		managerMod.classifyProbeError(new Error("Unexpected token < in JSON at position 0")).category,
		"protocol_error",
	);
	assert.equal(managerMod.classifyProbeError(new Error("Method not found (-32601)")).category, "protocol_error");
	assert.equal(
		managerMod.classifyProbeError(new Error("Missing command for stdio MCP server"), {
			transport: "stdio",
			hasCommand: false,
		}).category,
		"invalid_config",
	);
	assert.equal(managerMod.classifyProbeError(new Error("something odd happened")).category, "unknown");

	// 噪声 + 超时 → protocol_error，rawDetail 带噪声摘要
	const polluted = managerMod.classifyProbeError(new Error("MCP stdio 握手 timed out after 500ms"), {
		stdoutNoise: ["starting fixture...", "WARN: noise line from fixture stdout"],
		noiseCount: 2,
	});
	assert.equal(polluted.category, "protocol_error");
	assert.match(polluted.rawDetail ?? "", /stdout 非 JSON 噪声（共 2 行/);
	assert.match(polluted.rawDetail ?? "", /WARN: noise line from fixture stdout/);

	// 非污染退出：rawDetail 带退出码 + stderr 摘要
	const exited = managerMod.classifyProbeError(new Error("MCP server exited (1)"), {
		exit: { code: 1, signal: null },
		stderr: ["err line 1", "err line 2"],
	});
	assert.equal(exited.category, "process_exited");
	assert.match(exited.rawDetail ?? "", /进程退出: code=1 signal=null/);
	assert.match(exited.rawDetail ?? "", /stderr（前 2 行）/);
	assert.match(exited.rawDetail ?? "", /err line 1/);
});

// ── 3. routes: probe-all without workspaceId resolves the first workspace ──

test("route POST /api/mcp/probe-all 省略 workspaceId 时使用首个工作区（当前无 MCP 行 → 0 探测）", async () => {
	// 放在任何向 defaultWs 插入 MCP 行的用例之前执行，避免探测整套失败用例的夹具。
	const { status, json } = await postJson("/api/mcp/probe-all", {});
	assert.equal(status, 200);
	assert.ok(json && typeof json === "object" && json.result, "response must be { result }");
	const result = json.result;
	assert.ok(Array.isArray(result.items));
	assert.equal(result.probed, 0);
	assert.equal(result.okCount, 0);
	assert.equal(result.skipped, 0);
	assert.equal(result.concurrency, 3, "默认并发上限为 3");
	assert.equal(typeof result.durationMs, "number");
});

// ── 4. probeServer: normal stdio ──

test("probeServer normal：真实 stdio 握手 connected、2 个工具、echo 必填摘要、真实耗时、ISO 时间、快照落库", async () => {
	const { row, pidfile } = insertFixtureServer(defaultWs.id, "normal");
	const startedAt = Date.now();
	const result = await manager.probeServer(row, { cwd: defaultWs.root_dir, timeoutMs: 5000 });
	const elapsed = Date.now() - startedAt;

	assert.equal(result.probeStatus, "connected");
	assert.equal(result.state.probeStatus, "connected");
	assert.equal(result.state.connected, true);
	assert.equal(result.toolCount, 2);
	assert.equal(result.state.toolCount, 2);
	assert.equal(result.lastError, null);
	assert.equal(result.state.lastError, null);

	const names = result.discoveredTools.map((t: any) => t.name).sort();
	assert.deepEqual(names, ["echo", "ping"]);
	const echo = result.discoveredTools.find((t: any) => t.name === "echo");
	assert.equal(echo?.inputSchemaSummary, "必填: text");
	assert.ok(echo?.description && echo.description.includes("Echo text back"));
	const ping = result.discoveredTools.find((t: any) => t.name === "ping");
	assert.equal(ping?.inputSchemaSummary, "无必填参数");

	assert.equal(typeof result.latencyMs, "number");
	assert.ok(result.latencyMs >= 0 && result.latencyMs < 5000, `latencyMs=${result.latencyMs}`);
	assert.ok(result.latencyMs <= elapsed + 50, "latencyMs 不应超过实际等待时长");
	assert.equal(typeof result.lastProbedAt, "string");
	assert.ok(!Number.isNaN(Date.parse(result.lastProbedAt)), "lastProbedAt 必须是 ISO 时间");

	// 从库里重新读取（listWorkspaceServerStates 只读持久化快照）→ 字段一致
	const state: any = manager.listWorkspaceServerStates(defaultWs.id).find((s: any) => s.server.id === row.id);
	assert.ok(state);
	assert.equal(state.probeStatus, "connected");
	assert.equal(state.connected, true);
	assert.equal(state.toolCount, 2);
	assert.equal(state.latencyMs, result.latencyMs);
	assert.equal(state.lastProbedAt, result.lastProbedAt);
	assert.equal(state.lastError, null);
	assert.deepEqual(
		state.discoveredTools.map((t: any) => t.name).sort(),
		["echo", "ping"],
	);
	// 落库行本身的 probe_status 列
	assert.equal(dbMod.getMcpServerById(row.id)?.probe_status, "connected");

	// 探测结束后夹具进程已退出（pidfile 里出现 exited 标记，且 code=0）
	await waitForMarker(pidfile, "exited", 2000);
	assertMarkerShowsExit(pidfile, "normal");
});

test("probeServer normal：探测结束后夹具子进程被回收（exited 标记 + 进程已不存在）", async () => {
	const { row, pidfile } = insertFixtureServer(defaultWs.id, "normal");
	const result = await manager.probeServer(row, { cwd: defaultWs.root_dir, timeoutMs: 5000 });
	assert.equal(result.probeStatus, "connected");

	await waitForMarker(pidfile, "exited", 2000);
	assertMarkerShowsExit(pidfile, "normal");
	assert.equal(result.state.connected, true);

	// 进程已退出：process.kill(pid, 0) 抛 ESRCH（平台不支持信号 0 时忽略检查）
	const match = /exited pid=(\d+)/.exec(readMarker(pidfile));
	assert.ok(match, "pidfile should record the exited pid");
	const pid = Number(match![1]);
	try {
		process.kill(pid, 0);
		// 到达这里说明仍存在：Windows 复用 pid 的极小概率也不应误报，标记失败
		assert.fail(`fixture pid ${pid} should not be alive after probe`);
	} catch (err: any) {
		assert.ok(err && (err.code === "ESRCH" || err.code === "EPERM" || err.code === "EINVAL"), `unexpected kill(0) error: ${err?.code}`);
	}
});

// ── 5. probeServer: timeout ──

test("probeServer slow + timeoutMs=600：category=timeout，耗时真实（>=500ms），夹具被回收", async () => {
	const { row, pidfile } = insertFixtureServer(defaultWs.id, "slow");
	const startedAt = Date.now();
	const result = await manager.probeServer(row, { cwd: defaultWs.root_dir, timeoutMs: 600 });
	const elapsed = Date.now() - startedAt;

	assert.equal(result.probeStatus, "error");
	assert.equal(result.state.probeStatus, "error");
	assert.equal(result.state.connected, false);
	assert.equal(result.lastError?.category, "timeout");
	assert.equal(result.toolCount, 0);
	assert.deepEqual(result.discoveredTools, []);
	assert.equal(typeof result.latencyMs, "number");
	assert.ok(result.latencyMs >= 500 && result.latencyMs <= 3000, `latencyMs=${result.latencyMs}`);
	assert.ok(elapsed >= 600 && elapsed <= 8000, `elapsed=${elapsed}`);
	assert.equal(typeof result.lastProbedAt, "string");
	assert.ok(!Number.isNaN(Date.parse(result.lastProbedAt)));

	const persisted: any = dbMod.getMcpServerById(row.id);
	assert.equal(persisted.probe_status, "error");
	const parsed = managerMod.parseProbeSnapshot(persisted);
	assert.equal(parsed.lastError?.category, "timeout");

	await waitForMarker(pidfile, "exited", 3000);
	assertMarkerShowsExit(pidfile, "slow");
});

// ── 6. probeServer: stdout pollution ──

test("probeServer noise：stdout 非 JSON 噪声 + 不回应 → protocol_error，rawDetail 含噪声行，夹具被回收", async () => {
	const { row, pidfile } = insertFixtureServer(defaultWs.id, "noise");
	const startedAt = Date.now();
	const result = await manager.probeServer(row, { cwd: defaultWs.root_dir, timeoutMs: 700 });
	const elapsed = Date.now() - startedAt;

	assert.equal(result.probeStatus, "error");
	assert.equal(result.lastError?.category, "protocol_error");
	assert.match(result.lastError?.message ?? "", /污染|非 JSON/);
	assert.match(result.lastError?.rawDetail ?? "", /noise/i);
	assert.match(result.lastError?.rawDetail ?? "", /stdout 非 JSON 噪声/);
	assert.match(result.lastError?.rawDetail ?? "", /starting fixture/);
	assert.equal(result.state.connected, false);
	assert.equal(typeof result.latencyMs, "number");
	assert.ok(result.latencyMs >= 600 && result.latencyMs <= 3000, `latencyMs=${result.latencyMs}`);
	assert.ok(elapsed >= 700 && elapsed <= 8000, `elapsed=${elapsed}`);
	assert.equal(dbMod.getMcpServerById(row.id)?.probe_status, "error");

	await waitForMarker(pidfile, "exited", 3000);
	assertMarkerShowsExit(pidfile, "noise");
});

test("probeServer noise-then-ok：有噪声但真实握手成功 → connected（噪声不影响成功结论）", async () => {
	const { row, pidfile } = insertFixtureServer(defaultWs.id, "noise-then-ok");
	const result = await manager.probeServer(row, { cwd: defaultWs.root_dir, timeoutMs: 5000 });
	assert.equal(result.probeStatus, "connected");
	assert.equal(result.toolCount, 2);
	assert.equal(result.lastError, null);
	await waitForMarker(pidfile, "exited", 2000);
	assertMarkerShowsExit(pidfile, "noise-then-ok");
});

// ── 7. probeServer: crash ──

test("probeServer crash：进程退出码 1 → process_exited，rawDetail 含 stderr 行", async () => {
	const { row, pidfile } = insertFixtureServer(defaultWs.id, "crash");
	const result = await manager.probeServer(row, { cwd: defaultWs.root_dir, timeoutMs: 3000 });

	assert.equal(result.probeStatus, "error");
	assert.equal(result.state.connected, false);
	assert.equal(result.lastError?.category, "process_exited");
	assert.equal(typeof result.latencyMs, "number");
	assert.ok(result.latencyMs < 3000, `crash should be detected before timeout, latencyMs=${result.latencyMs}`);
	const raw = result.lastError?.rawDetail ?? "";
	assert.match(raw, /fixture-crash: cannot load native module/);
	assert.match(raw, /fixture-crash: dependency 'libmissing\.so' not found/);
	assert.match(raw, /fixture-crash: aborting before JSON-RPC handshake/);
	assert.match(raw, /进程退出: code=1/);
	assert.equal(dbMod.getMcpServerById(row.id)?.probe_status, "error");

	await waitForMarker(pidfile, "exited", 2000);
	assert.match(readMarker(pidfile), /exited pid=\d+ code=1/);
});

// ── 8. probeServer: HTTP against a closed loopback port ──

test("probeServer http 未监听端口 → network_error / rawDetail 含“未监听” / 远小于 8s", async () => {
	const port = await closedLoopbackPort();
	assert.equal(await isListening(port), false, "chosen port must not be listening");
	const row = dbMod.insertMcpServer({
		workspace_id: defaultWs.id,
		name: `http-closed-${port}`,
		transport: "http",
		url: `http://127.0.0.1:${port}/sse`,
	});
	const startedAt = Date.now();
	const result = await manager.probeServer(row, { timeoutMs: 4000 });
	const elapsed = Date.now() - startedAt;

	assert.equal(result.probeStatus, "error");
	assert.equal(result.state.connected, false);
	assert.equal(result.lastError?.category, "network_error");
	assert.match(result.lastError?.rawDetail ?? "", /未监听/);
	assert.match(result.lastError?.message ?? "", /未监听/);
	assert.equal(typeof result.latencyMs, "number");
	assert.ok(result.latencyMs >= 0 && result.latencyMs < 4000, `latencyMs=${result.latencyMs}`);
	assert.ok(elapsed < 4000, `elapsed=${elapsed}`);
	assert.deepEqual(result.discoveredTools, []);
	assert.equal(dbMod.getMcpServerById(row.id)?.probe_status, "error");
});

// ── 9. diagnosis: normal fixture (all pass, 5 checks) ──

test("diagnoseServer normal：ok=true，固定 5 项，protocol_handshake pass，wsl_bridge 跳过 pass，host_port pass", async () => {
	const { row, pidfile } = insertFixtureServer(defaultWs.id, "normal");
	const report = await diagnosticsMod.diagnoseServer(row, { manager, cwd: defaultWs.root_dir, timeoutMs: 4000 });

	assert.equal(report.ok, true, `report=${JSON.stringify(report.checks)}`);
	assert.equal(report.serverId, row.id);
	assert.equal(report.serverName, row.name);
	assert.equal(report.transport, "stdio");
	assert.ok(!Number.isNaN(Date.parse(report.checkedAt)));
	assert.deepEqual(
		report.checks.map((c: any) => c.step),
		["command_path", "wsl_bridge", "host_port", "runtime_deps", "protocol_handshake"],
	);
	for (const c of report.checks) {
		assert.ok(["pass", "warn", "fail"].includes(c.status));
		assert.equal(typeof c.detail, "string");
		assert.ok(c.detail.length > 0);
	}
	assert.equal(checkOf(report, "command_path").status, "pass");
	const wsl = checkOf(report, "wsl_bridge");
	assert.equal(wsl.status, "pass");
	assert.match(wsl.detail, /跳过/);
	const hostPort = checkOf(report, "host_port");
	assert.equal(hostPort.status, "pass");
	const proto = checkOf(report, "protocol_handshake");
	assert.equal(proto.status, "pass");
	assert.match(proto.detail, /真实握手成功/);
	assert.match(report.summary, /全部通过/);

	await waitForMarker(pidfile, "exited", 2000);
	assertMarkerShowsExit(pidfile, "normal");
});

// ── 10. diagnosis: missing command ──

test("diagnoseServer 不存在的命令：command_path fail + fixHint，protocol_handshake fail，ok=false", async () => {
	const row = dbMod.insertMcpServer({
		workspace_id: defaultWs.id,
		name: "diag-missing-cmd",
		transport: "stdio",
		command: "definitely-missing-mcp-binary-xyz",
		args: [],
	});
	const report = await diagnosticsMod.diagnoseServer(row, { manager, cwd: defaultWs.root_dir, timeoutMs: 2500 });
	assert.equal(report.ok, false);
	assert.equal(report.checks.length, 5);
	const cmd = checkOf(report, "command_path");
	assert.equal(cmd.status, "fail");
	assert.ok(typeof cmd.fixHint === "string" && cmd.fixHint!.trim().length > 0, "fail 项必须有 fixHint");
	assert.match(cmd.fixHint!, / PATH|安装/);
	const proto = checkOf(report, "protocol_handshake");
	assert.equal(proto.status, "fail");
	assert.match(proto.detail, /spawn_failed/);
	assert.ok(typeof proto.fixHint === "string" && proto.fixHint!.trim().length > 0);
});

// ── 11. diagnosis: host_port fail + Yakit hint ──

test("diagnoseServer http 端口未监听：host_port fail + fixHint 提示 Yakit/11432（若 11432 被占用则退化为动态未监听端口）", async () => {
	const yakitBusy = await isListening(11432);
	const targetPort = yakitBusy ? await closedLoopbackPort() : 11432;
	const row = dbMod.insertMcpServer({
		workspace_id: defaultWs.id,
		name: `diag-yakit-${targetPort}`,
		transport: "http",
		url: `http://127.0.0.1:${targetPort}/sse`,
	});
	const report = await diagnosticsMod.diagnoseServer(row, { manager, timeoutMs: 2500 });
	assert.equal(report.ok, false);
	const hostPort = checkOf(report, "host_port");
	assert.equal(hostPort.status, "fail");
	assert.match(hostPort.detail, /未监听/);
	assert.ok(typeof hostPort.fixHint === "string" && hostPort.fixHint!.trim().length > 0);
	if (!yakitBusy) {
		assert.match(hostPort.fixHint!, /Yakit/);
		assert.match(hostPort.fixHint!, /11432/);
	} else {
		assert.match(hostPort.fixHint!, new RegExp(String(targetPort)));
	}
	const proto = checkOf(report, "protocol_handshake");
	assert.equal(proto.status, "fail");
	assert.match(proto.detail, /network_error/);
});

// ── 12. diagnosis: WSL row (pass or fail by host reality) ──

test("diagnoseServer WSL 行：5 项检查完整执行，wsl_bridge 为 pass 或 fail（fail 必有 fixHint），不崩溃", async () => {
	const row = dbMod.insertMcpServer({
		workspace_id: defaultWs.id,
		name: "diag-wsl-pwndbg",
		transport: "stdio",
		command: "wsl.exe",
		args: ["-d", "kali-linux", "--", "/usr/local/bin/pwndbg-mcp"],
	});
	const report = await diagnosticsMod.diagnoseServer(row, { manager, cwd: defaultWs.root_dir, timeoutMs: 1500 });
	assert.equal(report.checks.length, 5);
	assert.equal(report.transport, "stdio");
	const wsl = checkOf(report, "wsl_bridge");
	assert.ok(wsl.status === "pass" || wsl.status === "fail", `wsl_bridge status=${wsl.status}`);
	assert.ok(typeof wsl.detail === "string" && wsl.detail.length > 0);
	if (wsl.status === "fail") {
		assert.ok(typeof wsl.fixHint === "string" && wsl.fixHint!.trim().length > 0, "WSL fail 必须有 fixHint");
	} else {
		assert.match(wsl.detail, /WSL|发行版/);
	}
	// report.ok 必须与是否存在 fail 一致
	const hasFail = report.checks.some((c: any) => c.status === "fail");
	assert.equal(report.ok, !hasFail);
});

// ── 13. diagnosis: runtime_deps fail ──

test("diagnoseServer runtime_deps：脚本参数指向不存在的 ~ 展开路径 → runtime_deps fail 且带 fixHint", async () => {
	const missingScript = "~/__mcp_missing_runtime_dep_" + Date.now().toString(36) + ".py";
	const row = dbMod.insertMcpServer({
		workspace_id: defaultWs.id,
		name: "diag-runtime-deps",
		transport: "stdio",
		command: process.execPath,
		args: [missingScript],
	});
	const report = await diagnosticsMod.diagnoseServer(row, { manager, cwd: defaultWs.root_dir, timeoutMs: 2500 });
	assert.equal(report.ok, false);
	const deps = checkOf(report, "runtime_deps");
	assert.equal(deps.status, "fail");
	assert.match(deps.detail, /不存在/);
	assert.ok(typeof deps.fixHint === "string" && deps.fixHint!.trim().length > 0);
	// 协议握手：node 启动后把脚本参数当 JS 路径（不存在）……它可能直接退出或超时；只要求存在该项且报告一致
	const proto = checkOf(report, "protocol_handshake");
	assert.ok(["pass", "warn", "fail"].includes(proto.status));
});

// ── 14. binding: web-pentest-pack → playwright-mcp, idempotent ──

test("bindRecommendedMcp web-pentest-pack/playwright-mcp：新建 created=true、pending 数组、快照存在（unverified），重复绑定幂等", async () => {
	const res = await toolpackManager.bindRecommendedMcp(defaultWs.id, "web-pentest-pack", { serverName: "playwright-mcp" });
	assert.ok(res, "pack + workspace exist → must return a binding");
	assert.equal(res!.binding.name, "playwright-mcp");
	assert.equal(res!.binding.packId, "web-pentest-pack");
	assert.equal(res!.binding.transport, "stdio");
	assert.equal(res!.binding.created, true);
	assert.ok(Array.isArray(res!.binding.pending));
	assert.ok(Array.isArray(res!.binding.notes));
	assert.ok(Array.isArray(res!.toolpacks));
	assert.ok(res!.toolpacks.some((t: any) => t.id === "web-pentest-pack"));

	// 返回的 toolpacks 里外部 pack 视图带 provider 元数据
	const view = res!.toolpacks.find((t: any) => t.id === "web-pentest-pack");
	assert.equal(view?.source, "external");

	// 新条目已入库：未探测前不得显示 connected（unverified，且快照字段齐全）
	const states = manager.listWorkspaceServerStates(defaultWs.id);
	const found: any = states.find((s: any) => s.server.id === res!.binding.serverId);
	assert.ok(found, "bound server must appear in workspace states");
	assert.equal(found.server.name, "playwright-mcp");
	assert.equal(found.probeStatus, "unverified");
	assert.equal(found.connected, false);
	assert.equal(found.lastProbedAt, null);
	assert.equal(found.toolCount, 0);
	assert.equal(found.lastError, null);
	const row = dbMod.getMcpServerById(res!.binding.serverId);
	assert.ok(row);
	assert.equal(row!.workspace_id, defaultWs.id);
	assert.equal(row!.transport, "stdio");

	// 再次绑定：幂等（不重复创建）
	const again = await toolpackManager.bindRecommendedMcp(defaultWs.id, "web-pentest-pack", { serverName: "playwright-mcp" });
	assert.ok(again);
	assert.equal(again!.binding.created, false);
	assert.equal(again!.binding.serverId, res!.binding.serverId);
	const matching = dbMod.listMcpServersByWorkspace(defaultWs.id).filter((s: any) => s.name === "playwright-mcp");
	assert.equal(matching.length, 1, "幂等绑定不得产生重复条目");
});

// ── 15. binding: re-binary-pack/re-mcp + templates portable ──

test("bindRecommendedMcp re-binary-pack/re-mcp：created=true、pending 为数组；全部 PACK_MCP_PRESETS 模板可移植（无盘符、无 /Users/）", async () => {
	// 所有模板的 command/args/env/url 一律可移植
	let checkedValues = 0;
	const packs: Record<string, any[]> = presetsMod.PACK_MCP_PRESETS;
	assert.ok(Object.keys(packs).length >= 6, "六个垂直能力包都应有推荐模板");
	for (const [packId, templates] of Object.entries(packs)) {
		assert.ok(Array.isArray(templates) && templates.length > 0, `${packId} 应有推荐模板`);
		for (const tpl of templates) {
			const values: string[] = [];
			if (tpl.command) values.push(tpl.command);
			values.push(...(tpl.args ?? []));
			values.push(...Object.values(tpl.env ?? {}));
			if (tpl.url) values.push(tpl.url);
			for (const fb of tpl.fallbacks ?? []) {
				if (fb.command) values.push(fb.command);
				values.push(...(fb.args ?? []));
				values.push(...Object.values(fb.env ?? {}));
			}
			for (const value of values) {
				checkedValues += 1;
				assert.equal(portableMod.isPortableTemplate(value), true, `${packId}/${tpl.name} 不可移植: ${value}`);
			}
		}
	}
	assert.ok(checkedValues > 0);

	// 绑定 re-mcp（不假设本机已装 IDA MCP：pending 允许非空）
	const res = await toolpackManager.bindRecommendedMcp(defaultWs.id, "re-binary-pack", { serverName: "re-mcp" });
	assert.ok(res);
	assert.equal(res!.binding.name, "re-mcp");
	assert.equal(res!.binding.packId, "re-binary-pack");
	assert.equal(res!.binding.created, true);
	assert.ok(Array.isArray(res!.binding.pending));
	const row = dbMod.getMcpServerById(res!.binding.serverId);
	assert.ok(row);
	assert.equal(row!.name, "re-mcp");

	// 模板与工具包管理器内置推荐一致
	const templates = toolpackManager.getRecommendedMcpTemplates("re-binary-pack");
	assert.ok(templates.some((t: any) => t.name === "re-mcp"));
	assert.deepEqual(toolpackManager.getRecommendedMcpTemplates("no-such-pack"), []);
});

// ── 16. binding: unknown pack / workspace / serverName ──

test("bindRecommendedMcp 边界：未知 pack/工作区 → undefined；不存在 serverName 或无模板的 pack → PackBindError(no_recommended_mcp)", async () => {
	assert.equal(await toolpackManager.bindRecommendedMcp(defaultWs.id, "no-such-pack-xyz"), undefined);
	assert.equal(await toolpackManager.bindRecommendedMcp("ws_missing_xyz", "web-pentest-pack"), undefined);

	await assert.rejects(
		() => toolpackManager.bindRecommendedMcp(defaultWs.id, "web-pentest-pack", { serverName: "not-a-recommended-mcp" }),
		(err: any) => err instanceof toolpackMod.PackBindError && err.code === "no_recommended_mcp",
	);
	// 有模板的 pack 但未指定 serverName → 绑定首个推荐（yakit-mcp 是 http 非默认；默认是列表首个）
	assert.ok(presetsMod.getPackMcpTemplates("web-pentest-pack")[0].name === "playwright-mcp");
	// 无推荐模板的 pack → no_recommended_mcp
	await assert.rejects(
		() => toolpackManager.bindRecommendedMcp(defaultWs.id, "empty-pack"),
		(err: any) => err instanceof toolpackMod.PackBindError && err.code === "no_recommended_mcp",
	);
});

// ── 17. probe-all: concurrency, skipped, counts ──

test("probeAllServers：3 正常 + 1 停用，concurrency=2 → items=4 / probed=3 / okCount=3 / skipped=1 / durationMs 数字；夹具全部退出", async () => {
	const wsAll = workspaceMod.createWorkspace({ name: "Probe All Lab", slug: "probe-all-lab" });
	const fixtures = [
		insertFixtureServer(wsAll.id, "normal"),
		insertFixtureServer(wsAll.id, "normal"),
		insertFixtureServer(wsAll.id, "normal"),
	];
	const disabled = insertFixtureServer(wsAll.id, "normal", { enabled: false });

	const result = await manager.probeAllServers(wsAll.id, { concurrency: 2, timeoutMs: 4000 });
	assert.equal(result.concurrency, 2);
	assert.equal(result.probed, 3);
	assert.equal(result.okCount, 3);
	assert.equal(result.failCount, 0);
	assert.equal(result.skipped, 1);
	assert.deepEqual(result.failures, []);
	assert.equal(result.items.length, 4);
	assert.equal(typeof result.durationMs, "number");
	assert.ok(result.durationMs >= 0);

	// items 包含全部 4 个：3 个 connected，1 个停用保持 unverified 且 connected=false
	const byId = new Map(result.items.map((s: any) => [s.server.id, s]));
	for (const f of fixtures) {
		const st: any = byId.get(f.row.id);
		assert.equal(st?.probeStatus, "connected");
		assert.equal(st?.toolCount, 2);
		assert.equal(st?.connected, true);
		await waitForMarker(f.pidfile, "exited", 2000);
		assertMarkerShowsExit(f.pidfile, "normal");
	}
	const disabledState: any = byId.get(disabled.row.id);
	assert.ok(disabledState);
	assert.equal(disabledState.probeStatus, "unverified");
	assert.equal(disabledState.connected, false);
	assert.equal(disabledState.lastProbedAt, null);
	// 停用行没有被探测过：从未启动夹具 → pidfile 不存在
	assert.equal(readMarker(disabled.pidfile), "");
});

test("probeAllServers 并发钳制：99 → 4；0 / −1 → 下限 1；未指定 → 默认 3", async () => {
	const wsClamp = workspaceMod.createWorkspace({ name: "Probe Clamp Lab", slug: "probe-clamp-lab" });
	insertFixtureServer(wsClamp.id, "normal", { enabled: false });

	const hi = await manager.probeAllServers(wsClamp.id, { concurrency: 99, timeoutMs: 1000 });
	assert.equal(hi.concurrency, 4);
	assert.equal(hi.probed, 0);
	assert.equal(hi.skipped, 1);

	// 显式传入非正数按契约“最小 1”钳到 1；未指定才是默认 3。
	const zero = await manager.probeAllServers(wsClamp.id, { concurrency: 0, timeoutMs: 1000 });
	assert.equal(zero.concurrency, 1);
	const neg = await manager.probeAllServers(wsClamp.id, { concurrency: -1, timeoutMs: 1000 });
	assert.equal(neg.concurrency, 1);
	const one = await manager.probeAllServers(wsClamp.id, { concurrency: 1, timeoutMs: 1000 });
	assert.equal(one.concurrency, 1);
	const dflt = await manager.probeAllServers(wsClamp.id, { timeoutMs: 1000 });
	assert.equal(dflt.concurrency, 3);
});

// ── 18. routes: error mapping ──

test("路由错误码：未知 id → 404；probe-all 未知工作区 → 404；bind-mcp 未知包/工作区 → 404，无效 serverName → 400", async () => {
	for (const [urlPath, body] of [
		["/api/mcp/does-not-exist-id/probe", {}],
		["/api/mcp/does-not-exist-id/diagnose", {}],
	] as Array<[string, unknown]>) {
		const { status, json } = await postJson(urlPath, body);
		assert.equal(status, 404, urlPath);
		assert.equal(json.error, "MCP server not found");
	}

	{
		const { status, json } = await postJson("/api/mcp/probe-all", { workspaceId: "ws_does_not_exist" });
		assert.equal(status, 404);
		assert.equal(json.error, "Workspace not found");
	}
	{
		const { status, json } = await postJson("/api/toolpacks/no-such-pack-xyz/bind-mcp", { workspaceId: defaultWs.id });
		assert.equal(status, 404);
		assert.equal(json.error, "Toolpack not found");
	}
	{
		const { status, json } = await postJson("/api/toolpacks/web-pentest-pack/bind-mcp", {
			workspaceId: "ws_does_not_exist",
		});
		assert.equal(status, 404);
		assert.equal(json.error, "Workspace not found");
	}
	{
		const { status, json } = await postJson("/api/toolpacks/web-pentest-pack/bind-mcp", {
			workspaceId: defaultWs.id,
			serverName: "not-a-recommended-mcp",
		});
		assert.equal(status, 400);
		assert.ok(typeof json.error === "string" && json.error.includes("not-a-recommended-mcp"));
	}
});

// ── 19. routes: happy path through Hono (app.request = real HTTP request/response objects) ──

test("路由成功路径：POST probe → {server}，diagnose → {report}，probe-all → {result}，bind-mcp → {binding,toolpacks,servers}", async () => {
	const wsRoute = workspaceMod.createWorkspace({ name: "Route Lab", slug: "route-lab" });
	const normal = insertFixtureServer(wsRoute.id, "normal");
	insertFixtureServer(wsRoute.id, "normal", { enabled: false });

	// probe
	{
		const { status, json } = await postJson(`/api/mcp/${normal.row.id}/probe`, {});
		assert.equal(status, 200);
		assert.equal(json.server.probeStatus, "connected");
		assert.equal(json.server.toolCount, 2);
		assert.equal(json.server.server.id, normal.row.id);
		assert.equal(json.server.lastError, null);
		assert.equal(typeof json.server.latencyMs, "number");
	}
	// diagnose
	{
		const { status, json } = await postJson(`/api/mcp/${normal.row.id}/diagnose`, {});
		assert.equal(status, 200);
		assert.equal(json.report.ok, true);
		assert.equal(json.report.serverId, normal.row.id);
		assert.equal(json.report.checks.length, 5);
		assert.equal(json.report.checks.find((c: any) => c.step === "protocol_handshake").status, "pass");
	}
	// probe-all on the dedicated workspace
	{
		const { status, json } = await postJson("/api/mcp/probe-all", { workspaceId: wsRoute.id, timeoutMs: 4000 });
		assert.equal(status, 200);
		assert.equal(json.result.items.length, 2);
		assert.equal(json.result.probed, 1);
		assert.equal(json.result.okCount, 1);
		assert.equal(json.result.skipped, 1);
		assert.equal(json.result.concurrency, 3, "未传 concurrency → 默认 3");
	}
	// bind-mcp: yakit-mcp is HTTP on 11432 → unverified, pending mentions Yakit when port is closed.
	// 前面的诊断用例可能已插入同 URL 的条目；幂等规则是“同名或同 URL 复用”，据此推导 created。
	const yakitUrl = "http://127.0.0.1:11432/sse";
	const preexisting = dbMod
		.listMcpServersByWorkspace(defaultWs.id)
		.find((s: any) => s.name === "yakit-mcp" || (s.transport === "http" && s.url === yakitUrl));
	{
		const { status, json } = await postJson("/api/toolpacks/web-pentest-pack/bind-mcp", {
			workspaceId: defaultWs.id,
			serverName: "yakit-mcp",
		});
		assert.equal(status, 200);
		assert.equal(json.binding.name, "yakit-mcp");
		assert.equal(json.binding.transport, "http");
		assert.equal(json.binding.created, !preexisting, "仅当此前没有同名/同 URL 条目时才 created=true");
		if (preexisting) assert.equal(json.binding.serverId, preexisting.id, "幂等复用已有条目");
		assert.ok(Array.isArray(json.binding.pending));
		assert.ok(Array.isArray(json.toolpacks));
		assert.ok(Array.isArray(json.servers));
		const bound: any = json.servers.find((s: any) => s.server.id === json.binding.serverId);
		assert.ok(bound, "servers 应包含刚绑定的 MCP 状态");
		if (preexisting) {
			// 复用既有行：其持久化快照可能是此前诊断写入的 error；绑定本身不得把它改写成 connected。
			assert.equal(bound.server.id, preexisting.id);
			assert.equal(bound.server.url, yakitUrl);
			assert.equal(bound.probeStatus, preexisting.probe_status);
			assert.equal(bound.connected, false);
		} else {
			assert.equal(bound.server.name, "yakit-mcp");
			assert.equal(bound.probeStatus, "unverified");
			assert.equal(bound.connected, false);
		}
		const yakitRows = dbMod
			.listMcpServersByWorkspace(defaultWs.id)
			.filter((s: any) => s.name === "yakit-mcp" || (s.transport === "http" && s.url === yakitUrl));
		assert.equal(yakitRows.length, 1, "绑定后同 URL 的 yakit 条目只能有一条");
		if (!(await isListening(11432))) {
			assert.ok(json.binding.pending.some((p: string) => p.includes("Yakit")), "端口未监听时 pending 应提示 Yakit");
		}
	}

	await waitForMarker(normal.pidfile, "exited", 2000);
	assertMarkerShowsExit(normal.pidfile, "normal");
});

// ── 20. connectServer + real tools/call through the fixture ──

test("connectServer + 真实 tools/call：经 MCP 桥接调用夹具 echo → 返回 'echo: hello fixture'", async () => {
	const wsCall = workspaceMod.createWorkspace({ name: "Call Lab", slug: "call-lab" });
	const { row, pidfile } = insertFixtureServer(wsCall.id, "normal");
	try {
		const defs = await manager.getWorkspaceMcpTools(wsCall.id, wsCall.root_dir);
		const echoTool = defs.find((d: any) => d.name.includes("__echo"));
		assert.ok(echoTool, `expected an echo tool, got: ${defs.map((d: any) => d.name).join(",")}`);
		const result: any = await echoTool!.execute("call-1", { text: "hello fixture" });
		assert.equal(result.isError, false);
		const text = result.content.map((c: any) => c.text).join("\n");
		assert.match(text, /echo: hello fixture/);
	} finally {
		await manager.disconnectServer(row.id);
	}
	await waitForMarker(pidfile, "exited", 3000);
	assertMarkerShowsExit(pidfile, "normal");
});


// ── 22. HTTP (streamable) 真实握手成功路径 ──

test("HTTP 传输真实握手：streamable JSON 响应 → connected、1 个工具 http_echo（必填: text）、耗时真实、持久化", async () => {
	const { spawn } = await import("node:child_process");
	const HTTP_FIXTURE = fileURLToPath(new URL("./fixtures/http-mcp-fixture.mjs", import.meta.url));
	const port = await closedLoopbackPort();
	const child = spawn(process.execPath, [HTTP_FIXTURE, String(port), "json"], {
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	try {
		await new Promise<void>((resolve, reject) => {
			let buf = "";
			const timer = setTimeout(() => reject(new Error(`http fixture did not report a port; output=${buf}`)), 8000);
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				buf += chunk;
				if (buf.includes("HTTP_FIXTURE_PORT=")) {
					clearTimeout(timer);
					resolve();
				}
			});
			child.once("exit", (code) => {
				clearTimeout(timer);
				reject(new Error(`http fixture exited early code=${code}; output=${buf}`));
			});
		});

		const row = dbMod.insertMcpServer({
			workspace_id: defaultWs.id,
			name: `http-fixture-${Date.now().toString(36)}`,
			transport: "http",
			url: `http://127.0.0.1:${port}/mcp`,
		});
		const started = Date.now();
		const result = await manager.probeServer(row, { timeoutMs: 5000 });
		const wall = Date.now() - started;
		assert.equal(result.probeStatus, "connected", `expected connected, got ${result.probeStatus} err=${JSON.stringify(result.lastError)}`);
		assert.equal(result.lastError, null);
		assert.equal(result.toolCount, 1);
		assert.equal(result.discoveredTools.length, 1);
		assert.equal(result.discoveredTools[0].name, "http_echo");
		assert.equal(result.discoveredTools[0].inputSchemaSummary, "必填: text");
		assert.ok(typeof result.latencyMs === "number" && result.latencyMs >= 0 && result.latencyMs <= wall, "latencyMs must be a real measured duration");
		assert.ok(wall < 5000, `http handshake should finish well within timeout (wall=${wall}ms)`);
		assert.ok(result.lastProbedAt && !Number.isNaN(Date.parse(result.lastProbedAt)));

		// persisted snapshot is readable from the DB row
		const reloaded = dbMod.getMcpServerById(row.id);
		assert.equal(reloaded?.probe_status, "connected");
		assert.equal(reloaded?.last_error_json, "{}");
		const states = manager.listWorkspaceServerStates(defaultWs.id);
		const st = states.find((x: any) => x.server.id === row.id);
		assert.ok(st);
		assert.equal(st.probeStatus, "connected");
		assert.equal(st.connected, true);
		assert.equal(st.toolCount, 1);
	} finally {
		try { child.kill("SIGKILL"); } catch { /* ignore */ }
	}
});

// ── 21. static red lines ──

test("静态红线：provider-manager 保留 x-opencode-session；base.css 保留 @supports scrollbar-width:thin；OpsCanvasFocusContext 相对基线未改", () => {
	const provider = fs.readFileSync(path.join(REPO_ROOT, "server", "provider-manager.ts"), "utf8");
	assert.ok(provider.includes("x-opencode-session"), "provider-manager.ts 必须保留 x-opencode-session");

	const css = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "styles", "base.css"), "utf8");
	assert.ok(css.includes("@supports (-moz-appearance: none)"), "base.css 必须保留 @supports (-moz-appearance: none)");
	assert.ok(css.includes("scrollbar-width: thin"), "base.css 必须保留 scrollbar-width: thin");

	// OpsCanvasFocusContext.ts 相对基线 9775fcf 未改动（git 不可用或浅克隆时跳过）
	try {
		const changed = execFileSync(
			"git",
			["diff", "--name-only", "9775fcf", "--", "client/src/components/ops/OpsCanvasFocusContext.ts"],
			{ cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		);
		assert.equal(changed.trim(), "", "OpsCanvasFocusContext.ts 相对 9775fcf 不得改动");
	} catch (err: any) {
		if (err && (err.code === "ENOENT" || err.status === 128)) return; // git 不可用 → 跳过
		throw err;
	}
});