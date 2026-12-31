import * as fs from "node:fs";
import * as path from "node:path";

export interface RadarSourceItem {
	id: string;
	source: string;
	title: string;
	url: string;
	publishedAt: string;
	summary: string;
}

export interface RankedRadarItem extends RadarSourceItem {
	relevanceScore: number;
	matchedTopics: string[];
	adoptionTag: "参考/可借鉴" | "追踪" | "暂不引入";
}

export interface RadarDigestResult {
	generatedAt: string;
	totalFetched: number;
	newCandidates: number;
	selected: RankedRadarItem[];
	skippedSeen: number;
	sourceErrors: Array<{ source: string; error: string }>;
}

export interface RadarSeenState {
	updatedAt: string;
	seenIds: string[];
}

export const MAX_RADAR_ITEMS_PER_DIGEST = 8;

const HIGH_SIGNAL_KEYWORDS: Array<{ topic: string; weight: number; pattern: RegExp }> = [
	{ topic: "blackboard", weight: 5, pattern: /\b(blackboard|shared board|working memory|scratchpad)\b/i },
	{ topic: "orchestration", weight: 5, pattern: /\b(multi-agent|orchestrat|hierarchical|leader|coordinator|subagent|swarm)\b/i },
	{ topic: "context-hygiene", weight: 5, pattern: /\b(observation masking|compaction|kv cache|prompt cache|context rot|context window)\b/i },
	{ topic: "security-agent", weight: 5, pattern: /\b(security agent|vulnerability|static analysis|binary analysis|decompil|fuzzing|ctf|benchmark|eval)\b/i },
	{ topic: "tool-runtime", weight: 4, pattern: /\b(mcp|model context protocol|pty|sandbox|execution environment|tool search|tool use)\b/i },
	{ topic: "verification", weight: 4, pattern: /\b(evidence|verif|critic|hallucination|guardrail|harness)\b/i },
	{ topic: "coding-cli", weight: 3, pattern: /\b(claude code|codex|pi-coding-agent|opencode|agentic)\b/i },
];

const NOISE_PENALTY_RE = /\b(crypto coin|nft|marketing|seo|wallpaper|hiring|job board|merch)\b/i;

export function scoreRadarItem(item: RadarSourceItem): RankedRadarItem {
	const haystack = `${item.title}\n${item.summary}\n${item.source}`;
	let score = 0;
	const matchedTopics: string[] = [];

	for (const kw of HIGH_SIGNAL_KEYWORDS) {
		if (kw.pattern.test(haystack)) {
			score += kw.weight;
			matchedTopics.push(kw.topic);
		}
	}
	if (NOISE_PENALTY_RE.test(haystack)) {
		score -= 8;
	}
	if (/awesome-agentic|arxiv|release/i.test(item.source)) {
		score += 1;
	}

	const adoptionTag: RankedRadarItem["adoptionTag"] =
		score >= 10 ? "参考/可借鉴" : score >= 5 ? "追踪" : "暂不引入";

	return {
		...item,
		relevanceScore: score,
		matchedTopics,
		adoptionTag,
	};
}

export function loadSeenState(statePath: string): Set<string> {
	if (!fs.existsSync(statePath)) return new Set();
	try {
		const parsed = JSON.parse(fs.readFileSync(statePath, "utf8")) as Partial<RadarSeenState>;
		return new Set(Array.isArray(parsed.seenIds) ? parsed.seenIds.map(String) : []);
	} catch {
		return new Set();
	}
}

export function saveSeenState(statePath: string, seenIds: Set<string>): void {
	fs.mkdirSync(path.dirname(statePath), { recursive: true });
	const state: RadarSeenState = {
		updatedAt: new Date().toISOString(),
		seenIds: Array.from(seenIds).slice(-1000),
	};
	fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
}

