export interface TreeQuotaPreset {
	id?: string;
	name: string;
	maxDepth: number;
	maxConcurrency: number;
}

export interface SessionTreeQuota {
	maxDepth: number;
	maxConcurrency: number;
}

export const SAFETY_MAX_DEPTH = 12;
export const MAX_TREE_DEPTH = 8;
export const MAX_TREE_CONCURRENCY = 16;
export const DEFAULT_TREE_MAX_DEPTH = 3;
export const DEFAULT_TREE_MAX_CONCURRENCY = 3;

export const DEFAULT_TREE_QUOTA_PRESETS: ReadonlyArray<TreeQuotaPreset> = [
	{ id: "serial", name: "串行省流", maxDepth: 2, maxConcurrency: 1 },
	{ id: "standard", name: "标准波次", maxDepth: 3, maxConcurrency: 3 },
	{ id: "fleet", name: "大舰队", maxDepth: 4, maxConcurrency: 6 },
];

function clampTreeQuotaNumber(value: unknown, min: number, max: number, fallback: number): number {
	if (value === undefined || value === null || value === "") return fallback;
	const n = Number(value);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(max, Math.max(min, Math.round(n)));
}

/** 0 保留为不限；正数夹到 1..8；非法值回退。 */
export function normalizeTreeMaxDepth(value: unknown, fallback = DEFAULT_TREE_MAX_DEPTH): number {
	return clampTreeQuotaNumber(value, 0, MAX_TREE_DEPTH, fallback);
}

/** 0 保留为不限；正数夹到 1..16；非法值回退。 */
export function normalizeTreeMaxConcurrency(value: unknown, fallback = DEFAULT_TREE_MAX_CONCURRENCY): number {
	return clampTreeQuotaNumber(value, 0, MAX_TREE_CONCURRENCY, fallback);
}

/** 子树收窄参数：<=0/空表示不新增收窄；正数夹到 1..16。 */
export function normalizeSubtreeMaxConcurrency(value: unknown): number {
	if (value === undefined || value === null || value === "") return 0;
	const n = Number(value);
	if (!Number.isFinite(n) || n <= 0) return 0;
	return Math.min(MAX_TREE_CONCURRENCY, Math.max(1, Math.round(n)));
}

/** 固定三档预设：名称回退默认，深度钳制 1..8，并发钳制 1..16。 */
export function normalizeTreeQuotaPresets(raw: unknown): TreeQuotaPreset[] {
	const source = Array.isArray(raw) ? raw : [];
	return DEFAULT_TREE_QUOTA_PRESETS.map((def, index) => {
		const rec = source[index] && typeof source[index] === "object" ? (source[index] as Record<string, unknown>) : {};
		const rawName = typeof rec.name === "string" ? rec.name.trim() : "";
		const rawId = typeof rec.id === "string" ? rec.id.trim() : "";
		return {
			id: rawId || def.id,
			name: (rawName || def.name).slice(0, 24),
			maxDepth: clampTreeQuotaNumber(rec.maxDepth ?? rec.max_depth, 1, MAX_TREE_DEPTH, def.maxDepth),
			maxConcurrency: clampTreeQuotaNumber(rec.maxConcurrency ?? rec.max_concurrency, 1, MAX_TREE_CONCURRENCY, def.maxConcurrency),
		};
	});
}

/** 读取会话配额（兼容 snake/camel；缺省 3/3，0 表示不限）。 */
export function readSessionTreeQuota(session?: {
	tree_max_depth?: number | null;
	tree_max_concurrency?: number | null;
	treeMaxDepth?: number | null;
	treeMaxConcurrency?: number | null;
} | null): SessionTreeQuota {
	return {
		maxDepth: normalizeTreeMaxDepth(session?.tree_max_depth ?? session?.treeMaxDepth),
		maxConcurrency: normalizeTreeMaxConcurrency(session?.tree_max_concurrency ?? session?.treeMaxConcurrency),
	};
}

export interface RunSubtreeQuota {
	sessionId: string;
	maxConcurrency: number;
	rootRunId: string;
}

const runSubtreeQuotas = new Map<string, RunSubtreeQuota>();

export function registerRunSubtreeQuota(runId: string, quota: RunSubtreeQuota | null): void {
	if (!quota || quota.maxConcurrency <= 0 || !quota.rootRunId) runSubtreeQuotas.delete(runId);
	else runSubtreeQuotas.set(runId, quota);
}

export function getRunSubtreeQuota(runId: string): RunSubtreeQuota | undefined {
	return runSubtreeQuotas.get(runId);
}

/** 沿子树继承 Math.min，且绝不突破会话上限；rootRunId 标记当前收窄域的根。 */
export function resolveEffectiveSubtreeQuota(input: {
	parentRunId?: string | null;
	parentCap?: number;
	requested?: number;
	sessionMaxConcurrency: number;
	childRunId: string;
}): { maxConcurrency: number; rootRunId: string | null } {
	const parentRuntime = input.parentRunId ? runSubtreeQuotas.get(input.parentRunId) : undefined;
	const parentCap = parentRuntime?.maxConcurrency ?? normalizeSubtreeMaxConcurrency(input.parentCap);
	const requested = normalizeSubtreeMaxConcurrency(input.requested);
	let cap = parentCap;
	if (requested > 0) cap = cap > 0 ? Math.min(cap, requested) : requested;
	const sessionCap = normalizeTreeMaxConcurrency(input.sessionMaxConcurrency, 0);
	if (sessionCap > 0) cap = cap > 0 ? Math.min(cap, sessionCap) : sessionCap;
	if (cap <= 0) return { maxConcurrency: 0, rootRunId: null };
	const narrowedHere = requested > 0 && (parentCap === 0 || requested < parentCap);
	const rootRunId = narrowedHere ? input.childRunId : (parentRuntime?.rootRunId ?? input.parentRunId ?? input.childRunId);
	return { maxConcurrency: cap, rootRunId };
}
