import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { Agent as UndiciAgent, ProxyAgent as UndiciProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";
import { McpAutoHttpClient, McpHttpError } from "../../hanako/core/mcp/clients/http-client.js";
import { McpStdioClient } from "../../hanako/core/mcp/clients/stdio-client.js";
import type { McpServerRow } from "../db.js";
import { expandPortablePath, resolvePortableCommand } from "../mcp-portable.js";
import type { McpProbeSnapshot } from "../types-mcp.js";
import {
	delay,
	describeError,
	extractWwwAuthenticate,
	hasStaticAuthorizationHeader,
	ignoreExpectedError,
	normalizeTimeout,
	parseArgsJson,
	parseHeadersJson,
	withHardTimeout,
} from "./shared.js";
import { classifyProbeError, failureSnapshot, snapshotFromTools } from "./probe-snapshot.js";
import type { McpClientAdapter, McpToolSchema } from "./types.js";

/** 探测定时与截断上限（真实值，不做假绿灯）。 */
const DEFAULT_STDIO_TIMEOUT_MS = 30_000;
const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
const DEFAULT_STDIO_CALL_TIMEOUT_SEC = 120;
const DEFAULT_HTTP_PROTOCOL_VERSION = "2025-11-25";
const MAX_DETAIL_LINES = 20;
const MAX_LINE_CHARS = 300;
const STDIO_EXIT_WAIT_MS = 300;
const STDIO_KILL_WAIT_MS = 1_500;

// 探测期间的子客户端日志一律静音：噪声由本模块自己采集，避免污染服务端日志。
const noopLogFn = () => {};
const quietLogger = {
	assert: noopLogFn,
	debug: noopLogFn,
	error: noopLogFn,
	info: noopLogFn,
	log: noopLogFn,
	warn: noopLogFn,
} as unknown as Console;

export interface McpAuthHooks {
	getAuthToken: () => Promise<string | null>;
	refreshAuthToken: () => Promise<string | null>;
}

export interface ProbeCapture {
	stderr: string[];
	stdoutNoise: string[];
	noiseCount: number;
	exit: { code: number | null; signal: string | null } | null;
}

export interface StdioClientOpenOptions {
	onClose?: (info: { expected?: boolean; client: McpClientAdapter }) => void;
}

export interface OpenedStdioClient {
	client: McpClientAdapter;
	shutdown: () => Promise<void>;
}

export interface ProbeTransportOptions {
	cwd?: string;
	timeoutMs?: number;
}

export interface ProbeHttpDeps extends McpAuthHooks {
	markOAuthRequired: (err: unknown) => void;
}

function isLoopbackHost(host: string): boolean {
	const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
	return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

function hasOutboundProxyEnv(): boolean {
	return Boolean(
		process.env.HTTPS_PROXY ||
			process.env.https_proxy ||
			process.env.HTTP_PROXY ||
			process.env.http_proxy ||
			process.env.ALL_PROXY ||
			process.env.all_proxy,
	);
}

function getEnvProxyUrlFor(protocol: string): string {
	if (protocol === "https:") {
		return (
			process.env.HTTPS_PROXY ||
			process.env.https_proxy ||
			process.env.HTTP_PROXY ||
			process.env.http_proxy ||
			""
		).trim();
	}
	return (process.env.HTTP_PROXY || process.env.http_proxy || "").trim();
}

// Hosts known to RST Node/OpenSSL's default TLS 1.3 ML-KEM ClientHello (e.g. CDN/WAFs);
// pinned to TLS 1.2 after first recovery so subsequent calls succeed on attempt 1.
const tls12FallbackHosts = new Set<string>();
const mcpDirectDefaultAgent = new UndiciAgent({
	allowH2: false,
	pipelining: 0,
	connect: { timeout: 10_000 },
});
const mcpDirectTls12Agent = new UndiciAgent({
	allowH2: false,
	pipelining: 0,
	keepAliveTimeout: 10,
	connect: { maxVersion: "TLSv1.2", timeout: 10_000 },
});
const mcpProxyTls12Agents = new Map<string, Dispatcher>();

function getProxyTls12Agent(proxyUrl: string): Dispatcher | null {
	if (!/^https?:\/\//i.test(proxyUrl)) return null;
	let agent = mcpProxyTls12Agents.get(proxyUrl);
	if (!agent) {
		agent = new UndiciProxyAgent({
			uri: proxyUrl,
			requestTls: { maxVersion: "TLSv1.2" },
		});
		mcpProxyTls12Agents.set(proxyUrl, agent);
	}
	return agent;
}

function isRetryableNetworkError(err: unknown): boolean {
	if (!err) return false;
	const parts: string[] = [];
	let cur: any = err;
	for (let depth = 0; depth < 4 && cur; depth += 1) {
		if (typeof cur.code === "string") parts.push(cur.code);
		if (typeof cur.name === "string") parts.push(cur.name);
		if (typeof cur.message === "string") parts.push(cur.message);
		cur = cur.cause;
	}
	const combined = parts.join(" ").toLowerCase();
	if (/aborterror|aborted/.test(combined) && !/timeout/.test(combined)) return false;
	return /econnreset|epipe|etimedout|econnrefused|ehostunreach|und_err_socket|und_err_connect_timeout|socket hang up|fetch failed|tls|ssl|eproto|network/.test(
		combined,
	);
}

/**
 * Resilient HTTP fetch for remote MCP & OAuth endpoints:
 * - Loopback addresses always go direct (never routed through system HTTP_PROXY).
 * - Remote HTTPS endpoints retry transient TLS/socket resets (such as OpenSSL 3.5
 *   post-quantum TLS 1.3 ClientHello RSTs by WAFs/CDNs) via TLS 1.2 + optional proxy fallback,
 *   and remember the host so subsequent requests succeed immediately without reset latency.
 */
export function createMcpHttpFetch(): typeof globalThis.fetch {
	return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		let parsed: URL;
		try {
			parsed = new URL(urlStr);
		} catch {
			return globalThis.fetch(input, init);
		}

		const loopback = isLoopbackHost(parsed.hostname);
		const isHttps = parsed.protocol === "https:";
		const hostKey = parsed.hostname.toLowerCase();
		const replayBody =
			init?.body instanceof URLSearchParams ? init.body.toString() : init?.body;

		const buildInit = (dispatcher: Dispatcher, closeConn: boolean): any => {
			const nextInit: any = { ...(init || {}), dispatcher };
			if (replayBody !== undefined) nextInit.body = replayBody;
			if (closeConn) {
				const h = new Headers(init?.headers as HeadersInit | undefined);
				if (!h.has("connection")) h.set("connection", "close");
				nextInit.headers = h;
			}
			return nextInit;
		};

		if (loopback) {
			return (await undiciFetch(urlStr, buildInit(mcpDirectDefaultAgent, false))) as unknown as Response;
		}

		const attempts: Array<{ dispatcher: Dispatcher; tls12: boolean; closeConn: boolean }> = [];
		const proxyUrl = getEnvProxyUrlFor(parsed.protocol);
		const proxyTls12 = proxyUrl ? getProxyTls12Agent(proxyUrl) : null;

		if (isHttps && tls12FallbackHosts.has(hostKey)) {
			attempts.push({ dispatcher: mcpDirectTls12Agent, tls12: true, closeConn: true });
			if (proxyTls12) attempts.push({ dispatcher: proxyTls12, tls12: true, closeConn: true });
			attempts.push({ dispatcher: mcpDirectTls12Agent, tls12: true, closeConn: true });
		} else {
			attempts.push({ dispatcher: mcpDirectDefaultAgent, tls12: false, closeConn: false });
			if (isHttps) {
				attempts.push({ dispatcher: mcpDirectTls12Agent, tls12: true, closeConn: true });
				if (proxyTls12) attempts.push({ dispatcher: proxyTls12, tls12: true, closeConn: true });
				attempts.push({ dispatcher: mcpDirectTls12Agent, tls12: true, closeConn: true });
			} else {
				if (proxyTls12) attempts.push({ dispatcher: proxyTls12, tls12: false, closeConn: true });
				attempts.push({ dispatcher: mcpDirectDefaultAgent, tls12: false, closeConn: true });
			}
		}

		let lastErr: unknown;
		for (let i = 0; i < attempts.length; i += 1) {
			const step = attempts[i];
			try {
				const res = (await undiciFetch(urlStr, buildInit(step.dispatcher, step.closeConn))) as unknown as Response;
				if (isHttps && step.tls12 && i > 0) {
					tls12FallbackHosts.add(hostKey);
				}
				return res;
			} catch (err) {
				lastErr = err;
				if (!isRetryableNetworkError(err) || i === attempts.length - 1) {
					throw err;
				}
				await delay(150 * (i + 1));
			}
		}
		throw lastErr;
	}) as typeof globalThis.fetch;
}

export const defaultMcpHttpFetch = createMcpHttpFetch();

function parseEnvJson(raw: string | undefined): Record<string, string> {
	try {
		const parsed = JSON.parse(raw || "{}");
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: Record<string, string> = {};
		for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof value === "string" && key.trim()) {
				const expanded = expandPortablePath(value, process.env);
				if (expanded) out[key.trim()] = expanded;
			}
		}
		return out;
	} catch {
		return {};
	}
}

