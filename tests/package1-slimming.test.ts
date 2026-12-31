// Package 1 (Architecture Slimming & Prompt Cache Preservation) tests:
// - 4 orthogonal execution archetypes (general / explore / worker / verify) + legacy alias -> (archetype + focusPacks)
// - 3-tier heterogeneous model routing (reasoning / fast / critic)
// - Lean direct tool table (<= 16 custom tools) with full lazy discovery + invocation via tool_search / tool_invoke
// - Prompt Cache preservation: static systemPrompt stays byte-identical across live blackboard mutations
//   while dynamic blackboard state appears in ephemeral tail turn context.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-pkg1-test-"));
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

const roleMod = await import("../server/role-profiles.ts");
const toolSearchMod = await import("../server/tool-search.ts");
const agentFactoryMod = await import("../server/agent-factory.ts");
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

test("Execution archetypes & 3-tier routing: critic tier persists and legacy aliases map cleanly", () => {
	assert.deepEqual(
		roleMod.listExecutionArchetypes().map((a) => a.id),
		["general", "explore", "worker", "verify"],
	);
	assert.equal(roleMod.getEffectiveRoleProfile("explore").readOnlySubagentDefault, true);
	assert.equal(roleMod.getEffectiveRoleProfile("explore").defaultTier, "fast");
	assert.equal(roleMod.getEffectiveRoleProfile("verify").defaultTier, "critic");

	const mapped = roleMod.resolveArchetypeAndPacks("binary-re", ["custom-pack"]);
	assert.equal(mapped.archetypeId, "worker");
	assert.equal(mapped.legacyAlias, "binary-re");
	assert.deepEqual(mapped.focusPacks, ["re-binary-pack", "custom-pack"]);

	const saved = roleMod.saveModelTierRouting({
		reasoningModel: "deepseek::deepseek-reasoner",
		fastModel: "deepseek::deepseek-chat",
		criticModel: "anthropic::claude-sonnet-4",
	});
	assert.equal(saved.criticModel, "anthropic::claude-sonnet-4");
	assert.equal(roleMod.getModelTierRouting().criticModel, "anthropic::claude-sonnet-4");
});

