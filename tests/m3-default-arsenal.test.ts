import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// Default startup regression: with NO SEC_ARSENAL_DIR override, the bundled
// workbench/sec-arsenal copy must expose the M7A 50-skill categorized system.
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

test("default env (no SEC_ARSENAL_DIR) resolves bundled copy and loads 50 categorized skills", () => {
	const expectedRoot = path.resolve(repoRoot, "sec-arsenal");
	assert.equal(configMod.SEC_ARSENAL_DIR, expectedRoot, "default must resolve in-repo sec-arsenal");
	assert.equal(
		path.resolve(configMod.getArsenalPaths().skillsDir),
		path.join(expectedRoot, "skills"),
	);

	const skillsRoot = path.join(expectedRoot, "skills");
	assert.equal(fs.existsSync(path.join(skillsRoot, "core")), false, "legacy skills/core must be removed");
	assert.equal(fs.existsSync(path.join(expectedRoot, "kb", "legacy-skills")), false, "legacy kb/legacy-skills must be removed");
	assert.equal(fs.existsSync(path.join(expectedRoot, "skills", "builtin")), false, "old builtin dir must be archived");
	assert.equal(fs.existsSync(path.join(expectedRoot, "kb", "entries", "kb001.json")), true, "structured KB seed must exist");

	const registry = new skillMod.SkillRegistry();
	const view = registry.listWorkspaceSkillBundles(workspace.id);
	const bundle = view.bundles.find((b) => b.id === "sec-arsenal");
	assert.ok(bundle, "sec-arsenal bundle must be auto-registered");
	assert.equal(bundle.totalCount, 50, "default registry must load exactly 50 categorized skills");
	assert.equal(view.skills.length, 50);
	const names = view.skills.map((s) => s.name);
	const expectedCategories: Record<string, number> = {
		command: 5,
		"recon-report": 4,
		web: 6,
		whitebox: 3,
		"cloud-mobile": 2,
		"ctf-infra": 4,
		pwn: 13,
		reverse: 13,
	};
	const actualCategories: Record<string, number> = {};
	for (const rel of fs.readdirSync(skillsRoot)) {
		const dir = path.join(skillsRoot, rel);
		if (!fs.statSync(dir).isDirectory()) continue;
		let count = 0;
		for (const sub of fs.readdirSync(dir, { withFileTypes: true })) {
			if (sub.isDirectory() && fs.existsSync(path.join(dir, sub.name, "SKILL.md"))) count += 1;
		}
		actualCategories[rel] = count;
	}
	assert.deepEqual(actualCategories, expectedCategories, "skill category counts must match the M7A layout");

	for (const key of [
		"cmd-src-pentest",
		"cmd-ctf-campaign",
		"root-self-evolve",
		"strat-blackbox-hunt",
		"strat-whitebox-audit",
		"fofa-lite-asset-recon",
		"web-search-recon",
		"vuln-report-evidence",
		"butian-report-submit",
		"web-js-api-mining",
		"web-business-logic",
		"whitebox-diff-1day",
		"whitebox-variant-fp",
		"binary-pwn-exploit",
		"binary-re-static",
	]) {
		assert.ok(names.includes(key), `${key} must be present`);
	}
	const revivedPwn = [
		"pwn-env-triage-patch", "pwn-stack-rop-ret2libc", "pwn-fmtstr-exploitation", "pwn-heap-tcache-fastbin",
		"pwn-heap-unsorted-largebin", "pwn-heap-fsop-iofile", "pwn-shellcode-seccomp-orw", "pwn-srop-dlresolve-advanced",
		"pwn-kernel-lpe-basics", "pwn-cross-arch-mips-arm", "pwn-vm-jit-interpreter", "pwn-exploit-stabilize-debug",
	];
	const revivedRe = [
		"re-triage-static-dynamic", "re-unpack-antidebug", "re-crypto-algo-recovery", "re-obfuscation-mba",
		"re-vm-bytecode", "re-go-rust-wasm", "re-python-pyc-packer", "re-dotnet-unity-game",
		"re-android-apk-jni", "re-emulation-sidechannel", "re-patch-hook-bypass", "re-to-pwn-handoff",
	];
	for (const key of [...revivedPwn, ...revivedRe]) {
		assert.ok(names.includes(key), `revived skill ${key} must be present`);
		const dir = revivedPwn.includes(key) ? "pwn" : "reverse";
		const base = path.join(skillsRoot, dir, key);
		for (const rel of ["SKILL.md", path.join("examples", "walkthrough.md"), path.join("references", "checklist.md"), path.join("scripts", "helper.py")]) {
			assert.equal(fs.existsSync(path.join(base, rel)), true, `${key} must keep companion file ${rel}`);
		}
	}
	assert.equal(names.includes("postmortem-distill"), false, "postmortem-distill must be removed");
	assert.equal(names.includes("legacy-outside-core"), false);

	const catalog = registry.buildCoreSkillCatalog(workspace.id);
	assert.match(catalog, /<skill_catalog count="50">/);
	assert.equal(catalog.split(/\r?\n/).filter((line) => line.startsWith("- ")).length, 50);
	for (const header of [
		"[Root 战役指挥与自进化]",
		"[Node 阶段与战术指挥]",
		"[资产测绘与报告交付]",
		"[Web · SRC 黑盒专项]",
		"[白盒代码审计]",
		"[移动与云原生]",
		"[内网 · 密码 · 取证 · 杂项]",
		"[Pwn · 二进制利用]",
		"[Reverse · 逆向分析]",
	]) {
		assert.ok(catalog.includes(header), `catalog must include grouped header ${header}`);
	}
	assert.ok(catalog.includes("- root-self-evolve:"));
	assert.ok(catalog.includes("- cmd-src-pentest:"));
	assert.ok(catalog.includes("Root 首轮仅加载 1 个战役 Skill（cmd-*）"));
	const cmdLine = catalog.split(/\r?\n/).find((line) => line.startsWith("- cmd-src-pentest:"));
	assert.ok(cmdLine);
	assert.ok(cmdLine.length <= "- cmd-src-pentest: ".length + 72 + 2, "each catalog entry must keep a <=72-char description");
});