const LOOPBACK_ONLY_STDIO_RE = /(?:^|[\s\\/_-])(mcp-reva|reva|ghidra|pwndbg|gdb|x64dbg)(?:$|[\s\\/_.-])/i;
const PROXY_ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"];

export function buildStdioChildEnv(server: McpServerRow): Record<string, string | undefined> {
	const userEnv = parseEnvJson(server.env_json);
	const out: Record<string, string | undefined> = { ...userEnv };

	// Always protect loopback connections (e.g. mcp-reva stdio -> localhost:PORT) from system HTTP_PROXY
	const existingNoProxy = String(
		userEnv.NO_PROXY || userEnv.no_proxy || process.env.NO_PROXY || process.env.no_proxy || "",
	)
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	for (const host of ["127.0.0.1", "localhost", "::1"]) {
		if (!existingNoProxy.some((h) => h.toLowerCase() === host)) existingNoProxy.push(host);
	}
	const mergedNoProxy = existingNoProxy.join(",");
	out.NO_PROXY = mergedNoProxy;
	out.no_proxy = mergedNoProxy;

	const serverSig = `${server.name || ""} ${server.command || ""}`;
	if (LOOPBACK_ONLY_STDIO_RE.test(serverSig)) {
		const userKeysLower = new Set(Object.keys(userEnv).map((k) => k.toLowerCase()));
		for (const key of PROXY_ENV_KEYS) {
			if (!userKeysLower.has(key.toLowerCase())) {
				out[key] = undefined;
			}
		}
	}
	return out;
}

