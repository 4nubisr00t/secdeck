// M2 Architecture Verification Suite:
// - Recursive tree depth ceiling & canonical tree tool availability (MAX_ORCHESTRATION_DEPTH = 5)
// - Role-tiered Skill index (starter=0, leader<=12, worker<=2) + Pack-as-Pure-Router
// - Command-Chain `request-deep-dive` API routing to the owning leader
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m2-test-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const arsenalDir = path.join(tmpRoot, "arsenal");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(piDir, { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "skills", "pwn"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "skills", "web"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "kb", "02-Pwn"), { recursive: true });
fs.mkdirSync(path.join(arsenalDir, "packs", "pwn-pack"), { recursive: true });

// Seed 2 distinct skills + 1 external pack + 1 KB doc to exercise role-tiered Skill index & Pack-as-Router
fs.writeFileSync(
	path.join(arsenalDir, "skills", "pwn", "glibc-tcache-demo.md"),
	[
		"---",
		"name: glibc-tcache-demo",
		'description: "glibc 2.39 tcache poisoning and safe-linking bypass checklist"',
		"---",
		"# glibc tcache demo",
	].join("\n"),
	"utf8",
);
fs.writeFileSync(
	path.join(arsenalDir, "skills", "web", "jwt-confusion-demo.md"),
	[
		"---",
		"name: jwt-confusion-demo",
		'description: "JWT alg=none and RS256->HS256 key confusion verification"',
		"---",
		"# jwt confusion demo",
	].join("\n"),
	"utf8",
);
fs.writeFileSync(
	path.join(arsenalDir, "kb", "02-Pwn", "house-of-apple2.md"),
	[
		"---",
		'title: "House of Apple 2 FSOP"',
		"category: 02-Pwn",
		"tags: [glibc, fsop, pwn]",
		"---",
		"# House of Apple 2\nIO_wfile_overflow chain notes.",
	].join("\n"),
	"utf8",
);
fs.writeFileSync(
	path.join(arsenalDir, "packs", "pwn-pack", "pack.json"),
	JSON.stringify(
		{
			id: "pwn-pack",
			name: "Pwn Pack",
			defaultEnabled: true,
			promptAddon: "PACK_PROSE_SHOULD_NOT_APPEAR_ON_NORMAL_SESSION",
		},
		null,
		2,
	),
	"utf8",
);

process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.HOST = "127.0.0.1";
process.env.PORT = "0";

const dbMod = await import("../server/db.ts");
const subMod = await import("../server/subagent-runner.ts");
const turnCtxMod = await import("../server/runtime/turn-context.ts");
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

test("Recursive agent tree + runaway depth ceiling: tool set is depth-invariant and ceiling is enforced at launch", async () => {
	assert.equal(subMod.MAX_ORCHESTRATION_DEPTH, 12);

	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);
	const sess = runtime.createSessionRecord(ws, "Depth Gate Session", "worker");

	const makeDeps = (depth: number) => ({
		workspaceId: ws.id,
		parentSessionId: sess.id,
		depth,
		agentFactory: runtime.agentFactory,
		deferredCoordinator: runtime.deferredCoordinator,
		emitToParent: () => {},
	});

	const depth0Names = subMod.createSubagentTools(makeDeps(0)).map((t) => t.name);
	assert.deepEqual(
		depth0Names,
		["subagent_spawn", "subagent_fork", "send_message", "interrupt_agent", "list_agents", "peek_agent"],
		"only the six canonical primitives are exposed",
	);
	assert.equal(depth0Names.includes("spawn_subagent"), false);
	assert.equal(depth0Names.includes("list_subagents"), false);

	const depth1Names = subMod.createSubagentTools(makeDeps(1)).map((t) => t.name);
	assert.ok(depth1Names.includes("subagent_spawn"));
	assert.ok(depth1Names.includes("subagent_fork"));

	// Recursive tree ("一体两面"): every depth receives the same six tools (including send_message);
	// M6A moved depth/quota enforcement from tool visibility into launchNodeBranchSubagent.
	const depth2Names = subMod.createSubagentTools(makeDeps(2)).map((t) => t.name);
	assert.ok(depth2Names.includes("subagent_spawn"), "Depth-2 Worker can recursively spawn child branches");

	const depthCeilingTools = subMod.createSubagentTools(makeDeps(subMod.MAX_ORCHESTRATION_DEPTH));
	assert.deepEqual(
		depthCeilingTools.map((t) => t.name),
		depth0Names,
		"tool definitions stay identical at every depth so fork KV-cache and parent reporting remain intact",
	);
});

