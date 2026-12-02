import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKBENCH_ROOT = path.resolve(__dirname, "..");
const HANAKO_SRC = process.env.HANAKO_SRC_DIR || path.resolve(WORKBENCH_ROOT, "..", "openhanako");
const HANAKO_DST = path.join(WORKBENCH_ROOT, "hanako");

const MODULES = [
	"shared/errors.ts",
	"shared/log-redactor.ts",
	"shared/error-bus.ts",
	"shared/safe-fs.ts",
	"shared/link-aware-fs.ts",
	"shared/network-proxy.ts",
	"core/session-operation-lock.ts",
	"core/mcp/clients/jsonrpc.ts",
	"core/mcp/clients/stdio-client.ts",
	"core/mcp/clients/protocol-version.ts",
	"core/mcp/clients/http-client.ts",
	"server/session-stream-store.ts",
	"lib/pii-guard.ts",
	"lib/secret-fingerprint.ts",
	"lib/checkpoint-store.ts",
	"lib/deferred-result-store.ts",
	"lib/deferred-result-payload.ts",
	"lib/deferred-result-notification.ts",
	"lib/deferred-result-coordinator.ts",
	"lib/memory/pinned-memory-store.ts",
	"lib/sandbox/win32-bash-guard.ts",
	"lib/sandbox/win32-policy.ts",
	"lib/shell/execution-cwd.ts",
	"lib/net/outbound-proxy.ts",
	"lib/workflow/journal.ts",
	"lib/workflow/concurrency.ts",
	"lib/workflow/run-limits.ts",
	"lib/workflow/structured-output.ts",
	"lib/terminal/terminal-session-manager.ts",
	"lib/skills/skill-metadata.ts",
	"lib/skill-bundles/store.ts",
	"lib/tool-protocol-sanitizer.ts",
	"lib/pi-sdk/stream-guard.ts",
	"core/provider-compat/tool-pairing.ts",
];

function transformSource(relPath, content) {
	// Rewrite relative .ts specifiers to .js for NodeNext compilation
	let out = content.replace(/(["'])(\.\.?\/[^"']+?)\.ts\1/g, "$1$2.js$1");

	// TerminalSessionManager receives an injected node-pty backend from server/terminal-manager.ts
	if (relPath === "lib/terminal/terminal-session-manager.ts") {
		out = out.replace(
			/const mod = await import\((["'])\.\/node-pty-backend\.js\1\);\s*return mod\.createAsyncNodePtyBackend\(\);/,
			'throw new Error("Supply createBackend when instantiating TerminalSessionManager");',
		);
	}

	if (relPath === "lib/skills/skill-metadata.ts") {
		out = out
			.replace('import yaml from "js-yaml";', 'import * as yaml from "js-yaml";')
			.replace("const parsed = yaml.load(match[1]);", "const parsed = yaml.load(match[1]) as Record<string, any>;");
	}

	if (relPath === "lib/pi-sdk/stream-guard.ts") {
		out = out.replace(/@earendil-works\/pi-ai/g, "@mariozechner/pi-ai");
	}

	return out;
}

if (!fs.existsSync(HANAKO_SRC)) {
	console.error(`[sync-hanako] source directory not found: ${HANAKO_SRC}`);
	process.exit(1);
}

let copied = 0;
for (const rel of MODULES) {
	const srcFile = path.join(HANAKO_SRC, rel);
	const dstFile = path.join(HANAKO_DST, rel);
	if (!fs.existsSync(srcFile)) {
		console.error(`[sync-hanako] missing upstream file: ${srcFile}`);
		process.exit(1);
	}
	fs.mkdirSync(path.dirname(dstFile), { recursive: true });
	const raw = fs.readFileSync(srcFile, "utf8");
	const transformed = transformSource(rel, raw);
	fs.writeFileSync(dstFile, transformed, "utf8");
	copied++;
}

console.log(`[sync-hanako] synced ${copied} modules from ${HANAKO_SRC} -> ${HANAKO_DST}`);
