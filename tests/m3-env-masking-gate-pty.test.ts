// M3 Architecture Verification Suite:
// 1. Turn-0 Environment Fingerprint (zero-fork Host PATH scan, cached byte-identical static prefix)
// 2. KV-Cache-Friendly Board-Coupled Epoch Observation Masking (step-function stability + indicator preservation)
// 3. Execution-Backed EvidenceGate (live receipt ledger + disk artifact verification + strict mode)
// 4. Built-In Stateful PtySessionManager (real cross-turn persistent interactive REPL + expectRegex + cleanup)
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m3-test-"));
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

const envMod = await import("../server/env-fingerprint.ts");
const compactMod = await import("../server/compaction-guard.ts");
const gateMod = await import("../server/runtime/evidence-gate.ts");
const ptyMod = await import("../server/pty-session-manager.ts");
const turnCtxMod = await import("../server/runtime/turn-context.ts");
const dbMod = await import("../server/db.ts");
const indexMod = await import("../server/index.ts");

const { runtime } = indexMod;

after(async () => {
	await runtime.shutdown();
	dbMod.closeDatabase();
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
});

test("Turn-0 env fingerprint: fast zero-fork probe, byte-stable cache, and lean static prefix injection", () => {
	envMod.clearEnvFingerprintCache();
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);

	fs.writeFileSync(path.join(ws.root_dir, "chall.elf"), "ELF_STUB", "utf8");
	fs.writeFileSync(path.join(ws.root_dir, "solver.py"), "print(1)\n", "utf8");
	fs.writeFileSync(path.join(ws.root_dir, ".secret_hidden"), "ignore", "utf8");

	const fp1 = envMod.buildEnvFingerprintPrompt({
		workspaceRootDir: ws.root_dir,
		execBackend: "host",
	});
	const fp2 = envMod.buildEnvFingerprintPrompt({
		workspaceRootDir: ws.root_dir,
		execBackend: "host",
	});

	assert.equal(fp1, fp2, "Cached env fingerprint must be byte-identical to preserve LLM KV cache");
	assert.match(fp1, /<env_fingerprint backend="host"/);
	assert.match(fp1, /\bnode\b/, "node binary must be detected in host PATH");
	assert.match(fp1, /chall\.elf/);
	assert.match(fp1, /solver\.py/);
	assert.equal(fp1.includes(".secret_hidden"), false, "dot-files must be excluded");
	assert.ok(fp1.length < 520, `env fingerprint should stay compact (<520 chars), got ${fp1.length}`);

	const staticPrompt = turnCtxMod.buildStaticSystemAddendum({
		workspaceId: ws.id,
		roleProfileId: "worker",
		workspaceRootDir: ws.root_dir,
		execBackend: "host",
		includeBlackboard: true,
		toolpackManager: runtime.toolpackManager,
	});
	assert.match(staticPrompt, /<env_fingerprint backend="host"/);
	// M7A baseline: the builtin fallback discipline (with multi-skill / kb_catalog / three-state rules) plus the
	// static <kb_catalog> pointer are fixed-size, KV-cache-safe bytes. The lean budget is raised accordingly.
	assert.match(staticPrompt, /<kb_catalog>/);
	assert.ok(staticPrompt.length < 3600, `static addendum with fingerprint must stay lean, got ${staticPrompt.length}`);
});

