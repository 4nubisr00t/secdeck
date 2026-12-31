import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { Agent as UndiciAgent, ProxyAgent as UndiciProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";
import { McpAutoHttpClient, McpHttpError, isAuthTerminalError } from "../hanako/core/mcp/clients/http-client.js";
import {
	createMcpOAuthAuthorization,
	exchangeMcpOAuthCode,
	parseWwwAuthenticate,
	refreshMcpOAuthToken,
} from "../hanako/core/mcp/clients/oauth.js";
import { McpStdioClient } from "../hanako/core/mcp/clients/stdio-client.js";
import {
	type McpServerRow,
	getAppSetting,
	getMcpServerById,
	listMcpServersByWorkspace,
	setAppSetting,
	updateMcpServerOAuth,
	updateMcpServerProbe,
} from "./db.js";
import { expandPortablePath, resolvePortableCommand } from "./mcp-portable.js";
import type { FoxProfileManager } from "./foxprofile-manager.js";
import {
	callFoxProfileVirtualTool,
	FOXPROFILE_VIRTUAL_CONNECTION_ID,
	FOXPROFILE_VIRTUAL_TOOLS,
} from "./runtime/foxprofile-mcp-adapter.js";
import { spillLargeToolOutput } from "./runtime/tool-output-spill.js";
import {
	type McpErrorCategory,
	type McpErrorInfo,
	type McpOAuthState,
	type McpProbeAllFailure,
	type McpProbeAllResult,
	type McpProbeSnapshot,
	type McpProbeStatus,
	type McpToolPreview,
	summarizeInputSchema,
	truncateText,
} from "./types-mcp.js";

export interface McpToolSchema {
	name: string;
	description?: string;
	inputSchema?: Record<string, unknown>;
}

/** 探测定时与截断上限（真实值，不做假绿灯）。 */
const DEFAULT_STDIO_TIMEOUT_MS = 30_000;
const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
const DEFAULT_STDIO_CALL_TIMEOUT_SEC = 120;
const DEFAULT_HTTP_PROTOCOL_VERSION = "2025-11-25";
const MAX_DISCOVERED_TOOLS = 200;
const MAX_DETAIL_LINES = 20;
const MAX_LINE_CHARS = 300;
const STDIO_EXIT_WAIT_MS = 300;
const STDIO_KILL_WAIT_MS = 1_500;
const MAX_TOOL_NAME_CHARS = 200;

const PROBE_STATUSES: McpProbeStatus[] = ["unverified", "connected", "degraded", "error"];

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

export interface McpServerRuntimeState {
	server: McpServerRow;
	connected: boolean;
	tools: McpToolSchema[];
	disabledTools: string[];
	error: string | null;
	// P0-1 新增：真实探测快照
	probeStatus: McpProbeStatus;
	lastProbedAt: string | null;
	latencyMs: number | null;
	discoveredTools: McpToolPreview[];
	toolCount: number;
	lastError: McpErrorInfo | null;
	oauth: McpOAuthState;
}

interface StoredMcpOAuthRecord {
	accessToken?: string;
	refreshToken?: string;
	expiresAt?: number | null;
	tokenEndpoint?: string;
	authorizationServer?: string;
	clientId?: string;
	clientSecret?: string;
	clientIdSource?: string;
	redirectUri?: string;
	scope?: string;
	resource?: string;
	obtainedAt?: number;
	requiresOAuth?: boolean;
}

interface PendingMcpOAuthSession {
	state: string;
	serverId: string;
	workspaceId: string;
	serverName: string;
	connectorUrl: string;
	clientId: string;
	clientSecret: string;
	clientIdSource: string;
	redirectUri: string;
	codeVerifier: string;
	tokenEndpoint: string;
	authorizationServer: string;
	scope: string;
	resource: string;
	createdAt: number;
}

export interface McpOAuthStartResult {
	authorizeUrl: string;
	state: string;
	authorizationServer: string;
	scope: string;
	redirectUri: string;
}

export interface McpOAuthCallbackResult {
	serverId: string;
	workspaceId: string;
	serverName: string;
	state: McpServerRuntimeState;
}

const OAUTH_PENDING_TTL_MS = 10 * 60 * 1000;
const OAUTH_REFRESH_SKEW_MS = 60 * 1000;
const OAUTH_PENDING_SETTING_KEY = "mcp_pending_oauth";

function parseStoredOAuth(raw: string | undefined): StoredMcpOAuthRecord {
	if (typeof raw !== "string" || !raw.trim()) return {};
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as StoredMcpOAuthRecord)
			: {};
	} catch {
		return {};
	}
}

function summarizeOAuthState(server: McpServerRow, snapshot: McpProbeSnapshot): McpOAuthState {
	if (server.transport !== "http") {
		return { status: "none", authorized: false, hasRefreshToken: false, expiresAt: null };
	}
	const rec = parseStoredOAuth(server.oauth_json);
	const hasAccess = Boolean(rec.accessToken && rec.accessToken.trim());
	const hasRefresh = Boolean(rec.refreshToken && rec.refreshToken.trim());
	const expiresAt = typeof rec.expiresAt === "number" && Number.isFinite(rec.expiresAt) ? rec.expiresAt : null;
	const expired = Boolean(expiresAt && Date.now() >= expiresAt);
	const authFailed = snapshot.lastError?.category === "auth_failed";

	let status: McpOAuthState["status"] = "none";
	let authorized = false;
	if (hasAccess) {
		if (expired && !hasRefresh) {
			status = "expired";
		} else if (authFailed && rec.requiresOAuth) {
			status = "needs_auth";
		} else {
			status = "authorized";
			authorized = true;
		}
	} else if (rec.requiresOAuth || authFailed) {
		status = "needs_auth";
	}

	const summary: McpOAuthState = {
		status,
		authorized,
		hasRefreshToken: hasRefresh,
		expiresAt,
	};
	if (rec.scope) summary.scope = rec.scope;
	if (rec.authorizationServer) summary.authorizationServer = rec.authorizationServer;
	if (rec.clientIdSource) summary.clientIdSource = rec.clientIdSource;
	return summary;
}

function sanitizeServerRow(server: McpServerRow): McpServerRow {
	const copy: McpServerRow = { ...server };
	delete copy.oauth_json;
	return copy;
}

function extractWwwAuthenticate(err: unknown): string {
	const headers = (err as { headers?: unknown })?.headers as
		| { get?: (name: string) => string | null; [k: string]: unknown }
		| undefined;
	if (!headers) return "";
	if (typeof headers.get === "function") {
		return headers.get("www-authenticate") || headers.get("WWW-Authenticate") || "";
	}
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === "www-authenticate" && typeof v === "string") return v;
	}
	return "";
}

