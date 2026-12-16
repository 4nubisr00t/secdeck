import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

// Isolate every persisted artifact (SQLite, pi-agent dir, session JSONL) into a temp dir.
// Dynamic imports below happen AFTER env is set so server/config.ts picks up the temp paths.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-runtime-harness-test-"));
process.env.WORKBENCH_DATA_DIR = tmpDir;
process.env.PI_CODING_AGENT_DIR = path.join(tmpDir, "pi-agent");

const catalogMod = await import("../server/provider-catalog.ts");
const managerMod = await import("../server/provider-manager.ts");
const streamGuardMod = await import("../hanako/lib/pi-sdk/stream-guard.ts");
const dbMod = await import("../server/db.ts");
const runtimeMod = await import("../server/session-runtime.ts");
const { AuthStorage, ModelRegistry } = await import("@mariozechner/pi-coding-agent");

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

test("classifyProbeError: maps HTTP/transport failures to precise diagnosis codes with Chinese hints", () => {
	const cases: Array<{ status: number; raw?: string; expected: string }> = [
		{ status: 401, raw: "Invalid API key", expected: "auth_invalid" },
		{ status: 403, raw: "Forbidden", expected: "auth_invalid" },
		{ status: 404, raw: "HTTP 404 Not Found", expected: "endpoint_not_found" },
		{ status: 429, raw: "Too Many Requests", expected: "rate_limited" },
		{ status: 503, raw: "Service Unavailable", expected: "server_error" },
		{ status: 0, raw: "connect ECONNREFUSED 127.0.0.1:11434", expected: "network_unreachable" },
		{ status: 0, raw: "ConnectTimeoutError: The operation was aborted due to timeout", expected: "network_unreachable" },
		{ status: 0, raw: "Invalid URL", expected: "invalid_url" },
	];
	for (const item of cases) {
		const res = catalogMod.classifyProbeError(item.status, item.raw);
		assert.equal(res.diagnosisCode, item.expected, `status=${item.status} raw=${item.raw}`);
		assert.ok(res.actionableHint.trim().length > 0, "actionableHint must be non-empty");
		assert.match(res.actionableHint, /[\u4e00-\u9fff]/, "actionableHint should be actionable Chinese text");
	}

	assert.match(catalogMod.classifyProbeError(401, "Unauthorized").actionableHint, /API Key/);
	assert.match(catalogMod.classifyProbeError(404).actionableHint, /Base URL/);
	assert.match(catalogMod.classifyProbeError(429).actionableHint, /配额|频率/);
	assert.match(catalogMod.classifyProbeError(0, "connect ECONNREFUSED").actionableHint, /Ollama|代理/);
	assert.match(catalogMod.classifyProbeError(0, "ETIMEDOUT").actionableHint, /超时/);

	const ok = catalogMod.classifyProbeError(200);
	assert.equal(ok.diagnosisCode, "ok");
	assert.ok(ok.actionableHint.length > 0);
});

test("isTransientStreamError: retries transient network/5xx faults but never 400/401/403/abort", () => {
	const transient = [
		"Request timed out after 60000ms",
		"read ECONNRESET",
		"ETIMEDOUT",
		"socket hang up",
		"stream terminated unexpectedly",
		"incomplete chunked encoding",
		"HTTP 429 Too Many Requests",
		"HTTP 502 Bad Gateway",
		"HTTP 503 Service Unavailable",
		"HTTP 504 Gateway Timeout",
		"idle stream stall: no stream chunks received for 120s",
		"TypeError: fetch failed",
	];
	for (const msg of transient) {
		assert.equal(streamGuardMod.isTransientStreamError(msg), true, `should be transient: ${msg}`);
	}

	const permanent = [
		"HTTP 400 Bad Request",
		"HTTP 401 Unauthorized",
		"HTTP 403 Forbidden",
		"invalid_api_key",
		"Request was aborted",
		"AbortError: The user aborted a request",
		'Authentication failed for "openai"',
		"maximum context length exceeded",
	];
	for (const msg of permanent) {
		assert.equal(streamGuardMod.isTransientStreamError(msg), false, `should be permanent: ${msg}`);
	}

	assert.deepEqual([...streamGuardMod.STREAM_RETRY_DELAYS_MS], [1500, 4000, 8000]);
	assert.equal(streamGuardMod.isTransientStreamError(""), false);
});

