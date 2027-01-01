// Package 1 (Architecture Slimming & Prompt Cache Preservation) tests:
// - 4 orthogonal execution archetypes (general / explore / worker / verify) + legacy alias -> (archetype + focusPacks)
// - 3-tier heterogeneous model routing (reasoning / fast / critic)
// - Core direct tool table (<= 24 active tools incl. meta/lazy MCP) with lazy discovery + invocation via tool_search / tool_invoke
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

test("Core direct tools: keeps core primitives direct and defers secondary tools behind <= 24 active tool budget", async () => {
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
		// Core runtime + blackboard + orchestration + knowledge
		makeStub("read", "read workspace file"),
		makeStub("write", "write workspace file"),
		makeStub("edit", "edit workspace file"),
		makeStub("bash", "execute shell command"),
		makeStub("board_commit_fact", "commit board fact"),
		makeStub("subagent_spawn", "spawn child"),
		makeStub("subagent_fork", "fork child"),
		makeStub("send_message", "send message to agent"),
		makeStub("interrupt_agent", "interrupt agent turn"),
		makeStub("list_agents", "list agents"),
		makeStub("peek_agent", "peek agent trace"),
		makeStub("skill_search", "search skills"),
		makeStub("skill_read", "read skill"),
		makeStub("kb_search", "search kb"),
		makeStub("kb_show", "read kb entry"),
		makeStub("kb_add", "add kb entry"),
		makeStub("kb_read", "read kb"),
		makeStub("board_recall", "recall board facts"),
		makeStub("board_doc", "read board document"),
		makeStub("load_skill", "load one skill"),
		// Non-core deferred tools (browser, codec, todo, source)
		makeStub("browser_navigate", "open url in browser"),
		makeStub("browser_snapshot", "capture dom snapshot"),
		makeStub("browser_click", "click browser element"),
		makeStub("codec_transform", "base64/hex codec transform"),
		makeStub("codec_jwt_decode", "decode jwt"),
		makeStub("todo_write", "write session todo"),
		makeStub("run_workflow", "run static workflow"),
		makeStub("source_grep", "grep target source"),
		makeStub("source_read", "read target source"),
	];

	const mcpTools = Array.from({ length: 10 }, (_, i) =>
		makeStub(`mcp__ida__fn_${i}`, `IDA Pro reverse helper ${i}`),
	);

	// The single LEAN_RUNTIME_DIRECT_NAMES table (17 names) is the only direct/deferred classifier now.
	const leanDirectNames = new Set([
		"read", "write", "edit", "bash",
		"subagent_spawn", "subagent_fork", "send_message", "interrupt_agent", "list_agents", "peek_agent",
		"board_commit_fact", "board_recall", "board_doc",
		"load_skill", "kb_search", "kb_show", "kb_add",
	]);
	const split = {
		directCoreTools: allCustom.filter((t) => leanDirectNames.has(t.name)),
		deferredDomainTools: allCustom.filter((t) => !leanDirectNames.has(t.name)),
	};
	assert.equal(split.directCoreTools.length, 17);
	assert.deepEqual(
		split.directCoreTools.map((t) => t.name).sort(),
		[
			"bash",
			"board_commit_fact",
			"board_doc",
			"board_recall",
			"edit",
			"interrupt_agent",
			"kb_add",
			"kb_search",
			"kb_show",
			"list_agents",
			"load_skill",
			"peek_agent",
			"read",
			"send_message",
			"subagent_fork",
			"subagent_spawn",
			"write",
		],
	);
	assert.equal(split.deferredDomainTools.length, 12);

	const part = toolSearchMod.buildDynamicToolSearch({
		coreTools: split.directCoreTools,
		deferredTools: split.deferredDomainTools,
		mcpTools,
	});
	// 17 core direct tools (+ 2 search/invoke meta-tools); MCP is never injected here.
	assert.ok(part.directTools.length <= toolSearchMod.MAX_RECOMMENDED_DIRECT_CUSTOM_TOOLS);
	assert.equal(toolSearchMod.MAX_RECOMMENDED_DIRECT_CUSTOM_TOOLS, 24);
	assert.equal(part.deferredCount, 12);
	for (const directName of ["write", "edit", "kb_search", "kb_show", "kb_add", "board_recall", "board_doc", "load_skill"]) {
		assert.equal(part.deferredNames.includes(directName), false, `${directName} must stay direct`);
	}
	assert.ok(part.deferredNames.includes("skill_search"));
	assert.ok(part.deferredNames.includes("browser_navigate"));
	assert.ok(part.deferredNames.includes("codec_jwt_decode"));
	assert.equal(part.deferredNames.some((n) => n.startsWith("mcp__")), false, "MCP uses lazy 4-step tools");
	assert.equal((agentFactoryMod as Record<string, unknown>).partitionWorkspaceCustomTools, undefined);
	assert.equal((agentFactoryMod as Record<string, unknown>).CORE_DIRECT_TOOL_NAMES, undefined);
	assert.equal((agentFactoryMod as Record<string, unknown>).COORDINATOR_DIRECT_TOOL_NAMES, undefined);
	assert.equal((agentFactoryMod as Record<string, unknown>).isCoordinatorTopology, undefined);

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

	// Mutate live blackboard: add finding node (capability ledger is retired)
	dbMod.upsertOpsNode({
		id: "node_cache_test_1",
		workspace_id: ws.id,
		node_type: "finding",
		label: "Cache-Test SQLi",
		status: "confirmed",
		severity: "high",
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
	assert.doesNotMatch(dynamicAfter, /已有关键原语/);
});
