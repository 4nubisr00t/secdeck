// Milestone 4.5 anti-spaghetti regression guards:
// locks in the pure-subtraction cleanup so the deleted god-files, legacy write-graph
// tools, dual subagent windows, retained ledger/frontier tails and swallowed errors
// cannot silently creep back into production code.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walkFiles(dir: string, exts: string[]): string[] {
	const out: string[] = [];
	if (!fs.existsSync(dir)) return out;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(full, exts));
		else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
	}
	return out;
}

function countLines(file: string): number {
	const text = fs.readFileSync(file, "utf8");
	const lines = text.split(/\r?\n/);
	if (lines[lines.length - 1] === "") lines.pop();
	return lines.length;
}

const serverFiles = walkFiles(path.join(REPO_ROOT, "server"), [".ts"]).sort();
const clientFiles = walkFiles(path.join(REPO_ROOT, "client", "src"), [".ts", ".tsx"]).sort();
const cssFiles = walkFiles(path.join(REPO_ROOT, "client", "src", "styles"), [".css"]).sort();

const EMPTY_CATCH_RE = /catch\s*(\([^)]*\))?\s*\{\s*(\/\*[^*]*\*\/|\/\/[^\n]*)?\s*\}/g;

test("m4.5 guard 1: server/**/*.ts has ZERO bare/comment-only empty catch blocks", () => {
	const hits: string[] = [];
	for (const file of serverFiles) {
		const src = fs.readFileSync(file, "utf8");
		for (const match of src.matchAll(EMPTY_CATCH_RE)) {
			const line = src.slice(0, match.index ?? 0).split("\n").length;
			hits.push(`${path.relative(REPO_ROOT, file)}:${line}`);
		}
	}
	assert.deepEqual(hits, [], `Bare empty catch blocks are forbidden in server/**: ${hits.join(", ")}`);
	assert.ok(serverFiles.length >= 90, "server source scan must cover the real server tree");
});

test("m4.5 guard 2: retired zombie files are deleted", () => {
	const removed = [
		"client/src/components/settings/PacksRolesSettingsTab.tsx",
		"server/runtime/tool-output-parsers.ts",
		"server/agent-tree/settlement-backfill.ts",
		"client/src/components/chat/ThinkingEffortPopover.tsx",
		"client/src/components/ops/subwin/SubWinDualTrackTab.tsx",
		"client/src/components/ops/subwin/SubWinProjectionTab.tsx",
		"client/src/components/ops/subwin/SubWinSessionTab.tsx",
		// M5.5: the 14 legacy provider fragments were replaced by 4 DSH-style components.
		"client/src/components/settings/providers/useProviderCredentials.ts",
		"client/src/components/settings/providers/ProviderModelList.tsx",
		"client/src/components/settings/providers/provider-helpers.ts",
		"client/src/components/settings/providers/ProviderModelManager.tsx",
		"client/src/components/settings/providers/ModelRoutingSection.tsx",
		"client/src/components/settings/providers/ProviderAccordionRow.tsx",
		"client/src/components/settings/providers/useProviderModels.ts",
		"client/src/components/settings/providers/ProviderCredentialForm.tsx",
		"client/src/components/settings/providers/ProviderCatalogGrid.tsx",
		"client/src/components/settings/providers/ProviderAdvancedSettings.tsx",
		"client/src/components/settings/providers/ProviderConfigEditor.tsx",
		"client/src/components/settings/providers/useProviderCatalog.ts",
		"client/src/components/settings/providers/ProviderAccordionSection.tsx",
		"client/src/components/settings/providers/ProviderBrandGlyph.tsx",
	];
	for (const rel of removed) {
		assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), false, `${rel} must stay deleted`);
	}
});

test("m4.5 guard 3: zero production references to retired ledger/frontier/auto-ingest/worker-report primitives", () => {
	const retiredSymbols = [
		"ops_capabilities",
		"listCapabilitiesByWorkspace",
		"listFrontierByWorkspace",
		"autoIngestSecurityToolOutput",
		"buildStandardPentestCampaignSteps",
		"applyWorkerStructuredReportToBoard",
		"buildBoardSnapshotPrompt",
	];
	const productionFiles = [
		...serverFiles,
		...clientFiles,
		...(fs.existsSync(path.join(REPO_ROOT, "client", "index.html")) ? [path.join(REPO_ROOT, "client", "index.html")] : []),
	];
	const hits: string[] = [];
	for (const file of productionFiles) {
		const src = fs.readFileSync(file, "utf8");
		for (const symbol of retiredSymbols) {
			if (src.includes(symbol)) hits.push(`${path.relative(REPO_ROOT, file)} -> ${symbol}`);
		}
	}
	assert.deepEqual(hits, [], `Retired production symbols must have zero references: ${hits.join(", ")}`);
	assert.ok(productionFiles.length > 150, "production scan must cover server + client source");
});

