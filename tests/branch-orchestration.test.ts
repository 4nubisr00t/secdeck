import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after, before } from "node:test";

// Isolate database into a temp WORKBENCH_DATA_DIR before importing config/db.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-branch-test-"));
process.env.WORKBENCH_DATA_DIR = tmpDir;

let dbMod: typeof import("../server/db.ts");
let graphMod: typeof import("../server/graph-projection.ts");

before(async () => {
	dbMod = await import("../server/db.ts");
	graphMod = await import("../server/graph-projection.ts");
});

after(() => {
	try {
		dbMod.db.close();
	} catch {
		/* ignore */
	}
	try {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
});

let workspaceSeq = 0;
function makeWorkspace() {
	workspaceSeq += 1;
	const root = path.join(tmpDir, "workspaces", `ws_${workspaceSeq}`);
	fs.mkdirSync(root, { recursive: true });
	return dbMod.insertWorkspace({
		name: `Branch Test ${workspaceSeq}`,
		slug: `branch-test-${workspaceSeq}`,
		root_dir: root,
	});
}

let sessionSeq = 0;
function makeSession(workspaceId: string) {
	sessionSeq += 1;
	const file = path.join(tmpDir, `session_${workspaceSeq}_${sessionSeq}.jsonl`);
	return dbMod.insertSession({
		workspace_id: workspaceId,
		title: `Branch Session ${sessionSeq}`,
		session_file: file,
	});
}

test("buildBranchProjection: walks multi-hop ancestors, prioritizes active hints, trims limits, and lists parallel siblings", () => {
	const ws = makeWorkspace();

	dbMod.upsertOpsNode({
		id: "bp_root",
		workspace_id: ws.id,
		node_type: "scope",
		label: "Root Scope",
		status: "covered",
		human_hints_json: JSON.stringify([
			{ id: "h_root", text: "root active hint", author: "human", created_at: 100, active: true },
			{ id: "h_root_off", text: "root inactive hint", author: "planner", created_at: 50, active: false },
		]),
	});
	dbMod.upsertOpsNode({
		id: "bp_mid",
		workspace_id: ws.id,
		node_type: "analysis",
		label: "Mid Node",
		status: "completed",
		domain_payload_json: JSON.stringify({ address: "0x401000", semantic_name: "parse_packet" }),
	});
	dbMod.upsertOpsNode({
		id: "bp_anchor",
		workspace_id: ws.id,
		node_type: "intent",
		label: "Anchor Node",
		status: "in_progress",
		human_hints_json: JSON.stringify([
			{ id: "h_anchor", text: "check stack canary first", author: "human", created_at: 200, active: true },
			{ id: "h_anchor_off", text: "stale guidance", author: "human", created_at: 300, active: false },
		]),
	});
	dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "bp_root", target_id: "bp_mid", relation: "spawns", label: "root-mid" });
	dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "bp_mid", target_id: "bp_anchor", relation: "spawns", label: "mid-anchor" });

	// Downstream facts and a related asset linked to an ancestor.
	dbMod.upsertOpsNode({ id: "bp_rel_old", workspace_id: ws.id, node_type: "analysis", label: "Old Rel", status: "completed", summary: "old" });
	dbMod.upsertOpsNode({ id: "bp_rel_new", workspace_id: ws.id, node_type: "analysis", label: "New Rel", status: "completed", summary: "new" });
	dbMod.upsertOpsNode({ id: "bp_asset", workspace_id: ws.id, node_type: "asset", label: "api.example.lab:8080", status: "covered" });
	dbMod.db.prepare("UPDATE ops_nodes SET updated_at = ? WHERE id = ?").run(1000, "bp_rel_old");
	dbMod.db.prepare("UPDATE ops_nodes SET updated_at = ? WHERE id = ?").run(3000, "bp_rel_new");
	dbMod.db.prepare("UPDATE ops_nodes SET updated_at = ? WHERE id = ?").run(2000, "bp_asset");
	dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "bp_anchor", target_id: "bp_rel_old", relation: "links", label: "" });
	dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "bp_anchor", target_id: "bp_rel_new", relation: "links", label: "" });
	dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "bp_mid", target_id: "bp_asset", relation: "targets", label: "" });

	// Findings (most recent first).
	const findingTimes: Array<[string, number]> = [
		["bp_f_old", 1000],
		["bp_f_mid", 2000],
		["bp_f_new", 3000],
	];
	for (const [id, ts] of findingTimes) {
		dbMod.upsertOpsNode({ id, workspace_id: ws.id, node_type: "finding", label: id, status: "verified_poc" });
		dbMod.db.prepare("UPDATE ops_nodes SET updated_at = ? WHERE id = ?").run(ts, id);
	}

	// Parallel sibling runs (only running should appear).
	const session = makeSession(ws.id);
	dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: session.id,
		role: "sibling-recon",
		task: "Enumerate /api endpoints on target and map id space",
		anchor_node_id: "bp_anchor",
		branch_node_id: "bp_branch_sibling",
	});
	const oldRun = dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: session.id,
		role: "old-run",
		task: "finished task",
		anchor_node_id: "bp_anchor",
		branch_node_id: "bp_branch_old",
	});
	dbMod.updateSubagentRun(oldRun.id, { status: "completed", ended_at: Date.now() });

	const full = graphMod.buildBranchProjection(ws.id, "bp_anchor");
	assert.deepEqual(
		full.ancestors.map((n) => n.id),
		["bp_root", "bp_mid", "bp_anchor"],
		"ancestors must be ordered from root to anchor across multiple hops",
	);
	const midNode = full.ancestors.find((n) => n.id === "bp_mid");
	assert.ok(midNode);
	assert.equal(midNode.domain_payload.address, "0x401000");
	const rootNode = full.ancestors.find((n) => n.id === "bp_root");
	assert.ok(rootNode);
	assert.equal(rootNode.human_hints.length, 2, "all hints (including inactive) are preserved on the node");

	assert.deepEqual(
		full.activeHints.map((h) => h.text).sort(),
		["check stack canary first", "root active hint"],
	);
	assert.ok(full.activeHints.every((h) => h.active === true));
	assert.ok(!full.activeHints.some((h) => h.text === "stale guidance" || h.text === "root inactive hint"));

	assert.equal("capabilities" in full, false, "retired capability ledger must not be projected");
	assert.equal("frontier" in full, false, "retired coverage frontier must not be projected");
	assert.equal(full.activeSiblingBranches.length, 1);
	const sibling = full.activeSiblingBranches[0];
	assert.equal(sibling.role, "sibling-recon");
	assert.equal(sibling.anchorNodeId, "bp_anchor");
	assert.equal(sibling.branchNodeId, "bp_branch_sibling");
	assert.ok(sibling.taskSummary.includes("Enumerate /api"));

	assert.equal(full.relatedNodes.length, 3);
	assert.equal(full.findings.length, 3);

	const trimmed = graphMod.buildBranchProjection(ws.id, "bp_anchor", {
		maxFacts: 2,
		maxFindings: 2,
	});
	assert.deepEqual(
		trimmed.relatedNodes.map((n) => n.id),
		["bp_rel_new", "bp_asset"],
		"facts should be trimmed to the most recently updated maxFacts nodes",
	);
	assert.deepEqual(trimmed.findings.map((n) => n.id), ["bp_f_new", "bp_f_mid"]);
});