test("ProviderManager: new/default models no longer hard-cap maxTokens at 8192 and maxTokens=0 auto-infers", () => {
	const authPath = path.join(tmpDir, "pi-agent", "auth.json");
	const modelsPath = path.join(tmpDir, "pi-agent", "models.json");
	const authStorage = AuthStorage.create(authPath);
	const modelRegistry = ModelRegistry.create(authStorage, modelsPath);
	const manager = new managerMod.ProviderManager();

	manager.upsertProvider(authStorage, modelRegistry, {
		id: "harnesslab",
		displayName: "Harness Lab",
		baseUrl: "http://127.0.0.1:9/v1",
		api: "openai-completions",
		apiKey: "sk-test-1234567890abcdef",
		isCustom: true,
		seedDefaultModels: false,
	});

	manager.addModel(authStorage, modelRegistry, {
		provider: "harnesslab",
		modelId: "future-general-model",
		displayName: "Future General",
	});
	const generalRow = dbMod.getEnabledModelRow("harnesslab", "future-general-model");
	assert.ok(generalRow, "added general model row should exist");
	assert.ok((generalRow.max_tokens ?? 0) >= 32768, `expected generous max_tokens, got ${generalRow.max_tokens}`);
	assert.notEqual(generalRow.max_tokens, 8192);

	manager.addModel(authStorage, modelRegistry, {
		provider: "harnesslab",
		modelId: "future-deepseek-reasoner",
		reasoning: true,
	});
	const reasonerRow = dbMod.getEnabledModelRow("harnesslab", "future-deepseek-reasoner");
	assert.ok(reasonerRow);
	assert.equal(reasonerRow.max_tokens, 65536);

	manager.addModel(authStorage, modelRegistry, {
		provider: "harnesslab",
		modelId: "auto-follow-model",
		maxTokens: 0,
	});
	const autoRow = dbMod.getEnabledModelRow("harnesslab", "auto-follow-model");
	assert.ok(autoRow);
	assert.equal(autoRow.max_tokens, 0, "maxTokens=0 must be preserved as 'follow provider default'");
	const registered = modelRegistry.find("harnesslab", "auto-follow-model");
	assert.ok(registered, "auto-follow model should be registered");
	assert.ok((registered.maxTokens ?? 0) >= 32768, `registry should receive inferred maxTokens, got ${registered.maxTokens}`);

	// Curated catalog defaults also must not be stuck at the old 8192 cap.
	for (const defs of Object.values(catalogMod.DEFAULT_PROVIDER_MODELS)) {
		for (const def of defs) {
			assert.ok(
				(def.maxTokens ?? 0) > 8192,
				`catalog model ${def.id} should not be hard-capped at 8192 (got ${def.maxTokens})`,
			);
		}
	}
});

