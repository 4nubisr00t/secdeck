import { emptyUsage, normalizeUsage, readRunRowsBySession, getNodeRuntimeStats, type NodeUsage } from "./node-registry.js";

export interface TreeUsageSummary extends NodeUsage {
	runCount: number;
	runningCount: number;
	byRun: Array<{ runId: string; role: string; parentRunId: string | null; depth: number; usage: NodeUsage }>;
}

export function mergeUsage(...items: unknown[]): NodeUsage {
	const total = emptyUsage();
	for (const item of items) {
		const u = normalizeUsage(item);
		total.inputTokens += u.inputTokens;
		total.outputTokens += u.outputTokens;
		total.cacheReadTokens += u.cacheReadTokens;
		total.cacheWriteTokens += u.cacheWriteTokens;
		total.totalTokens += u.totalTokens;
		total.costUsd += u.costUsd;
	}
	return total;
}

/** Parent usage + every recursive descendant session usage. */
export function aggregateUsageTree(
	rootSessionId: string,
	rootStats: unknown = null,
): TreeUsageSummary {
	const rows = readRunRowsBySession(rootSessionId);
	const byRun: TreeUsageSummary["byRun"] = [];
	let runningCount = 0;
	for (const row of rows) {
		const stats = getNodeRuntimeStats(row.id);
		const usage = normalizeUsage(stats?.usage);
		if (stats?.status === "running" || row.status === "running") runningCount += 1;
		byRun.push({
			runId: row.id,
			role: row.role,
			parentRunId: row.parent_run_id,
			depth: row.depth || 1,
			usage,
		});
	}
	const root = normalizeUsage(rootStats);
	const children = mergeUsage(...byRun.map((b) => b.usage));
	return {
		...mergeUsage(root, children),
		runCount: rows.length,
		runningCount,
		byRun,
	};
}
