// End-to-end MCP OAuth 2.1 integration test (RFC 9728 PRM + RFC 8414 AS metadata +
// RFC 7591 Dynamic Client Registration + PKCE + RFC 8707 resource + 401 refresh self-heal).
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-mcp-oauth-test-"));
process.env.WORKBENCH_DATA_DIR = path.join(tmpRoot, "data");
process.env.PI_CODING_AGENT_DIR = path.join(tmpRoot, "pi-agent");
process.env.HOST = "127.0.0.1";
process.env.PORT = "0";
fs.mkdirSync(process.env.WORKBENCH_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });

const dbMod = await import("../server/db.ts");
const securityMod = await import("../server/http-security.ts");
const approvalMod = await import("../server/approval-gateway.ts");
const indexMod = await import("../server/index.ts");
const { app, runtime } = indexMod;
const defaultWs = dbMod.listWorkspaces()[0];
assert.ok(defaultWs, "default workspace must exist");

// ── Mock OAuth 2.1 + Streamable HTTP MCP Server ──
let activeToken = "tok_initial_123";
let nextRefreshToken = "rt_initial_456";
let registeredClientId = "";
let lastCodeChallenge = "";
let lastIssuedCode = "";
let refreshCount = 0;

function readBody(req: http.IncomingMessage): Promise<string> {
	return new Promise((resolve) => {
		const chunks: Buffer[] = [];
		req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
	});
}

function sha256Base64Url(input: string): string {
	return crypto
		.createHash("sha256")
		.update(input)
		.digest("base64")
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/g, "");
}

