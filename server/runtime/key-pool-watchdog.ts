import { ignoreExpectedError } from "../ignore-expected-error.js";
import * as crypto from "node:crypto";
import { classifyProviderFailure, type ProviderFailureClassification } from "./provider-errors.js";

export type ModelFamily = "deepseek" | "claude" | "glm" | "gpt" | "kimi" | "qwen" | "unknown";
export type KeyRotationReason = "key_failure" | "cooldown" | "storm_lock" | "exhausted" | "transient" | "not_applicable";

export interface ProviderPoolModel {
	id: string;
	enabled?: boolean;
}

export interface KeyPoolProvider {
	id: string;
	displayName?: string;
	baseUrl?: string;
	apiKey?: string;
	enabled?: boolean;
	models?: Array<string | ProviderPoolModel>;
}

export interface KeyPoolRotationEvent {
	type: "provider_rotation";
	reason: string;
	fromProvider: string;
	toProvider: string;
	fromModel: string | null;
	toModel: string | null;
	keyIndex: number;
	family: ModelFamily;
	at: number;
}

export interface KeyPoolFailureResult {
	rotated: boolean;
	/** True when this call returned the just-cached rotation for the same failure instead of rotating again. */
	deduplicated?: boolean;
	reason: KeyRotationReason;
	classification: ProviderFailureClassification;
	fromProvider: string;
	toProvider?: string;
	fromModel?: string | null;
	toModel?: string | null;
	keyIndex?: number;
	family?: ModelFamily;
	event?: KeyPoolRotationEvent;
}

export interface KeyPoolWatchdogOptions {
	providers?: KeyPoolProvider[] | (() => KeyPoolProvider[]);
	now?: () => number;
	cooldownMs?: number;
	maxRotationsPerHour?: number;
	triedTtlMs?: number;
	logger?: (line: string) => void;
	onEvent?: (event: KeyPoolRotationEvent) => void;
}

const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
const DEFAULT_TRIED_TTL_MS = 60 * 60 * 1000;
const DEFAULT_MAX_ROTATIONS_PER_HOUR = 6;

/** Normalize newline/comma separated multi-key input; single-key input is unchanged. */
export function parseProviderKeys(raw: unknown): string[] {
	const s = String(raw ?? "");
	const out: string[] = [];
	const seen = new Set<string>();
	for (const part of s.split(/[\r\n,]+/)) {
		const cleaned = part.replace(/[^\x20-\x7E]/g, "").trim();
		if (!cleaned || seen.has(cleaned)) continue;
		seen.add(cleaned);
		out.push(cleaned);
	}
	return out;
}

export function normalizeProviderApiKeys(raw: unknown): string {
	return parseProviderKeys(raw).join("\n");
}