export function isRecoverableMcpDisconnectText(text: string): boolean {
	const s = String(text || "").trim();
	if (!s || s.length > 480) return false;
	return /connection closed|backend not connected|closedresourceerror|mcp server is not running|mcp server exited|all connection attempts failed|epipe|broken pipe|econnreset|socket hang up/i.test(
		s,
	);
}

function resolveHttpProtocolVersion(headers: Record<string, string>): string {
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === "mcp-protocol-version" && v.trim()) return v.trim();
	}
	return DEFAULT_HTTP_PROTOCOL_VERSION;
}

function createLineSplitter(onLine: (line: string) => void) {
	let buffer = "";
	return {
		push(chunk: string): void {
			buffer += chunk;
			let idx = buffer.indexOf("\n");
			while (idx !== -1) {
				const line = buffer.slice(0, idx).replace(/\r$/, "").trim();
				buffer = buffer.slice(idx + 1);
				if (line) onLine(line.slice(0, MAX_LINE_CHARS));
				idx = buffer.indexOf("\n");
			}
			if (buffer.length > MAX_LINE_CHARS * 8) buffer = buffer.slice(-MAX_LINE_CHARS);
		},
		flush(): void {
			const line = buffer.replace(/\r$/, "").trim();
			buffer = "";
			if (line) onLine(line.slice(0, MAX_LINE_CHARS));
		},
	};
}

