// Milestone 4 — FoxProfile manager, human takeover lock, lazy MCP, routes and binding.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m4-foxprofile-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const arsenalDir = path.join(tmpRoot, "arsenal");
const workspaceDir = path.join(tmpRoot, "ws");
for (const dir of [dataDir, piDir, workspaceDir, path.join(arsenalDir, "skills"), path.join(arsenalDir, "kb"), path.join(arsenalDir, "packs")]) {
	fs.mkdirSync(dir, { recursive: true });
}

process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.WORKBENCH_LOCAL_PRESETS_FILE = path.join(tmpRoot, "no-local-presets.json");
process.env.HOST = "127.0.0.1";
process.env.PORT = "0";
process.env.FOXPROFILE_AUTO_LAUNCH = "false";
delete process.env.FOXPROFILE_URL;
delete process.env.FOXPROFILE_API_TOKEN;
delete process.env.FOXPROFILE_DIR;

const indexMod = await import("../server/index.ts");
const dbMod = await import("../server/db.ts");
const managerMod = await import("../server/foxprofile-manager.ts");
const mcpMod = await import("../server/mcp-manager.ts");
const lazyMod = await import("../server/runtime/mcp-lazy-tools.ts");
const spillMod = await import("../server/runtime/spill-policy.ts");
const { SessionManager } = await import("@mariozechner/pi-coding-agent");

const { app, runtime, getLocalAuthToken, setSecurityTokenEnforcement } = indexMod;

interface FakeProfile {
	name: string;
	os_type: string;
	engine: string;
	proxy: string | null;
	timezone?: string | null;
	locale?: string | null;
	data_dir: string;
	is_running: boolean;
}

interface FakeFoxProfile {
	baseUrl: string;
	state: {
		running: Set<string>;
		profiles: Map<string, FakeProfile>;
		url: string;
		title: string;
		actions: string[];
		largeSnapshot: boolean;
		imposter: boolean;
		authToken: string;
	};
	close: () => Promise<void>;
}

function tinyPngHeader(width = 1280, height = 800): string {
	const buf = Buffer.alloc(33);
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
	buf.writeUInt32BE(13, 8);
	buf.write("IHDR", 12, "ascii");
	buf.writeUInt32BE(width, 16);
	buf.writeUInt32BE(height, 20);
	buf[24] = 8;
	buf[25] = 2;
	return buf.toString("base64");
}

