import { ignoreExpectedError } from "./ignore-expected-error.js";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Api, Model } from "@mariozechner/pi-ai";
import type { AuthStorage, ModelRegistry } from "@mariozechner/pi-coding-agent";
import { DATA_DIR, PI_AGENT_DIR } from "./config.js";
import {
	deleteEnabledModelRow,
	deleteProviderConfig,
	getAppSetting,
	getEnabledModelRow,
	getProviderConfigById,
	listEnabledModelRows,
	listProviderConfigs,
	setAppSetting,
	setModelEnabledRow,
	upsertEnabledModel,
	upsertProviderConfig,
} from "./db.js";
import {
	appendProviderApiPath,
	buildProviderRequestHeaders,
	type CatalogModelDef,
	DEFAULT_PROVIDER_MODELS,
	findPreset,
	isMaskedSecretValue,
	isZhipuCompatProvider,
	maskApiKey,
	normalizeCustomHeaders,
	normalizeProviderBaseUrlForApi,
	normalizeRemoteModels,
	parseHeadersJson,
	type ProbeProviderResult,
	probeProvider,
	PROVIDER_PRESETS,
	type ProviderAuthType,
	type ProviderGroup,
	sanitizeApiKey,
} from "./provider-catalog.js";
import type { ModelSummary } from "./types-runtime.js";
import {
	type KeyPoolFailureResult,
	type KeyPoolProvider,
	KeyPoolWatchdog,
	createKeyPoolWatchdog,
	parseProviderKeys,
} from "./runtime/key-pool-watchdog.js";

export type { ProviderAuthType, ProviderGroup, ProbeProviderResult };
export type { ProbeDiagnosisCode } from "./provider-catalog.js";

export function buildKeyPoolProviderEntries(): KeyPoolProvider[] {
	const configs = listProviderConfigs();
	const models = listEnabledModelRows(false);
	return configs.map((cfg) => ({
		id: cfg.id,
		displayName: cfg.display_name,
		baseUrl: cfg.base_url,
		apiKey: cfg.api_key,
		enabled: true,
		models: models
			.filter((m) => m.provider === cfg.id)
			.map((m) => ({ id: m.model_id, enabled: Boolean(m.enabled) })),
	}));
}

let sharedKeyPoolWatchdog: KeyPoolWatchdog | null = null;

export function getSharedKeyPoolWatchdog(): KeyPoolWatchdog {
	if (!sharedKeyPoolWatchdog) {
		sharedKeyPoolWatchdog = createKeyPoolWatchdog({
			providers: buildKeyPoolProviderEntries,
			logger: (line) => {
				// Watchdog logs are already sanitized (provider/model/keyIndex only; never key material).
				try {
					console.warn(line);
				} catch (err) {
					ignoreExpectedError("provider-manager: watchdog logger failed", err);
				}
			},
		});
	}
	return sharedKeyPoolWatchdog;
}

export type UserTheme = "dark" | "light";
export type UserLayoutMode = "chat" | "split" | "canvas" | "browser";

export interface UserPreferences {
	theme: UserTheme;
	defaultLayoutMode: UserLayoutMode;
	defaultModel: string;
	pinnedModels: string[];
	compactThresholdPct: number;
	webSearchEnabled: boolean;
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
	theme: "dark",
	defaultLayoutMode: "chat",
	defaultModel: "",
	pinnedModels: [],
	compactThresholdPct: 82,
	webSearchEnabled: true,
};

const USER_PREFERENCES_SETTING_KEY = "user_preferences";

function normalizeUserPreferences(raw: unknown): UserPreferences {
	const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const theme: UserTheme = rec.theme === "light" ? "light" : "dark";
	const layout = rec.defaultLayoutMode;
	const defaultLayoutMode: UserLayoutMode =
		layout === "split" || layout === "canvas" || layout === "browser" || layout === "chat" ? layout : "chat";
	const defaultModel = typeof rec.defaultModel === "string" ? rec.defaultModel.trim() : "";
	const pinnedModels = Array.isArray(rec.pinnedModels)
		? [...new Set(rec.pinnedModels.map((v) => String(v ?? "").trim()).filter(Boolean))]
		: [];
	const rawThreshold = typeof rec.compactThresholdPct === "number" ? rec.compactThresholdPct : Number(rec.compactThresholdPct);
	const compactThresholdPct = Number.isFinite(rawThreshold) && rawThreshold > 0
		? Math.min(99, Math.max(1, Math.round(rawThreshold)))
		: DEFAULT_USER_PREFERENCES.compactThresholdPct;
	const webSearchEnabled =
		typeof rec.webSearchEnabled === "boolean"
			? rec.webSearchEnabled
			: DEFAULT_USER_PREFERENCES.webSearchEnabled;
	return { theme, defaultLayoutMode, defaultModel, pinnedModels, compactThresholdPct, webSearchEnabled };
}

export function getUserPreferences(): UserPreferences {
	let stored: unknown;
	try {
		stored = getAppSetting<Partial<UserPreferences>>(USER_PREFERENCES_SETTING_KEY);
	} catch {
		stored = undefined;
	}
	return normalizeUserPreferences(stored);
}

export function updateUserPreferences(patch: Partial<UserPreferences>): UserPreferences {
	const current = getUserPreferences();
	const merged = normalizeUserPreferences({
		...current,
		...(patch && typeof patch === "object" ? patch : {}),
	});
	setAppSetting(USER_PREFERENCES_SETTING_KEY, merged);
	return merged;
}

export interface ProviderModelView {
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	vision: boolean;
	contextWindow: number;
	maxTokens: number;
	enabled: boolean;
	inCatalog: boolean;
	source: "enabled" | "discovered" | "default" | "registry";
}

export interface ProviderProbeStatus {
	ok: boolean;
	status?: number;
	latencyMs?: number;
	error?: string;
	diagnosisCode?: string;
	actionableHint?: string;
	testedAt: number;
}

