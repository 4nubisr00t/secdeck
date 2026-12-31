// M2 Architecture Verification Suite:
// - Hard Depth <= 2 orchestration ceiling & role-gated subagent tools (spawn_leader, promote_to_leader, spawn_kb_scout)
// - Dual-track Worker -> Leader promotion (<40K in_place_clean vs >=40K distilled_evidence_pack)
// - Role-tiered Skill index (starter=0, leader<=12, worker<=2) + Pack-as-Pure-Router
// - Command-Chain `request-deep-dive` API + One-Click Experience Distillation (`distill` / `distill/save`) + immediate registry refresh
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
const distillMod = await import("../server/experience-distiller.ts");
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

test("Recursive agent tree + runaway depth ceiling: workers branch recursively while spawn_leader stays depth-0 only", async () => {
	assert.equal(subMod.MAX_ORCHESTRATION_DEPTH, 5);
	assert.equal(subMod.canSpawnLeaderAtDepth(0), true);
	assert.equal(subMod.canSpawnLeaderAtDepth(1), false);
	assert.equal(subMod.canSpawnLeaderAtDepth(2), false);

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
	assert.ok(depth0Names.includes("spawn_subagent"));
	assert.ok(depth0Names.includes("spawn_leader"));
	assert.ok(depth0Names.includes("promote_to_leader"));
	assert.ok(depth0Names.includes("spawn_kb_scout"));

	const depth1Names = subMod.createSubagentTools(makeDeps(1)).map((t) => t.name);
	assert.ok(depth1Names.includes("spawn_subagent"));
	assert.ok(depth1Names.includes("spawn_kb_scout"));
	assert.equal(depth1Names.includes("spawn_leader"), false, "Depth-1 Leader must NEVER spawn another Leader");
	assert.equal(depth1Names.includes("promote_to_leader"), false, "Depth-1 Leader must NEVER promote another Leader");

	// Recursive tree ("一体两面"): depth-2 worker STILL receives spawn_subagent to branch divergent hypotheses,
	// while the runaway safety ceiling (MAX_ORCHESTRATION_DEPTH = 5) stops infinite recursion cleanly.
	const depth2Names = subMod.createSubagentTools(makeDeps(2)).map((t) => t.name);
	assert.ok(depth2Names.includes("spawn_subagent"), "Depth-2 Worker can recursively spawn child branches");
	assert.equal(depth2Names.includes("spawn_leader"), false);

	const depthCeilingTools = subMod.createSubagentTools(makeDeps(subMod.MAX_ORCHESTRATION_DEPTH));
	assert.equal(depthCeilingTools.length, 0, "Agents at runaway recursion ceiling must receive 0 spawning tools");

	// Runtime enforcement: calling launchDomainLeader at depth 1 fails immediately without spawning
	const blocked = await subMod.launchDomainLeader(makeDeps(1), {
		domain: "pwn",
		mission: "nested leader attempt",
	});
	assert.equal(blocked.ok, false);
	assert.match(blocked.error, /Depth ceiling reached/);
});

