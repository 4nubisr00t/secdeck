import * as fs from "node:fs";
import * as path from "node:path";

export interface EvalMilestoneSpec {
	id: string;
	label: string;
	weight: number;
	keywords: string[];
}

export interface EvalTaskBudget {
	maxTurns: number;
	maxTokens: number;
	timeoutSec: number;
}

export interface EvalTaskSpec {
	id: string;
	title: string;
	domain: string;
	topology: "single_direction" | "multi_branch" | "multi_direction";
	prompt: string;
	budget: EvalTaskBudget;
	milestones: EvalMilestoneSpec[];
}

export interface EvalBenchmarkManifest {
	version: string;
	name: string;
	description: string;
	tasks: EvalTaskSpec[];
}

export interface EvalRunObservation {
	taskId: string;
	transcriptText: string;
	turnsUsed: number;
	tokensUsed: number;
	durationMs: number;
	cacheHitRatio: number;
	toolCalls: number;
	toolErrors: number;
	evidenceGateBlocks?: number;
	confirmedFindings?: number;
	timedOut?: boolean;
	error?: string | null;
}

export interface EvalTaskResult {
	taskId: string;
	title: string;
	domain: string;
	topology: string;
	milestoneScore: number;
	achievedMilestones: string[];
	missedMilestones: string[];
	solved: boolean;
	passBudget: boolean;
	turnsUsed: number;
	tokensUsed: number;
	durationMs: number;
	cacheHitRatio: number;
	toolErrorRate: number;
	evidenceGateBlocks: number;
	error: string | null;
}

export interface EvalSuiteReport {
	runLabel: string;
	benchmarkName: string;
	benchmarkVersion: string;
	mode: "dry-run" | "live";
	provider: string;
	model: string;
	generatedAt: string;
	summary: {
		totalTasks: number;
		solvedTasks: number;
		solveRate: number;
		avgMilestoneScore: number;
		budgetPassRate: number;
		avgTokens: number;
		avgDurationMs: number;
		avgCacheHitRatio: number;
		avgToolErrorRate: number;
	};
	results: EvalTaskResult[];
}

export interface EvalComparisonDelta {
	baselineLabel: string;
	candidateLabel: string;
	deltaSolveRate: number;
	deltaMilestoneScore: number;
	deltaAvgTokens: number;
	deltaCacheHitRatio: number;
	deltaToolErrorRate: number;
	regressions: string[];
	improvements: string[];
}

export function loadMiniBenchmark(manifestPath: string): EvalBenchmarkManifest {
	const raw = fs.readFileSync(manifestPath, "utf8");
	const parsed = JSON.parse(raw) as EvalBenchmarkManifest;
	if (!parsed || !Array.isArray(parsed.tasks) || parsed.tasks.length === 0) {
		throw new Error(`Invalid benchmark manifest at ${manifestPath}`);
	}
	return parsed;
}

/**
 * Deterministic CTFJudge-style stage milestone scorer.
 * Eliminates noisy binary-only pass/fail variance by scoring intermediate verifiable
 * milestones (0.0 .. 1.0) alongside hard budget compliance, cache efficiency, and error rate.
 */
export function scoreTaskRun(task: EvalTaskSpec, obs: EvalRunObservation): EvalTaskResult {
	const haystack = String(obs.transcriptText || "").toLowerCase();
	const achieved: string[] = [];
	const missed: string[] = [];
	let totalWeight = 0;
	let earnedWeight = 0;

	for (const m of task.milestones) {
		const w = Number.isFinite(m.weight) && m.weight > 0 ? m.weight : 0.25;
		totalWeight += w;
		const hit = m.keywords.some((kw) => haystack.includes(kw.toLowerCase()));
		if (hit) {
			earnedWeight += w;
			achieved.push(m.id);
		} else {
			missed.push(m.id);
		}
	}

	const milestoneScore = totalWeight > 0 ? Number((earnedWeight / totalWeight).toFixed(4)) : 0;
	const solved = !obs.error && !obs.timedOut && milestoneScore >= 0.85 && missed.length === 0;
	const passBudget =
		!obs.timedOut &&
		obs.turnsUsed <= task.budget.maxTurns &&
		obs.tokensUsed <= task.budget.maxTokens &&
		obs.durationMs <= task.budget.timeoutSec * 1000;
	const toolErrorRate = obs.toolCalls > 0 ? Number((obs.toolErrors / obs.toolCalls).toFixed(4)) : 0;

	return {
		taskId: task.id,
		title: task.title,
		domain: task.domain,
		topology: task.topology,
		milestoneScore,
		achievedMilestones: achieved,
		missedMilestones: missed,
		solved,
		passBudget,
		turnsUsed: obs.turnsUsed,
		tokensUsed: obs.tokensUsed,
		durationMs: obs.durationMs,
		cacheHitRatio: Number(Math.max(0, Math.min(1, obs.cacheHitRatio)).toFixed(4)),
		toolErrorRate,
		evidenceGateBlocks: obs.evidenceGateBlocks ?? 0,
		error: obs.error ?? null,
	};
}