test("renderBranchProjectionPrompt: includes key sections and active human hints", () => {
	const ws = makeWorkspace();
	dbMod.upsertOpsNode({
		id: "rp_root",
		workspace_id: ws.id,
		node_type: "analysis",
		label: "Parser Root",
		status: "in_progress",
		human_hints_json: JSON.stringify([
			{ id: "h1", text: "DO NOT fuzz network first", author: "human", created_at: 10, active: true },
			{ id: "h2", text: "inactive secret hint", author: "planner", created_at: 20, active: false },
		]),
	});
	const session = makeSession(ws.id);
	dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: session.id,
		role: "parallel-sibling",
		task: "Scan /login for SQLi",
		anchor_node_id: "rp_root",
		branch_node_id: "rp_branch",
	});
	dbMod.upsertOpsNode({
		id: "rp_child",
		workspace_id: ws.id,
		node_type: "analysis",
		label: "Child Fact",
		status: "completed",
		summary: "child fact summary",
	});
	dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "rp_root", target_id: "rp_child", relation: "links", label: "" });

	const projection = graphMod.buildBranchProjection(ws.id, "rp_root");
	const prompt = graphMod.renderBranchProjectionPrompt(projection);

	for (const section of ["人工 Hint", "当前节点血缘", "并行兄弟分支"]) {
		assert.ok(prompt.includes(section), `prompt should include section: ${section}`);
	}
	assert.ok(!prompt.includes("已获能力账本"), "retired capability ledger section must be gone");
	assert.ok(!prompt.includes("未测覆盖前沿"), "retired coverage frontier section must be gone");
	assert.ok(prompt.includes("DO NOT fuzz network first"), "active human hint must be rendered");
	assert.ok(!prompt.includes("inactive secret hint"), "inactive hints must not be injected");
	assert.ok(prompt.includes("parallel-sibling"));
	assert.ok(prompt.includes("Parser Root"));
	assert.ok(prompt.includes("board_commit_fact"), "projection should point writers to board_commit_fact");
	assert.ok(prompt.includes("Child Fact"));
});
