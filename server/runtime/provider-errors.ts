export type ProviderFailureCategory =
	| "transient_network"
	| "rate_limit"
	| "billing_quota"
	| "auth"
	| "context_overflow"
	| "aborted"
	| "permanent"
	| "unknown";

export interface ProviderFailureClassification {
	category: ProviderFailureCategory;
	retryable: boolean;
	message: string;
	statusCode?: number;
}

function rawText(input: unknown): string {
	if (typeof input === "string") return input;
	if (input instanceof Error) {
		const extra = input as Error & { status?: number; statusCode?: number; code?: string; error?: unknown };
		const cause = extra.cause instanceof Error ? ` ${extra.cause.message}` : "";
		return [extra.message, cause, extra.error && typeof extra.error === "object" ? (extra.error as { message?: unknown }).message : ""]
			.filter((v) => typeof v === "string" && v)
			.join(" ");
	}
	if (input && typeof input === "object") {
		const r = input as Record<string, unknown>;
		return [r.errorMessage, r.message, r.error, r.detail, r.reason]
			.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
			.join(" ");
	}
	return String(input ?? "");
}

/** Strip credential-like material before persisting or surfacing provider errors. */
export function sanitizeProviderMessage(input: unknown, max = 500): string {
	let text = rawText(input)
		.replace(/\b(?:sk|pk|rk|ak)-[A-Za-z0-9_-]{6,}\b/g, "[REDACTED_KEY]")
		.replace(/(authorization\s*[:=]\s*bearer\s+)[^\s,;]+/gi, "$1[REDACTED]")
		.replace(/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]")
		.replace(/\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\s*[:=]\s*["']?[^\s"',;]+/gi, (m) => {
			const key = m.split(/[:=]/)[0];
			return `${key}=[REDACTED]`;
		})
		.replace(/\s+/g, " ")
		.trim();
	if (!text) text = "Provider request failed with an empty error message.";
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function classifyProviderFailure(input: unknown, contextWindow?: number): ProviderFailureClassification {
	const message = sanitizeProviderMessage(input);
	const lower = message.toLowerCase();
	const statusCode =
		input && typeof input === "object" && typeof (input as { status?: unknown }).status === "number"
			? ((input as { status: number }).status)
			: /\b(?:http\s*|status\s*)?(400|401|402|403|408|409|429|500|502|503|504|529)\b/i.exec(message)?.[1]
				? Number(/\b(?:http\s*|status\s*)?(400|401|402|403|408|409|429|500|502|503|504|529)\b/i.exec(message)![1])
				: undefined;

	if (/\babort(?:ed|ing)?\b|cancelled by (?:user|operator)|canceled by (?:user|operator)/i.test(lower)) {
		return { category: "aborted", retryable: false, message, ...(statusCode ? { statusCode } : {}) };
	}
	if (
		/context\s+(?:length|window)|maximum\s+context|too\s+many\s+tokens|prompt\s+is\s+too\s+long|reduce\s+the\s+length|token\s+limit\s+exceeded/i.test(
			lower,
		) ||
		(statusCode === 400 && /token|context/i.test(lower))
	) {
		return { category: "context_overflow", retryable: false, message, ...(statusCode ? { statusCode } : {}) };
	}
	if (
		/insufficient[_ ]?(?:quota|balance|credit|funds)|billing|payment\s+required|out\s+of\s+credits?|account\s+balance|quota\s+(?:exceeded|exhausted)|hard\s+limit|402/i.test(
			lower,
		) ||
		statusCode === 402
	) {
		return { category: "billing_quota", retryable: false, message, ...(statusCode ? { statusCode } : {}) };
	}
	if (
		statusCode === 401 ||
		statusCode === 403 ||
		/unauthori[sz]ed|authentication|invalid[_\s-]?api[_\s-]?key|missing[_\s-]?api[_\s-]?key|expired[_\s-]?(?:token|key)|forbidden|permission\s+denied/i.test(
			lower,
		)
	) {
		return { category: "auth", retryable: false, message, ...(statusCode ? { statusCode } : {}) };
	}
	if (statusCode === 429 || /rate[_\s-]?limit|too\s+many\s+requests|requests?\s+per\s+minute|throttl/i.test(lower)) {
		return { category: "rate_limit", retryable: true, message, ...(statusCode ? { statusCode } : {}) };
	}
	if (
		[408, 409, 425, 500, 502, 503, 504, 529].includes(statusCode ?? 0) ||
		/timeout|timed\s*out|etimedout|econnreset|econnrefused|epipe|enotfound|eai_again|socket\s+hang|connection\s+(?:reset|lost|refused|closed)|network\s+(?:error|unreachable|timeout)|fetch\s+failed|overloaded|service\s+unavailable|bad\s+gateway|gateway\s+time[_\s-]?out|idle\s+stream\s+stall|stream\s+(?:closed|interrupted|disconnected)|terminated|incomplete\s+chunked/i.test(
			lower,
		)
	) {
		return { category: "transient_network", retryable: true, message, ...(statusCode ? { statusCode } : {}) };
	}
	if (contextWindow && contextWindow > 0 && /maximum.*tokens|context/i.test(lower)) {
		return { category: "context_overflow", retryable: false, message, ...(statusCode ? { statusCode } : {}) };
	}
	if (statusCode && statusCode >= 400 && statusCode < 500) {
		return { category: "permanent", retryable: false, message, statusCode };
	}
	return { category: "unknown", retryable: false, message, ...(statusCode ? { statusCode } : {}) };
}

export function isRetryableProviderFailure(input: unknown, contextWindow?: number): boolean {
	return classifyProviderFailure(input, contextWindow).retryable;
}

export function asProviderError(input: unknown, contextWindow?: number): Error & {
	providerCategory: ProviderFailureCategory;
	retryable: boolean;
	statusCode?: number;
} {
	const c = classifyProviderFailure(input, contextWindow);
	const err = new Error(c.message) as Error & {
		providerCategory: ProviderFailureCategory;
		retryable: boolean;
		statusCode?: number;
	};
	err.providerCategory = c.category;
	err.retryable = c.retryable;
	if (c.statusCode !== undefined) err.statusCode = c.statusCode;
	return err;
}