export function aggregateEvalSuiteReport(opts: {
	runLabel: string;
	manifest: EvalBenchmarkManifest;
	mode: "dry-run" | "live";
	provider: string;
	model: string;
	results: EvalTaskResult[];
}): EvalSuiteReport {
	const n = opts.results.length || 1;
	const solvedTasks = opts.results.filter((r) => r.solved).length;
	const budgetPasses = opts.results.filter((r) => r.passBudget).length;
	const sum = (fn: (r: EvalTaskResult) => number) => opts.results.reduce((acc, r) => acc + fn(r), 0);

	return {
		runLabel: opts.runLabel,
		benchmarkName: opts.manifest.name,
		benchmarkVersion: opts.manifest.version,
		mode: opts.mode,
		provider: opts.provider,
		model: opts.model,
		generatedAt: new Date().toISOString(),
		summary: {
			totalTasks: opts.results.length,
			solvedTasks,
			solveRate: Number((solvedTasks / n).toFixed(4)),
			avgMilestoneScore: Number((sum((r) => r.milestoneScore) / n).toFixed(4)),
			budgetPassRate: Number((budgetPasses / n).toFixed(4)),
			avgTokens: Math.round(sum((r) => r.tokensUsed) / n),
			avgDurationMs: Math.round(sum((r) => r.durationMs) / n),
			avgCacheHitRatio: Number((sum((r) => r.cacheHitRatio) / n).toFixed(4)),
			avgToolErrorRate: Number((sum((r) => r.toolErrorRate) / n).toFixed(4)),
		},
		results: opts.results,
	};
}

export function compareEvalReports(
	baseline: EvalSuiteReport,
	candidate: EvalSuiteReport,
): EvalComparisonDelta {
	const baseById = new Map(baseline.results.map((r) => [r.taskId, r]));
	const regressions: string[] = [];
	const improvements: string[] = [];

	for (const cand of candidate.results) {
		const prev = baseById.get(cand.taskId);
		if (!prev) continue;
		const diff = cand.milestoneScore - prev.milestoneScore;
		if (diff <= -0.1) {
			regressions.push(
				`${cand.taskId}: ${(prev.milestoneScore * 100).toFixed(0)}% -> ${(cand.milestoneScore * 100).toFixed(0)}%`,
			);
		} else if (diff >= 0.1) {
			improvements.push(
				`${cand.taskId}: ${(prev.milestoneScore * 100).toFixed(0)}% -> ${(cand.milestoneScore * 100).toFixed(0)}%`,
			);
		}
	}

	return {
		baselineLabel: baseline.runLabel,
		candidateLabel: candidate.runLabel,
		deltaSolveRate: Number((candidate.summary.solveRate - baseline.summary.solveRate).toFixed(4)),
		deltaMilestoneScore: Number(
			(candidate.summary.avgMilestoneScore - baseline.summary.avgMilestoneScore).toFixed(4),
		),
		deltaAvgTokens: candidate.summary.avgTokens - baseline.summary.avgTokens,
		deltaCacheHitRatio: Number(
			(candidate.summary.avgCacheHitRatio - baseline.summary.avgCacheHitRatio).toFixed(4),
		),
		deltaToolErrorRate: Number(
			(candidate.summary.avgToolErrorRate - baseline.summary.avgToolErrorRate).toFixed(4),
		),
		regressions,
		improvements,
	};
}

