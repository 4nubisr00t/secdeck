import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { McpAutoHttpClient } from "../hanako/core/mcp/clients/http-client.js";
import { McpStdioClient } from "../hanako/core/mcp/clients/stdio-client.js";
import {
	type McpServerRow,
	listMcpServersByWorkspace,
	updateMcpServerProbe,
} from "./db.js";
import { expandPortablePath, resolvePortableCommand } from "./mcp-portable.js";
import {
	type McpErrorCategory,
	type McpErrorInfo,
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
const DEFAULT_STDIO_TIMEOUT_MS = 10_000;
const DEFAULT_HTTP_TIMEOUT_MS = 8_000;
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

function formatMcpResultText(result: unknown): string {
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
		if (!childHasExited(child)) {
			try {
				child.kill("SIGKILL");
			} catch {
				// 进程已退出
			}
			await waitForExit(child, STDIO_KILL_WAIT_MS);
		}
		if (!childHasExited(child) && process.platform === "win32" && typeof child.pid === "number") {
			await taskkillTree(child.pid);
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
	private active = new Map<string, { client: McpClientAdapter; tools: McpToolSchema[]; error: string | null }>();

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
			server,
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
		};
	}

	async connectServer(server: McpServerRow, cwd: string): Promise<McpServerRuntimeState> {
		await this.disconnectServer(server.id);
		if (!server.enabled) {
			return this.buildState(server);
		}

		const startedAt = Date.now();
		try {
			let client: McpClientAdapter;
			if (server.transport === "stdio") {
				if (!server.command) throw new Error("Missing command for stdio MCP server");
				const args = parseArgsJson(server.args_json);
				const stdio = new McpStdioClient({
					id: server.id,
					name: server.name,
					command: expandPortablePath(server.command, process.env),
					args,
					cwd,
				});
				await stdio.start();
				client = {
					listTools: async () => (await stdio.listTools()) as McpToolSchema[],
					callTool: async (name, callArgs) => stdio.callTool(name, callArgs),
					close: async () => stdio.stop(),
				};
			} else {
				if (!server.url) throw new Error("Missing URL for HTTP MCP server");
				const headers = parseHeadersJson(server.headers_json);
				const http = new McpAutoHttpClient({
					id: server.id,
					name: server.name,
					url: server.url,
					headers,
				});
				await http.start();
				client = {
					listTools: async () => (await http.listTools()) as McpToolSchema[],
					callTool: async (name, callArgs) => http.callTool(name, callArgs),
					close: async () => http.stop(),
				};
			}

			const tools = await client.listTools();
			const latencyMs = Date.now() - startedAt;
			this.active.set(server.id, { client, tools, error: null });
			const snapshot = snapshotFromTools(tools, latencyMs, new Date().toISOString());
			const row = this.persistSnapshot(server.id, snapshot) ?? server;
			return this.buildState(row, snapshot);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.active.set(server.id, {
				client: {
					listTools: async () => [],
					callTool: async () => {
						throw new Error(msg);
					},
					close: async () => {},
				},
				tools: [],
				error: msg,
			});
			const info = classifyProbeError(err, {
				transport: server.transport,
				hasCommand: Boolean(server.command),
				hasUrl: Boolean(server.url),
			});
			const snapshot = this.failureSnapshot(info, startedAt);
			const row = this.persistSnapshot(server.id, snapshot) ?? server;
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

	async getWorkspaceMcpTools(workspaceId: string, cwd: string): Promise<ToolDefinition[]> {
		const states = await this.ensureWorkspaceServers(workspaceId, cwd);
		const defs: ToolDefinition[] = [];

		for (const st of states) {
			if (!st.connected) continue;
			const entry = this.active.get(st.server.id);
			if (!entry) continue;

			const disabledSet = new Set(st.disabledTools);
			const prefix = safeName(st.server.name);
			for (const tool of st.tools) {
				if (disabledSet.has(tool.name)) continue;
				const fullName = `mcp__${prefix}__${safeName(tool.name)}`;
				const schema = Type.Unsafe<Record<string, unknown>>(
					tool.inputSchema ?? { type: "object", properties: {} },
				);
				const def = defineTool({
					name: fullName,
					label: `${st.server.name}: ${tool.name}`,
					description: tool.description || `MCP tool ${tool.name} from ${st.server.name}`,
					parameters: schema,
					async execute(_toolCallId, params) {
						try {
							const res = await entry.client.callTool(tool.name, params ?? {});
							const text = formatMcpResultText(res);
							const isErr = Boolean(res && typeof res === "object" && (res as { isError?: boolean }).isError);
							return {
								content: [{ type: "text", text }],
								details: { ok: !isErr, server: st.server.name, tool: tool.name },
								isError: isErr,
							};
						} catch (err) {
							return {
								content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
								details: { ok: false, server: st.server.name, tool: tool.name },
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
				{ id: server.id, name: server.name, command, args, cwd: opts.cwd },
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
		const tcpOk = await tcpReachable(host, port, Math.min(1_500, timeoutMs));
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

		let client: any = null;
		try {
			client = new McpAutoHttpClient(
				{
					id: server.id,
					name: server.name,
					url: rawUrl,
					headers: parseHeadersJson(server.headers_json),
				},
				{ log: quietLogger, fetchImpl: globalThis.fetch },
			);
			const work = (async () => {
				await client.start();
				const list = await client.listTools();
				return Array.isArray(list) ? (list as McpToolSchema[]) : [];
			})();
			const tools = await withHardTimeout(work, timeoutMs, `MCP HTTP 握手（${rawUrl}）`);
			return snapshotFromTools(tools, Date.now() - startedAt, new Date().toISOString());
		} catch (err) {
			const info = classifyProbeError(err, { transport: "http", hasUrl: true });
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
