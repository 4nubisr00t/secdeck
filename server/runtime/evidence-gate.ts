import * as crypto from "node:crypto";
import * as fs from "node:fs";

export interface ToolExecutionReceipt {
	id: string;
	workspaceId: string;
	sessionId: string | null;
	runId: string | null;
	toolName: string;
	argsPreview: string;
	outputPreview: string;
	outputSha1: string;
	isError: boolean;
	timestamp: number;
}

const MAX_RECEIPTS_PER_WORKSPACE = 80;
const RECEIPT_TTL_MS = 6 * 60 * 60 * 1000;
const EXECUTION_EVIDENCE_TOOL_RE =
	/^(?:bash|http_inspect|pty_start|pty_send|pty_read|bg_status|browser_navigate|browser_snapshot|browser_screenshot|mcp__)/i;

const receiptsByWorkspace = new Map<string, ToolExecutionReceipt[]>();

/**
 * Records a real tool execution receipt into the per-workspace in-memory ledger
 * so Execution-Backed EvidenceGate can verify that a `confirmed` / `verified_poc`
 * claim is grounded in actual runtime execution rather than LLM hallucination.
 */
export function recordToolExecutionReceipt(opts: {
	workspaceId: string;
	sessionId?: string | null;
	runId?: string | null;
	toolName: string;
	argsPreview?: string;
	outputText?: string;
	isError?: boolean;
}): ToolExecutionReceipt | null {
	if (!opts.workspaceId || !EXECUTION_EVIDENCE_TOOL_RE.test(opts.toolName)) return null;
	const rawOutput = String(opts.outputText || "");
	const outputSha1 = crypto.createHash("sha1").update(rawOutput).digest("hex").slice(0, 12);
	const receipt: ToolExecutionReceipt = {
		id: `rcpt_${Date.now().toString(36)}_${outputSha1.slice(0, 6)}`,
		workspaceId: opts.workspaceId,
		sessionId: opts.sessionId ?? null,
		runId: opts.runId ?? null,
		toolName: opts.toolName,
		argsPreview: String(opts.argsPreview || "").slice(0, 400),
		outputPreview: rawOutput.slice(0, 1200),
		outputSha1,
		isError: Boolean(opts.isError),
		timestamp: Date.now(),
	};

	const list = receiptsByWorkspace.get(opts.workspaceId) ?? [];
	list.push(receipt);
	const cutoff = Date.now() - RECEIPT_TTL_MS;
	const trimmed = list.filter((r) => r.timestamp >= cutoff).slice(-MAX_RECEIPTS_PER_WORKSPACE);
	receiptsByWorkspace.set(opts.workspaceId, trimmed);
	return receipt;
}

export function listRecentExecutionReceipts(
	workspaceId: string,
	opts: { sessionId?: string | null; onlySuccess?: boolean } = {},
): ToolExecutionReceipt[] {
	const cutoff = Date.now() - RECEIPT_TTL_MS;
	const list = (receiptsByWorkspace.get(workspaceId) ?? []).filter((r) => r.timestamp >= cutoff);
	return list.filter((r) => {
		if (opts.onlySuccess && r.isError) return false;
		if (opts.sessionId && r.sessionId && r.sessionId !== opts.sessionId) return false;
		return true;
	});
}

export function clearExecutionReceipts(workspaceId?: string): void {
	if (workspaceId) receiptsByWorkspace.delete(workspaceId);
	else receiptsByWorkspace.clear();
}

export function findMatchingExecutionReceipt(opts: {
	workspaceId: string;
	sessionId?: string | null;
	searchText?: string;
}): ToolExecutionReceipt | null {
	const candidates = listRecentExecutionReceipts(opts.workspaceId, {
		sessionId: opts.sessionId,
		onlySuccess: true,
	});
	if (candidates.length === 0) return null;

	const tokens = String(opts.searchText || "")
		.toLowerCase()
		.split(/[^a-z0-9_./:-]+/)
		.filter((t) => t.length >= 4 && !/^(http|https|true|false|curl|python|python3|bash|exit|code|status)$/.test(t))
		.slice(0, 20);

	if (tokens.length > 0) {
		for (let i = candidates.length - 1; i >= 0; i -= 1) {
			const r = candidates[i];
			const haystack = `${r.toolName} ${r.argsPreview} ${r.outputPreview}`.toLowerCase();
			if (tokens.some((tok) => haystack.includes(tok))) {
				return r;
			}
		}
	}
	return candidates[candidates.length - 1];
}

export interface EvidenceCheckInput {
	nodeType: string;
	requestedStatus?: string;
	humanVerdict?: string;
	workspaceId?: string;
	sessionId?: string | null;
	artifactPath?: string;
	/** When true (e.g. strict verified_poc / Worker report verification), requires a real execution receipt or existing disk artifact. */
	requireExecutionReceipt?: boolean;
	reproCmd?: string;
	httpExchange?: string;
	sourceRef?: string;
	rawPseudocode?: string;
	cleanedCode?: string;
	rawAsm?: string;
	extractedData?: unknown;
	bodyMd?: string;
	evidence?: string;
}

export interface EvidenceGateResult {
	effectiveStatus: string;
	downgraded: boolean;
	reason: string | null;
	matchedSignals: string[];
	receiptId?: string | null;
}

const CONFIRMED_STATUSES = new Set(["confirmed", "verified", "verified_poc"]);

function hasNonEmptyString(v: unknown, minLen = 3): boolean {
	return typeof v === "string" && v.trim().length >= minLen;
}

