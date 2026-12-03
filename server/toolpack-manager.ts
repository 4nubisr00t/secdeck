import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import zlib from "node:zlib";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";
import { checkUrlAgainstWorkspaceScope } from "./approval-gateway.js";
import { IDAPRO_MCP_PATH } from "./config.js";
import {
	getWorkspaceById,
	listMcpServersByWorkspace,
	listWorkspaceToolpacks,
	upsertWorkspaceToolpack,
} from "./db.js";

export type ToolpackId = "codec-pack" | "wmpf-pack" | "mobile-re-pack" | "http-pack";

export interface ToolpackProbeItem {
	label: string;
	available: boolean;
	detail: string;
}

export interface ToolpackMcpSuggestion {
	name: string;
	transport: "http" | "stdio";
	url?: string;
	command?: string;
	args?: string[];
	headers?: Record<string, string>;
	alreadyBound: boolean;
}

export interface ToolpackView {
	id: ToolpackId;
	name: string;
	description: string;
	category: "codec" | "miniprogram" | "mobile" | "http";
	enabled: boolean;
	defaultEnabled: boolean;
	config: Record<string, unknown>;
	probes: ToolpackProbeItem[];
	ready: boolean;
	statusText: string;
	tools: string[];
	mcpBindSuggestion?: ToolpackMcpSuggestion;
}

interface ToolpackDefinition {
	id: ToolpackId;
	name: string;
	description: string;
	category: ToolpackView["category"];
	defaultEnabled: boolean;
	defaultConfig: Record<string, unknown>;
	tools: string[];
}

const TOOLPACK_DEFS: ToolpackDefinition[] = [
	{
		id: "codec-pack",
		name: "编解码与数据转换工具包",
		description: "内置零依赖编解码、哈希摘要、JWT 解析与正则提取工具，用于载荷分析与凭证结构解码。",
		category: "codec",
		defaultEnabled: true,
		defaultConfig: {},
		tools: ["codec_transform", "codec_hash", "codec_jwt_decode", "codec_regex_extract"],
	},
	{
		id: "wmpf-pack",
		name: "WMPF 小程序工作台能力包",
		description: "对接本地 WMPFWorkbench-go HTTP MCP 服务，用于微信小程序解包、反编译分析与动态探测。",
		category: "miniprogram",
		defaultEnabled: false,
		defaultConfig: {
			endpoint: "http://127.0.0.1:18767/mcp",
			authToken: "",
			bindMcpName: "wmpf-workbench",
		},
		tools: [],
	},
	{
		id: "mobile-re-pack",
		name: "移动与二进制分析工具包",
		description: "探测本机 adb、jadx、apktool 与 IDA Pro MCP 环境，提供移动/二进制分析前置检查工具。",
		category: "mobile",
		defaultEnabled: false,
		defaultConfig: {
			idaMcpPath: IDAPRO_MCP_PATH,
			adbHost: "127.0.0.1:5555",
			bindMcpName: "idapro-mcp",
		},
		tools: ["mobile_env_check"],
	},
	{
		id: "http-pack",
		name: "HTTP 调试与代理能力包",
		description: "提供受 scope.json 严格校验的 HTTP 探测工具，支持按需路由至 Yakit / Burp 本地代理。",
		category: "http",
		defaultEnabled: false,
		defaultConfig: {
			proxyUrl: "http://127.0.0.1:8080",
			useProxy: false,
			insecureTls: true,
		},
		tools: ["http_inspect"],
	},
];

const cliProbeCache = new Map<string, { checkedAt: number; available: boolean; detail: string }>();
const CLI_CACHE_TTL_MS = 15_000;