export interface ProviderSummaryView {
	id: string;
	displayName: string;
	group: ProviderGroup;
	authType: ProviderAuthType;
	baseUrl: string;
	api: string;
	hasKey: boolean;
	maskedKey: string;
	headers: Record<string, string>;
	isConfigured: boolean;
	isCustom: boolean;
	hint?: string;
	discoveredAt: number | null;
	probeStatus: ProviderProbeStatus | null;
	models: ProviderModelView[];
}

export interface FetchModelsResult {
	ok: boolean;
	source: "remote" | "catalog" | "error";
	fetchedAt?: number;
	note?: string;
	error?: string;
	models: CatalogModelDef[];
}

interface PiModelsJsonModel {
	id: string;
	name?: string;
	reasoning?: boolean;
	input?: ("text" | "image")[];
	contextWindow?: number;
	maxTokens?: number;
	cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

interface PiModelsJsonProvider {
	baseUrl?: string;
	api?: string;
	apiKey?: string;
	headers?: Record<string, string>;
	models?: PiModelsJsonModel[];
}

export function inferVisionSupport(modelId: string, provider: string): ("text" | "image")[] {
	const id = modelId.toLowerCase();
	const p = provider.toLowerCase();
	if (
		id.includes("gpt-4o") ||
		id.includes("gpt-4.1") ||
		id.includes("gpt-5") ||
		id.includes("gpt-6") ||
		id.includes("o3") ||
		id.includes("o4") ||
		id.includes("claude-3") ||
		id.includes("claude-4") ||
		id.includes("claude-5") ||
		id.includes("claude-sonnet-4") ||
		id.includes("claude-opus-4") ||
		id.includes("claude-haiku-5") ||
		id.includes("deepseek-v4") ||
		id.includes("grok-4") ||
		id.includes("gemini") ||
		id.includes("vl") ||
		id.includes("vision") ||
		id.includes("omni") ||
		id.includes("glm-4v") ||
		id.includes("glm-4.6v") ||
		id.includes("kimi-k2.5") ||
		id.includes("kimi-k3") ||
		id.includes("qwen3.5") ||
		id.includes("qwen3.6") ||
		id.includes("doubao-seed") ||
		p === "google" ||
		p === "anthropic"
	) {
		return ["text", "image"];
	}
	return ["text"];
}

/**
 * Infer a generous max output token budget instead of hard-capping everything at 8192.
 * Reasoning-class models get 65536; general modern models get 32768.
 */
export function inferMaxTokens(modelId: string, reasoning = false): number {
	const id = String(modelId || "").toLowerCase();
	const isReasoningFamily =
		Boolean(reasoning) ||
		id.includes("deepseek-reasoner") ||
		/(?:^|[/_:.-])r1(?:$|[/_:.-])/.test(id) ||
		/\bo[34](?:$|[-_.:/])/.test(id) ||
		id.includes("claude-4") ||
		/claude-(?:opus|sonnet|haiku)-?4/.test(id) ||
		id.includes("gemini-2.5") ||
		id.includes("gemini-3");
	return isReasoningFamily ? 65_536 : 32_768;
}

/**
 * Resolve effective maxTokens with support for `0` (= follow provider default / auto infer).
 * Returns the first positive configured number, otherwise auto-infers by model family.
 */
function resolveModelMaxTokens(
	modelId: string,
	reasoning: boolean,
	...candidates: Array<number | null | undefined>
): number {
	for (const candidate of candidates) {
		if (candidate === 0) return inferMaxTokens(modelId, reasoning);
		if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) return candidate;
	}
	return inferMaxTokens(modelId, reasoning);
}

export interface QuickSetupProviderInput {
	displayName?: string;
	baseUrl?: string;
	api?: string;
	apiKey?: string;
	headers?: Record<string, string>;
	autoEnableCount?: number;
}

interface ModelsCacheEntry {
	fetchedAt: number;
	models: CatalogModelDef[];
}

const MODELS_CACHE_FILE = path.join(DATA_DIR, "models-cache.json");
const PROVIDER_PROBE_STATUS_KEY = "provider_probe_status";

function readProbeStatusMap(): Record<string, ProviderProbeStatus> {
	try {
		const raw = getAppSetting<Record<string, ProviderProbeStatus>>(PROVIDER_PROBE_STATUS_KEY);
		return raw && typeof raw === "object" ? raw : {};
	} catch {
		return {};
	}
}

function writeProbeStatus(providerId: string, status: ProviderProbeStatus | null): void {
	const id = providerId.trim();
	if (!id) return;
	try {
		const map = { ...readProbeStatusMap() };
		if (!status) {
			delete map[id];
		} else {
			map[id] = status;
		}
		setAppSetting(PROVIDER_PROBE_STATUS_KEY, map);
	} catch (err) {
		console.warn("[provider-manager] failed to persist provider probe status", err instanceof Error ? err.message : String(err));
	}
}

function readPiModelsJson(): Record<string, PiModelsJsonProvider> {
	const filePath = path.join(PI_AGENT_DIR, "models.json");
	if (!fs.existsSync(filePath)) return {};
	try {
		const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as { providers?: Record<string, PiModelsJsonProvider> };
		return raw.providers || {};
	} catch {
		return {};
	}
}

function readModelsCache(): Record<string, ModelsCacheEntry> {
	if (!fs.existsSync(MODELS_CACHE_FILE)) return {};
	try {
		const raw = JSON.parse(fs.readFileSync(MODELS_CACHE_FILE, "utf8")) as Record<string, ModelsCacheEntry>;
		return raw && typeof raw === "object" ? raw : {};
	} catch {
		return {};
	}
}

