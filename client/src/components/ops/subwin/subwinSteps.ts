import type { NodeSubSessionMessage, SubagentTranscriptMessage } from "../../../types";

type TranscriptLike = NodeSubSessionMessage | SubagentTranscriptMessage;

export type SolvingStepKind = "action" | "milestone" | "report" | "error";

export interface SolvingStep {
	index: number;
	toolName: string;
	kind: SolvingStepKind;
	summary: string;
	argsText: string;
	resultSnippet: string;
	isError: boolean;
	timestamp: number | string | null;
}

function compactLine(text: string, maxLen = 78): string {
	const cleaned = text.replace(/\s+/g, " ").trim();
	return cleaned.length > maxLen ? `${cleaned.slice(0, Math.max(0, maxLen - 1))}…` : cleaned;
}

function parseArgsObject(argsText: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(argsText);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function shortBasename(rawPath: string): string {
	const normalized = rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
	const parts = normalized.split("/");
	return parts[parts.length - 1] || normalized;
}

function summarizeBashCommand(cmd: string): string {
	// Strip boilerplate `cd /path &&` prefixes so the actual action pops out first.
	let body = cmd.replace(/^\s*cd\s+[^&;]+&&\s*/i, "").trim();
	body = body.replace(/\s+/g, " ");
	const envAssigns = body.match(/^(?:[A-Z_][A-Z0-9_]*=[^\s;]+[;\s]+)+/);
	if (envAssigns && body.length > envAssigns[0].length + 12) {
		body = body.slice(envAssigns[0].length).trim();
	}
	if (/submit/i.test(cmd) && /flag/i.test(cmd)) return `提交 Flag · ${compactLine(body, 56)}`;
	if (/python3?\s+-/i.test(body)) {
		if (/b64decode|base64/i.test(cmd)) return `Base64 解码 · ${compactLine(body, 52)}`;
		return `Python 脚本 · ${compactLine(body, 54)}`;
	}
	const urlMatch = body.match(/https?:\/\/[^\s"']+/);
	if (/curl\b/i.test(body) && urlMatch) {
		const shortUrl = urlMatch[0].replace(/^https?:\/\/[^/]+/, "") || "/";
		return `HTTP 请求 ${compactLine(shortUrl, 52)}`;
	}
	return compactLine(body, 72);
}

function formatArgsDisplay(toolName: string, argsText: string): string {
	const obj = parseArgsObject(argsText);
	if (toolName === "bash" && obj && typeof obj.command === "string") return obj.command.trim();
	if (!obj) return argsText;
	try {
		return JSON.stringify(obj, null, 2);
	} catch {
		return argsText;
	}
}

function summarizeStep(toolName: string, argsText: string, isError: boolean): { kind: SolvingStepKind; summary: string } {
	const obj = parseArgsObject(argsText);
	const lower = toolName.toLowerCase();

	if (lower === "board_commit_fact" || lower === "board_transfer_intel") {
		const title = obj && typeof obj.title === "string" ? obj.title : obj && typeof obj.label === "string" ? obj.label : "";
		const fKind = obj && typeof obj.kind === "string" ? obj.kind : "";
		return {
			kind: isError ? "error" : "milestone",
			summary: title ? `记录发现${fKind ? ` [${fKind}]` : ""} · ${compactLine(title, 48)}` : compactLine(argsText, 64),
		};
	}
	if (lower === "send_message") {
		const msg = obj && typeof obj.message === "string" ? obj.message : "";
		return {
			kind: isError ? "error" : "report",
			summary: msg ? `汇报 · ${compactLine(msg, 56)}` : "发送协作消息",
		};
	}
	if (lower === "subagent_spawn" || lower === "subagent_fork") {
		const label = obj && typeof obj.label === "string" ? obj.label : obj && typeof obj.role === "string" ? obj.role : "";
		return {
			kind: isError ? "error" : "report",
			summary: label ? `派发子节点 · ${compactLine(label, 48)}` : "派发子代理",
		};
	}
	if (lower === "bash") {
		const cmd = obj && typeof obj.command === "string" ? obj.command : argsText;
		const isSubmit = /submit/i.test(cmd) && /flag/i.test(cmd);
		return {
			kind: isError ? "error" : isSubmit ? "milestone" : "action",
			summary: summarizeBashCommand(cmd),
		};
	}
	if (lower === "read" || lower === "write" || lower === "edit") {
		const target = obj && typeof obj.path === "string" ? shortBasename(obj.path) : "";
		const verb = lower === "read" ? "读取" : lower === "write" ? "写入" : "编辑";
		return { kind: isError ? "error" : "action", summary: target ? `${verb} ${target}` : verb };
	}
	if (lower.includes("kb_")) {
		const q = obj && typeof obj.query === "string" ? obj.query : obj && typeof obj.id === "string" ? obj.id : "";
		return { kind: isError ? "error" : "action", summary: q ? `查阅知识库 · ${compactLine(q, 48)}` : "查阅知识库" };
	}
	if (lower.includes("browser")) {
		const u = obj && typeof obj.url === "string" ? obj.url : "";
		return { kind: isError ? "error" : "action", summary: u ? `浏览器访问 · ${compactLine(u, 48)}` : `浏览器操作 · ${toolName}` };
	}
	return { kind: isError ? "error" : "action", summary: compactLine(argsText, 64) || toolName };
}

/**
 * Deterministic zero-LLM extractor turning a subagent's JSONL transcript messages
 * into a concise, expandable step-by-step solving timeline.
 */
export function extractSolvingSteps(messages: TranscriptLike[] | undefined | null): SolvingStep[] {
	if (!Array.isArray(messages) || messages.length === 0) return [];
	const resultByCallId = new Map<string, TranscriptLike>();
	const sequentialResults: TranscriptLike[] = [];
	for (const msg of messages) {
		if (msg.role !== "toolResult") continue;
		if (msg.toolCallId) resultByCallId.set(msg.toolCallId, msg);
		sequentialResults.push(msg);
	}

	const steps: SolvingStep[] = [];
	let seqCursor = 0;
	for (const msg of messages) {
		if (msg.role !== "assistant" || !Array.isArray(msg.toolCalls) || msg.toolCalls.length === 0) continue;
		for (const call of msg.toolCalls) {
			const matched =
				(call.id ? resultByCallId.get(call.id) : undefined) ??
				sequentialResults[seqCursor];
			seqCursor += 1;
			const isError = Boolean(matched?.isError);
			const resultRaw = typeof matched?.content === "string"
				? matched.content.trim()
				: typeof (matched as NodeSubSessionMessage | undefined)?.text === "string"
					? ((matched as NodeSubSessionMessage).text ?? "").trim()
					: "";
			const { kind, summary } = summarizeStep(call.name, call.argsText || "", isError);
			steps.push({
				index: steps.length + 1,
				toolName: call.name,
				kind,
				summary,
				argsText: formatArgsDisplay(call.name, call.argsText || ""),
				resultSnippet: resultRaw.length > 600 ? `${resultRaw.slice(0, 600)}\n…（已截断，完整内容见「完整实况」）` : resultRaw,
				isError,
				timestamp: msg.timestamp ?? null,
			});
		}
	}
	return steps;
}

export function formatRunDuration(startedAt?: number | null, endedAt?: number | null): string {
	if (typeof startedAt !== "number" || !Number.isFinite(startedAt) || startedAt <= 0) return "";
	const end = typeof endedAt === "number" && Number.isFinite(endedAt) && endedAt >= startedAt ? endedAt : Date.now();
	const secs = Math.max(0, Math.round((end - startedAt) / 1000));
	if (secs < 60) return `${secs}s`;
	const mins = Math.floor(secs / 60);
	const rem = secs % 60;
	return rem > 0 ? `${mins}m${rem}s` : `${mins}m`;
}

export interface DecisiveCanvasStep {
	stepIndex: number;
	kicker: string;
	title: string;
	detail: string;
	sourceStepIndex: number;
	isMilestone: boolean;
}

function classifyDecisiveStep(step: SolvingStep): { score: number; kicker: string; title: string } | null {
	const name = step.toolName.toLowerCase();
	// Exclude meta/housekeeping calls and hard-failed trial noise from on-canvas decisive chain
	if (["board_commit_fact", "send_message", "todo_write", "list_agents", "peek_agent", "load_skill"].includes(name)) {
		return null;
	}
	if (step.isError) return null;
	if (/INVALID_REQUEST|No such file|command not found|Usage:/i.test(step.resultSnippet)) return null;

	// Strip boilerplate setup scripts (ls, rm, mkdir, sed inspecting helper scripts, starting/deleting env)
	const cmd = step.argsText.trim();
	const out = step.resultSnippet.trim();
	if (name === "bash") {
		if (/^\s*(?:ls|pwd|mkdir|rm|sed\s+-n|head|tail|cat)\b/i.test(cmd) && /(?:ctf2b\.py|\.scratch\/|sandbox-lab)/i.test(cmd)) {
			return null;
		}
		if (/^\s*(ls|pwd|mkdir|rm|sed\s+-n|head|tail)\b/i.test(cmd) && !/flag|decode|curl|http|exploit|poc/i.test(cmd)) {
			return null;
		}
		if (/ctf2_get_practice_challenge|ctf2_get_environment|ctf2_start_challenge|delete_practice/i.test(cmd) && !/submit/i.test(cmd)) {
			return null;
		}
	}

	// Score high-signal breakthroughs (check command intent + stdout separately to avoid matching helper definitions)
	const isRealSubmit =
		(/\bsubmit[_-]?flag\b|\bsubmit\b/i.test(cmd) && /flag|accepted|CTF/i.test(`${cmd}\n${out}`)) ||
		(/"accepted"\s*:\s*true|accepted=true/i.test(out) && !/def\s+submit/i.test(out));
	if (isRealSubmit) {
		return { score: 95, kicker: "SUBMIT", title: "提交 Flag 并验收通过" };
	}

	const hasFlagInOut = /\b(?:flag|ctf2?|dasctf)\{[^}\s]{4,80}\}/i.test(out);
	if (hasFlagInOut && /curl\b|http:\/\/|https:\/\/|fetch|requests\.|python3?\b/i.test(cmd)) {
		const hitPath = cmd.match(/https?:\/\/[^/\s"']+(\/[^\s"'?]+)/)?.[1];
		const title = hitPath && hitPath !== "/"
			? `请求 ${compactLine(hitPath, 22)} 取得 Flag`
			: "触发利用获取 Flag";
		return { score: 93, kicker: "EXPLOIT", title };
	}

	if (/b64decode|base64|rot13|xor|decrypt|cipher|jwt|sign/i.test(cmd)) {
		const outPath = out
			.match(/\/[A-Za-z0-9_-]{6,32}/g)
			?.find((p) => !/^\/(?:mnt|usr|tmp|var|etc|bin|lib|dev|proc|home|root|sandbox-lab)\b/i.test(p));
		const decoded = out.match(/b['"]([A-Za-z0-9_{}-]{4,28})['"]/)?.[1];
		const title = outPath
			? `解码得路径 ${compactLine(outPath, 22)}`
			: decoded
				? `解码关键凭据 ${decoded}`
				: compactLine(step.summary, 32);
		return { score: 90, kicker: "DECODE", title };
	}
	if (/exploit|payload|rop|pwn|pickle|sqli|ssti|rce|shell|poc|gen\.py/i.test(cmd)) {
		return { score: 88, kicker: "EXPLOIT", title: compactLine(step.summary, 32) };
	}
	if (/curl\b|http:\/\/|https:\/\/|fetch|requests\./i.test(cmd)) {
		const jsHit = cmd.match(/[a-zA-Z0-9_-]+\.js\b/)?.[0] ?? out.match(/[a-zA-Z0-9_-]+\.js\b/)?.[0];
		const apiHit = cmd.match(/\/api\/[a-zA-Z0-9_/:.-]+/)?.[0] ?? out.match(/\/api\/[a-zA-Z0-9_/:.-]+/)?.[0];
		const hiddenPath = cmd.match(/https?:\/\/[^/\s"']+(\/[^\s"'?]+)/)?.[1];
		const title = jsHit
			? `抓取 ${jsHit} 定位校验逻辑`
			: apiHit
				? `探测接口 ${compactLine(apiHit, 24)}`
				: hiddenPath && hiddenPath !== "/"
					? `请求 ${compactLine(hiddenPath, 26)}`
					: "抓取目标首页与响应";
		return { score: 78, kicker: "RECON", title };
	}
	if (name === "write" || name === "edit") {
		return { score: 72, kicker: "SCRIPT", title: compactLine(step.summary, 32) };
	}
	if (name.includes("browser")) {
		return { score: 74, kicker: "BROWSER", title: compactLine(step.summary, 32) };
	}
	return null;
}

/**
 * Distills a raw subagent tool transcript into 2~4 decisive, non-noisy milestone nodes
 * suitable for inline expansion directly on the Operations Canvas (`● -> ◇01 -> ◇02 -> ◆`).
 */
export function extractDecisiveCanvasSteps(
	messages: TranscriptLike[] | undefined | null,
	maxSteps = 4,
): DecisiveCanvasStep[] {
	const rawSteps = extractSolvingSteps(messages);
	if (rawSteps.length === 0) return [];

	const candidates: Array<{
		order: number;
		score: number;
		kicker: string;
		title: string;
		detail: string;
		sourceStepIndex: number;
	}> = [];
	const seenTitles = new Set<string>();

	for (const st of rawSteps) {
		const cls = classifyDecisiveStep(st);
		if (!cls) continue;
		const dedupeKey = `${cls.kicker}:${cls.title}`;
		if (seenTitles.has(dedupeKey)) continue;
		seenTitles.add(dedupeKey);
		candidates.push({
			order: st.index,
			score: cls.score,
			kicker: cls.kicker,
			title: cls.title,
			detail: st.summary,
			sourceStepIndex: st.index,
		});
	}

	// Fallback: if transcript has steps but none matched heuristics, pick up to 3 evenly spaced non-error steps
	if (candidates.length === 0) {
		const clean = rawSteps.filter((s) => !s.isError && !["send_message", "board_commit_fact"].includes(s.toolName.toLowerCase()));
		const pick = clean.length <= maxSteps ? clean : [clean[0], clean[Math.floor(clean.length / 2)], clean[clean.length - 1]];
		return pick.slice(0, maxSteps).map((s, i) => ({
			stepIndex: i + 1,
			kicker: s.toolName.toUpperCase().slice(0, 8),
			title: compactLine(s.summary, 30),
			detail: s.argsText.slice(0, 160),
			sourceStepIndex: s.index,
			isMilestone: s.kind === "milestone",
		}));
	}

	// Keep top `maxSteps` by score, then restore chronological order
	const chosen = [...candidates]
		.sort((a, b) => b.score - a.score || a.order - b.order)
		.slice(0, Math.max(1, maxSteps))
		.sort((a, b) => a.order - b.order);

	return chosen.map((c, i) => ({
		stepIndex: i + 1,
		kicker: c.kicker,
		title: c.title,
		detail: c.detail,
		sourceStepIndex: c.sourceStepIndex,
		isMilestone: c.kicker === "SUBMIT" || c.kicker === "EXPLOIT" || c.kicker === "DECODE",
	}));
}
