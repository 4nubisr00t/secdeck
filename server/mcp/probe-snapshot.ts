import type { McpServerRow } from "../db.js";
import {
	type McpErrorCategory,
	type McpErrorInfo,
	type McpProbeSnapshot,
	type McpProbeStatus,
	type McpToolPreview,
	summarizeInputSchema,
	truncateText,
} from "../types-mcp.js";
import type { McpProbeErrorContext, McpToolSchema } from "./types.js";

const MAX_DISCOVERED_TOOLS = 200;
const MAX_TOOL_NAME_CHARS = 200;
const PROBE_STATUSES: McpProbeStatus[] = ["unverified", "connected", "degraded", "error"];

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

export function snapshotFromTools(tools: McpToolSchema[], latencyMs: number, probedAt: string): McpProbeSnapshot {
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

export function failureSnapshot(info: McpErrorInfo, startedAt: number): McpProbeSnapshot {
	return {
		probeStatus: "error",
		lastProbedAt: new Date().toISOString(),
		latencyMs: Date.now() - startedAt,
		discoveredTools: [],
		toolCount: 0,
		lastError: info,
	};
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