function isJsonObjectLine(line: string): boolean {
	try {
		const parsed = JSON.parse(line);
		return Boolean(parsed && typeof parsed === "object" && !Array.isArray(parsed));
	} catch {
		return false;
	}
}

/** 给探测用子进程挂 stdout/stderr 观察者（不改动 hanako 客户端自身监听），返回解除函数。 */
function attachProbeObservers(child: unknown, capture: ProbeCapture): Array<() => void> {
	const target = child as
		| {
				stdout?: { on?: (ev: string, fn: (chunk: unknown) => void) => void; off?: (ev: string, fn: (chunk: unknown) => void) => void };
				stderr?: { on?: (ev: string, fn: (chunk: unknown) => void) => void; off?: (ev: string, fn: (chunk: unknown) => void) => void };
				once?: (ev: string, fn: (code: number | null, signal: string | null) => void) => void;
				off?: (ev: string, fn: (code: number | null, signal: string | null) => void) => void;
		  }
		| null
		| undefined;
	if (!target) return [];

	const stdoutSplitter = createLineSplitter((line) => {
		if (isJsonObjectLine(line)) return;
		capture.noiseCount += 1;
		if (capture.stdoutNoise.length < MAX_DETAIL_LINES) capture.stdoutNoise.push(line);
	});
	const stderrSplitter = createLineSplitter((line) => {
		if (capture.stderr.length < MAX_DETAIL_LINES) capture.stderr.push(line);
	});

	const onStdout = (chunk: unknown) => stdoutSplitter.push(String(chunk));
	const onStderr = (chunk: unknown) => stderrSplitter.push(String(chunk));
	const onExit = (code: number | null, signal: string | null) => {
		capture.exit = { code, signal };
		stdoutSplitter.flush();
		stderrSplitter.flush();
	};

	try {
		target.stdout?.on?.("data", onStdout);
		target.stderr?.on?.("data", onStderr);
		target.once?.("exit", onExit);
	} catch (err) {
		console.warn("[mcp:probe] failed to attach stdio observers:", describeError(err));
		return [];
	}

	return [
		() => {
			try {
				target.stdout?.off?.("data", onStdout);
				target.stderr?.off?.("data", onStderr);
				target.off?.("exit", onExit);
			} catch (err) {
				// 进程已销毁：监听随流一并释放（预期内竞态）。
				ignoreExpectedError("mcp.probe.detachObservers", err);
			}
		},
	];
}

function childHasExited(child: any): boolean {
	if (!child) return true;
	// spawn ENOENT（命令不存在）时 pid 为 undefined，永不产生 exit 事件
	if (child.pid == null) return true;
	return child.exitCode != null || child.signalCode != null;
}

async function waitForExit(child: any, ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (childHasExited(child)) return true;
		await delay(50);
	}
	return childHasExited(child);
}

async function taskkillTree(pid: number): Promise<void> {
	await new Promise<void>((resolve) => {
		execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());
	});
}

/**
 * 无条件回收探测用 stdio 子进程：graceful stop → SIGKILL → Windows taskkill /T /F 兜底，
 * 并解除 stdout/stderr/stdin 监听。绝不写入 active。
 */