function writeModelsCacheEntry(providerId: string, models: CatalogModelDef[]): number {
	const cache = readModelsCache();
	const fetchedAt = Date.now();
	cache[providerId] = { fetchedAt, models };
	try {
		fs.mkdirSync(path.dirname(MODELS_CACHE_FILE), { recursive: true });
		fs.writeFileSync(MODELS_CACHE_FILE, JSON.stringify(cache, null, 2), "utf8");
	} catch (err) {
		console.warn("[provider-manager] failed to write models cache", err instanceof Error ? err.message : String(err));
	}
	return fetchedAt;
}

export class ProviderManager {
	private seeded = false;

	ensureSeededFromPiConfig(modelRegistry: ModelRegistry): void {
		if (this.seeded) return;
		this.seeded = true;

		const existingModels = listEnabledModelRows(false);
		if (existingModels.length > 0) return;

		// Read .pi-agent/models.json read-only and seed its explicit configured models into enabled_models
		const piProviders = readPiModelsJson();
		for (const [providerId, cfg] of Object.entries(piProviders)) {
			for (const m of cfg.models || []) {
				upsertEnabledModel({
					provider: providerId,
					model_id: m.id,
					display_name: m.name || m.id,
					reasoning: Boolean(m.reasoning),
					vision: Array.isArray(m.input) ? m.input.includes("image") : false,
					context_window: m.contextWindow ?? 128_000,
					max_tokens: m.maxTokens ?? inferMaxTokens(m.id, Boolean(m.reasoning)),
					enabled: true,
				});
			}
		}

		// Fallback if models.json had nothing: seed any models with configured auth up to 6
		if (listEnabledModelRows(false).length === 0) {
			const withAuth = modelRegistry.getAvailable().slice(0, 6);
			for (const m of withAuth) {
				upsertEnabledModel({
					provider: m.provider,
					model_id: m.id,
					display_name: m.name || m.id,
					reasoning: Boolean(m.reasoning),
					vision: Array.isArray(m.input) ? m.input.includes("image") : false,
					context_window: m.contextWindow ?? 128_000,
					max_tokens: m.maxTokens ?? inferMaxTokens(m.id, Boolean(m.reasoning)),
					enabled: true,
				});
			}
		}
	}

	private resolveCompatForProvider(provider: string, baseUrl: string, api: string): Model<Api>["compat"] | undefined {
		if (isZhipuCompatProvider(provider, baseUrl, api)) {
			return { thinkingFormat: "zai" } as Model<Api>["compat"];
		}
		if ((provider === "dashscope" || provider === "dashscope-coding") && api === "openai-completions") {
			return { thinkingFormat: "qwen" } as Model<Api>["compat"];
		}
		return undefined;
	}

	private resolveCatalogDefault(provider: string, modelId: string): CatalogModelDef | undefined {
		const list = DEFAULT_PROVIDER_MODELS[provider] || DEFAULT_PROVIDER_MODELS[provider === "google" ? "gemini" : ""] || [];
		return list.find((m) => m.id === modelId);
	}

	async resolveCredentials(
		id: string,
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
	): Promise<{ apiKey: string; baseUrl: string; api: string; headers: Record<string, string>; authType: ProviderAuthType }> {
		const dbCfg = getProviderConfigById(id);
		const piCfg = readPiModelsJson()[id];
		const preset = findPreset(id);
		const regModels = modelRegistry.getAll().filter((m) => m.provider === id);

		const api = dbCfg?.api || piCfg?.api || preset?.api || regModels[0]?.api || "openai-completions";
		const rawBaseUrl = dbCfg?.base_url || piCfg?.baseUrl || preset?.baseUrl || regModels[0]?.baseUrl || "";
		const baseUrl = normalizeProviderBaseUrlForApi({ provider: id, baseUrl: rawBaseUrl, api });

		let apiKey =
			getSharedKeyPoolWatchdog().getActiveKey(id) ||
			parseProviderKeys(dbCfg?.api_key || piCfg?.apiKey)[0] ||
			"";
		if (!apiKey) {
			try {
				apiKey = sanitizeApiKey((await authStorage.getApiKey(id)) || (await modelRegistry.getApiKeyForProvider(id)));
			} catch (err) {
				ignoreExpectedError("provider-manager: auth lookup unavailable", err);
			}
		}

		const headers: Record<string, string> = {
			...normalizeCustomHeaders(piCfg?.headers),
			...parseHeadersJson(dbCfg?.headers_json),
		};
		if (
			(id === "opencode-go" || id === "opencode" || baseUrl.toLowerCase().includes("opencode.ai")) &&
			!Object.keys(headers).some((k) => k.toLowerCase() === "x-opencode-session")
		) {
			headers["x-opencode-session"] = "secdeck-opencode-session";
		}

		return {
			apiKey,
			baseUrl,
			api,
			headers,
			authType: preset?.authType || "api-key",
		};
	}

	async getRawApiKey(id: string, authStorage: AuthStorage, modelRegistry: ModelRegistry): Promise<string> {
		const resolved = await this.resolveCredentials(id, authStorage, modelRegistry);
		return resolved.apiKey;
	}