function parseJsonSafe(raw: string | undefined): Record<string, unknown> {
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

async function probeBinary(cmd: string, args: string[]): Promise<{ available: boolean; detail: string }> {
	const key = `${cmd}:${args.join(" ")}`;
	const cached = cliProbeCache.get(key);
	if (cached && Date.now() - cached.checkedAt < CLI_CACHE_TTL_MS) {
		return { available: cached.available, detail: cached.detail };
	}

	const result = await new Promise<{ available: boolean; detail: string }>((resolve) => {
		const finder = process.platform === "win32" ? "where.exe" : "which";
		execFile(finder, [cmd], { timeout: 450, windowsHide: true }, (err, stdout) => {
			if (err || !stdout.trim()) {
				resolve({ available: false, detail: `未在 PATH 中找到 ${cmd}` });
				return;
			}
			const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim() || cmd;
			resolve({ available: true, detail: firstLine });
		});
	});
	cliProbeCache.set(key, { checkedAt: Date.now(), ...result });
	return result;
}

async function probeTcpHostPort(host: string, port: number, timeoutMs = 350): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = new net.Socket();
		let settled = false;
		const finish = (ok: boolean) => {
			if (settled) return;
			settled = true;
			try {
				socket.destroy();
			} catch {
				// ignore
			}
			resolve(ok);
		};
		socket.setTimeout(timeoutMs);
		socket.once("connect", () => finish(true));
		socket.once("timeout", () => finish(false));
		socket.once("error", () => finish(false));
		try {
			socket.connect(port, host);
		} catch {
			finish(false);
		}
	});
}

async function probeHttpEndpoint(endpointUrl: string, timeoutMs = 400): Promise<{ reachable: boolean; detail: string }> {
	let parsed: URL;
	try {
		parsed = new URL(endpointUrl);
	} catch {
		return { reachable: false, detail: "无效 URL" };
	}
	const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
	const tcpOk = await probeTcpHostPort(parsed.hostname, port, timeoutMs);
	if (!tcpOk) {
		return { reachable: false, detail: `${parsed.hostname}:${port} 未监听` };
	}
	return { reachable: true, detail: `${parsed.hostname}:${port} 端口可达` };
}

