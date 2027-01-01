// Milestone 5.5 — DSH-style models UI backend guarantees:
// - Zero ghost models: enabled_models rows are the only source once overridden; remote fetch never pollutes
// - Read-only discovery: unsaved drafts can probe a local mock /models endpoint with zero DB writes
// - Atomic PUT /api/providers/:id: whole-list replace, validation, API-key format checks
// - Existing data compatibility: opencode-go x-opencode-session injection & stored configs load cleanly
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m55-test-"));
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

const dbMod = await import("../server/db.ts");
const indexMod = await import("../server/index.ts");
const { app, runtime } = indexMod;
const pm = runtime.providerManager;
const authStorage = runtime.authStorage;
const modelRegistry = runtime.modelRegistry;

// Local mock /models endpoint: 3 deepseek-* + 7 other models = 10 total.
const MOCK_MODELS = [
	"deepseek-chat",
	"deepseek-reasoner",
	"deepseek-v4-flash",
	"acme-alpha",
	"acme-beta",
	"acme-gamma",
	"acme-delta",
	"acme-epsilon",
	"acme-zeta",
	"acme-eta",
];
let lastAuthHeader = "";
const mockServer = http.createServer((req, res) => {
	lastAuthHeader = String(req.headers.authorization || "");
	if (req.method === "GET" && req.url === "/v1/models") {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(
			JSON.stringify({
				data: MOCK_MODELS.map((id) => ({
					id,
					name: id === "deepseek-chat" ? "DeepSeek Chat" : id,
					context_length: 128000,
					max_tokens: 16384,
				})),
			}),
		);
		return;
	}
	res.writeHead(404, { "content-type": "application/json" });
	res.end(JSON.stringify({ error: { message: "not found" } }));
});
await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
const mockAddr = mockServer.address();
const mockPort = typeof mockAddr === "object" && mockAddr ? mockAddr.port : 0;
const MOCK_BASE_URL = `http://127.0.0.1:${mockPort}/v1`;

async function requestJson(method: string, urlPath: string, body?: unknown): Promise<{ status: number; json: any }> {
	const init: RequestInit = { method, headers: { "content-type": "application/json" } };
	if (body !== undefined) init.body = JSON.stringify(body);
	const res = await app.request(urlPath, init);
	const text = await res.text();
	let json: any = null;
	try {
		json = JSON.parse(text);
	} catch {
		json = text;
	}
	return { status: res.status, json };
}

const countProviderConfigs = (): number => dbMod.listProviderConfigs().length;
const countEnabledRows = (providerId?: string): number => {
	const rows = dbMod.listEnabledModelRows(false);
	return providerId ? rows.filter((r: any) => r.provider === providerId).length : rows.length;
};

after(async () => {
	await new Promise<void>((resolve) => mockServer.close(() => resolve()));
	await runtime.shutdown();
	dbMod.closeDatabase();
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch (err) {
		console.warn("m55 cleanup skipped", err);
	}
});