export function keyFingerprint(key: string): string {
	return crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export function detectModelFamily(input?: string | null): ModelFamily {
	const s = String(input || "").toLowerCase();
	if (!s) return "unknown";
	if (/deepseek/.test(s)) return "deepseek";
	if (/claude|anthropic/.test(s)) return "claude";
	if (/glm|zhipu|bigmodel/.test(s)) return "glm";
	if (/(?:gpt|openai|o[134](?:-|$)|chatgpt)/.test(s)) return "gpt";
	if (/kimi|moonshot/.test(s)) return "kimi";
	if (/qwen|tongyi|dashscope/.test(s)) return "qwen";
	return "unknown";
}

function providerModels(entry: KeyPoolProvider): ProviderPoolModel[] {
	return (entry.models ?? [])
		.map((m) => (typeof m === "string" ? { id: m, enabled: true } : m))
		.filter((m) => m && typeof m.id === "string" && m.id.trim() && m.enabled !== false);
}

function providerFamily(entry: KeyPoolProvider): ModelFamily {
	for (const m of providerModels(entry)) {
		const f = detectModelFamily(m.id);
		if (f !== "unknown") return f;
	}
	return detectModelFamily(`${entry.baseUrl || ""} ${entry.displayName || ""}`);
}

export class KeyPoolWatchdog {
	private providers: KeyPoolProvider[] = [];
	private readonly now: () => number;
	private readonly cooldownMs: number;
	private readonly maxRotationsPerHour: number;
	private readonly triedTtlMs: number;
	private readonly logger: (line: string) => void;
	private readonly onEvent?: (event: KeyPoolRotationEvent) => void;
	private readonly triedKeys = new Map<string, number>();
	private readonly triedRoutes = new Map<string, number>();
	private rotationTimes: number[] = [];
	private lastRotationAt = 0;
	private activeProvider: string | null = null;
	private activeModel: string | null = null;
	private activeKeyIndex = 0;
	private lastRotation:
		| {
				provider: string;
				model: string | null;
				category: string;
				at: number;
				result: KeyPoolFailureResult;
		  }
		| null = null;
	private logs: string[] = [];

	constructor(options: KeyPoolWatchdogOptions = {}) {
		this.now = options.now ?? (() => Date.now());
		this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
		this.maxRotationsPerHour = options.maxRotationsPerHour ?? DEFAULT_MAX_ROTATIONS_PER_HOUR;
		this.triedTtlMs = options.triedTtlMs ?? DEFAULT_TRIED_TTL_MS;
		this.logger = options.logger ?? (() => {});
		this.onEvent = options.onEvent;
		this.syncProviders(
			typeof options.providers === "function" ? options.providers() : (options.providers ?? []),
		);
	}

	private log(line: string): void {
		this.logs.push(line);
		if (this.logs.length > 200) this.logs.splice(0, this.logs.length - 200);
		try {
			this.logger(line);
		} catch (err) {
			ignoreExpectedError("key-pool-watchdog: logger callback threw", err);
		}
	}

	getLogs(): string[] {
		return [...this.logs];
	}

	syncProviders(entries: KeyPoolProvider[]): void {
		this.providers = (entries || []).map((p) => {
			const keys = parseProviderKeys(p.apiKey);
			return { ...p, apiKey: keys.join("\n") };
		});
		if (this.activeProvider) {
			const active = this.providers.find((p) => p.id === this.activeProvider);
			if (!active || parseProviderKeys(active.apiKey).length <= this.activeKeyIndex) {
				this.activeProvider = null;
				this.activeKeyIndex = 0;
			}
		}
	}

	getProviders(): KeyPoolProvider[] {
		return this.providers.map((p) => ({ ...p }));
	}

	private prune(now: number): void {
		for (const [key, exp] of this.triedKeys) if (exp <= now) this.triedKeys.delete(key);
		for (const [key, exp] of this.triedRoutes) if (exp <= now) this.triedRoutes.delete(key);
		this.rotationTimes = this.rotationTimes.filter((t) => now - t < 3_600_000);
	}

	private routeKey(provider: string, model?: string | null): string {
		return `${provider}::${model || "*"}`;
	}

	isKeyTried(provider: string, key: string, at = this.now()): boolean {
		const hash = `${provider}:${keyFingerprint(key)}`;
		const exp = this.triedKeys.get(hash);
		if (exp === undefined) return false;
		if (exp <= at) {
			this.triedKeys.delete(hash);
			return false;
		}
		return true;
	}

	isRouteBlacklisted(provider: string, model?: string | null, at = this.now()): boolean {
		const key = this.routeKey(provider, model);
		const exp = this.triedRoutes.get(key);
		if (exp === undefined) return false;
		if (exp <= at) {
			this.triedRoutes.delete(key);
			return false;
		}
		return true;
	}

	getBlacklistSnapshot(at = this.now()): { keyHashes: string[]; routes: string[] } {
		this.prune(at);
		return { keyHashes: Array.from(this.triedKeys.keys()), routes: Array.from(this.triedRoutes.keys()) };
	}

	getActiveSelection(): { provider: string | null; model: string | null; keyIndex: number } {
		return { provider: this.activeProvider, model: this.activeModel, keyIndex: this.activeKeyIndex };
	}

	getActiveKey(provider: string, at = this.now()): string | undefined {
		this.prune(at);
		const entry = this.providers.find((p) => p.id === provider && p.enabled !== false);
		if (!entry) return undefined;
		const keys = parseProviderKeys(entry.apiKey);
		if (keys.length === 0) return undefined;
		const preferred = this.activeProvider === provider ? this.activeKeyIndex : 0;
		if (keys[preferred] && !this.isKeyTried(provider, keys[preferred], at)) return keys[preferred];
		return keys.find((k) => !this.isKeyTried(provider, k, at)) ?? keys[0];
	}

	private rotationAllowed(now: number): { allowed: boolean; reason?: KeyRotationReason } {
		this.prune(now);
		if (this.rotationTimes.length >= this.maxRotationsPerHour) {
			this.log(
				`[key-pool] rotation cap (${this.maxRotationsPerHour}/h) hit — pool likely fully dead; pausing rotations this hour`,
			);
			return { allowed: false, reason: "storm_lock" };
		}
		if (this.lastRotationAt > 0 && now - this.lastRotationAt < this.cooldownMs) {
			this.log(
				`[key-pool] rotation cooldown (${Math.round(this.cooldownMs / 1000)}s) — keeping current key; transient/backoff should handle retries`,
			);
			return { allowed: false, reason: "cooldown" };
		}
		return { allowed: true };
	}

	private findSameProviderNext(provider: string, keys: string[], attempted: string[], now: number): { index: number; key: string } | null {
		for (let i = 0; i < keys.length; i += 1) {
			const key = keys[i];
			if (key === attempted[0] || this.isKeyTried(provider, key, now)) continue;
			return { index: i, key };
		}
		return null;
	}

	private findCrossProviderCandidate(
		from: KeyPoolProvider,
		model: string | undefined,
		family: ModelFamily,
		now: number,
	): { entry: KeyPoolProvider; key: string; keyIndex: number; model: string } | null {
		if (!family || family === "unknown") return null;
		for (const candidate of this.providers) {
			if (candidate.id === from.id || candidate.enabled === false) continue;
			const models = providerModels(candidate);
			// The selected model itself must belong to the same family; do not route a model ID
			// to a provider that cannot serve that family (even if it serves other families).
			const matchedModel =
				(model ? models.find((m) => m.id === model) : undefined) ??
				models.find((m) => detectModelFamily(m.id) === family);
			if (!matchedModel) continue;
			if (this.isRouteBlacklisted(candidate.id, matchedModel.id, now)) continue;
			const keys = parseProviderKeys(candidate.apiKey);
			let chosenIndex = -1;
			let chosenKey = "";
			for (let i = 0; i < keys.length; i += 1) {
				if (!this.isKeyTried(candidate.id, keys[i], now)) {
					chosenIndex = i;
					chosenKey = keys[i];
					break;
				}
			}
			if (chosenIndex < 0) continue;
			return { entry: candidate, key: chosenKey, keyIndex: chosenIndex, model: matchedModel.id };
		}
		return null;
	}

	handleFailure(input: {
		provider: string;
		model?: string | null;
		error: unknown;
	}): KeyPoolFailureResult {
		const now = this.now();
		this.prune(now);
		const classification = classifyProviderFailure(input.error);
		const base = {
			fromProvider: input.provider,
			fromModel: input.model ?? null,
			classification,
		};
		if (classification.category !== "billing_quota" && classification.category !== "auth") {
			return { ...base, rotated: false, reason: "transient" };
		}
		// The stream boundary and the session/worker recovery catch both observe the same failure.
		// Return the rotation already performed for that exact failure instead of marking the newly
		// selected key as failed or tripping the cooldown on a duplicate observation.
		if (
			this.lastRotation &&
			now - this.lastRotation.at <= 5_000 &&
			this.lastRotation.provider === input.provider &&
			this.lastRotation.model === (input.model ?? null) &&
			this.lastRotation.category === classification.category
		) {
			return { ...this.lastRotation.result, deduplicated: true };
		}
		const entry = this.providers.find((p) => p.id === input.provider);
		if (!entry) return { ...base, rotated: false, reason: "not_applicable" };
		const keys = parseProviderKeys(entry.apiKey);
		if (keys.length === 0) return { ...base, rotated: false, reason: "exhausted" };
		const currentIndex =
			this.activeProvider === input.provider && this.activeKeyIndex < keys.length ? this.activeKeyIndex : 0;
		const currentKey = keys[currentIndex];
		this.triedKeys.set(`${input.provider}:${keyFingerprint(currentKey)}`, now + this.triedTtlMs);
		const allTriedNow = keys.every((k) => this.isKeyTried(input.provider, k, now));
		if (allTriedNow) {
			this.triedRoutes.set(this.routeKey(input.provider, input.model), now + this.triedTtlMs);
		}
		this.log(
			`[key-pool] permanent failure (${classification.category}) on ${input.provider}/${input.model ?? "-"}; keyIndex=${currentIndex}; key marked failed for 1h`,
		);
		const routeBlocked = this.isRouteBlacklisted(input.provider, input.model, now);
		const sameProvider = !routeBlocked
			? this.findSameProviderNext(input.provider, keys, [currentKey], now)
			: null;
		const family =
			detectModelFamily(input.model) !== "unknown"
				? detectModelFamily(input.model)
				: providerFamily(entry);
		let targetProvider = input.provider;
		let targetModel = input.model ?? null;
		let targetKeyIndex = currentIndex;
		let targetKey = "";
		if (sameProvider) {
			targetKeyIndex = sameProvider.index;
			targetKey = sameProvider.key;
		} else {
			const cross = this.findCrossProviderCandidate(entry, input.model ?? undefined, family, now);
			if (!cross) {
				this.log(`[key-pool] no healthy key/route left in family=${family} for ${input.provider}; rotation paused`);
				return { ...base, rotated: false, reason: "exhausted", family };
			}
			targetProvider = cross.entry.id;
			targetModel = cross.model;
			targetKeyIndex = cross.keyIndex;
			targetKey = cross.key;
		}
		const guard = this.rotationAllowed(now);
		if (!guard.allowed) {
			return { ...base, rotated: false, reason: guard.reason ?? "cooldown", family };
		}
		this.activeProvider = targetProvider;
		this.activeKeyIndex = targetKeyIndex;
		this.activeModel = targetModel;
		this.lastRotationAt = now;
		this.rotationTimes.push(now);
		const event: KeyPoolRotationEvent = {
			type: "provider_rotation",
			reason: classification.category,
			fromProvider: input.provider,
			toProvider: targetProvider,
			fromModel: input.model ?? null,
			toModel: targetModel,
			keyIndex: targetKeyIndex,
			family,
			at: now,
		};
		const sameProviderRotation = targetProvider === input.provider;
		this.log(
			sameProviderRotation
				? `[key-pool] rotated ${input.provider} keyIndex ${currentIndex} -> ${targetKeyIndex} (model ${targetModel ?? "-"})`
				: `[key-pool] rotated ${input.provider} -> ${targetProvider} (family=${family}, model=${targetModel}, keyIndex=${targetKeyIndex})`,
		);
		this.onEvent?.(event);
		const result: KeyPoolFailureResult = {
			...base,
			rotated: true,
			reason: "key_failure",
			toProvider: targetProvider,
			toModel: targetModel,
			keyIndex: targetKeyIndex,
			family,
			event,
		};
		this.lastRotation = {
			provider: input.provider,
			model: input.model ?? null,
			category: classification.category,
			at: now,
			result,
		};
		return result;
	}

	reset(): void {
		this.triedKeys.clear();
		this.triedRoutes.clear();
		this.rotationTimes = [];
		this.lastRotationAt = 0;
		this.activeProvider = null;
		this.activeModel = null;
		this.activeKeyIndex = 0;
		this.lastRotation = null;
		this.logs = [];
	}
}

export function createKeyPoolWatchdog(options?: KeyPoolWatchdogOptions): KeyPoolWatchdog {
	return new KeyPoolWatchdog(options);
}