function createCodecTools() {
	const codecTransform = defineTool({
		name: "codec_transform",
		label: "Codec Transform",
		description:
			"Encode, decode, or format payloads locally without shell commands. Supports base64, base64url, url, hex, html, unicode, gzip_base64, json_pretty, json_minify.",
		parameters: Type.Object({
			op: Type.String({
				description:
					"Operation: base64_encode, base64_decode, base64url_encode, base64url_decode, url_encode, url_decode, hex_encode, hex_decode, html_encode, html_decode, unicode_escape, unicode_unescape, gzip_base64, ungzip_base64, json_pretty, json_minify",
			}),
			input: Type.String({ description: "Input text to transform." }),
		}),
		async execute(_toolCallId, params) {
			try {
				let output = "";
				switch (params.op) {
					case "base64_encode":
						output = Buffer.from(params.input, "utf8").toString("base64");
						break;
					case "base64_decode":
						output = Buffer.from(params.input.trim(), "base64").toString("utf8");
						break;
					case "base64url_encode":
						output = Buffer.from(params.input, "utf8").toString("base64url");
						break;
					case "base64url_decode":
						output = Buffer.from(params.input.trim(), "base64url").toString("utf8");
						break;
					case "url_encode":
						output = encodeURIComponent(params.input);
						break;
					case "url_decode":
						output = decodeURIComponent(params.input);
						break;
					case "hex_encode":
						output = Buffer.from(params.input, "utf8").toString("hex");
						break;
					case "hex_decode": {
						const cleaned = params.input.replace(/^0x/i, "").replace(/\s+/g, "");
						output = Buffer.from(cleaned, "hex").toString("utf8");
						break;
					}
					case "html_encode":
						output = params.input
							.replace(/&/g, "&amp;")
							.replace(/</g, "&lt;")
							.replace(/>/g, "&gt;")
							.replace(/"/g, "&quot;")
							.replace(/'/g, "&#39;");
						break;
					case "html_decode":
						output = params.input
							.replace(/&lt;/g, "<")
							.replace(/&gt;/g, ">")
							.replace(/&quot;/g, "\"")
							.replace(/&#39;/g, "'")
							.replace(/&amp;/g, "&");
						break;
					case "unicode_escape":
						output = Array.from(params.input)
							.map((ch) => {
								const code = ch.charCodeAt(0);
								return code > 127 ? `\\u${code.toString(16).padStart(4, "0")}` : ch;
							})
							.join("");
						break;
					case "unicode_unescape":
						output = params.input.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) =>
							String.fromCharCode(parseInt(hex, 16)),
						);
						break;
					case "gzip_base64":
						output = zlib.gzipSync(Buffer.from(params.input, "utf8")).toString("base64");
						break;
					case "ungzip_base64":
						output = zlib.gunzipSync(Buffer.from(params.input.trim(), "base64")).toString("utf8");
						break;
					case "json_pretty":
						output = JSON.stringify(JSON.parse(params.input), null, 2);
						break;
					case "json_minify":
						output = JSON.stringify(JSON.parse(params.input));
						break;
					default:
						return {
							content: [{ type: "text", text: `Unsupported codec op: ${params.op}` }],
							details: { ok: false, op: params.op } as Record<string, unknown>,
							isError: true,
						};
				}
				return {
					content: [{ type: "text", text: output }],
					details: { ok: true, op: params.op, length: output.length } as Record<string, unknown>,
				};
			} catch (err) {
				return {
					content: [{ type: "text", text: `Codec transform error: ${err instanceof Error ? err.message : String(err)}` }],
					details: { ok: false, op: params.op } as Record<string, unknown>,
					isError: true,
				};
			}
		},
	});

	const codecHash = defineTool({
		name: "codec_hash",
		label: "Codec Hash",
		description: "Compute cryptographic hash or HMAC locally (md5, sha1, sha256, sha512, hmac_sha256).",
		parameters: Type.Object({
			algorithm: Type.String({ description: "md5, sha1, sha256, sha512, or hmac_sha256." }),
			input: Type.String({ description: "Input text to hash." }),
			key: Type.Optional(Type.String({ description: "Secret key when algorithm is hmac_sha256." })),
		}),
		async execute(_toolCallId, params) {
			try {
				let digest = "";
				const alg = params.algorithm.toLowerCase();
				if (alg === "hmac_sha256") {
					digest = crypto.createHmac("sha256", params.key ?? "").update(params.input, "utf8").digest("hex");
				} else if (alg === "md5" || alg === "sha1" || alg === "sha256" || alg === "sha512") {
					digest = crypto.createHash(alg).update(params.input, "utf8").digest("hex");
				} else {
					return {
						content: [{ type: "text", text: `Unsupported algorithm: ${params.algorithm}` }],
						details: { ok: false, algorithm: params.algorithm } as Record<string, unknown>,
						isError: true,
					};
				}
				return {
					content: [{ type: "text", text: digest }],
					details: { ok: true, algorithm: alg, digest } as Record<string, unknown>,
				};
			} catch (err) {
				return {
					content: [{ type: "text", text: `Hash failed: ${err instanceof Error ? err.message : String(err)}` }],
					details: { ok: false, algorithm: params.algorithm } as Record<string, unknown>,
					isError: true,
				};
			}
		},
	});

	const codecJwtDecode = defineTool({
		name: "codec_jwt_decode",
		label: "Codec JWT Decode",
		description: "Decode a JWT token header and payload without verification, flagging alg=none or missing/expired exp.",
		parameters: Type.Object({
			token: Type.String({ description: "Raw JWT token string (header.payload.signature)." }),
		}),
		async execute(_toolCallId, params) {
			const clean = params.token.replace(/^Bearer\s+/i, "").trim();
			const parts = clean.split(".");
			if (parts.length < 2) {
				return {
					content: [{ type: "text", text: "Invalid JWT format (expected at least 2 dot-separated segments)." }],
					details: { ok: false } as Record<string, unknown>,
					isError: true,
				};
			}
			try {
				const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as Record<string, unknown>;
				const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
				const notes: string[] = [];
				const alg = String(header.alg || "");
				if (alg.toLowerCase() === "none" || !alg) notes.push("WARNING: alg is missing or 'none'");
				if (!parts[2]) notes.push("WARNING: signature segment is empty");
				if (typeof payload.exp === "number") {
					const expired = payload.exp * 1000 < Date.now();
					notes.push(`exp=${new Date(payload.exp * 1000).toISOString()} (${expired ? "EXPIRED" : "VALID_TIME"})`);
				} else {
					notes.push("NOTE: no exp claim present");
				}
				const out = JSON.stringify({ header, payload, signatureLength: parts[2]?.length ?? 0, notes }, null, 2);
				return {
					content: [{ type: "text", text: out }],
					details: { ok: true, alg, notes } as Record<string, unknown>,
				};
			} catch (err) {
				return {
					content: [{ type: "text", text: `JWT decode error: ${err instanceof Error ? err.message : String(err)}` }],
					details: { ok: false } as Record<string, unknown>,
					isError: true,
				};
			}
		},
	});

	const codecRegexExtract = defineTool({
		name: "codec_regex_extract",
		label: "Codec Regex Extract",
		description: "Extract matching substrings or capture groups from text using a JavaScript RegExp (max 100 matches).",
		parameters: Type.Object({
			pattern: Type.String({ description: "RegExp pattern string." }),
			text: Type.String({ description: "Input text to scan." }),
			flags: Type.Optional(Type.String({ description: "RegExp flags, default 'g'." })),
		}),
		async execute(_toolCallId, params) {
			try {
				const flags = params.flags?.includes("g") ? params.flags : `${params.flags || ""}g`;
				const re = new RegExp(params.pattern, flags);
				const matches: Array<{ match: string; groups: string[]; index: number }> = [];
				let m: RegExpExecArray | null;
				while ((m = re.exec(params.text)) !== null && matches.length < 100) {
					matches.push({ match: m[0], groups: m.slice(1), index: m.index });
					if (m[0].length === 0) re.lastIndex += 1;
				}
				return {
					content: [{ type: "text", text: JSON.stringify({ count: matches.length, matches }, null, 2) }],
					details: { ok: true, count: matches.length } as Record<string, unknown>,
				};
			} catch (err) {
				return {
					content: [{ type: "text", text: `Regex error: ${err instanceof Error ? err.message : String(err)}` }],
					details: { ok: false } as Record<string, unknown>,
					isError: true,
				};
			}
		},
	});

	return [codecTransform, codecHash, codecJwtDecode, codecRegexExtract];
}

function createMobileEnvTool(config: Record<string, unknown>) {
	return defineTool({
		name: "mobile_env_check",
		label: "Mobile Env Check",
		description: "Check availability of adb, jadx, apktool, connected Android devices, and local IDA Pro MCP path.",
		parameters: Type.Object({}),
		async execute() {
			const [adb, jadx, apktool] = await Promise.all([
				probeBinary("adb", ["version"]),
				probeBinary("jadx", ["--version"]),
				probeBinary("apktool", ["--version"]),
			]);
			const idaPath = typeof config.idaMcpPath === "string" ? config.idaMcpPath.trim() : "";
			const idaExists = Boolean(idaPath && fs.existsSync(idaPath));
			let adbDevicesOutput = "(adb not available)";
			if (adb.available) {
				adbDevicesOutput = await new Promise<string>((resolve) => {
					execFile("adb", ["devices", "-l"], { timeout: 1500, windowsHide: true }, (err, stdout, stderr) => {
						if (err) resolve(stderr.trim() || err.message);
						else resolve(stdout.trim() || "(empty)");
					});
				});
			}
			const report = {
				adb,
				adbDevices: adbDevicesOutput,
				jadx,
				apktool,
				idaMcpPath: { path: idaPath, exists: idaExists },
				adbHost: String(config.adbHost || ""),
			};
			return {
				content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
				details: report as unknown as Record<string, unknown>,
			};
		},
	});
}

function createHttpInspectTool(workspaceId: string, config: Record<string, unknown>) {
	return defineTool({
		name: "http_inspect",
		label: "HTTP Inspect",
		description:
			"Send a scope-checked HTTP/HTTPS request to an authorized target URL, optionally routing via configured proxy (e.g. Yakit/Burp).",
		parameters: Type.Object({
			url: Type.String({ description: "Target HTTP or HTTPS URL (validated against workspace scope.json)." }),
			method: Type.Optional(Type.String({ description: "HTTP method (GET, POST, PUT, DELETE, PATCH, HEAD, OPTIONS)." })),
			headers: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "Optional request headers." })),
			body: Type.Optional(Type.String({ description: "Optional request body text." })),
			followRedirects: Type.Optional(Type.Boolean({ description: "If true, follow up to 5 scope-checked 30x redirects. Default false (returns raw 30x + Location header)." })),
			useProxy: Type.Optional(Type.Boolean({ description: "Override pack proxy setting for this request." })),
			timeoutMs: Type.Optional(Type.Number({ description: "Request timeout in milliseconds (default 10000, max 25000)." })),
		}),
		async execute(_toolCallId, params, signal) {
			const ws = getWorkspaceById(workspaceId);
			if (!ws) {
				return {
					content: [{ type: "text", text: "Workspace not found." }],
					details: { ok: false } as Record<string, unknown>,
					isError: true,
				};
			}

			const scopeCheck = checkUrlAgainstWorkspaceScope(ws, params.url);
			if (!scopeCheck.ok) {
				return {
					content: [{ type: "text", text: `Scope check blocked request: ${scopeCheck.reason}` }],
					details: { ok: false, blocked: true, reason: scopeCheck.reason } as Record<string, unknown>,
					isError: true,
				};
			}

			const method = (params.method || "GET").toUpperCase();
			const useProxy = params.useProxy !== undefined ? params.useProxy : Boolean(config.useProxy);
			const proxyUrl = typeof config.proxyUrl === "string" ? config.proxyUrl.trim() : "";
			const insecureTls = Boolean(config.insecureTls);
			const timeoutMs = Math.min(Math.max(Number(params.timeoutMs || 10000), 500), 25000);

			let dispatcher: Dispatcher | undefined;
			try {
				if (useProxy && proxyUrl) {
					dispatcher = new ProxyAgent({
						uri: proxyUrl,
						requestTls: { rejectUnauthorized: !insecureTls },
					});
				} else if (insecureTls) {
					dispatcher = new Agent({
						connect: { rejectUnauthorized: false },
					});
				}

				const ac = new AbortController();
				const timer = setTimeout(() => ac.abort(), timeoutMs);
				const onAbort = () => ac.abort();
				signal?.addEventListener("abort", onAbort, { once: true });

				try {
					const started = Date.now();
					const followRedirects = Boolean(params.followRedirects);
					let currentUrl = params.url;
					let currentMethod = method;
					const redirectChain: string[] = [];
					let res = await undiciFetch(currentUrl, {
						method: currentMethod,
						headers: params.headers,
						body: currentMethod === "GET" || currentMethod === "HEAD" ? undefined : params.body,
						redirect: "manual",
						dispatcher,
						signal: ac.signal,
					});

					while (followRedirects && res.status >= 300 && res.status < 400 && redirectChain.length < 5) {
						const loc = res.headers.get("location");
						if (!loc) break;
						const nextUrl = new URL(loc, currentUrl).toString();
						const hopScope = checkUrlAgainstWorkspaceScope(ws, nextUrl);
						if (!hopScope.ok) {
							return {
								content: [{ type: "text", text: `Scope check blocked redirect hop -> ${nextUrl}: ${hopScope.reason}` }],
								details: { ok: false, blocked: true, redirectChain, reason: hopScope.reason } as Record<string, unknown>,
								isError: true,
							};
						}
						redirectChain.push(`${res.status} -> ${nextUrl}`);
						currentUrl = nextUrl;
						if (res.status === 301 || res.status === 302 || res.status === 303) {
							currentMethod = "GET";
						}
						res = await undiciFetch(currentUrl, {
							method: currentMethod,
							headers: params.headers,
							redirect: "manual",
							dispatcher,
							signal: ac.signal,
						});
					}

					const elapsedMs = Date.now() - started;
					const rawText = await res.text();
					const truncated = rawText.length > 24_000;
					const bodyPreview = truncated ? `${rawText.slice(0, 24_000)}\n...[truncated ${rawText.length - 24_000} chars]` : rawText;
					const resHeaders: Record<string, string | string[]> = {};
					res.headers.forEach((v, k) => {
						if (k.toLowerCase() !== "set-cookie") resHeaders[k] = v;
					});
					const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
					if (setCookies.length > 0) {
						resHeaders["set-cookie"] = setCookies;
					}

					const textOut = [
						`HTTP ${res.status} ${res.statusText} (${elapsedMs}ms)${useProxy && proxyUrl ? ` via ${proxyUrl}` : ""}`,
						...(redirectChain.length > 0 ? [`Redirect Chain: ${redirectChain.join(" | ")}`] : []),
						"",
						"Response Headers:",
						JSON.stringify(resHeaders, null, 2),
						"",
						"Response Body:",
						bodyPreview,
					].join("\n");

					return {
						content: [{ type: "text", text: textOut }],
						details: {
							ok: res.ok,
							status: res.status,
							elapsedMs,
							viaProxy: useProxy && proxyUrl ? proxyUrl : null,
							truncated,
						} as Record<string, unknown>,
					};
				} finally {
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				}
			} catch (err) {
				return {
					content: [{ type: "text", text: `HTTP inspect error: ${err instanceof Error ? err.message : String(err)}` }],
					details: { ok: false } as Record<string, unknown>,
					isError: true,
				};
			} finally {
				if (dispatcher && "close" in dispatcher && typeof dispatcher.close === "function") {
					void dispatcher.close();
				}
			}
		},
	});
}

