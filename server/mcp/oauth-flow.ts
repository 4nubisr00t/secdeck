import { isAuthTerminalError } from "../../hanako/core/mcp/clients/http-client.js";
import {
	createMcpOAuthAuthorization,
	exchangeMcpOAuthCode,
	parseWwwAuthenticate,
	refreshMcpOAuthToken,
} from "../../hanako/core/mcp/clients/oauth.js";
import {
	type McpServerRow,
	getAppSetting,
	getMcpServerById,
	setAppSetting,
	updateMcpServerOAuth,
} from "../db.js";
import type { McpOAuthState, McpProbeSnapshot } from "../types-mcp.js";
import {
	describeError,
	extractWwwAuthenticate,
	hasStaticAuthorizationHeader,
	parseHeadersJson,
} from "./shared.js";
import { defaultMcpHttpFetch } from "./transport-connect.js";
import type {
	McpOAuthCallbackResult,
	McpOAuthStartResult,
	McpServerRuntimeState,
	PendingMcpOAuthSession,
	StoredMcpOAuthRecord,
} from "./types.js";

const OAUTH_PENDING_TTL_MS = 10 * 60 * 1000;
const OAUTH_REFRESH_SKEW_MS = 60 * 1000;
const OAUTH_PENDING_SETTING_KEY = "mcp_pending_oauth";
/** Non-terminal refresh failures (network / 5xx) back off for this long before hitting /token again. */
export const OAUTH_REFRESH_FAILURE_COOLDOWN_MS = 15_000;
const TERMINAL_REFRESH_ERROR_RE = /replay|revoked|invalid_grant|token\s+family|refresh.*expired/i;

/** 管理器持有的 OAuth 运行态（pending 登录会话 + 单飞 refresh）。 */
export interface McpOAuthFlowState {
	pendingOAuth: Map<string, PendingMcpOAuthSession>;
	refreshInFlight: Map<string, Promise<string | null>>;
	/** Per-server cooldown deadline (epoch ms) after a non-terminal refresh failure. */
	refreshCooldownUntil?: Map<string, number>;
}

/**
 * Deterministic terminal-auth classification for refresh failures: a revoked token family / replayed
 * refresh token / invalid_grant means the stored grant is dead forever — stop hammering /token.
 */
export function isTerminalRefreshError(err: unknown): boolean {
	if (isAuthTerminalError(err)) return true;
	const rec = (err && typeof err === "object" ? err : {}) as { message?: unknown; oauthError?: unknown };
	const message = typeof rec.message === "string" ? rec.message : err instanceof Error ? err.message : String(err ?? "");
	const oauthError = typeof rec.oauthError === "string" ? rec.oauthError : "";
	return TERMINAL_REFRESH_ERROR_RE.test(`${message} ${oauthError}`);
}