function decodeXmlEntities(s: string): string {
	return s
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export function parseAtomFeedEntries(xml: string, sourceName: string): RadarSourceItem[] {
	const items: RadarSourceItem[] = [];
	const entryRe = /<entry\b[\s\S]*?<\/entry>/gi;
	let match: RegExpExecArray | null;
	while ((match = entryRe.exec(xml)) !== null) {
		const block = match[0];
		const idMatch = /<id[^>]*>([\s\S]*?)<\/id>/i.exec(block);
		const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(block);
		const linkHref = /<link\b[^>]*href=["']([^"']+)["']/i.exec(block);
		const updatedMatch = /<(?:updated|published)[^>]*>([\s\S]*?)<\/(?:updated|published)>/i.exec(block);
		const summaryMatch = /<(?:summary|content)[^>]*>([\s\S]*?)<\/(?:summary|content)>/i.exec(block);
		const title = decodeXmlEntities(titleMatch?.[1] || "");
		const url = (linkHref?.[1] || idMatch?.[1] || "").trim();
		if (!title || !url) continue;
		items.push({
			id: (idMatch?.[1] || url).trim(),
			source: sourceName,
			title,
			url,
			publishedAt: (updatedMatch?.[1] || "").trim().slice(0, 19),
			summary: decodeXmlEntities(summaryMatch?.[1] || "").slice(0, 320),
		});
	}
	return items;
}

export interface RadarFeedConfig {
	name: string;
	url: string;
	kind: "atom" | "github_commits";
}

export const DEFAULT_RADAR_FEEDS: RadarFeedConfig[] = [
	{
		name: "Awesome-Agentic-Security (GitHub Commits)",
		url: "https://github.com/kagnlp/Awesome-Agentic-Security/commits/main.atom",
		kind: "atom",
	},
	{
		name: "Awesome-Agentic-AI-Security (GitHub Commits)",
		url: "https://github.com/natnew/Awesome-Agentic-AI-Security/commits/main.atom",
		kind: "atom",
	},
	{
		name: "Pi Coding Agent Releases",
		url: "https://github.com/badlogic/pi-mono/releases.atom",
		kind: "atom",
	},
	{
		name: "arXiv Security & Multi-Agent Engineering",
		url: "https://export.arxiv.org/api/query?search_query=(cat:cs.CR+OR+cat:cs.SE)+AND+(ti:agent+OR+ti:multi-agent+OR+ti:blackboard+OR+ti:benchmark)&sortBy=submittedDate&sortOrder=descending&max_results=12",
		kind: "atom",
	},
];

export async function runFrontierRadar(opts: {
	feeds?: RadarFeedConfig[];
	statePath?: string;
	maxItems?: number;
	minScore?: number;
	fetcher?: (url: string) => Promise<string>;
}): Promise<RadarDigestResult> {
	const feeds = opts.feeds ?? DEFAULT_RADAR_FEEDS;
	const maxItems = Math.min(MAX_RADAR_ITEMS_PER_DIGEST, Math.max(1, opts.maxItems ?? MAX_RADAR_ITEMS_PER_DIGEST));
	const minScore = opts.minScore ?? 4;
	const seenIds = opts.statePath ? loadSeenState(opts.statePath) : new Set<string>();

	const defaultFetch = async (url: string): Promise<string> => {
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(), 10_000);
		try {
			const res = await fetch(url, {
				signal: ctrl.signal,
				headers: { "User-Agent": "SecDeck-Frontier-Radar/1.0" },
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			return await res.text();
		} finally {
			clearTimeout(timer);
		}
	};
	const fetchText = opts.fetcher ?? defaultFetch;

	const rawItems: RadarSourceItem[] = [];
	const sourceErrors: Array<{ source: string; error: string }> = [];

	await Promise.all(
		feeds.map(async (feed) => {
			try {
				const xml = await fetchText(feed.url);
				rawItems.push(...parseAtomFeedEntries(xml, feed.name));
			} catch (err) {
				sourceErrors.push({
					source: feed.name,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}),
	);

	let skippedSeen = 0;
	const deduped = new Map<string, RadarSourceItem>();
	for (const item of rawItems) {
		const key = item.url.toLowerCase().trim() || item.id.toLowerCase().trim();
		if (seenIds.has(key)) {
			skippedSeen += 1;
			continue;
		}
		if (!deduped.has(key)) {
			deduped.set(key, item);
		}
	}

	const ranked = Array.from(deduped.values())
		.map(scoreRadarItem)
		.filter((item) => item.relevanceScore >= minScore)
		.sort((a, b) => b.relevanceScore - a.relevanceScore || b.publishedAt.localeCompare(a.publishedAt))
		.slice(0, maxItems);

	if (opts.statePath && ranked.length > 0) {
		for (const item of ranked) {
			seenIds.add(item.url.toLowerCase().trim() || item.id.toLowerCase().trim());
		}
		saveSeenState(opts.statePath, seenIds);
	}

	return {
		generatedAt: new Date().toISOString(),
		totalFetched: rawItems.length,
		newCandidates: deduped.size,
		selected: ranked,
		skippedSeen,
		sourceErrors,
	};
}

export function renderRadarDigestMarkdown(digest: RadarDigestResult): string {
	const lines: string[] = [
		`# SecDeck Weekly Frontier Radar (${digest.generatedAt.slice(0, 10)})`,
		"",
		`- **抓取条目**: ${digest.totalFetched} | **未读新候选**: ${digest.newCandidates} | **去重跳过**: ${digest.skippedSeen} | **精选输出**: ${digest.selected.length} / ${MAX_RADAR_ITEMS_PER_DIGEST}`,
	];

	if (digest.sourceErrors.length > 0) {
		lines.push(
			`- **部分源暂不可达**: ${digest.sourceErrors.map((e) => `${e.source} (${e.error})`).join(", ")}`,
		);
	}

	lines.push("");
	if (digest.selected.length === 0) {
		lines.push("> 本周期无超过信噪比阈值的高价值新增条目（零噪音静默）。");
		return `${lines.join("\n")}\n`;
	}

	digest.selected.forEach((item, idx) => {
		lines.push(
			`## ${idx + 1}. [${item.adoptionTag}] ${item.title}`,
			`- **来源**: ${item.source} | **时间**: ${item.publishedAt || "n/a"} | **相关性分**: ${item.relevanceScore} (${item.matchedTopics.join(", ")})`,
			`- **链接**: ${item.url}`,
			item.summary ? `- **摘要**: ${item.summary}` : "",
			"",
		);
	});

	return `${lines.filter((l) => l !== undefined).join("\n").trim()}\n`;
}

export function saveRadarDigestFile(outDir: string, digest: RadarDigestResult): string {
	fs.mkdirSync(outDir, { recursive: true });
	const dateTag = digest.generatedAt.slice(0, 10);
	const outPath = path.join(outDir, `radar-${dateTag}.md`);
	fs.writeFileSync(outPath, renderRadarDigestMarkdown(digest), "utf8");
	return outPath;
}
