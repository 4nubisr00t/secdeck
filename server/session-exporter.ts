import { createHash } from "node:crypto";
import * as fs from "node:fs";
import {
	type OpsNodeRow,
	type SessionRow,
	type SubagentRunRow,
	type WorkspaceRow,
	getSessionById,
	getSubagentRunById,
	getWorkspaceById,
	listOpsNodesByWorkspace,
	listSubagentRunsBySession,
} from "./db.js";

export type ExportFormat = "markdown" | "json" | "jsonl" | "html";

export interface SessionExportOptions {
	format?: ExportFormat;
	includeSubagents?: boolean;
	includeThinking?: boolean;
	includeToolOutputs?: boolean;
	includeOpsGraph?: boolean;
}

export interface SubagentExportOptions {
	format?: ExportFormat;
	includeThinking?: boolean;
	includeToolOutputs?: boolean;
}

export interface ExportStats {
	mainMessages: number;
	subagentCount: number;
	subagentMessages: number;
	toolCalls: number;
	opsNodes: number;
	sha256: string;
	bytes: number;
}

export interface ExportBundleResult {
	filename: string;
	mimeType: string;
	format: ExportFormat;
	content: string;
	stats: ExportStats;
}

interface ContentBlockLike {
	type?: string;
	text?: string;
	thinking?: string;
	name?: string;
	id?: string;
	arguments?: unknown;
	mimeType?: string;
}

interface PersistedMessageRecord {
	role?: string;
	content?: unknown;
	timestamp?: number | string | null;
	errorMessage?: string;
	toolName?: string;
	tool_name?: string;
	toolCallId?: string;
	isError?: boolean;
	is_error?: boolean;
	command?: string;
	output?: string;
	exitCode?: number | string;
	summary?: string;
	customType?: string;
	[key: string]: unknown;
}

interface ParsedEntry {
	message: PersistedMessageRecord;
	rawLine: Record<string, unknown>;
	timestamp: number | string | null;
}

const FORMAT_META: Record<ExportFormat, { ext: string; mimeType: string }> = {
	markdown: { ext: "md", mimeType: "text/markdown; charset=utf-8" },
	json: { ext: "json", mimeType: "application/json; charset=utf-8" },
	jsonl: { ext: "jsonl", mimeType: "application/x-ndjson; charset=utf-8" },
	html: { ext: "html", mimeType: "text/html; charset=utf-8" },
};

export function normalizeExportFormat(raw?: string | null): ExportFormat | null {
	const v = String(raw || "markdown")
		.trim()
		.toLowerCase();
	if (v === "markdown" || v === "md") return "markdown";
	if (v === "json") return "json";
	if (v === "jsonl" || v === "ndjson") return "jsonl";
	if (v === "html" || v === "htm") return "html";
	return null;
}

function parseBoolOption(val: unknown, fallback: boolean): boolean {
	if (typeof val === "boolean") return val;
	if (typeof val === "string") {
		const lower = val.trim().toLowerCase();
		if (lower === "0" || lower === "false" || lower === "no" || lower === "off") return false;
		if (lower === "1" || lower === "true" || lower === "yes" || lower === "on") return true;
	}
	return fallback;
}

export function parseExportQueryOptions(query: Record<string, string | undefined>): {
	format: ExportFormat | null;
	includeSubagents: boolean;
	includeThinking: boolean;
	includeToolOutputs: boolean;
	includeOpsGraph: boolean;
	download: boolean;
} {
	return {
		format: normalizeExportFormat(query.format),
		includeSubagents: parseBoolOption(query.includeSubagents, true),
		includeThinking: parseBoolOption(query.includeThinking, true),
		includeToolOutputs: parseBoolOption(query.includeToolOutputs, true),
		includeOpsGraph: parseBoolOption(query.includeOpsGraph, true),
		download: parseBoolOption(query.download, false),
	};
}

function readPersistedEntries(sessionFile: string | null | undefined): ParsedEntry[] {
	if (!sessionFile || !fs.existsSync(sessionFile)) return [];
	let raw: string;
	try {
		raw = fs.readFileSync(sessionFile, "utf8");
	} catch {
		return [];
	}
	const out: ParsedEntry[] = [];
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
		const rec = parsed as Record<string, unknown>;
		const entryTs =
			typeof rec.timestamp === "number" || typeof rec.timestamp === "string" ? rec.timestamp : null;

		if (rec.type === "message" && rec.message && typeof rec.message === "object") {
			const msg = rec.message as PersistedMessageRecord;
			const ts =
				typeof msg.timestamp === "number" || typeof msg.timestamp === "string"
					? msg.timestamp
					: entryTs;
			out.push({ message: { ...msg, timestamp: ts }, rawLine: rec, timestamp: ts });
		} else if (rec.type === "compaction" && typeof rec.summary === "string") {
			out.push({
				message: { role: "compactionSummary", summary: rec.summary, timestamp: entryTs },
				rawLine: rec,
				timestamp: entryTs,
			});
		} else if (rec.type === "custom_message") {
			out.push({
				message: {
					role: "custom",
					customType: typeof rec.customType === "string" ? rec.customType : "system",
					content: rec.content,
					timestamp: entryTs,
				},
				rawLine: rec,
				timestamp: entryTs,
			});
		} else if (typeof rec.role === "string") {
			const msg = rec as PersistedMessageRecord;
			const ts =
				typeof msg.timestamp === "number" || typeof msg.timestamp === "string"
					? msg.timestamp
					: entryTs;
			out.push({ message: { ...msg, timestamp: ts }, rawLine: rec, timestamp: ts });
		}
	}
	return out;
}