async function startFakeFoxProfile(opts: { imposter?: boolean; authToken?: string } = {}): Promise<FakeFoxProfile> {
	const state: FakeFoxProfile["state"] = {
		running: new Set<string>(),
		profiles: new Map(),
		url: "about:blank",
		title: "",
		actions: [],
		largeSnapshot: false,
		imposter: Boolean(opts.imposter),
		authToken: opts.authToken || "",
	};
	const server = http.createServer(async (req, res) => {
		const send = (status: number, payload: unknown) => {
			const text = JSON.stringify(payload);
			res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
			res.end(text);
		};
		const u = new URL(req.url || "/", "http://127.0.0.1");
		const pathname = u.pathname;
		let body: Record<string, unknown> = {};
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(Buffer.from(chunk));
		const raw = Buffer.concat(chunks).toString("utf8").trim();
		if (raw) {
			try {
				body = JSON.parse(raw) as Record<string, unknown>;
			} catch {
				body = {};
			}
		}
		if (state.imposter) {
			if (pathname === "/health") return send(200, { status: "healthy", service: "gemini-antigravity-bridge" });
			if (pathname === "/api/v1/info") return send(401, { error: "Unauthorized", message: "Bridge API Key required" });
			return send(404, { error: "not found" });
		}
		if (pathname === "/api/v1/info") {
			return send(200, {
				name: "FoxProfile",
				version: "2.6.0",
				auth_required: Boolean(state.authToken),
				headless: false,
				mcp_path: "/mcp",
			});
		}
		if (pathname === "/api/v1/health") return send(200, { message: "FoxProfile API is running" });
		if (state.authToken) {
			const auth = req.headers.authorization || "";
			if (auth !== `Bearer ${state.authToken}`) return send(401, { detail: "Missing or invalid API token" });
		}
		if (pathname === "/api/v1/browser" && req.method === "GET") {
			const running = Array.from(state.running.keys()).sort();
			return send(200, { running, count: running.length });
		}
		if (pathname === "/api/v1/profiles" && req.method === "GET") {
			const profiles = Array.from(state.profiles.values()).map((p) => ({ ...p, is_running: state.running.has(p.name) }));
			return send(200, { profiles, total: profiles.length });
		}
		if (pathname === "/api/v1/profiles" && req.method === "POST") {
			const name = String(body.name || "");
			if (!name) return send(422, { detail: "name required" });
			if (state.profiles.has(name)) return send(409, { detail: "Profile already exists" });
			const profile: FakeProfile = {
				name,
				os_type: String(body.os_type || "windows"),
				engine: String(body.engine || "camoufox"),
				proxy: typeof body.proxy === "string" ? body.proxy : null,
				timezone: typeof body.timezone === "string" ? body.timezone : null,
				locale: typeof body.locale === "string" ? body.locale : null,
				data_dir: path.join(tmpRoot, "fp-data", name),
				is_running: false,
			};
			state.profiles.set(name, profile);
			return send(201, { ...profile, is_running: false });
		}
		const launchMatch = /^\/api\/v1\/browser\/([^/]+)\/launch$/.exec(pathname);
		if (launchMatch && req.method === "POST") {
			const name = decodeURIComponent(launchMatch[1]);
			if (!state.profiles.has(name)) return send(404, { detail: `Profile '${name}' not found` });
			if (state.running.has(name)) return send(409, { detail: "Browser already running" });
			state.running.add(name);
			state.url = "about:blank";
			state.title = "";
			return send(200, { success: true, message: `Browser started for '${name}'` });
		}
		const stopMatch = /^\/api\/v1\/browser\/([^/]+)\/stop$/.exec(pathname);
		if (stopMatch && req.method === "POST") {
			const name = decodeURIComponent(stopMatch[1]);
			if (!state.running.has(name)) return send(409, { detail: "Browser is not running" });
			state.running.delete(name);
			return send(200, { message: `Browser stopped for '${name}'` });
		}
		const pageMatch = /^\/api\/v1\/browser\/([^/]+)\/page\/(.+)$/.exec(pathname);
		if (pageMatch) {
			const name = decodeURIComponent(pageMatch[1]);
			const action = pageMatch[2];
			if (!state.profiles.has(name)) return send(404, { detail: "Profile not found" });
			if (!state.running.has(name)) return send(409, { detail: "Browser is not running" });
			if (action === "tabs" && req.method === "GET") {
				return send(200, {
					tabs: [{ index: 0, url: state.url, title: state.title || "新标签页", active: true }],
				});
			}
			if (action === "tabs" && req.method === "POST") {
				if (typeof body.url === "string" && body.url) {
					state.url = body.url;
					state.title = "Fake FoxProfile Page";
				}
				return send(200, {
					tabs: [{ index: 0, url: state.url, title: state.title || "新标签页", active: true }],
				});
			}
			if (action === "navigate" && req.method === "POST") {
				const url = String(body.url || "");
				state.actions.push(`navigate:${url}`);
				state.url = url;
				state.title = "Fake FoxProfile Page";
				return send(200, { url: state.url, title: state.title });
			}
			if (action === "back" && req.method === "POST") {
				state.actions.push("back");
				state.url = "http://example.test/previous";
				state.title = "Previous Page";
				return send(200, { url: state.url, title: state.title });
			}
			if (action === "snapshot" && req.method === "GET") {
				const snapshot = state.largeSnapshot
					? `- heading "Large" [level=1]\n${"A".repeat(5000)}`
					: '- heading "Fake FoxProfile Page" [level=1]\n- link "Click target"';
				return send(200, { url: state.url, title: state.title || "Fake FoxProfile Page", snapshot, truncated: false });
			}
			if (action === "screenshot" && req.method === "GET") {
				return send(200, {
					url: state.url,
					title: state.title || "Fake FoxProfile Page",
					png_base64: tinyPngHeader(1280, 800),
				});
			}
			if (action === "click-at" && req.method === "POST") {
				state.actions.push(`click_at:${body.x},${body.y}`);
				return send(200, { url: state.url, title: state.title });
			}
			if (action === "keyboard" && req.method === "POST") {
				state.actions.push(`keyboard:${String(body.text || "")}`);
				return send(200, { url: state.url, title: state.title });
			}
			if (action === "press" && req.method === "POST") {
				state.actions.push(`press:${String(body.key || "")}`);
				return send(200, { url: state.url, title: state.title });
			}
			if (action === "click" && req.method === "POST") {
				state.actions.push(`click:${String(body.selector || "")}`);
				return send(200, { url: state.url, title: state.title });
			}
			if (action === "evaluate" && req.method === "POST") {
				state.actions.push(`evaluate:${String(body.script || "")}`);
				return send(200, { result: "ok" });
			}
			if (action === "wait" && req.method === "POST") {
				state.actions.push(`wait:${String(body.selector || "")}`);
				return send(200, { url: state.url, title: state.title });
			}
			if (action === "text" && req.method === "GET") {
				return send(200, { text: "Fake visible text", truncated: false });
			}
			if (action.startsWith("tabs/") && req.method === "POST") {
				return send(200, { tabs: [{ index: 0, url: state.url, title: state.title, active: true }] });
			}
			if (action.startsWith("tabs/") && req.method === "DELETE") {
				return send(400, { detail: "Cannot close the last tab; stop the profile instead" });
			}
			return send(404, { detail: `Unknown page action ${action}` });
		}
		return send(404, { detail: "not found" });
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const addr = server.address() as AddressInfo;
	const close = async () => {
		server.closeAllConnections?.();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	};
	return { baseUrl: `http://127.0.0.1:${addr.port}`, state, close };
}

function memoryConfig(initial: Record<string, unknown>) {
	let stored: Record<string, unknown> = { ...initial };
	return {
		readSetting: () => stored,
		writeSetting: (_key: string, value: unknown) => {
			stored = { ...(value as Record<string, unknown>) };
		},
		get: () => stored,
	};
}

const ws = dbMod.listWorkspaces()[0];
assert.ok(ws, "default workspace must exist");

after(async () => {
	try {
		await runtime.shutdown();
	} catch {
		/* ignore */
	}
	dbMod.closeDatabase();
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
});

test("FoxProfileManager probes identity, reuses an external instance without killing it, and masks tokens", async () => {
	const fake = await startFakeFoxProfile();
	const imposter = await startFakeFoxProfile({ imposter: true });
	try {
		const cfg = memoryConfig({ url: fake.baseUrl, dir: workspaceDir });
		let spawnCalled = false;
		const manager = new managerMod.FoxProfileManager({
			readSetting: cfg.readSetting,
			writeSetting: cfg.writeSetting,
			spawnImpl: (() => {
				spawnCalled = true;
				throw new Error("spawn must not be called when an external FoxProfile is reachable");
			}) as never,
		});
		const status = await manager.probeStatus();
		assert.equal(status.reachable, true);
		assert.equal(status.managedBySecDeck, false);
		assert.equal(status.baseUrl, fake.baseUrl);
		assert.deepEqual(status.runningProfiles, []);

		const ensured = await manager.ensureRunning({ autoLaunch: true });
		assert.equal(ensured.reachable, true);
		assert.equal(ensured.managedBySecDeck, false);
		assert.equal(spawnCalled, false, "reused external instance must not spawn a second process");

		await manager.shutdown();
		const stillAlive = await fetch(`${fake.baseUrl}/api/v1/info`);
		assert.equal(stillAlive.status, 200, "shutdown must not kill a user/external FoxProfile");

		const secret = "foxprofile-super-secret-token-123456";
		const saved = manager.updateConfig({ url: fake.baseUrl, token: secret, dir: workspaceDir, autoLaunch: true });
		assert.equal(saved.hasToken, true);
		assert.equal(saved.tokenMasked, "••••••••");
		assert.equal(JSON.stringify(saved).includes(secret), false);
		const probed = await manager.probeStatus();
		assert.equal(probed.reachable, true);
		assert.equal(JSON.stringify(probed).includes(secret), false);

		const badCfg = memoryConfig({ url: imposter.baseUrl, dir: workspaceDir });
		const badManager = new managerMod.FoxProfileManager({
			readSetting: badCfg.readSetting,
			writeSetting: badCfg.writeSetting,
		});
		const bad = await badManager.probeStatus();
		assert.equal(bad.reachable, false, "impostor service on the configured port must not be treated as FoxProfile");
		assert.match(bad.error || "", /not FoxProfile|401|Unauthorized/i);
		await badManager.shutdown();
	} finally {
		await fake.close();
		await imposter.close();
	}
});

test("Human takeover lock blocks agent writes while allowing reads and human-side manager actions; lazy MCP + SpillPolicy work", async () => {
	const fake = await startFakeFoxProfile();
	const cfg = memoryConfig({ url: fake.baseUrl, dir: workspaceDir });
	const manager = new managerMod.FoxProfileManager({
		readSetting: cfg.readSetting,
		writeSetting: cfg.writeSetting,
	});
	const mcp = new mcpMod.McpManager();
	mcp.setFoxProfileManager(manager);
	try {
		await manager.createProfile("p-lock", "windows", "camoufox", "");
		await manager.launchProfile("p-lock");

		const policy = new spillMod.SpillPolicy({ maxInlineTokens: 80 });
		const tools = lazyMod.createLazyMcpTools({
			workspaceId: ws.id,
			cwd: workspaceDir,
			mcpManager: mcp,
			spillPolicy: policy,
		}) as any[];
		const byName = new Map(tools.map((tool) => [tool.name, tool]));
		const listTool = byName.get("list_mcps");
		const searchTool = byName.get("search_mcp_tools");
		const schemaTool = byName.get("get_mcp_tool_schema");
		const callTool = byName.get("call_mcp");
		assert.ok(listTool && searchTool && schemaTool && callTool);

		const listed = await listTool.execute("m4-list", {});
		assert.equal(listed.details.connections.some((c: any) => c.id === "foxprofile" && c.state === "ready"), true);
		assert.equal(listed.content[0].text.includes("input_schema"), false, "list_mcps must expose no concrete schemas");
		assert.equal(listed.content[0].text.includes("inputSchema"), false);

		const searched = await searchTool.execute("m4-search", {
			connection: "foxprofile",
			query: "navigate",
		});
		assert.equal(searched.details.matches.some((m: any) => m.name === "browser_navigate"), true);
		assert.equal(searched.content[0].text.includes("input_schema"), false);

		const schema = await schemaTool.execute("m4-schema", {
			connection: "foxprofile",
			tool: "browser_navigate",
		});
		assert.equal(schema.details.input_schema.properties.profile.type, "string");
		assert.deepEqual(schema.details.input_schema.required, ["profile", "url"]);

		manager.setTakeoverLock("p-lock", true, "operator reviewing");
		const expected =
			"Human operator holds takeover lock on profile p-lock. Wait for the operator to hand control back.";
		assert.throws(() => manager.assertAgentMayMutateProfile("p-lock"), new RegExp(expected.replace(".", "\\.")));

		const blocked = await callTool.execute("m4-call-blocked", {
			connection: "foxprofile",
			tool: "browser_navigate",
			arguments: { profile: "p-lock", url: "http://example.test/blocked" },
		});
		assert.equal(blocked.isError, true);
		assert.equal(blocked.content[0].text, expected);
		assert.equal(fake.state.actions.some((a) => a.includes("/blocked")), false);

		const readSnapshot = await callTool.execute("m4-call-read", {
			connection: "foxprofile",
			tool: "browser_snapshot",
			arguments: { profile: "p-lock" },
		});
		assert.equal(readSnapshot.isError, undefined);
		assert.match(readSnapshot.content[0].text, /Fake FoxProfile Page/);
		await manager.snapshot("p-lock");

		// The human front-end goes straight through manager proxy methods; it stays usable during takeover.
		await manager.navigate("p-lock", "http://example.test/human-click");
		assert.equal(fake.state.actions.includes("navigate:http://example.test/human-click"), true);

		const stoppedBlocked = await callTool.execute("m4-stop-blocked", {
			connection: "foxprofile",
			tool: "stop_profile",
			arguments: { name: "p-lock" },
		});
		assert.equal(stoppedBlocked.isError, true);
		assert.equal(fake.state.running.has("p-lock"), true);

		const unlocked = manager.setTakeoverLock("p-lock", false);
		assert.equal(unlocked.locked, false);
		const allowed = await callTool.execute("m4-call-allowed", {
			connection: "foxprofile",
			tool: "browser_navigate",
			arguments: { profile: "p-lock", url: "http://example.test/unlocked" },
		});
		assert.equal(allowed.isError, undefined);
		assert.equal(fake.state.actions.includes("navigate:http://example.test/unlocked"), true);

		fake.state.largeSnapshot = true;
		const spilled = await callTool.execute("m4-call-spill", {
			connection: "foxprofile",
			tool: "browser_snapshot",
			arguments: { profile: "p-lock" },
		});
		assert.equal(spilled.isError, undefined);
		assert.equal(spilled.details.spilled, true, "large FoxProfile tool output must pass through SpillPolicy");
		assert.ok(spilled.details.spilledFilePath);
		assert.equal(fs.existsSync(spilled.details.spilledFilePath), true);
		assert.match(spilled.content[0].text, /\(Omitted /);
		assert.equal(spilled.content[0].text.includes("A".repeat(5000)), false);
	} finally {
		await mcp.disconnectAll();
		await manager.shutdown();
		await fake.close();
	}
});

test("Tool ecosystem exclusivity: FoxProfile online hides old browser_* and lazy MCP still has zero concrete schemas; offline restores Playwright fallback", async () => {
	const fake = await startFakeFoxProfile();
	try {
		runtime.foxProfileManager.updateConfig({ url: fake.baseUrl, dir: workspaceDir, autoLaunch: false });
		await runtime.foxProfileManager.probeStatus();
		dbMod.updateWorkspace(ws.id, { foxprofile_name: "p-tools" });

		const created = await runtime.agentFactory.createSession({
			mode: "main",
			workspace: dbMod.getWorkspaceById(ws.id)!,
			sessionId: "ses_m4_online_tools",
			subagentRunId: null,
			sessionManager: SessionManager.inMemory(ws.root_dir),
			emit: () => {},
			roleProfileId: "general",
		});
		try {
			const allTools = created.session.getAllTools().map((tool) => tool.name);
			const activeTools = created.session.getActiveToolNames();
			assert.equal(allTools.some((name) => name.startsWith("browser_")), false, "online FoxProfile must remove every old browser_* tool");
			assert.equal(activeTools.some((name) => name.startsWith("mcp__")), false, "Turn 0 must inject 0 concrete MCP schemas");
			assert.ok(activeTools.includes("list_mcps"));
			assert.ok(activeTools.includes("search_mcp_tools"));
			assert.ok(activeTools.includes("get_mcp_tool_schema"));
			assert.ok(activeTools.includes("call_mcp"));
			assert.ok(activeTools.length <= 24, `active tool table must stay <= 24, got ${activeTools.length}`);

			const onlineToolSearch = created.session.getToolDefinition("tool_search");
			assert.ok(onlineToolSearch);
			const onlineSearchResult = await (onlineToolSearch as any).execute("online-tool-search", {
				query: "browser",
				limit: 25,
			});
			assert.equal(onlineSearchResult.content[0].text.includes("browser_navigate"), false);
			assert.equal(onlineSearchResult.content[0].text.includes("browser_snapshot"), false);
			assert.equal(onlineSearchResult.content[0].text.includes("browser_screenshot"), false);

			const listTool = created.session.getToolDefinition("list_mcps");
			assert.ok(listTool);
			const listed = await (listTool as any).execute("online-list", {});
			assert.equal(listed.details.connections.some((c: any) => c.id === "foxprofile"), true);
			assert.equal(listed.content[0].text.includes("input_schema"), false);

			const hint = runtime.foxProfileManager.getSharedBrowserHint(ws.id);
			assert.match(hint, /^\[shared-browser\] FoxProfile profile="p-tools" is online \(humanTakeover=off\)/);
			assert.match(hint, /list_mcps -> search_mcp_tools\("foxprofile", \.\.\.\)/);
		} finally {
			created.session.dispose();
		}

		// Offline => Playwright BrowserManager returns to the deferred tool pool.
		runtime.foxProfileManager.updateConfig({ url: "http://127.0.0.1:1", dir: workspaceDir, autoLaunch: false });
		const offline = await runtime.agentFactory.createSession({
			mode: "main",
			workspace: dbMod.getWorkspaceById(ws.id)!,
			sessionId: "ses_m4_offline_tools",
			subagentRunId: null,
			sessionManager: SessionManager.inMemory(ws.root_dir),
			emit: () => {},
			roleProfileId: "general",
		});
		try {
			const offlineAll = offline.session.getAllTools().map((tool) => tool.name);
			const offlineActive = offline.session.getActiveToolNames();
			assert.equal(offlineAll.some((name) => name.startsWith("browser_")), false, "old browser tools stay deferred, not direct");
			assert.equal(offlineActive.some((name) => name.startsWith("browser_")), false, "fallback browser tools remain deferred behind tool_search");
			assert.ok(offlineActive.includes("tool_search"));
			assert.ok(offlineActive.includes("tool_invoke"));
			const offlineToolSearch = offline.session.getToolDefinition("tool_search");
			assert.ok(offlineToolSearch);
			const offlineSearchResult = await (offlineToolSearch as any).execute("offline-tool-search", {
				query: "browser",
				limit: 25,
			});
			const searchText = offlineSearchResult.content[0].text as string;
			assert.match(searchText, /browser_navigate \[deferred -> use tool_invoke\]/);
			assert.match(searchText, /browser_snapshot \[deferred -> use tool_invoke\]/);
			assert.match(searchText, /browser_screenshot \[deferred -> use tool_invoke\]/);
		} finally {
			offline.session.dispose();
		}
	} finally {
		dbMod.updateWorkspace(ws.id, { foxprofile_name: null });
		await runtime.foxProfileManager.shutdown();
		await fake.close();
	}
});

test("/api/foxprofile/* routes enforce token, mask secrets, bind workspaces, broadcast takeover, and aggregate live state", async () => {
	const fake = await startFakeFoxProfile();
	const token = getLocalAuthToken();
	const baseHeaders = { Host: "127.0.0.1:4100", "X-SecDeck-Token": token, "Content-Type": "application/json" };
	const received: Array<Record<string, unknown>> = [];
	const unsubscribe = runtime.eventBus.subscribeWorkspace(ws.id, (event) => received.push(event));
	setSecurityTokenEnforcement(true);
	try {
		const unauth = await app.request("/api/foxprofile/status", {
			headers: { Host: "127.0.0.1:4100" },
		});
		assert.equal(unauth.status, 403);
		assert.equal(((await unauth.json()) as { code?: string }).code, "AUTH_TOKEN_REQUIRED");

		const secret = "route-secret-token-should-never-echo";
		const saveRes = await app.request("/api/foxprofile/config", {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ url: fake.baseUrl, dir: workspaceDir, token: secret, autoLaunch: false }),
		});
		assert.equal(saveRes.status, 200);
		const saveText = await saveRes.text();
		assert.equal(saveText.includes(secret), false, "config response must not echo plaintext token");
		const saved = JSON.parse(saveText) as { config: { hasToken: boolean; tokenMasked: string } };
		assert.equal(saved.config.hasToken, true);
		assert.equal(saved.config.tokenMasked, "••••••••");

		const statusRes = await app.request("/api/foxprofile/status", { headers: baseHeaders });
		assert.equal(statusRes.status, 200);
		const statusText = await statusRes.text();
		assert.equal(statusText.includes(secret), false);
		const status = JSON.parse(statusText) as {
			reachable: boolean;
			managedBySecDeck: boolean;
			runningProfiles: string[];
			hasToken: boolean;
		};
		assert.equal(status.reachable, true);
		assert.equal(status.managedBySecDeck, false);
		assert.deepEqual(status.runningProfiles, []);
		assert.equal(status.hasToken, true);

		const createRes = await app.request("/api/foxprofile/profiles", {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ name: "p-route", engine: "camoufox", os_type: "windows" }),
		});
		assert.equal(createRes.status, 201);
		const launchRes = await app.request("/api/foxprofile/profiles/p-route/launch", {
			method: "POST",
			headers: baseHeaders,
		});
		assert.equal(launchRes.status, 200);

		const bindRes = await app.request(`/api/workspaces/${ws.id}/foxprofile/bind`, {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ profileName: "p-route" }),
		});
		assert.equal(bindRes.status, 200);
		assert.equal(dbMod.getWorkspaceById(ws.id)?.foxprofile_name, "p-route");

		const navRes = await app.request("/api/foxprofile/profiles/p-route/page/navigate", {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ url: "http://example.test/route-page" }),
		});
		assert.equal(navRes.status, 200);
		const clickRes = await app.request("/api/foxprofile/profiles/p-route/page/click-at", {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ x: 123.5, y: 67.25 }),
		});
		assert.equal(clickRes.status, 200);
		assert.equal(fake.state.actions.includes("click_at:123.5,67.25"), true);
		const keyRes = await app.request("/api/foxprofile/profiles/p-route/page/keyboard", {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ text: "hello" }),
		});
		assert.equal(keyRes.status, 200);
		const pressRes = await app.request("/api/foxprofile/profiles/p-route/page/press", {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ key: "Enter" }),
		});
		assert.equal(pressRes.status, 200);
		assert.equal(fake.state.actions.includes("keyboard:hello"), true);
		assert.equal(fake.state.actions.includes("press:Enter"), true);

		const takeoverRes = await app.request("/api/foxprofile/profiles/p-route/takeover", {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ locked: true, reason: "operator-check" }),
		});
		assert.equal(takeoverRes.status, 200);
		const takeoverBody = (await takeoverRes.json()) as { humanTakeoverLock: { locked: boolean; reason: string } };
		assert.equal(takeoverBody.humanTakeoverLock.locked, true);
		assert.equal(takeoverBody.humanTakeoverLock.reason, "operator-check");
		assert.equal(
			received.some((ev) => ev.type === "foxprofile_takeover" && (ev.humanTakeoverLock as any)?.locked === true),
			true,
			"takeover must broadcast through WorkspaceEventBus",
		);

		const stateRes = await app.request("/api/foxprofile/profiles/p-route/state?withScreenshot=1", {
			headers: baseHeaders,
		});
		assert.equal(stateRes.status, 200);
		const state = (await stateRes.json()) as {
			running: boolean;
			url: string;
			title: string;
			tabs: Array<{ title: string }>;
			screenshotBase64: string;
			viewport: { width: number; height: number };
			humanTakeoverLock: { locked: boolean };
		};
		assert.equal(state.running, true);
		assert.equal(state.url, "http://example.test/route-page");
		assert.equal(state.title, "Fake FoxProfile Page");
		assert.ok(state.tabs.length >= 1);
		assert.ok(state.screenshotBase64.length > 20);
		assert.deepEqual(state.viewport, { width: 1280, height: 800 });
		assert.equal(state.humanTakeoverLock.locked, true);

		const unlockRes = await app.request("/api/foxprofile/profiles/p-route/takeover", {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ locked: false }),
		});
		assert.equal(unlockRes.status, 200);
		assert.equal(((await unlockRes.json()) as { humanTakeoverLock: { locked: boolean } }).humanTakeoverLock.locked, false);

		const unbindRes = await app.request(`/api/workspaces/${ws.id}/foxprofile/bind`, {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ profileName: null }),
		});
		assert.equal(unbindRes.status, 200);
		assert.equal(dbMod.getWorkspaceById(ws.id)?.foxprofile_name, null);
	} finally {
		unsubscribe();
		setSecurityTokenEnforcement(false);
		await app.request(`/api/workspaces/${ws.id}/foxprofile/bind`, {
			method: "POST",
			headers: baseHeaders,
			body: JSON.stringify({ profileName: null }),
		}).catch(() => {});
		await runtime.foxProfileManager.shutdown();
		await fake.close();
	}
});
