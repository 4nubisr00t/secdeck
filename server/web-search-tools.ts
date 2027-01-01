import { ignoreExpectedError } from "./ignore-expected-error.js";
import * as dns from "node:dns/promises";
import * as net from "node:net";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { EnvHttpProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";
import { getUserPreferences } from "./provider-manager.js";
import { spillLargeToolOutput } from "./runtime/tool-output-spill.js";

export interface WebSearchItem {
	title: string;
	url: string;
	snippet: string;
	source: string;
}

const BROWSER_UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

let sharedProxyDispatcher: Dispatcher | null | undefined;
function getProxyDispatcher(): Dispatcher | undefined {
	if (sharedProxyDispatcher !== undefined) return sharedProxyDispatcher ?? undefined;
	const hasProxy = Boolean(
		process.env.HTTPS_PROXY ||
			process.env.https_proxy ||
			process.env.HTTP_PROXY ||
			process.env.http_proxy,
	);
	if (!hasProxy) {
		sharedProxyDispatcher = null;
		return undefined;
	}
	try {
		sharedProxyDispatcher = new EnvHttpProxyAgent();
		return sharedProxyDispatcher;
	} catch {
		sharedProxyDispatcher = null;
		return undefined;
	}
}

export function decodeHtmlEntities(input: string): string {
	return input
		.replace(/&nbsp;|&ensp;|&emsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&apos;/gi, "'")
		.replace(/&#0?183;|&middot;/gi, "·")
		.replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
			const code = Number.parseInt(hex, 16);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
		})
		.replace(/&#(\d+);/g, (_, dec: string) => {
			const code = Number.parseInt(dec, 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
		});
}

export function htmlToReadableText(html: string, maxChars = 12000): string {
	let cleaned = html
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
		.replace(/<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag: string, body: string) => {
			const lvl = Number(tag[1]) || 2;
			return `\n\n${"#".repeat(Math.min(6, lvl))} ${body.replace(/<[^>]+>/g, " ").trim()}\n`;
		})
		.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, body: string) => {
			return `\n\`\`\`\n${body.replace(/<[^>]+>/g, "")}\n\`\`\`\n`;
		})
		.replace(/<li\b[^>]*>/gi, "\n- ")
		.replace(/<(?:p|div|section|article|br|tr|hr)\b[^>]*\/?>/gi, "\n")
		.replace(/<[^>]+>/g, " ");

	cleaned = decodeHtmlEntities(cleaned)
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n[ \t]+/g, "\n")
		.replace(/[ \t]{2,}/g, " ")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	if (cleaned.length > maxChars) {
		return `${cleaned.slice(0, maxChars)}\n\n...[truncated ${cleaned.length - maxChars} chars]`;
	}
	return cleaned;
}

export function isPrivateOrReservedIp(ip: string): boolean {
	const cleaned = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
	if (net.isIPv4(cleaned)) {
		const parts = cleaned.split(".").map(Number);
		if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
		const [a, b] = parts;
		if (a === 0 || a === 10 || a === 127) return true;
		if (a === 169 && b === 254) return true; // link-local / cloud metadata
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
		if (a >= 224) return true;
		return false;
	}
	if (net.isIPv6(cleaned)) {
		if (cleaned === "::" || cleaned === "::1") return true;
		if (cleaned.startsWith("::ffff:")) {
			return isPrivateOrReservedIp(cleaned.slice("::ffff:".length));
		}
		if (cleaned.startsWith("fc") || cleaned.startsWith("fd")) return true; // ULA
		if (cleaned.startsWith("fe8") || cleaned.startsWith("fe9") || cleaned.startsWith("fea") || cleaned.startsWith("feb")) {
			return true; // link-local
		}
		if (cleaned.startsWith("ff")) return true; // multicast
		return false;
	}
	return true;
}

