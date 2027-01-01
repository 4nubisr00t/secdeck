import { ignoreExpectedError } from "../ignore-expected-error.js";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export const DEFAULT_MAX_INLINE_TOKENS = 12_500;
export const DEFAULT_IMAGE_TOKEN_COST = 1_500;
const SKIP_TOOLS = new Set(["read", "read_image"]);
const GAP_TEXT = "\n\n[...]\n\n";

export interface SpillBlock {
	type: string;
	text?: string;
	[key: string]: unknown;
}

export interface SpillContext {
	workingDir?: string;
	workspaceRootDir?: string;
	runId?: string | null;
}

export interface SpillPolicyOptions extends SpillContext {
	maxInlineTokens?: number;
	imageTokenCost?: number;
	now?: () => number;
	logger?: { warn: (message: string) => void };
	writeFile?: (filePath: string, content: string) => void;
}

export interface SpillDecision {
	content: SpillBlock[];
	text: string;
	spilled: boolean;
	filePath?: string;
	omittedBytes?: number;
	omittedImages?: number;
	notice?: string;
	originalTokens: number;
}

export function resolveMaxInlineTokens(override?: number): number {
	const envRaw =
		process.env.SEC_DECK_SPILL_MAX_INLINE_TOKENS ??
		process.env.WORKBENCH_SPILL_MAX_INLINE_TOKENS ??
		process.env.DSH_SPILL_MAX_INLINE_TOKENS;
	const parsed = envRaw !== undefined ? Number(envRaw) : NaN;
	const value = override ?? (Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : DEFAULT_MAX_INLINE_TOKENS);
	return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_MAX_INLINE_TOKENS;
}

export function estimateTextTokens(text: string): number {
	if (!text) return 0;
	let cjk = 0;
	for (const ch of text) {
		const code = ch.codePointAt(0) ?? 0;
		if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) cjk += 1;
	}
	const other = Math.max(0, text.length - cjk);
	return Math.ceil(cjk + other / 4);
}

export function formatSpillNotice(omittedBytes: number, filePath: string, omittedImages = 0): string {
	const imagePart = omittedImages > 0 ? `, ${omittedImages} images` : "";
	return `(Omitted ${omittedBytes} bytes${imagePart}. Full formatted result stored at: ${filePath}. Use read with offset/limit, or grep this path to search within it.)`;
}

function sliceSafe(text: string, length: number, tail: boolean): string {
	if (length <= 0) return "";
	let cut = tail ? text.length - length : length;
	if (cut > 0 && cut < text.length) {
		const prev = text.charCodeAt(cut - 1);
		const cur = text.charCodeAt(cut);
		if (prev >= 0xd800 && prev <= 0xdbff && cur >= 0xdc00 && cur <= 0xdfff) {
			cut += tail ? 1 : -1;
		}
	}
	cut = Math.max(0, Math.min(text.length, cut));
	return tail ? text.slice(cut) : text.slice(0, cut);
}

function fitText(text: string, budget: number, tail: boolean): string {
	let low = 0;
	let high = text.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		const candidate = sliceSafe(text, mid, tail);
		if (estimateTextTokens(candidate) <= budget) low = mid;
		else high = mid - 1;
	}
	return sliceSafe(text, low, tail);
}

function blockText(block: SpillBlock): string {
	return block.type === "text" && typeof block.text === "string" ? block.text : "";
}

function imageMarker(block: SpillBlock): string {
	const mime = typeof block.mimeType === "string" ? block.mimeType : "image";
	const source =
		(typeof block.path === "string" && block.path) ||
		(typeof block.filePath === "string" && block.filePath) ||
		(typeof block.source === "string" && block.source) ||
		(typeof block.fileName === "string" && block.fileName) ||
		"inline-image-bytes-not-duplicated";
	return `\n[Image: ${source}; ${mime}. Use read_image to view it.]\n`;
}

function atomicWrite(target: string, content: string, writer?: (p: string, c: string) => void): void {
	fs.mkdirSync(path.dirname(target), { recursive: true });
	const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
	if (writer) {
		writer(tmp, content);
	} else {
		fs.writeFileSync(tmp, content, "utf8");
	}
	try {
		fs.renameSync(tmp, target);
	} catch {
		try {
			fs.rmSync(target, { force: true });
		} catch (err) {
			ignoreExpectedError("spill-policy: temp file cleanup before atomic rename", err);
		}
		fs.renameSync(tmp, target);
	}
}

function safeToolName(toolName: string): string {
	return String(toolName || "tool").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 48) || "tool";
}

