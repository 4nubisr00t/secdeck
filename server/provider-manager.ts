import { ignoreExpectedError } from "./ignore-expected-error.js";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Api, Model } from "@mariozechner/pi-ai";
import type { AuthStorage, ModelRegistry } from "@mariozechner/pi-coding-agent";
import { PI_AGENT_DIR } from "./config.js";
import {
	DEFAULT_TREE_QUOTA_PRESETS,
	normalizeTreeQuotaPresets,
	type TreeQuotaPreset,
} from "./agent-tree/tree-quota.js";
import {
	deleteEnabledModelRow,
	deleteProviderConfig,
	getAppSetting,
	getEnabledModelRow,
	getProviderConfigById,
	listEnabledModelRows,
	listProviderConfigs,
	runInTransaction,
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
	isValidHttpUrl,
	isZhipuCompatProvider,
	maskApiKey,
	normalizeCustomHeaders,
	normalizeProviderBaseUrlForApi,
	normalizeRemoteModels,
	parseHeadersJson,
	type ProviderModelInput,
	type ProbeProviderResult,
	probeProvider,
	PROVIDER_PRESETS,
	type ProviderAuthType,
	type ProviderGroup,
	sanitizeApiKey,
	validateApiKeyInput,
	validateProviderModels,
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
export type { ProviderModelInput } from "./provider-catalog.js";
export { validateApiKeyInput } from "./provider-catalog.js";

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
	finalReportEnabled: boolean;
	treeQuotaPresets: TreeQuotaPreset[];
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
	theme: "dark",
	defaultLayoutMode: "chat",
	defaultModel: "",
	pinnedModels: [],
	compactThresholdPct: 82,
	finalReportEnabled: false,
	treeQuotaPresets: normalizeTreeQuotaPresets(DEFAULT_TREE_QUOTA_PRESETS),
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
	const finalReportEnabled =
		typeof rec.finalReportEnabled === "boolean"
			? rec.finalReportEnabled
			: DEFAULT_USER_PREFERENCES.finalReportEnabled;
	const treeQuotaPresets = normalizeTreeQuotaPresets(rec.treeQuotaPresets);
	return { theme, defaultLayoutMode, defaultModel, pinnedModels, compactThresholdPct, finalReportEnabled, treeQuotaPresets };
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
	/** Provider row the user has actually configured (saved config, auth, or real model rows). */
	configured: boolean;
	/** Hand-declared relay/custom API (not a built-in preset). */
	declared: boolean;
	/** True when SQLite enabled_models holds the authoritative rows for this provider. */
	modelsOverridden: boolean;
	/** @deprecated use configured */
	isConfigured: boolean;
	/** @deprecated use declared */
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
			const customForProvider = dbModels.filter((m) => m.provider === cfg.id);
			// M6C ghost-model kill switch: once SQLite owns model rows for a configured provider, the live
			// registry is rebuilt from those rows ONLY. Previously registered models that were deleted or
			// omitted by an atomic PUT must really disappear from modelRegistry, otherwise hot-refresh can
			// never detect "old model deleted" and live sessions would keep resolving a removed model.
			const dbOwnsModelList = customForProvider.length > 0;
			const existingForProvider = dbOwnsModelList
				? []
				: modelRegistry.getAll().filter((m) => m.provider === cfg.id);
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

			// pi-coding-agent refuses to register models without an apiKey/oauth; keyless local relays still
			// keep their real credential empty, so register only the provider shell and keep rows in enabled_models.
			if (modelsList.length > 0 && !effectiveKey) {
				modelRegistry.registerProvider(cfg.id, { name: cfg.display_name || preset?.displayName || cfg.id, baseUrl: effectiveBaseUrl, api: effectiveApi as Api, ...(Object.keys(headers).length > 0 ? { headers } : {}) });
			} else {
				if (dbOwnsModelList && modelsList.length === 0) {
					// All DB rows are gone: drop the previously registered model list so stale models do not linger.
					modelRegistry.unregisterProvider(cfg.id);
				}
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
	}

	getProvidersSummary(modelRegistry: ModelRegistry): ProviderSummaryView[] {
		this.ensureSeededFromPiConfig(modelRegistry);
		const piProviders = readPiModelsJson();
		const dbConfigs = new Map(listProviderConfigs().map((c) => [c.id, c]));
		const enabledByProvider = new Map<string, ReturnType<typeof listEnabledModelRows>>();
		for (const row of listEnabledModelRows(false)) {
			const list = enabledByProvider.get(row.provider) ?? [];
			list.push(row);
			enabledByProvider.set(row.provider, list);
		}
		const allRegistryModels = modelRegistry.getAll();
		const probeStatusMap = readProbeStatusMap();

		const orderedIds: string[] = [];
		const pushId = (id: string) => {
			if (id && !orderedIds.includes(id)) orderedIds.push(id);
		};

		// Configured custom relays stay pinned first; presets follow for the add-provider picker.
		const dbList = Array.from(dbConfigs.values()).sort((a, b) => {
			const customDiff = (b.is_custom ? 1 : 0) - (a.is_custom ? 1 : 0);
			if (customDiff !== 0) return customDiff;
			return (b.updated_at || 0) - (a.updated_at || 0);
		});
		for (const cfg of dbList) pushId(cfg.id);
		for (const preset of PROVIDER_PRESETS) pushId(preset.id);
		for (const id of Object.keys(piProviders)) pushId(id);
		for (const id of enabledByProvider.keys()) pushId(id);

		return orderedIds.map((id) => {
			const dbCfg = dbConfigs.get(id);
			const piCfg = piProviders[id];
			const preset = findPreset(id);
			const regModels = allRegistryModels.filter((m) => m.provider === id);
			const rows = enabledByProvider.get(id) ?? [];
			const defaultDefs = DEFAULT_PROVIDER_MODELS[id] || (id === "google" ? DEFAULT_PROVIDER_MODELS.gemini : []) || [];

			const dbKey = sanitizeApiKey(dbCfg?.api_key);
			const piKey = sanitizeApiKey(piCfg?.apiKey);
			const rawKey = dbKey || piKey;
			const hasRegistryAuth = regModels.some((m) => modelRegistry.hasConfiguredAuth(m));
			const hasKey = Boolean(rawKey) || hasRegistryAuth || (preset?.authType === "none" && Boolean(dbCfg));
			const configured = Boolean(dbCfg || piCfg || hasRegistryAuth || rows.length > 0);
			const declared = Boolean(dbCfg?.is_custom) || (!preset && Boolean(dbCfg || piCfg || rows.length > 0));
			const modelsOverridden = rows.length > 0;

			// Ghost-model kill switch: once SQLite owns rows for a provider, ONLY those rows are returned.
			// models-cache.json / DEFAULT_PROVIDER_MODELS / registry entries never leak back into a configured list.
			const models: ProviderModelView[] = modelsOverridden
				? rows.map((row) => {
						const reasoning = Boolean(row.reasoning);
						return {
							provider: id,
							id: row.model_id,
							name: row.display_name || row.model_id,
							reasoning,
							vision: Boolean(row.vision),
							contextWindow: row.context_window || 128_000,
							maxTokens: resolveModelMaxTokens(row.model_id, reasoning, row.max_tokens),
							enabled: Boolean(row.enabled),
							inCatalog: defaultDefs.some((d) => d.id === row.model_id),
							source: "enabled" as const,
						};
					})
				: defaultDefs.map((def) => ({
						provider: id,
						id: def.id,
						name: def.name || def.id,
						reasoning: Boolean(def.reasoning),
						vision: Boolean(def.vision),
						contextWindow: def.contextWindow ?? 128_000,
						maxTokens: def.maxTokens ?? inferMaxTokens(def.id, Boolean(def.reasoning)),
						enabled: true,
						inCatalog: true,
						source: "default" as const,
					}));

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
				configured,
				declared,
				modelsOverridden,
				isConfigured: configured,
				isCustom: declared,
				hint: preset?.hint,
				discoveredAt: null,
				probeStatus: probeStatusMap[id] ?? null,
				models,
			};
		});
	}

	listChatModels(modelRegistry: ModelRegistry): ModelSummary[] {
		const summaries = this.getProvidersSummary(modelRegistry);
		const out: ModelSummary[] = [];
		const seen = new Set<string>();
		for (const p of summaries) {
			if (!p.configured) continue;
			for (const m of p.models) {
				const key = `${p.id}::${m.id}`;
				if (seen.has(key)) continue;
				seen.add(key);
				const reg = modelRegistry.find(p.id, m.id);
				const hasAuth = Boolean(p.hasKey || (reg && modelRegistry.hasConfiguredAuth(reg)));
				out.push({
					provider: p.id,
					id: m.id,
					name: m.name || reg?.name || m.id,
					reasoning: Boolean(m.reasoning ?? reg?.reasoning),
					input: m.vision ? ["text", "image"] : ["text"],
					contextWindow: m.contextWindow ?? reg?.contextWindow ?? 128_000,
					hasAuth,
				});
			}
		}
		return out;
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
			models?: ProviderModelInput[];
			resetModels?: boolean;
		},
	) {
		const id = input.id.trim();
		if (!id) throw new Error("提供商 ID 不能为空");
		const preset = findPreset(id);
		const existing = getProviderConfigById(id);
		const api = (input.api || "").trim() || existing?.api || preset?.api || "openai-completions";
		const rawBaseUrl = (input.baseUrl || "").trim() || existing?.base_url || preset?.baseUrl || "";
		const isDeclared = input.isCustom !== undefined ? input.isCustom : !preset;
		if (isDeclared && !isValidHttpUrl(rawBaseUrl)) {
			throw new Error("端点地址 (Base URL) 必须是合法的 http:// 或 https:// URL");
		}
		if (!input.clearApiKey && input.apiKey !== undefined) {
			const keyError = validateApiKeyInput(input.apiKey);
			if (keyError) throw new Error(keyError);
		}
		const hasModelsInput = input.models !== undefined && input.models !== null;
		let normalizedModels: ProviderModelInput[] | null = null;
		if (hasModelsInput) {
			if (input.resetModels) throw new Error("models 与 resetModels 不能同时传入");
			normalizedModels = validateProviderModels(input.models);
			if (isDeclared && normalizedModels.length < 1) {
				throw new Error("自定义提供商至少需要保留 1 个模型");
			}
		} else if (input.resetModels && isDeclared) {
			throw new Error("自定义提供商不支持恢复默认模型");
		}
		const normalizedBaseUrl = normalizeProviderBaseUrlForApi({
			provider: id,
			baseUrl: rawBaseUrl,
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

		const row = runInTransaction(() => {
			const saved = upsertProviderConfig({
				id,
				display_name: (input.displayName || existing?.display_name || preset?.displayName || id).trim(),
				base_url: normalizedBaseUrl,
				api,
				api_key: nextApiKey,
				headers_json: headersJson,
				is_custom: isDeclared,
			});
			if (normalizedModels) {
				// Whole-list replacement: rows missing from the payload are deleted and never resurrect.
				const keep = new Set(normalizedModels.map((m) => m.modelId));
				for (const prev of listEnabledModelRows(false)) {
					if (prev.provider === id && !keep.has(prev.model_id)) deleteEnabledModelRow(id, prev.model_id);
				}
				for (const m of normalizedModels) {
					const prev = getEnabledModelRow(id, m.modelId);
					const def = this.resolveCatalogDefault(id, m.modelId);
					const reg = modelRegistry.find(id, m.modelId);
					const reasoning = m.reasoning ?? (prev ? Boolean(prev.reasoning) : Boolean(reg?.reasoning ?? def?.reasoning));
					const vision =
						m.vision ??
						(prev
							? Boolean(prev.vision)
							: Boolean((reg && Array.isArray(reg.input) && reg.input.includes("image")) || def?.vision));
					upsertEnabledModel({
						provider: id,
						model_id: m.modelId,
						display_name: (m.displayName || prev?.display_name || reg?.name || def?.name || m.modelId).trim() || m.modelId,
						reasoning,
						vision,
						context_window: m.contextWindow ?? prev?.context_window ?? reg?.contextWindow ?? def?.contextWindow ?? 128_000,
						max_tokens:
							m.maxTokens ??
							prev?.max_tokens ??
							resolveModelMaxTokens(m.modelId, reasoning, reg?.maxTokens, def?.maxTokens),
						enabled: m.enabled !== false,
					});
				}
			} else if (input.resetModels) {
				for (const prev of listEnabledModelRows(false)) {
					if (prev.provider === id) deleteEnabledModelRow(id, prev.model_id);
				}
			} else {
				// Legacy path: auto-seed top 3 curated models when configuring a preset for the first time.
				const hasSavedModels = listEnabledModelRows(false).some((m) => m.provider === id);
				const shouldSeed = input.seedDefaultModels ?? !hasSavedModels;
				if (shouldSeed && !hasSavedModels) {
					for (const def of (DEFAULT_PROVIDER_MODELS[id] || []).slice(0, 3)) {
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
			}
			return saved;
		});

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
		authStorage.removeRuntimeApiKey(id);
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
			const def = this.resolveCatalogDefault(provider, modelId);
			const reasoning = Boolean(reg?.reasoning ?? def?.reasoning);
			upsertEnabledModel({
				provider,
				model_id: modelId,
				display_name: reg?.name || def?.name || modelId,
				reasoning,
				vision: Boolean((reg && Array.isArray(reg.input) && reg.input.includes("image")) || def?.vision),
				context_window: reg?.contextWindow ?? def?.contextWindow ?? 128_000,
				max_tokens: resolveModelMaxTokens(modelId, reasoning, reg?.maxTokens, def?.maxTokens),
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
			id?: string;
			baseUrl?: string;
			api?: string;
			apiKey?: string;
			headers?: Record<string, string>;
		},
	): Promise<FetchModelsResult> {
		const id = (input.id || "").trim();
		const preset = id ? findPreset(id) : undefined;
		const saved = id
			? await this.resolveCredentials(id, authStorage, modelRegistry)
			: { apiKey: "", baseUrl: "", api: "openai-completions", headers: {}, authType: "api-key" as ProviderAuthType };
		const keyError = validateApiKeyInput(input.apiKey);
		if (keyError) return { ok: false, source: "error", error: keyError, models: [] };
		const bodyKey = sanitizeApiKey(input.apiKey);
		const apiKey = bodyKey && !isMaskedSecretValue(bodyKey) ? bodyKey : saved.apiKey;
		const api = (input.api || saved.api || preset?.api || "openai-completions").trim();
		const rawBaseUrl = (input.baseUrl || saved.baseUrl || preset?.baseUrl || "").trim();
		const baseUrl = normalizeProviderBaseUrlForApi({
			provider: id,
			baseUrl: rawBaseUrl,
			api,
		});
		const headers = input.headers !== undefined ? normalizeCustomHeaders(input.headers) : saved.headers;
		const catalogModels = preset
			? DEFAULT_PROVIDER_MODELS[id] || (id === "google" ? DEFAULT_PROVIDER_MODELS.gemini : []) || []
			: [];
		const officialBase = preset
			? normalizeProviderBaseUrlForApi({ provider: id, baseUrl: preset.baseUrl, api: preset.api })
			: "";
		// Only a known built-in preset pointed at its untouched official endpoint may answer from its catalog.
		if (preset && api === preset.api && baseUrl === officialBase && catalogModels.length > 0) {
			return {
				ok: true,
				source: "catalog",
				note: "已加载内置推荐模型目录（只读候选，不会自动写入）",
				models: catalogModels.map((m) => ({ ...m })),
			};
		}
		if (!baseUrl) return { ok: false, source: "error", error: "请先填写端点地址 (Base URL)", models: [] };
		try {
			const url =
				api === "anthropic-messages"
					? appendProviderApiPath(baseUrl, "/v1/models?limit=1000")
					: `${baseUrl.replace(/\/+$/, "")}/models`;
			const reqHeaders = buildProviderRequestHeaders({ api, apiKey, headers, allowMissingApiKey: true });
			const res = await fetch(url, { headers: reqHeaders, signal: AbortSignal.timeout(15_000) });
			if (res.status === 401 || res.status === 403) {
				return { ok: false, source: "error", error: `认证失败 (HTTP ${res.status})，请检查 API 密钥或自定义请求头`, models: [] };
			}
			if (!res.ok) {
				return { ok: false, source: "error", error: `端点返回 HTTP ${res.status}，无法获取模型列表`, models: [] };
			}
			const payload = (await res.json()) as unknown;
			// mergeCatalog=false: candidates mirror the endpoint exactly; nothing is persisted here.
			const models = normalizeRemoteModels(id || "custom", payload, api, false);
			if (models.length === 0) return { ok: false, source: "error", error: "端点返回的模型列表为空", models: [] };
			return { ok: true, source: "remote", models };
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return { ok: false, source: "error", error: `无法连接模型端点：${message.slice(0, 200)}`, models: [] };
		}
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
			fetchResult = {
				ok: true,
				source: "catalog",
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