function escapeMarkdownInline(text: string): string {
	return String(text ?? "")
		.replace(/\r?\n+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function escapeMarkdownTableCell(text: string): string {
	return escapeMarkdownInline(text).replace(/\|/g, "\\|");
}

function escapeHtml(text: string): string {
	return String(text ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function formatIsoTimestamp(ms: number | string | null | undefined): string {
	if (ms === null || ms === undefined || ms === "") return "-";
	const d = new Date(typeof ms === "number" ? ms : ms);
	return Number.isNaN(d.getTime()) ? "-" : d.toISOString();
}

function formatLocalTimestamp(ms: number | string | null | undefined): string {
	if (ms === null || ms === undefined || ms === "") return "";
	const d = new Date(typeof ms === "number" ? ms : ms);
	if (Number.isNaN(d.getTime())) return "";
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatFileStamp(date = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function formatDuration(startedAt?: number | null, endedAt?: number | null): string {
	if (!startedAt || !Number.isFinite(startedAt)) return "-";
	const end = endedAt && Number.isFinite(endedAt) ? endedAt : Date.now();
	const sec = Math.max(0, Math.round((end - startedAt) / 1000));
	if (sec < 60) return `${sec}s`;
	const min = Math.floor(sec / 60);
	const rem = sec % 60;
	if (min < 60) return `${min}m ${rem}s`;
	return `${Math.floor(min / 60)}h ${min % 60}m`;
}

function sanitizeBaseFilename(raw: string, fallback: string): string {
	const cleaned = String(raw || "")
		.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
		.replace(/\s+/g, "_")
		.replace(/_+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 72);
	return cleaned || fallback;
}

function wrapCodeBlock(content: string, lang = ""): string {
	const text = String(content ?? "");
	const longestRun = (text.match(/`+/g) || []).reduce((max, run) => Math.max(max, run.length), 0);
	const fence = "`".repeat(Math.max(3, longestRun + 1));
	return `${fence}${lang}\n${text}\n${fence}`;
}

function renderTextContent(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const raw of content) {
		if (typeof raw === "string") {
			if (raw.trim()) parts.push(raw.trim());
			continue;
		}
		if (!raw || typeof raw !== "object") continue;
		const block = raw as ContentBlockLike;
		if (block.type === "text" && typeof block.text === "string") {
			if (block.text.trim()) parts.push(block.text.trim());
		} else if (block.type === "image") {
			parts.push(`[Image / 图片: ${block.mimeType || "image"}]`);
		}
	}
	return parts.join("\n\n");
}

function countToolCallsInEntries(entries: ParsedEntry[]): number {
	let count = 0;
	for (const { message } of entries) {
		if (message.role === "assistant" && Array.isArray(message.content)) {
			for (const raw of message.content) {
				if (raw && typeof raw === "object" && (raw as ContentBlockLike).type === "toolCall") {
					count += 1;
				}
			}
		} else if (message.role === "bashExecution") {
			count += 1;
		}
	}
	return count;
}

function filterMessageForStructuredExport(
	message: PersistedMessageRecord,
	opts: { includeThinking: boolean; includeToolOutputs: boolean },
): PersistedMessageRecord | null {
	const role = String(message.role || "unknown");
	if ((role === "toolResult" || role === "tool_result") && !opts.includeToolOutputs) {
		return {
			...message,
			content: "[omitted by export option: includeToolOutputs=false]",
		};
	}
	if (role === "assistant" && Array.isArray(message.content)) {
		const filtered: unknown[] = [];
		for (const raw of message.content) {
			if (!raw || typeof raw !== "object") {
				filtered.push(raw);
				continue;
			}
			const block = raw as ContentBlockLike;
			if (block.type === "thinking" && !opts.includeThinking) continue;
			if (block.type === "toolCall" && !opts.includeToolOutputs) {
				filtered.push({ type: "toolCall", id: block.id, name: block.name, arguments: "[omitted]" });
				continue;
			}
			filtered.push(raw);
		}
		return { ...message, content: filtered };
	}
	return message;
}

function renderAssistantMarkdownSections(
	content: unknown,
	opts: { includeThinking: boolean; includeToolOutputs: boolean },
): string[] {
	const sections: string[] = [];
	if (typeof content === "string") {
		if (content.trim()) sections.push(content.trim());
		return sections;
	}
	if (!Array.isArray(content)) return sections;
	for (const raw of content) {
		if (typeof raw === "string") {
			if (raw.trim()) sections.push(raw.trim());
			continue;
		}
		if (!raw || typeof raw !== "object") continue;
		const block = raw as ContentBlockLike;
		if (block.type === "text" && typeof block.text === "string") {
			if (block.text.trim()) sections.push(block.text.trim());
		} else if (block.type === "thinking") {
			if (!opts.includeThinking) continue;
			const thinking =
				typeof block.thinking === "string"
					? block.thinking
					: typeof block.text === "string"
						? block.text
						: "";
			if (thinking.trim()) {
				sections.push(
					`<details>\n<summary>Thinking / 思考过程（${thinking.trim().length} 字）</summary>\n\n${thinking.trim()}\n\n</details>`,
				);
			}
		} else if (block.type === "toolCall") {
			const name = block.name || "tool";
			if (!opts.includeToolOutputs) {
				sections.push(`**Tool Call / 工具调用:** \`${name}\` _(参数已按精简模式省略)_`);
				continue;
			}
			let argsText = "";
			try {
				argsText = JSON.stringify(block.arguments ?? {}, null, 2);
			} catch {
				argsText = String(block.arguments ?? "");
			}
			sections.push(`**Tool Call / 工具调用:** \`${name}\`\n\n${wrapCodeBlock(argsText, "json")}`);
		} else if (block.type === "image") {
			sections.push(`[Image / 图片: ${block.mimeType || "image"}]`);
		} else if (typeof block.text === "string" && block.text.trim()) {
			sections.push(block.text.trim());
		}
	}
	return sections;
}

function renderMarkdownMessage(
	message: PersistedMessageRecord,
	opts: { includeThinking: boolean; includeToolOutputs: boolean; headingPrefix?: string },
): string {
	const h = opts.headingPrefix || "##";
	const ts = formatLocalTimestamp(message.timestamp);
	const tsSuffix = ts ? ` <sub>${ts}</sub>` : "";
	const role = String(message.role || "unknown");

	if (role === "user") {
		const body = renderTextContent(message.content);
		return `${h} User / 用户${tsSuffix}\n\n${body || "_（空消息 / empty message）_"}`;
	}
	if (role === "assistant") {
		const sections = renderAssistantMarkdownSections(message.content, opts);
		const errorMessage = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
		if (errorMessage) sections.push(`> **Error / 错误**: ${errorMessage}`);
		if (sections.length === 0) return "";
		return `${h} Assistant / 助手${tsSuffix}\n\n${sections.join("\n\n")}`;
	}
	if (role === "toolResult" || role === "tool_result") {
		const toolName = String(message.toolName || message.tool_name || "tool");
		const isError = Boolean(message.isError || message.is_error);
		const body = renderTextContent(message.content);
		if (!opts.includeToolOutputs) {
			return `${h} Tool Result / 工具结果: ${toolName}${isError ? " (Error / 错误)" : ""}${tsSuffix}\n\n_（已按精简模式省略 ${body.length} 字符输出）_`;
		}
		return `${h} Tool Result / 工具结果: ${toolName}${isError ? " (Error / 错误)" : ""}${tsSuffix}\n\n${wrapCodeBlock(body || "（空工具结果 / empty tool result）")}`;
	}
	if (role === "bashExecution") {
		const command = String(message.command || "").trim();
		const output = opts.includeToolOutputs
			? String(message.output || "").trim()
			: "(output omitted by export options)";
		const exitCode = message.exitCode !== undefined ? `\n\n_Exit code: ${String(message.exitCode)}_` : "";
		return `${h}# Bash / 终端命令${tsSuffix}\n\n${wrapCodeBlock(`$ ${command}\n${output}`, "sh")}${exitCode}`;
	}
	if (role === "compactionSummary" || role === "branchSummary") {
		const label =
			role === "compactionSummary" ? "Compaction Summary / 压缩摘要" : "Branch Summary / 分支摘要";
		const summary = String(message.summary || "").trim();
		return `${h} ${label}${tsSuffix}\n\n${summary || "_（空摘要 / empty summary）_"}`;
	}
	if (role === "custom") {
		const customType = message.customType ? ` (${message.customType})` : "";
		const body = renderTextContent(message.content);
		return `${h} Custom / 自定义${customType}${tsSuffix}\n\n${body || "_（空消息 / empty message）_"}`;
	}
	const fallback = renderTextContent(message.content);
	return `${h} ${role}${tsSuffix}\n\n${fallback || "_（空消息 / empty message）_"}`;
}

function collectRelevantOpsNodes(workspaceId: string, sessionId: string): OpsNodeRow[] {
	const all = listOpsNodesByWorkspace(workspaceId);
	if (all.length === 0) return [];
	const sessionNodes = all.filter((n) => n.session_id === sessionId);
	const target = sessionNodes.length > 0 ? sessionNodes : all;
	// Exclude bare scope root if it's the only node? No, keep meaningful non-empty nodes sorted chronologically.
	return target
		.filter((n) => n.node_type !== "scope" || target.length > 1)
		.sort((a, b) => a.created_at - b.created_at);
}

function renderOpsGraphMarkdown(nodes: OpsNodeRow[]): string {
	if (nodes.length === 0) return "";
	const lines: string[] = [];
	lines.push("## Ops Graph Summary / 作战图谱摘要");
	lines.push("");
	lines.push("| Type | Subtype | Title | Status | Verdict | Summary |");
	lines.push("| --- | --- | --- | --- | --- | --- |");
	for (const n of nodes) {
		const summary = (n.summary || "").slice(0, 140);
		lines.push(
			`| \`${escapeMarkdownTableCell(n.node_type)}\` | ${escapeMarkdownTableCell(n.subtype || "-")} | ${escapeMarkdownTableCell(n.label)} | ${escapeMarkdownTableCell(n.status)} | ${escapeMarkdownTableCell(n.human_verdict || "-")} | ${escapeMarkdownTableCell(summary || "-")} |`,
		);
	}
	lines.push("");
	return lines.join("\n");
}

function renderMessageHtml(
	message: PersistedMessageRecord,
	opts: { includeThinking: boolean; includeToolOutputs: boolean },
): string {
	const role = String(message.role || "unknown");
	const ts = formatLocalTimestamp(message.timestamp);
	const tsHtml = ts ? `<span class="msg-time">${escapeHtml(ts)}</span>` : "";

	if (role === "user") {
		const body = renderTextContent(message.content) || "（空消息）";
		return `<section class="msg-card msg-user"><header class="msg-head"><span class="role-badge role-user">USER / 用户</span>${tsHtml}</header><div class="msg-text">${escapeHtml(body)}</div></section>`;
	}
	if (role === "assistant") {
		const parts: string[] = [];
		const content = message.content;
		if (typeof content === "string" && content.trim()) {
			parts.push(`<div class="msg-text">${escapeHtml(content.trim())}</div>`);
		} else if (Array.isArray(content)) {
			for (const raw of content) {
				if (typeof raw === "string" && raw.trim()) {
					parts.push(`<div class="msg-text">${escapeHtml(raw.trim())}</div>`);
					continue;
				}
				if (!raw || typeof raw !== "object") continue;
				const block = raw as ContentBlockLike;
				if (block.type === "thinking") {
					if (!opts.includeThinking) continue;
					const t = (typeof block.thinking === "string" ? block.thinking : block.text || "").trim();
					if (t) {
						parts.push(
							`<details class="aux-block thinking-block"><summary>思考过程 / Thinking（${t.length} 字）</summary><pre>${escapeHtml(t)}</pre></details>`,
						);
					}
				} else if (block.type === "toolCall") {
					const name = block.name || "tool";
					if (!opts.includeToolOutputs) {
						parts.push(`<div class="tool-inline">Tool Call: <code>${escapeHtml(name)}</code> (参数省略)</div>`);
					} else {
						let args = "";
						try {
							args = JSON.stringify(block.arguments ?? {}, null, 2);
						} catch {
							args = String(block.arguments ?? "");
						}
						parts.push(
							`<details class="aux-block toolcall-block" open><summary>Tool Call / 工具调用: <code>${escapeHtml(name)}</code></summary><pre>${escapeHtml(args)}</pre></details>`,
						);
					}
				} else if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
					parts.push(`<div class="msg-text">${escapeHtml(block.text.trim())}</div>`);
				} else if (block.type === "image") {
					parts.push(`<div class="tool-inline">[Image: ${escapeHtml(block.mimeType || "image")}]</div>`);
				}
			}
		}
		const errMsg = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
		if (errMsg) {
			parts.push(`<div class="error-banner">Error: ${escapeHtml(errMsg)}</div>`);
		}
		if (parts.length === 0) return "";
		return `<section class="msg-card msg-assistant"><header class="msg-head"><span class="role-badge role-assistant">ASSISTANT / 助手</span>${tsHtml}</header>${parts.join("\n")}</section>`;
	}
	if (role === "toolResult" || role === "tool_result") {
		const toolName = String(message.toolName || message.tool_name || "tool");
		const isError = Boolean(message.isError || message.is_error);
		const body = renderTextContent(message.content);
		if (!opts.includeToolOutputs) {
			return `<section class="msg-card msg-tool${isError ? " is-error" : ""}"><header class="msg-head"><span class="role-badge role-tool">TOOL: ${escapeHtml(toolName)}${isError ? " (ERR)" : ""}</span>${tsHtml}</header><div class="muted">（已省略 ${body.length} 字符输出）</div></section>`;
		}
		return `<section class="msg-card msg-tool${isError ? " is-error" : ""}"><details class="aux-block"${isError ? " open" : ""}><summary><span class="role-badge role-tool">TOOL RESULT: ${escapeHtml(toolName)}${isError ? " (ERROR)" : ""}</span> <span class="muted">(${body.length} chars)</span> ${tsHtml}</summary><pre>${escapeHtml(body || "（空输出）")}</pre></details></section>`;
	}
	if (role === "bashExecution") {
		const cmd = String(message.command || "").trim();
		const out = opts.includeToolOutputs ? String(message.output || "").trim() : "(output omitted)";
		return `<section class="msg-card msg-tool"><header class="msg-head"><span class="role-badge role-tool">BASH</span>${tsHtml}</header><pre>$ ${escapeHtml(cmd)}\n${escapeHtml(out)}</pre></section>`;
	}
	if (role === "compactionSummary" || role === "branchSummary") {
		const label = role === "compactionSummary" ? "COMPACTION SUMMARY" : "BRANCH SUMMARY";
		return `<section class="msg-card msg-system"><header class="msg-head"><span class="role-badge role-sys">${label}</span>${tsHtml}</header><div class="msg-text">${escapeHtml(String(message.summary || ""))}</div></section>`;
	}
	const fallback = renderTextContent(message.content);
	return `<section class="msg-card msg-system"><header class="msg-head"><span class="role-badge role-sys">${escapeHtml(role.toUpperCase())}</span>${tsHtml}</header><div class="msg-text">${escapeHtml(fallback || "（空消息）")}</div></section>`;
}

function renderPrintableHtmlDocument(params: {
	title: string;
	subtitle: string;
	metaRows: Array<[string, string]>;
	opsNodes: OpsNodeRow[];
	mainHtmlBlocks: string[];
	subagentSectionsHtml: string[];
	sha256: string;
	exportedAt: string;
}): string {
	const metaGrid = params.metaRows
		.map(
			([k, v]) =>
				`<div class="meta-item"><span class="meta-k">${escapeHtml(k)}</span><span class="meta-v">${escapeHtml(v)}</span></div>`,
		)
		.join("");

	const opsHtml =
		params.opsNodes.length > 0
			? `<section class="report-section">
<h2>作战图谱摘要 / Ops Graph Summary (${params.opsNodes.length})</h2>
<table class="ops-table">
<thead><tr><th>类型</th><th>子类型</th><th>标题</th><th>状态</th><th>摘要</th></tr></thead>
<tbody>
${params.opsNodes
	.map(
		(n) =>
			`<tr><td><code>${escapeHtml(n.node_type)}</code></td><td>${escapeHtml(n.subtype || "-")}</td><td>${escapeHtml(n.label)}</td><td>${escapeHtml(n.status)}</td><td>${escapeHtml((n.summary || "-").slice(0, 180))}</td></tr>`,
	)
	.join("\n")}
</tbody>
</table>
</section>`
			: "";

	const subHtml =
		params.subagentSectionsHtml.length > 0
			? `<section class="report-section">
<h2>子代理完整执行记录 / Subagent Transcripts (${params.subagentSectionsHtml.length})</h2>
${params.subagentSectionsHtml.join("\n")}
</section>`
			: "";

	return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(params.title)} — SecDeck 对话日志</title>
<style>
:root { color-scheme: light; }
* { box-sizing: border-box; }
body {
  margin: 0; padding: 24px 16px 48px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  background: #f5f7fa; color: #111827; line-height: 1.6;
}
.toolbar {
  position: sticky; top: 0; z-index: 20;
  max-width: 980px; margin: 0 auto 18px; padding: 10px 14px;
  background: #111827; color: #f9fafb; border-radius: 10px;
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.16);
}
.toolbar-title { font-size: 13px; font-weight: 600; letter-spacing: 0.02em; }
.toolbar-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.toolbar button {
  appearance: none; border: 1px solid rgba(255,255,255,0.22); background: rgba(255,255,255,0.08);
  color: #fff; padding: 6px 12px; border-radius: 7px; font-size: 12px; font-weight: 600; cursor: pointer;
}
.toolbar button.primary { background: #2563eb; border-color: #2563eb; }
.toolbar button:hover { filter: brightness(1.12); }
.sheet {
  max-width: 980px; margin: 0 auto; background: #fff;
  border: 1px solid #e5e7eb; border-radius: 12px; padding: 28px 32px;
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.05);
}
h1 { margin: 0 0 6px; font-size: 22px; line-height: 1.3; color: #0f172a; }
.subtitle { margin: 0 0 18px; font-size: 13px; color: #475569; }
h2 {
  margin: 26px 0 12px; padding-bottom: 6px; font-size: 16px;
  border-bottom: 2px solid #e2e8f0; color: #0f172a;
}
h3 { margin: 18px 0 10px; font-size: 14px; color: #1e293b; }
.meta-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 8px 16px; padding: 12px 14px; border-radius: 9px;
  background: #f8fafc; border: 1px solid #e2e8f0; margin-bottom: 18px;
}
.meta-item { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.meta-k { font-size: 11px; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; }
.meta-v { font-size: 12.5px; color: #0f172a; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; word-break: break-all; }
.msg-card {
  margin: 10px 0; padding: 12px 14px; border-radius: 9px;
  border: 1px solid #e2e8f0; background: #ffffff;
}
.msg-user { border-left: 4px solid #2563eb; background: #f8fbff; }
.msg-assistant { border-left: 4px solid #0f766e; }
.msg-tool { border-left: 4px solid #64748b; background: #f8fafc; padding: 9px 12px; }
.msg-tool.is-error { border-left-color: #dc2626; background: #fef2f2; }
.msg-system { border-left: 4px solid #7c3aed; background: #faf5ff; }
.msg-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; }
.role-badge {
  display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.role-user { background: #dbeafe; color: #1d4ed8; }
.role-assistant { background: #ccfbf1; color: #0f766e; }
.role-tool { background: #e2e8f0; color: #334155; }
.role-sys { background: #ede9fe; color: #6d28d9; }
.msg-time { font-size: 11px; color: #64748b; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.msg-text { white-space: pre-wrap; word-break: break-word; font-size: 13.5px; }
.aux-block { margin: 8px 0; border: 1px solid #e2e8f0; border-radius: 7px; background: #f8fafc; padding: 6px 10px; }
.aux-block summary { cursor: pointer; font-size: 12px; font-weight: 600; color: #334155; }
.thinking-block { background: #fffbeb; border-color: #fde68a; }
.toolcall-block { background: #f1f5f9; border-color: #cbd5e1; }
pre {
  margin: 8px 0 0; padding: 10px 12px; border-radius: 6px;
  background: #0f172a; color: #e2e8f0; font-size: 12px; line-height: 1.5;
  overflow-x: auto; white-space: pre-wrap; word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.tool-inline { font-size: 12px; color: #475569; margin: 4px 0; }
.error-banner { margin-top: 8px; padding: 8px 10px; border-radius: 6px; background: #fee2e2; color: #991b1b; font-size: 12.5px; }
.muted { color: #64748b; font-size: 12px; }
.ops-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.ops-table th, .ops-table td { border: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; vertical-align: top; }
.ops-table th { background: #f1f5f9; font-weight: 700; }
.subagent-card { margin: 16px 0; padding: 14px 16px; border: 1px solid #cbd5e1; border-radius: 10px; background: #f8fafc; }
.footer-integrity {
  margin-top: 26px; padding-top: 12px; border-top: 1px dashed #cbd5e1;
  font-size: 11.5px; color: #64748b; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
@media print {
  body { background: #fff; padding: 0; }
  .toolbar { display: none !important; }
  .sheet { border: none; box-shadow: none; padding: 0; max-width: 100%; }
  pre { background: #f8fafc; color: #0f172a; border: 1px solid #cbd5e1; }
  .msg-card, .subagent-card { break-inside: avoid; }
}
</style>
</head>
<body>
<div class="toolbar">
  <div class="toolbar-title">SecDeck 竞赛材料日志导出 · ${escapeHtml(params.title)}</div>
  <div class="toolbar-actions">
    <button type="button" onclick="document.querySelectorAll('details').forEach(d=>d.open=true)">展开全部思考/工具</button>
    <button type="button" onclick="document.querySelectorAll('details').forEach(d=>d.open=false)">折叠辅助块</button>
    <button type="button" class="primary" onclick="window.print()">打印 / 另存为 PDF</button>
  </div>
</div>
<article class="sheet">
  <h1>${escapeHtml(params.title)}</h1>
  <p class="subtitle">${escapeHtml(params.subtitle)}</p>
  <div class="meta-grid">${metaGrid}</div>
  ${opsHtml}
  <section class="report-section">
    <h2>主对话记录 / Conversation Transcript</h2>
    ${params.mainHtmlBlocks.join("\n") || '<p class="muted">暂无持久化消息。</p>'}
  </section>
  ${subHtml}
  <footer class="footer-integrity">
    Exported at ${escapeHtml(params.exportedAt)} · SecDeck Workbench · SHA-256: ${escapeHtml(params.sha256)}
  </footer>
</article>
</body>
</html>`;
}

function buildSubagentSectionMarkdown(
	run: SubagentRunRow,
	index: number,
	entries: ParsedEntry[],
	opts: { includeThinking: boolean; includeToolOutputs: boolean },
): string {
	const lines: string[] = [];
	lines.push(`### Subagent #${index + 1}: ${escapeMarkdownInline(run.role)} (\`${run.id}\`)`);
	lines.push("");
	lines.push(`- **Spawn Mode / 模式**: \`${run.spawn_mode || "worker"}\``);
	lines.push(`- **Status / 状态**: \`${run.status}\``);
	if (run.provider || run.model) {
		lines.push(`- **Model / 模型**: \`${run.provider || "-"}/${run.model || "-"}\``);
	}
	lines.push(
		`- **Duration / 耗时**: ${formatDuration(run.started_at, run.ended_at)} (${formatIsoTimestamp(run.started_at)} → ${formatIsoTimestamp(run.ended_at)})`,
	);
	if (run.branch_node_id) {
		lines.push(`- **Canvas Node / 画布节点**: \`${run.branch_node_id}\``);
	}
	lines.push(`- **Task / 派发任务**: ${escapeMarkdownInline(run.task)}`);
	lines.push("");

	if (entries.length === 0) {
		lines.push("> _该子代理无持久化对话文件。_", "");
	} else {
		for (const { message } of entries) {
			const rendered = renderMarkdownMessage(message, { ...opts, headingPrefix: "####" });
			if (rendered.trim()) lines.push(rendered.trim(), "");
		}
	}

	if (run.summary && run.summary.trim()) {
		lines.push("#### Subagent Final Summary / 子代理最终汇报", "", run.summary.trim(), "");
	}
	if (run.error && run.error.trim()) {
		lines.push(`> **Subagent Error / 子代理报错**: ${escapeMarkdownInline(run.error)}`, "");
	}
	return lines.join("\n");
}

function computeSha256(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

export function exportSessionBundle(
	sessionId: string,
	rawOpts?: SessionExportOptions,
): ExportBundleResult {
	const row: SessionRow | undefined = getSessionById(sessionId);
	if (!row) throw new Error(`Session not found: ${sessionId}`);
	const ws: WorkspaceRow | undefined = getWorkspaceById(row.workspace_id);

	const format: ExportFormat = rawOpts?.format ?? "markdown";
	const includeSubagents = rawOpts?.includeSubagents ?? true;
	const includeThinking = rawOpts?.includeThinking ?? true;
	const includeToolOutputs = rawOpts?.includeToolOutputs ?? true;
	const includeOpsGraph = rawOpts?.includeOpsGraph ?? true;

	const mainEntries = readPersistedEntries(row.session_file);
	const subagentRuns = includeSubagents
		? listSubagentRunsBySession(row.id).sort((a, b) => a.started_at - b.started_at)
		: [];
	const subagentData = subagentRuns.map((run) => ({
		run,
		entries: readPersistedEntries(run.session_file),
	}));
	const opsNodes = includeOpsGraph && ws ? collectRelevantOpsNodes(ws.id, row.id) : [];

	const subagentMessageCount = subagentData.reduce((acc, s) => acc + s.entries.length, 0);
	const toolCallCount =
		countToolCallsInEntries(mainEntries) +
		subagentData.reduce((acc, s) => acc + countToolCallsInEntries(s.entries), 0);

	const exportedAt = new Date().toISOString();
	const baseTitle = sanitizeBaseFilename(row.title || "session", `session-${row.id}`);
	const { ext, mimeType } = FORMAT_META[format];
	const filename = `${baseTitle}_${formatFileStamp()}.${ext}`;

	let content = "";
	let sha256 = "";

	if (format === "markdown") {
		const lines: string[] = [];
		lines.push(`# ${escapeMarkdownInline(row.title || "未命名会话")}`);
		lines.push("");
		lines.push(`- **Session ID / 会话 ID**: \`${row.id}\``);
		if (ws) {
			lines.push(`- **Workspace / 工作区**: ${escapeMarkdownInline(ws.name)} (\`${ws.id}\`)`);
			if (ws.root_dir) lines.push(`- **Workspace Dir / 工作区目录**: \`${ws.root_dir}\``);
			lines.push(`- **Exec Backend / 执行后端**: \`${ws.exec_backend}\``);
		}
		lines.push(`- **Role Profile / 作战模式**: \`${row.role_profile || "general"}\``);
		if (row.provider || row.model) {
			lines.push(`- **Model / 模型**: \`${row.provider || "-"}/${row.model || "-"}\``);
		}
		lines.push(`- **Created / 创建时间**: ${formatIsoTimestamp(row.created_at)}`);
		lines.push(`- **Updated / 更新时间**: ${formatIsoTimestamp(row.updated_at)}`);
		lines.push(`- **Exported / 导出时间**: ${exportedAt}`);
		lines.push(
			`- **Stats / 统计**: 主会话 ${mainEntries.length} 条消息 · 子代理 ${subagentData.length} 个 (${subagentMessageCount} 条消息) · 工具调用 ${toolCallCount} 次`,
		);
		if (row.archived) lines.push("- **Archived / 已归档**: yes / 是");
		lines.push("", "---", "");

		if (opsNodes.length > 0) {
			lines.push(renderOpsGraphMarkdown(opsNodes), "---", "");
		}

		if (mainEntries.length === 0) {
			lines.push("> 此会话暂无持久化消息。 / _No messages recorded yet._", "");
		} else {
			for (const { message } of mainEntries) {
				const rendered = renderMarkdownMessage(message, { includeThinking, includeToolOutputs });
				if (rendered.trim()) lines.push(rendered.trim(), "");
			}
		}

		if (subagentData.length > 0) {
			lines.push("---", "", `## Subagent Logs / 子代理完整日志 (${subagentData.length})`, "");
			lines.push("| # | Run ID | Role | Mode | Status | Model | Duration | Task |");
			lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
			subagentData.forEach(({ run }, idx) => {
				lines.push(
					`| ${idx + 1} | \`${run.id}\` | ${escapeMarkdownTableCell(run.role)} | \`${run.spawn_mode || "worker"}\` | \`${run.status}\` | \`${run.provider || "-"}/${run.model || "-"}\` | ${formatDuration(run.started_at, run.ended_at)} | ${escapeMarkdownTableCell(run.task.slice(0, 100))} |`,
				);
			});
			lines.push("");
			subagentData.forEach(({ run, entries }, idx) => {
				lines.push(
					buildSubagentSectionMarkdown(run, idx, entries, { includeThinking, includeToolOutputs }),
				);
			});
		}

		const bodyWithoutDigest = lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
		sha256 = computeSha256(bodyWithoutDigest);
		content = `${bodyWithoutDigest}\n\n---\n\n_Exported by SecDeck Workbench · SHA-256: \`${sha256}\`_\n`;
	} else if (format === "json") {
		const payloadCore = {
			schemaVersion: "secdeck-log-export/v1",
			exportedAt,
			options: { includeSubagents, includeThinking, includeToolOutputs, includeOpsGraph },
			workspace: ws
				? {
						id: ws.id,
						name: ws.name,
						rootDir: ws.root_dir,
						execBackend: ws.exec_backend,
					}
				: null,
			session: {
				id: row.id,
				title: row.title,
				roleProfile: row.role_profile,
				provider: row.provider,
				model: row.model,
				thinkingLevel: row.thinking_level,
				archived: Boolean(row.archived),
				createdAt: formatIsoTimestamp(row.created_at),
				updatedAt: formatIsoTimestamp(row.updated_at),
			},
			stats: {
				mainMessages: mainEntries.length,
				subagentCount: subagentData.length,
				subagentMessages: subagentMessageCount,
				toolCalls: toolCallCount,
				opsNodes: opsNodes.length,
			},
			opsGraphSummary: opsNodes.map((n) => ({
				id: n.id,
				type: n.node_type,
				subtype: n.subtype,
				label: n.label,
				status: n.status,
				severity: n.severity,
				verdict: n.human_verdict,
				summary: n.summary,
				bodyMd: n.body_md,
				createdAt: formatIsoTimestamp(n.created_at),
			})),
			messages: mainEntries
				.map((e) => filterMessageForStructuredExport(e.message, { includeThinking, includeToolOutputs }))
				.filter((m): m is PersistedMessageRecord => m !== null),
			subagents: subagentData.map(({ run, entries }) => ({
				run: {
					id: run.id,
					role: run.role,
					spawnMode: run.spawn_mode,
					status: run.status,
					provider: run.provider,
					model: run.model,
					task: run.task,
					branchNodeId: run.branch_node_id,
					startedAt: formatIsoTimestamp(run.started_at),
					endedAt: formatIsoTimestamp(run.ended_at),
					summary: run.summary,
					error: run.error,
				},
				messages: entries
					.map((e) => filterMessageForStructuredExport(e.message, { includeThinking, includeToolOutputs }))
					.filter((m): m is PersistedMessageRecord => m !== null),
			})),
		};
		sha256 = computeSha256(JSON.stringify(payloadCore));
		content = `${JSON.stringify({ integritySha256: sha256, ...payloadCore }, null, 2)}\n`;
	} else if (format === "jsonl") {
		const lines: string[] = [];
		lines.push(
			JSON.stringify({
				type: "export_meta",
				schemaVersion: "secdeck-log-export/v1",
				exportedAt,
				workspace: ws ? { id: ws.id, name: ws.name, rootDir: ws.root_dir } : null,
				session: {
					id: row.id,
					title: row.title,
					roleProfile: row.role_profile,
					provider: row.provider,
					model: row.model,
				},
				stats: {
					mainMessages: mainEntries.length,
					subagentCount: subagentData.length,
					subagentMessages: subagentMessageCount,
					toolCalls: toolCallCount,
				},
			}),
		);
		for (const entry of mainEntries) {
			const filtered = filterMessageForStructuredExport(entry.message, {
				includeThinking,
				includeToolOutputs,
			});
			if (!filtered) continue;
			lines.push(
				JSON.stringify({
					exportSource: "main",
					sessionId: row.id,
					timestamp: entry.timestamp,
					message: filtered,
				}),
			);
		}
		for (const { run, entries } of subagentData) {
			for (const entry of entries) {
				const filtered = filterMessageForStructuredExport(entry.message, {
					includeThinking,
					includeToolOutputs,
				});
				if (!filtered) continue;
				lines.push(
					JSON.stringify({
						exportSource: "subagent",
						sessionId: row.id,
						subagentRunId: run.id,
						subagentRole: run.role,
						subagentMode: run.spawn_mode,
						subagentStatus: run.status,
						timestamp: entry.timestamp,
						message: filtered,
					}),
				);
			}
		}
		const joined = lines.join("\n");
		sha256 = computeSha256(joined);
		content = `${joined}\n`;
	} else {
		// Printable HTML (Save as PDF ready)
		const mainHtmlBlocks = mainEntries
			.map(({ message }) => renderMessageHtml(message, { includeThinking, includeToolOutputs }))
			.filter(Boolean);

		const subagentSectionsHtml = subagentData.map(({ run, entries }, idx) => {
			const bodyBlocks = entries
				.map(({ message }) => renderMessageHtml(message, { includeThinking, includeToolOutputs }))
				.filter(Boolean)
				.join("\n");
			return `<div class="subagent-card">
<h3>Subagent #${idx + 1}: ${escapeHtml(run.role)} (<code>${escapeHtml(run.id)}</code> · ${escapeHtml(run.spawn_mode || "worker")} · ${escapeHtml(run.status)} · ${escapeHtml(formatDuration(run.started_at, run.ended_at))})</h3>
<div class="muted" style="margin-bottom:10px">模型：<code>${escapeHtml(`${run.provider || "-"}/${run.model || "-"}`)}</code> · 任务：${escapeHtml(run.task)}</div>
${bodyBlocks || '<p class="muted">无持久化子代理消息。</p>'}
${run.summary ? `<div class="msg-card msg-assistant"><header class="msg-head"><span class="role-badge role-assistant">FINAL SUMMARY</span></header><div class="msg-text">${escapeHtml(run.summary)}</div></div>` : ""}
${run.error ? `<div class="error-banner">Subagent Error: ${escapeHtml(run.error)}</div>` : ""}
</div>`;
		});

		const digestSeed = JSON.stringify({
			sessionId: row.id,
			mainCount: mainEntries.length,
			subCount: subagentData.length,
			exportedAt,
		});
		sha256 = computeSha256(digestSeed + mainHtmlBlocks.join("") + subagentSectionsHtml.join(""));

		content = renderPrintableHtmlDocument({
			title: row.title || "未命名会话",
			subtitle: ws ? `工作区：${ws.name} (${ws.root_dir})` : `会话 ID：${row.id}`,
			metaRows: [
				["会话 ID", row.id],
				["作战模式", row.role_profile || "general"],
				["模型", `${row.provider || "-"}/${row.model || "-"}`],
				["执行后端", ws?.exec_backend || "-"],
				["创建时间", formatLocalTimestamp(row.created_at) || "-"],
				["更新时间", formatLocalTimestamp(row.updated_at) || "-"],
				["消息统计", `主会话 ${mainEntries.length} 条 · 子代理 ${subagentData.length} 个 (${subagentMessageCount} 条)`],
				["工具调用", `${toolCallCount} 次`],
			],
			opsNodes,
			mainHtmlBlocks,
			subagentSectionsHtml,
			sha256,
			exportedAt,
		});
	}

	return {
		filename,
		mimeType,
		format,
		content,
		stats: {
			mainMessages: mainEntries.length,
			subagentCount: subagentData.length,
			subagentMessages: subagentMessageCount,
			toolCalls: toolCallCount,
			opsNodes: opsNodes.length,
			sha256,
			bytes: Buffer.byteLength(content, "utf8"),
		},
	};
}

export function exportSubagentBundle(
	runId: string,
	rawOpts?: SubagentExportOptions,
): ExportBundleResult {
	const run = getSubagentRunById(runId);
	if (!run) throw new Error(`Subagent run not found: ${runId}`);
	const ws = getWorkspaceById(run.workspace_id);
	const parentSession = getSessionById(run.parent_session_id);

	const format: ExportFormat = rawOpts?.format ?? "markdown";
	const includeThinking = rawOpts?.includeThinking ?? true;
	const includeToolOutputs = rawOpts?.includeToolOutputs ?? true;

	const entries = readPersistedEntries(run.session_file);
	const toolCalls = countToolCallsInEntries(entries);
	const exportedAt = new Date().toISOString();
	const baseTitle = sanitizeBaseFilename(`subagent_${run.role}_${run.id}`, `subagent-${run.id}`);
	const { ext, mimeType } = FORMAT_META[format];
	const filename = `${baseTitle}_${formatFileStamp()}.${ext}`;

	let content = "";
	let sha256 = "";

	if (format === "markdown") {
		const lines: string[] = [];
		lines.push(`# Subagent Log: ${escapeMarkdownInline(run.role)} (\`${run.id}\`)`);
		lines.push("");
		if (ws) lines.push(`- **Workspace / 工作区**: ${escapeMarkdownInline(ws.name)} (\`${ws.id}\`)`);
		if (parentSession) {
			lines.push(
				`- **Parent Session / 主会话**: ${escapeMarkdownInline(parentSession.title)} (\`${parentSession.id}\`)`,
			);
		}
		lines.push(`- **Role / 角色**: \`${run.role}\``);
		lines.push(`- **Mode / 模式**: \`${run.spawn_mode || "worker"}\``);
		lines.push(`- **Status / 状态**: \`${run.status}\``);
		lines.push(`- **Model / 模型**: \`${run.provider || "-"}/${run.model || "-"}\``);
		lines.push(
			`- **Duration / 耗时**: ${formatDuration(run.started_at, run.ended_at)} (${formatIsoTimestamp(run.started_at)} → ${formatIsoTimestamp(run.ended_at)})`,
		);
		if (run.branch_node_id) lines.push(`- **Canvas Node / 画布节点**: \`${run.branch_node_id}\``);
		lines.push(`- **Exported / 导出时间**: ${exportedAt}`);
		lines.push(`- **Task / 派发任务**: ${escapeMarkdownInline(run.task)}`);
		lines.push("", "---", "");

		if (entries.length === 0) {
			lines.push("> _该子代理暂无持久化消息。_", "");
		} else {
			for (const { message } of entries) {
				const rendered = renderMarkdownMessage(message, { includeThinking, includeToolOutputs });
				if (rendered.trim()) lines.push(rendered.trim(), "");
			}
		}
		if (run.summary && run.summary.trim()) {
			lines.push("---", "", "## Final Summary / 最终汇报", "", run.summary.trim(), "");
		}
		if (run.error && run.error.trim()) {
			lines.push(`> **Error / 错误**: ${escapeMarkdownInline(run.error)}`, "");
		}

		const body = lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
		sha256 = computeSha256(body);
		content = `${body}\n\n---\n\n_Exported by SecDeck Workbench · SHA-256: \`${sha256}\`_\n`;
	} else if (format === "json") {
		const payloadCore = {
			schemaVersion: "secdeck-subagent-export/v1",
			exportedAt,
			options: { includeThinking, includeToolOutputs },
			workspace: ws ? { id: ws.id, name: ws.name, rootDir: ws.root_dir } : null,
			parentSession: parentSession ? { id: parentSession.id, title: parentSession.title } : null,
			run: {
				id: run.id,
				role: run.role,
				spawnMode: run.spawn_mode,
				status: run.status,
				provider: run.provider,
				model: run.model,
				task: run.task,
				branchNodeId: run.branch_node_id,
				startedAt: formatIsoTimestamp(run.started_at),
				endedAt: formatIsoTimestamp(run.ended_at),
				summary: run.summary,
				error: run.error,
			},
			stats: { messages: entries.length, toolCalls },
			messages: entries
				.map((e) => filterMessageForStructuredExport(e.message, { includeThinking, includeToolOutputs }))
				.filter((m): m is PersistedMessageRecord => m !== null),
		};
		sha256 = computeSha256(JSON.stringify(payloadCore));
		content = `${JSON.stringify({ integritySha256: sha256, ...payloadCore }, null, 2)}\n`;
	} else if (format === "jsonl") {
		const lines: string[] = [
			JSON.stringify({
				type: "export_meta",
				schemaVersion: "secdeck-subagent-export/v1",
				exportedAt,
				subagentRunId: run.id,
				role: run.role,
				spawnMode: run.spawn_mode,
				status: run.status,
				parentSessionId: run.parent_session_id,
			}),
		];
		for (const entry of entries) {
			const filtered = filterMessageForStructuredExport(entry.message, {
				includeThinking,
				includeToolOutputs,
			});
			if (!filtered) continue;
			lines.push(
				JSON.stringify({
					exportSource: "subagent",
					subagentRunId: run.id,
					subagentRole: run.role,
					timestamp: entry.timestamp,
					message: filtered,
				}),
			);
		}
		const joined = lines.join("\n");
		sha256 = computeSha256(joined);
		content = `${joined}\n`;
	} else {
		const htmlBlocks = entries
			.map(({ message }) => renderMessageHtml(message, { includeThinking, includeToolOutputs }))
			.filter(Boolean);
		if (run.summary) {
			htmlBlocks.push(
				`<section class="msg-card msg-assistant"><header class="msg-head"><span class="role-badge role-assistant">FINAL SUMMARY</span></header><div class="msg-text">${escapeHtml(run.summary)}</div></section>`,
			);
		}
		sha256 = computeSha256(run.id + exportedAt + htmlBlocks.join(""));
		content = renderPrintableHtmlDocument({
			title: `子代理日志：${run.role} (${run.id})`,
			subtitle: `派发任务：${run.task}`,
			metaRows: [
				["子代理 ID", run.id],
				["主会话", parentSession ? `${parentSession.title} (${parentSession.id})` : run.parent_session_id],
				["角色 / 模式", `${run.role} / ${run.spawn_mode || "worker"}`],
				["状态", run.status],
				["模型", `${run.provider || "-"}/${run.model || "-"}`],
				["耗时", formatDuration(run.started_at, run.ended_at)],
				["消息数", `${entries.length} 条`],
				["工具调用", `${toolCalls} 次`],
			],
			opsNodes: [],
			mainHtmlBlocks: htmlBlocks,
			subagentSectionsHtml: [],
			sha256,
			exportedAt,
		});
	}

	return {
		filename,
		mimeType,
		format,
		content,
		stats: {
			mainMessages: 0,
			subagentCount: 1,
			subagentMessages: entries.length,
			toolCalls,
			opsNodes: 0,
			sha256,
			bytes: Buffer.byteLength(content, "utf8"),
		},
	};
}