export class ToolpackManager {
	private getMergedState(workspaceId: string): Map<ToolpackId, { enabled: boolean; config: Record<string, unknown> }> {
		const rows = listWorkspaceToolpacks(workspaceId);
		const rowMap = new Map(rows.map((r) => [r.pack_id, r]));
		const stateMap = new Map<ToolpackId, { enabled: boolean; config: Record<string, unknown> }>();
		for (const def of TOOLPACK_DEFS) {
			const row = rowMap.get(def.id);
			const enabled = row ? Boolean(row.enabled) : def.defaultEnabled;
			const config = { ...def.defaultConfig, ...parseJsonSafe(row?.config_json) };
			stateMap.set(def.id, { enabled, config });
		}
		return stateMap;
	}

	async listWorkspaceToolpacks(workspaceId: string): Promise<ToolpackView[]> {
		const stateMap = this.getMergedState(workspaceId);
		const mcpServers = listMcpServersByWorkspace(workspaceId);

		const views = await Promise.all(
			TOOLPACK_DEFS.map(async (def): Promise<ToolpackView> => {
				const st = stateMap.get(def.id)!;
				const cfg = st.config;
				const probes: ToolpackProbeItem[] = [];
				let ready = true;
				let statusText = "就绪";
				let mcpBindSuggestion: ToolpackMcpSuggestion | undefined;

				if (def.id === "codec-pack") {
					probes.push({ label: "内置运行时", available: true, detail: "Node Crypto / Zlib / JWT" });
					ready = true;
					statusText = st.enabled ? "已启用 (内置就绪)" : "未启用";
				} else if (def.id === "wmpf-pack") {
					const endpoint = String(cfg.endpoint || "http://127.0.0.1:18767/mcp").trim();
					const bindName = String(cfg.bindMcpName || "wmpf-workbench").trim();
					const authToken = String(cfg.authToken || "").trim();
					const probe = await probeHttpEndpoint(endpoint, 350);
					const bound = mcpServers.some(
						(s) => s.name === bindName || (s.transport === "http" && s.url === endpoint),
					);
					probes.push({ label: "WMPF MCP 端点", available: probe.reachable, detail: probe.detail });
					probes.push({
						label: "工作区 MCP 绑定",
						available: bound,
						detail: bound ? `已绑定 (${bindName})` : "尚未加入工作区 MCP",
					});
					ready = probe.reachable;
					statusText = !st.enabled
						? probe.reachable
							? "未启用 (端点在线)"
							: "未启用 (端点离线)"
						: probe.reachable
							? bound
								? "已启用并已接入 MCP"
								: "已启用 (请接入 HTTP MCP)"
							: "已启用 (等待 WMPF 服务启动)";
					mcpBindSuggestion = {
						name: bindName,
						transport: "http",
						url: endpoint,
						headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
						alreadyBound: bound,
					};
				} else if (def.id === "mobile-re-pack") {
					const [adb, jadx, apktool] = await Promise.all([
						probeBinary("adb", ["version"]),
						probeBinary("jadx", ["--version"]),
						probeBinary("apktool", ["--version"]),
					]);
					const idaPath = String(cfg.idaMcpPath || "").trim();
					const idaExists = Boolean(idaPath && fs.existsSync(idaPath));
					const bindName = String(cfg.bindMcpName || "idapro-mcp").trim();
					const idaBound = mcpServers.some((s) => s.name === bindName);

					probes.push({ label: "adb", available: adb.available, detail: adb.detail });
					probes.push({ label: "jadx", available: jadx.available, detail: jadx.detail });
					probes.push({ label: "apktool", available: apktool.available, detail: apktool.detail });
					probes.push({
						label: "IDA Pro MCP",
						available: idaExists,
						detail: idaExists ? idaPath : "未找到路径",
					});

					const availCount = [adb.available, jadx.available, apktool.available, idaExists].filter(Boolean).length;
					ready = availCount > 0;
					statusText = st.enabled ? `已启用 (${availCount}/4 项工具可用)` : `未启用 (${availCount}/4 项工具可用)`;
					if (idaExists) {
						mcpBindSuggestion = {
							name: bindName,
							transport: "stdio",
							command: "node",
							args: [idaPath],
							alreadyBound: idaBound,
						};
					}
				} else if (def.id === "http-pack") {
					const proxyUrl = String(cfg.proxyUrl || "http://127.0.0.1:8080").trim();
					const useProxy = Boolean(cfg.useProxy);
					let proxyOk = false;
					let proxyDetail = "直连模式";
					if (proxyUrl) {
						const probe = await probeHttpEndpoint(proxyUrl, 350);
						proxyOk = probe.reachable;
						proxyDetail = `${probe.detail}${useProxy ? " (代理开启)" : " (直连优先)"}`;
					}
					probes.push({ label: "代理监听", available: proxyOk, detail: proxyDetail });
					probes.push({ label: "scope.json 校验", available: true, detail: "强制范围检查" });
					ready = !useProxy || proxyOk;
					statusText = !st.enabled
						? "未启用"
						: useProxy
							? proxyOk
								? "已启用 (代理在线)"
								: "已启用 (代理端口未监听)"
							: "已启用 (直连模式)";
				}

				return {
					id: def.id,
					name: def.name,
					description: def.description,
					category: def.category,
					enabled: st.enabled,
					defaultEnabled: def.defaultEnabled,
					config: cfg,
					probes,
					ready,
					statusText,
					tools: def.tools,
					mcpBindSuggestion,
				};
			}),
		);

		return views;
	}

