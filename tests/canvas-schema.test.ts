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

type ToolLike = {
	name: string;
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal?: AbortSignal,
		onUpdate?: unknown,
		ctx?: unknown,
	) => Promise<{ content: Array<{ type: string; text?: string }>; details: Record<string, unknown> }>;
};

function buildTools(workspaceId: string): ToolLike[] {
	const manager = new opsMod.OpsGraphManager();
	const events: unknown[] = [];
	return manager.createTools(workspaceId, (ev) => events.push(ev)) as unknown as ToolLike[];
}

async function runTool(tools: ToolLike[], name: string, params: Record<string, unknown>) {
	const tool = tools.find((t) => t.name === name);
	assert.ok(tool, `tool ${name} should exist`);
	return tool.execute(`call_${name}`, params, undefined, undefined, {});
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

test("canvas_upsert_node: stores dual-track reverse fields, auto-links parents, and merges incrementally", async () => {
	const ws = makeWorkspace();
	const tools = buildTools(ws.id);
	for (const name of [
		"ops_scope_get",
		"ops_asset_upsert",
		"ops_intent_manage",
		"ops_step_log",
		"ops_finding_upsert",
		"ops_phase_report",
		"ops_phase_advance",
		"canvas_upsert_node",
		"canvas_group_nodes",
		"canvas_record_capability",
		"canvas_update_frontier",
	]) {
		assert.ok(tools.some((t) => t.name === name), `createTools should expose ${name}`);
	}

	const parentRes = await runTool(tools, "canvas_upsert_node", {
		id: "node_parent",
		node_type: "analysis",
		label: "main binary",
	});
	assert.equal(parentRes.details.nodeId, "node_parent");

	const childRes = await runTool(tools, "canvas_upsert_node", {
		id: "node_child",
		node_type: "analysis",
		subtype: "decompiler",
		label: "parse_packet",
		parent_ids: ["node_parent"],
		edge_label: "caller",
		edge_relation: "calls",
		original_name: "sub_401000",
		semantic_name: "parse_packet",
		address: "0x401000",
		raw_pseudocode: "int x = read(fd, buf, n);",
		cleaned_code: "int parse_packet(int fd) { ... }",
		raw_asm: "push rbp; mov rbp, rsp",
		extracted_data: { key_offset: 16, magic: "0xdeadbeef" },
		repro_cmd: "python3 poc.py --target 127.0.0.1",
		source_ref: "src/parser.c:42",
		meta: { arch: "x86_64" },
	});
	assert.equal(childRes.details.nodeId, "node_child");

	const node = dbMod.getOpsNodeById("node_child");
	assert.ok(node);
	assert.equal(node.node_type, "analysis");
	assert.equal(node.subtype, "decompiler");
	assert.equal(node.status, "pending");
	const domain = JSON.parse(node.domain_payload_json) as Record<string, unknown>;
	assert.equal(domain.original_name, "sub_401000");
	assert.equal(domain.semantic_name, "parse_packet");
	assert.equal(domain.address, "0x401000");
	assert.equal(domain.raw_pseudocode, "int x = read(fd, buf, n);");
	assert.equal(domain.cleaned_code, "int parse_packet(int fd) { ... }");
	assert.equal(domain.raw_asm, "push rbp; mov rbp, rsp");
	assert.deepEqual(domain.extracted_data, { key_offset: 16, magic: "0xdeadbeef" });
	assert.equal(domain.repro_cmd, "python3 poc.py --target 127.0.0.1");
	assert.equal(domain.source_ref, "src/parser.c:42");
	assert.equal((JSON.parse(node.meta_json) as Record<string, unknown>).arch, "x86_64");

	const edges = dbMod.listOpsEdgesByWorkspace(ws.id);
	const edge = edges.find((e) => e.source_id === "node_parent" && e.target_id === "node_child");
	assert.ok(edge, "parent_ids should create a directed edge parent -> child");
	assert.equal(edge.relation, "calls");
	assert.equal(edge.label, "caller");

	// Incremental update: only cleaned_code changes, previous domain fields must survive.
	await runTool(tools, "canvas_upsert_node", {
		id: "node_child",
		label: "parse_packet_v2",
		cleaned_code: "int parse_packet(int fd) { return 0; }",
	});
	const updated = dbMod.getOpsNodeById("node_child");
	assert.ok(updated);
	assert.equal(updated.label, "parse_packet_v2");
	assert.equal(updated.subtype, "decompiler", "subtype should be preserved on partial update");
	const updatedDomain = JSON.parse(updated.domain_payload_json) as Record<string, unknown>;
	assert.equal(updatedDomain.original_name, "sub_401000", "old domain fields must not be lost");
	assert.equal(updatedDomain.raw_asm, "push rbp; mov rbp, rsp", "old domain fields must not be lost");
	assert.equal(updatedDomain.cleaned_code, "int parse_packet(int fd) { return 0; }");
});

test("canvas_group_nodes: macro node binds members, stores aggregate stats, and toggles collapse", async () => {
	const ws = makeWorkspace();
	const tools = buildTools(ws.id);
	await runTool(tools, "canvas_upsert_node", {
		id: "grp_node_a",
		node_type: "analysis",
		label: "crypto_init",
		subtype: "decompiler",
		severity: "high",
		status: "confirmed",
	});
	await runTool(tools, "canvas_upsert_node", {
		id: "grp_node_b",
		node_type: "analysis",
		label: "crypto_verify",
		subtype: "decompiler",
		severity: "medium",
		status: "pending",
	});
	await runTool(tools, "canvas_upsert_node", {
		id: "grp_node_parent",
		node_type: "analysis",
		label: "crypto module",
	});

	const res = await runTool(tools, "canvas_group_nodes", {
		group_id: "group_crypto",
		label: "Crypto Cluster",
		summary: "All crypto routines",
		node_ids: ["grp_node_a", "grp_node_b"],
		collapsed: true,
		parent_ids: ["grp_node_parent"],
	});
	assert.equal(res.details.groupId, "group_crypto");
	assert.deepEqual(res.details.memberIds, ["grp_node_a", "grp_node_b"]);

	const group = dbMod.getOpsNodeById("group_crypto");
	assert.ok(group);
	assert.equal(group.node_type, "group");
	assert.equal(group.is_collapsed, 1);
	const meta = JSON.parse(group.meta_json) as Record<string, unknown>;
	assert.deepEqual(meta.memberIds, ["grp_node_a", "grp_node_b"]);
	assert.equal(meta.memberCount, 2);
	const aggregate = meta.aggregate as {
		byType: Record<string, number>;
		byStatus: Record<string, number>;
		bySeverity: Record<string, number>;
	};
	assert.equal(aggregate.byType.analysis, 2);
	assert.equal(aggregate.byStatus.confirmed, 1);
	assert.equal(aggregate.byStatus.pending, 1);
	assert.equal(aggregate.bySeverity.high, 1);
	assert.equal(aggregate.bySeverity.medium, 1);

	assert.equal(dbMod.getOpsNodeById("grp_node_a")?.group_id, "group_crypto");
	assert.equal(dbMod.getOpsNodeById("grp_node_b")?.group_id, "group_crypto");

	const parentEdge = dbMod
		.listOpsEdgesByWorkspace(ws.id)
		.find((e) => e.source_id === "grp_node_parent" && e.target_id === "group_crypto");
	assert.ok(parentEdge, "group parent_ids should create an edge into the group node");

	// Toggle collapse off through the tool, then on through the DB helper.
	await runTool(tools, "canvas_group_nodes", {
		group_id: "group_crypto",
		label: "Crypto Cluster",
		node_ids: ["grp_node_a", "grp_node_b"],
		collapsed: false,
	});
	assert.equal(dbMod.getOpsNodeById("group_crypto")?.is_collapsed, 0);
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

test("capability ledger and coverage frontier: tool CRUD, DB CRUD, and snapshot aggregation", async () => {
	const ws = makeWorkspace();
	const tools = buildTools(ws.id);
	const manager = new opsMod.OpsGraphManager();

	const capRes = await runTool(tools, "canvas_record_capability", {
		kind: "credential",
		holder: "admin",
		verb: "read",
		object: "/api/admin/users",
		value_summary: "admin:redacted-password",
		evidence: "HTTP 200 with user list",
		source_node_id: "cap_source_node",
		verified: true,
		pinned: true,
	});
	const capId = String(capRes.details.capabilityId);
	const cap = dbMod.getCapabilityItemById(capId);
	assert.ok(cap);
	assert.equal(cap.kind, "credential");
	assert.equal(cap.holder, "admin");
	assert.equal(cap.verb, "read");
	assert.equal(cap.object, "/api/admin/users");
	assert.equal(cap.value_summary, "admin:redacted-password");
	assert.equal(cap.evidence, "HTTP 200 with user list");
	assert.equal(cap.verified, 1);
	assert.equal(cap.pinned, 1);
	assert.equal(cap.status, "active");
	assert.equal(cap.source_node_id, "cap_source_node");

	// Upserting the same key updates in place without creating a duplicate.
	await runTool(tools, "canvas_record_capability", {
		kind: "credential",
		holder: "admin",
		verb: "read",
		object: "/api/admin/users",
		value_summary: "admin:updated-summary",
		evidence: "HTTP 200 re-verified",
	});
	let capabilities = dbMod.listCapabilitiesByWorkspace(ws.id);
	assert.equal(capabilities.length, 1);
	assert.equal(capabilities[0].id, capId);
	assert.equal(capabilities[0].value_summary, "admin:updated-summary");
	assert.equal(capabilities[0].verified, 1, "omitted verified flag must not reset existing value");

	const revoked = dbMod.updateCapabilityItem(capId, { status: "revoked" });
	assert.equal(revoked?.status, "revoked");
	assert.equal(manager.getWorkspaceGraph(ws.id).stats.capabilitiesActive, 0);
	const reactivated = dbMod.updateCapabilityItem(capId, { status: "active" });
	assert.equal(reactivated?.status, "active");
	assert.equal(manager.getWorkspaceGraph(ws.id).stats.capabilitiesActive, 1);

	const second = dbMod.upsertCapabilityItem({
		workspace_id: ws.id,
		kind: "session",
		holder: "cookie",
		verb: "impersonate",
		object: "session",
		value_summary: "PHPSESSID=***",
	});
	assert.equal(dbMod.deleteCapabilityItem(second.id), true);
	capabilities = dbMod.listCapabilitiesByWorkspace(ws.id);
	assert.equal(capabilities.length, 1);

	const frontierRes = await runTool(tools, "canvas_update_frontier", {
		surface: "/api/orders",
		risk_area: "IDOR",
		vector: "GET",
		actor: "low-priv-user",
		state: "vulnerable",
		linked_node_id: "finding_node_1",
		notes: "confirmed cross-account access",
	});
	const frontierId = String(frontierRes.details.frontierId);
	const cell = dbMod.getFrontierCellById(frontierId);
	assert.ok(cell);
	assert.equal(cell.surface, "/api/orders");
	assert.equal(cell.risk_area, "IDOR");
	assert.equal(cell.vector, "GET");
	assert.equal(cell.actor, "low-priv-user");
	assert.equal(cell.state, "vulnerable");
	assert.equal(cell.linked_node_id, "finding_node_1");
	assert.equal(cell.notes, "confirmed cross-account access");

	// Same unique key updates the existing cell and preserves omitted fields.
	await runTool(tools, "canvas_update_frontier", {
		surface: "/api/orders",
		risk_area: "IDOR",
		vector: "GET",
		actor: "low-priv-user",
		state: "verified_clean",
		notes: "retested clean",
	});
	let frontier = dbMod.listFrontierByWorkspace(ws.id);
	assert.equal(frontier.length, 1);
	assert.equal(frontier[0].id, frontierId);
	assert.equal(frontier[0].state, "verified_clean");
	assert.equal(frontier[0].notes, "retested clean");
	assert.equal(frontier[0].linked_node_id, "finding_node_1");

	const secondCell = dbMod.upsertFrontierCell({
		workspace_id: ws.id,
		surface: "/api/login",
		risk_area: "SQLi",
		state: "untested",
	});
	let snapshot = manager.getWorkspaceGraph(ws.id);
	assert.equal(snapshot.frontier.length, 2);
	assert.equal(snapshot.capabilities.length, 1);
	assert.equal(snapshot.stats.capabilitiesActive, 1);
	assert.equal(snapshot.stats.frontierOpen, 1);

	const updatedCell = dbMod.updateFrontierCell(secondCell.id, { state: "waived", notes: "accepted risk" });
	assert.equal(updatedCell?.state, "waived");
	assert.equal(updatedCell?.notes, "accepted risk");
	snapshot = manager.getWorkspaceGraph(ws.id);
	assert.equal(snapshot.stats.frontierOpen, 0);

	// Mark a cell vulnerable: it counts as open again.
	dbMod.updateFrontierCell(secondCell.id, { state: "vulnerable" });
	assert.equal(manager.getWorkspaceGraph(ws.id).stats.frontierOpen, 1);
});
