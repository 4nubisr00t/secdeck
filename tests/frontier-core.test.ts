import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { renderMarkdownSafe, sanitizeMarkdownUrl } from "../client/src/utils/markdownSafe.ts";
import { stripOrphanToolResults } from "../hanako/core/provider-compat/tool-pairing.ts";
import { createLimiter } from "../hanako/lib/workflow/concurrency.ts";
import { WorkflowJournal } from "../hanako/lib/workflow/journal.ts";

test("markdownSafe: blocks javascript:, data:, vbscript:, and protocol-relative URLs", () => {
	assert.equal(sanitizeMarkdownUrl("javascript:alert(1)"), null);
	assert.equal(sanitizeMarkdownUrl("  JaVaScRiPt:fetch('/api/providers')"), null);
	assert.equal(sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>"), null);
	assert.equal(sanitizeMarkdownUrl("vbscript:msgbox(1)"), null);
	assert.equal(sanitizeMarkdownUrl("//evil.example/payload.js"), null);

	assert.equal(sanitizeMarkdownUrl("https://example.com/poc?a=1"), "https://example.com/poc?a=1");
	assert.equal(sanitizeMarkdownUrl("http://127.0.0.1:8080/admin"), "http://127.0.0.1:8080/admin");
	assert.equal(sanitizeMarkdownUrl("/relative/path"), "/relative/path");
	assert.equal(sanitizeMarkdownUrl("#section-1"), "#section-1");
});

test("markdownSafe: renders safe external links with noopener and blocks XSS payload links", () => {
	const xssHtml = renderMarkdownSafe("[Click PoC](javascript:alert(1)) <script>alert(2)</script>");
	assert.ok(!xssHtml.includes("javascript:"), "must strip javascript: href");
	assert.ok(!xssHtml.includes("<script>"), "must escape raw script tags");
	assert.ok(xssHtml.includes("md-blocked-link"), "must render blocked link marker");

	const okHtml = renderMarkdownSafe("> Important quote\n\n[Docs](https://example.com/docs)");
	assert.ok(okHtml.includes("<blockquote>"), "must preserve markdown blockquotes");
	assert.ok(okHtml.includes('rel="noopener noreferrer"'), "external links must set noopener noreferrer");
});

test("provider-compat: stripOrphanToolResults removes orphan tool messages while preserving paired calls", () => {
	const messages = [
		{ role: "user", content: "scan target" },
		{ role: "tool", tool_call_id: "orphan_1", content: "stale" },
		{
			role: "assistant",
			content: "",
			tool_calls: [{ id: "call_1", type: "function", function: { name: "http_inspect", arguments: "{}" } }],
		},
		{ role: "tool", tool_call_id: "call_1", content: "200 OK" },
		{ role: "tool", tool_call_id: "orphan_2", content: "broken" },
	];
	const cleaned = stripOrphanToolResults(messages) as Array<{ role: string; tool_call_id?: string }>;
	assert.equal(cleaned.length, 3);
	assert.equal(cleaned[2].tool_call_id, "call_1");
});

test("workflow journal: persists entries and replays matching cacheKey until first mismatch", () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-wf-test-"));
	const journalFile = path.join(tmpDir, "run_1.jsonl");
	try {
		const writer = new WorkflowJournal(journalFile);
		const k1 = WorkflowJournal.computeKey("step1 prompt", { stepId: "recon", role: "web-audit" });
		const k2 = WorkflowJournal.computeKey("step2 prompt", { stepId: "verify", role: "verifier" });
		writer.record(1, k1, "recon-output", "ok", { attempts: 1 });
		writer.record(2, k2, "verify-output", "ok", { attempts: 1 });

		const reader = WorkflowJournal.load(journalFile);
		const hit1 = reader.tryReplay(1, k1);
		assert.deepEqual(hit1, { hit: true, result: "recon-output" });

		// Mismatched key invalidates step 2 and beyond
		const miss2 = reader.tryReplay(2, "different-key");
		assert.equal(miss2, null);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("workflow concurrency limiter: enforces maxConcurrent ceiling", async () => {
	const limiter = createLimiter({ maxConcurrent: 2, maxTotal: 10 });
	let active = 0;
	let peak = 0;

	await Promise.all(
		[1, 2, 3, 4, 5].map((i) =>
			limiter.run(async () => {
				active += 1;
				peak = Math.max(peak, active);
				await new Promise((r) => setTimeout(r, 25));
				active -= 1;
				return i;
			}),
		),
	);
	assert.equal(peak, 2);
});

test("docker scope firewall: generates real iptables egress rules blocking metadata IP and enforcing strict DROP", async () => {
	const { generateDockerScopeFirewallScript } = await import("../server/scope-firewall.ts");
	const script = generateDockerScopeFirewallScript({
		enabled: true,
		strictMode: true,
		allowedIPs: ["10.10.0.0/16", "127.0.0.1"],
		allowedDomains: ["target.lab"],
		blockedTargets: ["169.254.169.254"],
	});
	assert.ok(script.includes("iptables -A OUTPUT -d 169.254.169.254 -j REJECT"));
	assert.ok(script.includes("iptables -A OUTPUT -d 10.10.0.0/16 -j ACCEPT"));
	assert.ok(script.includes("getent ahostsv4 'target.lab'"));
	assert.ok(script.includes("iptables -P OUTPUT DROP"));
});