	applyToRegistry(authStorage: AuthStorage, modelRegistry: ModelRegistry): void {
		this.ensureSeededFromPiConfig(modelRegistry);
		modelRegistry.refresh();
		getSharedKeyPoolWatchdog().syncProviders(buildKeyPoolProviderEntries());

		const piProviders = readPiModelsJson();
		const configs = listProviderConfigs();
		const dbModels = listEnabledModelRows(false);

		for (const cfg of configs) {
			const piCfg = piProviders[cfg.id];
			const preset = findPreset(cfg.id);
			const effectiveApi = cfg.api || piCfg?.api || preset?.api || "openai-completions";
			const effectiveBaseUrl = normalizeProviderBaseUrlForApi({
				provider: cfg.id,
				baseUrl: cfg.base_url || piCfg?.baseUrl || preset?.baseUrl || "",
				api: effectiveApi,
			});
			const activePoolKey = getSharedKeyPoolWatchdog().getActiveKey(cfg.id);
			const effectiveKey =
				activePoolKey ||
				parseProviderKeys(cfg.api_key)[0] ||
				sanitizeApiKey(cfg.api_key) ||
				sanitizeApiKey(piCfg?.apiKey) ||
				(preset?.authType === "none" ? "ollama-local" : "");
			if (effectiveKey) {
				authStorage.setRuntimeApiKey(cfg.id, effectiveKey);
			}

			const headers: Record<string, string> = {
				...normalizeCustomHeaders(piCfg?.headers),
				...parseHeadersJson(cfg.headers_json),
			};
			if (
				(cfg.id === "opencode-go" || cfg.id === "opencode" || effectiveBaseUrl.toLowerCase().includes("opencode.ai")) &&
				!Object.keys(headers).some((k) => k.toLowerCase() === "x-opencode-session")
			) {
				headers["x-opencode-session"] = "secdeck-opencode-session";
			}
			const existingForProvider = modelRegistry.getAll().filter((m) => m.provider === cfg.id);
			const customForProvider = dbModels.filter((m) => m.provider === cfg.id);
			const piModelsMap = new Map((piCfg?.models || []).map((m) => [m.id, m]));

			const mergedMap = new Map<string, {
				id: string;
				name: string;
				reasoning: boolean;
				input: ("text" | "image")[];
				cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
				contextWindow: number;
				maxTokens: number;
			}>();

			for (const em of existingForProvider) {
				mergedMap.set(em.id, {
					id: em.id,
					name: em.name || em.id,
					reasoning: Boolean(em.reasoning),
					input:
						Array.isArray(em.input) && em.input.length > 0
							? em.input
							: inferVisionSupport(em.id, cfg.id),
					cost: em.cost || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: em.contextWindow ?? 128_000,
					maxTokens: resolveModelMaxTokens(em.id, Boolean(em.reasoning), em.maxTokens),
				});
			}

			for (const cm of customForProvider) {
				const prev = mergedMap.get(cm.model_id);
				const piModel = piModelsMap.get(cm.model_id);
				const def = this.resolveCatalogDefault(cfg.id, cm.model_id);
				const reasoning = Boolean(cm.reasoning ?? piModel?.reasoning);
				const inferredVision = inferVisionSupport(cm.model_id, cfg.id).includes("image");
				const vision =
					Boolean(cm.vision) ||
					Boolean(def?.vision) ||
					Boolean(prev?.input.includes("image")) ||
					Boolean(piModel?.input?.includes("image")) ||
					inferredVision;
				const input: ("text" | "image")[] = vision ? ["text", "image"] : ["text"];
				mergedMap.set(cm.model_id, {
					id: cm.model_id,
					name: cm.display_name || prev?.name || piModel?.name || def?.name || cm.model_id,
					reasoning,
					input,
					cost: prev?.cost ?? piModel?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: cm.context_window || prev?.contextWindow || piModel?.contextWindow || def?.contextWindow || 128_000,
					maxTokens: resolveModelMaxTokens(
						cm.model_id,
						reasoning,
						cm.max_tokens,
						prev?.maxTokens,
						piModel?.maxTokens,
						def?.maxTokens,
					),
				});
			}

			const compat = this.resolveCompatForProvider(cfg.id, effectiveBaseUrl, effectiveApi);
			const modelsList = Array.from(mergedMap.values()).map((m) => ({
				...m,
				...(compat ? { compat } : {}),
			}));

			modelRegistry.registerProvider(cfg.id, {
				name: cfg.display_name || preset?.displayName || cfg.id,
				baseUrl: effectiveBaseUrl,
				apiKey: effectiveKey || undefined,
				api: effectiveApi as Api,
				...(Object.keys(headers).length > 0 ? { headers } : {}),
				...(modelsList.length > 0 ? { models: modelsList } : {}),
			});
		}
	}

