import type { ModelInfo } from "../../types";

export type EffortLevel = "off" | "low" | "medium" | "high";

export interface ModelPickerGroup {
	provider: string;
	label: string;
	models: ModelInfo[];
}

export const MODEL_SEARCH_THRESHOLD = 4;
export const THINKING_EFFORT_OPTIONS: ReadonlyArray<{ value: EffortLevel; label: string; short: string }> = [
	{ value: "off", label: "关闭思考 (off)", short: "关" },
	{ value: "low", label: "轻量推理 (low)", short: "低" },
	{ value: "medium", label: "均衡深度 (medium)", short: "中" },
	{ value: "high", label: "深度推理 (high)", short: "高" },
];

const PROVIDER_LABELS: Record<string, string> = {
	"opencode-go": "OpenCode Go",
	deepseek: "DeepSeek",
	"deepseek-responses": "DeepSeek (Responses)",
	anthropic: "Anthropic",
	openai: "OpenAI",
	gemini: "Google Gemini",
	google: "Google Gemini",
	openrouter: "OpenRouter",
	ollama: "Ollama 本地",
};

export function modelKey(m: { provider: string; id: string }): string {
	return `${m.provider}/${m.id}`;
}

export function normalizeEffortLevel(level?: string | null): EffortLevel {
	if (level === "off" || level === "low" || level === "medium" || level === "high") return level;
	if (level === "minimal") return "low";
	return "medium";
}

export function effortOption(level: EffortLevel) {
	return THINKING_EFFORT_OPTIONS.find((item) => item.value === level) ?? THINKING_EFFORT_OPTIONS[2];
}

export function shouldShowModelSearch(totalModels: number): boolean {
	return totalModels > MODEL_SEARCH_THRESHOLD;
}

/** DeepSeek official first, legacy responses second, everything else keeps catalog/config order. */
export function providerSortRank(providerId: string): number {
	if (providerId === "deepseek") return 0;
	if (providerId === "deepseek-responses") return 1;
	return 2;
}

export function isOrderedSubsequence(query: string, target: string): boolean {
	const q = query.trim().toLowerCase();
	if (!q) return true;
	let qi = 0;
	const t = target.toLowerCase();
	for (let i = 0; i < t.length && qi < q.length; i += 1) {
		if (t[i] === q[qi]) qi += 1;
	}
	return qi === q.length;
}

function fuzzyScore(query: string, text: string): { prefix: boolean; tight: number } | null {
	const q = query.trim().toLowerCase();
	const t = text.toLowerCase();
	if (!q) return { prefix: false, tight: 0 };
	let qi = 0;
	let first = -1;
	let last = -1;
	for (let i = 0; i < t.length && qi < q.length; i += 1) {
		if (t[i] === q[qi]) {
			if (first < 0) first = i;
			last = i;
			qi += 1;
		}
	}
	return qi === q.length ? { prefix: t.startsWith(q), tight: last - first + 1 - q.length } : null;
}

/** Case-insensitive ordered-subsequence match; prefix first, compact match second, catalog order last. */
export function rankModelsForSearch(models: ModelInfo[], query: string): ModelInfo[] {
	const q = query.trim();
	if (!q) return models;
	const ranked: Array<{ model: ModelInfo; index: number; prefix: boolean; tight: number }> = [];
	models.forEach((model, index) => {
		const byName = fuzzyScore(q, model.name || model.id);
		const byId = model.id ? fuzzyScore(q, model.id) : null;
		const best =
			byName && byId
				? byName.prefix !== byId.prefix
					? byName.prefix
						? byName
						: byId
					: byName.tight <= byId.tight
						? byName
						: byId
				: (byName ?? byId);
		if (best) ranked.push({ model, index, ...best });
	});
	ranked.sort((a, b) => Number(b.prefix) - Number(a.prefix) || a.tight - b.tight || a.index - b.index);
	return ranked.map((item) => item.model);
}

export function buildModelGroups(
	models: ModelInfo[],
	providerNames: Map<string, string> | Record<string, string> = {},
	query = "",
): ModelPickerGroup[] {
	const resolveName = (providerId: string) =>
		(providerNames instanceof Map ? providerNames.get(providerId) : providerNames[providerId]) ||
		PROVIDER_LABELS[providerId] ||
		providerId;
	const buckets = new Map<string, ModelInfo[]>();
	for (const model of models) {
		const list = buckets.get(model.provider);
		if (list) list.push(model);
		else buckets.set(model.provider, [model]);
	}
	return Array.from(buckets.entries())
		.map(([provider, list], order) => ({ provider, label: resolveName(provider), models: rankModelsForSearch(list, query), order }))
		.filter((group) => group.models.length > 0)
		.sort((a, b) => providerSortRank(a.provider) - providerSortRank(b.provider) || a.order - b.order)
		.map(({ provider, label, models: groupModels }) => ({ provider, label, models: groupModels }));
}

export function flattenGroups(groups: ModelPickerGroup[]): ModelInfo[] {
	return groups.flatMap((group) => group.models);
}