	async updateWorkspaceToolpack(
		workspaceId: string,
		packId: string,
		patch: { enabled?: boolean; config?: Record<string, unknown> },
	): Promise<ToolpackView | undefined> {
		const def = TOOLPACK_DEFS.find((d) => d.id === packId);
		if (!def) return undefined;
		const stateMap = this.getMergedState(workspaceId);
		const cur = stateMap.get(def.id)!;
		const nextEnabled = patch.enabled !== undefined ? patch.enabled : cur.enabled;
		const nextConfig = patch.config ? { ...cur.config, ...patch.config } : cur.config;
		upsertWorkspaceToolpack({
			workspace_id: workspaceId,
			pack_id: def.id,
			enabled: nextEnabled,
			config_json: JSON.stringify(nextConfig),
		});
		const all = await this.listWorkspaceToolpacks(workspaceId);
		return all.find((t) => t.id === def.id);
	}

	createEnabledTools(workspaceId: string): ToolDefinition[] {
		const stateMap = this.getMergedState(workspaceId);
		const tools: ToolDefinition[] = [];
		if (stateMap.get("codec-pack")?.enabled) {
			tools.push(...(createCodecTools() as unknown as ToolDefinition[]));
		}
		const mobileSt = stateMap.get("mobile-re-pack");
		if (mobileSt?.enabled) {
			tools.push(createMobileEnvTool(mobileSt.config) as unknown as ToolDefinition);
		}
		const httpSt = stateMap.get("http-pack");
		if (httpSt?.enabled) {
			tools.push(createHttpInspectTool(workspaceId, httpSt.config) as unknown as ToolDefinition);
		}
		return tools;
	}