const mockServer = http.createServer(async (req, res) => {
	const host = req.headers.host || "127.0.0.1";
	const origin = `http://${host}`;
	const u = new URL(req.url || "/", origin);

	if (u.pathname === "/.well-known/oauth-protected-resource/api/ai/v1/mcp") {
		res.writeHead(200, { "Content-Type": "application/json" });
		res.end(
			JSON.stringify({
				authorization_servers: [origin],
				bearer_methods_supported: ["header"],
				resource: `${origin}/api/ai/v1/mcp`,
				scopes_supported: ["practice:read", "practice:submit"],
			}),
		);
		return;
	}

	if (u.pathname === "/.well-known/oauth-authorization-server") {
		res.writeHead(200, { "Content-Type": "application/json" });
		res.end(
			JSON.stringify({
				issuer: origin,
				authorization_endpoint: `${origin}/oauth/authorize`,
				token_endpoint: `${origin}/oauth/token`,
				registration_endpoint: `${origin}/oauth/register`,
				code_challenge_methods_supported: ["S256"],
				grant_types_supported: ["authorization_code", "refresh_token"],
				token_endpoint_auth_methods_supported: ["none"],
				scopes_supported: ["practice:read", "practice:submit"],
			}),
		);
		return;
	}

	if (u.pathname === "/oauth/register" && req.method === "POST") {
		const body = JSON.parse(await readBody(req));
		assert.ok(Array.isArray(body.redirect_uris) && body.redirect_uris.length === 1);
		registeredClientId = "dcr_client_secdeck_1";
		res.writeHead(201, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ client_id: registeredClientId }));
		return;
	}

	if (u.pathname === "/oauth/token" && req.method === "POST") {
		const params = new URLSearchParams(await readBody(req));
		const grantType = params.get("grant_type");
		if (grantType === "authorization_code") {
			assert.equal(params.get("client_id"), registeredClientId);
			assert.equal(params.get("code"), lastIssuedCode);
			const verifier = params.get("code_verifier") || "";
			assert.equal(sha256Base64Url(verifier), lastCodeChallenge, "PKCE S256 verifier must match");
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(
				JSON.stringify({
					access_token: activeToken,
					refresh_token: nextRefreshToken,
					token_type: "Bearer",
					expires_in: 3600,
					scope: "practice:read practice:submit",
				}),
			);
			return;
		}
		if (grantType === "refresh_token") {
			assert.equal(params.get("refresh_token"), nextRefreshToken);
			refreshCount += 1;
			activeToken = `tok_refreshed_${refreshCount}`;
			nextRefreshToken = `rt_refreshed_${refreshCount}`;
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(
				JSON.stringify({
					access_token: activeToken,
					refresh_token: nextRefreshToken,
					token_type: "Bearer",
					expires_in: 3600,
				}),
			);
			return;
		}
		res.writeHead(400, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ error: "unsupported_grant_type" }));
		return;
	}

	if (u.pathname === "/api/ai/v1/mcp" && req.method === "POST") {
		const auth = req.headers.authorization || "";
		if (auth !== `Bearer ${activeToken}`) {
			res.writeHead(401, {
				"Content-Type": "application/json",
				"WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/api/ai/v1/mcp"`,
			});
			res.end(JSON.stringify({ error: "invalid_token" }));
			return;
		}
		const payload = JSON.parse(await readBody(req));
		if (payload.method === "initialize") {
			res.writeHead(200, {
				"Content-Type": "application/json",
				"Mcp-Session-Id": "sess-oauth-1",
			});
			res.end(
				JSON.stringify({
					jsonrpc: "2.0",
					id: payload.id,
					result: {
						protocolVersion: "2025-03-26",
						capabilities: { tools: {} },
						serverInfo: { name: "mock-ctf2-mcp", version: "1.0.0" },
					},
				}),
			);
			return;
		}
		if (payload.method === "notifications/initialized") {
			res.writeHead(202);
			res.end();
			return;
		}
		if (payload.method === "tools/list") {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(
				JSON.stringify({
					jsonrpc: "2.0",
					id: payload.id,
					result: {
						tools: [
							{
								name: "list_challenges",
								description: "List available CTF challenges",
								inputSchema: { type: "object", properties: { category: { type: "string" } } },
							},
						],
					},
				}),
			);
			return;
		}
		if (payload.method === "tools/call") {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(
				JSON.stringify({
					jsonrpc: "2.0",
					id: payload.id,
					result: {
						content: [{ type: "text", text: `ok:${payload.params?.name}:${activeToken}` }],
					},
				}),
			);
			return;
		}
		res.writeHead(200, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: {} }));
		return;
	}

	res.writeHead(404);
	res.end();
});

await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
const mockAddr = mockServer.address();
assert.ok(mockAddr && typeof mockAddr === "object");
const mockBase = `http://127.0.0.1:${mockAddr.port}`;
const mockMcpUrl = `${mockBase}/api/ai/v1/mcp`;

after(async () => {
	await runtime.mcpManager.disconnectAll();
	await new Promise<void>((resolve) => mockServer.close(() => resolve()));
	dbMod.closeDatabase();
	fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test("MCP OAuth 2.1: import -> 401 needs_auth -> DCR + PKCE -> callback -> tools + 401 refresh self-heal", async () => {
	// 1. Import standard mcpServers JSON with type:"http"
	const importJson = JSON.stringify({
		mcpServers: {
			"ctf2-mock": {
				type: "http",
				url: mockMcpUrl,
			},
		},
	});
	const importRes = await app.request(`/api/workspaces/${defaultWs.id}/mcp/import-json`, {
		method: "POST",
		headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
		body: JSON.stringify({ json: importJson }),
	});
	assert.equal(importRes.status, 201);
	const importData = (await importRes.json()) as any;
	assert.equal(importData.added.length, 1);
	const serverState = importData.added[0];
	const serverId = serverState.server.id as string;
	assert.equal(serverState.connected, false);
	assert.equal(serverState.lastError?.category, "auth_failed");
	assert.equal(serverState.oauth?.status, "needs_auth");
	assert.equal(serverState.server.oauth_json, undefined, "raw oauth_json must never leak in API responses");

	// 2. Start OAuth login -> triggers PRM + AS discovery + RFC 7591 DCR + PKCE URL
	const startRes = await app.request(`/api/mcp/${serverId}/oauth/start`, {
		method: "POST",
		headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
		body: JSON.stringify({ origin: "http://127.0.0.1:4100" }),
	});
	assert.equal(startRes.status, 200);
	const startData = (await startRes.json()) as any;
	assert.ok(startData.authorizeUrl.startsWith(`${mockBase}/oauth/authorize?`));
	const authUrl = new URL(startData.authorizeUrl);
	assert.equal(authUrl.searchParams.get("client_id"), "dcr_client_secdeck_1");
	assert.equal(authUrl.searchParams.get("redirect_uri"), "http://127.0.0.1:4100/api/mcp/oauth/callback");
	assert.equal(authUrl.searchParams.get("resource"), mockMcpUrl);
	assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
	lastCodeChallenge = authUrl.searchParams.get("code_challenge") || "";
	lastIssuedCode = "code_xyz_789";

	// 3. Simulate cross-site top-level browser redirect from authorization server to callback
	const cbRes = await app.request(
		`/api/mcp/oauth/callback?code=${encodeURIComponent(lastIssuedCode)}&state=${encodeURIComponent(startData.state)}`,
		{
			method: "GET",
			headers: {
				host: "127.0.0.1:4100",
				"sec-fetch-site": "cross-site",
				origin: "null",
			},
		},
	);
	assert.equal(cbRes.status, 200);
	const cbHtml = await cbRes.text();
	assert.match(cbHtml, /secdeck_mcp_oauth_complete/);
	assert.match(cbHtml, /OAuth 授权完成/);

	// 4. Verify connected, tools discovered, and secrets scrubbed
	const listRes = await app.request(`/api/workspaces/${defaultWs.id}/mcp`, {
		headers: { host: "127.0.0.1:4100" },
	});
	assert.equal(listRes.status, 200);
	const listData = (await listRes.json()) as any;
	const connectedState = listData.servers.find((s: any) => s.server.id === serverId);
	assert.equal(connectedState.connected, true);
	assert.equal(connectedState.toolCount, 1);
	assert.equal(connectedState.oauth.status, "authorized");
	assert.equal(connectedState.oauth.authorized, true);
	assert.equal(connectedState.oauth.hasRefreshToken, true);
	assert.equal(connectedState.server.oauth_json, undefined);

	// 5. Simulate upstream token rotation (old access token now yields 401) -> verify automatic refresh self-heal
	activeToken = "tok_invalidated_on_server";
	const tools = await runtime.mcpManager.getWorkspaceMcpTools(defaultWs.id, defaultWs.root_dir);
	const listChallenges = tools.find((t) => t.name === "mcp__ctf2_mock__list_challenges");
	assert.ok(listChallenges, "MCP tool should be exposed to agent");
	const callResult = await (listChallenges as any).execute("call_1", { category: "web" });
	assert.equal(callResult.isError, false);
	assert.equal(refreshCount, 1, "401 should trigger exactly one refresh_token exchange");
	assert.match(callResult.content[0].text, /ok:list_challenges:tok_refreshed_1/);

	// 6. Disconnect OAuth clears tokens
	const discRes = await app.request(`/api/mcp/${serverId}/oauth/disconnect`, {
		method: "POST",
		headers: { host: "127.0.0.1:4100" },
	});
	assert.equal(discRes.status, 200);
	const discData = (await discRes.json()) as any;
	assert.equal(discData.server.oauth.authorized, false);
	assert.equal(discData.server.oauth.status, "needs_auth");
});

test("Security guard: exempts only GET /api/mcp/oauth/callback from cross-site & token checks", () => {
	assert.equal(securityMod.requiresAuthToken("GET", "/api/mcp/oauth/callback"), false);
	assert.equal(securityMod.requiresAuthToken("POST", "/api/mcp/oauth/callback"), true);
	assert.equal(securityMod.requiresAuthToken("POST", "/api/mcp/mcp_1/oauth/start"), true);
	assert.equal(securityMod.requiresAuthToken("GET", "/api/workspaces"), true);
});

test("Scope guard: allows Python/RE dotted identifiers while still blocking out-of-scope domains when enabled", async () => {
	const wsMgrMod = await import("../server/workspace-manager.ts");
	const scopePath = wsMgrMod.getWorkspaceScopePath(defaultWs);
	const prevScopeRaw = fs.existsSync(scopePath) ? fs.readFileSync(scopePath, "utf8") : null;
	fs.writeFileSync(
		scopePath,
		JSON.stringify(
			{
				enabled: true,
				strictMode: true,
				allowedDomains: ["localhost", "127.0.0.1"],
				allowedIPs: ["127.0.0.1"],
				blockedTargets: ["169.254.169.254"],
			},
			null,
			2,
		),
		"utf8",
	);
	try {
		const pyCmd = `python3 -c "import struct; x = bytes.fromhex('deadbeef'); y = struct.pack('<Q', 0x1234)"`;
		const okRes = approvalMod.checkCommandBoundary(pyCmd, defaultWs);
		assert.equal(okRes.ok, true, `Python dotted calls must not be treated as domains: ${okRes.reason}`);

		const badRes = approvalMod.checkCommandBoundary("curl https://unauthorized.example.com/api", defaultWs);
		assert.equal(badRes.ok, false, "Real out-of-scope URL must still be blocked");

		const badBare = approvalMod.checkCommandBoundary("ping -c 1 unauthorized.example.com", defaultWs);
		assert.equal(badBare.ok, false, "Real out-of-scope bare domain must still be blocked");

		// WSL2 writes inside workspace's own /mnt/<drive>/... root must be allowed; external /mnt/ writes remain blocked
		const wslWs = { ...defaultWs, exec_backend: "wsl" as const, root_dir: "G:\\pantest\\sandbox-lab\\real-pwn-2048" };
		const ownMnt = approvalMod.checkCommandBoundary(
			"cat > /mnt/g/pantest/sandbox-lab/real-pwn-2048/.scratch/exp.py <<'EOF'\nprint(1)\nEOF",
			wslWs,
		);
		assert.equal(ownMnt.ok, true, `Writes inside own workspace /mnt/ must be allowed: ${ownMnt.reason}`);
		const extMnt = approvalMod.checkCommandBoundary("echo pwned > /mnt/c/Windows/Temp/out.txt", wslWs);
		assert.equal(extMnt.ok, false, "Writes to external /mnt/ outside workspace must still be blocked");
	} finally {
		if (prevScopeRaw !== null) fs.writeFileSync(scopePath, prevScopeRaw, "utf8");
	}
});

test("MCP env_json persistence + high-priority MCP tool selection + turn-context MCP injection", async () => {
	const toolSearchMod = await import("../server/tool-search.ts");
	const turnCtxMod = await import("../server/runtime/turn-context.ts");

	// 1. Insert stdio MCP with env via API and verify env_json is persisted
	const row = dbMod.insertMcpServer({
		workspace_id: defaultWs.id,
		name: "ghidra-reva-mcp",
		transport: "stdio",
		command: "node",
		args: ["-e", "process.exit(0)"],
		env: { GHIDRA_INSTALL_DIR: "/opt/ghidra-test" },
		enabled: true,
	});
	assert.equal(JSON.parse(row.env_json || "{}").GHIDRA_INSTALL_DIR, "/opt/ghidra-test");

	// 2. Simulate connected snapshot with realistic ReVa + pwndbg tools and verify turn-context injection
	dbMod.updateMcpServerProbe(row.id, {
		probeStatus: "connected",
		lastProbedAt: new Date().toISOString(),
		latencyMs: 120,
		discoveredToolsJson: JSON.stringify([
			{ name: "get-symbols-count" },
			{ name: "import-file" },
			{ name: "analyze-program" },
			{ name: "get-decompilation" },
			{ name: "get-functions" },
		]),
		lastErrorJson: "{}",
	});
	const ephemeral = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: defaultWs.id,
		workspaceRootDir: defaultWs.root_dir,
		includeBlackboard: true,
		opsGraph: runtime.opsGraph,
		mcpManager: runtime.mcpManager,
	});
	assert.match(ephemeral, /<mcp_lazy/);
	assert.match(ephemeral, /list_mcps/);
	assert.equal(ephemeral.includes("mcp__ghidra_reva_mcp__get_decompilation"), false, "no MCP tool schema/name pre-injection");

	// 3. MCP tools are never injected into the direct tool table (lazy 4-step tools handle MCP).
	const stub = (name: string) =>
		({ name, label: name, description: name, parameters: {}, execute: async () => ({ content: [] }) }) as any;
	const part = toolSearchMod.buildDynamicToolSearch({
		coreTools: [stub("bash")],
		mcpTools: [
			stub("mcp__ghidra_reva_mcp__get_symbols_count"),
			stub("mcp__ghidra_reva_mcp__get_strings_count"),
			stub("mcp__ghidra_reva_mcp__import_file"),
			stub("mcp__ghidra_reva_mcp__get_decompilation"),
			stub("mcp__pwndbg_mcp__version"),
			stub("mcp__pwndbg_mcp__start_debug_session"),
			stub("mcp__pwndbg_mcp__execute_gdb_command"),
		],
		maxDirectMcp: 4,
	});
	const directNames = part.directTools.map((t) => t.name);
	assert.deepEqual(directNames, ["bash"], "MCP tools must contribute zero direct schemas");
	assert.equal(part.deferredCount, 0);

	dbMod.deleteMcpServerRow(row.id);
});

test("Runtime guards: uncapped productive calls + duplicate loop detector + tool_invoke schema hint + role aliases", async () => {
	const guardsMod = await import("../server/runtime-guards.ts");
	const toolSearchMod = await import("../server/tool-search.ts");
	const roleMod = await import("../server/role-profiles.ts");

	// 1. Role aliases for re-binary & pwn resolve to worker + proper packs
	assert.equal(roleMod.resolveArchetypeAndPacks("re-binary").archetypeId, "worker");
	assert.ok(roleMod.resolveArchetypeAndPacks("re-binary").focusPacks.includes("re-binary-pack"));
	assert.equal(roleMod.resolveArchetypeAndPacks("pwn").archetypeId, "worker");
	assert.ok(roleMod.resolveArchetypeAndPacks("pwn").focusPacks.includes("pwn-pack"));

	// 2. Runtime guards: 100 distinct calls allowed by default, but 4th identical duplicate is blocked
	const handlers: Record<string, Function> = {};
	const fakePi = { on: (ev: string, fn: Function) => { handlers[ev] = fn; } } as any;
	guardsMod.createRuntimeGuardsExtensionFactory({ maxToolCallsPerRun: 0, maxDuplicateToolCalls: 3 })(fakePi);
	handlers.before_agent_start?.({});
	for (let i = 0; i < 80; i += 1) {
		const res = handlers.tool_call({ toolName: "get_decompilation", input: { addr: `0x${i.toString(16)}` } });
		assert.equal(res, undefined, "productive distinct calls must never hit an arbitrary 64 quota");
	}
	assert.equal(handlers.tool_call({ toolName: "bash", input: { command: "echo dup" } }), undefined);
	assert.equal(handlers.tool_call({ toolName: "bash", input: { command: "echo dup" } }), undefined);
	assert.equal(handlers.tool_call({ toolName: "bash", input: { command: "echo dup" } }), undefined);
	const dupBlocked = handlers.tool_call({ toolName: "bash", input: { command: "echo dup" } });
	assert.equal(dupBlocked?.block, true, "4th identical duplicate call should trigger anti-loop block");

	// 3. tool_invoke auto-attaches schema hint on invalid arguments
	const deferredTool = {
		name: "mcp__ghidra_reva_mcp__get_functions",
		label: "get_functions",
		description: "List functions",
		parameters: {
			type: "object",
			properties: { programPath: { type: "string" }, maxCount: { type: "integer" } },
			required: ["programPath"],
			additionalProperties: false,
		},
		execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
	} as any;
	const directEcho = {
		name: "mcp__ghidra_reva_mcp__get_decompilation",
		label: "get_decompilation",
		description: "Decompile function",
		parameters: { type: "object", properties: { programPath: { type: "string" } }, required: ["programPath"] },
		execute: async (_id: string, p: Record<string, unknown>) => ({
			content: [{ type: "text", text: `direct-ok:${String(p.programPath)}` }],
		}),
	} as any;
	const part = toolSearchMod.buildDynamicToolSearch({
		coreTools: [directEcho],
		deferredTools: [deferredTool],
		mcpTools: [],
	});
	const invoke = part.searchTools.find((t) => t.name === "tool_invoke") as any;
	const bad = await invoke.execute("c1", {
		name: "mcp__ghidra_reva_mcp__get_functions",
		arguments: { programPath: "/funTiger", maxResults: 50 },
	});
	assert.equal(bad.isError, true);
	assert.match(bad.content[0].text, /maxCount/);
	// tool_invoke should also dispatch direct tools seamlessly without rejecting them
	const directViaInvoke = await invoke.execute("c2", {
		name: "mcp__ghidra_reva_mcp__get_decompilation",
		arguments: { programPath: "/demo" },
	});
	assert.equal(directViaInvoke.content[0].text, "direct-ok:/demo");

	// 4. OpsGraph stats counts both confirmed and verified_poc findings (fixes HUD "发现 0" bug)
	const turnCtxMod = await import("../server/runtime/turn-context.ts");
	const staticPrompt = turnCtxMod.buildStaticSystemAddendum({
		workspaceId: defaultWs.id,
		roleProfileId: "worker",
		includeBlackboard: true,
		toolpackManager: runtime.toolpackManager,
	});
	assert.match(staticPrompt, /role_discipline role="tree-node"/);
	assert.match(staticPrompt, /父子二象树形协作纪律/);
	assert.match(staticPrompt, /Flag 回写/);

	dbMod.upsertOpsNode({
		id: "finding_confirmed_regression_1",
		workspace_id: defaultWs.id,
		node_type: "finding",
		subtype: "pwn",
		label: "Confirmed Finding Count Test",
		status: "confirmed",
		summary: "Verified with repro",
	});
	const snap = runtime.opsGraph.getWorkspaceGraph(defaultWs.id);
	assert.ok(snap.stats.findingsConfirmed >= 1, "finding with status=confirmed must increment stats.findingsConfirmed");
	dbMod.deleteOpsNodeRow("finding_confirmed_regression_1");
});

test("Canvas Hints & Verdicts propagate to main-session turn context and live-steer running main sessions", async () => {
	const turnCtxMod = await import("../server/runtime/turn-context.ts");

	// 1. Static prompt explains dual-purpose branches and single-agent vs swarm allocation
	const staticPrompt = turnCtxMod.buildStaticSystemAddendum({
		workspaceId: defaultWs.id,
		roleProfileId: "general",
		includeBlackboard: true,
		toolpackManager: runtime.toolpackManager,
	});
	assert.match(staticPrompt, /父子二象树形协作纪律/);
	assert.match(staticPrompt, /subagent_spawn\(board_scope="new"\)/);

	// 2. Create an analysis branch node and attach a human hint + verdict via HTTP routes
	const nodeId = "analysis_main_hint_test_1";
	dbMod.upsertOpsNode({
		id: nodeId,
		workspace_id: defaultWs.id,
		node_type: "analysis",
		subtype: "re",
		label: "decrypt_payload 核心校验",
		status: "in_progress",
		summary: "待确认 XOR 密钥来源",
	});

	const hintRes = await app.request(`/api/workspaces/${defaultWs.id}/ops/nodes/${nodeId}/hints`, {
		method: "POST",
		headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
		body: JSON.stringify({ text: "主会话注意：先查 0x4040 处的常量表，别去展开辅助函数", steerIfRunning: true }),
	});
	assert.equal(hintRes.status, 200);
	const hintBody = (await hintRes.json()) as any;
	assert.equal(hintBody.ok, true);
	assert.equal(hintBody.steeredTarget, "none");

	const verdictRes = await app.request(`/api/workspaces/${defaultWs.id}/ops/nodes/${nodeId}/verdict`, {
		method: "PATCH",
		headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
		body: JSON.stringify({ verdict: "refuted" }),
	});
	assert.equal(verdictRes.status, 200);

	// 3. Main-session ephemeral turn context must surface both active Hint and human verdict
	const ephemeral = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: defaultWs.id,
		workspaceRootDir: defaultWs.root_dir,
		includeBlackboard: true,
		opsGraph: runtime.opsGraph,
	});
	assert.match(ephemeral, /画布节点人工 Hint \/ 标记提醒/);
	assert.match(ephemeral, /0x4040 处的常量表/);
	assert.match(ephemeral, /画布节点人工裁决/);
	assert.match(ephemeral, /已证伪/);
	assert.match(ephemeral, /decrypt_payload 核心校验（人工证伪）/);

	// 4. When a main session in this workspace is actively streaming, posting a canvas Hint live-steers it
	const steeredPrompts: Array<{ text: string; opts: unknown }> = [];
	const fakeSessionId = "sess_fake_streaming_main";
	(runtime as any).active.set(fakeSessionId, {
		sessionId: fakeSessionId,
		workspaceId: defaultWs.id,
		agentSession: {
			isStreaming: true,
			prompt: async (text: string, opts: unknown) => {
				steeredPrompts.push({ text, opts });
			},
			dispose: () => {},
		},
		subscribers: new Set(),
		unsubscribePi: () => {},
	});
	try {
		const liveHintRes = await app.request(`/api/workspaces/${defaultWs.id}/ops/nodes/${nodeId}/hints`, {
			method: "POST",
			headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
			body: JSON.stringify({ text: "立刻切换看主校验循环里的 memcmp", steerIfRunning: true }),
		});
		assert.equal(liveHintRes.status, 200);
		const liveBody = (await liveHintRes.json()) as any;
		assert.equal(liveBody.steered, true);
		assert.equal(liveBody.steeredTarget, "main_session");
		assert.deepEqual(liveBody.steeredSessionIds, [fakeSessionId]);
		assert.equal(steeredPrompts.length, 1);
		assert.match(steeredPrompts[0].text, /立刻切换看主校验循环里的 memcmp/);
		assert.deepEqual(steeredPrompts[0].opts, { streamingBehavior: "steer" });

		const liveVerdictRes = await app.request(`/api/workspaces/${defaultWs.id}/ops/nodes/${nodeId}/verdict`, {
			method: "PATCH",
			headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
			body: JSON.stringify({ verdict: "confirmed" }),
		});
		assert.equal(liveVerdictRes.status, 200);
		const liveVerdictBody = (await liveVerdictRes.json()) as any;
		assert.equal(liveVerdictBody.steered, true);
		assert.equal(liveVerdictBody.steeredTarget, "main_session");
		assert.equal(steeredPrompts.length, 2);
		assert.match(steeredPrompts[1].text, /已确认/);
	} finally {
		(runtime as any).active.delete(fakeSessionId);
		dbMod.deleteOpsNodeRow(nodeId);
	}
});

test("Session isolation prevents cross-session Hint/node bleed, Hint toggle works, and large MCP outputs spill-to-disk + filter_regex", async () => {
	const turnCtxMod = await import("../server/runtime/turn-context.ts");
	const spillMod = await import("../server/runtime/tool-output-spill.ts");
	const toolSearchMod = await import("../server/tool-search.ts");

	const sessA = "ses_iso_alpha";
	const sessB = "ses_iso_beta";
	const nodeA = "analysis_iso_a_1";

	dbMod.upsertOpsNode({
		id: nodeA,
		workspace_id: defaultWs.id,
		session_id: sessA,
		node_type: "analysis",
		subtype: "re",
		label: "Old Challenge Node",
		status: "confirmed",
		summary: "Old challenge summary",
	});
	const hintRes = await app.request(`/api/workspaces/${defaultWs.id}/ops/nodes/${nodeA}/hints`, {
		method: "POST",
		headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
		body: JSON.stringify({ text: "旧会话专属 Hint：不要污染新会话", steerIfRunning: false }),
	});
	assert.equal(hintRes.status, 200);
	const hintBody = (await hintRes.json()) as any;
	const hintsArr = JSON.parse(hintBody.node.human_hints_json || "[]");
	const hintId = hintsArr[0]?.id;
	assert.ok(hintId, "Hint should have an id");

	// 1. Session A sees its own hint; Session B MUST NOT see Session A's hint or node
	const ctxA = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: defaultWs.id,
		sessionId: sessA,
		includeBlackboard: true,
		opsGraph: runtime.opsGraph,
	});
	const ctxB = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: defaultWs.id,
		sessionId: sessB,
		includeBlackboard: true,
		opsGraph: runtime.opsGraph,
	});
	assert.match(ctxA, /旧会话专属 Hint/);
	assert.doesNotMatch(ctxB, /旧会话专属 Hint/);

	// 2. Upsert from Session B must NOT steal Session A's node ownership
	dbMod.upsertOpsNode({
		id: nodeA,
		workspace_id: defaultWs.id,
		session_id: sessB,
		node_type: "analysis",
		label: "Old Challenge Node",
		status: "confirmed",
		summary: "Touched",
	});
	assert.equal(dbMod.getOpsNodeById(nodeA)?.session_id, sessA, "Existing node session_id must not be stolen");

	// 3. Archiving the hint via PATCH hides it even from Session A
	const archRes = await app.request(
		`/api/workspaces/${defaultWs.id}/ops/nodes/${nodeA}/hints/${encodeURIComponent(hintId)}`,
		{
			method: "PATCH",
			headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
			body: JSON.stringify({ active: false }),
		},
	);
	assert.equal(archRes.status, 200);
	const ctxAAfterArchive = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: defaultWs.id,
		sessionId: sessA,
		includeBlackboard: true,
		opsGraph: runtime.opsGraph,
	});
	assert.doesNotMatch(ctxAAfterArchive, /旧会话专属 Hint/);
	dbMod.deleteOpsNodeRow(nodeA);

	// 4. Spill-to-Disk + tool_invoke filter_regex on oversized paginated JSON response
	const bigItems = Array.from({ length: 120 }, (_, i) => ({
		id: `chal_${i}`,
		name: i === 77 ? "easyROPtocol" : `filler_challenge_${i}`,
		description: "X".repeat(180),
	}));
	const bigPayload = JSON.stringify({ page: 1, total: 1018, items: bigItems });
	assert.ok(bigPayload.length > 20_000);
	const spilled = spillMod.spillLargeToolOutput({
		text: bigPayload,
		toolName: "ctf2_list_practice_challenges",
		workspaceRootDir: defaultWs.root_dir,
	});
	assert.equal(spilled.spilled, true);
	assert.ok(spilled.filePath && fs.existsSync(spilled.filePath), "Spilled file must exist on disk");
	assert.ok(spilled.text.length < 7_500, "Spilled inline preview must stay compact");

	const bigDeferredTool = {
		name: "mcp__ctf2__list_challenges",
		label: "list_challenges",
		description: "List challenges",
		parameters: { type: "object", properties: { page: { type: "integer" } } },
		execute: async () => ({
			content: [{ type: "text", text: spilled.text }],
			details: { ok: true, spilled: true, spilledFilePath: spilled.filePath, spilledRelPath: spilled.relPath },
		}),
	} as any;
	const part = toolSearchMod.buildDynamicToolSearch({
		coreTools: [],
		deferredTools: [bigDeferredTool],
		mcpTools: [],
	});
	const invoke = part.searchTools.find((t) => t.name === "tool_invoke") as any;
	const filteredRes = await invoke.execute("c_filter", {
		name: "mcp__ctf2__list_challenges",
		arguments: { page: 1 },
		filter_regex: "easyROPtocol",
	});
	assert.equal(filteredRes.isError, false);
	assert.equal(filteredRes.details.filterMatched, 1);
	assert.equal(filteredRes.details.filterTotal, 120);
	assert.match(filteredRes.content[0].text, /easyROPtocol/);
	assert.doesNotMatch(filteredRes.content[0].text, /filler_challenge_10/);
});