	getProvidersSummary(modelRegistry: ModelRegistry): ProviderSummaryView[] {
		this.ensureSeededFromPiConfig(modelRegistry);
		const piProviders = readPiModelsJson();
		const dbConfigs = new Map(listProviderConfigs().map((c) => [c.id, c]));
		const enabledMap = new Map(listEnabledModelRows(false).map((r) => [`${r.provider}::${r.model_id}`, r]));
		const allRegistryModels = modelRegistry.getAll();
		const cache = readModelsCache();

		const orderedIds: string[] = [];
		const pushId = (id: string) => {
			if (id && !orderedIds.includes(id)) orderedIds.push(id);
		};

		// Place configured custom relays (e.g. helunox / user relays) at the very top so they are
		// immediately visible in Settings -> Providers ahead of unconfigured built-in presets.
		const dbList = Array.from(dbConfigs.values()).sort((a, b) => {
			const customDiff = (b.is_custom ? 1 : 0) - (a.is_custom ? 1 : 0);
			if (customDiff !== 0) return customDiff;
			return (b.updated_at || 0) - (a.updated_at || 0);
		});
		for (const cfg of dbList) pushId(cfg.id);
		for (const preset of PROVIDER_PRESETS) pushId(preset.id);
		for (const id of Object.keys(piProviders)) pushId(id);

		return orderedIds.map((id) => {
			const dbCfg = dbConfigs.get(id);
			const piCfg = piProviders[id];
			const preset = findPreset(id);
			const regModels = allRegistryModels.filter((m) => m.provider === id);
			const cacheEntry = cache[id];
			const defaultDefs = DEFAULT_PROVIDER_MODELS[id] || (id === "google" ? DEFAULT_PROVIDER_MODELS.gemini : []) || [];

			const dbKey = sanitizeApiKey(dbCfg?.api_key);
			const piKey = sanitizeApiKey(piCfg?.apiKey);
			const rawKey = dbKey || piKey;
			const hasRegistryAuth = regModels.some((m) => modelRegistry.hasConfiguredAuth(m));
			const hasKey = Boolean(rawKey) || hasRegistryAuth || (preset?.authType === "none" && Boolean(dbCfg));
			const isConfigured = Boolean(dbCfg || piCfg || hasRegistryAuth);

			const modelMap = new Map<string, ProviderModelView>();

			// 1. Registry models (Pi built-in + currently registered)
			for (const rm of regModels) {
				const dbRow = enabledMap.get(`${id}::${rm.id}`);
				const def = defaultDefs.find((d) => d.id === rm.id);
				const reasoning = dbRow ? Boolean(dbRow.reasoning) : Boolean(rm.reasoning || def?.reasoning);
				modelMap.set(rm.id, {
					provider: id,
					id: rm.id,
					name: dbRow?.display_name || rm.name || def?.name || rm.id,
					reasoning,
					vision: dbRow
						? Boolean(dbRow.vision)
						: Array.isArray(rm.input)
							? rm.input.includes("image")
							: Boolean(def?.vision),
					contextWindow: dbRow?.context_window ?? rm.contextWindow ?? def?.contextWindow ?? 128_000,
					maxTokens: resolveModelMaxTokens(rm.id, reasoning, dbRow?.max_tokens, rm.maxTokens, def?.maxTokens),
					enabled: dbRow ? Boolean(dbRow.enabled) : false,
					inCatalog: true,
					source: dbRow ? "enabled" : "registry",
				});
			}

			// 2. Discovered remote models cache
			for (const dm of cacheEntry?.models || []) {
				const dbRow = enabledMap.get(`${id}::${dm.id}`);
				if (modelMap.has(dm.id)) {
					const existing = modelMap.get(dm.id)!;
					if (!existing.inCatalog) existing.inCatalog = true;
					continue;
				}
				const reasoning = dbRow ? Boolean(dbRow.reasoning) : Boolean(dm.reasoning);
				modelMap.set(dm.id, {
					provider: id,
					id: dm.id,
					name: dbRow?.display_name || dm.name || dm.id,
					reasoning,
					vision: dbRow ? Boolean(dbRow.vision) : Boolean(dm.vision),
					contextWindow: dbRow?.context_window ?? dm.contextWindow ?? 128_000,
					maxTokens: resolveModelMaxTokens(dm.id, reasoning, dbRow?.max_tokens, dm.maxTokens),
					enabled: dbRow ? Boolean(dbRow.enabled) : false,
					inCatalog: true,
					source: dbRow ? "enabled" : "discovered",
				});
			}

			// 3. Curated 2026 default catalog models
			for (const def of defaultDefs) {
				if (modelMap.has(def.id)) continue;
				const dbRow = enabledMap.get(`${id}::${def.id}`);
				const reasoning = dbRow ? Boolean(dbRow.reasoning) : Boolean(def.reasoning);
				modelMap.set(def.id, {
					provider: id,
					id: def.id,
					name: dbRow?.display_name || def.name || def.id,
					reasoning,
					vision: dbRow ? Boolean(dbRow.vision) : Boolean(def.vision),
					contextWindow: dbRow?.context_window ?? def.contextWindow ?? 128_000,
					maxTokens: resolveModelMaxTokens(def.id, reasoning, dbRow?.max_tokens, def.maxTokens),
					enabled: dbRow ? Boolean(dbRow.enabled) : false,
					inCatalog: true,
					source: dbRow ? "enabled" : "default",
				});
			}

			// 4. Explicit custom models stored in enabled_models
			for (const row of enabledMap.values()) {
				if (row.provider !== id || modelMap.has(row.model_id)) continue;
				const reasoning = Boolean(row.reasoning);
				modelMap.set(row.model_id, {
					provider: id,
					id: row.model_id,
					name: row.display_name || row.model_id,
					reasoning,
					vision: Boolean(row.vision),
					contextWindow: row.context_window || 128_000,
					maxTokens: resolveModelMaxTokens(row.model_id, reasoning, row.max_tokens),
					enabled: Boolean(row.enabled),
					inCatalog: false,
					source: "enabled",
				});
			}

			const headers = {
				...normalizeCustomHeaders(piCfg?.headers),
				...parseHeadersJson(dbCfg?.headers_json),
			};

			const group: ProviderGroup = preset
				? preset.group
				: dbCfg?.is_custom
					? "custom"
					: "api";

			const effectiveApi = dbCfg?.api || piCfg?.api || preset?.api || regModels[0]?.api || "openai-completions";
			const effectiveBaseUrl = dbCfg?.base_url || piCfg?.baseUrl || preset?.baseUrl || regModels[0]?.baseUrl || "";

			const probeStatusMap = readProbeStatusMap();
			return {
				id,
				displayName: dbCfg?.display_name || preset?.displayName || id,
				group,
				authType: preset?.authType || "api-key",
				baseUrl: effectiveBaseUrl,
				api: effectiveApi,
				hasKey,
				maskedKey: maskApiKey(rawKey),
				headers,
				isConfigured,
				isCustom: Boolean(dbCfg?.is_custom ?? (!preset && Boolean(dbCfg || piCfg))),
				hint: preset?.hint,
				discoveredAt: cacheEntry?.fetchedAt ?? null,
				probeStatus: probeStatusMap[id] ?? null,
				models: Array.from(modelMap.values()),
			};
		});
	}