export async function validatePublicFetchUrl(rawUrl: string): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		return { ok: false, reason: "无效 URL 格式，请传入完整的 http:// 或 https:// 链接。" };
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return { ok: false, reason: `不支持的协议 ${parsed.protocol}，web_fetch 仅允许 http/https 公网文档。` };
	}
	const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
	if (
		!host ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local") ||
		host.endsWith(".internal") ||
		host === "metadata.google.internal"
	) {
		return {
			ok: false,
			reason: `web_fetch 禁止访问本地/内网/云元数据地址 (${host})；若需访问授权靶标请使用 http_inspect 或 browser_navigate。`,
		};
	}
	if (net.isIP(host)) {
		if (isPrivateOrReservedIp(host)) {
			return {
				ok: false,
				reason: `web_fetch 禁止访问私有/回环 IP (${host})；若需访问授权靶标请使用 http_inspect 或 browser_navigate。`,
			};
		}
		return { ok: true, url: parsed };
	}
	try {
		const addrs = await dns.lookup(host, { all: true });
		for (const entry of addrs) {
			if (isPrivateOrReservedIp(entry.address)) {
				return {
					ok: false,
					reason: `域名 ${host} 解析到了私有/回环 IP (${entry.address})，web_fetch 已拦截。`,
				};
			}
		}
	} catch (err) {
		ignoreExpectedError("web-search: local DNS lookup failed under proxy; allow public hostname", err);
	}
	return { ok: true, url: parsed };
}

