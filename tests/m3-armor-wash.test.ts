// M3 armor-wash acceptance tests:
// spill policy, loop detector, key-pool watchdog, Strix lazy MCP, Skill/KB core loading.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// ── Isolate every persisted artifact BEFORE importing server modules ──
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "m3-aw-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const arsenalDir = path.join(tmpRoot, "arsenal");
const skillsDir = path.join(arsenalDir, "skills");
const coreDir = path.join(skillsDir, "core");
const kbDir = path.join(arsenalDir, "kb");
const kbEntriesDir = path.join(kbDir, "entries");
const workspaceDir = path.join(tmpRoot, "ws");

fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(piDir, { recursive: true });
fs.mkdirSync(coreDir, { recursive: true });
fs.mkdirSync(kbEntriesDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

function writeSkillFixture(dir: string, name: string, description: string, marker: string): void {
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, "SKILL.md"),
		["---", `name: ${name}`, `description: ${description}`, "---", "", `# ${name}`, "", marker, ""].join("\n"),
		"utf8",
	);
}

writeSkillFixture(path.join(coreDir, "skill-alpha"), "skill-alpha", "Alpha web skill for tests", "ALPHA_MARKER_CONTENT");
writeSkillFixture(path.join(coreDir, "skill-beta"), "skill-beta", "Beta recon skill for tests", "BETA_MARKER_CONTENT");
// Legacy skill outside skills/core must never be picked up by the core arsenal source.
writeSkillFixture(
	path.join(skillsDir, "legacy-old"),
	"legacy-outside-core",
	"Legacy skill outside core",
	"LEGACY_MARKER_CONTENT",
);

fs.writeFileSync(
	path.join(kbEntriesDir, "kb001.json"),
	`${JSON.stringify(
		{
			id: "kb001",
			title: "初始基线条目",
			description: "pre-existing seed entry for kb manager test",
			detail: "seed detail",
			commands: ["echo seed"],
			tags: ["seed"],
			source: "fixture",
			created_at: "2026-01-01T00:00:00.000Z",
		},
		null,
		2,
	)}\n`,
	"utf8",
);

process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.WORKBENCH_LOCAL_PRESETS_FILE = path.join(tmpRoot, "no-local-presets.json");
delete process.env.SEC_ARSENAL_KB_DIR;
delete process.env.SEC_ARSENAL_KB_ENTRIES_DIR;
delete process.env.WORKBENCH_KB_ENTRIES_DIR;

// Dynamic imports happen AFTER the env above is set: server/config.ts reads it at load.
const spillMod = await import("../server/runtime/spill-policy.ts");
const loopMod = await import("../server/runtime/loop-detector.ts");
const watchdogMod = await import("../server/runtime/key-pool-watchdog.ts");
const lazyMcpMod = await import("../server/runtime/mcp-lazy-tools.ts");
const mcpMod = await import("../server/mcp-manager.ts");
const skillMod = await import("../server/skill-registry.ts");
const kbMod = await import("../server/kb-manager.ts");
const dbMod = await import("../server/db.ts");

const FIXTURE = fileURLToPath(new URL("./fixtures/mcp-fixture-server.mjs", import.meta.url));
const initialCwd = process.cwd();

const testWorkspace = dbMod.insertWorkspace({
	id: "ws_m3_armor_wash",
	name: "M3 Armor Wash WS",
	slug: "m3-armor-wash-ws",
	description: "throw-away workspace for m3-armor-wash tests",
	root_dir: workspaceDir,
	target_source_dir: "",
	approval_mode: "supervised",
	exec_backend: "host",
	exec_config_json: "{}",
});