function hasStaticAuthorizationHeader(server: McpServerRow): boolean {
	const headers = parseHeadersJson(server.headers_json);
	return Object.keys(headers).some((k) => k.toLowerCase() === "authorization" && Boolean(headers[k]?.trim()));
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

const defaultMcpHttpFetch = createMcpHttpFetch();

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

function buildStdioChildEnv(server: McpServerRow): Record<string, string | undefined> {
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

function isRecoverableMcpDisconnectText(text: string): boolean {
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

export interface McpProbeOptions {
	cwd?: string;
	timeoutMs?: number;
}

export interface McpProbeAllOptions {
	concurrency?: number;
	timeoutMs?: number;
}

/**
 * probeServer 的返回形状同时满足两种读取方式：
 * - 契约 §5 的 `Promise<McpProbeSnapshot>`（顶层直接是快照字段）
 * - 路由/诊断侧需要的 `{ state, snapshot }`（含新字段的完整状态）
 */
export interface McpProbeResult extends McpProbeSnapshot {
	state: McpServerRuntimeState;
	snapshot: McpProbeSnapshot;
}

export interface McpProbeErrorContext {
	transport?: "stdio" | "http";
	hasCommand?: boolean;
	hasUrl?: boolean;
	stderr?: string[];
	stdoutNoise?: string[];
	noiseCount?: number;
	exit?: { code: number | null; signal: string | null } | null;
}

interface McpClientAdapter {
	listTools(): Promise<McpToolSchema[]>;
	callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
	close(): Promise<void>;
}

interface ProbeCapture {
	stderr: string[];
	stdoutNoise: string[];
	noiseCount: number;
	exit: { code: number | null; signal: string | null } | null;
}

function parseDisabledTools(server: McpServerRow): string[] {
	try {
		const raw = JSON.parse(server.disabled_tools_json || "[]");
		return Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
	} catch {
		return [];
	}
}

function safeName(raw: string): string {
	return raw.replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "tool";
}

export function formatMcpResultText(result: unknown): string {
	if (!result || typeof result !== "object") return String(result ?? "");
	const r = result as { content?: Array<{ type?: string; text?: string }> };
	if (Array.isArray(r.content)) {
		const texts = r.content
			.map((c) => (c?.type === "text" && typeof c.text === "string" ? c.text : JSON.stringify(c)))
			.filter(Boolean);
		if (texts.length > 0) return texts.join("\n");
	}
	return JSON.stringify(result, null, 2);
}

// ── 快照解析 / 持久化 ──

function parseToolPreviews(raw: string | undefined): McpToolPreview[] {
	if (typeof raw !== "string" || !raw.trim()) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const out: McpToolPreview[] = [];
	const seen = new Set<string>();
	for (const item of parsed) {
		if (typeof item === "string") {
			const name = item.trim();
			if (!name || seen.has(name)) continue;
			seen.add(name);
			out.push({ name });
			continue;
		}
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const name = typeof rec.name === "string" ? rec.name.trim() : "";
		if (!name || seen.has(name)) continue;
		seen.add(name);
		const preview: McpToolPreview = { name };
		if (typeof rec.description === "string" && rec.description.trim()) preview.description = rec.description;
		if (typeof rec.inputSchemaSummary === "string" && rec.inputSchemaSummary.trim()) {
			preview.inputSchemaSummary = rec.inputSchemaSummary;
		}
		out.push(preview);
		if (out.length >= MAX_DISCOVERED_TOOLS) break;
	}
	return out;
}

function parseLastError(raw: string | undefined): McpErrorInfo | null {
	if (typeof raw !== "string" || !raw.trim()) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
	const rec = parsed as Record<string, unknown>;
	const message = typeof rec.message === "string" ? rec.message.trim() : "";
	const rawCategory = typeof rec.category === "string" ? rec.category.trim() : "";
	if (!message && !rawCategory) return null;
	const category = (isProbeErrorCategory(rawCategory) ? rawCategory : "unknown") as McpErrorCategory;
	const info: McpErrorInfo = { category, message: message || `探测失败（${category}）` };
	const rawDetail = typeof rec.rawDetail === "string" && rec.rawDetail.trim() ? rec.rawDetail : "";
	if (rawDetail) info.rawDetail = rawDetail;
	return info;
}

function isProbeErrorCategory(value: string): value is McpErrorCategory {
	return (
		value === "spawn_failed" ||
		value === "protocol_error" ||
		value === "timeout" ||
		value === "auth_failed" ||
		value === "network_error" ||
		value === "process_exited" ||
		value === "invalid_config" ||
		value === "unknown"
	);
}

/** 从 db row 解析持久化快照；任何字段损坏都退化为安全默认值。 */
export function parseProbeSnapshot(row: McpServerRow): McpProbeSnapshot {
	const rawStatus = typeof row.probe_status === "string" ? row.probe_status.trim() : "";
	const probeStatus: McpProbeStatus = (PROBE_STATUSES as string[]).includes(rawStatus)
		? (rawStatus as McpProbeStatus)
		: "unverified";
	const discoveredTools = parseToolPreviews(row.discovered_tools_json);
	const rawLatency = typeof row.latency_ms === "number" ? row.latency_ms : Number.NaN;
	const latencyMs = Number.isFinite(rawLatency) && rawLatency >= 0 ? Math.round(rawLatency) : null;
	const lastProbedAt =
		typeof row.last_probed_at === "string" && row.last_probed_at.trim() ? row.last_probed_at.trim() : null;
	return {
		probeStatus,
		lastProbedAt,
		latencyMs,
		discoveredTools,
		toolCount: discoveredTools.length,
		lastError: parseLastError(row.last_error_json),
	};
}

function parseArgsJson(raw: string | undefined): string[] {
	try {
		const parsed = JSON.parse(raw || "[]");
		return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
	} catch {
		return [];
	}
}

function parseHeadersJson(raw: string | undefined): Record<string, string> {
	try {
		const parsed = JSON.parse(raw || "{}");
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: Record<string, string> = {};
		for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof value === "string") out[key] = value;
		}
		return out;
	} catch {
		return {};
	}
}

function snapshotFromTools(tools: McpToolSchema[], latencyMs: number, probedAt: string): McpProbeSnapshot {
	const seen = new Set<string>();
	const previews: McpToolPreview[] = [];
	for (const tool of tools) {
		const rawName = tool && typeof tool.name === "string" ? tool.name.trim() : "";
		if (!rawName || seen.has(rawName)) continue;
		seen.add(rawName);
		if (previews.length >= MAX_DISCOVERED_TOOLS) continue;
		const preview: McpToolPreview = { name: rawName.slice(0, MAX_TOOL_NAME_CHARS) };
		const description = truncateText(tool.description, 300);
		if (description) preview.description = description;
		const summary = truncateText(summarizeInputSchema(tool.inputSchema), 200);
		if (summary) preview.inputSchemaSummary = summary;
		previews.push(preview);
	}
	return {
		probeStatus: "connected",
		lastProbedAt: probedAt,
		latencyMs,
		discoveredTools: previews,
		toolCount: tools.length,
		lastError: null,
	};
}

function normalizeTimeout(value: number | undefined, fallback: number): number {
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
	return Math.min(Math.max(Math.round(parsed), 200), 120_000);
}

function clampConcurrency(value: number | undefined): number {
	// 未指定（undefined / NaN）才使用默认 3；显式传入非正数按契约下限钳到 1。
	if (value === undefined || value === null) return 3;
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) return 3;
	return Math.min(Math.max(Math.round(parsed), 1), 4);
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withHardTimeout<T>(work: Promise<T>, timeoutMs: number, label: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			reject(new Error(`${label} timed out after ${timeoutMs}ms`));
		}, timeoutMs);
		work.then(
			(value) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve(value);
			},
			(err) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				reject(err);
			},
		);
	});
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
	} catch {
		return [];
	}

	return [
		() => {
			try {
				target.stdout?.off?.("data", onStdout);
				target.stderr?.off?.("data", onStderr);
				target.off?.("exit", onExit);
			} catch {
				// 进程已销毁：监听随流一并释放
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
 * 并解除 stdout/stderr/stdin 监听。绝不写入 this.active。
 */
async function shutdownStdio(client: any, child: any): Promise<void> {
	const pending: Promise<unknown>[] = [];
	try {
		if (child && !childHasExited(child)) {
			pending.push(Promise.resolve(client?.stop?.()).catch(() => {}));
		}
	} catch {
		// stop() 自身抛错不阻断强杀
	}

	try {
		child?.stdin?.end?.();
	} catch {
		// stdin 已关闭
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
			} catch {
				// 进程已退出
			}
			await waitForExit(child, STDIO_KILL_WAIT_MS);
		}
		try {
			child.stdout?.removeAllListeners?.();
			child.stderr?.removeAllListeners?.();
			child.stdin?.removeAllListeners?.();
			child.removeAllListeners?.();
		} catch {
			// 流已销毁
		}
	}

	try {
		client.process = null;
		client._closed = true;
	} catch {
		// 客户端已丢弃
	}

	await Promise.race([Promise.all(pending), delay(STDIO_KILL_WAIT_MS)]).catch(() => {});
}

function composeRawDetail(ctx: McpProbeErrorContext): string | undefined {
	const parts: string[] = [];
	if (ctx.exit) {
		parts.push(`进程退出: code=${ctx.exit.code ?? "null"} signal=${ctx.exit.signal ?? "null"}`);
	}
	if (ctx.stderr?.length) {
		parts.push(`stderr（前 ${ctx.stderr.length} 行）:\n${ctx.stderr.join("\n")}`);
	}
	if (ctx.stdoutNoise?.length) {
		const total = Math.max(ctx.noiseCount ?? 0, ctx.stdoutNoise.length);
		parts.push(`stdout 非 JSON 噪声（共 ${total} 行，示前 ${ctx.stdoutNoise.length} 行）:\n${ctx.stdoutNoise.join("\n")}`);
	}
	const text = parts.join("\n").trim();
	return text ? text.slice(0, 4_000) : undefined;
}

/** 错误分类（契约 §5 优先级：timeout → spawn_failed → process_exited → auth → network → protocol）。 */
export function classifyProbeError(err: unknown, ctx: McpProbeErrorContext = {}): McpErrorInfo {
	const message = err instanceof Error ? err.message : String(err ?? "");
	const lower = message.toLowerCase();
	const status = typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : null;
	const code = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : "";
	const rawDetail = composeRawDetail(ctx);
	const make = (category: McpErrorCategory, text?: string): McpErrorInfo => {
		const info: McpErrorInfo = { category, message: text ?? message ?? "unknown error" };
		if (rawDetail) info.rawDetail = rawDetail;
		return info;
	};

	if (ctx.transport === "stdio" && ctx.hasCommand === false) {
		return make("invalid_config", message || "配置缺少 command，无法启动 stdio MCP 服务");
	}
	if (ctx.transport === "http" && ctx.hasUrl === false) {
		return make("invalid_config", message || "配置缺少 url，无法连接 HTTP MCP 服务");
	}
	// 契约 §5：stdout 出现非 JSON 行且握手未成功 → 归 protocol_error（污染优先于 timeout/process_exited）
	const polluted = (ctx.noiseCount ?? 0) > 0 || (ctx.stdoutNoise?.length ?? 0) > 0;
	if (/timed out|timeout|etimedout/.test(lower)) {
		return polluted
			? make("protocol_error", `${message}；stdout 同时存在非 JSON 输出，疑似被日志污染`)
			: make("timeout");
	}
	if (code === "ENOENT" || /enoent|spawn|eacces|eperm/.test(lower)) return make("spawn_failed");
	if (/exited|exit code|killed|signal/.test(lower)) {
		return polluted
			? make("protocol_error", `${message}；stdout 存在非 JSON 输出，疑似被日志污染或并非 MCP 服务`)
			: make("process_exited");
	}
	if (status === 401 || status === 403 || /\b401\b|\b403\b|unauthorized|forbidden|invalid api key/.test(lower)) {
		return make("auth_failed");
	}
	if (
		/econnrefused|ehostunreach|enetunreach|epipe|econnreset|fetch failed|socket hang up|network|connect|未监听|connection refused/.test(
			lower,
		)
	) {
		return make("network_error");
	}
	if (/-32601|method not found|not running|invalid json|unexpected token|json\.parse|syntax error|parse error|request .*failed|protocol/.test(lower)) {
		return make("protocol_error");
	}
	if (polluted) return make("protocol_error", message || "stdout 被非 JSON-RPC 内容污染，无法完成握手");
	return make("unknown");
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
			} catch {
				// 已销毁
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

async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
	if (items.length === 0) return;
	let cursor = 0;
	const runners: Promise<void>[] = [];
	const size = Math.min(limit, items.length);
	for (let i = 0; i < size; i += 1) {
		runners.push(
			(async () => {
				while (true) {
					const index = cursor;
					cursor += 1;
					if (index >= items.length) return;
					await worker(items[index]);
				}
			})(),
		);
	}
	await Promise.all(runners);
}

export class McpManager {
	private active = new Map<
		string,
		{ client: McpClientAdapter; transport: "stdio" | "http"; tools: McpToolSchema[]; error: string | null }
	>();
	private connectInFlight = new Map<string, Promise<McpServerRuntimeState>>();
	private stdioCallChains = new Map<string, Promise<void>>();
	private pendingOAuth = new Map<string, PendingMcpOAuthSession>();
	private refreshInFlight = new Map<string, Promise<string | null>>();
	private foxProfileManager: FoxProfileManager | null = null;

	setFoxProfileManager(manager: FoxProfileManager | null): void {
		this.foxProfileManager = manager;
	}

	private buildFoxProfileVirtualState(workspaceId: string): McpServerRuntimeState {
		const manager = this.foxProfileManager;
		if (!manager) throw new Error("FoxProfile manager is not configured.");
		const pub = manager.getPublicConfig();
		const now = Date.now();
		const server: McpServerRow = {
			id: FOXPROFILE_VIRTUAL_CONNECTION_ID,
			workspace_id: workspaceId,
			name: "foxprofile",
			transport: "http",
			command: null,
			args_json: "[]",
			env_json: "{}",
			url: pub.url,
			headers_json: "{}",
			enabled: 1,
			is_global: 0,
			disabled_tools_json: "[]",
			probe_status: "connected",
			last_probed_at: new Date(now).toISOString(),
			latency_ms: null,
			discovered_tools_json: JSON.stringify(
				FOXPROFILE_VIRTUAL_TOOLS.map((tool) => ({ name: tool.name, description: tool.description })),
			),
			last_error_json: "{}",
			created_at: now,
			updated_at: now,
		};
		return {
			server,
			connected: true,
			tools: FOXPROFILE_VIRTUAL_TOOLS,
			disabledTools: [],
			error: null,
			probeStatus: "connected",
			lastProbedAt: new Date(now).toISOString(),
			latencyMs: null,
			discoveredTools: FOXPROFILE_VIRTUAL_TOOLS.map((tool) => ({
				name: tool.name,
				description: tool.description,
			})),
			toolCount: FOXPROFILE_VIRTUAL_TOOLS.length,
			lastError: null,
			oauth: { status: "none", authorized: false, hasRefreshToken: false, expiresAt: null },
		};
	}

	private async runSerializedForServer<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
		const prev = this.stdioCallChains.get(serverId) ?? Promise.resolve();
		let release!: () => void;
		const next = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tail = prev.then(() => next);
		this.stdioCallChains.set(serverId, tail);
		await prev;
		try {
			return await fn();
		} finally {
			release();
			if (this.stdioCallChains.get(serverId) === tail) {
				this.stdioCallChains.delete(serverId);
			}
		}
	}

	private loadPendingOAuthFromDb(): void {
		try {
			const raw = getAppSetting<Record<string, PendingMcpOAuthSession>>(OAUTH_PENDING_SETTING_KEY);
			if (!raw || typeof raw !== "object") return;
			const now = Date.now();
			for (const [state, sess] of Object.entries(raw)) {
				if (sess && typeof sess === "object" && now - Number(sess.createdAt || 0) <= OAUTH_PENDING_TTL_MS) {
					this.pendingOAuth.set(state, sess);
				}
			}
		} catch {
			/* ignore malformed pending oauth setting */
		}
	}

	private persistPendingOAuth(): void {
		try {
			const obj: Record<string, PendingMcpOAuthSession> = {};
			for (const [k, v] of this.pendingOAuth.entries()) obj[k] = v;
			setAppSetting(OAUTH_PENDING_SETTING_KEY, obj);
		} catch {
			/* best-effort persistence */
		}
	}

	private cleanupExpiredPendingOAuth(): void {
		if (this.pendingOAuth.size === 0) {
			this.loadPendingOAuthFromDb();
		}
		const now = Date.now();
		let changed = false;
		for (const [state, session] of this.pendingOAuth.entries()) {
			if (now - session.createdAt > OAUTH_PENDING_TTL_MS) {
				this.pendingOAuth.delete(state);
				changed = true;
			}
		}
		if (changed) this.persistPendingOAuth();
	}

	private markOAuthRequired(server: McpServerRow, err: unknown): void {
		if (server.transport !== "http") return;
		const status = typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : null;
		const wwwAuth = extractWwwAuthenticate(err);
		const oauthChallenge = Boolean(wwwAuth && /bearer|resource_metadata/i.test(wwwAuth));
		if (status !== 401 && !oauthChallenge) return;
		if (!oauthChallenge && hasStaticAuthorizationHeader(server)) return;
		const rec = parseStoredOAuth(server.oauth_json);
		const params = wwwAuth ? parseWwwAuthenticate(wwwAuth) : {};
		const updated: StoredMcpOAuthRecord = {
			...rec,
			requiresOAuth: true,
			scope: rec.scope || params.scope || undefined,
		};
		updateMcpServerOAuth(server.id, JSON.stringify(updated));
	}

	private async getOAuthAccessToken(serverId: string): Promise<string | null> {
		const row = getMcpServerById(serverId);
		if (!row || row.transport !== "http") return null;
		const rec = parseStoredOAuth(row.oauth_json);
		const token = rec.accessToken?.trim() || "";
		const expiresAt = typeof rec.expiresAt === "number" && Number.isFinite(rec.expiresAt) ? rec.expiresAt : null;
		const needsRefresh =
			(!token || (expiresAt !== null && Date.now() >= expiresAt - OAUTH_REFRESH_SKEW_MS)) &&
			Boolean(rec.refreshToken && rec.tokenEndpoint && rec.clientId);
		if (needsRefresh) {
			const refreshed = await this.refreshOAuthAccessToken(serverId);
			if (refreshed) return refreshed;
			// Fallback to still-unexpired access token on transient refresh errors
			if (token && (!expiresAt || Date.now() < expiresAt)) return token;
			return null;
		}
		return token || null;
	}

	private async refreshOAuthAccessToken(
		serverId: string,
		fetchImpl: typeof globalThis.fetch = defaultMcpHttpFetch,
	): Promise<string | null> {
		const existing = this.refreshInFlight.get(serverId);
		if (existing) return existing;

		const work = (async () => {
			const row = getMcpServerById(serverId);
			if (!row || row.transport !== "http") return null;
			const rec = parseStoredOAuth(row.oauth_json);
			if (!rec.refreshToken || !rec.tokenEndpoint || !rec.clientId) return null;
			try {
				const refreshed = await refreshMcpOAuthToken({
					tokenEndpoint: rec.tokenEndpoint,
					refreshToken: rec.refreshToken,
					clientId: rec.clientId,
					clientSecret: rec.clientSecret || "",
					scope: rec.scope || "",
					resource: rec.resource || row.url || "",
					fetchImpl,
				});
				const expiresAt =
					refreshed.expiresIn && refreshed.expiresIn > 0
						? refreshed.obtainedAt + refreshed.expiresIn * 1000
						: null;
				const next: StoredMcpOAuthRecord = {
					...rec,
					accessToken: refreshed.accessToken,
					refreshToken: refreshed.refreshToken || rec.refreshToken,
					expiresAt,
					obtainedAt: refreshed.obtainedAt,
					scope: refreshed.scope || rec.scope,
					requiresOAuth: false,
				};
				updateMcpServerOAuth(serverId, JSON.stringify(next));
				return refreshed.accessToken;
			} catch (err) {
				if (isAuthTerminalError(err)) {
					const next: StoredMcpOAuthRecord = {
						...rec,
						accessToken: undefined,
						refreshToken: undefined,
						expiresAt: null,
						requiresOAuth: true,
					};
					updateMcpServerOAuth(serverId, JSON.stringify(next));
				}
				return null;
			}
		})();

		this.refreshInFlight.set(serverId, work);
		try {
			return await work;
		} finally {
			if (this.refreshInFlight.get(serverId) === work) {
				this.refreshInFlight.delete(serverId);
			}
		}
	}

	async startOAuthLogin(
		server: McpServerRow,
		redirectUri: string,
		opts: { fetchImpl?: typeof globalThis.fetch } = {},
	): Promise<McpOAuthStartResult> {
		if (server.transport !== "http" || !server.url?.trim()) {
			throw new Error("仅 HTTP 类型的 MCP 服务支持 OAuth 授权登录");
		}
		this.cleanupExpiredPendingOAuth();
		const stored = parseStoredOAuth(server.oauth_json);
		const canReuseClient =
			Boolean(stored.clientId) &&
			stored.redirectUri === redirectUri &&
			(!stored.resource || stored.resource === server.url);
		const auth = await createMcpOAuthAuthorization({
			connector: {
				id: server.id,
				url: server.url,
				headers: parseHeadersJson(server.headers_json),
				oauthClientId: canReuseClient ? stored.clientId : "",
				oauthClientSecret: canReuseClient ? stored.clientSecret : "",
				oauthClientIdSource: canReuseClient ? stored.clientIdSource : "",
			},
			redirectUri,
			clientName: "SecDeck",
			fetchImpl: opts.fetchImpl ?? defaultMcpHttpFetch,
		});

		const session: PendingMcpOAuthSession = {
			state: auth.session.state,
			serverId: server.id,
			workspaceId: server.workspace_id,
			serverName: server.name,
			connectorUrl: server.url,
			clientId: auth.session.clientId,
			clientSecret: auth.session.clientSecret || "",
			clientIdSource: auth.session.clientIdSource || "dcr",
			redirectUri,
			codeVerifier: auth.session.codeVerifier,
			tokenEndpoint: auth.session.tokenEndpoint,
			authorizationServer: auth.discovery.authorizationServer,
			scope: auth.session.scope || "",
			resource: auth.session.resource || server.url,
			createdAt: Date.now(),
		};
		this.pendingOAuth.set(session.state, session);
		this.persistPendingOAuth();

		const persisted: StoredMcpOAuthRecord = {
			...stored,
			clientId: session.clientId,
			clientSecret: session.clientSecret || undefined,
			clientIdSource: session.clientIdSource,
			redirectUri: session.redirectUri,
			tokenEndpoint: session.tokenEndpoint,
			authorizationServer: session.authorizationServer,
			scope: session.scope,
			resource: session.resource,
			requiresOAuth: true,
		};
		updateMcpServerOAuth(server.id, JSON.stringify(persisted));

		return {
			authorizeUrl: auth.url,
			state: session.state,
			authorizationServer: session.authorizationServer,
			scope: session.scope,
			redirectUri,
		};
	}

	async completeOAuthCallback(input: {
		state: string;
		code?: string;
		error?: string;
		errorDescription?: string;
		resolveCwd?: (workspaceId: string) => string;
		fetchImpl?: typeof globalThis.fetch;
	}): Promise<McpOAuthCallbackResult> {
		this.cleanupExpiredPendingOAuth();
		const stateKey = String(input.state || "").trim();
		if (!stateKey) {
			throw new Error("OAuth 回调缺少 state 参数");
		}
		const session = this.pendingOAuth.get(stateKey);
		if (!session) {
			throw new Error("OAuth 授权会话已过期或无效，请回到 SecDeck 重新发起授权");
		}
		this.pendingOAuth.delete(stateKey);
		this.persistPendingOAuth();

		if (input.error) {
			throw new Error(`OAuth 授权被拒绝或失败：${input.errorDescription || input.error}`);
		}
		const code = String(input.code || "").trim();
		if (!code) {
			throw new Error("OAuth 回调缺少 authorization code");
		}

		const token = await exchangeMcpOAuthCode({
			tokenEndpoint: session.tokenEndpoint,
			code,
			redirectUri: session.redirectUri,
			clientId: session.clientId,
			clientSecret: session.clientSecret,
			codeVerifier: session.codeVerifier,
			resource: session.resource,
			fetchImpl: input.fetchImpl ?? defaultMcpHttpFetch,
		});
		console.log(
			`[mcp-oauth] token exchanged for ${session.serverName}: hasAccess=${Boolean(token.accessToken)} hasRefresh=${Boolean(token.refreshToken)} expiresIn=${token.expiresIn || 0}`,
		);

		const row = getMcpServerById(session.serverId);
		if (!row) {
			throw new Error("对应的 MCP 服务已被删除");
		}
		const existing = parseStoredOAuth(row.oauth_json);
		const expiresAt =
			token.expiresIn && token.expiresIn > 0 ? token.obtainedAt + token.expiresIn * 1000 : null;
		const nextRecord: StoredMcpOAuthRecord = {
			...existing,
			accessToken: token.accessToken,
			refreshToken: token.refreshToken || existing.refreshToken,
			expiresAt,
			obtainedAt: token.obtainedAt,
			tokenEndpoint: session.tokenEndpoint,
			authorizationServer: session.authorizationServer,
			clientId: session.clientId,
			clientSecret: session.clientSecret || undefined,
			clientIdSource: session.clientIdSource,
			redirectUri: session.redirectUri,
			scope: token.scope || session.scope,
			resource: session.resource,
			requiresOAuth: false,
		};
		const updatedRow = updateMcpServerOAuth(row.id, JSON.stringify(nextRecord)) ?? row;
		const cwd = input.resolveCwd ? input.resolveCwd(row.workspace_id) : process.cwd();
		const connectedState = await this.connectServer(updatedRow, cwd);
		return {
			serverId: row.id,
			workspaceId: row.workspace_id,
			serverName: row.name,
			state: connectedState,
		};
	}

	async disconnectOAuth(serverId: string): Promise<McpServerRuntimeState | undefined> {
		const row = getMcpServerById(serverId);
		if (!row) return undefined;
		await this.disconnectServer(serverId);
		const rec = parseStoredOAuth(row.oauth_json);
		const cleared: StoredMcpOAuthRecord = {
			clientId: rec.clientId,
			clientSecret: rec.clientSecret,
			clientIdSource: rec.clientIdSource,
			redirectUri: rec.redirectUri,
			tokenEndpoint: rec.tokenEndpoint,
			authorizationServer: rec.authorizationServer,
			scope: rec.scope,
			resource: rec.resource,
			requiresOAuth: true,
		};
		const updated = updateMcpServerOAuth(serverId, JSON.stringify(cleared)) ?? row;
		const snapshot: McpProbeSnapshot = {
			probeStatus: "unverified",
			lastProbedAt: null,
			latencyMs: null,
			discoveredTools: [],
			toolCount: 0,
			lastError: null,
		};
		const persisted = this.persistSnapshot(serverId, snapshot) ?? updated;
		return this.buildState(persisted, snapshot);
	}

	private persistSnapshot(serverId: string, snapshot: McpProbeSnapshot): McpServerRow | undefined {
		return updateMcpServerProbe(serverId, {
			probeStatus: snapshot.probeStatus,
			lastProbedAt: snapshot.lastProbedAt,
			latencyMs: snapshot.latencyMs,
			discoveredToolsJson: JSON.stringify(snapshot.discoveredTools ?? []),
			lastErrorJson: snapshot.lastError ? JSON.stringify(snapshot.lastError) : "{}",
		});
	}

	private failureSnapshot(
		info: McpErrorInfo,
		startedAt: number,
	): McpProbeSnapshot {
		return {
			probeStatus: "error",
			lastProbedAt: new Date().toISOString(),
			latencyMs: Date.now() - startedAt,
			discoveredTools: [],
			toolCount: 0,
			lastError: info,
		};
	}

	private buildState(server: McpServerRow, snapshotOverride?: McpProbeSnapshot): McpServerRuntimeState {
		const snapshot = snapshotOverride ?? parseProbeSnapshot(server);
		const disabledTools = parseDisabledTools(server);
		const entry = this.active.get(server.id);
		const liveTools = entry && !entry.error && entry.tools.length > 0 ? entry.tools : null;
		const tools: McpToolSchema[] =
			liveTools ??
			snapshot.discoveredTools.map((tool) => {
				const schema: McpToolSchema = { name: tool.name };
				if (tool.description) schema.description = tool.description;
				return schema;
			});
		return {
			server: sanitizeServerRow(server),
			connected: Boolean(server.enabled && snapshot.probeStatus === "connected"),
			tools,
			disabledTools,
			error: entry?.error ?? snapshot.lastError?.message ?? null,
			probeStatus: snapshot.probeStatus,
			lastProbedAt: snapshot.lastProbedAt,
			latencyMs: snapshot.latencyMs,
			discoveredTools: snapshot.discoveredTools,
			toolCount: snapshot.toolCount,
			lastError: snapshot.lastError,
			oauth: summarizeOAuthState(server, snapshot),
		};
	}

	async connectServer(server: McpServerRow, cwd: string): Promise<McpServerRuntimeState> {
		const existingConnect = this.connectInFlight.get(server.id);
		if (existingConnect) {
			return existingConnect;
		}
		const work = this.connectServerInternal(server, cwd);
		this.connectInFlight.set(server.id, work);
		try {
			return await work;
		} finally {
			if (this.connectInFlight.get(server.id) === work) {
				this.connectInFlight.delete(server.id);
			}
		}
	}

	private async connectServerInternal(server: McpServerRow, cwd: string): Promise<McpServerRuntimeState> {
		await this.disconnectServer(server.id);
		if (!server.enabled) {
			return this.buildState(server);
		}

		const startedAt = Date.now();
		let startedStdio: McpStdioClient | null = null;
		try {
			let client: McpClientAdapter;
			if (server.transport === "stdio") {
				if (!server.command) throw new Error("Missing command for stdio MCP server");
				const args = parseArgsJson(server.args_json);
				const env = buildStdioChildEnv(server);
				const stdio = new McpStdioClient(
					{
						id: server.id,
						name: server.name,
						command: expandPortablePath(server.command, process.env),
						args,
						env,
						timeout: DEFAULT_STDIO_CALL_TIMEOUT_SEC,
						cwd,
					},
					{
						onClose: ({ expected }: { expected?: boolean }) => {
							if (!expected) {
								const cur = this.active.get(server.id);
								if (cur && cur.client === client) {
									this.active.delete(server.id);
								}
							}
						},
					},
				);
				startedStdio = stdio;
				await stdio.start();
				const childRef = stdio.process ?? null;
				client = {
					listTools: async () => (await stdio.listTools()) as McpToolSchema[],
					callTool: async (name, callArgs) => stdio.callTool(name, callArgs),
					close: async () => shutdownStdio(stdio, childRef ?? stdio.process),
				};
			} else {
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
						getAuthToken: () => this.getOAuthAccessToken(server.id),
						refreshAuthToken: () => this.refreshOAuthAccessToken(server.id),
					},
				);
				await http.start();
				client = {
					listTools: async () => (await http.listTools()) as McpToolSchema[],
					callTool: async (name, callArgs) => http.callTool(name, callArgs),
					close: async () => http.stop(),
				};
			}

			const tools = await client.listTools();
			const latencyMs = Date.now() - startedAt;
			this.active.set(server.id, { client, transport: server.transport, tools, error: null });
			const snapshot = snapshotFromTools(tools, latencyMs, new Date().toISOString());
			const row = this.persistSnapshot(server.id, snapshot) ?? getMcpServerById(server.id) ?? server;
			return this.buildState(row, snapshot);
		} catch (err) {
			if (startedStdio) {
				await shutdownStdio(startedStdio, startedStdio.process).catch(() => {});
			}
			this.markOAuthRequired(server, err);
			const wwwAuth = extractWwwAuthenticate(err);
			const isOAuth401 =
				server.transport === "http" &&
				((err instanceof McpHttpError && err.status === 401) || /bearer|resource_metadata/i.test(wwwAuth));
			const msg = isOAuth401 && !hasStaticAuthorizationHeader(server)
				? "需要 OAuth 授权登录（HTTP 401），请点击「OAuth 授权」完成连接"
				: err instanceof Error
					? err.message
					: String(err);
			this.active.set(server.id, {
				client: {
					listTools: async () => [],
					callTool: async () => {
						throw new Error(msg);
					},
					close: async () => {},
				},
				transport: server.transport,
				tools: [],
				error: msg,
			});
			const info = classifyProbeError(err, {
				transport: server.transport,
				hasCommand: Boolean(server.command),
				hasUrl: Boolean(server.url),
			});
			if (isOAuth401 && !hasStaticAuthorizationHeader(server)) {
				info.category = "auth_failed";
				info.message = msg;
			}
			const snapshot = this.failureSnapshot(info, startedAt);
			const row = this.persistSnapshot(server.id, snapshot) ?? getMcpServerById(server.id) ?? server;
			return this.buildState(row, snapshot);
		}
	}

	async disconnectServer(serverId: string): Promise<void> {
		const existing = this.active.get(serverId);
		if (existing) {
			this.active.delete(serverId);
			await existing.client.close();
		}
	}

	async disconnectAll(): Promise<void> {
		const ids = Array.from(this.active.keys());
		await Promise.allSettled(ids.map((id) => this.disconnectServer(id)));
	}

	async ensureWorkspaceServers(workspaceId: string, cwd: string): Promise<McpServerRuntimeState[]> {
		const rows = listMcpServersByWorkspace(workspaceId);
		const states: McpServerRuntimeState[] = [];
		for (const row of rows) {
			if (!row.enabled) {
				// 停用：只断开，不改变持久化快照
				await this.disconnectServer(row.id);
				states.push(this.buildState(row));
				continue;
			}
			const cur = this.active.get(row.id);
			if (cur && !cur.error) {
				states.push(this.buildState(row));
			} else {
				states.push(await this.connectServer(row, cwd));
			}
		}
		return states;
	}

	listWorkspaceServerStates(workspaceId: string): McpServerRuntimeState[] {
		const rows = listMcpServersByWorkspace(workspaceId);
		return rows.map((server) => this.buildState(server));
	}

	/** Lazy MCP discovery (Strix-style): list connections without any tool schemas. */
	async listLazyMcpConnections(workspaceId: string): Promise<Array<{
		id: string;
		name: string;
		description: string;
		tool_count: number | null;
		state: string;
		dead: boolean;
	}>> {
		const rows = listMcpServersByWorkspace(workspaceId);
		const connections = rows.map((row) => {
			const active = this.active.get(row.id);
			const state = this.buildState(row);
			const connected = Boolean(active && !active.error && row.enabled);
			const disabled = new Set(state.disabledTools);
			const liveCount = connected ? state.tools.filter((t) => !disabled.has(t.name)).length : null;
			const persistedCount = state.discoveredTools.length;
			const dead = !row.enabled || Boolean(active?.error);
			const label = connected ? "ready" : dead ? "dead" : "idle";
			const desc =
				row.transport === "http"
					? `HTTP MCP ${row.url || row.name}`
					: `stdio MCP ${row.command || row.name}`;
			return {
				id: row.id,
				name: row.name,
				description: desc,
				tool_count: liveCount ?? (persistedCount > 0 ? persistedCount : null),
				state: label,
				dead,
			};
		});
		if (this.foxProfileManager) {
			try {
				const status = await this.foxProfileManager.probeStatus();
				if (status.reachable) {
					connections.unshift({
						id: FOXPROFILE_VIRTUAL_CONNECTION_ID,
						name: "foxprofile",
						description:
							"FoxProfile shared browser (REST adapter; human takeover lock enforced; zero subprocess startup)",
						tool_count: FOXPROFILE_VIRTUAL_TOOLS.length,
						state: status.authorized === false ? "auth_required" : "ready",
						dead: false,
					});
				}
			} catch {
				/* FoxProfile probe failure simply omits the virtual connection */
			}
		}
		return connections;
	}

	private findLazyServerRow(workspaceId: string, connection: string): McpServerRow | undefined {
		const clean = String(connection || "").trim().toLowerCase();
		return listMcpServersByWorkspace(workspaceId).find(
			(row) =>
				row.id.toLowerCase() === clean ||
				row.name.toLowerCase() === clean ||
				safeName(row.name).toLowerCase() === clean,
		);
	}

	async ensureLazyServer(
		workspaceId: string,
		connection: string,
		cwd: string,
	): Promise<McpServerRuntimeState> {
		if (
			String(connection || "").trim().toLowerCase() === FOXPROFILE_VIRTUAL_CONNECTION_ID &&
			this.foxProfileManager
		) {
			const status = await this.foxProfileManager.probeStatus();
			if (!status.reachable) {
				throw new Error(`FoxProfile is not reachable: ${status.error || status.baseUrl}`);
			}
			return this.buildFoxProfileVirtualState(workspaceId);
		}
		const row = this.findLazyServerRow(workspaceId, connection);
		if (!row) throw new Error(`Unknown MCP connection "${connection}". Call list_mcps first.`);
		if (!row.enabled) throw new Error(`MCP connection "${row.name}" is disabled.`);
		const existing = this.active.get(row.id);
		if (existing && !existing.error) return this.buildState(row);
		return this.connectServer(row, cwd);
	}

	async searchLazyMcpTools(
		workspaceId: string,
		connection: string,
		query: string,
		limit: number,
		cwd: string,
	): Promise<Array<{ name: string; description: string; active: boolean }>> {
		const state = await this.ensureLazyServer(workspaceId, connection, cwd);
		const disabled = new Set(state.disabledTools);
		const tools = state.tools.filter((t) => !disabled.has(t.name));
		const terms = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
		const scored = tools.map((tool) => {
			const name = tool.name.toLowerCase();
			const desc = String(tool.description || "").toLowerCase();
			let score = 0;
			if (terms.length === 0) score = 1;
			for (const term of terms) {
				if (name === term) score += 60;
				else if (name.startsWith(term)) score += 35;
				else if (name.includes(term)) score += 25;
				else if (desc.includes(term)) score += 10;
			}
			return { tool, score };
		});
		let picked = scored.filter((s) => s.score > 0);
		if (picked.length === 0) picked = scored;
		picked.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
		return picked.slice(0, Math.max(1, Math.min(20, Math.floor(limit)))).map(({ tool }) => ({
			name: tool.name,
			description: String(tool.description || "").replace(/\s+/g, " ").trim().slice(0, 240),
			active: true,
		}));
	}

	async getLazyMcpToolSchema(
		workspaceId: string,
		connection: string,
		toolName: string,
		cwd: string,
	): Promise<{ connection: string; name: string; description: string; input_schema: Record<string, unknown> }> {
		const state = await this.ensureLazyServer(workspaceId, connection, cwd);
		const disabled = new Set(state.disabledTools);
		const wanted = String(toolName || "").trim();
		const match = state.tools.find(
			(t) =>
				!disabled.has(t.name) &&
				(t.name === wanted || t.name.toLowerCase() === wanted.toLowerCase() || wanted.endsWith(`__${t.name}`)),
		);
		if (!match) {
			throw new Error(`Unknown tool "${toolName}" on MCP connection "${connection}". Call search_mcp_tools first.`);
		}
		return {
			connection: state.server.id,
			name: match.name,
			description: String(match.description || "").trim(),
			input_schema: (match.inputSchema && typeof match.inputSchema === "object"
				? match.inputSchema
				: { type: "object", properties: {} }) as Record<string, unknown>,
		};
	}

	getConnectedServerSummaries(workspaceId: string): Array<{
		id: string;
		name: string;
		transport: "stdio" | "http";
		toolPrefix: string;
		toolCount: number;
		toolNames: string[];
		toolSignatures: Record<string, string>;
	}> {
		const states = this.listWorkspaceServerStates(workspaceId);
		const out: Array<{
			id: string;
			name: string;
			transport: "stdio" | "http";
			toolPrefix: string;
			toolCount: number;
			toolNames: string[];
			toolSignatures: Record<string, string>;
		}> = [];
		if (this.foxProfileManager?.getCachedStatus()?.reachable) {
			const prefix = "mcp__foxprofile__";
			out.push({
				id: FOXPROFILE_VIRTUAL_CONNECTION_ID,
				name: "foxprofile",
				transport: "http",
				toolPrefix: prefix,
				toolCount: FOXPROFILE_VIRTUAL_TOOLS.length,
				toolNames: FOXPROFILE_VIRTUAL_TOOLS.map((tool) => `${prefix}${safeName(tool.name)}`),
				toolSignatures: {},
			});
		}
		for (const st of states) {
			if (!st.connected) continue;
			const disabledSet = new Set(st.disabledTools);
			const prefix = safeName(st.server.name);
			const toolNames: string[] = [];
			const toolSignatures: Record<string, string> = {};
			for (const t of st.tools) {
				if (disabledSet.has(t.name)) continue;
				const fullName = `mcp__${prefix}__${safeName(t.name)}`;
				toolNames.push(fullName);
				const schema = t.inputSchema as
					| { properties?: Record<string, { type?: string }>; required?: string[] }
					| undefined;
				if (schema?.properties && typeof schema.properties === "object") {
					const reqSet = new Set(Array.isArray(schema.required) ? schema.required : []);
					const keys = Object.keys(schema.properties)
						.slice(0, 6)
						.map((k) => `${k}${reqSet.has(k) ? "*" : ""}`);
					if (keys.length > 0) toolSignatures[fullName] = `{${keys.join(",")}}`;
				}
			}
			if (toolNames.length === 0) continue;
			out.push({
				id: st.server.id,
				name: st.server.name,
				transport: st.server.transport,
				toolPrefix: `mcp__${prefix}__`,
				toolCount: toolNames.length,
				toolNames,
				toolSignatures,
			});
		}
		return out;
	}

	async callServerTool(
		serverId: string,
		toolName: string,
		params: Record<string, unknown>,
		cwd: string,
	): Promise<unknown> {
		if (serverId === FOXPROFILE_VIRTUAL_CONNECTION_ID && this.foxProfileManager) {
			return callFoxProfileVirtualTool(this.foxProfileManager, toolName, params);
		}
		const row = getMcpServerById(serverId);
		const transport = row?.transport ?? this.active.get(serverId)?.transport ?? "stdio";

		const invokeWithHeal = async (): Promise<unknown> => {
			for (let attempt = 0; attempt < 2; attempt += 1) {
				let entry = this.active.get(serverId);
				if (!entry || entry.error) {
					const latestRow = getMcpServerById(serverId);
					if (!latestRow || !latestRow.enabled) {
						throw new Error(`MCP server ${serverId} is not available or disabled`);
					}
					await this.connectServer(latestRow, cwd);
					entry = this.active.get(serverId);
				}
				if (!entry || entry.error) {
					throw new Error(entry?.error || `MCP server ${serverId} failed to connect`);
				}

				try {
					const res = await entry.client.callTool(toolName, params);
					const rawText = formatMcpResultText(res);
					const isErr = Boolean(res && typeof res === "object" && (res as { isError?: boolean }).isError);
					if (attempt === 0 && (isErr || rawText.trim() === "Connection closed") && isRecoverableMcpDisconnectText(rawText)) {
						console.warn(
							`[mcp:${serverId}] detected broken bridge response on "${toolName}" ("${rawText.slice(0, 120)}"), restarting MCP server and retrying once...`,
						);
						const latestRow = getMcpServerById(serverId);
						if (latestRow && latestRow.enabled) {
							await this.disconnectServer(serverId);
							await this.connectServer(latestRow, cwd);
							continue;
						}
					}
					return res;
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					if (attempt === 0 && isRecoverableMcpDisconnectText(msg)) {
						console.warn(
							`[mcp:${serverId}] call "${toolName}" failed with "${msg.slice(0, 140)}", restarting MCP server and retrying once...`,
						);
						const latestRow = getMcpServerById(serverId);
						if (latestRow && latestRow.enabled) {
							await this.disconnectServer(serverId);
							await this.connectServer(latestRow, cwd);
							continue;
						}
					}
					throw err;
				}
			}
			throw new Error(`MCP tool "${toolName}" failed after reconnect retry`);
		};

		// Serialize concurrent calls targeting the same stdio MCP server (e.g. ghidra-reva-mcp, pwndbg-mcp)
		// so parallel tool calls across turns/sessions/subagents queue cleanly instead of colliding on stateful bridges.
		if (transport === "stdio") {
			return this.runSerializedForServer(serverId, invokeWithHeal);
		}
		return invokeWithHeal();
	}

	async getWorkspaceMcpTools(workspaceId: string, cwd: string): Promise<ToolDefinition[]> {
		const states = await this.ensureWorkspaceServers(workspaceId, cwd);
		const defs: ToolDefinition[] = [];
		const manager = this;

		for (const st of states) {
			if (!st.connected) continue;
			const entry = this.active.get(st.server.id);
			if (!entry) continue;

			const disabledSet = new Set(st.disabledTools);
			const prefix = safeName(st.server.name);
			const serverId = st.server.id;
			const serverName = st.server.name;
			for (const tool of st.tools) {
				if (disabledSet.has(tool.name)) continue;
				const fullName = `mcp__${prefix}__${safeName(tool.name)}`;
				const schema = Type.Unsafe<Record<string, unknown>>(
					tool.inputSchema ?? { type: "object", properties: {} },
				);
				const def = defineTool({
					name: fullName,
					label: `${serverName}: ${tool.name}`,
					description: tool.description || `MCP tool ${tool.name} from ${serverName}`,
					parameters: schema,
					async execute(_toolCallId, params) {
						try {
							const res = await manager.callServerTool(
								serverId,
								tool.name,
								(params ?? {}) as Record<string, unknown>,
								cwd,
							);
							const rawText = formatMcpResultText(res);
							const isErr = Boolean(res && typeof res === "object" && (res as { isError?: boolean }).isError);
							const spilled = spillLargeToolOutput({
								text: rawText,
								toolName: `${serverName}_${tool.name}`,
								workspaceRootDir: cwd,
							});
							return {
								content: [{ type: "text", text: spilled.text }],
								details: {
									ok: !isErr,
									server: serverName,
									tool: tool.name,
									spilled: spilled.spilled,
									...(spilled.filePath ? { spilledFilePath: spilled.filePath, spilledRelPath: spilled.relPath } : {}),
									originalChars: spilled.originalChars,
								},
								isError: isErr,
							};
						} catch (err) {
							return {
								content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
								details: { ok: false, server: serverName, tool: tool.name },
								isError: true,
							};
						}
					},
				});
				defs.push(def as unknown as ToolDefinition);
			}
		}
		return defs;
	}

	// ── P0-1 探测引擎 ──

	async probeServer(server: McpServerRow, opts: McpProbeOptions = {}): Promise<McpProbeResult> {
		const startedAt = Date.now();
		const snapshot =
			server.transport === "http"
				? await this.probeHttp(server, opts, startedAt)
				: await this.probeStdio(server, opts, startedAt);
		const row = this.persistSnapshot(server.id, snapshot) ?? server;
		const state = this.buildState(row, snapshot);
		return { ...snapshot, state, snapshot };
	}

	private async probeStdio(server: McpServerRow, opts: McpProbeOptions, startedAt: number): Promise<McpProbeSnapshot> {
		const timeoutMs = normalizeTimeout(opts.timeoutMs, DEFAULT_STDIO_TIMEOUT_MS);
		const rawCommand = String(server.command ?? "").trim();
		if (!rawCommand) {
			return this.failureSnapshot(
				{ category: "invalid_config", message: "配置缺少 command，无法启动 stdio MCP 服务" },
				startedAt,
			);
		}
		if (/^builtin:\/\//i.test(rawCommand)) {
			return this.failureSnapshot(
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
			return this.failureSnapshot(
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
			client = new McpStdioClient(
				{ id: server.id, name: server.name, command, args, env, timeout: Math.ceil(timeoutMs / 1000), cwd: opts.cwd },
				{ log: quietLogger },
			);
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
			return this.failureSnapshot(info, startedAt);
		} finally {
			for (const fn of detach) {
				try {
					fn();
				} catch {
					// 观察者已解除
				}
			}
			// 成功/失败/超时都必须回收子进程，且绝不写入 this.active
			await shutdownStdio(client, child);
		}
	}

	private async probeHttp(server: McpServerRow, opts: McpProbeOptions, startedAt: number): Promise<McpProbeSnapshot> {
		const timeoutMs = normalizeTimeout(opts.timeoutMs, DEFAULT_HTTP_TIMEOUT_MS);
		const rawUrl = String(server.url ?? "").trim();
		if (!rawUrl) {
			return this.failureSnapshot(
				{ category: "invalid_config", message: "配置缺少 url，无法连接 HTTP MCP 服务" },
				startedAt,
			);
		}

		let parsed: URL;
		try {
			parsed = new URL(rawUrl);
		} catch {
			return this.failureSnapshot(
				{
					category: "invalid_config",
					message: `url 无法解析：${rawUrl}`,
					rawDetail: "HTTP 传输需要绝对地址，例如 http://127.0.0.1:PORT/sse",
				},
				startedAt,
			);
		}

		const port = parsed.port
			? Number(parsed.port)
			: parsed.protocol === "https:"
				? 443
				: 80;
		const host = parsed.hostname;
		const shouldCheckTcp = isLoopbackHost(host) || !hasOutboundProxyEnv();
		if (shouldCheckTcp) {
			const tcpTimeout = isLoopbackHost(host) ? Math.min(1_500, timeoutMs) : Math.min(4_000, timeoutMs);
			const tcpOk = await tcpReachable(host, port, tcpTimeout);
			if (!tcpOk) {
				return this.failureSnapshot(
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
					getAuthToken: () => this.getOAuthAccessToken(server.id),
					refreshAuthToken: () => this.refreshOAuthAccessToken(server.id),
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
			this.markOAuthRequired(server, err);
			const info = classifyProbeError(err, { transport: "http", hasUrl: true });
			const wwwAuth = extractWwwAuthenticate(err);
			if (
				info.category === "auth_failed" &&
				!hasStaticAuthorizationHeader(server) &&
				((err instanceof McpHttpError && err.status === 401) || /bearer|resource_metadata/i.test(wwwAuth))
			) {
				info.message = "需要 OAuth 授权登录（HTTP 401），请点击「OAuth 授权」完成连接";
			}
			return this.failureSnapshot(info, startedAt);
		} finally {
			try {
				await client?.stop?.();
			} catch {
				// stop 失败不影响探测结果
			}
		}
	}

	async probeAllServers(workspaceId: string, opts: McpProbeAllOptions = {}): Promise<McpProbeAllResult> {
		const startedAt = Date.now();
		const concurrency = clampConcurrency(opts.concurrency);
		const rows = listMcpServersByWorkspace(workspaceId);
		const targets = rows.filter((row) => Boolean(row.enabled));
		const skipped = rows.length - targets.length;
		const failures: McpProbeAllFailure[] = [];
		let probed = 0;
		let okCount = 0;
		let failCount = 0;

		await runWithConcurrency(targets, concurrency, async (row) => {
			const result = await this.probeServer(row, { timeoutMs: opts.timeoutMs });
			probed += 1;
			if (result.snapshot.probeStatus === "connected" && !result.snapshot.lastError) {
				okCount += 1;
				return;
			}
			failCount += 1;
			failures.push({
				serverId: row.id,
				name: row.name,
				error:
					result.snapshot.lastError ??
					({ category: "unknown", message: result.state.error ?? "探测失败" } as McpErrorInfo),
			});
		});

		return {
			items: this.listWorkspaceServerStates(workspaceId),
			probed,
			okCount,
			failCount,
			skipped,
			failures,
			concurrency,
			durationMs: Date.now() - startedAt,
		};
	}

	/** probeAll 为 probeAllServers 的别名（路由可任选其一）。 */
	async probeAll(workspaceId: string, opts: McpProbeAllOptions = {}): Promise<McpProbeAllResult> {
		return this.probeAllServers(workspaceId, opts);
	}
}