export function parseBaiduSearchHtml(html: string, limit = 8): WebSearchItem[] {
	const chunks = html.split(/(?=<div[^>]+class="[^"]*c-container[^"]*")/i).slice(1);
	const results: WebSearchItem[] = [];
	const seen = new Set<string>();

	for (const chunk of chunks) {
		if (results.length >= limit) break;
		const cleanChunk = chunk.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
		const mu = cleanChunk.match(/\bmu="([^"]+)"/i)?.[1];
		const h3 = cleanChunk.match(/<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
		if (!h3) continue;

		const title = decodeHtmlEntities(h3[2].replace(/<[^>]+>/g, " "))
			.replace(/\s+/g, " ")
			.trim();
		const rawUrl = mu && /^https?:\/\//i.test(mu) ? mu : h3[1];
		const url = decodeHtmlEntities(rawUrl).trim();
		if (!title || !url || seen.has(url)) continue;
		seen.add(url);

		const h3End = cleanChunk.indexOf("</h3>");
		const after = h3End >= 0 ? cleanChunk.slice(h3End + 5) : cleanChunk;
		const snMatch =
			after.match(/<span[^>]*class="[^"]*content-right[^"]*"[^>]*>([\s\S]*?)<\/span>/i) ||
			after.match(/<div[^>]*class="[^"]*(?:c-abstract|content-right|summary)[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
			after.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
		let snippet = decodeHtmlEntities((snMatch?.[1] || "").replace(/<[^>]+>/g, " "))
			.replace(/\s+/g, " ")
			.trim();
		// Guard against trailing JSON blob fragments occasionally embedded inside Baidu cards
		const jsonTrail = snippet.search(/["']\}\s*\]|,"isSingleLine"|,"clamp":/);
		if (jsonTrail > 0) snippet = snippet.slice(0, jsonTrail).trim();
		snippet = snippet.slice(0, 260);

		results.push({ title, url, snippet, source: "baidu" });
	}
	return results;
}

async function searchBaiduDirect(query: string, limit: number): Promise<WebSearchItem[]> {
	const url = `https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=${Math.min(15, Math.max(5, limit + 2))}`;
	const res = await undiciFetch(url, {
		headers: {
			"User-Agent": BROWSER_UA,
			Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
			"Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
		},
		signal: AbortSignal.timeout(10_000),
	});
	if (!res.ok) return [];
	const html = await res.text();
	return parseBaiduSearchHtml(html, limit);
}

async function searchOfficialAdvisory(vulnId: string): Promise<WebSearchItem[]> {
	const out: WebSearchItem[] = [];
	const dispatcher = getProxyDispatcher();

	const [osvRes, nvdRes] = await Promise.allSettled([
		undiciFetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(vulnId)}`, {
			dispatcher,
			headers: { "User-Agent": "SecDeck/0.2" },
			signal: AbortSignal.timeout(8_000),
		}).then(async (r) => (r.ok ? ((await r.json()) as Record<string, unknown>) : null)),
		/^CVE-\d{4}-\d{4,}$/i.test(vulnId)
			? undiciFetch(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${encodeURIComponent(vulnId.toUpperCase())}`, {
					dispatcher,
					headers: { "User-Agent": "SecDeck/0.2" },
					signal: AbortSignal.timeout(8_000),
				}).then(async (r) => (r.ok ? ((await r.json()) as Record<string, unknown>) : null))
			: Promise.resolve(null),
	]);

	if (osvRes.status === "fulfilled" && osvRes.value) {
		const d = osvRes.value;
		const summary = String(d.summary || d.details || "").replace(/\s+/g, " ").trim().slice(0, 340);
		const refs = Array.isArray(d.references) ? (d.references as Array<{ url?: string }>) : [];
		const firstRef = refs.find((r) => typeof r?.url === "string")?.url || `https://osv.dev/vulnerability/${vulnId}`;
		if (summary) {
			out.push({
				title: `[OSV 官方通告] ${String(d.id || vulnId)}`,
				url: firstRef,
				snippet: summary,
				source: "osv",
			});
		}
	}

	if (nvdRes.status === "fulfilled" && nvdRes.value) {
		const vulns = Array.isArray(nvdRes.value.vulnerabilities)
			? (nvdRes.value.vulnerabilities as Array<{ cve?: Record<string, unknown> }>)
			: [];
		const cve = vulns[0]?.cve;
		if (cve) {
			const descs = Array.isArray(cve.descriptions)
				? (cve.descriptions as Array<{ lang?: string; value?: string }>)
				: [];
			const desc = (descs.find((d) => d.lang === "en") || descs[0])?.value || "";
			const id = String(cve.id || vulnId.toUpperCase());
			if (desc) {
				out.push({
					title: `[NVD 官方记录] ${id}`,
					url: `https://nvd.nist.gov/vuln/detail/${id}`,
					snippet: desc.replace(/\s+/g, " ").trim().slice(0, 340),
					source: "nvd",
				});
			}
		}
	}
	return out;
}

async function searchGithubRepos(query: string, limit: number): Promise<WebSearchItem[]> {
	const dispatcher = getProxyDispatcher();
	const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=${Math.min(10, limit)}`;
	const res = await undiciFetch(url, {
		dispatcher,
		headers: {
			"User-Agent": "SecDeck/0.2",
			Accept: "application/vnd.github+json",
		},
		signal: AbortSignal.timeout(8_000),
	});
	if (!res.ok) return [];
	const data = (await res.json()) as {
		items?: Array<{ full_name?: string; html_url?: string; description?: string; stargazers_count?: number }>;
	};
	return (data.items || []).slice(0, limit).map((repo) => ({
		title: `${repo.full_name || "GitHub Repo"} (★${repo.stargazers_count ?? 0})`,
		url: repo.html_url || "",
		snippet: String(repo.description || "").slice(0, 220),
		source: "github",
	}));
}

async function searchWikipedia(query: string, limit: number): Promise<WebSearchItem[]> {
	const dispatcher = getProxyDispatcher();
	const isZh = /[\u4e00-\u9fff]/.test(query);
	const host = isZh ? "zh.wikipedia.org" : "en.wikipedia.org";
	const url = `https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=${Math.min(5, limit)}`;
	const res = await undiciFetch(url, {
		dispatcher,
		headers: { "User-Agent": "SecDeck/0.2" },
		signal: AbortSignal.timeout(7_000),
	});
	if (!res.ok) return [];
	const data = (await res.json()) as {
		query?: { search?: Array<{ title?: string; snippet?: string }> };
	};
	return (data.query?.search || []).slice(0, limit).map((item) => {
		const title = String(item.title || "");
		return {
			title: `[Wikipedia] ${title}`,
			url: `https://${host}/wiki/${encodeURIComponent(title.replace(/\s+/g, "_"))}`,
			snippet: decodeHtmlEntities(String(item.snippet || "").replace(/<[^>]+>/g, " "))
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, 220),
			source: "wikipedia",
		};
	});
}

