import crypto from "node:crypto";
import { MCP_PROTOCOL_VERSION } from "./stdio-client.js";
import { McpHttpError } from "./http-client.js";
import {
  MCP_PROTOCOL_VERSION_HEADER,
  resolveInitialMcpProtocolVersion,
} from "./protocol-version.js";

export function parseWwwAuthenticate(value: unknown): Record<string, string> {
  const header = String(value || "");
  const params: Record<string, string> = {};
  const bearer = header.replace(/^Bearer\s+/i, "");
  const pattern = /([a-zA-Z_][a-zA-Z0-9_-]*)=(?:"([^"]*)"|([^,\s]+))/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(bearer))) {
    params[match[1]] = match[2] ?? match[3] ?? "";
  }
  return params;
}

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = base64url(crypto.randomBytes(32));
  const codeChallenge = base64url(crypto.createHash("sha256").update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

export function createOAuthState(): string {
  return base64url(crypto.randomBytes(24));
}

export async function discoverMcpOAuth({
  connectorUrl,
  headers = {} as Record<string, string>,
  protocolVersion = "",
  fetchImpl = globalThis.fetch,
}: any = {}) {
  if (!connectorUrl) throw new Error("connectorUrl is required");
  const initialProtocolVersion = resolveInitialMcpProtocolVersion({ headers, protocolVersion });
  const challenge = await fetchAuthChallenge(connectorUrl, fetchImpl, initialProtocolVersion);
  const challengeParams = parseWwwAuthenticate(challenge.wwwAuthenticate);
  const resourceMetadata = await fetchProtectedResourceMetadata({
    connectorUrl,
    resourceMetadataUrl: challengeParams.resource_metadata,
    fetchImpl,
  });
  const authServer = firstString(resourceMetadata.authorization_servers);
  if (!authServer) {
    throw new Error("MCP OAuth protected resource metadata did not include authorization_servers");
  }
  const authMetadata = await fetchAuthorizationServerMetadata(authServer, fetchImpl);
  const authorizationEndpoint = stringOrEmpty(authMetadata.authorization_endpoint);
  const tokenEndpoint = stringOrEmpty(authMetadata.token_endpoint);
  if (!authorizationEndpoint || !tokenEndpoint) {
    throw new Error("MCP OAuth authorization server metadata is missing authorization_endpoint or token_endpoint");
  }
  return {
    connectorUrl,
    resourceMetadataUrl: resourceMetadata.url,
    authorizationServer: authServer,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint: stringOrEmpty(authMetadata.registration_endpoint),
    scope: stringOrEmpty(challengeParams.scope) || scopeFromResource(resourceMetadata),
    scopesSupported: stringArray(authMetadata.scopes_supported),
    grantTypesSupported: stringArray(authMetadata.grant_types_supported),
    resourceMetadata,
    authorizationMetadata: authMetadata,
  };
}

async function fetchWithRetry(fetchImpl: any, url: string, init?: any): Promise<any> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await fetchImpl(url, init);
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

export async function registerMcpOAuthClient({
  registrationEndpoint,
  redirectUri,
  scope = "",
  clientName = "SecDeck",
  fetchImpl = globalThis.fetch,
}: any = {}) {
  if (!registrationEndpoint) throw new Error("registrationEndpoint is required");
  if (!redirectUri) throw new Error("redirectUri is required");

  const metadata: Record<string, unknown> = {
    client_name: clientName,
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  if (scope) metadata.scope = scope;

  const response = await fetchWithRetry(fetchImpl, registrationEndpoint, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(metadata),
  });
  const text = await response.text();
  const data = parseJsonOrEmpty(text);
  if (!response.ok) {
    const oauthError = stringOrEmpty(data?.error);
    throw new McpHttpError(
      registrationFailureMessage(response.status, text, data),
      { status: response.status, body: text, headers: response.headers, oauthError },
    );
  }
  const clientId = stringOrEmpty(data.client_id);
  if (!clientId) throw new Error("OAuth dynamic client registration response did not include client_id");
  return {
    clientId,
    clientSecret: stringOrEmpty(data.client_secret),
    registrationAccessToken: stringOrEmpty(data.registration_access_token),
    registrationClientUri: stringOrEmpty(data.registration_client_uri),
  };
}

export async function createMcpOAuthAuthorization({
  connector,
  redirectUri,
  state = createOAuthState(),
  codeVerifier,
  codeChallenge,
  clientName = "SecDeck",
  fetchImpl = globalThis.fetch,
}: any = {}) {
  if (!connector?.id) throw new Error("connector.id is required");
  if (!connector?.url) throw new Error("connector.url is required");
  if (!redirectUri) throw new Error("redirectUri is required");
  const pkce = codeVerifier && codeChallenge ? { codeVerifier, codeChallenge } : createPkcePair();
  const discovery = await discoverMcpOAuth({
    connectorUrl: connector.url,
    headers: connector.headers,
    fetchImpl,
  });

  const scope = withOfflineAccess(discovery.scope, discovery.scopesSupported);

  const manualClientId = stringOrEmpty(connector.oauthClientId);
  let clientId = manualClientId;
  let clientSecret = stringOrEmpty(connector.oauthClientSecret);
  let clientIdSource = manualClientId ? (stringOrEmpty(connector.oauthClientIdSource) || "manual") : "";
  let registration: any = null;
  if (!clientId) {
    if (!discovery.registrationEndpoint) {
      throw new Error(
        "OAuth client ID is required: the authorization server does not support dynamic client registration. "
        + "Set the connector's OAuth Client ID manually.",
      );
    }
    registration = await registerMcpOAuthClient({
      registrationEndpoint: discovery.registrationEndpoint,
      redirectUri,
      scope,
      clientName,
      fetchImpl,
    });
    clientId = registration.clientId;
    clientSecret = registration.clientSecret;
    clientIdSource = "dcr";
  }

  const url = new URL(discovery.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("resource", connector.url);
  if (scope) url.searchParams.set("scope", scope);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", pkce.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return {
    url: url.href,
    session: {
      state,
      connectorId: connector.id,
      connectorUrl: connector.url,
      clientId,
      clientSecret,
      clientIdSource,
      registrationAccessToken: registration?.registrationAccessToken || "",
      registrationClientUri: registration?.registrationClientUri || "",
      redirectUri,
      codeVerifier: pkce.codeVerifier,
      tokenEndpoint: discovery.tokenEndpoint,
      authorizationServer: discovery.authorizationServer,
      scope,
      resource: connector.url,
      createdAt: Date.now(),
    },
    discovery,
  };
}

export async function exchangeMcpOAuthCode({
  tokenEndpoint,
  code,
  redirectUri,
  clientId,
  clientSecret = "",
  codeVerifier,
  resource,
  fetchImpl = globalThis.fetch,
}: any = {}) {
  if (!tokenEndpoint) throw new Error("tokenEndpoint is required");
  if (!code) throw new Error("code is required");
  if (!redirectUri) throw new Error("redirectUri is required");
  if (!clientId) throw new Error("clientId is required");
  if (!codeVerifier) throw new Error("codeVerifier is required");

  const body = new URLSearchParams();
  body.set("grant_type", "authorization_code");
  body.set("code", code);
  body.set("redirect_uri", redirectUri);
  body.set("client_id", clientId);
  body.set("code_verifier", codeVerifier);
  if (clientSecret) body.set("client_secret", clientSecret);
  if (resource) body.set("resource", resource);

  return postTokenRequest({ tokenEndpoint, body, fetchImpl, failurePrefix: "OAuth token exchange" });
}

export async function refreshMcpOAuthToken({
  tokenEndpoint,
  refreshToken,
  clientId,
  clientSecret = "",
  scope = "",
  resource,
  fetchImpl = globalThis.fetch,
}: any = {}) {
  if (!tokenEndpoint) throw new Error("tokenEndpoint is required");
  if (!refreshToken) throw new Error("refreshToken is required");
  if (!clientId) throw new Error("clientId is required");

  const body = new URLSearchParams();
  body.set("grant_type", "refresh_token");
  body.set("refresh_token", refreshToken);
  body.set("client_id", clientId);
  if (clientSecret) body.set("client_secret", clientSecret);
  if (scope) body.set("scope", scope);
  if (resource) body.set("resource", resource);

  // Refresh tokens are single-use and rotate: NEVER retry the POST on transport errors, otherwise a
  // rotated refresh_token can trigger server-side replay protection and revoke the whole token family.
  const token = await postTokenRequest({ tokenEndpoint, body, fetchImpl, failurePrefix: "OAuth token refresh", noRetry: true });
  if (!token.refreshToken) token.refreshToken = stringOrEmpty(refreshToken);
  return token;
}

async function postTokenRequest({ tokenEndpoint, body, fetchImpl, failurePrefix, noRetry = false }: any) {
  const init = {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  };
  const response = noRetry ? await fetchImpl(tokenEndpoint, init) : await fetchWithRetry(fetchImpl, tokenEndpoint, init);
  const text = await response.text();
  const data = parseJsonOrEmpty(text);
  if (!response.ok) {
    const oauthError = stringOrEmpty(data?.error);
    throw new McpHttpError(
      data?.error_description || data?.error || `${failurePrefix} failed with status ${response.status}`,
      { status: response.status, body: text, headers: response.headers, oauthError },
    );
  }
  const accessToken = stringOrEmpty(data.access_token);
  if (!accessToken) throw new Error(`${failurePrefix} response did not include access_token`);
  return {
    accessToken,
    refreshToken: stringOrEmpty(data.refresh_token),
    expiresIn: Number.isFinite(data.expires_in) ? data.expires_in : Number(data.expires_in || 0),
    scope: stringOrEmpty(data.scope),
    tokenType: stringOrEmpty(data.token_type) || "Bearer",
    tokenEndpoint,
    obtainedAt: Date.now(),
  };
}

async function fetchAuthChallenge(connectorUrl: string, fetchImpl: any, protocolVersion = MCP_PROTOCOL_VERSION) {
  const response = await fetchWithRetry(fetchImpl, connectorUrl, {
    method: "POST",
    headers: {
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      [MCP_PROTOCOL_VERSION_HEADER]: protocolVersion,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: "secdeck", title: "SecDeck", version: "0.2.0" },
      },
    }),
  });
  return {
    status: response.status,
    wwwAuthenticate: response.headers.get("WWW-Authenticate") || "",
  };
}

