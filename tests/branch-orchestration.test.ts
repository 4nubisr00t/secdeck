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

test("buildBranchProjection: walks multi-hop ancestors, prioritizes active hints and pinned capabilities, trims limits, and lists parallel siblings", () => {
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

	// Capabilities: pinned first, then verified, then plain; revoked must be excluded.
	const capPinned = dbMod.upsertCapabilityItem({
		workspace_id: ws.id,
		kind: "credential",
		holder: "admin",
		verb: "read",
		object: "/admin/users",
		value_summary: "admin:***",
		verified: false,
		pinned: true,
	});
	const capVerified = dbMod.upsertCapabilityItem({
		workspace_id: ws.id,
		kind: "session",
		holder: "cookie",
		verb: "impersonate",
		object: "session",
		value_summary: "PHPSESSID=***",
		verified: true,
		pinned: false,
	});
	const capPlain = dbMod.upsertCapabilityItem({
		workspace_id: ws.id,
		kind: "endpoint",
		holder: "anon",
		verb: "call",
		object: "/api/orders",
		value_summary: "list",
		verified: false,
		pinned: false,
	});
	dbMod.upsertCapabilityItem({
		workspace_id: ws.id,
		kind: "key",
		holder: "old",
		verb: "decrypt",
		object: "config",
		value_summary: "revoked",
		pinned: true,
		status: "revoked",
	});

	// Frontier cells.
	dbMod.upsertFrontierCell({
		workspace_id: ws.id,
		surface: "/api/orders",
		risk_area: "IDOR",
		vector: "GET",
		actor: "low",
		state: "untested",
	});
	dbMod.upsertFrontierCell({
		workspace_id: ws.id,
		surface: "/api/admin",
		risk_area: "BFLA",
		vector: "POST",
		actor: "low",
		state: "running",
	});
	dbMod.upsertFrontierCell({
		workspace_id: ws.id,
		surface: "/api/health",
		risk_area: "Sensitive data",
		state: "verified_clean",
	});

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

	assert.equal(full.capabilities.length, 3);
	assert.equal(full.capabilities[0].id, capPinned.id);
	assert.equal(full.capabilities[1].id, capVerified.id);
	assert.equal(full.capabilities[2].id, capPlain.id);
	assert.ok(full.capabilities.every((c) => c.status === "active"));

	assert.equal(full.frontier.length, 2);
	assert.ok(full.frontier.every((f) => f.state === "untested" || f.state === "running"));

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
		maxCapabilities: 2,
		maxFrontier: 1,
	});
	assert.deepEqual(
		trimmed.relatedNodes.map((n) => n.id),
		["bp_rel_new", "bp_asset"],
		"facts should be trimmed to the most recently updated maxFacts nodes",
	);
	assert.deepEqual(trimmed.findings.map((n) => n.id), ["bp_f_new", "bp_f_mid"]);
	assert.deepEqual(
		trimmed.capabilities.map((c) => c.id),
		[capPinned.id, capVerified.id],
	);
	assert.equal(trimmed.frontier.length, 1);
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
	dbMod.upsertCapabilityItem({
		workspace_id: ws.id,
		kind: "credential",
		holder: "admin",
		verb: "read",
		object: "/admin",
		value_summary: "admin:***",
		verified: true,
		pinned: true,
	});
	dbMod.upsertFrontierCell({
		workspace_id: ws.id,
		surface: "/login",
		risk_area: "SQLi",
		vector: "POST",
		actor: "anon",
		state: "untested",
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

	for (const section of ["人工 Hint", "已获能力账本", "当前节点血缘", "并行兄弟分支", "未测覆盖前沿"]) {
		assert.ok(prompt.includes(section), `prompt should include section: ${section}`);
	}
	assert.ok(prompt.includes("DO NOT fuzz network first"), "active human hint must be rendered");
	assert.ok(!prompt.includes("inactive secret hint"), "inactive hints must not be injected");
	assert.ok(prompt.includes("parallel-sibling"));
	assert.ok(prompt.includes("Parser Root"));
	assert.ok(prompt.includes("admin"));
	assert.ok(prompt.includes("/login"));
	assert.ok(prompt.includes("Child Fact"));
});