test("m5.5 zero ghost models: fetch is read-only and atomic PUT deletes never resurrect", async () => {
	// 1. Create a custom relay with exactly 5 DeepSeek models.
	const five = ["deepseek-chat", "deepseek-reasoner", "deepseek-v4", "deepseek-v4.1", "deepseek-v4-flash"];
	const createRes = await requestJson("PUT", "/api/providers/ghost-relay", {
		displayName: "Ghost Relay",
		baseUrl: MOCK_BASE_URL,
		api: "openai-completions",
		apiKey: "sk-test-ghost-relay-123456",
		isCustom: true,
		models: five.map((id) => ({ modelId: id, displayName: id, contextWindow: 128000, maxTokens: 16384 })),
	});
	assert.equal(createRes.status, 200, `create should succeed: ${JSON.stringify(createRes.json)}`);
	let provider = createRes.json.providers.find((p: any) => p.id === "ghost-relay");
	assert.ok(provider, "ghost-relay must be present");
	assert.equal(provider.configured, true);
	assert.equal(provider.declared, true);
	assert.equal(provider.modelsOverridden, true);
	assert.deepEqual(provider.models.map((m: any) => m.id).sort(), [...five].sort());
	assert.equal(countEnabledRows("ghost-relay"), 5);
	const totalRowsBeforeFetch = countEnabledRows();

	// 2. Remote discovery returns 10 models but must NOT touch DB or summary.
	const fetchRes = await requestJson("POST", "/api/providers/fetch-models", {
		id: "ghost-relay",
		baseUrl: MOCK_BASE_URL,
		api: "openai-completions",
		apiKey: "sk-test-ghost-relay-123456",
	});
	assert.equal(fetchRes.status, 200);
	assert.equal(fetchRes.json.ok, true);
	assert.equal(fetchRes.json.source, "remote");
	assert.equal(fetchRes.json.models.length, MOCK_MODELS.length, "mock endpoint returns 10 candidates");
	assert.equal(lastAuthHeader, "Bearer sk-test-ghost-relay-123456", "Bearer key must reach the endpoint");

	provider = pm.getProvidersSummary(modelRegistry).find((p: any) => p.id === "ghost-relay");
	assert.ok(provider);
	assert.equal(provider.models.length, 5, "summary must stay at exactly 5 after remote fetch");
	assert.deepEqual(provider.models.map((m: any) => m.id).sort(), [...five].sort());
	assert.equal(countEnabledRows("ghost-relay"), 5, "fetch must not add ghost-relay rows");
	assert.equal(countEnabledRows(), totalRowsBeforeFetch, "fetch must not add any enabled_models rows");
	const cacheFile = path.join(dataDir, "models-cache.json");
	assert.equal(fs.existsSync(cacheFile), false, "fetch must not write models-cache.json");

	// 3. Atomic PUT with 3 models replaces the list: the 2 removed ones must never come back.
	const three = ["deepseek-chat", "deepseek-reasoner", "deepseek-v4.1"];
	const updateRes = await requestJson("PUT", "/api/providers/ghost-relay", {
		displayName: "Ghost Relay",
		baseUrl: MOCK_BASE_URL,
		api: "openai-completions",
		models: three.map((id) => ({ modelId: id, displayName: id, vision: id === "deepseek-chat" })),
	});
	assert.equal(updateRes.status, 200, `update should succeed: ${JSON.stringify(updateRes.json)}`);
	provider = updateRes.json.providers.find((p: any) => p.id === "ghost-relay");
	assert.deepEqual(provider.models.map((m: any) => m.id).sort(), [...three].sort());
	assert.equal(provider.models.find((m: any) => m.id === "deepseek-chat").vision, true);
	assert.equal(provider.models.find((m: any) => m.id === "deepseek-reasoner").vision, false);

	const dbRows = dbMod.listEnabledModelRows(false).filter((r: any) => r.provider === "ghost-relay");
	assert.deepEqual(dbRows.map((r: any) => r.model_id).sort(), [...three].sort());
	const summaryAfter = pm.getProvidersSummary(modelRegistry).find((p: any) => p.id === "ghost-relay");
	assert.equal(summaryAfter.models.length, 3);
	assert.equal(summaryAfter.models.some((m: any) => m.id === "deepseek-v4" || m.id === "deepseek-v4-flash"), false);

	// 4. Editing the API key without models must preserve the 3 rows.
	const keyOnly = await requestJson("PUT", "/api/providers/ghost-relay", {
		baseUrl: MOCK_BASE_URL,
		api: "openai-completions",
		apiKey: "sk-test-rotated-key-999",
	});
	assert.equal(keyOnly.status, 200);
	const afterKey = keyOnly.json.providers.find((p: any) => p.id === "ghost-relay");
	assert.deepEqual(afterKey.models.map((m: any) => m.id).sort(), [...three].sort());
});

test("m5.5 unsaved draft discovery is read-only with zero DB writes", async () => {
	const beforeConfigs = countProviderConfigs();
	const beforeRows = countEnabledRows();
	const res = await requestJson("POST", "/api/providers/fetch-models", {
		baseUrl: MOCK_BASE_URL,
		api: "openai-completions",
		apiKey: "sk-test-draft-key-123",
	});
	assert.equal(res.status, 200, `draft fetch should return 200: ${JSON.stringify(res.json)}`);
	assert.equal(res.json.ok, true);
	assert.equal(res.json.source, "remote");
	assert.equal(res.json.models.length, 10);
	assert.deepEqual(res.json.models.filter((m: any) => m.id.startsWith("deepseek-")).map((m: any) => m.id).sort(), [
		"deepseek-chat",
		"deepseek-reasoner",
		"deepseek-v4-flash",
	]);
	assert.equal(res.json.models.find((m: any) => m.id === "deepseek-chat").name, "DeepSeek Chat");
	assert.equal(res.json.models.find((m: any) => m.id === "acme-alpha").name, "acme-alpha", "missing name falls back to id");
	assert.equal(res.json.providers, undefined, "read-only discovery must not return or compute provider summaries");
	assert.equal(countProviderConfigs(), beforeConfigs, "provider_configs must stay untouched");
	assert.equal(countEnabledRows(), beforeRows, "enabled_models must stay untouched");
	assert.equal(fs.existsSync(path.join(dataDir, "models-cache.json")), false);
});