	listChatModels(modelRegistry: ModelRegistry): ModelSummary[] {
		this.ensureSeededFromPiConfig(modelRegistry);
		const enabledRows = listEnabledModelRows(true);
		const dbConfigs = new Set(listProviderConfigs().map((c) => c.id));
		return enabledRows.map((row) => {
			const reg = modelRegistry.find(row.provider, row.model_id);
			const preset = findPreset(row.provider);
			const hasAuth =
				(preset?.authType === "none" && dbConfigs.has(row.provider)) ||
				(reg ? modelRegistry.hasConfiguredAuth(reg) : dbConfigs.has(row.provider));
			return {
				provider: row.provider,
				id: row.model_id,
				name: row.display_name || reg?.name || row.model_id,
				reasoning: reg ? Boolean(reg.reasoning) : Boolean(row.reasoning),
				input:
					reg && Array.isArray(reg.input) && reg.input.length > 0
						? reg.input
						: row.vision
							? ["text", "image"]
							: inferVisionSupport(row.model_id, row.provider),
				contextWindow: reg?.contextWindow ?? row.context_window ?? 128_000,
				hasAuth,
			};
		});
	}

	upsertProvider(
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
		input: {
			id: string;
			displayName?: string;
			baseUrl: string;
			api: string;
			apiKey?: string;
			clearApiKey?: boolean;
			headers?: Record<string, string>;
			isCustom?: boolean;
			seedDefaultModels?: boolean;
		},
	) {
		const id = input.id.trim();
		const preset = findPreset(id);
		const existing = getProviderConfigById(id);
		const api = input.api.trim() || preset?.api || "openai-completions";
		const normalizedBaseUrl = normalizeProviderBaseUrlForApi({
			provider: id,
			baseUrl: input.baseUrl.trim() || preset?.baseUrl || "",
			api,
		});

		let nextApiKey: string | undefined;
		if (input.clearApiKey) {
			nextApiKey = "";
		} else if (input.apiKey !== undefined) {
			const cleaned = sanitizeApiKey(input.apiKey);
			if (cleaned && !isMaskedSecretValue(cleaned)) {
				nextApiKey = cleaned;
			}
		}

		const headersJson =
			input.headers !== undefined
				? JSON.stringify(normalizeCustomHeaders(input.headers))
				: existing?.headers_json;

		const row = upsertProviderConfig({
			id,
			display_name: (input.displayName || preset?.displayName || id).trim(),
			base_url: normalizedBaseUrl,
			api,
			api_key: nextApiKey,
			headers_json: headersJson,
			is_custom: input.isCustom !== undefined ? input.isCustom : !preset,
		});

		// Auto-seed top 3 curated models when configuring a preset for the first time
		const hasSavedModels = listEnabledModelRows(false).some((m) => m.provider === id);
		const shouldSeed = input.seedDefaultModels ?? !hasSavedModels;
		if (shouldSeed && !hasSavedModels) {
			const defaults = DEFAULT_PROVIDER_MODELS[id] || [];
			for (const def of defaults.slice(0, 3)) {
				upsertEnabledModel({
					provider: id,
					model_id: def.id,
					display_name: def.name || def.id,
					reasoning: Boolean(def.reasoning),
					vision: Boolean(def.vision),
					context_window: def.contextWindow ?? 128_000,
					max_tokens: def.maxTokens ?? inferMaxTokens(def.id, Boolean(def.reasoning)),
					enabled: true,
				});
			}
		}

		const keyOrEndpointChanged =
			Boolean(input.clearApiKey) ||
			nextApiKey !== undefined ||
			!existing ||
			existing.base_url !== normalizedBaseUrl ||
			existing.api !== api;
		if (keyOrEndpointChanged) {
			writeProbeStatus(id, null);
		}

		this.applyToRegistry(authStorage, modelRegistry);
		return row;
	}

	deleteProvider(authStorage: AuthStorage, modelRegistry: ModelRegistry, id: string): boolean {
		const ok = deleteProviderConfig(id);
		writeProbeStatus(id, null);
		modelRegistry.unregisterProvider(id);
		this.applyToRegistry(authStorage, modelRegistry);
		return ok;
	}

	/**
	 * Deterministic provider failure recovery entrypoint for runtime/agent-tree callers.
	 * Only permanent quota/auth failures rotate; transient 429/5xx never burn a key.
	 */
	handleRuntimeFailure(
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
		input: { provider: string; model?: string | null; error: unknown },
	): KeyPoolFailureResult {
		const watchdog = getSharedKeyPoolWatchdog();
		watchdog.syncProviders(buildKeyPoolProviderEntries());
		const result = watchdog.handleFailure(input);
		if (result.rotated) this.applyToRegistry(authStorage, modelRegistry);
		return result;
	}

	addModel(
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
		input: {
			provider: string;
			modelId: string;
			displayName?: string;
			reasoning?: boolean;
			vision?: boolean;
			contextWindow?: number;
			maxTokens?: number;
			enabled?: boolean;
		},
	) {
		const provider = input.provider.trim();
		const modelId = input.modelId.trim();
		const def = this.resolveCatalogDefault(provider, modelId);
		const reg = modelRegistry.find(provider, modelId);

		const reasoning = input.reasoning ?? (reg ? Boolean(reg.reasoning) : Boolean(def?.reasoning));
		const row = upsertEnabledModel({
			provider,
			model_id: modelId,
			display_name: (input.displayName || reg?.name || def?.name || modelId).trim(),
			reasoning,
			vision:
				input.vision ??
				(reg && Array.isArray(reg.input) ? reg.input.includes("image") : Boolean(def?.vision)),
			context_window: input.contextWindow || reg?.contextWindow || def?.contextWindow || 128_000,
			max_tokens:
				input.maxTokens !== undefined
					? input.maxTokens
					: resolveModelMaxTokens(modelId, reasoning, reg?.maxTokens, def?.maxTokens),
			enabled: input.enabled !== false,
		});
		this.applyToRegistry(authStorage, modelRegistry);
		return row;
	}