async function shutdownStdio(client: any, child: any): Promise<void> {
	const pending: Promise<unknown>[] = [];
	try {
		if (child && !childHasExited(child)) {
			pending.push(
				Promise.resolve(client?.stop?.()).catch((err: unknown) => {
					ignoreExpectedError("mcp.stdio.stop", err);
				}),
			);
		}
	} catch (err) {
		// stop() 自身抛错不阻断强杀，但关闭失败需要可观测。
		console.warn("[mcp:stdio] client.stop() failed during shutdown:", describeError(err));
	}

	try {
		child?.stdin?.end?.();
	} catch (err) {
		// stdin 已关闭（预期内）。
		ignoreExpectedError("mcp.stdio.stdinEnd", err);
	}

	if (child) {
		await waitForExit(child, STDIO_EXIT_WAIT_MS);
		if (!childHasExited(child) && process.platform === "win32" && typeof child.pid === "number") {
			await taskkillTree(child.pid);
			await waitForExit(child, STDIO_KILL_WAIT_MS);
		}
		if (!childHasExited(child)) {
			try {
				child.kill("SIGKILL");
			} catch (err) {
				// 进程已退出（预期内）。
				ignoreExpectedError("mcp.stdio.kill", err);
			}
			await waitForExit(child, STDIO_KILL_WAIT_MS);
		}
		try {
			child.stdout?.removeAllListeners?.();
			child.stderr?.removeAllListeners?.();
			child.stdin?.removeAllListeners?.();
			child.removeAllListeners?.();
		} catch (err) {
			// 流已销毁（预期内）。
			ignoreExpectedError("mcp.stdio.removeListeners", err);
		}
	}

	try {
		client.process = null;
		client._closed = true;
	} catch (err) {
		// 客户端已丢弃（预期内）。
		ignoreExpectedError("mcp.stdio.detachClient", err);
	}

	await Promise.race([Promise.all(pending), delay(STDIO_KILL_WAIT_MS)]).catch((err: unknown) => {
		ignoreExpectedError("mcp.stdio.shutdownRace", err);
	});
}

function createStdioClient(
	server: McpServerRow,
	spec: {
		command: string;
		args: string[];
		env: Record<string, string | undefined>;
		timeoutSec: number;
		cwd?: string;
		quiet?: boolean;
	},
	onClose?: (info: { expected?: boolean }) => void,
): McpStdioClient {
	return new McpStdioClient(
		{
			id: server.id,
			name: server.name,
			command: spec.command,
			args: spec.args,
			env: spec.env,
			timeout: spec.timeoutSec,
			cwd: spec.cwd,
		},
		{
			...(spec.quiet ? { log: quietLogger } : {}),
			...(onClose ? { onClose } : {}),
		},
	);
}

/** 建立真实连接用的 stdio 客户端适配器（失败时自行回收子进程并抛出原错误）。 */
export async function openStdioClient(
	server: McpServerRow,
	cwd: string,
	opts: StdioClientOpenOptions = {},
): Promise<OpenedStdioClient> {
	if (!server.command) throw new Error("Missing command for stdio MCP server");
	const args = parseArgsJson(server.args_json);
	const env = buildStdioChildEnv(server);
	let client: McpClientAdapter;
	let childRef: any = null;
	const stdio = createStdioClient(
		server,
		{
			command: expandPortablePath(server.command, process.env),
			args,
			env,
			timeoutSec: DEFAULT_STDIO_CALL_TIMEOUT_SEC,
			cwd,
		},
		({ expected }: { expected?: boolean }) => {
			opts.onClose?.({ expected, client });
		},
	);
	try {
		await stdio.start();
		childRef = stdio.process ?? null;
		client = {
			listTools: async () => (await stdio.listTools()) as McpToolSchema[],
			callTool: async (name, callArgs) => stdio.callTool(name, callArgs),
			close: async () => shutdownStdio(stdio, childRef ?? stdio.process),
		};
		return {
			client,
			shutdown: () => shutdownStdio(stdio, stdio.process),
		};
	} catch (err) {
		await shutdownStdio(stdio, stdio.process).catch((stopErr: unknown) => {
			ignoreExpectedError("mcp.connect.stdioFailureCleanup", stopErr);
		});
		throw err;
	}
}

/** 建立真实连接用的 StreamableHTTP / SSE 自动协商客户端适配器。 */
export async function openHttpClient(server: McpServerRow, hooks: McpAuthHooks): Promise<McpClientAdapter> {
	if (!server.url) throw new Error("Missing URL for HTTP MCP server");
	const headers = parseHeadersJson(server.headers_json);
	const http = new McpAutoHttpClient(
		{
			id: server.id,
			name: server.name,
			url: server.url,
			headers,
			protocolVersion: resolveHttpProtocolVersion(headers),
		},
		{
			fetchImpl: defaultMcpHttpFetch,
			getAuthToken: () => hooks.getAuthToken(),
			refreshAuthToken: () => hooks.refreshAuthToken(),
		},
	);
	await http.start();
	return {
		listTools: async () => (await http.listTools()) as McpToolSchema[],
		callTool: async (name, callArgs) => http.callTool(name, callArgs),
		close: async () => http.stop(),
	};
}