async function searchGoogleApiIfConfigured(query: string, limit: number): Promise<WebSearchItem[] | null> {
	const dispatcher = getProxyDispatcher();

	// 1. Official Google Custom Search JSON API (GOOGLE_SEARCH_API_KEY + GOOGLE_SEARCH_CX)
	const gKey = (process.env.GOOGLE_SEARCH_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
	const gCx = (process.env.GOOGLE_SEARCH_CX || process.env.GOOGLE_CSE_ID || "").trim();
	if (gKey && gCx) {
		const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(gKey)}&cx=${encodeURIComponent(gCx)}&q=${encodeURIComponent(query)}&num=${Math.min(10, limit)}`;
		const res = await undiciFetch(url, { dispatcher, signal: AbortSignal.timeout(10_000) });
		if (res.ok) {
			const data = (await res.json()) as {
				items?: Array<{ title?: string; link?: string; snippet?: string }>;
			};
			if (Array.isArray(data.items) && data.items.length > 0) {
				return data.items.slice(0, limit).map((it) => ({
					title: String(it.title || ""),
					url: String(it.link || ""),
					snippet: String(it.snippet || "").replace(/\s+/g, " ").trim().slice(0, 260),
					source: "google",
				}));
			}
		}
	}

	// 2. Serper.dev Google Search API (SERPER_API_KEY)
	const serperKey = (process.env.SERPER_API_KEY || "").trim();
	if (serperKey) {
		const res = await undiciFetch("https://google.serper.dev/search", {
			method: "POST",
			dispatcher,
			headers: { "X-API-KEY": serperKey, "Content-Type": "application/json" },
			body: JSON.stringify({ q: query, num: limit }),
			signal: AbortSignal.timeout(10_000),
		});
		if (res.ok) {
			const data = (await res.json()) as {
				organic?: Array<{ title?: string; link?: string; snippet?: string }>;
			};
			if (Array.isArray(data.organic) && data.organic.length > 0) {
				return data.organic.slice(0, limit).map((it) => ({
					title: String(it.title || ""),
					url: String(it.link || ""),
					snippet: String(it.snippet || "").replace(/\s+/g, " ").trim().slice(0, 260),
					source: "google-serper",
				}));
			}
		}
	}

	return null;
}

async function searchTavilyIfConfigured(query: string, limit: number): Promise<WebSearchItem[] | null> {
	const apiKey = (process.env.TAVILY_API_KEY || "").trim();
	if (!apiKey) return null;
	const dispatcher = getProxyDispatcher();
	const res = await undiciFetch("https://api.tavily.com/search", {
		method: "POST",
		dispatcher,
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ api_key: apiKey, query, max_results: limit, search_depth: "basic" }),
		signal: AbortSignal.timeout(10_000),
	});
	if (!res.ok) return null;
	const data = (await res.json()) as {
		results?: Array<{ title?: string; url?: string; content?: string }>;
	};
	return (data.results || []).slice(0, limit).map((r) => ({
		title: String(r.title || ""),
		url: String(r.url || ""),
		snippet: String(r.content || "").replace(/\s+/g, " ").trim().slice(0, 260),
		source: "tavily",
	}));
}

export async function runWebSearch(opts: {
	query: string;
	maxResults?: number;
	source?: "auto" | "web" | "cve" | "github" | "wiki";
}): Promise<{ ok: boolean; disabled?: boolean; items: WebSearchItem[]; error?: string }> {
	if (!getUserPreferences().webSearchEnabled) {
		return {
			ok: false,
			disabled: true,
			items: [],
			error: "联网搜索开关当前已关闭（离线模式）。如需联网检索，请先点击输入框工具栏的「联网」开关开启。",
		};
	}

	const query = opts.query.trim();
	if (!query) {
		return { ok: false, items: [], error: "query 不能为空。" };
	}
	const limit = Math.min(12, Math.max(1, Math.floor(opts.maxResults ?? 6)));
	const source = opts.source ?? "auto";

	try {
		const vulnMatch = query.match(/\b(CVE-\d{4}-\d{4,}|GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})\b/i);
		const tasks: Array<Promise<WebSearchItem[]>> = [];

		if (source === "github") {
			tasks.push(searchGithubRepos(query, limit).catch(() => []));
		} else if (source === "wiki") {
			tasks.push(searchWikipedia(query, limit).catch(() => []));
		} else if (source === "cve" && vulnMatch) {
			tasks.push(searchOfficialAdvisory(vulnMatch[1]).catch(() => []));
		} else {
			if (vulnMatch) {
				tasks.push(searchOfficialAdvisory(vulnMatch[1]).catch(() => []));
			}
			const googleApi = await searchGoogleApiIfConfigured(query, limit).catch(() => null);
			if (googleApi && googleApi.length > 0) {
				tasks.push(Promise.resolve(googleApi));
			} else {
				const tavily = await searchTavilyIfConfigured(query, limit).catch(() => null);
				if (tavily && tavily.length > 0) {
					tasks.push(Promise.resolve(tavily));
				} else {
					tasks.push(searchBaiduDirect(query, limit).catch(() => []));
				}
			}
		}

		const batches = await Promise.all(tasks);
		const merged: WebSearchItem[] = [];
		const seen = new Set<string>();
		for (const batch of batches) {
			for (const item of batch) {
				if (!item.url || seen.has(item.url)) continue;
				seen.add(item.url);
				merged.push(item);
				if (merged.length >= limit) break;
			}
			if (merged.length >= limit) break;
		}

		if (merged.length === 0 && source === "auto") {
			const fallback = await Promise.all([
				searchGithubRepos(query, Math.min(3, limit)).catch(() => []),
				searchWikipedia(query, Math.min(3, limit)).catch(() => []),
			]);
			for (const batch of fallback) {
				for (const item of batch) {
					if (!item.url || seen.has(item.url)) continue;
					seen.add(item.url);
					merged.push(item);
				}
			}
		}

		return { ok: true, items: merged.slice(0, limit) };
	} catch (err) {
		return {
			ok: false,
			items: [],
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

export async function runWebFetch(opts: {
	url: string;
	maxChars?: number;
	workspaceRootDir: string;
}): Promise<{ ok: boolean; disabled?: boolean; status?: number; contentType?: string; text: string; url: string }> {
	if (!getUserPreferences().webSearchEnabled) {
		return {
			ok: false,
			disabled: true,
			url: opts.url,
			text: "联网搜索开关当前已关闭（离线模式）。如需抓取公网文档，请先点击输入框工具栏的「联网」开关开启。",
		};
	}

	const check = await validatePublicFetchUrl(opts.url);
	if (!check.ok) {
		return { ok: false, url: opts.url, text: `[web_fetch blocked] ${check.reason}` };
	}

	const maxChars = Math.min(40_000, Math.max(500, Math.floor(opts.maxChars ?? 12_000)));
	const targetUrl = check.url.toString();
	const isDomesticDirect = /(?:^|\.)(?:baidu\.com|csdn\.net|cnblogs\.com|zhihu\.com|gitee\.com|aliyun\.com)$/i.test(
		check.url.hostname,
	);
	const dispatcher = isDomesticDirect ? undefined : getProxyDispatcher();

	try {
		const res = await undiciFetch(targetUrl, {
			dispatcher,
			redirect: "follow",
			headers: {
				"User-Agent": BROWSER_UA,
				Accept: "text/html,application/xhtml+xml,application/json,text/plain,*/*;q=0.8",
				"Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
			},
			signal: AbortSignal.timeout(15_000),
		});
		const contentType = (res.headers.get("content-type") || "").toLowerCase();
		const rawBody = await res.text();
		const formatted = contentType.includes("html")
			? htmlToReadableText(rawBody, maxChars)
			: rawBody.length > maxChars
				? `${rawBody.slice(0, maxChars)}\n\n...[truncated ${rawBody.length - maxChars} chars]`
				: rawBody;
		const spilled = spillLargeToolOutput({
			text: formatted,
			toolName: "web_fetch",
			workspaceRootDir: opts.workspaceRootDir,
		});
		return {
			ok: res.ok,
			status: res.status,
			contentType,
			url: res.url || targetUrl,
			text: `URL: ${res.url || targetUrl}\nHTTP: ${res.status} (${contentType || "unknown"})\n\n${spilled.text}`,
		};
	} catch (err) {
		return {
			ok: false,
			url: targetUrl,
			text: `[web_fetch error] ${err instanceof Error ? err.message : String(err)}`,
		};
	}
}

export function createWebSearchTools(workspaceRootDir: string): ToolDefinition[] {
	const webSearchTool = defineTool({
		name: "web_search",
		label: "Web Search",
		description:
			"Search the public internet for CVEs, official documentation, library changelogs, GitHub repos, and technical references. Automatically enriches CVE/GHSA queries with official OSV/NVD advisories. Subject to the user's live Web Search toggle.",
		parameters: Type.Object({
			query: Type.String({ description: "Search query (supports CVE IDs, library versions, error messages, Chinese/English keywords)." }),
			maxResults: Type.Optional(Type.Number({ description: "Max results to return (1-12, default 6)." })),
			source: Type.Optional(
				Type.Union([
					Type.Literal("auto"),
					Type.Literal("web"),
					Type.Literal("cve"),
					Type.Literal("github"),
					Type.Literal("wiki"),
				]),
			),
		}),
		async execute(_id, params) {
			const res = await runWebSearch({
				query: params.query,
				maxResults: params.maxResults,
				source: params.source,
			});
			if (!res.ok) {
				return {
					content: [{ type: "text", text: res.error || "联网搜索失败" }],
					details: { ok: false, disabled: Boolean(res.disabled), count: 0, sources: [] as string[] },
				};
			}
			if (res.items.length === 0) {
				return {
					content: [{ type: "text", text: `未找到与 "${params.query}" 相关的公开结果，可尝试精简或更换中英文关键词。` }],
					details: { ok: true, disabled: false, count: 0, sources: [] as string[] },
				};
			}
			const formatted = res.items
				.map(
					(it, i) =>
						`${i + 1}. [${it.source}] ${it.title}\n   URL: ${it.url}${it.snippet ? `\n   摘要: ${it.snippet}` : ""}`,
				)
				.join("\n\n");
			return {
				content: [{ type: "text", text: formatted }],
				details: {
					ok: true,
					disabled: false,
					count: res.items.length,
					sources: [...new Set(res.items.map((i) => i.source))],
				},
			};
		},
	});

	const webFetchTool = defineTool({
		name: "web_fetch",
		label: "Web Fetch",
		description:
			"Fetch a public HTTP/HTTPS webpage, documentation page, advisory, or raw GitHub file and convert HTML into clean readable text/Markdown. Blocks localhost, private IPs, and cloud metadata endpoints. Subject to the user's live Web Search toggle.",
		parameters: Type.Object({
			url: Type.String({ description: "Public http:// or https:// URL to fetch." }),
			maxChars: Type.Optional(Type.Number({ description: "Max characters to keep (500-40000, default 12000)." })),
		}),
		async execute(_id, params) {
			const res = await runWebFetch({
				url: params.url,
				maxChars: params.maxChars,
				workspaceRootDir,
			});
			return {
				content: [{ type: "text", text: res.text }],
				details: { ok: res.ok, disabled: Boolean(res.disabled), status: res.status, url: res.url },
			};
		},
	});

	return [webSearchTool, webFetchTool] as unknown as ToolDefinition[];
}
