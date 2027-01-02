import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const layoutMod = await import("../client/src/components/ops/ops-layout.ts");
const stepsMod = await import("../client/src/components/ops/subwin/subwinSteps.ts");

test("m7b1.5-1: extractSolvingSteps extracts clean milestones, commands, and errors without LLM", () => {
	const messages = [
		{
			role: "assistant",
			timestamp: 1000,
			toolCalls: [
				{ id: "c1", name: "bash", argsText: JSON.stringify({ command: "cd /tmp/work && curl -sk https://example.ctf/func.js" }) },
				{ id: "c2", name: "bash", argsText: JSON.stringify({ command: "python3 -c 'import base64; print(base64.b64decode(\"NDQ1NTEy\"))'" }) },
				{ id: "c3", name: "board_commit_fact", argsText: JSON.stringify({ kind: "flag", title: "Pin1.5 flag" }) },
				{ id: "c4", name: "bash", argsText: JSON.stringify({ command: "cat /missing" }) },
				{ id: "c5", name: "send_message", argsText: JSON.stringify({ message: "Pin1.5 已结案，flag 已提交" }) },
			],
		},
		{ role: "toolResult", toolCallId: "c1", toolName: "bash", content: "const pin = 'NDQ1NTEy';" },
		{ role: "toolResult", toolCallId: "c2", toolName: "bash", content: "b'445512'" },
		{ role: "toolResult", toolCallId: "c3", toolName: "board_commit_fact", content: "ok" },
		{ role: "toolResult", toolCallId: "c4", toolName: "bash", isError: true, content: "No such file or directory" },
		{ role: "toolResult", toolCallId: "c5", toolName: "send_message", content: "delivered" },
	];

	const steps = stepsMod.extractSolvingSteps(messages);
	assert.equal(steps.length, 5);
	assert.match(steps[0].summary, /HTTP 请求 \/func\.js/);
	assert.match(steps[1].summary, /Base64 解码/);
	assert.equal(steps[2].kind, "milestone");
	assert.match(steps[2].summary, /Pin1\.5 flag/);
	assert.equal(steps[3].kind, "error");
	assert.equal(steps[3].isError, true);
	assert.equal(steps[4].kind, "report");
	assert.equal(stepsMod.extractSolvingSteps([]).length, 0);
	assert.equal(stepsMod.formatRunDuration(10_000, 75_000), "1m5s");
});

test("m7b1.5-2: legacy flag multi-spawn edges remap cleanly back to owning parent agent without mutating input", () => {
	const nodes = [
		{ id: "scope_root", node_type: "scope", label: "Root", status: "running", scope_id: "scope_root", parent_scope_id: null },
		{ id: "scope_r4", node_type: "scope", label: "R4", status: "completed", scope_id: "scope_root", parent_scope_id: "scope_root" },
		{ id: "agent_r4", node_type: "agent", label: "container-r4", status: "completed", scope_id: "scope_r4", subagent_run_id: "sub_r4", meta_json: '{"branch":true,"depth":1,"runId":"sub_r4"}' },
		{ id: "fact_uni", node_type: "finding", subtype: "flag", label: "unipickle flag", status: "confirmed", scope_id: "scope_r4", subagent_run_id: "sub_r4", meta_json: '{"fact":true,"kind":"flag","runId":"sub_r4"}' },
		{ id: "a_pin", node_type: "agent", label: "pin1.5", status: "completed", scope_id: "scope_r4", subagent_run_id: "sub_pin", meta_json: '{"branch":true,"depth":2,"runId":"sub_pin"}' },
		{ id: "a_echo", node_type: "agent", label: "echo", status: "completed", scope_id: "scope_r4", subagent_run_id: "sub_echo", meta_json: '{"branch":true,"depth":2,"runId":"sub_echo"}' },
		{ id: "a_web", node_type: "agent", label: "mon-super-web", status: "completed", scope_id: "scope_r4", subagent_run_id: "sub_web", meta_json: '{"branch":true,"depth":2,"runId":"sub_web"}' },
	] as any;
	const edges = [
		{ id: "e_pin", source_id: "fact_uni", target_id: "a_pin", relation: "spawns", meta_json: '{"edgeKind":"causal"}' },
		{ id: "e_echo", source_id: "fact_uni", target_id: "a_echo", relation: "spawns", meta_json: '{"edgeKind":"causal"}' },
		{ id: "e_web", source_id: "fact_uni", target_id: "a_web", relation: "spawns", meta_json: '{"edgeKind":"causal"}' },
		{ id: "e_msg_rev", source_id: "a_pin", target_id: "agent_r4", relation: "message", meta_json: '{"edgeKind":"message","count":1}' },
	] as any;

	const visible = layoutMod.selectVisibleScopedGraph({ nodes, edges }, "scope_r4", []);
	const spawnEdges = visible.edges.filter((e: any) => e.relation === "spawns");
	assert.equal(spawnEdges.length, 3);
	for (const e of spawnEdges) {
		assert.equal(e.source_id, "agent_r4", `spawn edge ${e.id} must remap from flag to parent container-r4`);
	}
	assert.equal(edges[0].source_id, "fact_uni", "input edge array must remain untouched");

	// Reverse message edges must not corrupt Dagre TB rank ordering or topology signature.
	const layout = layoutMod.computeFlowLayout(visible.nodes, visible.edges, "TB");
	assert.ok(layout.positions.get("agent_r4")!.y < layout.positions.get("a_pin")!.y, "TB: parent must sit above child despite reverse message edge");
	const sigWithMsg = layoutMod.computeTopologySignature(visible.nodes, visible.edges, "TB", 0);
	const sigNoMsg = layoutMod.computeTopologySignature(visible.nodes, visible.edges.filter((e: any) => e.relation !== "message"), "TB", 0);
	assert.equal(sigWithMsg, sigNoMsg, "message edges must not affect Dagre topology signature");
});