export function parseStoredOAuth(raw: string | undefined): StoredMcpOAuthRecord {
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

export function summarizeOAuthState(server: McpServerRow, snapshot: McpProbeSnapshot): McpOAuthState {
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

/** 401/WWW-Authenticate 挑战时把持久化 OAuth 记录标记为 requiresOAuth（静态 Authorization 头不覆盖）。 */
export function markOAuthRequired(server: McpServerRow, err: unknown): void {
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

function loadPendingOAuthFromDb(flow: McpOAuthFlowState): void {
	try {
		const raw = getAppSetting<Record<string, PendingMcpOAuthSession>>(OAUTH_PENDING_SETTING_KEY);
		if (!raw || typeof raw !== "object") return;
		const now = Date.now();
		for (const [state, sess] of Object.entries(raw)) {
			if (sess && typeof sess === "object" && now - Number(sess.createdAt || 0) <= OAUTH_PENDING_TTL_MS) {
				flow.pendingOAuth.set(state, sess);
			}
		}
	} catch (err) {
		console.warn("[mcp:oauth] failed to load pending OAuth sessions:", describeError(err));
	}
}

function persistPendingOAuth(flow: McpOAuthFlowState): void {
	try {
		const obj: Record<string, PendingMcpOAuthSession> = {};
		for (const [k, v] of flow.pendingOAuth.entries()) obj[k] = v;
		setAppSetting(OAUTH_PENDING_SETTING_KEY, obj);
	} catch (err) {
		console.warn("[mcp:oauth] failed to persist pending OAuth sessions:", describeError(err));
	}
}

function cleanupExpiredPendingOAuth(flow: McpOAuthFlowState): void {
	if (flow.pendingOAuth.size === 0) {
		loadPendingOAuthFromDb(flow);
	}
	const now = Date.now();
	let changed = false;
	for (const [state, session] of flow.pendingOAuth.entries()) {
		if (now - session.createdAt > OAUTH_PENDING_TTL_MS) {
			flow.pendingOAuth.delete(state);
			changed = true;
		}
	}
	if (changed) persistPendingOAuth(flow);
}

export async function getOAuthAccessToken(flow: McpOAuthFlowState, serverId: string): Promise<string | null> {
	const row = getMcpServerById(serverId);
	if (!row || row.transport !== "http") return null;
	const rec = parseStoredOAuth(row.oauth_json);
	const token = rec.accessToken?.trim() || "";
	const expiresAt = typeof rec.expiresAt === "number" && Number.isFinite(rec.expiresAt) ? rec.expiresAt : null;
	const needsRefresh =
		(!token || (expiresAt !== null && Date.now() >= expiresAt - OAUTH_REFRESH_SKEW_MS)) &&
		Boolean(rec.refreshToken && rec.tokenEndpoint && rec.clientId);
	if (needsRefresh) {
		const refreshed = await refreshOAuthAccessToken(flow, serverId);
		if (refreshed) return refreshed;
		// Fallback to still-unexpired access token on transient refresh errors
		if (token && (!expiresAt || Date.now() < expiresAt)) return token;
		return null;
	}
	return token || null;
}

export async function refreshOAuthAccessToken(
	flow: McpOAuthFlowState,
	serverId: string,
	fetchImpl: typeof globalThis.fetch = defaultMcpHttpFetch,
): Promise<string | null> {
	const existing = flow.refreshInFlight.get(serverId);
	if (existing) return existing;

	const work = (async () => {
		const cooldownUntil = flow.refreshCooldownUntil?.get(serverId) ?? 0;
		if (Date.now() < cooldownUntil) return null;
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
			flow.refreshCooldownUntil?.delete(serverId);
			return refreshed.accessToken;
		} catch (err) {
			if (isTerminalRefreshError(err)) {
				const next: StoredMcpOAuthRecord = {
					...rec,
					accessToken: undefined,
					refreshToken: undefined,
					expiresAt: null,
					requiresOAuth: true,
				};
				updateMcpServerOAuth(serverId, JSON.stringify(next));
			} else {
				// Transient failure (network / 5xx): back off per server instead of hammering /token.
				if (!flow.refreshCooldownUntil) flow.refreshCooldownUntil = new Map<string, number>();
				flow.refreshCooldownUntil.set(serverId, Date.now() + OAUTH_REFRESH_FAILURE_COOLDOWN_MS);
			}
			console.warn(`[mcp:oauth] token refresh failed for ${serverId}:`, describeError(err));
			return null;
		}
	})();

	flow.refreshInFlight.set(serverId, work);
	try {
		return await work;
	} finally {
		if (flow.refreshInFlight.get(serverId) === work) {
			flow.refreshInFlight.delete(serverId);
		}
	}
}

export async function startOAuthLogin(
	flow: McpOAuthFlowState,
	server: McpServerRow,
	redirectUri: string,
	opts: { fetchImpl?: typeof globalThis.fetch } = {},
): Promise<McpOAuthStartResult> {
	if (server.transport !== "http" || !server.url?.trim()) {
		throw new Error("仅 HTTP 类型的 MCP 服务支持 OAuth 授权登录");
	}
	cleanupExpiredPendingOAuth(flow);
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
	flow.pendingOAuth.set(session.state, session);
	persistPendingOAuth(flow);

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

export async function completeOAuthCallback(
	flow: McpOAuthFlowState,
	input: {
		state: string;
		code?: string;
		error?: string;
		errorDescription?: string;
		resolveCwd?: (workspaceId: string) => string;
		fetchImpl?: typeof globalThis.fetch;
	},
	connectServer: (server: McpServerRow, cwd: string) => Promise<McpServerRuntimeState>,
): Promise<McpOAuthCallbackResult> {
	cleanupExpiredPendingOAuth(flow);
	const stateKey = String(input.state || "").trim();
	if (!stateKey) {
		throw new Error("OAuth 回调缺少 state 参数");
	}
	const session = flow.pendingOAuth.get(stateKey);
	if (!session) {
		throw new Error("OAuth 授权会话已过期或无效，请回到 SecDeck 重新发起授权");
	}
	flow.pendingOAuth.delete(stateKey);
	persistPendingOAuth(flow);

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
	flow.refreshCooldownUntil?.delete(row.id);
	const cwd = input.resolveCwd ? input.resolveCwd(row.workspace_id) : process.cwd();
	const connectedState = await connectServer(updatedRow, cwd);
	return {
		serverId: row.id,
		workspaceId: row.workspace_id,
		serverName: row.name,
		state: connectedState,
	};
}

/** disconnectOAuth：保留 DCR 客户端信息与端点，仅清空 access/refresh token 并标记 requiresOAuth。 */
export function buildClearedOAuthRecord(rec: StoredMcpOAuthRecord): StoredMcpOAuthRecord {
	return {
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
}