	updateModel(
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
		input: {
			provider: string;
			modelId: string;
			displayName?: string;
			reasoning?: boolean;
			vision?: boolean;
			contextWindow?: number;
			maxTokens?: number;
			enabled?: boolean;
		},
	) {
		const existing = getEnabledModelRow(input.provider, input.modelId);
		const def = this.resolveCatalogDefault(input.provider, input.modelId);
		const reg = modelRegistry.find(input.provider, input.modelId);

		const reasoning = input.reasoning ?? (existing ? Boolean(existing.reasoning) : Boolean(reg?.reasoning || def?.reasoning));
		const row = upsertEnabledModel({
			provider: input.provider,
			model_id: input.modelId,
			display_name: input.displayName?.trim() || existing?.display_name || reg?.name || def?.name || input.modelId,
			reasoning,
			vision: input.vision ?? (existing ? Boolean(existing.vision) : Boolean(def?.vision)),
			context_window: input.contextWindow || existing?.context_window || reg?.contextWindow || def?.contextWindow || 128_000,
			max_tokens:
				input.maxTokens !== undefined
					? input.maxTokens
					: existing?.max_tokens !== undefined
						? existing.max_tokens
						: resolveModelMaxTokens(input.modelId, reasoning, reg?.maxTokens, def?.maxTokens),
			enabled: input.enabled ?? (existing ? Boolean(existing.enabled) : false),
		});
		this.applyToRegistry(authStorage, modelRegistry);
		return row;
	}

	toggleModel(
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
		provider: string,
		modelId: string,
		enabled: boolean,
	) {
		const updated = setModelEnabledRow(provider, modelId, enabled);
		if (!updated) {
			const reg = modelRegistry.find(provider, modelId);
			const cached = readModelsCache()[provider]?.models.find((m) => m.id === modelId);
			const def = this.resolveCatalogDefault(provider, modelId);
			const reasoning = Boolean(reg?.reasoning ?? cached?.reasoning ?? def?.reasoning);
			upsertEnabledModel({
				provider,
				model_id: modelId,
				display_name: reg?.name || cached?.name || def?.name || modelId,
				reasoning,
				vision: Boolean((reg && Array.isArray(reg.input) && reg.input.includes("image")) || cached?.vision || def?.vision),
				context_window: reg?.contextWindow ?? cached?.contextWindow ?? def?.contextWindow ?? 128_000,
				max_tokens: resolveModelMaxTokens(modelId, reasoning, reg?.maxTokens, cached?.maxTokens, def?.maxTokens),
				enabled,
			});
		}
		this.applyToRegistry(authStorage, modelRegistry);
		return { provider, modelId, enabled };
	}

	removeModel(
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
		provider: string,
		modelId: string,
	): boolean {
		const ok = deleteEnabledModelRow(provider, modelId);
		this.applyToRegistry(authStorage, modelRegistry);
		return ok;
	}

	async testProviderConnection(
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
		input: {
			id?: string;
			baseUrl?: string;
			api?: string;
			apiKey?: string;
			headers?: Record<string, string>;
			modelId?: string;
		},
	): Promise<ProbeProviderResult> {
		const saved = input.id
			? await this.resolveCredentials(input.id, authStorage, modelRegistry)
			: { apiKey: "", baseUrl: "", api: "openai-completions", headers: {}, authType: "api-key" as ProviderAuthType };

		const bodyKey = sanitizeApiKey(input.apiKey);
		const apiKey = bodyKey && !isMaskedSecretValue(bodyKey) ? bodyKey : saved.apiKey;
		const api = (input.api || saved.api || "openai-completions").trim();
		const baseUrl = (input.baseUrl || saved.baseUrl || "").trim();
		const headers = input.headers !== undefined ? normalizeCustomHeaders(input.headers) : saved.headers;

		let modelId = input.modelId?.trim();
		if (!modelId && input.id) {
			const enabled = listEnabledModelRows(true).find((m) => m.provider === input.id);
			const def = (DEFAULT_PROVIDER_MODELS[input.id] || [])[0];
			modelId = enabled?.model_id || def?.id;
		}

		const result = await probeProvider({
			provider: input.id,
			baseUrl,
			api,
			apiKey,
			modelId,
			headers,
		});
		if (input.id?.trim()) {
			writeProbeStatus(input.id.trim(), {
				ok: result.ok,
				status: result.status,
				latencyMs: result.latencyMs,
				error: result.error,
				diagnosisCode: result.diagnosisCode,
				actionableHint: result.actionableHint,
				testedAt: Date.now(),
			});
		}
		return result;
	}