function hasStructuredExtractedData(v: unknown): boolean {
	if (!v) return false;
	if (typeof v === "string") return v.trim().length >= 3;
	if (Array.isArray(v)) return v.length > 0;
	if (typeof v === "object") return Object.keys(v as Record<string, unknown>).length > 0;
	return false;
}

function detectEvidenceInText(text: string): string[] {
	const signals: string[] = [];
	if (!text || text.trim().length < 8) return signals;
	if (/```[\s\S]{8,}?```/.test(text)) signals.push("code_fence_artifact");
	if (/\bHTTP\/[12](?:\.\d)?\s+[1-5]\d\d\b/i.test(text)) signals.push("http_status_line");
	if (/\b(?:curl|python3?|gdb|pwndbg|nc|sqlmap|ffuf|nuclei|nmap|frida|adb)\b/i.test(text)) {
		signals.push("cli_command_ref");
	}
	if (/\b0x[0-9a-f]{4,16}\b/i.test(text)) signals.push("memory_address");
	if (/[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,6}:[1-9]\d*(?:-[1-9]\d*)?/.test(text)) {
		signals.push("source_file_line");
	}
	if (/\bexit(?:_code|\s+code)?\s*[:=]\s*0\b/i.test(text)) signals.push("exit_zero");
	return signals;
}

function hasExistingNonEmptyArtifact(artifactPath: string | undefined): boolean {
	if (!artifactPath || !artifactPath.trim()) return false;
	try {
		const stat = fs.statSync(artifactPath.trim());
		return stat.isFile() && stat.size > 0;
	} catch {
		return false;
	}
}

/**
 * Execution-Backed Deterministic Evidence Gate (M3):
 * 1. Prevents LLM self-declaration of `confirmed` / `verified` / `verified_poc` findings without
 *    structured verifiable evidence (repro_cmd, http_exchange, source_ref, reverse artifacts,
 *    extracted_data, existing disk artifact, or concrete technical proof in body_md).
 * 2. Binds live runtime tool execution receipts (`bash`/`pty_send`/`http_inspect`/`mcp__*`) into
 *    verification signals; in strict execution-backed mode (`requireExecutionReceipt: true`), blocks
 *    unbacked `verified_poc` claims that have zero real execution receipts or disk artifacts.
 * Human operators (`humanVerdict === "confirmed"`) always bypass the gate.
 */
export function evaluateFindingEvidence(input: EvidenceCheckInput): EvidenceGateResult {
	const requested = String(input.requestedStatus || "").trim().toLowerCase();
	if (input.nodeType !== "finding" || !CONFIRMED_STATUSES.has(requested)) {
		return {
			effectiveStatus: input.requestedStatus || "pending",
			downgraded: false,
			reason: null,
			matchedSignals: [],
			receiptId: null,
		};
	}

	if (input.humanVerdict === "confirmed") {
		return {
			effectiveStatus: input.requestedStatus!,
			downgraded: false,
			reason: null,
			matchedSignals: ["human_verdict"],
			receiptId: null,
		};
	}

	const signals: string[] = [];
	if (hasNonEmptyString(input.reproCmd, 4)) signals.push("repro_cmd");
	if (hasNonEmptyString(input.httpExchange, 8)) signals.push("http_exchange");
	if (hasNonEmptyString(input.sourceRef, 4)) signals.push("source_ref");
	if (hasNonEmptyString(input.rawPseudocode, 10)) signals.push("raw_pseudocode");
	if (hasNonEmptyString(input.cleanedCode, 10)) signals.push("cleaned_code");
	if (hasNonEmptyString(input.rawAsm, 10)) signals.push("raw_asm");
	if (hasStructuredExtractedData(input.extractedData)) signals.push("extracted_data");

	const combinedText = [input.reproCmd || "", input.httpExchange || "", input.bodyMd || "", input.evidence || ""].join(
		"\n",
	);
	signals.push(...detectEvidenceInText(combinedText));

	const diskArtifactOk = hasExistingNonEmptyArtifact(input.artifactPath);
	if (diskArtifactOk) signals.push("existing_artifact_file");

	let receiptId: string | null = null;
	if (input.workspaceId) {
		const matchedReceipt = findMatchingExecutionReceipt({
			workspaceId: input.workspaceId,
			sessionId: input.sessionId,
			searchText: combinedText,
		});
		if (matchedReceipt) {
			receiptId = matchedReceipt.id;
			signals.push("execution_receipt");
		}
	}

	if (input.requireExecutionReceipt && !receiptId && !diskArtifactOk) {
		return {
			effectiveStatus: "hypothesis",
			downgraded: true,
			reason:
				"[evidence-gate] 严格执行回执门禁拦截：未检测到本工作区真实工具执行回执（bash/pty_session/http_inspect/MCP）或有效磁盘产物文件，禁止凭空宣称 verified_poc/confirmed，已降级为 hypothesis。",
			matchedSignals: Array.from(new Set(signals)),
			receiptId: null,
		};
	}

	if (signals.length > 0) {
		return {
			effectiveStatus: input.requestedStatus!,
			downgraded: false,
			reason: null,
			matchedSignals: Array.from(new Set(signals)),
			receiptId,
		};
	}

	return {
		effectiveStatus: "hypothesis",
		downgraded: true,
		reason:
			"[evidence-gate] 缺少可复现结构化证据（需至少提供 repro_cmd、http_exchange、source_ref、代码/调试片段、真实执行回执或磁盘产物之一），已自动降级为 hypothesis。",
		matchedSignals: [],
		receiptId: null,
	};
}
