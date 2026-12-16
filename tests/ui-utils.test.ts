import assert from "node:assert/strict";
import test from "node:test";
import { detectCodeLanguage, enhanceMarkdownCodeBlocks } from "../client/src/utils/syntaxHighlight.js";
import { extractExitCode } from "../client/src/components/chat/tool-views/AtomicToolCard.js";

test("detectCodeLanguage: auto-detects shell, JSON, C formulas, x86 ASM, HTTP, Python", () => {
	assert.equal(detectCodeLanguage("$ ./vault_check.exe VLT-S3C-D3CK-2026-OK\nUNLOCKED: valid license key verified!"), "bash");
	assert.equal(detectCodeLanguage('{"status": 200, "orderId": "ORD-1001"}'), "json");
	assert.equal(detectCodeLanguage("key_body[i] = ror8(EXPECTED_CIPHER[i], 3) ^ derive_round_mask(i);"), "c");
	assert.equal(detectCodeLanguage("0x401230: mov eax, [rbp-0x10]\n0x401233: xor eax, edx"), "x86asm");
	assert.equal(detectCodeLanguage("GET /api/orders/ORD-1002 HTTP/1.1\nHost: 127.0.0.1:18890"), "http");
	assert.equal(detectCodeLanguage("def solve(buf):\n    return bytes(b ^ 0x5a for b in buf)"), "python");
});

test("enhanceMarkdownCodeBlocks: auto-highlights bare fences, wraps tables, and emits severity pills", () => {
	const input =
		"<pre><code>$ ./vault_check.exe TEST\nREJECT: invalid key</code></pre>" +
		"<table><thead><tr><th>严重度</th><th>漏洞</th></tr></thead>" +
		"<tbody><tr><td><strong>Critical</strong></td><td>IDOR</td></tr><tr><td>High</td><td>JWT Weak Secret</td></tr></tbody></table>";
	const html = enhanceMarkdownCodeBlocks(input);
	assert.ok(html.includes("language-bash"), "bare shell fence should auto-detect as bash");
	assert.ok(!html.includes(">TEXT<"), "auto-detected block should not display TEXT");
	assert.ok(html.includes('<div class="md-table-wrap"><table>'), "tables should be wrapped in .md-table-wrap");
	assert.ok(html.includes("sev-pill sev-critical"), "Critical cell should render .sev-pill.sev-critical");
	assert.ok(html.includes("sev-pill sev-high"), "High cell should render .sev-pill.sev-high");
});

test("extractExitCode: never mistakes HTTP JSON status: 200 for shell exit code", () => {
	const okHttpTool = {
		toolCallId: "t1",
		toolName: "bash",
		status: "done" as const,
		args: { command: "curl -s http://127.0.0.1:18890/api/orders" },
		resultText: 'HTTP/1.1 200 OK\n{"status": 200, "ok": true}\nstatus: 404',
		startedAt: 1,
		finishedAt: 2,
	};
	assert.equal(extractExitCode(okHttpTool), null);

	const realFailTool = {
		...okHttpTool,
		toolCallId: "t2",
		resultText: "permission denied\nExit code: 1\n",
	};
	assert.equal(extractExitCode(realFailTool), 1);

	const realZeroTool = {
		...okHttpTool,
		toolCallId: "t3",
		resultText: "done\nexit code: 0",
	};
	assert.equal(extractExitCode(realZeroTool), 0);
});