test("Lean direct tools: partitions 44+ workspace tools into <= 16 direct core tools + lazy tool_search/tool_invoke", async () => {
	const makeStub = (name: string, desc: string): ToolDefinition =>
		defineTool({
			name,
			label: name,
			description: desc,
			parameters: Type.Object({ input: Type.Optional(Type.String()) }),
			async execute(_id, params) {
				return {
					content: [{ type: "text", text: `executed:${name}:${params.input ?? ""}` }],
					details: { ok: true, name },
				};
			},
		}) as unknown as ToolDefinition;

	const allCustom = [
		// Core blackboard + orchestration + knowledge (12)
		makeStub("canvas_upsert_node", "upsert canvas node"),
		makeStub("canvas_group_nodes", "group nodes"),
		makeStub("canvas_record_capability", "record capability"),
		makeStub("canvas_update_frontier", "update frontier"),
		makeStub("spawn_subagent", "spawn child"),
		makeStub("list_subagents", "list subagents"),
		makeStub("steer_subagent", "steer subagent"),
		makeStub("abort_subagent", "abort subagent"),
		makeStub("skill_search", "search skills"),
		makeStub("skill_read", "read skill"),
		makeStub("kb_search", "search kb"),
		makeStub("kb_read", "read kb"),
		// Non-core deferred tools (browser, legacy ops, codec, memory, workflow, todo)
		makeStub("browser_navigate", "open url in browser"),
		makeStub("browser_snapshot", "capture dom snapshot"),
		makeStub("browser_click", "click browser element"),
		makeStub("ops_asset_upsert", "legacy asset upsert"),
		makeStub("ops_finding_upsert", "legacy finding upsert"),
		makeStub("codec_transform", "base64/hex codec transform"),
		makeStub("codec_jwt_decode", "decode jwt"),
		makeStub("memory_save", "save workspace memory"),
		makeStub("todo_write", "write session todo"),
		makeStub("run_workflow", "run static workflow"),
		makeStub("source_grep", "grep target source"),
		makeStub("source_read", "read target source"),
	];

	const mcpTools = Array.from({ length: 10 }, (_, i) =>
		makeStub(`mcp__ida__fn_${i}`, `IDA Pro reverse helper ${i}`),
	);

	// Without mounted target source, only ultra-lean combat/orchestration core tools are direct;
	// canvas/kb/skill/browser/codec/ops/memory/source are deferred behind tool_search + tool_invoke.
	const split = agentFactoryMod.partitionWorkspaceCustomTools(allCustom, { hasTargetSource: false });
	assert.equal(split.directCoreTools.length, 2);
	assert.deepEqual(
		split.directCoreTools.map((t) => t.name).sort(),
		["list_subagents", "spawn_subagent"],
	);
	assert.equal(split.deferredDomainTools.length, 22);

	const part = toolSearchMod.buildDynamicToolSearch({
		coreTools: split.directCoreTools,
		deferredTools: split.deferredDomainTools,
		mcpTools,
	});
	// 2 core + 4 direct MCP = 6 direct tools (+ 2 search/invoke meta-tools), 28 deferred tools!
	assert.ok(part.directTools.length <= toolSearchMod.MAX_RECOMMENDED_DIRECT_CUSTOM_TOOLS);
	assert.equal(part.deferredCount, 28);
	assert.ok(part.deferredNames.includes("canvas_upsert_node"));
	assert.ok(part.deferredNames.includes("skill_search"));
	assert.ok(part.deferredNames.includes("browser_navigate"));
	assert.ok(part.deferredNames.includes("codec_jwt_decode"));
	assert.ok(part.deferredNames.includes("ops_asset_upsert"));
	assert.ok(part.deferredNames.includes("mcp__ida__fn_9"));

	// Verify deferred domain tools can be discovered via tool_search AND executed via tool_invoke
	const searchTool = part.searchTools.find((t) => t.name === "tool_search")!;
	const invokeTool = part.searchTools.find((t) => t.name === "tool_invoke")!;
	const searchRes = await (searchTool as unknown as { execute: Function }).execute("c1", { query: "jwt" });
	assert.match(searchRes.content[0].text, /codec_jwt_decode/);

	const invokeRes = await (invokeTool as unknown as { execute: Function }).execute("c2", {
		name: "codec_jwt_decode",
		arguments: { input: "eyJ.abc" },
	});
	assert.equal(invokeRes.content[0].text, "executed:codec_jwt_decode:eyJ.abc");
});

test("Prompt Cache preservation: static systemPrompt is byte-identical across live blackboard mutations", () => {
	const ws = dbMod.listWorkspaces()[0];
	assert.ok(ws);

	const staticBefore = turnCtxMod.buildStaticSystemAddendum({
		workspaceId: ws.id,
		roleProfileId: "general",
		includeBlackboard: true,
		toolpackManager: runtime.toolpackManager,
	});
	const dynamicBefore = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: ws.id,
		includeBlackboard: true,
		opsGraph: runtime.opsGraph,
		skillRegistry: runtime.skillRegistry,
	});

	// Mutate live blackboard: add asset, finding, capability, frontier cell, and memory item
	dbMod.upsertOpsNode({
		id: "node_cache_test_1",
		workspace_id: ws.id,
		node_type: "finding",
		label: "Cache-Test SQLi",
		status: "confirmed",
		severity: "high",
	});
	dbMod.upsertCapabilityItem({
		workspace_id: ws.id,
		kind: "credential",
		holder: "root",
		verb: "access",
		object: "/admin",
		value_summary: "token_xyz",
		pinned: 1,
	});
	dbMod.insertMemoryItem({
		workspace_id: ws.id,
		kind: "fact",
		category: "env",
		content: "Target runs glibc 2.39",
	});

	const staticAfter = turnCtxMod.buildStaticSystemAddendum({
		workspaceId: ws.id,
		roleProfileId: "general",
		includeBlackboard: true,
		toolpackManager: runtime.toolpackManager,
	});
	const dynamicAfter = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: ws.id,
		includeBlackboard: true,
		opsGraph: runtime.opsGraph,
		skillRegistry: runtime.skillRegistry,
	});

	assert.equal(staticAfter, staticBefore, "static system prompt prefix MUST NOT mutate when blackboard changes");
	assert.notEqual(dynamicAfter, dynamicBefore);
	assert.match(dynamicAfter, /Cache-Test SQLi/);
	assert.match(dynamicAfter, /token_xyz/);
	assert.match(dynamicAfter, /Target runs glibc 2\.39/);
});