test("session runtime: rename, cross-session search, and markdown export work on persisted JSONL", () => {
	const wsRoot = path.join(tmpDir, "workspaces", "harness-session-ws");
	fs.mkdirSync(path.join(wsRoot, ".secdeck", "sessions"), { recursive: true });
	const ws = dbMod.insertWorkspace({
		name: "Harness Session WS",
		slug: "harness-session-ws",
		root_dir: wsRoot,
	});

	const sessionFileA = path.join(tmpDir, "session_a.jsonl");
	const sessionFileB = path.join(tmpDir, "session_b.jsonl");

	const writeJsonl = (file: string, entries: unknown[]) => {
		fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
	};

	writeJsonl(sessionFileA, [
		{
			type: "session",
			version: 3,
			id: "sess-a",
			timestamp: "2026-01-01T00:00:00.000Z",
			cwd: wsRoot,
		},
		{
			type: "message",
			id: "m1",
			parentId: null,
			timestamp: "2026-01-01T00:00:01.000Z",
			message: {
				role: "user",
				content: [{ type: "text", text: "Please scan https://target.lab/login for SQL injection" }],
				timestamp: 1767225601000,
			},
		},
		{
			type: "message",
			id: "m2",
			parentId: "m1",
			timestamp: "2026-01-01T00:00:02.000Z",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "I found a UNION-based SQL injection at /login with id=1'." },
					{
						type: "toolCall",
						id: "call_1",
						name: "http_inspect",
						arguments: { url: "https://target.lab/login", id: "1'" },
					},
				],
				provider: "deepseek",
				model: "deepseek-chat",
				stopReason: "toolUse",
				usage: {
					input: 10,
					output: 20,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 30,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				timestamp: 1767225602000,
			},
		},
		{
			type: "message",
			id: "m3",
			parentId: "m2",
			timestamp: "2026-01-01T00:00:03.000Z",
			message: {
				role: "toolResult",
				toolCallId: "call_1",
				toolName: "http_inspect",
				content: [{ type: "text", text: "HTTP 200 OK\nSQL syntax error near id=1'" }],
				isError: false,
				timestamp: 1767225603000,
			},
		},
	]);

	writeJsonl(sessionFileB, [
		{
			type: "session",
			version: 3,
			id: "sess-b",
			timestamp: "2026-01-02T00:00:00.000Z",
			cwd: wsRoot,
		},
		{
			type: "message",
			id: "b1",
			parentId: null,
			timestamp: "2026-01-02T00:00:01.000Z",
			message: {
				role: "user",
				content: "Kerberos ticket extraction notes for the internal domain",
				timestamp: 1767312001000,
			},
		},
	]);

	const sessionA = dbMod.insertSession({
		workspace_id: ws.id,
		title: "Initial Untitled Session",
		session_file: sessionFileA,
		provider: "deepseek",
		model: "deepseek-chat",
	});
	const sessionB = dbMod.insertSession({
		workspace_id: ws.id,
		title: "Kerberos Notes",
		session_file: sessionFileB,
	});

	// 1. Inline rename (same DB helper used by PATCH /api/sessions/:id).
	const renamed = dbMod.updateSession(sessionA.id, { title: "Renamed SQL Session" });
	assert.ok(renamed);
	assert.equal(renamed.title, "Renamed SQL Session");
	assert.equal(dbMod.getSessionById(sessionA.id)?.title, "Renamed SQL Session");

	const runtime = new runtimeMod.SessionRuntimeManager();
	try {
		// 2. Markdown export reads persisted JSONL and renders clean structured sections.
		const markdown = runtime.exportSessionMarkdown(sessionA.id);
		assert.ok(markdown.startsWith("# Renamed SQL Session"), "markdown must start with the renamed title");
		assert.ok(markdown.includes("Harness Session WS"));
		assert.ok(markdown.includes("## User / 用户"));
		assert.ok(markdown.includes("Please scan https://target.lab/login for SQL injection"));
		assert.ok(markdown.includes("## Assistant / 助手"));
		assert.ok(markdown.includes("UNION-based SQL injection"));
		assert.ok(markdown.includes("http_inspect"), "tool call name should be exported");
		assert.ok(markdown.includes("## Tool Result / 工具结果"), "tool results should be exported");
		assert.ok(markdown.includes("SQL syntax error"), "tool result content should be exported");

		// 3. Cross-session search matches message content with a snippet.
		const contentHits = runtime.searchWorkspaceSessions(ws.id, "UNION-based");
		assert.equal(contentHits.length, 1);
		assert.equal(contentHits[0].id, sessionA.id);
		assert.equal(contentHits[0].sessionId, sessionA.id);
		assert.equal(contentHits[0].matchedIn, "content");
		assert.ok(contentHits[0].snippet.includes("UNION-based"));

		// Search also matches renamed titles and other sessions' titles/content.
		const titleHits = runtime.searchWorkspaceSessions(ws.id, "Renamed");
		assert.ok(titleHits.some((hit) => hit.id === sessionA.id && hit.matchedIn.includes("title")));

		const kerberosHits = runtime.searchWorkspaceSessions(ws.id, "Kerberos");
		assert.equal(kerberosHits.length, 1);
		assert.equal(kerberosHits[0].id, sessionB.id);
		assert.equal(kerberosHits[0].matchedIn, "title+content");

		// Empty / whitespace queries short-circuit to no results.
		assert.deepEqual(runtime.searchWorkspaceSessions(ws.id, "   "), []);
		assert.deepEqual(runtime.searchWorkspaceSessions(ws.id, "no-such-token-xyz"), []);
	} finally {
		runtime.deferredCoordinator.stop();
	}
});