function tcpReachable(host: string, port: number, timeoutMs: number): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		let settled = false;
		let socket: net.Socket;
		const finish = (reachable: boolean) => {
			if (settled) return;
			settled = true;
			try {
				socket.destroy();
			} catch (err) {
				// 已销毁（预期内）。
				ignoreExpectedError("mcp.tcp.destroy", err);
			}
			resolve(reachable);
		};
		try {
			socket = net.connect({ host, port });
		} catch {
			resolve(false);
			return;
		}
		socket.setTimeout(Math.max(200, Math.round(timeoutMs)), () => finish(false));
		socket.once("connect", () => finish(true));
		socket.once("error", () => finish(false));
		socket.once("close", () => finish(false));
	});
}

/** 探活：stdio 子进程握手 + tools/list（不写入 active，探测后无条件回收子进程）。 */
export async function probeStdioTransport(
	server: McpServerRow,
	opts: ProbeTransportOptions,
	startedAt: number,
): Promise<McpProbeSnapshot> {
	const timeoutMs = normalizeTimeout(opts.timeoutMs, DEFAULT_STDIO_TIMEOUT_MS);
	const rawCommand = String(server.command ?? "").trim();
	if (!rawCommand) {
		return failureSnapshot(
			{ category: "invalid_config", message: "配置缺少 command，无法启动 stdio MCP 服务" },
			startedAt,
		);
	}
	if (/^builtin:\/\//i.test(rawCommand)) {
		return failureSnapshot(
			{
				category: "invalid_config",
				message: `命令 ${rawCommand} 需要 SecDeck Handler 内置运行时，宿主进程无法直接拉起`,
				rawDetail: "builtin:// 命令由 Handler 注入的内置运行时执行；本机未启动该运行时，因此不能作为 stdio 子进程探测。",
			},
			startedAt,
		);
	}

	const command = expandPortablePath(rawCommand, process.env);
	const args = parseArgsJson(server.args_json);
	const env = buildStdioChildEnv(server);

	// spawn 前先做无副作用的可解析性检查：Windows 裸命令会经 cmd.exe 包装，
	// 不存在的命令会以 "not recognized ... exit 1" 的形式出现，无法从进程层区分，故在此提前归类 spawn_failed。
	const resolution = resolvePortableCommand(rawCommand, process.env);
	let resolvable = resolution.kind !== "unresolved";
	if (!resolvable && opts.cwd && /[\\/]/.test(command)) {
		try {
			resolvable = fs.existsSync(path.resolve(opts.cwd, command));
		} catch {
			resolvable = false;
		}
	}
	if (!resolvable) {
		return failureSnapshot(
			{
				category: "spawn_failed",
				message: `spawn ${command} ENOENT：命令不存在或不在 PATH 中`,
				rawDetail: `未能解析命令：${command}`,
			},
			startedAt,
		);
	}

	const capture: ProbeCapture = { stderr: [], stdoutNoise: [], noiseCount: 0, exit: null };
	let client: any = null;
	let child: any = null;
	let detach: Array<() => void> = [];

	try {
		client = createStdioClient(server, {
			command,
			args,
			env,
			timeoutSec: Math.ceil(timeoutMs / 1000),
			cwd: opts.cwd,
			quiet: true,
		});
		// start() 在首个 await 之前完成 spawn，因此这里拿到的 process 就是真实子进程
		const startPromise = client.start();
		child = client.process ?? null;
		detach = attachProbeObservers(child, capture);

		const work = (async () => {
			await startPromise;
			const list = await client.listTools();
			return Array.isArray(list) ? (list as McpToolSchema[]) : [];
		})();
		const tools = await withHardTimeout(work, timeoutMs, `MCP stdio 握手（${command}）`);
		const probedAt = new Date().toISOString();
		return snapshotFromTools(tools, Date.now() - startedAt, probedAt);
	} catch (err) {
		const info = classifyProbeError(err, {
			transport: "stdio",
			hasCommand: true,
			stderr: capture.stderr,
			stdoutNoise: capture.stdoutNoise,
			noiseCount: capture.noiseCount,
			exit: capture.exit,
		});
		return failureSnapshot(info, startedAt);
	} finally {
		for (const fn of detach) {
			try {
				fn();
			} catch (err) {
				// 观察者已解除（预期内）。
				ignoreExpectedError("mcp.probe.detach", err);
			}
		}
		// 成功/失败/超时都必须回收子进程，且绝不写入 active
		await shutdownStdio(client, child);
	}
}

