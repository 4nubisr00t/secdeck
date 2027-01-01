import * as fs from "node:fs";
import * as path from "node:path";
import type { WorkspaceRow } from "../db.js";
import { getWorkspaceMetaDir } from "../workspace-manager.js";

export type TraceEventKind =
	| "run_start"
	| "tool_start"
	| "tool_end"
	| "evidence_gate_downgrade"
	| "auto_ingest"
	| "usage_snapshot"
	| "run_end";

export interface TraceRecord {
	ts: number;
	runId: string;
	kind: TraceEventKind;
	toolName?: string;
	durationMs?: number;
	isError?: boolean;
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
	costUsd?: number;
	detail?: Record<string, unknown>;
}

export interface TraceSummary {
	runId: string;
	filePath: string;
	startedAt: number | null;
	endedAt: number | null;
	durationMs: number;
	totalToolCalls: number;
	toolErrors: number;
	toolErrorRate: number;
	evidenceGateBlocks: number;
	autoIngestedNodes: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheHitRatio: number;
	costUsd: number;
	topTools: Array<{ name: string; count: number; errors: number }>;
}

export function getWorkspaceTracesDir(ws: Pick<WorkspaceRow, "root_dir">): string {
	const dir = path.join(getWorkspaceMetaDir(ws), "traces");
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

export class RunTraceRecorder {
	readonly filePath: string;

	constructor(
		ws: Pick<WorkspaceRow, "root_dir">,
		readonly runId: string,
	) {
		const safeId = runId.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80) || "trace";
		this.filePath = path.join(getWorkspaceTracesDir(ws), `${safeId}.trace.jsonl`);
	}

	append(record: Omit<TraceRecord, "ts" | "runId"> & { ts?: number }): TraceRecord {
		const full: TraceRecord = {
			ts: record.ts ?? Date.now(),
			runId: this.runId,
			...record,
		};
		try {
			fs.appendFileSync(this.filePath, `${JSON.stringify(full)}\n`, "utf8");
		} catch (err) {
			console.warn("[trace-recorder] failed to append trace record", err instanceof Error ? err.message : String(err));
		}
		return full;
	}
}

export function summarizeTraceFile(filePath: string): TraceSummary {
	const runId = path.basename(filePath).replace(/\.trace\.jsonl$/, "");
	let raw = "";
	try {
		raw = fs.readFileSync(filePath, "utf8");
	} catch {
		return {
			runId,
			filePath,
			startedAt: null,
			endedAt: null,
			durationMs: 0,
			totalToolCalls: 0,
			toolErrors: 0,
			toolErrorRate: 0,
			evidenceGateBlocks: 0,
			autoIngestedNodes: 0,
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheHitRatio: 0,
			costUsd: 0,
			topTools: [],
		};
	}

	let startedAt: number | null = null;
	let endedAt: number | null = null;
	let totalToolCalls = 0;
	let toolErrors = 0;
	let evidenceGateBlocks = 0;
	let autoIngestedNodes = 0;
	let inputTokens = 0;
	let outputTokens = 0;
	let cacheReadTokens = 0;
	let costUsd = 0;
	const toolCounts = new Map<string, { count: number; errors: number }>();

	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		let rec: TraceRecord;
		try {
			rec = JSON.parse(trimmed) as TraceRecord;
		} catch {
			continue;
		}
		if (startedAt === null || rec.ts < startedAt) startedAt = rec.ts;
		if (endedAt === null || rec.ts > endedAt) endedAt = rec.ts;

		if (rec.kind === "tool_end") {
			totalToolCalls += 1;
			if (rec.isError) toolErrors += 1;
			const name = rec.toolName || "unknown";
			const entry = toolCounts.get(name) ?? { count: 0, errors: 0 };
			entry.count += 1;
			if (rec.isError) entry.errors += 1;
			toolCounts.set(name, entry);
		} else if (rec.kind === "evidence_gate_downgrade") {
			evidenceGateBlocks += 1;
		} else if (rec.kind === "auto_ingest") {
			autoIngestedNodes += Number(rec.detail?.nodesUpserted ?? 0);
		} else if (rec.kind === "usage_snapshot") {
			inputTokens = Math.max(inputTokens, Number(rec.inputTokens ?? 0));
			outputTokens = Math.max(outputTokens, Number(rec.outputTokens ?? 0));
			cacheReadTokens = Math.max(cacheReadTokens, Number(rec.cacheReadTokens ?? 0));
			costUsd = Math.max(costUsd, Number(rec.costUsd ?? 0));
		}
	}

	const totalPromptTokens = inputTokens + cacheReadTokens;
	const topTools = Array.from(toolCounts.entries())
		.map(([name, stats]) => ({ name, count: stats.count, errors: stats.errors }))
		.sort((a, b) => b.count - a.count)
		.slice(0, 8);

	return {
		runId,
		filePath,
		startedAt,
		endedAt,
		durationMs: startedAt !== null && endedAt !== null ? Math.max(0, endedAt - startedAt) : 0,
		totalToolCalls,
		toolErrors,
		toolErrorRate: totalToolCalls > 0 ? Number((toolErrors / totalToolCalls).toFixed(3)) : 0,
		evidenceGateBlocks,
		autoIngestedNodes,
		inputTokens,
		outputTokens,
		cacheReadTokens,
		cacheHitRatio: totalPromptTokens > 0 ? Number((cacheReadTokens / totalPromptTokens).toFixed(3)) : 0,
		costUsd: Number(costUsd.toFixed(6)),
		topTools,
	};
}

export function listWorkspaceTraces(ws: Pick<WorkspaceRow, "root_dir">, limit = 30): TraceSummary[] {
	const dir = path.join(getWorkspaceMetaDir(ws), "traces");
	if (!fs.existsSync(dir)) return [];
	const files = fs
		.readdirSync(dir)
		.filter((f) => f.endsWith(".trace.jsonl"))
		.map((f) => {
			const full = path.join(dir, f);
			const mtime = fs.statSync(full).mtimeMs;
			return { full, mtime };
		})
		.sort((a, b) => b.mtime - a.mtime)
		.slice(0, limit);
	return files.map((f) => summarizeTraceFile(f.full));
}
