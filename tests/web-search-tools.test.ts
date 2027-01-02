import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-websearch-test-"));
// Isolate SQLite + agent state strictly inside a temp dir (legacy SEC*_DATA_DIR names are not read by config.ts).
process.env.WORKBENCH_DATA_DIR = path.join(tempRoot, "data");
process.env.PI_CODING_AGENT_DIR = path.join(tempRoot, "pi-agent");
fs.mkdirSync(process.env.WORKBENCH_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
process.env.SECDECK_DATA_DIR = tempRoot;
process.env.SEC_DATA_DIR = tempRoot;

const providerMod = await import("../server/provider-manager.js");
const turnCtxMod = await import("../server/runtime/turn-context.js");
const opsMod = await import("../server/ops-graph.js");
const webMod = await import("../server/web-search-tools.js");
const browserMod = await import("../server/browser-manager.js");

test("finalReportEnabled defaults to false and toggles <final_report_mode> immediately in ephemeral turn context", () => {
	const initial = providerMod.getUserPreferences();
	assert.equal(initial.finalReportEnabled, false);
	const opsGraph = new opsMod.OpsGraphManager();

	const offCtx = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: "ws_final_report_test",
		includeBlackboard: false,
		opsGraph,
	});
	assert.match(offCtx, /<final_report_mode status="disabled">/);
	assert.equal(offCtx.includes("<web_search"), false);

	const onPrefs = providerMod.updateUserPreferences({ finalReportEnabled: true });
	assert.equal(onPrefs.finalReportEnabled, true);
	assert.equal(providerMod.getUserPreferences().finalReportEnabled, true);

	const onCtx = turnCtxMod.buildEphemeralTurnContext({
		workspaceId: "ws_final_report_test",
		includeBlackboard: false,
		opsGraph,
	});
	assert.match(onCtx, /<final_report_mode status="enabled">/);

	// Reset cleanly to default (false)
	const resetPrefs = providerMod.updateUserPreferences({ finalReportEnabled: false });
	assert.equal(resetPrefs.finalReportEnabled, false);
});

test("validatePublicFetchUrl blocks localhost, private IPs, cloud metadata, and non-http protocols", async () => {
	const blocked = [
		"http://127.0.0.1:4100/api/health",
		"http://localhost:8080/admin",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.1/secret",
		"http://192.168.1.1/",
		"http://172.16.0.5/",
		"http://[::1]:4100/",
		"http://metadata.google.internal/computeMetadata/v1/",
		"file:///etc/passwd",
		"javascript:alert(1)",
	];
	for (const url of blocked) {
		const res = await webMod.validatePublicFetchUrl(url);
		assert.equal(res.ok, false, `expected blocked: ${url}`);
	}

	assert.equal(webMod.isPrivateOrReservedIp("8.8.8.8"), false);
	assert.equal(webMod.isPrivateOrReservedIp("127.0.0.1"), true);
	assert.equal(webMod.isPrivateOrReservedIp("169.254.169.254"), true);
});

test("parseBaiduSearchHtml extracts clean real mu URLs and strips script/JSON fragments", () => {
	const html = `
		<div class="result c-container" mu="https://rpyc.readthedocs.io/en/latest/docs/security.html">
			<h3><a href="http://www.baidu.com/link?url=abc">Security &mdash; <em>RPyC</em></a></h3>
			<script>var bad = {"clamp":2};</script>
			<span class="content-right_8Zs40">CVE-2019-16328 is fixed in 4.1.2 &amp; later."}]</span>
		</div>
	`;
	const items = webMod.parseBaiduSearchHtml(html, 5);
	assert.equal(items.length, 1);
	assert.equal(items[0].url, "https://rpyc.readthedocs.io/en/latest/docs/security.html");
	assert.match(items[0].title, /Security.*RPyC/);
	assert.match(items[0].snippet, /CVE-2019-16328 is fixed in 4\.1\.2 & later\./);
	assert.equal(items[0].snippet.includes("clamp"), false);
});

test("htmlToReadableText strips scripts/styles and preserves headings and code", () => {
	const out = webMod.htmlToReadableText(
		"<html><head><style>body{color:red}</style><script>evil()</script></head><body><h1>Title</h1><p>Hello &amp; world</p><pre><code>x = 1</code></pre></body></html>",
	);
	assert.match(out, /# Title/);
	assert.match(out, /Hello & world/);
	assert.match(out, /x = 1/);
	assert.equal(out.includes("evil"), false);
});

test("BrowserManager exposes browser_screenshot alongside the 7 core browser tools", () => {
	const bm = new browserMod.BrowserManager();
	const names = bm.createBrowserTools("ws_test", "main").map((t) => t.name);
	assert.ok(names.includes("browser_navigate"));
	assert.ok(names.includes("browser_snapshot"));
	assert.ok(names.includes("browser_screenshot"));
	assert.ok(names.includes("browser_network"));
	assert.ok(names.includes("browser_get_cookies"));
});
