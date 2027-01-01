import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";

// 1. Isolate database into a temp WORKBENCH_DATA_DIR before importing config/db.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-canvas-test-"));
process.env.WORKBENCH_DATA_DIR = tmpDir;
const dbFile = path.join(tmpDir, "workbench.db");

// 2. Pre-create a legacy SQLite file (old ops_nodes / subagent_runs without canvas columns)
//    so the real startup migration path is exercised.
fs.mkdirSync(tmpDir, { recursive: true });
const legacyDb = new DatabaseSync(dbFile);
legacyDb.exec(`
  CREATE TABLE ops_nodes (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    node_type TEXT NOT NULL,
    subtype TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    severity TEXT,
    priority TEXT,
    summary TEXT NOT NULL DEFAULT '',
    body_md TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE subagent_runs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    parent_session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    task TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    status TEXT NOT NULL,
    session_file TEXT,
    summary TEXT,
    error TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER
  );
`);
legacyDb.close();

const dbMod = await import("../server/db.ts");
const opsMod = await import("../server/ops-graph.ts");
const boardMod = await import("../server/board-protocol.ts");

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
		name: `Canvas Test ${workspaceSeq}`,
		slug: `canvas-test-${workspaceSeq}`,
		root_dir: root,
	});
}

test("migration: legacy SQLite is upgraded in place and migrations are idempotent", () => {
	const opsCols = (dbMod.db.prepare("PRAGMA table_info(ops_nodes)").all() as Array<{ name: string }>).map(
		(c) => c.name,
	);
	for (const col of [
		"subagent_run_id",
		"branch_session_id",
		"group_id",
		"is_collapsed",
		"human_verdict",
		"human_hints_json",
		"domain_payload_json",
	]) {
		assert.ok(opsCols.includes(col), `ops_nodes should gain column ${col}`);
	}
	const subCols = (dbMod.db.prepare("PRAGMA table_info(subagent_runs)").all() as Array<{ name: string }>).map(
		(c) => c.name,
	);
	for (const col of ["anchor_node_id", "branch_node_id", "spawn_mode"]) {
		assert.ok(subCols.includes(col), `subagent_runs should gain column ${col}`);
	}
	const tableNames = (
		dbMod.db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index')").all() as Array<{
			name: string;
		}>
	).map((r) => r.name);
	assert.ok(tableNames.includes("capability_ledger"));
	assert.ok(tableNames.includes("coverage_frontier"));
	assert.ok(tableNames.includes("idx_coverage_frontier_unique"));

	// Running the migration helper repeatedly must be a no-op with no errors.
	assert.doesNotThrow(() => dbMod.applySchemaMigrations());
	assert.doesNotThrow(() => dbMod.applySchemaMigrations());

	// Legacy rows survive the migration with safe defaults.
	const ws = makeWorkspace();
	const now = Date.now();
	dbMod.db
		.prepare(
			"INSERT INTO ops_nodes (id, workspace_id, node_type, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
		)
		.run("legacy_node_1", ws.id, "asset", "legacy host", now, now);
	const legacy = dbMod.getOpsNodeById("legacy_node_1");
	assert.ok(legacy);
	assert.equal(legacy.human_verdict, "unreviewed");
	assert.equal(legacy.human_hints_json, "[]");
	assert.equal(legacy.domain_payload_json, "{}");
	assert.equal(legacy.is_collapsed, 0);
	assert.equal(legacy.group_id, null);
});