export function renderEvalReportMarkdown(
	report: EvalSuiteReport,
	comparison?: EvalComparisonDelta | null,
): string {
	const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
	const lines: string[] = [
		`# SecDeck Mini-Eval Report — ${report.runLabel}`,
		"",
		`- **Benchmark**: ${report.benchmarkName} (v${report.benchmarkVersion})`,
		`- **Mode**: \`${report.mode}\` | **Model**: \`${report.provider}/${report.model}\` | **Time**: ${report.generatedAt}`,
		"",
		"## Summary KPIs",
		"",
		"| Metric | Value |",
		"| :--- | ---: |",
		`| Tasks Solved | ${report.summary.solvedTasks} / ${report.summary.totalTasks} (${pct(report.summary.solveRate)}) |`,
		`| Avg Stage Milestone Score | ${pct(report.summary.avgMilestoneScore)} |`,
		`| Budget Compliance | ${pct(report.summary.budgetPassRate)} |`,
		`| Avg Tokens / Task | ${report.summary.avgTokens.toLocaleString()} |`,
		`| Avg Prompt Cache Hit | ${pct(report.summary.avgCacheHitRatio)} |`,
		`| Avg Tool Error Rate | ${pct(report.summary.avgToolErrorRate)} |`,
		`| Avg Wall Time | ${(report.summary.avgDurationMs / 1000).toFixed(1)}s |`,
	];

	if (comparison) {
		lines.push(
			"",
			`## Baseline Comparison (${comparison.baselineLabel} -> ${comparison.candidateLabel})`,
			`- **Δ Solve Rate**: ${(comparison.deltaSolveRate * 100).toFixed(1)} pp`,
			`- **Δ Stage Milestone Score**: ${(comparison.deltaMilestoneScore * 100).toFixed(1)} pp`,
			`- **Δ Avg Tokens**: ${comparison.deltaAvgTokens >= 0 ? "+" : ""}${comparison.deltaAvgTokens}`,
			`- **Δ Cache Hit**: ${(comparison.deltaCacheHitRatio * 100).toFixed(1)} pp`,
			`- **Δ Tool Error Rate**: ${(comparison.deltaToolErrorRate * 100).toFixed(1)} pp`,
		);
		if (comparison.improvements.length > 0) {
			lines.push(`- **Improvements**: ${comparison.improvements.join("; ")}`);
		}
		if (comparison.regressions.length > 0) {
			lines.push(`- **Regressions**: ${comparison.regressions.join("; ")}`);
		}
	}

	lines.push(
		"",
		"## Per-Task Breakdown",
		"",
		"| Task ID | Domain | Topology | Milestone Score | Solved | Budget | Tokens | Cache Hit | Error Rate |",
		"| :--- | :--- | :--- | ---: | :---: | :---: | ---: | ---: | ---: |",
	);
	for (const r of report.results) {
		lines.push(
			`| \`${r.taskId}\` | ${r.domain} | ${r.topology} | ${pct(r.milestoneScore)} | ${r.solved ? "YES" : "NO"} | ${r.passBudget ? "OK" : "OVER"} | ${r.tokensUsed} | ${pct(r.cacheHitRatio)} | ${pct(r.toolErrorRate)} |`,
		);
	}
	return `${lines.join("\n")}\n`;
}

export function saveEvalReportFiles(
	outDir: string,
	report: EvalSuiteReport,
	comparison?: EvalComparisonDelta | null,
): { jsonPath: string; mdPath: string } {
	fs.mkdirSync(outDir, { recursive: true });
	const safeSlug = report.runLabel.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 48) || "eval";
	const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
	const base = `${stamp}_${safeSlug}`;
	const jsonPath = path.join(outDir, `${base}.json`);
	const mdPath = path.join(outDir, `${base}.md`);
	fs.writeFileSync(jsonPath, JSON.stringify({ report, comparison: comparison ?? null }, null, 2), "utf8");
	fs.writeFileSync(mdPath, renderEvalReportMarkdown(report, comparison), "utf8");
	return { jsonPath, mdPath };
}