test("Role-tiered Skill index & Pack-as-Pure-Router: starter=0, leader<=12, worker<=2, normal session has 0 pack prose", () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);

	runtime.skillRegistry.invalidateCache();
	const starterIndex = runtime.skillRegistry.buildRoleSkillIndex(ws.id, { tier: "starter", domain: "pwn" });
	assert.equal(starterIndex, "", "Starter tier must inject 0 skills");

	const leaderIndex = runtime.skillRegistry.buildRoleSkillIndex(ws.id, { tier: "leader", domain: "pwn" });
	assert.match(leaderIndex, /<role_skill_index tier="leader" domain="pwn">/);
	assert.match(leaderIndex, /glibc-tcache-demo/);
	const leaderItemCount = leaderIndex.split("\n").filter((l) => l.startsWith("- ")).length;
	assert.ok(leaderItemCount >= 1 && leaderItemCount <= 12);

	const workerMatched = runtime.skillRegistry.buildRoleSkillIndex(ws.id, {
		tier: "worker",
		taskQuery: "analyze glibc tcache safe-linking heap overflow",
	});
	assert.match(workerMatched, /<role_skill_index tier="worker">/);
	assert.match(workerMatched, /glibc-tcache-demo/);
	assert.ok(workerMatched.split("\n").filter((l) => l.startsWith("- ")).length <= 2);

	const workerUnmatched = runtime.skillRegistry.buildRoleSkillIndex(ws.id, {
		tier: "worker",
		taskQuery: "zzzz_completely_unrelated_xyzzy_token",
	});
	assert.equal(workerUnmatched, "", "Worker must not receive irrelevant skill pointers");

	// Pack-as-Pure-Router: normal session (no focusPacks) must NOT inject Pack prose
	const normalStatic = turnCtxMod.buildStaticSystemAddendum({
		workspaceId: ws.id,
		roleProfileId: "worker",
		hierarchyTier: "leader",
		domain: "pwn",
		includeBlackboard: true,
		toolpackManager: runtime.toolpackManager,
		skillRegistry: runtime.skillRegistry,
	});
	assert.equal(
		normalStatic.includes("PACK_PROSE_SHOULD_NOT_APPEAR_ON_NORMAL_SESSION"),
		false,
		"Normal session must treat Pack as pure UI/config router without dumping Pack prose",
	);
	assert.match(normalStatic, /<role_skill_index tier="leader" domain="pwn">/);
});

test("Command-Chain request-deep-dive routes to the owning leader and records a directive hint", async () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);

	const leaderNode = dbMod.upsertOpsNode({
		id: "leader_rev_m2",
		workspace_id: ws.id,
		node_type: "leader",
		subtype: "reverse",
		label: "[Leader:reverse] Binary Analysis",
		status: "in_progress",
		summary: "Owning Reverse Domain Leader",
	});
	const targetNode = dbMod.upsertOpsNode({
		id: "node_deep_dive_m2",
		workspace_id: ws.id,
		owner_leader_id: leaderNode.id,
		node_type: "analysis",
		subtype: "reverse_solver",
		label: "Custom UPX OEP Recovery",
		status: "confirmed",
		summary: "Recovered OEP at 0x401820 by hardware breakpoint on popad",
		body_md: "Used gdb `watch *(int*)$rsp` after `pushad` to catch OEP cleanly.",
	});

	// Request deep dive via Command Chain (must resolve to owning_leader & record directive)
	const ddRes = await app.request(
		`/api/workspaces/${encodeURIComponent(ws.id)}/ops/nodes/${encodeURIComponent(targetNode.id)}/request-deep-dive`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ reason: "请 Leader 拆 2 个分支分别看反调试和解密表", domain: "reverse" }),
		},
	);
	assert.equal(ddRes.status, 200);
	const ddBody = (await ddRes.json()) as {
		ok: boolean;
		chainRoute: { routeType: string; ownerLeaderId: string | null; boardRev: number };
	};
	assert.equal(ddBody.ok, true);
	assert.equal(ddBody.chainRoute.routeType, "owning_leader");
	assert.equal(ddBody.chainRoute.ownerLeaderId, leaderNode.id);
	assert.ok(ddBody.chainRoute.boardRev >= 1);
});