test("Dual-track Worker promotion: 40K threshold split + lossless Distilled Evidence Pack", () => {
	assert.equal(subMod.evaluatePromotionTrack(0), "in_place_clean");
	assert.equal(subMod.evaluatePromotionTrack(39_999), "in_place_clean");
	assert.equal(subMod.evaluatePromotionTrack(40_000), "distilled_evidence_pack");
	assert.equal(subMod.evaluatePromotionTrack(128_000), "distilled_evidence_pack");

	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);
	const sess = runtime.createSessionRecord(ws, "Promote Pack Session", "worker");

	const branchNode = dbMod.upsertOpsNode({
		id: "branch_promote_src",
		workspace_id: ws.id,
		session_id: sess.id,
		node_type: "intent",
		label: "Extract custom cipher binary from Web backup",
		status: "completed",
		summary: "Found /backup/cipher.elf with custom VM",
	});
	dbMod.upsertOpsNode({
		id: "dead_promote_1",
		workspace_id: ws.id,
		session_id: sess.id,
		node_type: "intent",
		label: "SQLi on /login",
		status: "dead_end",
		summary: "Parameterized PDO confirmed",
	});
	dbMod.upsertCapabilityItem({
		workspace_id: ws.id,
		source_node_id: branchNode.id,
		kind: "offset",
		holder: "cipher.elf",
		verb: "verify_entry",
		object: "0x4012a0",
		value_summary: "0x4012a0 (VM dispatch loop)",
		evidence: ".scratch/cipher.elf",
		verified: 1,
		pinned: 1,
	});
	const runRow = dbMod.insertSubagentRun({
		workspace_id: ws.id,
		parent_session_id: sess.id,
		role: "web-recon",
		task: "Inspect backup directory",
		branch_node_id: branchNode.id,
		spawn_mode: "deep_dive",
	});
	dbMod.updateSubagentRun(runRow.id, {
		status: "completed",
		summary: "Extracted /backup/cipher.elf; recommends promoting Reverse Leader.",
		ended_at: Date.now(),
	});

	const pack = subMod.buildDistilledEvidencePack({
		workspaceId: ws.id,
		sourceRun: dbMod.getSubagentRunById(runRow.id)!,
		domain: "reverse",
		mission: "Reverse engineer cipher.elf VM and recover key",
		track: "distilled_evidence_pack",
		estimatedTokens: 62_400,
	});
	assert.match(pack, /<distilled_evidence_pack track="distilled_evidence_pack"/);
	assert.match(pack, /0x4012a0 \(VM dispatch loop\)/);
	assert.match(pack, /SQLi on \/login/);
	assert.match(pack, /Extracted \/backup\/cipher\.elf/);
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

test("Command-Chain request-deep-dive & One-Click Experience Distillation APIs end-to-end", async () => {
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
		id: "node_distill_m2",
		workspace_id: ws.id,
		owner_leader_id: leaderNode.id,
		node_type: "analysis",
		subtype: "reverse_solver",
		label: "Custom UPX OEP Recovery",
		status: "confirmed",
		summary: "Recovered OEP at 0x401820 by hardware breakpoint on popad",
		body_md: "Used gdb `watch *(int*)$rsp` after `pushad` to catch OEP cleanly.",
		domain_payload_json: JSON.stringify({
			address: "0x401820",
			repro_cmd: "gdb -q ./packed -ex 'b *0x409f10' -ex 'r'",
		}),
	});
	const deadNode = dbMod.upsertOpsNode({
		id: "node_dead_m2",
		workspace_id: ws.id,
		node_type: "intent",
		label: "Default upx -d unpack",
		status: "dead_end",
		summary: "Header magic modified to ZPX!",
	});
	dbMod.upsertOpsEdge({
		workspace_id: ws.id,
		source_id: targetNode.id,
		target_id: deadNode.id,
		relation: "relates",
		label: "ruled_out",
	});

	// 1. Request deep dive via Command Chain (must resolve to owning_leader & record directive)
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

	// 2. Distill node -> editable Markdown draft
	const distillRes = await app.request(
		`/api/workspaces/${encodeURIComponent(ws.id)}/ops/nodes/${encodeURIComponent(targetNode.id)}/distill`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ targetKind: "skill" }),
		},
	);
	assert.equal(distillRes.status, 200);
	const distillBody = (await distillRes.json()) as { ok: boolean; draft: distillMod.DistilledExperienceDraft };
	assert.equal(distillBody.ok, true);
	assert.equal(distillBody.draft.domain, "reverse");
	assert.match(distillBody.draft.markdown, /0x401820/);
	assert.match(distillBody.draft.markdown, /gdb -q \.\/packed/);
	assert.match(distillBody.draft.markdown, /Default upx -d unpack/);

	// 3. Save distilled Skill + verify immediate SkillRegistry visibility
	const saveSkillRes = await app.request(`/api/workspaces/${encodeURIComponent(ws.id)}/ops/distill/save`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			slug: "m2-custom-upx-oep",
			targetKind: "skill",
			domain: "reverse",
			markdown: distillBody.draft.markdown,
		}),
	});
	assert.equal(saveSkillRes.status, 201);
	const savedSkill = (await saveSkillRes.json()) as distillMod.SaveDistilledExperienceResult;
	assert.equal(savedSkill.ok, true);
	assert.equal(fs.existsSync(savedSkill.savedPath), true);
	const skillHits = runtime.skillRegistry.searchSkills(ws.id, "upx", 10);
	assert.ok(
		skillHits.some((s) => s.filePath === savedSkill.savedPath || s.name.includes("upx")),
		"Newly distilled skill must be immediately discoverable after save",
	);

	// 4. Save distilled KB card + verify immediate KbManager search visibility
	const saveKbRes = await app.request(`/api/workspaces/${encodeURIComponent(ws.id)}/ops/distill/save`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			slug: "m2-custom-upx-kb",
			targetKind: "kb",
			domain: "reverse",
			markdown: distillBody.draft.markdown,
		}),
	});
	assert.equal(saveKbRes.status, 201);
	const savedKb = (await saveKbRes.json()) as distillMod.SaveDistilledExperienceResult;
	assert.equal(fs.existsSync(savedKb.savedPath), true);
	const kbHits = runtime.kbManager.searchWorkspaceKb(ws.id, "0x401820", { limit: 10 });
	assert.ok(
		kbHits.some((h) => h.relPath.includes("m2-custom-upx-kb")),
		"Newly distilled KB card must be immediately searchable after save",
	);
});
