import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-export-test-"));
process.env.WORKBENCH_DATA_DIR = tempHome;
process.env.PI_CODING_AGENT_DIR = path.join(tempHome, "pi-agent");

const dbMod = await import("../server/db.js");
const exporterMod = await import("../server/session-exporter.js");

after(() => {
	try {
		dbMod.closeDatabase();
	} catch {
		/* ignore */
	}
	try {
		fs.rmSync(tempHome, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
});

test("session exporter: renders markdown, html, json, and jsonl with subagents, ops graph, and SHA-256", async () => {
	dbMod.applySchemaMigrations();

	const wsDir = path.join(tempHome, "ws-export");
	fs.mkdirSync(wsDir, { recursive: true });
	const ws = dbMod.insertWorkspace({
		id: "ws_export_test",
		name: "CTF Finals 2026",
		slug: "ctf-finals-2026",
		description: "Competition log export test",
		root_dir: wsDir,
		target_source_dir: "",
		approval_mode: "supervised",
		exec_backend: "host",
		exec_config_json: "{}",
	});

	const mainSessionFile = path.join(wsDir, "main.jsonl");
	const subSessionFile = path.join(wsDir, "sub.jsonl");

	const mainJsonl = [
		JSON.stringify({
			type: "message",
			timestamp: 1798290000000,
			message: { role: "user", content: "Audit the target service and prepare evidence." },
		}),
		JSON.stringify({
			type: "message",
			timestamp: 1798290005000,
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Step 1: inspect routes and dispatch verifier subagent." },
					{
						type: "toolCall",
						id: "tc_1",
						name: "spawn_subagent",
						arguments: { role: "route-auditor", task: "Inspect routes" },
					},
					{ type: "text", text: "Dispatched subagent to audit routes." },
				],
			},
		}),
		JSON.stringify({
			type: "message",
			timestamp: 1798290010000,
			message: {
				role: "toolResult",
				toolName: "spawn_subagent",
				isError: false,
				content: [{ type: "text", text: "Subagent finished with 1 finding." }],
			},
		}),
	].join("\n");
	fs.writeFileSync(mainSessionFile, `${mainJsonl}\n`, "utf8");

	const subJsonl = [
		JSON.stringify({
			type: "message",
			timestamp: 1798290006000,
			message: { role: "user", content: "Inspect routes <script>alert(1)</script>" },
		}),
		JSON.stringify({
			type: "message",
			timestamp: 1798290007000,
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Checking route authorization middleware." },
					{ type: "toolCall", id: "sub_tc_1", name: "read", arguments: { path: "server.mjs" } },
					{ type: "text", text: "Confirmed missing owner check in GET /api/orders/:id." },
				],
			},
		}),
		JSON.stringify({
			type: "message",
			timestamp: 1798290008000,
			message: {
				role: "toolResult",
				toolName: "read",
				isError: false,
				content: [{ type: "text", text: "app.get('/api/orders/:id', ...)" }],
			},
		}),
	].join("\n");
	fs.writeFileSync(subSessionFile, `${subJsonl}\n`, "utf8");

	const session = dbMod.insertSession({
		id: "ses_export_1",
		workspace_id: ws.id,
		title: "Finals Web Challenge #1",
		session_file: mainSessionFile,
		provider: "helunox",
		model: "gpt-6.3-astra",
		thinking_level: "high",
		role_profile: "general",
	});

	const subRun = dbMod.insertSubagentRun({
		id: "sub_export_1",
		workspace_id: ws.id,
		parent_session_id: session.id,
		role: "route-auditor",
		task: "Inspect routes and confirm auth checks",
		provider: "helunox",
		model: "gpt-6.2-sol",
		status: "completed",
		session_file: subSessionFile,
		spawn_mode: "verify",
	});
	dbMod.updateSubagentRun(subRun.id, {
		status: "completed",
		summary: "Confirmed IDOR on /api/orders/:id",
		ended_at: Date.now(),
	});

	dbMod.upsertOpsNode({
		id: "finding_export_1",
		workspace_id: ws.id,
		session_id: session.id,
		node_type: "finding",
		subtype: "idor",
		label: "IDOR on GET /api/orders/:id",
		status: "confirmed",
		severity: "high",
		summary: "Missing ownerId comparison",
	});

	// 1. Full Markdown export
	const md = exporterMod.exportSessionBundle(session.id, { format: "markdown" });
	assert.ok(md.filename.endsWith(".md"));
	assert.ok(md.content.startsWith("# Finals Web Challenge #1"));
	assert.ok(md.content.includes("Ops Graph Summary / 作战图谱摘要"));
	assert.ok(md.content.includes("IDOR on GET /api/orders/:id"));
	assert.ok(md.content.includes("Subagent Logs / 子代理完整日志 (1)"));
	assert.ok(md.content.includes("Subagent #1: route-auditor (`sub_export_1`)"));
	assert.ok(md.content.includes("Checking route authorization middleware."));
	assert.ok(md.content.includes("app.get('/api/orders/:id', ...)"));
	assert.ok(md.content.includes(`SHA-256: \`${md.stats.sha256}\``));
	assert.equal(md.stats.mainMessages, 3);
	assert.equal(md.stats.subagentCount, 1);
	assert.equal(md.stats.subagentMessages, 3);
	assert.equal(md.stats.toolCalls, 2);
	assert.equal(md.stats.opsNodes, 1);

	// 2. Slim Markdown export (no subagents, no thinking, no tool outputs, no ops graph)
	const slim = exporterMod.exportSessionBundle(session.id, {
		format: "markdown",
		includeSubagents: false,
		includeThinking: false,
		includeToolOutputs: false,
		includeOpsGraph: false,
	});
	assert.ok(!slim.content.includes("Subagent Logs / 子代理完整日志"));
	assert.ok(!slim.content.includes("Step 1: inspect routes"));
	assert.ok(!slim.content.includes("Subagent finished with 1 finding."));
	assert.ok(!slim.content.includes("Ops Graph Summary"));

	// 3. Structured JSON export
	const jsonRes = exporterMod.exportSessionBundle(session.id, { format: "json" });
	assert.ok(jsonRes.filename.endsWith(".json"));
	const parsed = JSON.parse(jsonRes.content) as {
		schemaVersion: string;
		integritySha256: string;
		messages: unknown[];
		subagents: Array<{ run: { id: string }; messages: unknown[] }>;
		opsGraphSummary: unknown[];
	};
	assert.equal(parsed.schemaVersion, "secdeck-log-export/v1");
	assert.equal(parsed.integritySha256.length, 64);
	assert.equal(parsed.messages.length, 3);
	assert.equal(parsed.subagents.length, 1);
	assert.equal(parsed.subagents[0].run.id, "sub_export_1");
	assert.equal(parsed.subagents[0].messages.length, 3);
	assert.equal(parsed.opsGraphSummary.length, 1);

	// 4. Raw JSONL export
	const jsonlRes = exporterMod.exportSessionBundle(session.id, { format: "jsonl" });
	assert.ok(jsonlRes.filename.endsWith(".jsonl"));
	const jsonlLines = jsonlRes.content.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
	assert.equal(jsonlLines.length, 1 + 3 + 3);
	assert.equal(jsonlLines[0].type, "export_meta");
	assert.equal(jsonlLines[1].exportSource, "main");
	assert.equal(jsonlLines[4].exportSource, "subagent");
	assert.equal(jsonlLines[4].subagentRunId, "sub_export_1");

	// 5. Printable HTML export (escapes HTML tags safely)
	const htmlRes = exporterMod.exportSessionBundle(session.id, { format: "html" });
	assert.ok(htmlRes.filename.endsWith(".html"));
	assert.ok(htmlRes.content.includes("<!doctype html>"));
	assert.ok(htmlRes.content.includes("@media print"));
	assert.ok(htmlRes.content.includes("window.print()"));
	assert.ok(!htmlRes.content.includes("<script>alert(1)</script>"), "must escape raw script tags");
	assert.ok(htmlRes.content.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

	// 6. Single subagent export
	const subMd = exporterMod.exportSubagentBundle(subRun.id, { format: "markdown" });
	assert.ok(subMd.filename.includes("subagent_route-auditor"));
	assert.ok(subMd.content.includes("Confirmed missing owner check in GET /api/orders/:id."));
	assert.equal(subMd.stats.subagentMessages, 3);
});
