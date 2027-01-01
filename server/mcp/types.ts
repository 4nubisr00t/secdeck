import type { McpServerRow } from "../db.js";
import type {
	McpErrorInfo,
	McpOAuthState,
	McpProbeSnapshot,
	McpProbeStatus,
	McpToolPreview,
} from "../types-mcp.js";

export interface McpToolSchema {
	name: string;
	description?: string;
	inputSchema?: Record<string, unknown>;
}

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

export interface StoredMcpOAuthRecord {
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

export interface PendingMcpOAuthSession {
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

export interface McpClientAdapter {
	listTools(): Promise<McpToolSchema[]>;
	callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
	close(): Promise<void>;
}