test("m4.5 guard 4: god-file line-count guardrails hold", () => {
	const limits: Array<[string, number]> = [
		["server/ops-graph.ts", 600],
		["server/mcp-manager.ts", 900],
		["server/toolpack-manager.ts", 600],
		["client/src/components/ops/OpsGraphPanel.tsx", 800],
		["client/src/components/settings/ProvidersSettingsPanel.tsx", 240],
		["client/src/components/settings/providers/ProviderEditorCard.tsx", 240],
		["client/src/components/settings/providers/AddProviderCard.tsx", 250],
		["client/src/components/settings/providers/ModelListEditor.tsx", 260],
		["client/src/components/ops/NodeSubSessionWindow.tsx", 360],
		["client/src/components/chat/ModelPickerPopover.tsx", 360],
		["client/src/components/app/ChatSidebar.tsx", 420],
		["client/src/components/app/SidebarWorkspaceGroup.tsx", 260],
		["client/src/components/app/SidebarSessionRow.tsx", 240],
	];
	for (const [rel, limit] of limits) {
		const abs = path.join(REPO_ROOT, rel);
		assert.ok(fs.existsSync(abs), `${rel} must exist`);
		const count = countLines(abs);
		assert.ok(count <= limit, `${rel} has ${count} lines, must stay <= ${limit}`);
	}
	// CSS slimming guard: dead-rule purge must remain durable (baseline 18,309 -> target <= 15,800).
	const cssTotal = cssFiles.reduce((sum, file) => sum + countLines(file), 0);
	assert.ok(cssTotal <= 15800, `CSS total LOC ${cssTotal} must stay <= 15800 (baseline 18309)`);
});

test("m4.5 guard 6: agent-factory keeps 19 lean direct tools + lazy MCP + tool_search/tool_invoke (<=25, zero preloaded MCP schemas)", () => {
	const factorySrc = fs.readFileSync(path.join(REPO_ROOT, "server", "agent-factory.ts"), "utf8");
	const setMatch = /const LEAN_RUNTIME_DIRECT_NAMES = new Set<string>\(\[([\s\S]*?)\]\);/.exec(factorySrc);
	assert.ok(setMatch, "LEAN_RUNTIME_DIRECT_NAMES set must exist");
	const directNames = [...setMatch![1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
	const expected = [
		"read", "write", "edit", "bash",
		"subagent_spawn", "subagent_fork", "send_message", "interrupt_agent", "list_agents", "peek_agent",
		"board_commit_fact", "board_recall", "board_doc",
		"board_transfer_intel",
		"load_skill", "kb_search", "kb_show", "kb_add",
		"todo_write",
	];
	assert.equal(directNames.length, 19, `lean direct tool table must have exactly 19 names, got ${directNames.length}`);
	assert.deepEqual([...directNames].sort(), [...expected].sort());
	assert.ok(factorySrc.includes("createLazyMcpTools("), "agent-factory must wire lazy MCP tools");
	assert.ok(factorySrc.includes("...directCoreTools, ...lazyMcpTools"), "lazy MCP primitives must be merged into coreTools");
	assert.equal(factorySrc.includes("getWorkspaceMcpTools"), false, "Turn 0 must never preload concrete MCP tool schemas");
	assert.equal(factorySrc.includes("partitionWorkspaceCustomTools"), false, "redundant dual-partition shell must stay deleted");

	const toolSearchSrc = fs.readFileSync(path.join(REPO_ROOT, "server", "tool-search.ts"), "utf8");
	const maxMatch = /MAX_RECOMMENDED_DIRECT_CUSTOM_TOOLS\s*=\s*(\d+)/.exec(toolSearchSrc);
	assert.ok(maxMatch, "tool-search direct budget constant must exist");
	const maxDirect = Number(maxMatch![1]);
	assert.equal(maxDirect, 25);
	assert.ok(19 + 2 + 4 <= maxDirect, "19 core + 2 search meta + 4 lazy MCP primitives must fit <= 25");
});

test("m4.5 guard 5: server/**/*.ts has zero circular import cycles", () => {
	const fileSet = new Set(serverFiles);
	const adj = new Map<string, string[]>();
	for (const file of serverFiles) {
		const src = fs.readFileSync(file, "utf8");
		const dir = path.dirname(file);
		const deps = new Set<string>();
		for (const match of src.matchAll(/from\s+"(\.[^"]+)"/g)) {
			const resolved = path.resolve(dir, match[1].replace(/\.js$/, ".ts"));
			if (fileSet.has(resolved)) deps.add(resolved);
		}
		adj.set(file, [...deps]);
	}
	const visited = new Set<string>();
	const stack: string[] = [];
	const cycles: string[] = [];
	const dfs = (node: string) => {
		visited.add(node);
		stack.push(node);
		for (const dep of adj.get(node) ?? []) {
			const idx = stack.indexOf(dep);
			if (idx >= 0) {
				cycles.push([...stack.slice(idx), dep].map((p) => path.relative(REPO_ROOT, p)).join(" -> "));
			} else if (!visited.has(dep)) {
				dfs(dep);
			}
		}
		stack.pop();
	};
	for (const file of serverFiles) {
		if (!visited.has(file)) dfs(file);
	}
	assert.deepEqual(cycles, [], `Unexpected circular dependencies: ${cycles.join("; ")}`);
});

test("m4.5 guard 7: M5.5 providers UI is the 4-file DSH rewrite with no tier-routing/key-pool/test-connection noise", () => {
	const providersDir = path.join(REPO_ROOT, "client/src/components/settings/providers");
	const files = fs
		.readdirSync(providersDir)
		.filter((name) => /\.(ts|tsx)$/.test(name))
		.sort();
	assert.deepEqual(files, ["AddProviderCard.tsx", "ModelListEditor.tsx", "ProviderEditorCard.tsx"]);
	const sources = [
		fs.readFileSync(path.join(REPO_ROOT, "client/src/components/settings/ProvidersSettingsPanel.tsx"), "utf8"),
		...files.map((name) => fs.readFileSync(path.join(providersDir, name), "utf8")),
	];
	const joined = sources.join("\n");
	for (const banned of ["ModelRoutingSection", "ProviderCatalogGrid", "测试连接", "Key 池", "reasoningModel", "fastModel", "quickSetupProvider", "testProvider"]) {
		assert.equal(joined.includes(banned), false, `Providers UI must not reintroduce legacy noise: ${banned}`);
	}
});