test("board_commit_fact: commits fact node + edge + mirror + delta broadcast, and merges incrementally", () => {
	const ws = makeWorkspace();
	const events: Array<Record<string, unknown>> = [];
	const manager = new opsMod.OpsGraphManager();
	const first = boardMod.commitBoardFact({
		workspaceId: ws.id,
		sessionId: "sess_1",
		kind: "vuln",
		title: "parse_packet overflow",
		description: "stack canary bypassed",
		doc: "int x = read(fd, buf, n); // repro",
		tags: ["stack", "overflow"],
		artifacts: ["src/parser.c:42"],
		verified: true,
		opsGraph: manager,
		broadcast: (ev) => events.push(ev as Record<string, unknown>),
	});
	const node = dbMod.getOpsNodeById(first.nodeId);
	assert.ok(node);
	assert.equal(node!.node_type, "finding");
	assert.equal(node!.subtype, "vuln");
	assert.equal(node!.label, "parse_packet overflow");
	assert.equal(node!.summary, "stack canary bypassed");
	assert.equal(node!.body_md, "int x = read(fd, buf, n); // repro");
	const meta = JSON.parse(node!.meta_json) as Record<string, unknown>;
	assert.equal(meta.fact, true);
	assert.equal(meta.kind, "vuln");
	assert.equal(meta.closure_state, "confirmed");
	assert.deepEqual(meta.tags, ["stack", "overflow"]);
	const domain = JSON.parse(node!.domain_payload_json) as Record<string, unknown>;
	assert.equal(domain.source_ref, "src/parser.c:42");
	assert.ok(fs.existsSync(first.factPath), "board fact must be mirrored to disk");
	const docBefore = boardMod.readBoardFactDoc(first.nodeId);
	assert.ok(docBefore);
	assert.equal(docBefore!.doc, "int x = read(fd, buf, n); // repro");

	const edge = dbMod.listOpsEdgesByWorkspace(ws.id).find((e) => e.target_id === first.nodeId);
	assert.ok(edge, "fact node must be anchored under the scope root");
	assert.equal(edge!.source_id, manager.getScopeRootId(ws.id));
	assert.equal(edge!.relation, "proves");
	assert.ok(events.some((e) => e.type === "ops_graph_delta" && Array.isArray((e.patch as Record<string, unknown>).upsertNodes)));
	assert.ok(events.some((e) => e.type === "board_fact_committed" && e.nodeId === first.nodeId));

	// Re-committing the same fact increments revision in place instead of creating a duplicate.
	const second = boardMod.commitBoardFact({
		workspaceId: ws.id,
		sessionId: "sess_1",
		kind: "vuln",
		title: "parse_packet overflow",
		description: "stack canary bypassed (reverified)",
		verified: true,
		opsGraph: manager,
	});
	assert.equal(second.nodeId, first.nodeId);
	assert.ok(second.boardRev > first.boardRev);
	const updated = dbMod.getOpsNodeById(first.nodeId);
	assert.equal(updated!.summary, "stack canary bypassed (reverified)");

	const recalled = boardMod.recallBoardFacts(ws.id, "stack overflow");
	assert.ok(recalled.some((n) => n.id === first.nodeId));
});

test("ops repo grouping: setOpsNodeGroup binds members and setOpsGroupCollapsed toggles collapse", () => {
	const ws = makeWorkspace();
	for (const [id, label] of [["grp_node_a", "crypto_init"], ["grp_node_b", "crypto_verify"]]) {
		dbMod.upsertOpsNode({ id, workspace_id: ws.id, node_type: "analysis", label, subtype: "decompiler", status: "pending" });
	}
	dbMod.upsertOpsNode({
		id: "group_crypto",
		workspace_id: ws.id,
		node_type: "group",
		label: "Crypto Cluster",
		summary: "All crypto routines",
		status: "covered",
		is_collapsed: 1,
		meta: { memberIds: ["grp_node_a", "grp_node_b"], memberCount: 2 },
	});
	const updated = dbMod.setOpsNodeGroup(["grp_node_a", "grp_node_b"], "group_crypto");
	assert.equal(updated.length, 2);
	assert.equal(dbMod.getOpsNodeById("grp_node_a")?.group_id, "group_crypto");
	assert.equal(dbMod.getOpsNodeById("grp_node_b")?.group_id, "group_crypto");
	assert.equal(dbMod.getOpsNodeById("group_crypto")?.is_collapsed, 1);
	assert.equal(dbMod.setOpsGroupCollapsed("group_crypto", false)?.is_collapsed, 0);
	assert.equal(dbMod.setOpsGroupCollapsed("group_crypto", true)?.is_collapsed, 1);

	const snapshot = new opsMod.OpsGraphManager().getWorkspaceGraph(ws.id);
	assert.equal(snapshot.stats.groupsTotal, 1);
});

