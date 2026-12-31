export type LoopDecision = "warn" | "break" | null;

export interface LoopStallSignal {
	type: "loop_stall";
	toolName: string;
	argsPrefix: string;
	errorSignature?: string;
	count: number;
	window: number;
	at: number;
}

export interface LoopDetectorOptions {
	window?: number;
	warnThreshold?: number;
	breakThreshold?: number;
	onBreak?: (signal: LoopStallSignal) => void;
	now?: () => number;
}

export const LOOP_WARNING_MESSAGE =
	"⚠️ 检测到机械重复：同一工具与参数已连续命中 3 次。禁止继续重复同一命令/调用；请换策略、换参数或换工具（如改用脚本/换攻击向量）。";
export const LOOP_BREAK_MESSAGE =
	"🛑 重复已达 5 次：立即停止当前向量并切换完全不同的方法。已向 Root War Board 上报确定性卡顿信号，由 Root 决定改道/拆分支，平台不会强杀节点。";

function stableNormalize(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(stableNormalize);
	if (value && typeof value === "object") {
		const rec = value as Record<string, unknown>;
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(rec).sort()) out[key] = stableNormalize(rec[key]);
		return out;
	}
	return value;
}

export function normalizeLoopArgs(args: unknown): string {
	if (args === null || args === undefined) return "";
	if (typeof args === "string") return args.trim().replace(/\s+/g, " ");
	try {
		return JSON.stringify(stableNormalize(args));
	} catch {
		return String(args);
	}
}

export function normalizeErrorSignature(error: unknown): string | undefined {
	if (error === null || error === undefined || error === "") return undefined;
	const raw = typeof error === "string" ? error : error instanceof Error ? error.message : JSON.stringify(stableNormalize(error));
	return String(raw || "").replace(/\s+/g, " ").trim().slice(0, 500) || undefined;
}

/**
 * Pure deterministic sliding-window loop detector (VeriaLabs parity):
 * tracks the last `window` normalized (toolName, argsPrefix500[, error]) signatures.
 * 3 identical hits => "warn"; 5 => "break" + one WarBoard stall signal per break signature.
 */
export class LoopDetector {
	readonly window: number;
	readonly warnThreshold: number;
	readonly breakThreshold: number;
	private recent: string[] = [];
	private signaled = new Set<string>();
	private readonly onBreak?: (signal: LoopStallSignal) => void;
	private readonly now: () => number;

	constructor(options: LoopDetectorOptions = {}) {
		this.window = Math.max(1, Math.floor(options.window ?? 12));
		this.warnThreshold = Math.max(1, Math.floor(options.warnThreshold ?? 3));
		this.breakThreshold = Math.max(this.warnThreshold, Math.floor(options.breakThreshold ?? 5));
		this.onBreak = options.onBreak;
		this.now = options.now ?? (() => Date.now());
	}

	private makeSignature(toolName: string, args?: unknown, errorSignature?: unknown): {
		sig: string;
		argsPrefix: string;
		errorKey?: string;
	} {
		const argsPrefix = normalizeLoopArgs(args).slice(0, 500);
		const errorKey = normalizeErrorSignature(errorSignature);
		const sig = `${toolName}:${argsPrefix}${errorKey ? `|err:${errorKey}` : ""}`;
		return { sig, argsPrefix, ...(errorKey ? { errorKey } : {}) };
	}

	check(toolName: string, args?: unknown, errorSignature?: unknown): LoopDecision {
		const { sig, argsPrefix, errorKey } = this.makeSignature(toolName, args, errorSignature);
		this.recent.push(sig);
		if (this.recent.length > this.window) this.recent.splice(0, this.recent.length - this.window);
		const count = this.recent.reduce((n, s) => n + (s === sig ? 1 : 0), 0);
		if (count >= this.breakThreshold) {
			if (!this.signaled.has(sig)) {
				this.signaled.add(sig);
				this.onBreak?.({
					type: "loop_stall",
					toolName,
					argsPrefix,
					...(errorKey ? { errorSignature: errorKey } : {}),
					count,
					window: this.window,
					at: this.now(),
				});
			}
			return "break";
		}
		if (count >= this.warnThreshold) return "warn";
		return null;
	}

	recordResult(toolName: string, args: unknown, errorSignature?: unknown): LoopDecision {
		return this.check(toolName, args, errorSignature);
	}

	checkWithError(toolName: string, args: unknown, errorSignature: unknown): LoopDecision {
		return this.check(toolName, args, errorSignature);
	}

	get lastSig(): string {
		return this.recent[this.recent.length - 1] ?? "";
	}

	getRecent(): string[] {
		return [...this.recent];
	}

	reset(): void {
		this.recent = [];
		this.signaled.clear();
	}
}

export function formatLoopAdvisory(decision: LoopDecision): string {
	if (decision === "warn") return LOOP_WARNING_MESSAGE;
	if (decision === "break") return `${LOOP_BREAK_MESSAGE}\n${LOOP_WARNING_MESSAGE}`;
	return "";
}

export function createLoopDetector(options?: LoopDetectorOptions): LoopDetector {
	return new LoopDetector(options);
}

function resultPlainText(result: unknown): string {
	if (!result || typeof result !== "object") return String(result ?? "");
	const content = (result as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((b) => (b && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: string }).text ?? "") : ""))
		.join("\n");
}

/** Wrap a tool execute so repeated signatures append non-blocking warnings and report one break signal. */
export function wrapToolWithLoopDetector<T extends { execute: (...args: any[]) => Promise<any> }>(
	tool: T,
	detector: LoopDetector,
): T {
	const original = tool.execute.bind(tool);
	return {
		...tool,
		async execute(...args: any[]) {
			const result = await original(...args);
			const params = args[1];
			const isError = Boolean(result && typeof result === "object" && (result as { isError?: boolean }).isError);
			const decision = detector.check(
				(tool as { name?: string }).name || "tool",
				params,
				isError ? resultPlainText(result) : undefined,
			);
			if (!decision) return result;
			const advisory = formatLoopAdvisory(decision);
			const content = Array.isArray(result?.content) ? [...result.content] : [];
			content.push({ type: "text", text: `\n\n${advisory}` });
			return {
				...(result && typeof result === "object" ? result : {}),
				content,
				details: {
					...(result?.details && typeof result.details === "object" ? result.details : {}),
					loopDecision: decision,
				},
			};
		},
	} as T;
}