test("m5.5 custom endpoint failure returns ok:false without fake catalog fallback", async () => {
	const res = await requestJson("POST", "/api/providers/fetch-models", {
		id: "broken-relay",
		baseUrl: `http://127.0.0.1:${mockPort}/does-not-exist`,
		api: "openai-completions",
		apiKey: "sk-test-broken-123",
	});
	assert.equal(res.status, 200);
	assert.equal(res.json.ok, false);
	assert.equal(res.json.source, "error");
	assert.equal(res.json.models.length, 0);
	assert.match(String(res.json.error), /HTTP 404|无法/);
});

test("m5.5 API key validation rejects env-line, quoted and non-printable values", async () => {
	const badKeys = [
		"API_KEY=sk-xxx",
		'"sk-quoted-123456"',
		"'sk-single-quoted'",
		"`sk-backtick`",
		"sk-with space-123",
		"sk-line\nbreak",
		"sk-中文key",
	];
	for (const bad of badKeys) {
		const res = await requestJson("PUT", "/api/providers/key-check", {
			displayName: "Key Check",
			baseUrl: MOCK_BASE_URL,
			api: "openai-completions",
			apiKey: bad,
			isCustom: true,
			models: [{ modelId: "acme-alpha" }],
		});
		assert.equal(res.status, 400, `bad key must be rejected: ${JSON.stringify(bad)}`);
		assert.match(String(res.json.error), /API 密钥格式无效/);
		assert.equal(dbMod.getProviderConfigById("key-check"), undefined, "rejected key must not persist provider");
	}
	// Direct manager call is guarded too.
	assert.throws(
		() =>
			pm.upsertProvider(authStorage, modelRegistry, {
				id: "key-check-direct",
				baseUrl: MOCK_BASE_URL,
				api: "openai-completions",
				apiKey: "API_KEY=sk-direct",
				isCustom: true,
				models: [{ modelId: "acme-alpha" }],
			}),
		/API 密钥格式无效/,
	);
	// A valid printable ASCII key is accepted.
	const ok = await requestJson("PUT", "/api/providers/key-check", {
		displayName: "Key Check",
		baseUrl: MOCK_BASE_URL,
		api: "openai-completions",
		apiKey: "sk-valid_Key-1234567890",
		isCustom: true,
		models: [{ modelId: "acme-alpha" }],
	});
	assert.equal(ok.status, 200, JSON.stringify(ok.json));
});

test("m5.5 custom provider validation: invalid baseUrl / empty models / duplicate / bad capacity rejected", async () => {
	const badBaseUrls = ["", "not-a-url", "ftp://relay.example/v1", "ws://relay.example/v1"];
	for (const baseUrl of badBaseUrls) {
		const res = await requestJson("PUT", "/api/providers/bad-relay", {
			displayName: "Bad Relay",
			baseUrl,
			api: "openai-completions",
			isCustom: true,
			models: [{ modelId: "acme-alpha" }],
		});
		assert.equal(res.status, 400, `baseUrl should be rejected: ${JSON.stringify(baseUrl)}`);
		assert.ok(res.json.error, "must return a clear error");
	}
	const emptyModels = await requestJson("PUT", "/api/providers/empty-relay", {
		displayName: "Empty Relay",
		baseUrl: MOCK_BASE_URL,
		api: "openai-completions",
		isCustom: true,
		models: [],
	});
	assert.equal(emptyModels.status, 400);
	assert.match(String(emptyModels.json.error), /至少需要保留 1 个模型/);

	const dup = await requestJson("PUT", "/api/providers/dup-relay", {
		baseUrl: MOCK_BASE_URL,
		api: "openai-completions",
		isCustom: true,
		models: [{ modelId: "acme-alpha" }, { modelId: "acme-alpha" }],
	});
	assert.equal(dup.status, 400);
	assert.match(String(dup.json.error), /重复/);

	const badCap = await requestJson("PUT", "/api/providers/cap-relay", {
		baseUrl: MOCK_BASE_URL,
		api: "openai-completions",
		isCustom: true,
		models: [{ modelId: "acme-alpha", contextWindow: 1.5 }],
	});
	assert.equal(badCap.status, 400);
	assert.match(String(badCap.json.error), /正整数/);

	assert.equal(dbMod.getProviderConfigById("bad-relay"), undefined);
	assert.equal(dbMod.getProviderConfigById("empty-relay"), undefined);
	assert.equal(dbMod.getProviderConfigById("dup-relay"), undefined);
	assert.equal(dbMod.getProviderConfigById("cap-relay"), undefined);
});

