import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

// 1. Build an isolated mock SEC_ARSENAL_DIR + WORKBENCH_DATA_DIR before importing server modules.
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-arsenal-loader-test-"));
const arsenalDir = path.join(tmpRoot, "mock-sec-arsenal");
const dataDir = path.join(tmpRoot, "workbench-data");
const skillsDir = path.join(arsenalDir, "skills");
const kbDir = path.join(arsenalDir, "kb");
const packsDir = path.join(arsenalDir, "packs");

process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.WORKBENCH_DATA_DIR = dataDir;

function writeText(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, "utf8");
}

function writeJson(filePath: string, value: unknown): void {
	writeText(filePath, JSON.stringify(value, null, 2));
}

function samePath(a: string, b: string): boolean {
	const left = path.resolve(a);
	const right = path.resolve(b);
	return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

// Ephemeral local TCP listener used to exercise tcp/http declarative probes deterministically.
const probeServer = net.createServer((socket) => {
	socket.end();
});
await new Promise<void>((resolve, reject) => {
	probeServer.once("error", reject);
	probeServer.listen(0, "127.0.0.1", () => resolve());
});
const probePort = (probeServer.address() as net.AddressInfo).port;

// ── Mock skills ──
writeText(
	path.join(skillsDir, "deep", "binary", "heap-tcache-demo", "SKILL.md"),
	[
		"---",
		"name: heap-tcache-demo",
		'title: "Glibc Tcache 演示技能"',
		"category: binary-re",
		"triggers: [tcache, heap, safe-linking]",
		'summary: "演示 tcache poisoning 与 safe-linking 绕过的标准流程"',
		"---",
		"",
		"# Heap Tcache Demo",
		"UNIQUE_SKILL_BODY_TOKEN_9f3a",
	].join("\n"),
);
writeText(
	path.join(skillsDir, "web", "standalone-jwt-skill.md"),
	[
		"---",
		"name: standalone-jwt-skill",
		'description: "独立 Markdown Skill：jwt-audit 算法混淆与密钥校验"',
		"---",
		"",
		"# Standalone JWT Skill",
		"UNIQUE_STANDALONE_SKILL_TOKEN_77b1",
	].join("\n"),
);
writeText(
	path.join(skillsDir, "web", "notes.md"),
	"# Notes\n\nThis supporting note should not become a standalone skill.\n",
);

// ── Mock knowledge base ──
writeText(
	path.join(kbDir, "02-Pwn", "glibc-tcache-poisoning.md"),
	[
		"---",
		'title: "glibc tcache poisoning 演示"',
		"category: 02-Pwn",
		"tags: [glibc, tcache, safe-linking]",
		"---",
		"",
		"# glibc tcache poisoning",
		"通过 safe-linking 与 tcache key 绕过验证 UNIQUE_KB_CONTENT_TOKEN_tcache",
	].join("\n"),
);

// ── Mock declarative packs ──
const existingProbeFile = path.join(arsenalDir, "inventory", "probe-target.txt");
writeText(existingProbeFile, "probe target");
writeJson(path.join(arsenalDir, "inventory", "machine-scan.json"), { status: "ready" });

writeJson(path.join(packsDir, "re-binary-pack", "pack.json"), {
	id: "re-binary-pack",
	name: "二进制逆向能力包",
	description: "面向 ELF/PE 的动静结合逆向分析能力包。",
	category: "binary-re",
	defaultEnabled: false,
	roleProfileId: "binary-re",
	nodeViewHint: "关键函数使用 canvas_upsert_node 保留 original_name / semantic_name 双轨字段",
	skillDirs: ["skills/deep"],
	skillTags: ["reverse", "binary"],
	kbCategories: ["02-Pwn"],
	promptAddon: "BINARY_RE_PROMPT_MARKER：先静态反编译再用动态调试核验关键分支与内存值。",
	defaultConfig: { preferredDebugger: "gdb" },
	tools: ["re_triage", "re_disasm"],
	probes: [
		{ label: "node-runtime", type: "cli", command: "node", args: ["--version"] },
		{ label: "existing-file", type: "path", path: existingProbeFile },
		{ label: "missing-file", type: "path", path: path.join(arsenalDir, "inventory", "missing.bin") },
		{ label: "tcp-listener", type: "tcp", host: "127.0.0.1", port: probePort, timeoutMs: 500 },
		{ label: "http-listener", type: "http", url: `http://127.0.0.1:${probePort}/mcp`, timeoutMs: 500 },
	],
	mcpSuggestions: [
		{ name: "re-mcp", transport: "stdio", command: "node", args: ["re-mcp.js"] },
		{ name: "ghidra-reva-mcp", transport: "http", url: "http://127.0.0.1:8081/mcp" },
		{ name: "x64dbg-mcp", transport: "stdio", command: "node", args: ["x64dbg-mcp.js"] },
	],
});

writeJson(path.join(packsDir, "codec-pack", "pack.json"), {
	id: "codec-pack",
	name: "不应覆盖内置名称",
	promptAddon: "EXTENDED_CODEC_PROMPT_ADDON",
	skillDirs: ["skills"],
	kbCategories: ["02-Pwn"],
	mcpSuggestions: [{ name: "codec-helper-mcp", transport: "stdio", command: "node", args: ["codec-mcp.js"] }],
});

writeText(path.join(packsDir, "broken-pack", "pack.json"), "{ this is not valid json");

const configMod = await import("../server/config.ts");
const dbMod = await import("../server/db.ts");
const roleMod = await import("../server/role-profiles.ts");
const tpMod = await import("../server/toolpack-manager.ts");
const skillMod = await import("../server/skill-registry.ts");
const kbMod = await import("../server/kb-manager.ts");

after(async () => {
	try {
		dbMod.db.close();
	} catch {
		/* ignore */
	}
	await new Promise<void>((resolve) => {
		probeServer.close(() => resolve());
	});
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
});

let wsSeq = 0;
function makeWorkspace() {
	wsSeq += 1;
	const root = path.join(dataDir, "workspaces", `ws_${wsSeq}`);
	fs.mkdirSync(root, { recursive: true });
	return dbMod.insertWorkspace({
		name: `Arsenal Loader Test ${wsSeq}`,
		slug: `arsenal-loader-test-${wsSeq}`,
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

async function runTool(tools: ToolLike[], name: string, params: Record<string, unknown>) {
	const tool = tools.find((t) => t.name === name);
	assert.ok(tool, `tool ${name} should exist`);
	return tool.execute(`call_${name}`, params);
}

test("config: resolves SEC_ARSENAL_DIR and getArsenalPaths from environment", () => {
	assert.equal(configMod.SEC_ARSENAL_DIR, path.resolve(arsenalDir));
	const paths = configMod.getArsenalPaths();
	assert.equal(paths.root, path.resolve(arsenalDir));
	assert.equal(paths.skillsDir, path.join(path.resolve(arsenalDir), "skills"));
	assert.equal(paths.kbDir, path.join(path.resolve(arsenalDir), "kb"));
	assert.equal(paths.packsDir, path.join(path.resolve(arsenalDir), "packs"));
	assert.equal(paths.inventoryDir, path.join(path.resolve(arsenalDir), "inventory"));
});

test("toolpack manager: discovers external packs, runs probes, merges codec-pack metadata without losing builtin tools", async () => {
	const ws = makeWorkspace();
	const manager = new tpMod.ToolpackManager();
	const views = (await manager.listWorkspaceToolpacks(ws.id)) as Array<Record<string, any>>;

	const rePack = views.find((v) => v.id === "re-binary-pack");
	assert.ok(rePack, "external re-binary-pack should be discovered");
	assert.equal(rePack.source, "external");
	assert.equal(rePack.roleProfileId, "binary-re");
	assert.ok(String(rePack.promptAddon || "").includes("BINARY_RE_PROMPT_MARKER"));
	assert.ok(rePack.packPath && fs.existsSync(String(rePack.packPath)));
	assert.equal(rePack.nodeViewHint.includes("original_name"), true);
	assert.deepEqual(rePack.skillTags, ["reverse", "binary"]);
	assert.deepEqual(rePack.kbCategories, ["02-Pwn"]);
	assert.ok(Array.isArray(rePack.skillDirs) && rePack.skillDirs.length === 1);
	assert.ok(samePath(rePack.skillDirs[0], path.join(skillsDir, "deep")));

	assert.equal(rePack.probes.length, 5);
	const probeByLabel = new Map(rePack.probes.map((p: { label: string }) => [p.label, p]));
	assert.equal(probeByLabel.get("node-runtime").available, true);
	assert.equal(probeByLabel.get("existing-file").available, true);
	assert.equal(probeByLabel.get("missing-file").available, false);
	assert.equal(probeByLabel.get("tcp-listener").available, true);
	assert.equal(probeByLabel.get("http-listener").available, true);
	assert.equal(rePack.ready, true);

	assert.equal(rePack.mcpSuggestions.length, 3);
	assert.deepEqual(
		rePack.mcpSuggestions.map((s: { name: string }) => s.name),
		["re-mcp", "ghidra-reva-mcp", "x64dbg-mcp"],
	);
	assert.equal(rePack.mcpBindSuggestion.name, "re-mcp");
	assert.equal(rePack.mcpBindSuggestion.alreadyBound, false);
	assert.equal(rePack.mcpSuggestions[0].transport, "stdio");
	assert.equal(rePack.mcpSuggestions[1].transport, "http");

	// Broken pack.json must be skipped silently.
	assert.equal(views.some((v) => v.id === "broken-pack"), false);

	const codecPack = views.find((v) => v.id === "codec-pack");
	assert.ok(codecPack, "builtin codec-pack must remain present");
	assert.equal(codecPack.source, "builtin");
	assert.equal(codecPack.name, "编解码与数据转换工具包");
	assert.deepEqual(codecPack.tools, [
		"codec_transform",
		"codec_hash",
		"codec_jwt_decode",
		"codec_regex_extract",
	]);
	assert.ok(String(codecPack.promptAddon || "").includes("EXTENDED_CODEC_PROMPT_ADDON"));
	assert.ok(codecPack.kbCategories.includes("02-Pwn"));
	assert.ok(codecPack.skillDirs.some((d: string) => samePath(d, skillsDir)));
	assert.ok(
		codecPack.mcpSuggestions.some((s: { name: string }) => s.name === "codec-helper-mcp"),
		"merged builtin pack should expose external MCP suggestions",
	);
	const builtinTools = manager.createEnabledTools(ws.id);
	assert.ok(builtinTools.some((t) => t.name === "codec_transform"), "builtin native tools must stay enabled");

	// Enabling an external pack persists state and injects its prompt addon + MCP summary.
	const enabled = (await manager.updateWorkspaceToolpack(ws.id, "re-binary-pack", { enabled: true })) as
		| Record<string, any>
		| undefined;
	assert.ok(enabled);
	assert.equal(enabled.enabled, true);
	assert.equal(enabled.config.preferredDebugger, "gdb");

	const addon = manager.getEnabledPromptAddon(ws.id);
	assert.ok(addon.includes("[re-binary-pack]"));
	assert.ok(addon.includes("BINARY_RE_PROMPT_MARKER"));
	assert.ok(addon.includes("re_triage"));
	assert.ok(addon.includes("re-mcp(未绑定)"));
	assert.equal(manager.buildPromptAddon(ws.id), addon);

	// Once an MCP is already bound, mcpBindSuggestion points at the first unbound suggestion.
	dbMod.insertMcpServer({
		workspace_id: ws.id,
		name: "re-mcp",
		transport: "stdio",
		command: "node",
		args: ["re-mcp.js"],
	});
	const viewsAfterBind = (await manager.listWorkspaceToolpacks(ws.id)) as Array<Record<string, any>>;
	const reAfterBind = viewsAfterBind.find((v) => v.id === "re-binary-pack");
	assert.ok(reAfterBind);
	assert.equal(reAfterBind.mcpSuggestions[0].alreadyBound, true);
	assert.equal(reAfterBind.mcpBindSuggestion.name, "ghidra-reva-mcp");
	assert.equal(reAfterBind.mcpBindSuggestion.alreadyBound, false);
});

test("role profiles: binary-re and pwn-exploit presets are registered and resolvable", () => {
	const ids = roleMod.ROLE_PROFILES.map((p: { id: string }) => p.id);
	assert.ok(ids.includes("binary-re"));
	assert.ok(ids.includes("pwn-exploit"));

	const binaryRe = roleMod.getEffectiveRoleProfile("binary-re");
	assert.equal(binaryRe.id, "binary-re");
	assert.equal(binaryRe.defaultTier, "reasoning");
	assert.ok(binaryRe.recommendedToolpacks.includes("re-binary-pack"));
	assert.ok(binaryRe.recommendedToolpacks.includes("codec-pack"));
	assert.deepEqual(binaryRe.subagentToolGroups, ["source", "ops", "toolpack", "kb", "memory", "mcp"]);
	for (const kw of ["reverse", "ghidra", "x64dbg", "decompile", "vm", "unpack", "anti-debug"]) {
		assert.ok(binaryRe.skillKeywords.includes(kw), `binary-re should include keyword ${kw}`);
	}
	for (const needle of [
		"canvas_upsert_node",
		"original_name",
		"semantic_name",
		"raw_pseudocode",
		"cleaned_code",
		"extracted_data",
		"canvas_group_nodes",
		"canvas_record_capability",
		"动态调试",
	]) {
		assert.ok(binaryRe.promptAddon.includes(needle), `binary-re promptAddon should mention ${needle}`);
	}

	const pwn = roleMod.getEffectiveRoleProfile("pwn-exploit");
	assert.equal(pwn.id, "pwn-exploit");
	assert.equal(pwn.defaultTier, "reasoning");
	assert.deepEqual(pwn.recommendedToolpacks, ["pwn-pack", "re-binary-pack", "codec-pack"]);
	assert.deepEqual(pwn.subagentToolGroups, ["source", "ops", "toolpack", "kb", "memory", "mcp"]);
	for (const kw of ["pwn", "heap", "rop", "stack", "format", "shellcode", "kernel", "pwndbg", "gdb", "glibc", "exploit", "ret2libc", "uaf", "tcache", "io_file"]) {
		assert.ok(pwn.skillKeywords.includes(kw), `pwn-exploit should include keyword ${kw}`);
	}
	for (const needle of [
		"checksec",
		"leak",
		"arbitrary read-write",
		"control-flow hijack",
		"canvas_record_capability",
		"canvas_upsert_node",
		"可复现脚本",
	]) {
		assert.ok(pwn.promptAddon.includes(needle), `pwn-exploit promptAddon should mention ${needle}`);
	}

	const general = roleMod.getEffectiveRoleProfile("general");
	for (const needle of ["spawn_subagent", "anchorNodeId", "binary-re", "pwn-exploit", "canvas_record_capability"]) {
		assert.ok(general.promptAddon.includes(needle), `general promptAddon should mention ${needle}`);
	}
});

test("skill registry: auto-indexes external sec-arsenal skills (SKILL.md + standalone .md) for search/read", async () => {
	const ws = makeWorkspace();
	const registry = new skillMod.SkillRegistry();
	registry.ensureSeeded();

	const listed = registry.listWorkspaceSkillBundles(ws.id);
	const bundle = listed.bundles.find((b) => b.id === "sec-arsenal");
	assert.ok(bundle, "sec-arsenal bundle should be auto-registered");
	const names = bundle.skills.map((s) => s.name);
	assert.ok(names.includes("heap-tcache-demo"));
	assert.ok(names.includes("standalone-jwt-skill"));
	assert.equal(names.includes("notes"), false, "supporting notes.md must not become a skill");

	const tcacheHits = registry.searchSkills(ws.id, "tcache", 10);
	assert.ok(tcacheHits.some((h) => h.name === "heap-tcache-demo"));

	// Frontmatter summary/triggers are used when no `description` field exists.
	const description = tcacheHits.find((h) => h.name === "heap-tcache-demo")?.description || "";
	assert.ok(description.includes("safe-linking"), "frontmatter triggers/summary should enrich searchable description");

	const jwtHits = registry.searchSkills(ws.id, "jwt-audit", 10);
	assert.ok(jwtHits.some((h) => h.name === "standalone-jwt-skill"));

	const tools = registry.createSkillTools(ws.id) as unknown as ToolLike[];
	const readRes = await runTool(tools, "skill_read", { name: "heap-tcache-demo" });
	assert.ok((readRes.content[0]?.text || "").includes("UNIQUE_SKILL_BODY_TOKEN_9f3a"));

	const standaloneRead = await runTool(tools, "skill_read", { name: "standalone-jwt-skill" });
	assert.ok((standaloneRead.content[0]?.text || "").includes("UNIQUE_STANDALONE_SKILL_TOKEN_77b1"));

	// Repeated seeding must not insert duplicate sec-arsenal sources.
	const sourcesBefore = listed.sources.filter((s) => s.bundle_id === "sec-arsenal").length;
	const registry2 = new skillMod.SkillRegistry();
	registry2.ensureSeeded();
	const sourcesAfter = registry2.listWorkspaceSkillBundles(ws.id).sources.filter((s) => s.bundle_id === "sec-arsenal").length;
	assert.equal(sourcesBefore, 1);
	assert.equal(sourcesAfter, 1);
});

test("kb manager: virtual read-only sec-arsenal KB participates in search/read without dirty DB rows or overriding user mounts", async () => {
	const ws = makeWorkspace();
	const kb = new kbMod.KbManager();

	const sources = kb.listSources(ws.id);
	const virtualSource = sources.find((s) => samePath(s.root_path, kbDir));
	assert.ok(virtualSource, "external sec-arsenal/kb should be auto-mounted as a default source");
	assert.equal(virtualSource.enabled, 1);
	assert.equal(virtualSource.name, "SEC Arsenal KB");
	assert.ok(virtualSource.file_count >= 1);

	const hits = kb.searchWorkspaceKb(ws.id, "safe-linking");
	const hit = hits.find((h) => h.relPath.includes("glibc-tcache-poisoning"));
	assert.ok(hit, "search should hit external KB content/tags");
	assert.equal(hit.sourceName, "SEC Arsenal KB");

	const file = kb.readKbFile(hit.sourceId, hit.relPath);
	assert.ok(file.content.includes("UNIQUE_KB_CONTENT_TOKEN_tcache"));

	// Virtual source must not be written into kb_sources (no dirty DB rows).
	const dbRows = dbMod.listKbSourcesByWorkspace(ws.id);
	assert.equal(dbRows.some((r) => samePath(r.root_path, kbDir)), false);
	assert.equal(dbRows.some((r) => r.id === virtualSource.id), false);

	// Listing repeatedly stays stable.
	const sourcesAgain = kb.listSources(ws.id);
	assert.equal(sourcesAgain.filter((s) => samePath(s.root_path, kbDir)).length, 1);

	// If a user manually mounts the same directory, their source is preserved and not shadowed.
	const ws2 = makeWorkspace();
	const mounted = kb.mountSource(ws2.id, { name: "My Arsenal KB", rootPath: kbDir, enabled: true });
	const sourcesWs2 = kb.listSources(ws2.id);
	const matching = sourcesWs2.filter((s) => samePath(s.root_path, kbDir));
	assert.equal(matching.length, 1);
	assert.equal(matching[0].id, mounted.id);
	assert.equal(matching[0].name, "My Arsenal KB");

	const kbTools = kb.createKbTools(ws2.id) as unknown as ToolLike[];
	const listRes = await runTool(kbTools, "kb_list", {});
	assert.ok((listRes.content[0]?.text || "").includes("My Arsenal KB"));
});