test("Global shared MCP inheritance across folders + workspace override + retired legacy write-graph tool factory", async () => {
	// 1. Create a second workspace folder and verify global MCP is inherited automatically
	const wsB = dbMod.insertWorkspace({
		name: "Folder B Test",
		slug: `folder-b-${Date.now().toString(36)}`,
		description: "",
		root_dir: path.join(defaultWs.root_dir, "..", "folder-b-test"),
	});
	const globalRow = dbMod.insertMcpServer({
		workspace_id: defaultWs.id,
		name: "shared-ghidra-test",
		transport: "stdio",
		command: "node",
		args: ["-e", "process.exit(0)"],
		is_global: true,
	});
	try {
		const wsBServers = dbMod.listMcpServersByWorkspace(wsB.id);
		assert.ok(
			wsBServers.some((s) => s.id === globalRow.id && s.is_global === 1),
			"New workspace folder must automatically inherit global MCP servers",
		);

		// Workspace-specific same-name override takes precedence over global entry
		const localOverride = dbMod.insertMcpServer({
			workspace_id: wsB.id,
			name: "shared-ghidra-test",
			transport: "stdio",
			command: "node",
			args: ["-e", "console.log('local')"],
			is_global: false,
		});
		try {
			const merged = dbMod.listMcpServersByWorkspace(wsB.id).filter((s) => s.name === "shared-ghidra-test");
			assert.equal(merged.length, 1, "Same-name MCP must deduplicate cleanly");
			assert.equal(merged[0].id, localOverride.id, "Workspace-specific MCP must override global MCP");
		} finally {
			dbMod.deleteMcpServerRow(localOverride.id);
		}
	} finally {
		dbMod.deleteMcpServerRow(globalRow.id);
		dbMod.deleteWorkspaceRow(wsB.id);
	}

	// 2. Retired legacy write-graph tool factory must be gone; board_* is the only writer surface.
	assert.equal(typeof (runtime.opsGraph as unknown as Record<string, unknown>).createTools, "undefined");
	assert.equal(typeof (runtime.opsGraph as unknown as Record<string, unknown>).createExtensionFactory, "undefined");
	const removedEndpoints = [
		["GET", `/api/workspaces/${defaultWs.id}/ops/capabilities`],
		["GET", `/api/workspaces/${defaultWs.id}/ops/frontier`],
		["POST", `/api/workspaces/${defaultWs.id}/ops/ingest-output`],
	] as const;
	for (const [method, url] of removedEndpoints) {
		const res = await app.request(url, { method, headers: { host: "127.0.0.1:4100", "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
		if (method === "POST") {
			assert.equal(res.status, 404, `${method} ${url} must be removed`);
		} else {
			// Unknown GET paths may fall through to the SPA index.html; an API JSON payload must never come back.
			const contentType = res.headers.get("content-type") || "";
			const body = await res.text();
			assert.equal(contentType.includes("application/json"), false, `${method} ${url} must not return API JSON`);
			assert.equal(body.includes('"capabilities"'), false);
			assert.equal(body.includes('"frontier"'), false);
		}
	}
});
