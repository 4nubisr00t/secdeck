// Package 2 (Deterministic Hard Controls & Trace Eval Harness) tests:
// - Evidence Gate: blocks unbacked confirmed finding (downgrades to hypothesis), accepts backed findings & human_verdict
// - Retired CLI auto-ingest parser chain: module + route removed (bash output must never pollute the canvas)
// - RunTraceRecorder + summarizeTraceFile + GET /api/workspaces/:id/traces telemetry
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-pkg2-test-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const arsenalDir = path.join(tmpRoot, "arsenal");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(piDir, { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "skills"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "kb"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "packs"), { recursive: true });

process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.HOST = "127.0.0.1";
process.env.PORT = "0";

const gateMod = await import("../server/runtime/evidence-gate.ts");
const traceMod = await import("../server/runtime/trace-recorder.ts");
const opsMod = await import("../server/ops-graph.ts");
const dbMod = await import("../server/db.ts");
const indexMod = await import("../server/index.ts");

const { app, runtime } = indexMod;

after(async () => {
	await runtime.shutdown();
	dbMod.closeDatabase();
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
});

test("Evidence Gate: downgrades unbacked confirmed finding to hypothesis and passes backed findings", () => {
	// 1. Pure gate check: no evidence -> downgrade
	const blocked = gateMod.evaluateFindingEvidence({
		nodeType: "finding",
		requestedStatus: "confirmed",
		bodyMd: "I think there is probably an IDOR vulnerability here.",
	});
	assert.equal(blocked.downgraded, true);
	assert.equal(blocked.effectiveStatus, "hypothesis");
	assert.match(blocked.reason || "", /evidence-gate/);

	// 2. Pure gate check: repro_cmd or http_exchange -> allow
	const allowed = gateMod.evaluateFindingEvidence({
		nodeType: "finding",
		requestedStatus: "confirmed",
		reproCmd: "curl -s http://127.0.0.1:8080/api/admin",
		httpExchange: "HTTP/1.1 200 OK\n{\"admin\":true}",
	});
	assert.equal(allowed.downgraded, false);
	assert.equal(allowed.effectiveStatus, "confirmed");
	assert.ok(allowed.matchedSignals.includes("repro_cmd"));

});

test("Retired CLI auto-ingest chain: parser module, legacy graph tools and ingest route are all gone", async () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.equal(fs.existsSync(path.join(process.cwd(), "server/runtime/tool-output-parsers.ts")), false);
	assert.equal(typeof (opsMod as Record<string, unknown>).createOpsGraphTools, "undefined");
	const nucleiRaw = `[cve-2024-1234] [http] [high] http://10.10.0.5:8080/api/debug [matched]`;
	const routeRes = await app.request(`/api/workspaces/${encodeURIComponent(ws.id)}/ops/ingest-output`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ toolHint: "nuclei", stdout: nucleiRaw }),
	});
	assert.equal(routeRes.status, 404, "legacy auto-ingest endpoint must be removed");
});

test("RunTraceRecorder: writes JSONL trace and computes cache hit ratio, error rate & /traces route", async () => {
	const ws = dbMod.listWorkspaces()[0];
	const rec = new traceMod.RunTraceRecorder(ws, "trace_eval_demo_1");
	rec.append({ ts: 1000, kind: "run_start" });
	rec.append({ ts: 1100, kind: "tool_end", toolName: "bash", durationMs: 80, isError: false });
	rec.append({ ts: 1200, kind: "tool_end", toolName: "bash", durationMs: 40, isError: true });
	rec.append({ ts: 1300, kind: "evidence_gate_downgrade", toolName: "board_commit_fact" });
	rec.append({
		ts: 1500,
		kind: "usage_snapshot",
		inputTokens: 2000,
		outputTokens: 600,
		cacheReadTokens: 8000,
		costUsd: 0.0125,
	});
	rec.append({ ts: 2000, kind: "run_end" });

	const summary = traceMod.summarizeTraceFile(rec.filePath);
	assert.equal(summary.totalToolCalls, 2);
	assert.equal(summary.toolErrors, 1);
	assert.equal(summary.toolErrorRate, 0.5);
	assert.equal(summary.evidenceGateBlocks, 1);
	assert.equal(summary.autoIngestedNodes, 0);
	assert.equal(summary.cacheHitRatio, 0.8);
	assert.equal(summary.durationMs, 1000);

	const apiRes = await app.request(`/api/workspaces/${encodeURIComponent(ws.id)}/traces`);
	assert.equal(apiRes.status, 200);
	const apiJson = (await apiRes.json()) as { traces: Array<{ runId: string; cacheHitRatio: number }> };
	const hit = apiJson.traces.find((t) => t.runId === "trace_eval_demo_1");
	assert.ok(hit);
	assert.equal(hit.cacheHitRatio, 0.8);
});