	async fetchRemoteModels(
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
		input: {
			id: string;
			baseUrl?: string;
			api?: string;
			apiKey?: string;
			headers?: Record<string, string>;
		},
	): Promise<FetchModelsResult> {
		const id = input.id.trim();
		const saved = await this.resolveCredentials(id, authStorage, modelRegistry);
		const bodyKey = sanitizeApiKey(input.apiKey);
		const apiKey = bodyKey && !isMaskedSecretValue(bodyKey) ? bodyKey : saved.apiKey;
		const api = (input.api || saved.api || "openai-completions").trim();
		const baseUrl = normalizeProviderBaseUrlForApi({
			provider: id,
			baseUrl: (input.baseUrl || saved.baseUrl || "").trim(),
			api,
		});
		const headers = input.headers !== undefined ? normalizeCustomHeaders(input.headers) : saved.headers;

		if (baseUrl) {
			try {
				const url =
					api === "anthropic-messages"
						? appendProviderApiPath(baseUrl, "/v1/models?limit=1000")
						: `${baseUrl.replace(/\/+$/, "")}/models`;
				const reqHeaders = buildProviderRequestHeaders({
					api,
					apiKey,
					headers,
					allowMissingApiKey: true,
				});
				const res = await fetch(url, {
					headers: reqHeaders,
					signal: AbortSignal.timeout(15_000),
				});

				if (res.status === 401 || res.status === 403) {
					return {
						ok: false,
						source: "error",
						error: `认证失败 (HTTP ${res.status})，请检查 API Key 或自定义请求头`,
						models: [],
					};
				}

				if (res.ok) {
					const payload = (await res.json()) as unknown;
					const models = normalizeRemoteModels(id, payload, api);
					if (models.length > 0) {
						const fetchedAt = writeModelsCacheEntry(id, models);
						return { ok: true, source: "remote", fetchedAt, models };
					}
				}
			} catch (err) {
				console.warn("[provider-manager] remote model fetch failed; falling back to registry/defaults", err instanceof Error ? err.message : String(err));
			}
		}

		// Fallback: Pi Registry + Hana 2026 default catalog
		const fallbackMap = new Map<string, CatalogModelDef>();
		for (const rm of modelRegistry.getAll().filter((m) => m.provider === id)) {
			fallbackMap.set(rm.id, {
				id: rm.id,
				name: rm.name || rm.id,
				contextWindow: rm.contextWindow ?? 128_000,
				maxTokens: resolveModelMaxTokens(rm.id, Boolean(rm.reasoning), rm.maxTokens),
				reasoning: Boolean(rm.reasoning),
				vision: Array.isArray(rm.input) ? rm.input.includes("image") : false,
			});
		}
		const catalogFallback =
			DEFAULT_PROVIDER_MODELS[id] ||
			(id === "google" ? DEFAULT_PROVIDER_MODELS.gemini : []) ||
			[];
		for (const def of catalogFallback) {
			if (!fallbackMap.has(def.id)) fallbackMap.set(def.id, { ...def });
		}
		const fallbackModels = Array.from(fallbackMap.values());
		if (fallbackModels.length > 0) {
			const fetchedAt = writeModelsCacheEntry(id, fallbackModels);
			return {
				ok: true,
				source: "catalog",
				fetchedAt,
				note: "远程端点未开放 /models 列表，已加载内置推荐模型目录",
				models: fallbackModels,
			};
		}

		return {
			ok: false,
			source: "error",
			error: "未能从远程获取模型且无内置目录，请手动添加模型 ID",
			models: [],
		};
	}

	/**
	 * One-step provider onboarding: save config -> probe connectivity -> fetch models
	 * (with curated catalog fallback) -> auto-enable recommended models -> refresh registry.
	 */
	async quickSetupProvider(
		id: string,
		input: QuickSetupProviderInput,
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
	): Promise<{
		ok: boolean;
		probe: ProbeProviderResult;
		fetchResult: FetchModelsResult;
		autoEnabledIds: string[];
		provider: ProviderSummaryView | null;
		models: ModelSummary[];
	}> {
		const cleanId = String(id || "").trim();
		if (!cleanId) throw new Error("Provider id is required");
		const existing = getProviderConfigById(cleanId);
		const preset = findPreset(cleanId);
		const baseUrl = (input.baseUrl ?? existing?.base_url ?? preset?.baseUrl ?? "").trim();
		const api = (input.api ?? existing?.api ?? preset?.api ?? "openai-completions").trim();

		this.upsertProvider(authStorage, modelRegistry, {
			id: cleanId,
			displayName: input.displayName ?? existing?.display_name ?? preset?.displayName,
			baseUrl,
			api,
			apiKey: input.apiKey,
			headers: input.headers,
			seedDefaultModels: false,
		});

		const probe = await this.testProviderConnection(authStorage, modelRegistry, { id: cleanId });
		let fetchResult = await this.fetchRemoteModels(authStorage, modelRegistry, { id: cleanId });
		const catalogModels =
			DEFAULT_PROVIDER_MODELS[cleanId] ||
			(cleanId === "google" ? DEFAULT_PROVIDER_MODELS.gemini : []) ||
			[];

		if ((!fetchResult.ok || fetchResult.models.length === 0) && catalogModels.length > 0) {
			const fallbackModels = catalogModels.map((m) => ({ ...m }));
			const fetchedAt = writeModelsCacheEntry(cleanId, fallbackModels);
			fetchResult = {
				ok: true,
				source: "catalog",
				fetchedAt,
				note: probe.ok
					? "远程模型列表不可用，已优雅回退至预设模型目录"
					: "已回退至预设模型目录（连通性探测未通过，请先修复上方提示中的配置）",
				models: fallbackModels,
			};
		}

		const autoEnabledIds: string[] = [];
		const enabledForProvider = listEnabledModelRows(true).filter((m) => m.provider === cleanId);
		if (enabledForProvider.length === 0) {
			const rawCount = input.autoEnableCount;
			const autoCount =
				typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount > 0
					? Math.floor(rawCount)
					: 4;
			const sourceModels = fetchResult.models.length > 0 ? fetchResult.models : catalogModels;
			for (const def of sourceModels.slice(0, autoCount)) {
				const reasoning = Boolean(def.reasoning);
				upsertEnabledModel({
					provider: cleanId,
					model_id: def.id,
					display_name: def.name || def.id,
					reasoning,
					vision: Boolean(def.vision),
					context_window: def.contextWindow ?? 128_000,
					max_tokens: def.maxTokens ?? inferMaxTokens(def.id, reasoning),
					enabled: true,
				});
				autoEnabledIds.push(def.id);
			}
		}

		try {
			authStorage.reload();
		} catch (err) {
			console.warn("[provider-manager] authStorage reload failed before re-applying runtime keys", err instanceof Error ? err.message : String(err));
		}
		this.applyToRegistry(authStorage, modelRegistry);
		modelRegistry.refresh();

		const provider = this.getProvidersSummary(modelRegistry).find((p) => p.id === cleanId) ?? null;
		const models = this.listChatModels(modelRegistry);
		return {
			ok: probe.ok,
			probe,
			fetchResult,
			autoEnabledIds,
			provider,
			models,
		};
	}
}