test("Observation Masking: epoch-batched KV-cache stability + preserves spill paths and high-value indicators", () => {
	const makeToolResult = (idx: number): Record<string, unknown> => ({
		role: "toolResult",
		toolName: idx % 2 === 0 ? "bash" : "mcp__ghidra__get_decompilation",
		content: [
			{
				type: "text",
				text: [
					`Header line for run #${idx}`,
					idx === 2 ? "Found indicator: flag{m3_preserved_indicator}" : "noise line",
					idx === 3 ? "Spilled full output: G:\\pantest\\.scratch\\tool_outputs\\dump_3.txt" : "more noise",
					"x".repeat(3800),
				].join("\n"),
			},
		],
	});

	// 11 toolResults with keepRecent=6, batchSize=6 -> rawEligible=5 -> epochCutoff=0 (no masking yet)
	const msgs11 = Array.from({ length: 11 }, (_, i) => makeToolResult(i));
	const res11 = compactMod.applyEpochObservationMasking(msgs11, {
		keepRecentToolResults: 6,
		batchSize: 6,
		minBlockChars: 1600,
		minTotalRawChars: 10_000,
	});
	assert.equal(res11.stats.epochCutoff, 0);
	assert.equal(res11.stats.maskedCount, 0);

	// 12 toolResults -> rawEligible=6 -> epochCutoff=6 (first 6 large blocks masked!)
	const msgs12 = Array.from({ length: 12 }, (_, i) => makeToolResult(i));
	const res12 = compactMod.applyEpochObservationMasking(msgs12, {
		keepRecentToolResults: 6,
		batchSize: 6,
		minBlockChars: 1600,
		minTotalRawChars: 10_000,
	});
	assert.equal(res12.stats.epochCutoff, 6);
	assert.equal(res12.stats.maskedCount, 6);
	assert.ok(res12.stats.charsSaved > 18_000, `Expected >18000 chars saved, got ${res12.stats.charsSaved}`);

	// Verify high-value indicator & spill path survived inside masked stubs
	const masked2Text = ((res12.messages[2].content as Array<{ text: string }>)[0]).text;
	const masked3Text = ((res12.messages[3].content as Array<{ text: string }>)[0]).text;
	assert.match(masked2Text, /\[observation_masked tool="bash"/);
	assert.match(masked2Text, /flag\{m3_preserved_indicator\}/);
	assert.match(masked3Text, /\.scratch\\tool_outputs\\dump_3\.txt/);

	// Verify newest 6 toolResults remain 100% verbatim and input objects were NOT mutated
	const recentText = ((res12.messages[6].content as Array<{ text: string }>)[0]).text;
	assert.equal(recentText.startsWith("[observation_masked"), false);
	const orig0Text = ((msgs12[0].content as Array<{ text: string }>)[0]).text;
	assert.equal(orig0Text.startsWith("[observation_masked"), false, "original input messages must never be mutated");

	// KV Cache Prefix Stability check: adding 2 more toolResults (14 total) keeps epochCutoff=6,
	// so messages[0..5] remain 100% byte-identical!
	const msgs14 = Array.from({ length: 14 }, (_, i) => makeToolResult(i));
	const res14 = compactMod.applyEpochObservationMasking(msgs14, {
		keepRecentToolResults: 6,
		batchSize: 6,
		minBlockChars: 1600,
		minTotalRawChars: 10_000,
	});
	assert.equal(res14.stats.epochCutoff, 6);
	assert.equal(JSON.stringify(res14.messages.slice(0, 6)), JSON.stringify(res12.messages.slice(0, 6)));
});

test("Execution-Backed EvidenceGate: blocks unbacked strict verified_poc, passes with live receipt or disk artifact", () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);
	gateMod.clearExecutionReceipts(ws.id);

	// 1. Strict mode with fake LLM reproCmd but ZERO real execution receipts -> downgraded!
	const fakeClaim = gateMod.evaluateFindingEvidence({
		nodeType: "finding",
		requestedStatus: "verified_poc",
		workspaceId: ws.id,
		sessionId: "ses_gate_1",
		requireExecutionReceipt: true,
		reproCmd: "curl -s http://127.0.0.1:9999/admin",
		bodyMd: "HTTP/1.1 200 OK\nflag{hallucinated}",
	});
	assert.equal(fakeClaim.downgraded, true);
	assert.equal(fakeClaim.effectiveStatus, "hypothesis");
	assert.match(fakeClaim.reason || "", /严格执行回执门禁拦截/);

	// 2. Existing non-empty disk artifact satisfies strict mode
	const proofFile = path.join(ws.root_dir, "poc_proof.txt");
	fs.writeFileSync(proofFile, "HTTP/1.1 200 OK\nreal_output", "utf8");
	const artifactBacked = gateMod.evaluateFindingEvidence({
		nodeType: "finding",
		requestedStatus: "verified_poc",
		workspaceId: ws.id,
		sessionId: "ses_gate_1",
		requireExecutionReceipt: true,
		artifactPath: proofFile,
	});
	assert.equal(artifactBacked.downgraded, false);
	assert.equal(artifactBacked.effectiveStatus, "verified_poc");
	assert.ok(artifactBacked.matchedSignals.includes("existing_artifact_file"));

	// 3. Real non-error tool execution receipt satisfies strict mode and binds receiptId
	const receipt = gateMod.recordToolExecutionReceipt({
		workspaceId: ws.id,
		sessionId: "ses_gate_1",
		toolName: "bash",
		argsPreview: "curl -s http://127.0.0.1:9999/admin",
		outputText: "HTTP/1.1 200 OK\n{\"role\":\"admin\"}",
		isError: false,
	});
	assert.ok(receipt);

	const receiptBacked = gateMod.evaluateFindingEvidence({
		nodeType: "finding",
		requestedStatus: "verified_poc",
		workspaceId: ws.id,
		sessionId: "ses_gate_1",
		requireExecutionReceipt: true,
		reproCmd: "curl -s http://127.0.0.1:9999/admin",
	});
	assert.equal(receiptBacked.downgraded, false);
	assert.equal(receiptBacked.effectiveStatus, "verified_poc");
	assert.equal(receiptBacked.receiptId, receipt.id);
	assert.ok(receiptBacked.matchedSignals.includes("execution_receipt"));
});

test("PtySessionManager: real cross-turn stateful interactive REPL with expectRegex and clean teardown", async () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);
	const mgr = new ptyMod.PtySessionManager();

	try {
		// Launch a real interactive Node REPL (guaranteed available on every platform)
		const started = await mgr.startSession({
			ws,
			sessionId: "ses_pty_m3",
			command: "node -i",
			label: "node-repl-test",
			waitMs: 1200,
		});
		assert.equal(started.summary.status, "running");
		assert.ok(started.summary.id.startsWith("pty_"));
		assert.equal(fs.existsSync(started.summary.logPath), true);

		// Turn 1: mutate in-process variable state
		const turn1 = await mgr.sendInput({
			ptyId: started.summary.id,
			input: "const m3_magic = 40 + 2;",
			waitMs: 1500,
		});
		assert.equal(turn1.ok, true);

		// Turn 2: verify state persisted across turns using expectRegex early wakeup
		const turn2 = await mgr.sendInput({
			ptyId: started.summary.id,
			input: 'console.log("STATE_RESULT=" + m3_magic);',
			waitMs: 4000,
			expectRegex: "STATE_RESULT=42",
		});
		assert.equal(turn2.ok, true);
		assert.equal(turn2.matchedExpect, true);
		assert.match(turn2.delta, /STATE_RESULT=42/);

		// List active sessions
		const listed = mgr.listSessions("ses_pty_m3");
		assert.equal(listed.length, 1);
		assert.equal(listed[0].status, "running");

		// Stop & verify clean teardown
		const stopped = mgr.stopSession(started.summary.id);
		assert.equal(stopped.ok, true);
		assert.equal(stopped.summary?.status, "stopped");

		const afterStop = await mgr.sendInput({
			ptyId: started.summary.id,
			input: "1+1",
			waitMs: 300,
		});
		assert.equal(afterStop.ok, false);
	} finally {
		mgr.shutdown();
	}
});