test("computeHotColdSets: keeps active lineage hot, folds converged cold clusters, and never folds protected nodes", () => {
	const ws = makeWorkspace();
	const session = makeSession(ws.id);
	const runningRun = dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: session.id,
		role: "live-branch",
		task: "live task",
		branch_node_id: "hc_run_bound",
	});

	// Active chain: root -> parent -> active -> output.
	dbMod.upsertOpsNode({ id: "hc_root", workspace_id: ws.id, node_type: "scope", label: "Root", status: "covered" });
	dbMod.upsertOpsNode({ id: "hc_parent", workspace_id: ws.id, node_type: "analysis", label: "Parent", status: "completed" });
	dbMod.upsertOpsNode({ id: "hc_active", workspace_id: ws.id, node_type: "intent", label: "Active Branch", status: "in_progress" });
	dbMod.upsertOpsNode({ id: "hc_output", workspace_id: ws.id, node_type: "analysis", label: "Active Output", status: "completed" });
	dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "hc_root", target_id: "hc_parent", relation: "spawns", label: "" });
	dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "hc_parent", target_id: "hc_active", relation: "spawns", label: "" });
	dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "hc_active", target_id: "hc_output", relation: "links", label: "" });

	// Non-active status but bound to a currently running subagent run: still hot.
	dbMod.upsertOpsNode({
		id: "hc_run_bound",
		workspace_id: ws.id,
		node_type: "analysis",
		label: "Run Bound",
		status: "completed",
		subagent_run_id: runningRun.id,
	});

	// Converged cold cluster under a common parent.
	dbMod.upsertOpsNode({ id: "hc_cold_parent", workspace_id: ws.id, node_type: "analysis", label: "Cold Parent", status: "completed" });
	for (const id of ["hc_cold_a", "hc_cold_b", "hc_cold_c"]) {
		dbMod.upsertOpsNode({ id, workspace_id: ws.id, node_type: "analysis", label: id, status: "completed" });
		dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "hc_cold_parent", target_id: id, relation: "links", label: "" });
	}

	// Protected nodes sharing the same parent.
	dbMod.upsertOpsNode({ id: "hc_finding", workspace_id: ws.id, node_type: "finding", label: "Finding", status: "completed" });
	dbMod.upsertOpsNode({ id: "hc_scope_other", workspace_id: ws.id, node_type: "scope", label: "Other Scope", status: "covered" });
	dbMod.upsertOpsNode({ id: "hc_confirmed", workspace_id: ws.id, node_type: "analysis", label: "Confirmed", status: "completed", human_verdict: "confirmed" });
	dbMod.upsertOpsNode({
		id: "hc_hinted",
		workspace_id: ws.id,
		node_type: "analysis",
		label: "Hinted",
		status: "completed",
		human_hints_json: JSON.stringify([{ id: "h", text: "keep me", author: "human", created_at: 1, active: true }]),
	});
	dbMod.upsertOpsNode({ id: "hc_report", workspace_id: ws.id, node_type: "report", label: "Report", status: "covered" });
	dbMod.upsertOpsNode({ id: "hc_group", workspace_id: ws.id, node_type: "group", label: "Group", status: "covered" });
	dbMod.upsertOpsNode({ id: "hc_grouped", workspace_id: ws.id, node_type: "analysis", label: "Grouped", status: "completed", group_id: "hc_group" });
	for (const id of ["hc_finding", "hc_confirmed", "hc_hinted", "hc_report"]) {
		dbMod.upsertOpsEdge({ workspace_id: ws.id, source_id: "hc_cold_parent", target_id: id, relation: "links", label: "" });
	}

	const nodes = dbMod.listOpsNodesByWorkspace(ws.id);
	const edges = dbMod.listOpsEdgesByWorkspace(ws.id);
	const sets = graphMod.computeHotColdSets(nodes, edges);

	for (const id of ["hc_root", "hc_parent", "hc_active", "hc_output", "hc_run_bound"]) {
		assert.ok(sets.hotIds.has(id), `${id} should be hot`);
	}
	for (const id of ["hc_cold_a", "hc_cold_b", "hc_cold_c"]) {
		assert.ok(!sets.hotIds.has(id), `${id} should not be hot`);
		assert.ok(sets.coldCandidateIds.has(id), `${id} should be a cold candidate`);
	}
	for (const id of [
		"hc_finding",
		"hc_scope_other",
		"hc_confirmed",
		"hc_hinted",
		"hc_report",
		"hc_group",
		"hc_grouped",
	]) {
		assert.ok(!sets.coldCandidateIds.has(id), `${id} must never enter cold candidates`);
	}

	const cluster = sets.coldClusters.find((c) => c.rootParentId === "hc_cold_parent");
	assert.ok(cluster, "cold cluster under hc_cold_parent should exist");
	assert.deepEqual(cluster.memberIds.slice().sort(), ["hc_cold_a", "hc_cold_b", "hc_cold_c"]);
	assert.ok(cluster.suggestedLabel.length > 0);
	assert.ok(!cluster.memberIds.includes("hc_finding"));
	assert.ok(!cluster.memberIds.includes("hc_confirmed"));
	assert.ok(!cluster.memberIds.includes("hc_hinted"));
	assert.ok(!cluster.memberIds.includes("hc_report"));
});
