import * as fs from "node:fs";
import * as path from "node:path";
import type { Api, Model } from "@mariozechner/pi-ai";
import type { AuthStorage, ModelRegistry } from "@mariozechner/pi-coding-agent";
import { PI_AGENT_DIR } from "./config.js";
import {
	deleteEnabledModelRow,
	deleteProviderConfig,
	listEnabledModelRows,
	listProviderConfigs,
	setModelEnabledRow,
	upsertEnabledModel,
	upsertProviderConfig,
} from "./db.js";
import type { ModelSummary } from "./session-runtime.js";

export interface ProviderPreset {
	id: string;
	displayName: string;
	baseUrl: string;
	api: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
	{ id: "deepseek", displayName: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", api: "openai-completions" },
	{ id: "anthropic", displayName: "Anthropic", baseUrl: "https://api.anthropic.com", api: "anthropic-messages" },
	{ id: "openai", displayName: "OpenAI", baseUrl: "https://api.openai.com/v1", api: "openai-completions" },
	{ id: "google", displayName: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", api: "google-generative-ai" },
	{ id: "openrouter", displayName: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", api: "openai-completions" },
	{ id: "siliconflow", displayName: "SiliconFlow", baseUrl: "https://api.siliconflow.cn/v1", api: "openai-completions" },
	{ id: "zhipu", displayName: "Zhipu AI (GLM)", baseUrl: "https://open.bigmodel.cn/api/paas/v4", api: "openai-completions" },
	{ id: "moonshot", displayName: "Moonshot (Kimi)", baseUrl: "https://api.moonshot.cn/v1", api: "openai-completions" },
	{ id: "ollama", displayName: "Ollama Local", baseUrl: "http://127.0.0.1:11434/v1", api: "openai-completions" },
];

export interface ProviderModelView {
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	contextWindow: number;
	enabled: boolean;
	inCatalog: boolean;
}

export interface ProviderSummaryView {
	id: string;
	displayName: string;
	baseUrl: string;
	api: string;
	hasKey: boolean;
	isConfigured: boolean;
	isCustom: boolean;
	models: ProviderModelView[];
}

interface PiModelsJsonProvider {
	baseUrl?: string;
	api?: string;
	apiKey?: string;
	models?: Array<{
		id: string;
		name?: string;
		reasoning?: boolean;
		contextWindow?: number;
		maxTokens?: number;
	}>;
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
					context_window: m.contextWindow ?? 128000,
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
					context_window: m.contextWindow ?? 128000,
					enabled: true,
				});
			}
		}
	}

	applyToRegistry(authStorage: AuthStorage, modelRegistry: ModelRegistry): void {
		this.ensureSeededFromPiConfig(modelRegistry);
		modelRegistry.refresh();

		const configs = listProviderConfigs();
		const dbModels = listEnabledModelRows(false);

		for (const cfg of configs) {
			if (cfg.api_key) {
				authStorage.setRuntimeApiKey(cfg.id, cfg.api_key);
			}
			const existingForProvider = modelRegistry.getAll().filter((m) => m.provider === cfg.id);
			const customForProvider = dbModels.filter((m) => m.provider === cfg.id);

			const mergedMap = new Map<string, Model<Api> | {
				id: string;
				name: string;
				reasoning: boolean;
				input: ("text" | "image")[];
				cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
				contextWindow: number;
				maxTokens: number;
			}>();

			for (const em of existingForProvider) {
				mergedMap.set(em.id, em);
			}
			for (const cm of customForProvider) {
				if (!mergedMap.has(cm.model_id)) {
					mergedMap.set(cm.model_id, {
						id: cm.model_id,
						name: cm.display_name || cm.model_id,
						reasoning: Boolean(cm.reasoning),
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: cm.context_window || 128000,
						maxTokens: 8192,
					});
				}
			}

			const modelsList = Array.from(mergedMap.values()).map((m) => ({
				id: m.id,
				name: m.name || m.id,
				reasoning: Boolean(m.reasoning),
				input: Array.isArray(m.input) ? m.input : (["text"] as ("text" | "image")[]),
				cost: "cost" in m && m.cost ? m.cost : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: m.contextWindow ?? 128000,
				maxTokens: "maxTokens" in m && m.maxTokens ? m.maxTokens : 8192,
			}));

			modelRegistry.registerProvider(cfg.id, {
				name: cfg.display_name || cfg.id,
				baseUrl: cfg.base_url,
				apiKey: cfg.api_key || undefined,
				api: (cfg.api || "openai-completions") as Api,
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

		const orderedIds: string[] = [];
		const pushId = (id: string) => {
			if (id && !orderedIds.includes(id)) orderedIds.push(id);
		};

		for (const id of Object.keys(piProviders)) pushId(id);
		for (const id of dbConfigs.keys()) pushId(id);
		for (const preset of PROVIDER_PRESETS) pushId(preset.id);

		return orderedIds.map((id) => {
			const dbCfg = dbConfigs.get(id);
			const piCfg = piProviders[id];
			const preset = PROVIDER_PRESETS.find((p) => p.id === id);
			const regModels = allRegistryModels.filter((m) => m.provider === id);

			const hasPiKey = Boolean(piCfg?.apiKey);
			const hasDbKey = Boolean(dbCfg?.api_key);
			const hasRegistryAuth = regModels.some((m) => modelRegistry.hasConfiguredAuth(m));
			const hasKey = hasDbKey || hasPiKey || hasRegistryAuth;
			const isConfigured = Boolean(dbCfg || piCfg || hasRegistryAuth);

			const modelMap = new Map<string, ProviderModelView>();
			for (const rm of regModels) {
				const key = `${id}::${rm.id}`;
				const dbRow = enabledMap.get(key);
				modelMap.set(rm.id, {
					provider: id,
					id: rm.id,
					name: dbRow?.display_name || rm.name || rm.id,
					reasoning: dbRow ? Boolean(dbRow.reasoning) : Boolean(rm.reasoning),
					contextWindow: dbRow?.context_window ?? rm.contextWindow ?? 128000,
					enabled: dbRow ? Boolean(dbRow.enabled) : false,
					inCatalog: true,
				});
			}
			for (const row of enabledMap.values()) {
				if (row.provider !== id || modelMap.has(row.model_id)) continue;
				modelMap.set(row.model_id, {
					provider: id,
					id: row.model_id,
					name: row.display_name || row.model_id,
					reasoning: Boolean(row.reasoning),
					contextWindow: row.context_window || 128000,
					enabled: Boolean(row.enabled),
					inCatalog: false,
				});
			}

			return {
				id,
				displayName: dbCfg?.display_name || preset?.displayName || id,
				baseUrl: dbCfg?.base_url || piCfg?.baseUrl || regModels[0]?.baseUrl || preset?.baseUrl || "",
				api: dbCfg?.api || piCfg?.api || regModels[0]?.api || preset?.api || "openai-completions",
				hasKey,
				isConfigured,
				isCustom: Boolean(dbCfg?.is_custom ?? (!preset && Boolean(dbCfg || piCfg))),
				models: Array.from(modelMap.values()),
			};
		});
	}

	listChatModels(modelRegistry: ModelRegistry): ModelSummary[] {
		this.ensureSeededFromPiConfig(modelRegistry);
		const enabledRows = listEnabledModelRows(true);
		return enabledRows.map((row) => {
			const reg = modelRegistry.find(row.provider, row.model_id);
			return {
				provider: row.provider,
				id: row.model_id,
				name: row.display_name || reg?.name || row.model_id,
				reasoning: reg ? Boolean(reg.reasoning) : Boolean(row.reasoning),
				input: reg && Array.isArray(reg.input) ? reg.input : ["text"],
				contextWindow: reg?.contextWindow ?? row.context_window ?? 128000,
				hasAuth: reg ? modelRegistry.hasConfiguredAuth(reg) : true,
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
			isCustom?: boolean;
		},
	) {
		const row = upsertProviderConfig({
			id: input.id.trim(),
			display_name: (input.displayName || input.id).trim(),
			base_url: input.baseUrl.trim(),
			api: input.api.trim() || "openai-completions",
			api_key: input.apiKey,
			is_custom: input.isCustom,
		});
		this.applyToRegistry(authStorage, modelRegistry);
		return row;
	}

	deleteProvider(authStorage: AuthStorage, modelRegistry: ModelRegistry, id: string): boolean {
		const ok = deleteProviderConfig(id);
		modelRegistry.unregisterProvider(id);
		this.applyToRegistry(authStorage, modelRegistry);
		return ok;
	}

	addModel(
		authStorage: AuthStorage,
		modelRegistry: ModelRegistry,
		input: {
			provider: string;
			modelId: string;
			displayName?: string;
			reasoning?: boolean;
			contextWindow?: number;
			enabled?: boolean;
		},
	) {
		const row = upsertEnabledModel({
			provider: input.provider.trim(),
			model_id: input.modelId.trim(),
			display_name: (input.displayName || input.modelId).trim(),
			reasoning: Boolean(input.reasoning),
			context_window: input.contextWindow || 128000,
			enabled: input.enabled !== false,
		});
		this.applyToRegistry(authStorage, modelRegistry);
		return row;
	}

	toggleModel(
		modelRegistry: ModelRegistry,
		provider: string,
		modelId: string,
		enabled: boolean,
	) {
		const updated = setModelEnabledRow(provider, modelId, enabled);
		if (!updated) {
			const reg = modelRegistry.find(provider, modelId);
			upsertEnabledModel({
				provider,
				model_id: modelId,
				display_name: reg?.name || modelId,
				reasoning: Boolean(reg?.reasoning),
				context_window: reg?.contextWindow ?? 128000,
				enabled,
			});
		}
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
}