test("node-level hints and human verdicts are appended and reflected in snapshot stats", () => {
	const ws = makeWorkspace();
	const manager = new opsMod.OpsGraphManager();
	dbMod.upsertOpsNode({
		id: "hint_node",
		workspace_id: ws.id,
		node_type: "analysis",
		label: "hint target",
	});

	const afterHuman = dbMod.appendOpsNodeHint("hint_node", { text: "operator: check stack canary", author: "human" });
	assert.ok(afterHuman);
	const afterPlanner = dbMod.appendOpsNodeHint("hint_node", { text: "planner: try fmt string", author: "planner" });
	assert.ok(afterPlanner);
	const hints = JSON.parse(afterPlanner.human_hints_json) as Array<{
		id: string;
		text: string;
		author: string;
		created_at: number;
		active: boolean;
	}>;
	assert.equal(hints.length, 2);
	assert.equal(hints[0].author, "human");
	assert.equal(hints[0].text, "operator: check stack canary");
	assert.equal(hints[1].author, "planner");
	assert.equal(hints[1].active, true);
	assert.ok(hints.every((h) => typeof h.id === "string" && h.created_at > 0));

	const confirmed = dbMod.setOpsNodeVerdict("hint_node", "confirmed");
	assert.equal(confirmed?.human_verdict, "confirmed");
	const snapshot = manager.getWorkspaceGraph(ws.id);
	assert.equal(snapshot.stats.humanConfirmed, 1);
	assert.equal(dbMod.setOpsNodeVerdict("hint_node", "refuted")?.human_verdict, "refuted");
	assert.equal(dbMod.setOpsNodeVerdict("hint_node", "waived")?.human_verdict, "waived");
	assert.equal(manager.getWorkspaceGraph(ws.id).stats.humanConfirmed, 0);
});

test("retired capability/frontier runtime surface is removed while legacy tables remain untouched", () => {
	const ws = makeWorkspace();
	const snapshot = new opsMod.OpsGraphManager().getWorkspaceGraph(ws.id);
	assert.equal("capabilities" in snapshot, false, "snapshot must not expose retired capability ledger");
	assert.equal("frontier" in snapshot, false, "snapshot must not expose retired coverage frontier");
	assert.equal("capabilitiesActive" in snapshot.stats, false);
	assert.equal("frontierOpen" in snapshot.stats, false);
	assert.equal((dbMod as Record<string, unknown>).listCapabilitiesByWorkspace, undefined);
	assert.equal((dbMod as Record<string, unknown>).upsertCapabilityItem, undefined);
	assert.equal((dbMod as Record<string, unknown>).listFrontierByWorkspace, undefined);
	assert.equal((dbMod as Record<string, unknown>).upsertFrontierCell, undefined);
	assert.equal((dbMod as Record<string, unknown>).insertWorkflowRun, undefined);
	assert.equal((dbMod as Record<string, unknown>).listMemoryItems, undefined);

	// Existing compatibility DDL must NOT be dropped: old ledger tables still open fine.
	const tables = (
		dbMod.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
	).map((r) => r.name);
	for (const table of ["capability_ledger", "coverage_frontier", "workflow_runs", "memory_items"]) {
		assert.ok(tables.includes(table), `legacy table ${table} must remain (no DROP TABLE)`);
	}
	const delta = dbMod.listBoardDeltaSince(ws.id, 0);
	assert.equal("capabilities" in delta, false, "board delta must no longer carry capability rows");
});
