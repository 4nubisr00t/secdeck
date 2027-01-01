import type { McpServerRow } from "../db.js";

/** 结构化错误描述：日志中只输出 message，避免把 Error 对象整体打进日志。 */
export function describeError(err: unknown): string {
	if (err instanceof Error) return err.message;
	return String(err ?? "unknown error");
}

/**
 * 具名忽略：仅用于已确认无害的幂等清理异常（已销毁的 socket/进程、已解除的监听器、探活清理竞态）。
 * 调用方必须确认该失败不影响主流程结果，否则应使用 console.warn 结构化告警。
 */
export function ignoreExpectedError(_context: string, _error: unknown): void {
	// 有意静默：预期内的清理竞态，不打印日志（避免高频热路径刷屏）。
	void _context;
	void _error;
}

export function extractWwwAuthenticate(err: unknown): string {
	const headers = (err as { headers?: unknown })?.headers as
		| { get?: (name: string) => string | null; [k: string]: unknown }
		| undefined;
	if (!headers) return "";
	if (typeof headers.get === "function") {
		return headers.get("www-authenticate") || headers.get("WWW-Authenticate") || "";
	}
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === "www-authenticate" && typeof v === "string") return v;
	}
	return "";
}

export function hasStaticAuthorizationHeader(server: McpServerRow): boolean {
	const headers = parseHeadersJson(server.headers_json);
	return Object.keys(headers).some((k) => k.toLowerCase() === "authorization" && Boolean(headers[k]?.trim()));
}

export function parseDisabledTools(server: McpServerRow): string[] {
	try {
		const raw = JSON.parse(server.disabled_tools_json || "[]");
		return Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
	} catch {
		return [];
	}
}

export function safeName(raw: string): string {
	return raw.replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "tool";
}

export function formatMcpResultText(result: unknown): string {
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

export function parseArgsJson(raw: string | undefined): string[] {
	try {
		const parsed = JSON.parse(raw || "[]");
		return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
	} catch {
		return [];
	}
}

export function parseHeadersJson(raw: string | undefined): Record<string, string> {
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

export function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeTimeout(value: number | undefined, fallback: number): number {
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
	return Math.min(Math.max(Math.round(parsed), 200), 120_000);
}

export function clampConcurrency(value: number | undefined): number {
	// 未指定（undefined / NaN）才使用默认 3；显式传入非正数按契约下限钳到 1。
	if (value === undefined || value === null) return 3;
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) return 3;
	return Math.min(Math.max(Math.round(parsed), 1), 4);
}

export async function withHardTimeout<T>(work: Promise<T>, timeoutMs: number, label: string): Promise<T> {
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

export async function runWithConcurrency<T>(
	items: T[],
	limit: number,
	worker: (item: T) => Promise<void>,
): Promise<void> {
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