/** 探活：HTTP（StreamableHTTP 优先，回退 SSE）+ tools/list（不写入 active，探测后停止客户端）。 */
export async function probeHttpTransport(
	server: McpServerRow,
	opts: ProbeTransportOptions,
	startedAt: number,
	deps: ProbeHttpDeps,
): Promise<McpProbeSnapshot> {
	const timeoutMs = normalizeTimeout(opts.timeoutMs, DEFAULT_HTTP_TIMEOUT_MS);
	const rawUrl = String(server.url ?? "").trim();
	if (!rawUrl) {
		return failureSnapshot(
			{ category: "invalid_config", message: "配置缺少 url，无法连接 HTTP MCP 服务" },
			startedAt,
		);
	}

	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return failureSnapshot(
			{
				category: "invalid_config",
				message: `url 无法解析：${rawUrl}`,
				rawDetail: "HTTP 传输需要绝对地址，例如 http://127.0.0.1:PORT/sse",
			},
			startedAt,
		);
	}

	const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
	const host = parsed.hostname;
	const shouldCheckTcp = isLoopbackHost(host) || !hasOutboundProxyEnv();
	if (shouldCheckTcp) {
		const tcpTimeout = isLoopbackHost(host) ? Math.min(1_500, timeoutMs) : Math.min(4_000, timeoutMs);
		const tcpOk = await tcpReachable(host, port, tcpTimeout);
		if (!tcpOk) {
			return failureSnapshot(
				{
					category: "network_error",
					message: `${host}:${port} 未监听（TCP 连接失败）`,
					rawDetail: `${host}:${port} 未监听`,
				},
				startedAt,
			);
		}
	}

	let client: any = null;
	try {
		const headers = parseHeadersJson(server.headers_json);
		client = new McpAutoHttpClient(
			{
				id: server.id,
				name: server.name,
				url: rawUrl,
				headers,
				protocolVersion: resolveHttpProtocolVersion(headers),
			},
			{
				log: quietLogger,
				fetchImpl: defaultMcpHttpFetch,
				getAuthToken: () => deps.getAuthToken(),
				refreshAuthToken: () => deps.refreshAuthToken(),
			},
		);
		const work = (async () => {
			await client.start();
			const list = await client.listTools();
			return Array.isArray(list) ? (list as McpToolSchema[]) : [];
		})();
		const tools = await withHardTimeout(work, timeoutMs, `MCP HTTP 握手（${rawUrl}）`);
		return snapshotFromTools(tools, Date.now() - startedAt, new Date().toISOString());
	} catch (err) {
		deps.markOAuthRequired(err);
		const info = classifyProbeError(err, { transport: "http", hasUrl: true });
		const wwwAuth = extractWwwAuthenticate(err);
		if (
			info.category === "auth_failed" &&
			!hasStaticAuthorizationHeader(server) &&
			((err instanceof McpHttpError && err.status === 401) || /bearer|resource_metadata/i.test(wwwAuth))
		) {
			info.message = "需要 OAuth 授权登录（HTTP 401），请点击「OAuth 授权」完成连接";
		}
		return failureSnapshot(info, startedAt);
	} finally {
		try {
			await client?.stop?.();
		} catch (err) {
			// stop 失败不影响探测结果（预期内清理竞态）。
			ignoreExpectedError("mcp.probe.http.stop", err);
		}
	}
}