test("m5.5 existing config compatibility: opencode-go header injection and stored providers load intact", async () => {
	// Seed an existing-style opencode-go provider row directly in SQLite.
	dbMod.upsertProviderConfig({
		id: "opencode-go",
		display_name: "OpenCode Go",
		base_url: "https://opencode.ai/zen/go/v1",
		api: "openai-completions",
		api_key: "sk-opencode-compat-123456",
		is_custom: false,
	});
	dbMod.upsertEnabledModel({
		provider: "opencode-go",
		model_id: "deepseek-v4-pro",
		display_name: "DeepSeek V4 Pro",
		reasoning: false,
		vision: true,
		context_window: 1_000_000,
		max_tokens: 65_536,
		enabled: true,
	});
	pm.applyToRegistry(authStorage, modelRegistry);
	const creds = await pm.resolveCredentials("opencode-go", authStorage, modelRegistry);
	assert.equal(creds.headers["x-opencode-session"], "secdeck-opencode-session", "x-opencode-session injection must remain intact");
	assert.equal(creds.apiKey, "sk-opencode-compat-123456");

	const summary = pm.getProvidersSummary(modelRegistry);
	const opencode = summary.find((p: any) => p.id === "opencode-go");
	assert.ok(opencode, "existing provider must load");
	assert.equal(opencode.configured, true);
	assert.equal(opencode.declared, false);
	assert.equal(opencode.modelsOverridden, true);
	assert.deepEqual(opencode.models.map((m: any) => m.id), ["deepseek-v4-pro"]);
	assert.equal(opencode.models[0].contextWindow, 1_000_000);
	assert.equal(opencode.models[0].maxTokens, 65_536);
	assert.equal(opencode.models[0].vision, true);

	// Unconfigured presets stay in the payload for the add-provider dropdown, flagged configured:false.
	const openai = summary.find((p: any) => p.id === "openai");
	assert.ok(openai);
	assert.equal(openai.configured, false);
	assert.equal(openai.declared, false);
	assert.ok(openai.models.length > 0, "preset default catalog should be available to the picker");

	// Built-in preset unmodified official endpoint answers from catalog with source:"catalog".
	const catalogRes = await requestJson("POST", "/api/providers/fetch-models", {
		id: "openai",
		baseUrl: openai.baseUrl,
		api: openai.api,
	});
	assert.equal(catalogRes.status, 200);
	assert.equal(catalogRes.json.ok, true);
	assert.equal(catalogRes.json.source, "catalog");
	assert.ok(catalogRes.json.models.length > 0);

	// resetModels clears the override for built-in presets and restores default catalog display.
	const resetRes = await requestJson("PUT", "/api/providers/opencode-go", {
		baseUrl: "https://opencode.ai/zen/go/v1",
		api: "openai-completions",
		resetModels: true,
	});
	assert.equal(resetRes.status, 200, JSON.stringify(resetRes.json));
	const resetProvider = resetRes.json.providers.find((p: any) => p.id === "opencode-go");
	assert.equal(resetProvider.modelsOverridden, false);
	assert.equal(dbMod.listEnabledModelRows(false).filter((r: any) => r.provider === "opencode-go").length, 0);
});

test("m5.5 DELETE /api/providers/:id clears provider_configs and enabled_models rows", async () => {
	const create = await requestJson("PUT", "/api/providers/del-relay", {
		displayName: "Del Relay",
		baseUrl: MOCK_BASE_URL,
		api: "openai-completions",
		isCustom: true,
		models: [{ modelId: "acme-alpha" }, { modelId: "acme-beta" }],
	});
	assert.equal(create.status, 200);
	const del = await requestJson("DELETE", "/api/providers/del-relay");
	assert.equal(del.status, 200);
	assert.equal(del.json.providers.some((p: any) => p.id === "del-relay"), false);
	assert.equal(dbMod.getProviderConfigById("del-relay"), undefined);
	assert.equal(dbMod.listEnabledModelRows(false).filter((r: any) => r.provider === "del-relay").length, 0);
});
