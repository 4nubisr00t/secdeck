import { ignoreExpectedError } from "./ignore-expected-error.js";
import * as crypto from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";

export const AUTH_COOKIE_NAME = "secdeck_token";
export const AUTH_HEADER_NAME = "x-secdeck-token";
export const AUTH_META_NAME = "secdeck-token";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

const DEFAULT_LOCAL_AUTH_TOKEN =
	process.env.SECDECK_AUTH_TOKEN?.trim() || crypto.randomBytes(32).toString("hex");

export function getDefaultLocalAuthToken(): string {
	return DEFAULT_LOCAL_AUTH_TOKEN;
}

function normalizeHostname(raw: string): string {
	let v = raw.trim().toLowerCase();
	if (v.startsWith("[") && v.endsWith("]")) {
		v = v.slice(1, -1);
	}
	return v;
}

export function buildAllowedHostSet(configuredHost?: string): Set<string> {
	const allowed = new Set<string>(LOOPBACK_HOSTS);
	const cfg = configuredHost ? normalizeHostname(configuredHost) : "";
	if (cfg && cfg !== "0.0.0.0" && cfg !== "::" && cfg !== "*") {
		allowed.add(cfg);
	}
	const extra = process.env.SECDECK_ALLOWED_HOSTS || "";
	for (const part of extra.split(",")) {
		const item = normalizeHostname(part);
		if (item && item !== "*" && item !== "0.0.0.0" && item !== "::") {
			allowed.add(item);
		}
	}
	return allowed;
}

/**
 * Extract hostname from an HTTP Host header (e.g., "127.0.0.1:4100", "localhost", "[::1]:5173").
 * Returns null if the Host header contains invalid characters or malformed syntax.
 */
export function extractHostnameFromHostHeader(hostHeader: string): string | null {
	const trimmed = hostHeader.trim();
	if (!trimmed || /[\s@\\/]/.test(trimmed)) return null;
	try {
		const parsed = new URL(`http://${trimmed}`);
		if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
			return null;
		}
		return normalizeHostname(parsed.hostname);
	} catch {
		return null;
	}
}

export function isAllowedHostHeader(hostHeader: string | undefined, configuredHost?: string): boolean {
	if (!hostHeader) return false;
	const hostname = extractHostnameFromHostHeader(hostHeader);
	if (!hostname) return false;
	return buildAllowedHostSet(configuredHost).has(hostname);
}

export function isAllowedOriginHeader(originHeader: string | undefined, configuredHost?: string): boolean {
	if (!originHeader) return true;
	const trimmed = originHeader.trim();
	if (!trimmed || trimmed.toLowerCase() === "null") return false;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
		const hostname = normalizeHostname(parsed.hostname);
		return buildAllowedHostSet(configuredHost).has(hostname);
	} catch {
		return false;
	}
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
	if (!cookieHeader) return null;
	for (const part of cookieHeader.split(";")) {
		const idx = part.indexOf("=");
		if (idx <= 0) continue;
		const key = part.slice(0, idx).trim();
		if (key !== name) continue;
		const val = part.slice(idx + 1).trim();
		if (!val) return null;
		try {
			return decodeURIComponent(val);
		} catch {
			return val;
		}
	}
	return null;
}

export function constantTimeEqual(a: string, b: string): boolean {
	if (!a || !b) return false;
	const bufA = Buffer.from(a, "utf8");
	const bufB = Buffer.from(b, "utf8");
	if (bufA.length !== bufB.length) return false;
	return crypto.timingSafeEqual(bufA, bufB);
}

export function extractRequestAuthToken(c: Context): string | null {
	const headerToken = c.req.header(AUTH_HEADER_NAME)?.trim();
	if (headerToken) return headerToken;

	const cookieToken = parseCookieValue(c.req.header("cookie"), AUTH_COOKIE_NAME);
	if (cookieToken) return cookieToken;

	try {
		const url = new URL(c.req.url);
		const queryToken = url.searchParams.get("token")?.trim();
		if (queryToken) return queryToken;
	} catch (err) {
		ignoreExpectedError("http-security: malformed request URL", err);
	}
	return null;
}