async function fetchProtectedResourceMetadata({ connectorUrl, resourceMetadataUrl, fetchImpl }: any) {
  const urls = resourceMetadataUrl
    ? [resourceMetadataUrl]
    : protectedResourceMetadataUrls(connectorUrl);
  for (const url of urls) {
    const response = await fetchWithRetry(fetchImpl, url);
    if (!response.ok) continue;
    const metadata = await response.json();
    return { ...metadata, url };
  }
  throw new Error("Unable to discover MCP OAuth protected resource metadata");
}

async function fetchAuthorizationServerMetadata(issuer: string, fetchImpl: any) {
  for (const url of authorizationServerMetadataUrls(issuer)) {
    const response = await fetchWithRetry(fetchImpl, url);
    if (!response.ok) continue;
    return response.json();
  }
  throw new Error("Unable to discover MCP OAuth authorization server metadata");
}

export function protectedResourceMetadataUrls(connectorUrl: string): string[] {
  const url = new URL(connectorUrl);
  const path = url.pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  const urls: string[] = [];
  if (path) urls.push(`${url.origin}/.well-known/oauth-protected-resource/${path}`);
  urls.push(`${url.origin}/.well-known/oauth-protected-resource`);
  return urls;
}

export function authorizationServerMetadataUrls(issuer: string): string[] {
  const url = new URL(issuer);
  const path = url.pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!path) {
    return [
      `${url.origin}/.well-known/oauth-authorization-server`,
      `${url.origin}/.well-known/openid-configuration`,
    ];
  }
  return [
    `${url.origin}/.well-known/oauth-authorization-server/${path}`,
    `${url.origin}/.well-known/openid-configuration/${path}`,
    `${url.origin}/${path}/.well-known/openid-configuration`,
  ];
}

