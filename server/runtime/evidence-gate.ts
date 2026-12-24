export interface EvidenceCheckInput {
	nodeType: string;
	requestedStatus?: string;
	humanVerdict?: string;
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

/**
 * Deterministic Evidence Gate:
 * Prevents LLM self-declaration of `confirmed` / `verified` findings without
 * structured verifiable evidence (repro_cmd, http_exchange, source_ref, reverse
 * artifacts, extracted_data, or concrete technical proof in body_md).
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
		};
	}

	if (input.humanVerdict === "confirmed") {
		return {
			effectiveStatus: input.requestedStatus!,
			downgraded: false,
			reason: null,
			matchedSignals: ["human_verdict"],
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

	const combinedText = [input.bodyMd || "", input.evidence || ""].join("\n");
	signals.push(...detectEvidenceInText(combinedText));

	if (signals.length > 0) {
		return {
			effectiveStatus: input.requestedStatus!,
			downgraded: false,
			reason: null,
			matchedSignals: Array.from(new Set(signals)),
		};
	}

	return {
		effectiveStatus: "hypothesis",
		downgraded: true,
		reason:
			"[evidence-gate] 缺少可复现结构化证据（需至少提供 repro_cmd、http_exchange、source_ref、代码/调试片段或地址证据之一），已自动降级为 hypothesis。",
		matchedSignals: [],
	};
}