	getEnabledPromptAddon(workspaceId: string): string {
		const stateMap = this.getMergedState(workspaceId);
		const activeNotes: string[] = [];
		if (stateMap.get("codec-pack")?.enabled) {
			activeNotes.push("- [codec-pack] 已启用：处理 Base64/Hex/URL/JWT/Gzip/Hash/正则提取时优先使用 codec_* 本地工具。");
		}
		const wmpf = stateMap.get("wmpf-pack");
		if (wmpf?.enabled) {
			activeNotes.push(
				`- [wmpf-pack] 已启用：端点 ${String(wmpf.config.endpoint || "http://127.0.0.1:18767/mcp")}；若工作区已绑定 WMPF MCP，可直接调用其 mcp_* 工具开展小程序解包/逆向分析。`,
			);
		}
		const mobile = stateMap.get("mobile-re-pack");
		if (mobile?.enabled) {
			activeNotes.push("- [mobile-re-pack] 已启用：开展移动或二进制分析前可调用 mobile_env_check 核对 adb/jadx/apktool/IDA 环境。");
		}
		const http = stateMap.get("http-pack");
		if (http?.enabled) {
			activeNotes.push(
				`- [http-pack] 已启用：可通过 http_inspect 发送受 scope.json 保护的 HTTP 请求（代理配置：${Boolean(http.config.useProxy) ? String(http.config.proxyUrl || "已启用") : "直连"}）。`,
			);
		}
		if (activeNotes.length === 0) return "";
		return ["<enabled_toolpacks>", ...activeNotes, "</enabled_toolpacks>"].join("\n");
	}
}