function scopeFromResource(resourceMetadata: any): string {
  if (Array.isArray(resourceMetadata.scopes_supported) && resourceMetadata.scopes_supported.length > 0) {
    return resourceMetadata.scopes_supported.filter((scope: unknown) => typeof scope === "string" && scope).join(" ");
  }
  return "";
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && Boolean(item)) : [];
}

function withOfflineAccess(scope: string, scopesSupported: string[]): string {
  if (!stringArray(scopesSupported).includes("offline_access")) return scope || "";
  const scopes = stringOrEmpty(scope).split(/\s+/).filter(Boolean);
  if (!scopes.includes("offline_access")) scopes.push("offline_access");
  return scopes.join(" ");
}

function firstString(values: unknown): string {
  return Array.isArray(values) ? (values.find((value) => typeof value === "string" && value) || "") : "";
}

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function registrationFailureMessage(status: number, text: string, data: any): string {
  const structured = stringOrEmpty(data?.error_description) || stringOrEmpty(data?.error);
  if (structured) return structured;
  const body = stringOrEmpty(text).replace(/\s+/g, " ").slice(0, 240);
  return `OAuth dynamic client registration failed with status ${status}${body ? `: ${body}` : ""}`;
}

function parseJsonOrEmpty(text: string): any {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function base64url(buffer: Buffer): string {
  return Buffer.from(buffer)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