export function hasValidAuthToken(c: Context, expectedToken: string): boolean {
	const provided = extractRequestAuthToken(c);
	if (!provided) return false;
	return constantTimeEqual(provided, expectedToken);
}

export function buildSessionCookie(token: string): string {
	return `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`;
}

export function injectAuthMetaIntoHtml(html: string, token: string): string {
	const safeToken = token.replace(/[^a-zA-Z0-9._-]/g, "");
	const metaTag = `<meta name="${AUTH_META_NAME}" content="${safeToken}">`;
	if (/<meta\s+name=["']secdeck-token["'][^>]*>/i.test(html)) {
		return html.replace(/<meta\s+name=["']secdeck-token["'][^>]*>/i, metaTag);
	}
	if (/<\/head>/i.test(html)) {
		return html.replace(/<\/head>/i, `  ${metaTag}\n</head>`);
	}
	return `${metaTag}\n${html}`;
}

export function requiresAuthToken(method: string, pathname: string): boolean {
	const m = method.toUpperCase();
	if (pathname === "/ws" || pathname.startsWith("/ws/")) {
		return true;
	}
	if (!pathname.startsWith("/api/")) {
		return false;
	}
	if (
		m === "GET" &&
		(pathname === "/api/health" ||
			pathname === "/api/auth/bootstrap" ||
			pathname === "/api/mcp/oauth/callback")
	) {
		return false;
	}
	return true;
}

export interface SecurityGuardOptions {
	configuredHost?: string;
	getAuthToken: () => string;
	isTokenEnforcementEnabled: () => boolean;
}

export function createSecurityGuardMiddleware(options: SecurityGuardOptions): MiddlewareHandler {
	return async (c, next) => {
		// Defensive headers on every HTTP response
		c.header("X-Content-Type-Options", "nosniff");
		c.header("X-Frame-Options", "DENY");
		c.header("Referrer-Policy", "no-referrer");

		// 1. Strict Host header allowlist (blocks DNS Rebinding)
		const rawHostHeader = c.req.header("host");
		let effectiveHost = rawHostHeader;
		if (!effectiveHost) {
			try {
				effectiveHost = new URL(c.req.url).host;
			} catch {
				effectiveHost = "";
			}
		}
		if (!isAllowedHostHeader(effectiveHost, options.configuredHost)) {
			return c.json(
				{ error: "Host header is not allowed.", code: "HOST_NOT_ALLOWED" },
				403,
			);
		}

		// 2. Fetch Metadata cross-site block (blocks CSRF / cross-site fetch & script tags)
		// Exempt top-level OAuth 2.1 redirect callback which is protected by one-time cryptographic `state` + PKCE.
		const isOAuthCallbackNav =
			c.req.method.toUpperCase() === "GET" && c.req.path === "/api/mcp/oauth/callback";
		const secFetchSite = c.req.header("sec-fetch-site")?.trim().toLowerCase();
		if (secFetchSite === "cross-site" && !isOAuthCallbackNav) {
			return c.json(
				{ error: "Cross-site requests are blocked.", code: "CROSS_SITE_BLOCKED" },
				403,
			);
		}

		// 3. Strict Origin allowlist when present (blocks CSWSH and cross-origin browser requests)
		// Cross-site POST -> 302 OAuth consent redirects can carry Origin: null or the IdP origin on GET callback.
		const originHeader = c.req.header("origin");
		if (!isOAuthCallbackNav && originHeader !== undefined && !isAllowedOriginHeader(originHeader, options.configuredHost)) {
			return c.json(
				{ error: "Origin header is not allowed.", code: "ORIGIN_NOT_ALLOWED" },
				403,
			);
		}

		// 4. Local session token enforcement (active in live server & explicit security tests)
		if (options.isTokenEnforcementEnabled()) {
			const pathname = c.req.path;
			if (requiresAuthToken(c.req.method, pathname)) {
				if (!hasValidAuthToken(c, options.getAuthToken())) {
					return c.json(
						{ error: "Missing or invalid SecDeck local session token.", code: "AUTH_TOKEN_REQUIRED" },
						403,
					);
				}
			}
		}

		await next();
	};
}