after(() => {
	try {
		process.chdir(initialCwd);
	} catch {
		/* ignore */
	}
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

function assertNoPlaintextKeys(logs: string[], events: unknown[], keys: string[]): void {
	const haystack = `${logs.join("\n")}\n${JSON.stringify(events)}`;
	for (const key of keys) {
		assert.equal(haystack.includes(key), false, `plaintext key leaked into logs/events: ${key}`);
	}
}

function walkFiles(root: string): string[] {
	const out: string[] = [];
	if (!fs.existsSync(root)) return out;
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		const full = path.join(root, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(full));
		else if (entry.isFile()) out.push(full);
	}
	return out;
}

// ── 1) SpillPolicy ─────────────────────────────────────────────────────────────

test("SpillPolicy: keeps head/tail, spills full original, formats notice, exempts read, passes small output", () => {
	const spillWork = path.join(dataDir, "spill-main");
	fs.mkdirSync(spillWork, { recursive: true });
	const policy = new spillMod.SpillPolicy({ maxInlineTokens: 200, workingDir: spillWork });

	const headMarker = "HEAD_MARKER_ALPHA ";
	const middleMarker = "UNIQUE_MIDDLE_TOKEN_7c1e";
	const tailMarker = " TAIL_MARKER_OMEGA";
	const original = `${headMarker}${"A".repeat(1200)} ${middleMarker} ${"B".repeat(1200)}${tailMarker}`;
	const originalTokens = spillMod.estimateTextTokens(original);

	const decision = policy.apply("bash", original, { workingDir: spillWork });
	assert.equal(decision.spilled, true);
	assert.ok(decision.filePath, "spilled decision must expose filePath");
	assert.equal(decision.originalTokens, originalTokens);
	assert.ok(decision.originalTokens > 400, "test fixture must be far over the 200 token budget");

	assert.equal(decision.text.startsWith(headMarker), true, "head of the original text must be retained");
	assert.ok(decision.text.includes(tailMarker), "tail of the original text must be retained");
	assert.ok(decision.text.indexOf(tailMarker) < decision.text.indexOf("(Omitted"), "tail must precede the notice");
	assert.equal(decision.text.includes(middleMarker), false, "middle token should be omitted");
	assert.ok(decision.text.length < original.length / 2, "returned text must be much smaller than the original");

	const returnedTokens = spillMod.estimateTextTokens(decision.text);
	assert.ok(
		returnedTokens <= 200 || returnedTokens <= decision.originalTokens / 2,
		`returned text should respect the budget or shrink substantially (returned=${returnedTokens}, original=${decision.originalTokens})`,
	);
	assert.ok(returnedTokens < decision.originalTokens, "returned text must be smaller than the original");

	assert.equal(fs.existsSync(decision.filePath!), true);
	assert.equal(fs.readFileSync(decision.filePath!, "utf8"), original, "spill file must contain the complete original text");
	assert.equal(path.dirname(decision.filePath!), path.join(spillWork, "spills"));

	assert.ok(decision.notice, "decision.notice must be populated");
	assert.equal(
		decision.notice,
		spillMod.formatSpillNotice(decision.omittedBytes!, decision.filePath!),
		"notice must be the canonical formatter output",
	);
	assert.match(decision.notice!, /^\(Omitted \d+ bytes\. Full formatted result stored at: /);
	assert.ok(decision.notice!.includes(decision.filePath!), "notice must contain the spill path");
	assert.ok(decision.notice!.includes("Use read with offset/limit"), "notice must point callers at read");
	assert.ok(decision.omittedBytes! > 0);
	assert.ok(decision.omittedBytes! < Buffer.byteLength(original, "utf8"));
	assert.ok(decision.text.includes(decision.notice!), "returned text must include the notice");

	// read / read_image are exempt from spilling.
	const readDecision = policy.apply("read", original, { workingDir: spillWork });
	assert.equal(readDecision.spilled, false);
	assert.equal(readDecision.text, original);
	assert.deepEqual(readDecision.content, [{ type: "text", text: original }]);
	const readImageDecision = policy.apply("read_image", original, { workingDir: spillWork });
	assert.equal(readImageDecision.spilled, false);
	assert.equal(readImageDecision.text, original);

	// Output already within budget passes through untouched.
	const small = "small output under budget";
	const passthrough = policy.apply("bash", small, { workingDir: spillWork });
	assert.equal(passthrough.spilled, false);
	assert.equal(passthrough.text, small);
	assert.equal(passthrough.notice, undefined);
});

test("SpillPolicy: image blocks are kept whole or omitted, and omittedImages is counted", () => {
	const spillWork = path.join(dataDir, "spill-images");
	fs.mkdirSync(spillWork, { recursive: true });
	const policy = new spillMod.SpillPolicy({ maxInlineTokens: 300, imageTokenCost: 60, workingDir: spillWork });

	const imageA = { type: "image", mimeType: "image/png", path: "C:/tmp/one.png", data: "AAAA" };
	const imageB = { type: "image", mimeType: "image/png", path: "C:/tmp/two.png", data: "BBBB" };
	const imageC = { type: "image", mimeType: "image/png", path: "C:/tmp/three.png", data: "CCCC" };
	const textBlock = { type: "text", text: "X".repeat(2000) };
	const blocks = [imageA, textBlock, imageB, imageC];

	const decision = policy.apply("screenshot", blocks, { workingDir: spillWork });
	assert.equal(decision.spilled, true);
	assert.ok(decision.filePath);
	assert.equal(decision.originalTokens, 60 + 500 + 60 + 60);
	assert.equal(decision.omittedImages, 1, "exactly the middle image must be omitted");

	const keptImages = decision.content.filter((b) => b.type === "image");
	assert.equal(keptImages.length, 2);
	assert.deepEqual(keptImages, [imageA, imageC], "kept image blocks must be preserved whole and in order");
	assert.equal(decision.text.includes("one.png"), true);
	assert.equal(decision.text.includes("three.png"), true);
	assert.equal(decision.text.includes("two.png"), false, "omitted image must not be referenced as kept");
	assert.equal((decision.text.match(/\[Image:/g) || []).length, 2);

	assert.ok(decision.notice);
	assert.match(decision.notice!, /^\(Omitted \d+ bytes, 1 images\. /);
	assert.ok(decision.notice!.includes(decision.filePath!));
	assert.ok(decision.text.includes(decision.notice!));
	assert.ok(decision.omittedBytes! > 0);
	const returnedTokens = spillMod.estimateTextTokens(decision.text);
	assert.ok(returnedTokens <= 300, `spilled image text should fit budget, got ${returnedTokens}`);

	const persisted = fs.readFileSync(decision.filePath!, "utf8");
	assert.ok(persisted.includes("one.png") && persisted.includes("two.png") && persisted.includes("three.png"));
});

test("SpillPolicy: write failure (throwing or no-op writer) keeps original and records lastWarning", () => {
	const failDir = path.join(dataDir, "spill-fail");
	const longText = `FAILURE_MARKER ${"Q".repeat(2000)}`;

	const warnings: string[] = [];
	const throwingPolicy = new spillMod.SpillPolicy({
		maxInlineTokens: 100,
		workingDir: failDir,
		logger: { warn: (message: string) => warnings.push(message) },
		writeFile: () => {
			throw new Error("injected disk full");
		},
	});
	const thrown = throwingPolicy.apply("bash", longText);
	assert.equal(thrown.spilled, false);
	assert.equal(thrown.text, longText);
	assert.deepEqual(thrown.content, [{ type: "text", text: longText }]);
	assert.ok(throwingPolicy.lastWarning, "lastWarning must be set when the writer throws");
	assert.match(throwingPolicy.lastWarning!, /failed to spill bash/);
	assert.match(throwingPolicy.lastWarning!, /injected disk full/);
	assert.equal(warnings.length, 1);
	assert.ok(warnings[0].startsWith("spill-policy: "));
	assert.equal(warnings[0], `spill-policy: ${throwingPolicy.lastWarning}`);
	const spillsDir = path.join(failDir, "spills");
	assert.equal(!fs.existsSync(spillsDir) || fs.readdirSync(spillsDir).length === 0, true);

	const noopPolicy = new spillMod.SpillPolicy({
		maxInlineTokens: 100,
		workingDir: failDir,
		logger: { warn: () => {} },
		writeFile: () => {
			/* deliberately writes nothing: rename must fail and be handled */
		},
	});
	const noop = noopPolicy.apply("bash", longText);
	assert.equal(noop.spilled, false);
	assert.equal(noop.text, longText);
	assert.deepEqual(noop.content, [{ type: "text", text: longText }]);
	assert.ok(noopPolicy.lastWarning, "lastWarning must be set when the writer produces no spill file");
	assert.match(noopPolicy.lastWarning!, /failed to spill bash/);
});

// ── 2) LoopDetector ────────────────────────────────────────────────────────────

test("LoopDetector: 3 hits warn, 5 hits break, onBreak fires exactly once", () => {
	const now = 1_700_000_000_000;
	const signals: any[] = [];
	const detector = new loopMod.LoopDetector({
		window: 12,
		warnThreshold: 3,
		breakThreshold: 5,
		now: () => now,
		onBreak: (signal: any) => signals.push(signal),
	});
	const args = { command: "nmap -sV 127.0.0.1", target: "127.0.0.1" };
	const decisions: Array<string | null> = [];
	for (let i = 0; i < 6; i += 1) decisions.push(detector.check("bash", args));

	assert.deepEqual(decisions, [null, null, "warn", "warn", "break", "break"]);
	assert.equal(signals.length, 1, "onBreak must fire only once for the same repeated signature");
	const signal = signals[0];
	assert.equal(signal.type, "loop_stall");
	assert.equal(signal.toolName, "bash");
	assert.equal(signal.argsPrefix, loopMod.normalizeLoopArgs(args).slice(0, 500));
	assert.equal(signal.count, 5);
	assert.equal(signal.window, 12);
	assert.equal(signal.at, now);
	assert.equal("errorSignature" in signal, false);
});

test("LoopDetector: sliding window expiry drops old signatures and resets the count", () => {
	const signals: any[] = [];
	const detector = new loopMod.LoopDetector({
		window: 12,
		warnThreshold: 3,
		breakThreshold: 5,
		now: () => 12345,
		onBreak: (signal: any) => signals.push(signal),
	});
	const repeatedArgs = { tool: "scan", target: "same-target" };
	for (let i = 0; i < 5; i += 1) detector.check("bash", repeatedArgs);
	assert.equal(signals.length, 1);
	const originalSig = detector.lastSig;

	for (let i = 0; i < 12; i += 1) {
		assert.equal(detector.check("bash", { tool: "other", iteration: i }), null);
	}
	assert.equal(detector.getRecent().length, 12);
	assert.equal(detector.getRecent().includes(originalSig), false, "old signature must have left the window");

	// Count restarts from 1 after the old occurrence window expired.
	assert.equal(detector.check("bash", repeatedArgs), null);
	assert.equal(detector.check("bash", repeatedArgs), null);
	assert.equal(detector.check("bash", repeatedArgs), "warn");
	assert.equal(detector.check("bash", repeatedArgs), "warn");
	assert.equal(detector.check("bash", repeatedArgs), "break");
	assert.equal(signals.length, 1, "already-signaled break signature must not re-emit");
});

test("LoopDetector: distinct errorSignature values are counted as distinct signatures", () => {
	const signals: any[] = [];
	const detector = new loopMod.LoopDetector({
		window: 12,
		warnThreshold: 3,
		breakThreshold: 5,
		now: () => 99,
		onBreak: (signal: any) => signals.push(signal),
	});
	const args = { command: "curl same-url" };
	for (let i = 0; i < 5; i += 1) detector.check("bash", args, "HTTP 401 unauthorized");
	assert.equal(signals.length, 1);
	assert.equal(signals[0].errorSignature, "HTTP 401 unauthorized");

	// Same tool/args without an error must not be counted with the errored signature.
	assert.equal(detector.check("bash", args), null);

	// A different error signature accumulates its own independent count.
	const second: Array<string | null> = [];
	for (let i = 0; i < 5; i += 1) second.push(detector.check("bash", args, "HTTP 500 timeout"));
	assert.deepEqual(second, [null, null, "warn", "warn", "break"]);
	assert.equal(signals.length, 2);
	assert.equal(signals[1].errorSignature, "HTTP 500 timeout");
	assert.equal(signals[1].count, 5);
	assert.deepEqual(
		signals.map((s) => s.errorSignature),
		["HTTP 401 unauthorized", "HTTP 500 timeout"],
	);
});

// ── 3) KeyPoolWatchdog ─────────────────────────────────────────────────────────

test("KeyPoolWatchdog: 429 is transient; 401 rotates same provider, then cooldown, then same-family backup; 1h blacklist holds", () => {
	const t0 = 1_800_000_000_000;
	let now = t0;
	const P_KEY_1 = "sk-helunox-PLAINTEXT-AAA111";
	const P_KEY_2 = "sk-helunox-PLAINTEXT-BBB222";
	const B_KEY = "sk-backup-PLAINTEXT-CCC333";
	const C_KEY = "sk-claude-PLAINTEXT-DDD444";
	const logs: string[] = [];
	const events: any[] = [];
	const providers = [
		{
			id: "helunox",
			displayName: "Helunox",
			baseUrl: "https://api.helunox.invalid",
			apiKey: `${P_KEY_1}\n${P_KEY_2}`,
			enabled: true,
			models: ["helunox-deepseek-chat"],
		},
		// Deliberately placed before the same-family backup to prove it is never mis-selected.
		{
			id: "claude-other",
			displayName: "Other Claude",
			baseUrl: "https://api.claude.invalid",
			apiKey: C_KEY,
			enabled: true,
			models: ["claude-3-7-sonnet"],
		},
		{
			id: "helunox-backup",
			displayName: "Helunox Backup",
			baseUrl: "https://backup.helunox.invalid",
			apiKey: B_KEY,
			enabled: true,
			models: ["deepseek-reasoner"],
		},
	];
	const watchdog = new watchdogMod.KeyPoolWatchdog({
		providers,
		now: () => now,
		logger: (line: string) => logs.push(line),
		onEvent: (event: any) => events.push(event),
	});
	const model = "helunox-deepseek-chat";

	// Transient 429: no rotation, no blacklisting, no cooldown consumed.
	const transient = watchdog.handleFailure({
		provider: "helunox",
		model,
		error: { status: 429, message: "rate limit exceeded" },
	});
	assert.equal(transient.rotated, false);
	assert.equal(transient.reason, "transient");
	assert.equal(transient.classification.category, "rate_limit");
	assert.deepEqual(watchdog.getActiveSelection(), { provider: null, model: null, keyIndex: 0 });
	assert.deepEqual(watchdog.getBlacklistSnapshot(), { keyHashes: [], routes: [] });
	assert.equal(events.length, 0);

	// Permanent 401: switch to the next key of the same provider.
	const first = watchdog.handleFailure({
		provider: "helunox",
		model,
		error: { status: 401, message: "invalid api key" },
	});
	assert.equal(first.rotated, true);
	assert.equal(first.reason, "key_failure");
	assert.equal(first.classification.category, "auth");
	assert.equal(first.fromProvider, "helunox");
	assert.equal(first.toProvider, "helunox");
	assert.equal(first.toModel, model);
	assert.equal(first.keyIndex, 1);
	assert.equal(first.family, "deepseek");
	assert.deepEqual(watchdog.getActiveSelection(), { provider: "helunox", model, keyIndex: 1 });
	assert.equal(watchdog.getActiveKey("helunox"), P_KEY_2);
	assert.equal(watchdog.isKeyTried("helunox", P_KEY_1), true);
	assert.equal(watchdog.isKeyTried("helunox", P_KEY_2), false);
	assert.equal(watchdog.isRouteBlacklisted("helunox", model), false);
	assert.equal(events.length, 1);
	assert.equal(events[0].type, "provider_rotation");
	assert.equal(events[0].reason, "auth");
	assert.equal(events[0].fromProvider, "helunox");
	assert.equal(events[0].toProvider, "helunox");
	assert.equal(events[0].toModel, model);
	assert.equal(events[0].keyIndex, 1);
	assert.equal(events[0].family, "deepseek");
	assert.equal(events[0].at, t0);

	// Within the 5-minute cooldown a permanent failure must not rotate, even though a backup exists.
	now = t0 + 60_000;
	const cooled = watchdog.handleFailure({
		provider: "helunox",
		model,
		error: { status: 403, message: "forbidden" },
	});
	assert.equal(cooled.rotated, false);
	assert.equal(cooled.reason, "cooldown");
	assert.equal(cooled.classification.category, "auth");
	assert.equal(cooled.family, "deepseek");
	assert.deepEqual(watchdog.getActiveSelection(), { provider: "helunox", model, keyIndex: 1 });
	assert.equal(events.length, 1);
	assert.equal(watchdog.isKeyTried("helunox", P_KEY_2), true);
	assert.equal(watchdog.isRouteBlacklisted("helunox", model), true);
	assert.ok(logs.some((line) => line.includes("rotation cooldown")));

	// Past the 5-minute cooldown: rotate to the same-family backup and its matching deepseek model.
	now = t0 + 361_000;
	const second = watchdog.handleFailure({
		provider: "helunox",
		model,
		error: { status: 401, message: "invalid api key" },
	});
	assert.equal(second.rotated, true);
	assert.equal(second.reason, "key_failure");
	assert.equal(second.fromProvider, "helunox");
	assert.equal(second.toProvider, "helunox-backup");
	assert.equal(second.toModel, "deepseek-reasoner");
	assert.equal(second.keyIndex, 0);
	assert.equal(second.family, "deepseek");
	assert.deepEqual(watchdog.getActiveSelection(), {
		provider: "helunox-backup",
		model: "deepseek-reasoner",
		keyIndex: 0,
	});
	assert.equal(watchdog.getActiveKey("helunox-backup"), B_KEY);
	assert.equal(events.length, 2);
	assert.equal(events[1].fromProvider, "helunox");
	assert.equal(events[1].toProvider, "helunox-backup");
	assert.equal(events[1].toModel, "deepseek-reasoner");
	assert.equal(events[1].family, "deepseek");
	assert.equal(events.some((event) => event.toProvider === "claude-other"), false);
	assert.equal(watchdog.isKeyTried("claude-other", C_KEY), false);

	// Still well within the 1-hour blacklist: failed keys/routes must not be selected again.
	assert.equal(watchdog.isKeyTried("helunox", P_KEY_1), true);
	assert.equal(watchdog.isKeyTried("helunox", P_KEY_2), true);
	assert.equal(watchdog.isRouteBlacklisted("helunox", model), true);
	now += 5 * 60_000 + 1_000;
	const exhausted = watchdog.handleFailure({
		provider: "helunox-backup",
		model: "deepseek-reasoner",
		error: { status: 401, message: "invalid api key" },
	});
	assert.equal(exhausted.rotated, false);
	assert.equal(exhausted.reason, "exhausted");
	assert.equal(exhausted.classification.category, "auth");
	assert.equal(exhausted.family, "deepseek");
	assert.equal(exhausted.toProvider, undefined);
	assert.deepEqual(watchdog.getActiveSelection(), {
		provider: "helunox-backup",
		model: "deepseek-reasoner",
		keyIndex: 0,
	});
	assert.equal(events.length, 2);
	assert.equal(watchdog.isRouteBlacklisted("helunox-backup", "deepseek-reasoner"), true);
	assert.ok(logs.some((line) => line.includes("no healthy key/route left in family=deepseek")));

	// The 1-hour TTL expires old failures while newer ones remain blacklisted.
	const afterPrimaryTtl = t0 + 4_000_000;
	assert.equal(watchdog.isKeyTried("helunox", P_KEY_1, afterPrimaryTtl), false);
	assert.equal(watchdog.isKeyTried("helunox", P_KEY_2, afterPrimaryTtl), false);
	assert.equal(watchdog.isRouteBlacklisted("helunox", model, afterPrimaryTtl), false);
	assert.equal(watchdog.isKeyTried("helunox-backup", B_KEY, afterPrimaryTtl), true);
	assert.equal(watchdog.isRouteBlacklisted("helunox-backup", "deepseek-reasoner", afterPrimaryTtl), true);

	assertNoPlaintextKeys(logs, events, [P_KEY_1, P_KEY_2, B_KEY, C_KEY]);
	assertNoPlaintextKeys(watchdog.getLogs(), [], [P_KEY_1, P_KEY_2, B_KEY, C_KEY]);
});

test("KeyPoolWatchdog: duplicate observation of the same failure returns the cached rotation once", () => {
	let now = 1_850_000_000_000;
	const K1 = "sk-dedupe-PLAINTEXT-ONE111";
	const K2 = "sk-dedupe-PLAINTEXT-TWO222";
	const events: any[] = [];
	const watchdog = new watchdogMod.KeyPoolWatchdog({
		providers: [
			{
				id: "dedupe-provider",
				apiKey: `${K1}\n${K2}`,
				enabled: true,
				models: ["deepseek-chat"],
			},
		],
		now: () => now,
		onEvent: (event: any) => events.push(event),
	});
	const first = watchdog.handleFailure({
		provider: "dedupe-provider",
		model: "deepseek-chat",
		error: { status: 401, message: "invalid api key" },
	});
	assert.equal(first.rotated, true);
	assert.equal(first.keyIndex, 1);
	assert.equal(first.deduplicated, undefined);
	assert.equal(events.length, 1);

	// Pi stream boundary and the session/worker recovery catch both see the same failure.
	now += 1_000;
	const duplicate = watchdog.handleFailure({
		provider: "dedupe-provider",
		model: "deepseek-chat",
		error: { status: 401, message: "invalid api key" },
	});
	assert.equal(duplicate.rotated, true);
	assert.equal(duplicate.deduplicated, true);
	assert.equal(duplicate.keyIndex, 1);
	assert.equal(duplicate.toProvider, "dedupe-provider");
	assert.equal(events.length, 1, "duplicate observation must not emit a second rotation event");
	assert.equal(watchdog.isKeyTried("dedupe-provider", K1), true);
	assert.equal(watchdog.isKeyTried("dedupe-provider", K2), false, "newly selected key must not be poisoned");
	assert.equal(watchdog.getActiveKey("dedupe-provider"), K2);
	assert.deepEqual(watchdog.getActiveSelection(), {
		provider: "dedupe-provider",
		model: "deepseek-chat",
		keyIndex: 1,
	});
	assertNoPlaintextKeys(watchdog.getLogs(), events, [K1, K2]);
});

test("KeyPoolWatchdog: 7th rotation within an hour is blocked by the 6/hour storm lock", () => {
	let now = 1_900_000_000_000;
	const model = "deepseek-chat";
	const keysA = [1, 2, 3, 4].map((i) => `sk-storm-a-PLAINTEXT-${i}0000`);
	const keysB = [1, 2, 3, 4].map((i) => `sk-storm-b-PLAINTEXT-${i}0000`);
	const logs: string[] = [];
	const events: any[] = [];
	const watchdog = new watchdogMod.KeyPoolWatchdog({
		providers: [
			{ id: "pa", displayName: "Provider A", apiKey: keysA.join("\n"), enabled: true, models: [model] },
			{ id: "pb", displayName: "Provider B", apiKey: keysB.join("\n"), enabled: true, models: [model] },
		],
		now: () => now,
		logger: (line: string) => logs.push(line),
		onEvent: (event: any) => events.push(event),
	});
	const authError = { status: 401, message: "invalid api key" };

	// 4 rotations: 3 within provider A, then 1 cross-provider to B.
	for (let i = 0; i < 4; i += 1) {
		if (i > 0) now += 6 * 60_000;
		const result = watchdog.handleFailure({ provider: "pa", model, error: authError });
		assert.equal(result.rotated, true, `pa rotation ${i + 1} must succeed (reason=${result.reason})`);
		assert.equal(result.reason, "key_failure");
	}
	assert.deepEqual(watchdog.getActiveSelection(), { provider: "pb", model, keyIndex: 0 });

	// 2 more rotations inside provider B reach the 6/hour cap.
	for (let i = 0; i < 2; i += 1) {
		now += 6 * 60_000;
		const result = watchdog.handleFailure({ provider: "pb", model, error: authError });
		assert.equal(result.rotated, true, `pb rotation ${i + 1} must succeed (reason=${result.reason})`);
		assert.equal(result.reason, "key_failure");
		assert.equal(result.keyIndex, i + 1);
	}
	assert.deepEqual(watchdog.getActiveSelection(), { provider: "pb", model, keyIndex: 2 });
	assert.equal(events.length, 6);

	// A healthy key still exists, but the 7th rotation within the hour is locked out.
	now += 6 * 60_000;
	const blocked = watchdog.handleFailure({ provider: "pb", model, error: authError });
	assert.equal(blocked.rotated, false);
	assert.equal(blocked.reason, "storm_lock");
	assert.equal(blocked.classification.category, "auth");
	assert.deepEqual(watchdog.getActiveSelection(), { provider: "pb", model, keyIndex: 2 });
	assert.equal(events.length, 6);
	assert.ok(logs.some((line) => line.includes("rotation cap (6/h) hit")));

	assertNoPlaintextKeys(logs, events, [...keysA, ...keysB]);
	assertNoPlaintextKeys(watchdog.getLogs(), [], [...keysA, ...keysB]);
});

// ── 4) Strix 4-step lazy MCP ───────────────────────────────────────────────────

test("Strix lazy MCP: list -> search -> schema -> call, long output spills via SpillPolicy", async () => {
	const origCwd = process.cwd();
	const lazyWorkDir = path.join(workspaceDir, "w");
	fs.mkdirSync(lazyWorkDir, { recursive: true });
	const pidfile = path.join(tmpRoot, "lazy-mcp-pid.log");
	const row = dbMod.insertMcpServer({
		workspace_id: testWorkspace.id,
		name: "lazy-fixture",
		transport: "stdio",
		command: process.execPath,
		args: [FIXTURE, "normal", `--pidfile=${pidfile}`],
		env: {},
		url: null,
		headers: {},
		enabled: true,
	});
	const mgr = new mcpMod.McpManager();
	let cleanupError: unknown = null;

	try {
		// The relative cwd "w" keeps the spill notice path short enough to fit maxInlineTokens=50.
		process.chdir(workspaceDir);
		const cwd = "w";
		const policy = new spillMod.SpillPolicy({ maxInlineTokens: 50 });
		const tools = lazyMcpMod.createLazyMcpTools({
			workspaceId: testWorkspace.id,
			cwd,
			mcpManager: mgr,
			spillPolicy: policy,
		}) as any[];
		const byName = new Map<string, any>(tools.map((tool) => [tool.name, tool]));
		const listTool = byName.get("list_mcps");
		const searchTool = byName.get("search_mcp_tools");
		const schemaTool = byName.get("get_mcp_tool_schema");
		const callTool = byName.get("call_mcp");
		assert.ok(listTool && searchTool && schemaTool && callTool, "all four lazy MCP tools must be registered");

		// Step 1: list connections only — no schemas, no tools array.
		const listResult = await listTool.execute("lazy-list", {});
		const listed = JSON.parse(listResult.content[0].text);
		assert.equal(listResult.details.connections.length, 1);
		assert.equal(listed.connections.length, 1);
		const connection = listResult.details.connections[0];
		assert.equal(connection.id, row.id);
		assert.equal(connection.name, "lazy-fixture");
		assert.equal(connection.state, "idle");
		assert.equal(connection.dead, false);
		assert.equal(connection.tool_count, null);
		assert.equal("tools" in connection, false);
		assert.equal("schema" in connection, false);
		assert.equal("input_schema" in connection, false);
		assert.equal(listResult.content[0].text.includes("input_schema"), false);
		assert.equal(listResult.content[0].text.includes("inputSchema"), false);

		// Step 2: search connects lazily and returns names/descriptions only.
		const searchResult = await searchTool.execute("lazy-search", { connection: row.id, query: "echo" });
		assert.equal(searchResult.isError, undefined);
		assert.ok(searchResult.details.matches.length >= 1);
		const echoMatch = searchResult.details.matches.find((m: any) => m.name === "echo");
		assert.ok(echoMatch, "echo tool must be found");
		assert.deepEqual(Object.keys(echoMatch).sort(), ["active", "description", "name"]);
		assert.equal(echoMatch.active, true);
		assert.equal(searchResult.content[0].text.includes("input_schema"), false);
		assert.equal(searchResult.content[0].text.includes("inputSchema"), false);
		assert.equal("schema" in echoMatch, false);

		// Step 3: fetch the complete input schema on demand.
		const schemaResult = await schemaTool.execute("lazy-schema", { connection: row.id, tool: "echo" });
		assert.equal(schemaResult.isError, undefined);
		const schema = schemaResult.details;
		assert.equal(schema.connection, row.id);
		assert.equal(schema.name, "echo");
		assert.equal(schema.input_schema.type, "object");
		assert.equal(schema.input_schema.properties.text.type, "string");
		assert.deepEqual(schema.input_schema.required, ["text"]);
		const parsedSchemaText = JSON.parse(schemaResult.content[0].text);
		assert.equal(parsedSchemaText.input_schema.properties.text.type, "string");

		// Step 4a: short call passes through unspilled.
		const shortResult = await callTool.execute("lazy-call-short", {
			connection: row.id,
			tool: "echo",
			arguments: { text: "hello mcp" },
		});
		assert.equal(shortResult.isError, undefined);
		assert.equal(shortResult.details.ok, true);
		assert.equal(shortResult.details.connection, row.id);
		assert.equal(shortResult.details.tool, "echo");
		assert.equal(shortResult.details.spilled, undefined);
		assert.equal(shortResult.content[0].text, "echo: hello mcp");

		// Step 4b: long call triggers SpillPolicy (maxInlineTokens=50).
		const longText = "Z".repeat(400);
		const longResult = await callTool.execute("lazy-call-long", {
			connection: row.id,
			tool: "echo",
			arguments: { text: longText },
		});
		assert.equal(longResult.isError, undefined);
		assert.equal(longResult.details.ok, true);
		assert.equal(longResult.details.spilled, true, "long call_mcp output must be spilled");
		assert.equal(typeof longResult.details.spilledFilePath, "string");
		const relSpillPath = longResult.details.spilledFilePath as string;
		assert.equal(longResult.details.spilledRelPath, relSpillPath);
		assert.ok(relSpillPath.includes(path.join("w", ".secdeck", "spills")));
		assert.ok(relSpillPath.endsWith(".txt"));
		assert.ok(relSpillPath.includes("call_mcp"));
		const absSpillPath = path.resolve(lazyWorkDir, "..", relSpillPath);
		assert.equal(fs.existsSync(absSpillPath), true, `spill file must exist at ${absSpillPath}`);
		assert.equal(fs.readFileSync(absSpillPath, "utf8"), `echo: ${longText}`);
		const spilledText = longResult.content[0].text as string;
		assert.ok(spilledText.includes("(Omitted "));
		assert.ok(spilledText.includes(relSpillPath));
		assert.equal(spilledText.includes(longText), false);
		assert.ok(longResult.details.omittedBytes > 0);
		assert.ok(spillMod.estimateTextTokens(spilledText) < spillMod.estimateTextTokens(`echo: ${longText}`));
	} finally {
		try {
			await mgr.disconnectAll();
		} catch (err) {
			cleanupError = err;
		}
		dbMod.deleteMcpServerRow(row.id);
		process.chdir(origCwd);
	}

	if (cleanupError) throw cleanupError;
	assert.equal(dbMod.listMcpServersByWorkspace(testWorkspace.id).length, 0, "MCP row must be cleaned up");
	const pidLog = fs.readFileSync(pidfile, "utf8");
	assert.match(pidLog, new RegExp(`started pid=\\d+ mode=normal`));
	assert.match(pidLog, /exited pid=\d+ code=0/, "fixture child process must be reaped by disconnectAll");
});

// ── 5) Skill / KB ──────────────────────────────────────────────────────────────

test("SkillRegistry: scans the whole skills/ tree (grouped catalog), and load_skill reads content", async () => {
	const registry = new skillMod.SkillRegistry();
	const view = registry.listWorkspaceSkillBundles(testWorkspace.id);

	const arsenalSources = view.sources.filter((s: any) => s.bundle_id === "sec-arsenal");
	assert.equal(arsenalSources.length, 1, "exactly one sec-arsenal source must be registered");
	assert.equal(path.resolve(arsenalSources[0].root_path), path.resolve(skillsDir));

	const bundle = view.bundles.find((b: any) => b.id === "sec-arsenal");
	assert.ok(bundle, "sec-arsenal bundle must exist");
	assert.equal(bundle.totalCount, 3, "whole skills/ tree (core/ + root-level) must be collected");
	assert.equal(bundle.enabledCount, 3);
	assert.deepEqual(
		view.skills.map((s: any) => s.name).sort(),
		["legacy-outside-core", "skill-alpha", "skill-beta"],
	);
	assert.equal(
		view.skills.some((s: any) => s.name === "legacy-outside-core"),
		true,
		"M7A scans the whole skills/ directory, so root-level skill dirs are listed too",
	);
	const alpha = view.skills.find((s: any) => s.name === "skill-alpha");
	assert.ok(alpha);
	assert.equal(alpha.bundleId, "sec-arsenal");
	assert.equal(alpha.enabled, true);
	assert.equal(alpha.description, "Alpha web skill for tests");
	assert.ok(alpha.filePath.endsWith(path.join("core", "skill-alpha", "SKILL.md")));

	const catalog = registry.buildCoreSkillCatalog(testWorkspace.id);
	const catalogLines = catalog.split(/\r?\n/);
	assert.match(catalog, /<skill_catalog count="3">/);
	assert.ok(catalogLines.includes("[其他技能]"), "uncategorized fixture skills must land in [其他技能]");
	assert.ok(catalog.includes("- skill-alpha: Alpha web skill for tests"));
	assert.ok(catalog.includes("- skill-beta: Beta recon skill for tests"));
	assert.ok(catalog.includes("- legacy-outside-core: Legacy skill outside core"));
	assert.ok(catalog.includes("Root 首轮仅加载 1 个战役 Skill（cmd-*）"));
	assert.ok(catalog.includes("严禁一次性预读全部 Skill"));
	// Every catalog entry carries name + description.
	const skillLines = catalogLines.filter((line) => line.startsWith("- "));
	assert.equal(skillLines.length, 3);
	for (const line of skillLines) {
		assert.match(line, /^- [^:]+: .+/);
	}
	// Grouped catalog layout: open tag + group headers + entries + footer + close tag.
	assert.ok(catalogLines.length <= 3 + 3 + 3 + 3, `grouped fixture catalog should stay compact, got ${catalogLines.length} lines`);
	assert.equal(catalogLines[0], '<skill_catalog count="3">');
	assert.equal(catalogLines[catalogLines.length - 1], "</skill_catalog>");

	const tools = registry.createSkillTools(testWorkspace.id) as any[];
	const loadSkill = tools.find((tool) => tool.name === "load_skill");
	assert.ok(loadSkill, "load_skill tool must be registered");
	const loaded = await loadSkill.execute("load-skill-1", { name: "skill-alpha" });
	assert.equal(loaded.details.ok, true);
	assert.equal(loaded.details.name, "skill-alpha");
	const loadedText = loaded.content[0].text as string;
	assert.match(loadedText, /# Skill: skill-alpha \(sec-arsenal\)/);
	assert.ok(loadedText.includes("ALPHA_MARKER_CONTENT"));
	assert.ok(loadedText.includes("BaseDir:"));
});

test("KbManager: kb_add -> kb_search (mixed zh/en tokens) -> kb_show works and persists JSON", async () => {
	const manager = new kbMod.KbManager({ entriesDir: kbEntriesDir, arsenalKbDir: kbDir });
	assert.equal(manager.getStructuredEntriesDir(), path.resolve(kbEntriesDir));

	const seeded = manager.listStructuredEntries();
	assert.equal(seeded.length, 1);
	assert.equal(seeded[0].id, "kb001");

	const tools = manager.createKbTools(testWorkspace.id) as any[];
	const addTool = tools.find((tool) => tool.name === "kb_add");
	const searchTool = tools.find((tool) => tool.name === "kb_search");
	const showTool = tools.find((tool) => tool.name === "kb_show");
	assert.ok(addTool && searchTool && showTool);

	const detail = "使用 sqlmap 测试 SQL 注入；union-based bypass。";
	const commands = ["sqlmap -u http://target/?id=1 --batch"];
	const addResult = await addTool.execute("kb-add-1", {
		title: "SQL注入 bypass 笔记",
		description: "SQL 注入与 WAF bypass 中英混合测试",
		detail,
		commands,
		tags: ["SQLi", "Web"],
		source: "m3-test",
	});
	assert.equal(addResult.isError, undefined);
	assert.equal(addResult.details.ok, true);
	const added = addResult.details.entry;
	assert.equal(added.id, "kb002");
	assert.equal(added.title, "SQL注入 bypass 笔记");
	assert.deepEqual(added.tags, ["sqli", "web"]);
	assert.deepEqual(added.commands, commands);
	assert.equal(path.resolve(addResult.details.filePath), path.join(kbEntriesDir, "kb002.json"));
	const addPayload = JSON.parse(addResult.content[0].text);
	assert.equal(addPayload.ok, true);
	assert.equal(addPayload.entry.id, "kb002");

	// Mixed Chinese/English token search must hit the new entry with full overlap.
	const searchResult = await searchTool.execute("kb-search-1", { query: "SQL注入 bypass" });
	assert.equal(searchResult.isError, undefined);
	const hits = searchResult.details.hits;
	const hit = hits.find((h: any) => h.id === "kb002");
	assert.ok(hit, `kb_search must find kb002; hits=${JSON.stringify(hits)}`);
	assert.equal(hit.kind, "structured");
	assert.equal(hit.title, "SQL注入 bypass 笔记");
	assert.equal(hit.score, 1);
	assert.equal(hit.has_detail, true);
	assert.equal(hit.n_commands, 1);
	const searchPayload = JSON.parse(searchResult.content[0].text);
	assert.equal(searchPayload.hits.some((h: any) => h.id === "kb002"), true);
	// Bilingual tokenizer overlap also works with a Chinese-only query.
	assert.ok(manager.searchStructuredEntries("注入").some((h: any) => h.id === "kb002"));

	const showResult = await showTool.execute("kb-show-1", { id: "kb002" });
	assert.equal(showResult.isError, undefined);
	assert.equal(showResult.details.ok, true);
	const shown = showResult.details.entry;
	assert.equal(shown.id, "kb002");
	assert.equal(shown.kind, "structured");
	assert.equal(shown.title, "SQL注入 bypass 笔记");
	assert.equal(shown.detail, detail);
	assert.deepEqual(shown.commands, commands);
	assert.deepEqual(shown.tags, ["sqli", "web"]);
	assert.equal(shown.source, "m3-test");
	const showPayload = JSON.parse(showResult.content[0].text);
	assert.equal(showPayload.detail, detail);

	// JSON entry is persisted atomically on disk.
	const files = fs.readdirSync(kbEntriesDir).sort();
	assert.deepEqual(files, ["kb001.json", "kb002.json"]);
	const onDisk = JSON.parse(fs.readFileSync(path.join(kbEntriesDir, "kb002.json"), "utf8"));
	assert.equal(onDisk.id, "kb002");
	assert.equal(onDisk.title, "SQL注入 bypass 笔记");
	assert.equal(onDisk.description, "SQL 注入与 WAF bypass 中英混合测试");
	assert.equal(onDisk.detail, detail);
	assert.deepEqual(onDisk.commands, commands);
	assert.deepEqual(onDisk.tags, ["sqli", "web"]);
	assert.equal(onDisk.source, "m3-test");
	assert.equal(typeof onDisk.created_at, "string");
});

test("real sec-arsenal: M7A cleaned structure — 50 categorized skills, no skills/core, no kb/legacy-skills", () => {
	const bundledArsenal = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "sec-arsenal");
	const siblingArsenal = path.resolve(bundledArsenal, "..", "..", "sec-arsenal");
	const targets = [bundledArsenal];
	if (fs.existsSync(siblingArsenal)) targets.push(siblingArsenal);
	for (const arsenalRoot of targets) {
		const skillsRoot = path.join(arsenalRoot, "skills");
		const realCore = path.join(skillsRoot, "core");
		const realLegacy = path.join(arsenalRoot, "kb", "legacy-skills");
		assert.equal(fs.existsSync(realCore), false, `legacy skills/core must be removed: ${realCore}`);
		assert.equal(fs.existsSync(realLegacy), false, `legacy kb/legacy-skills must be removed: ${realLegacy}`);

		const allSkillFiles = walkFiles(skillsRoot).filter((file) => path.basename(file) === "SKILL.md");
		assert.equal(allSkillFiles.length, 50, `expected 50 SKILL.md files in ${arsenalRoot}, got ${allSkillFiles.length}`);
		const byCategory = new Map<string, number>();
		for (const file of allSkillFiles) {
			const rel = path.relative(skillsRoot, file).replace(/\\/g, "/");
			const category = rel.split("/")[0];
			byCategory.set(category, (byCategory.get(category) ?? 0) + 1);
		}
		assert.deepEqual(Object.fromEntries([...byCategory.entries()].sort()), {
			command: 5,
			"cloud-mobile": 2,
			"ctf-infra": 4,
			pwn: 13,
			"recon-report": 4,
			reverse: 13,
			web: 6,
			whitebox: 3,
		});

		const lineCounts: number[] = [];
		for (const file of allSkillFiles) {
			const content = fs.readFileSync(file, "utf8");
			const lineCount = content.replace(/\r?\n$/, "").split(/\r?\n/).length;
			lineCounts.push(lineCount);
			assert.ok(lineCount >= 90, `${file} must be >=90 lines (no hollow templates), got ${lineCount}`);
			assert.ok(lineCount <= 380, `${file} must be <=380 lines, got ${lineCount}`);
		}
		const core22 = allSkillFiles.filter((file) => {
			const rel = path.relative(skillsRoot, file).replace(/\\/g, "/");
			const dir = path.basename(path.dirname(file));
			if (rel.startsWith("recon-report/")) return false;
			return !/^(pwn|re)-/.test(dir);
		});
		assert.equal(core22.length, 22, "there must be exactly 22 rewritten core/strategy/specialist skills");
		for (const file of core22) {
			const content = fs.readFileSync(file, "utf8");
			const lineCount = content.replace(/\r?\n$/, "").split(/\r?\n/).length;
			assert.ok(lineCount <= 250, `${file} must be <=250 lines, got ${lineCount}`);
			assert.ok(content.includes("## 领域自然分裂点"), `${file} must contain "## 领域自然分裂点"`);
		}
		assert.equal(
			fs.existsSync(path.join(skillsRoot, "command", "root-self-evolve", "SKILL.md")),
			true,
			"root-self-evolve must replace postmortem-distill",
		);
		assert.equal(
			fs.existsSync(path.join(skillsRoot, "command", "postmortem-distill")),
			false,
			"postmortem-distill must be gone",
		);
	}
});
