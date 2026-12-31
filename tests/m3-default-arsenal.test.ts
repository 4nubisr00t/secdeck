import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// Default startup regression: with NO SEC_ARSENAL_DIR override, the bundled
// workbench/sec-arsenal copy must expose exactly the cleaned 16 core skills.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "m3-default-arsenal-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const workspaceDir = path.join(tmpRoot, "ws");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(piDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

delete process.env.SEC_ARSENAL_DIR;
delete process.env.SEC_ARSENAL_KB_DIR;
delete process.env.SEC_ARSENAL_KB_ENTRIES_DIR;
delete process.env.WORKBENCH_KB_ENTRIES_DIR;
process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.WORKBENCH_LOCAL_PRESETS_FILE = path.join(tmpRoot, "no-local-presets.json");

const configMod = await import("../server/config.ts");
const skillMod = await import("../server/skill-registry.ts");
const dbMod = await import("../server/db.ts");

const workspace = dbMod.insertWorkspace({
	id: "ws_default_arsenal_test",
	name: "Default Arsenal Test WS",
	slug: "default-arsenal-test-ws",
	description: "throw-away workspace for default sec-arsenal test",
	root_dir: workspaceDir,
	target_source_dir: "",
	approval_mode: "auto",
	exec_backend: "host",
	exec_config_json: "{}",
});

after(() => {
	try {
		dbMod.closeDatabase();
	} catch {
		/* ignore */
	}
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	} catch {
		/* best-effort temp cleanup */
	}
});

test("default env (no SEC_ARSENAL_DIR) resolves bundled cleaned copy and loads 16 core skills", () => {
	const expectedRoot = path.resolve(repoRoot, "sec-arsenal");
	assert.equal(configMod.SEC_ARSENAL_DIR, expectedRoot, "default must resolve in-repo sec-arsenal");
	assert.equal(
		path.resolve(configMod.getArsenalPaths().skillsDir),
		path.join(expectedRoot, "skills"),
	);

	const coreDir = path.join(expectedRoot, "skills", "core");
	assert.equal(fs.existsSync(coreDir), true, "bundled sec-arsenal/skills/core must exist");
	const coreSkillFiles = fs
		.readdirSync(coreDir, { withFileTypes: true })
		.filter((d) => d.isDirectory() && fs.existsSync(path.join(coreDir, d.name, "SKILL.md")));
	assert.equal(coreSkillFiles.length, 16, "bundled sec-arsenal must contain exactly 16 core skills");
	assert.equal(fs.existsSync(path.join(expectedRoot, "skills", "builtin")), false, "old builtin dir must be archived");
	assert.equal(fs.existsSync(path.join(expectedRoot, "kb", "legacy-skills")), true, "legacy archive must exist");
	assert.equal(fs.existsSync(path.join(expectedRoot, "kb", "entries", "kb001.json")), true, "structured KB seed must exist");

	const registry = new skillMod.SkillRegistry();
	const view = registry.listWorkspaceSkillBundles(workspace.id);
	const bundle = view.bundles.find((b) => b.id === "sec-arsenal");
	assert.ok(bundle, "sec-arsenal bundle must be auto-registered");
	assert.equal(bundle.totalCount, 16, "default registry must load exactly 16 core skills");
	assert.equal(view.skills.length, 16);
	const names = view.skills.map((s) => s.name);
	assert.ok(names.includes("postmortem-distill"), "postmortem-distill must be present");
	assert.equal(names.includes("legacy-outside-core"), false);

	const catalog = registry.buildCoreSkillCatalog(workspace.id);
	assert.match(catalog, /<skill_catalog count="16">/);
	assert.equal(catalog.split(/\r?\n/).filter((line) => line.startsWith("- ")).length, 16);
	assert.ok(catalog.includes("- postmortem-distill:"));
});
