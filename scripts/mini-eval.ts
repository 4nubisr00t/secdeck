import * as fs from "node:fs";
import * as path from "node:path";
import {
	type EvalRunObservation,
	type EvalSuiteReport,
	aggregateEvalSuiteReport,
	compareEvalReports,
	loadMiniBenchmark,
	saveEvalReportFiles,
	scoreTaskRun,
} from "../server/eval/mini-eval-engine.js";

function parseArgs(argv: string[]): Record<string, string> {
	const out: Record<string, string> = {};
	for (let i = 0; i < argv.length; i += 1) {
		const a = argv[i];
		if (!a.startsWith("--")) continue;
		const key = a.slice(2);
		const next = argv[i + 1];
		if (next && !next.startsWith("--")) {
			out[key] = next;
			i += 1;
		} else {
			out[key] = "true";
		}
	}
	return out;
}

async function runDryEval(manifestPath: string, runLabel: string, outDir: string, baselinePath?: string) {
	const manifest = loadMiniBenchmark(manifestPath);
	const results = manifest.tasks.map((task) => {
		// Deterministic synthetic dry-run verifying every scorer invariant offline
		const mockTranscript = task.milestones.map((m) => `${m.label}: ${m.keywords[0]}`).join("\n");
		const obs: EvalRunObservation = {
			taskId: task.id,
			transcriptText: mockTranscript,
			turnsUsed: Math.min(12, task.budget.maxTurns),
			tokensUsed: Math.min(42_000, Math.floor(task.budget.maxTokens * 0.45)),
			durationMs: 14_500,
			cacheHitRatio: 0.91,
			toolCalls: 14,
			toolErrors: 1,
			evidenceGateBlocks: 0,
		};
		return scoreTaskRun(task, obs);
	});

	const report = aggregateEvalSuiteReport({
		runLabel,
		manifest,
		mode: "dry-run",
		provider: "offline-harness",
		model: "deterministic-dry-run",
		results,
	});

	let comparison = null;
	if (baselinePath && fs.existsSync(baselinePath)) {
		const baseRaw = JSON.parse(fs.readFileSync(baselinePath, "utf8")) as { report?: EvalSuiteReport } & Partial<EvalSuiteReport>;
		const baseReport = (baseRaw.report ?? baseRaw) as EvalSuiteReport;
		if (Array.isArray(baseReport.results)) {
			comparison = compareEvalReports(baseReport, report);
		}
	}

	const saved = saveEvalReportFiles(outDir, report, comparison);
	console.log(`[mini-eval] mode=dry-run tasks=${report.summary.totalTasks} solved=${report.summary.solvedTasks}/${report.summary.totalTasks} avgMilestone=${(report.summary.avgMilestoneScore * 100).toFixed(1)}%`);
	console.log(`[mini-eval] report saved: ${saved.mdPath}`);
}

async function runLiveEval(opts: {
	manifestPath: string;
	runLabel: string;
	outDir: string;
	baseUrl: string;
	workspaceId: string;
	provider: string;
	model: string;
	limit?: number;
	baselinePath?: string;
}) {
	const manifest = loadMiniBenchmark(opts.manifestPath);
	const tasks = opts.limit ? manifest.tasks.slice(0, opts.limit) : manifest.tasks;
	const results = [];

	for (const task of tasks) {
		const startedAt = Date.now();
		console.log(`[mini-eval:live] running ${task.id} (${task.domain}/${task.topology})...`);
		try {
			const sessRes = await fetch(`${opts.baseUrl}/api/workspaces/${encodeURIComponent(opts.workspaceId)}/sessions`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: `Eval · ${task.id}`,
					roleProfile: task.topology === "multi_direction" ? "general" : "worker",
					provider: opts.provider || undefined,
					model: opts.model || undefined,
				}),
			});
			if (!sessRes.ok) throw new Error(`Create session failed: HTTP ${sessRes.status}`);
			const sessData = (await sessRes.json()) as { session: { id: string } };
			const sessionId = sessData.session.id;

			const promptRes = await fetch(`${opts.baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/prompt`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					message: `[Mini-Eval ${task.id} | Budget: ${task.budget.maxTurns} turns]\n${task.prompt}`,
				}),
				signal: AbortSignal.timeout(task.budget.timeoutSec * 1000),
			});
			const promptText = await promptRes.text();
			const tracesRes = await fetch(
				`${opts.baseUrl}/api/workspaces/${encodeURIComponent(opts.workspaceId)}/traces?limit=5`,
			).catch(() => null);
			const tracesJson = tracesRes && tracesRes.ok
				? ((await tracesRes.json()) as { traces?: Array<{ totalToolCalls: number; toolErrors: number; cacheHitRatio: number; inputTokens: number; outputTokens: number; evidenceGateBlocks: number }> })
				: { traces: [] };
			const latestTrace = tracesJson.traces?.[0];

			results.push(
				scoreTaskRun(task, {
					taskId: task.id,
					transcriptText: promptText,
					turnsUsed: Math.max(1, Math.ceil((latestTrace?.totalToolCalls ?? 1) / 2)),
					tokensUsed: (latestTrace?.inputTokens ?? 0) + (latestTrace?.outputTokens ?? 0),
					durationMs: Date.now() - startedAt,
					cacheHitRatio: latestTrace?.cacheHitRatio ?? 0,
					toolCalls: latestTrace?.totalToolCalls ?? 0,
					toolErrors: latestTrace?.toolErrors ?? 0,
					evidenceGateBlocks: latestTrace?.evidenceGateBlocks ?? 0,
					error: promptRes.ok ? null : `HTTP ${promptRes.status}`,
				}),
			);
		} catch (err) {
			results.push(
				scoreTaskRun(task, {
					taskId: task.id,
					transcriptText: "",
					turnsUsed: 0,
					tokensUsed: 0,
					durationMs: Date.now() - startedAt,
					cacheHitRatio: 0,
					toolCalls: 0,
					toolErrors: 0,
					timedOut: /timeout|abort/i.test(String(err)),
					error: err instanceof Error ? err.message : String(err),
				}),
			);
		}
	}

	const report = aggregateEvalSuiteReport({
		runLabel: opts.runLabel,
		manifest,
		mode: "live",
		provider: opts.provider || "default",
		model: opts.model || "default",
		results,
	});
	const saved = saveEvalReportFiles(opts.outDir, report, null);
	console.log(`[mini-eval:live] done! report saved: ${saved.mdPath}`);
}

const args = parseArgs(process.argv.slice(2));
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const manifestPath = args.manifest || path.join(rootDir, "evals", "mini_benchmark.json");
const outDir = args["out-dir"] || path.join(rootDir, "evals", "results");
const runLabel = args.label || "secdeck-m4";
const mode = args.mode === "live" ? "live" : "dry-run";

if (mode === "live") {
	if (!args.workspace) {
		console.error("Usage: npm run eval:mini -- --mode live --workspace <ws_id> [--base-url http://127.0.0.1:4100] [--provider ...] [--model ...]");
		process.exit(1);
	}
	await runLiveEval({
		manifestPath,
		runLabel,
		outDir,
		baseUrl: (args["base-url"] || "http://127.0.0.1:4100").replace(/\/$/, ""),
		workspaceId: args.workspace,
		provider: args.provider || "",
		model: args.model || "",
		limit: args.limit ? Number(args.limit) : undefined,
		baselinePath: args.baseline,
	});
} else {
	await runDryEval(manifestPath, runLabel, outDir, args.baseline);
}