test("m7b1.5-3: node-launcher removes latestOwnFact hijack & run-session persists full body_md", () => {
	const launcherSrc = fs.readFileSync(path.join(REPO_ROOT, "server/agent-tree/node-launcher.ts"), "utf8");
	assert.equal(launcherSrc.includes("latestOwnFact"), false, "node-launcher must not auto-anchor new spawns onto a prior Fact");

	const sharedSrc = fs.readFileSync(path.join(REPO_ROOT, "server/agent-tree/shared.ts"), "utf8");
	assert.ok(sharedSrc.includes("bodyMd?: string"), "finalizeBoundNode must accept full bodyMd");
	assert.ok(sharedSrc.includes("patch.body_md"), "finalizeBoundNode must persist full body_md");

	const runSessionSrc = fs.readFileSync(path.join(REPO_ROOT, "server/agent-tree/run-session.ts"), "utf8");
	assert.ok(runSessionSrc.includes("finalizeBoundNode(ws.id, nodeId, finalStatus, cleanedSummary, summary)"), "run-session must pass full rawSummary");
});

test("m7b1.5-4: extractDecisiveCanvasSteps distills noise & injectExpandedDecisiveSteps splices causal chain", () => {
	const messages = [
		{
			role: "assistant",
			toolCalls: [
				{ id: "n1", name: "bash", argsText: JSON.stringify({ command: "ls -la /tmp/work; mkdir -p /tmp/x" }) },
				{ id: "n2", name: "bash", argsText: JSON.stringify({ command: "sed -n 1,80p ctf2b.py" }) },
				{ id: "k1", name: "bash", argsText: JSON.stringify({ command: "curl -sk https://t.ctf/func.js" }) },
				{ id: "k2", name: "bash", argsText: JSON.stringify({ command: "python3 -c 'import base64; print(base64.b64decode(\"NDQ1NTEy\"))'" }) },
				{ id: "k3", name: "bash", argsText: JSON.stringify({ command: "ctf2b.py call ctf2_submit_flag --flag CTF2{ok}" }) },
				{ id: "n3", name: "board_commit_fact", argsText: JSON.stringify({ kind: "flag", title: "Pin1.5 flag" }) },
			],
		},
		{ role: "toolResult", toolCallId: "n1", content: "total 0" },
		{ role: "toolResult", toolCallId: "n2", content: "#!/usr/bin/env python3" },
		{ role: "toolResult", toolCallId: "k1", content: "const pin = 'NDQ1NTEy'; fetch('/ASDFwetrasdfgbasoei11');" },
		{ role: "toolResult", toolCallId: "k2", content: "b'445512' /ASDFwetrasdfgbasoei11" },
		{ role: "toolResult", toolCallId: "k3", content: '{"accepted": true, "points": 1000}' },
		{ role: "toolResult", toolCallId: "n3", content: "ok" },
	];
	const decisive = stepsMod.extractDecisiveCanvasSteps(messages, 4);
	assert.equal(decisive.length, 3, "noise ls/sed/board_commit_fact must be dropped, keeping 3 breakthroughs");
	assert.deepEqual(decisive.map((d: any) => d.kicker), ["RECON", "DECODE", "SUBMIT"]);

	const nodes = [
		{ id: "a_pin", workspace_id: "w", session_id: "s", node_type: "agent", label: "pin1.5", status: "completed", scope_id: "sc", meta_json: '{"branch":true,"depth":2}' },
		{ id: "f_pin", workspace_id: "w", session_id: "s", node_type: "finding", subtype: "flag", label: "Pin1.5 flag", status: "confirmed", scope_id: "sc", meta_json: '{"fact":true,"kind":"flag"}' },
	] as any;
	const edges = [
		{ id: "e_cap", workspace_id: "w", source_id: "a_pin", target_id: "f_pin", relation: "captures", label: "", meta_json: "{}" },
	] as any;

	const spliced = layoutMod.injectExpandedDecisiveSteps(nodes, edges, ["a_pin"], { a_pin: decisive });
	assert.equal(spliced.nodes.length, 5, "3 virtual ◇ step nodes inserted");
	assert.ok(spliced.edges.some((e: any) => e.source_id === "a_pin" && e.target_id === "vstep_a_pin_1"));
	assert.ok(spliced.edges.some((e: any) => e.source_id === "vstep_a_pin_1" && e.target_id === "vstep_a_pin_2"));
	assert.ok(spliced.edges.some((e: any) => e.source_id === "vstep_a_pin_2" && e.target_id === "vstep_a_pin_3"));
	assert.ok(spliced.edges.some((e: any) => e.source_id === "vstep_a_pin_3" && e.target_id === "f_pin"), "final artifact must chain off last decisive step");
	assert.equal(edges[0].source_id, "a_pin", "original edges remain untouched");
});