export class SpillPolicy {
	readonly maxInlineTokens: number;
	private readonly imageTokenCost: number;
	private readonly now: () => number;
	private readonly logger: { warn: (message: string) => void };
	private readonly writer?: (filePath: string, content: string) => void;
	lastWarning: string | null = null;

	constructor(private readonly defaults: SpillPolicyOptions = {}) {
		this.maxInlineTokens = resolveMaxInlineTokens(defaults.maxInlineTokens);
		this.imageTokenCost =
			typeof defaults.imageTokenCost === "number" && defaults.imageTokenCost > 0
				? Math.floor(defaults.imageTokenCost)
				: DEFAULT_IMAGE_TOKEN_COST;
		this.now = defaults.now ?? (() => Date.now());
		this.logger = defaults.logger ?? console;
		this.writer = defaults.writeFile;
	}

	private warn(message: string): void {
		this.lastWarning = message;
		try {
			this.logger.warn(`spill-policy: ${message}`);
		} catch (err) {
			ignoreExpectedError("spill-policy: logger callback threw", err);
		}
	}

	private estimateBlock(block: SpillBlock): number {
		if (block.type === "text") return estimateTextTokens(blockText(block));
		if (block.type === "image") return this.imageTokenCost;
		return Number.POSITIVE_INFINITY;
	}

	private spillDir(context?: SpillContext): string {
		const workspaceRoot = context?.workspaceRootDir ?? this.defaults.workspaceRootDir;
		const workingDir = context?.workingDir ?? this.defaults.workingDir;
		if (workingDir && (!workspaceRoot || path.resolve(workingDir) !== path.resolve(workspaceRoot))) {
			return path.join(workingDir, "spills");
		}
		if (workspaceRoot) return path.join(workspaceRoot, ".secdeck", "spills");
		return path.join(workingDir || process.cwd(), ".secdeck", "spills");
	}

