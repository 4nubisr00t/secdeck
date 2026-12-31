// P0-1 共享类型契约（Wave 1 冻结，子代理不得改名）。
// 本文件仅含类型与纯函数，不得包含任何本机绝对路径、用户名或密钥。

export type McpTransportKind = "stdio" | "http";

export type McpProbeStatus = "unverified" | "connected" | "degraded" | "error";

export type McpErrorCategory =
	| "spawn_failed"
	| "protocol_error"
	| "timeout"
	| "auth_failed"
	| "network_error"
	| "process_exited"
	| "invalid_config"
	| "unknown";

export interface McpToolPreview {
	name: string;
	description?: string;
	inputSchemaSummary?: string;
}

export interface McpErrorInfo {
	category: McpErrorCategory;
	message: string;
	rawDetail?: string;
}

export type McpOAuthStatus = "none" | "needs_auth" | "authorized" | "expired";

export interface McpOAuthState {
	status: McpOAuthStatus;
	authorized: boolean;
	hasRefreshToken: boolean;
	expiresAt: number | null;
	scope?: string;
	authorizationServer?: string;
	clientIdSource?: string;
}

export interface McpProbeSnapshot {
	probeStatus: McpProbeStatus;
	lastProbedAt: string | null;
	latencyMs: number | null;
	discoveredTools: McpToolPreview[];
	toolCount: number;
	lastError: McpErrorInfo | null;
}

export const UNVERIFIED_PROBE_SNAPSHOT: McpProbeSnapshot = Object.freeze({
	probeStatus: "unverified" as const,
	lastProbedAt: null,
	latencyMs: null,
	discoveredTools: [] as McpToolPreview[],
	toolCount: 0,
	lastError: null,
}) as McpProbeSnapshot;

export type McpDiagnosticStatus = "pass" | "warn" | "fail";

export interface McpDiagnosticCheck {
	step: string;
	status: McpDiagnosticStatus;
	detail: string;
	fixHint?: string;
}

export interface McpDiagnosticReport {
	serverId: string;
	serverName: string;
	transport: McpTransportKind;
	checkedAt: string;
	ok: boolean;
	summary: string;
	checks: McpDiagnosticCheck[];
}

export interface McpProbeAllFailure {
	serverId: string;
	name: string;
	error: McpErrorInfo;
}

export interface McpProbeAllResult {
	items: McpServerStateLike[];
	probed: number;
	okCount: number;
	failCount: number;
	skipped: number;
	failures: McpProbeAllFailure[];
	concurrency: number;
	durationMs: number;
}

export interface McpPresetBinding {
	serverId: string;
	name: string;
	packId: string;
	transport: McpTransportKind;
	created: boolean;
	pending: string[];
	notes: string[];
}

/** 前端 McpServerState 共享形状的子集（服务端 McpServerState 扩展本接口的附加字段）。 */
export interface McpServerStateLike {
	connected: boolean;
	tools: Array<{ name: string; description?: string }>;
	disabledTools: string[];
	error: string | null;
	probeStatus: McpProbeStatus;
	lastProbedAt: string | null;
	latencyMs: number | null;
	discoveredTools: McpToolPreview[];
	toolCount: number;
	lastError: McpErrorInfo | null;
}

/** 从 JSON Schema 提炼必填参数摘要，用于工具列表预览。 */
export function summarizeInputSchema(schema: unknown): string {
	if (!schema || typeof schema !== "object" || Array.isArray(schema)) return "无必填参数";
	const requiredRaw = (schema as { required?: unknown }).required;
	const required = Array.isArray(requiredRaw) ? requiredRaw.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
	if (required.length === 0) return "无必填参数";
	return `必填: ${required.join(", ")}`;
}

export function truncateText(raw: string | undefined | null, max: number): string | undefined {
	if (typeof raw !== "string") return undefined;
	const text = raw.trim();
	if (!text) return undefined;
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function errorInfoFromUnknown(err: unknown, category: McpErrorCategory = "unknown"): McpErrorInfo {
	const message = err instanceof Error ? err.message : String(err ?? "unknown error");
	return { category, message };
}