	apply(
		toolName: string,
		input: string | SpillBlock[] | { content?: unknown },
		context?: SpillContext,
	): SpillDecision {
		const blocks: SpillBlock[] =
			typeof input === "string"
				? [{ type: "text", text: input }]
				: Array.isArray(input)
					? input
					: Array.isArray((input as { content?: unknown })?.content)
						? ((input as { content: unknown[] }).content as SpillBlock[])
						: typeof (input as { content?: unknown })?.content === "string"
							? [{ type: "text", text: (input as { content: string }).content }]
							: [];
		const joinText = (list: SpillBlock[]) => list.map((b) => (b.type === "text" ? blockText(b) : imageMarker(b))).join("");
		const originalText = joinText(blocks);
		const originalTokens = blocks.reduce((sum, b) => sum + this.estimateBlock(b), 0);
		if (SKIP_TOOLS.has(toolName) || originalTokens <= this.maxInlineTokens) {
			return { content: blocks, text: originalText, spilled: false, originalTokens };
		}
		if (!Number.isFinite(originalTokens) || blocks.some((b) => b.type !== "text" && b.type !== "image")) {
			this.warn(`unsupported content block for ${toolName}; keeping inline output`);
			return { content: blocks, text: originalText, spilled: false, originalTokens };
		}
		try {
			const ts = new Date(this.now()).toISOString().replace(/[:.]/g, "-");
			const dir = this.spillDir(context);
			let filePath = path.join(dir, `${ts}-${safeToolName(toolName)}.txt`);
			if (fs.existsSync(filePath)) {
				filePath = path.join(dir, `${ts}-${safeToolName(toolName)}-${crypto.randomBytes(3).toString("hex")}.txt`);
			}
			const fullText = originalText;
			atomicWrite(filePath, fullText, this.writer);
			if (!fs.existsSync(filePath) && !this.writer) throw new Error("spill file was not created");

			const omittedBytesForNotice = blocks.reduce(
				(sum, b) => sum + (b.type === "text" ? Buffer.byteLength(blockText(b), "utf8") : 0),
				0,
			);
			const worstNotice = `\n\n${formatSpillNotice(omittedBytesForNotice, filePath, blocks.filter((b) => b.type === "image").length)}`;
			const reserved = estimateTextTokens(GAP_TEXT) + estimateTextTokens(worstNotice);
			if (reserved >= this.maxInlineTokens) {
				this.warn(`spill notice exceeds maxInlineTokens (${this.maxInlineTokens}) for ${toolName}; keeping inline output`);
				return { content: blocks, text: originalText, spilled: false, originalTokens };
			}
			const budget = this.maxInlineTokens - reserved;
			let first = 0;
			let last = blocks.length - 1;
			let headRemaining = Math.ceil(budget / 2);
			let headCharsConsumed = 0;
			const head: SpillBlock[] = [];
			while (first <= last) {
				const block = blocks[first];
				const cost = this.estimateBlock(block);
				if (cost <= headRemaining) {
					head.push(block);
					headRemaining -= cost;
					first += 1;
					continue;
				}
				if (block.type === "text") {
					const kept = fitText(blockText(block), headRemaining, false);
					headCharsConsumed = kept.length;
					if (kept) head.push({ ...block, text: kept });
				}
				break;
			}
			let tailRemaining = Math.floor(budget / 2);
			const tail: SpillBlock[] = [];
			while (last >= first) {
				const original = blocks[last];
				const block =
					last === first && original.type === "text"
						? { ...original, text: blockText(original).slice(headCharsConsumed) }
						: original;
				const cost = this.estimateBlock(block);
				if (cost <= tailRemaining) {
					tail.push(block);
					tailRemaining -= cost;
					last -= 1;
					continue;
				}
				if (block.type === "text") {
					const kept = fitText(blockText(block), tailRemaining, true);
					if (kept) tail.push({ ...block, text: kept });
				}
				break;
			}
			tail.reverse();
			const headBytes = head.reduce((n, b) => n + (b.type === "text" ? Buffer.byteLength(blockText(b), "utf8") : 0), 0);
			const tailBytes = tail.reduce((n, b) => n + (b.type === "text" ? Buffer.byteLength(blockText(b), "utf8") : 0), 0);
			const totalTextBytes = blocks.reduce(
				(n, b) => n + (b.type === "text" ? Buffer.byteLength(blockText(b), "utf8") : 0),
				0,
			);
			const omittedBytes = Math.max(0, totalTextBytes - headBytes - tailBytes);
			const omittedImages = Math.max(
				0,
				blocks.filter((b) => b.type === "image").length -
					head.filter((b) => b.type === "image").length -
					tail.filter((b) => b.type === "image").length,
			);
			const notice = formatSpillNotice(omittedBytes, filePath, omittedImages);
			const out: SpillBlock[] = [];
			const pushText = (text: string) => {
				const prev = out[out.length - 1];
				if (prev?.type === "text" && typeof prev.text === "string") prev.text += text;
				else out.push({ type: "text", text });
			};
			for (const b of head) {
				if (b.type === "text") pushText(blockText(b));
				else out.push(b);
			}
			pushText(GAP_TEXT);
			for (const b of tail) {
				if (b.type === "text") pushText(blockText(b));
				else out.push(b);
			}
			pushText(`\n\n${notice}`);
			return {
				content: out,
				text: joinText(out),
				spilled: true,
				filePath,
				omittedBytes,
				omittedImages,
				notice,
				originalTokens,
			};
		} catch (err) {
			this.warn(`failed to spill ${toolName}: ${err instanceof Error ? err.message : String(err)}; keeping inline output`);
			return { content: blocks, text: originalText, spilled: false, originalTokens };
		}
	}

	applyToResult<T extends Record<string, unknown>>(
		toolName: string,
		result: T,
		context?: SpillContext,
	): T {
		if (!result || typeof result !== "object") return result;
		const content = result.content;
		if (typeof content !== "string" && !Array.isArray(content)) return result;
		const contentWasString = typeof content === "string";
		const decision = this.apply(toolName, content as string | SpillBlock[], context);
		if (!decision.spilled) return result;
		const existingDetails =
			result.details && typeof result.details === "object" ? (result.details as Record<string, unknown>) : {};
		return {
			...result,
			content: contentWasString ? decision.text : decision.content,
			details: {
				...existingDetails,
				spilled: true,
				spilledFilePath: decision.filePath,
				spilledRelPath: decision.filePath,
				originalTokens: decision.originalTokens,
				omittedBytes: decision.omittedBytes,
				omittedImages: decision.omittedImages,
			},
		} as T;
	}
}

export function createSpillPolicy(options?: SpillPolicyOptions): SpillPolicy {
	return new SpillPolicy(options);
}

/** Wrap any Pi ToolDefinition so all outputs pass through SpillPolicy (read/budget small outputs pass through). */
export function wrapToolWithSpillPolicy(
	tool: { name: string; execute: (...args: any[]) => Promise<any> },
	policy: SpillPolicy,
	context?: SpillContext,
): any {
	const originalExecute = tool.execute.bind(tool);
	return {
		...tool,
		async execute(...args: any[]) {
			const result = await originalExecute(...args);
			if (!result || typeof result !== "object") return result;
			return policy.applyToResult(tool.name, result as Record<string, unknown>, context);
		},
	};
}
