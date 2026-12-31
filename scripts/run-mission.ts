#!/usr/bin/env node
/**
 * Headless real-model mission runner for Milestone 2 kernel regression.
 *
 * Uses the same SessionRuntimeManager + agent-tree + ops-graph + SQLite config as the app.
 * Example:
 *   npx tsx scripts/run-mission.ts --workspace .\tmp\clues --prompt "..." \
 *     --provider opencode-go --model deepseek-v4.1-flash --patrol
 */
import * as fs from "node:fs";
import * as path from "node:path";

interface Args {
	workspace?: string;
	prompt?: string;
	promptFile?: string;
	provider?: string;
	model?: string;
	patrol: boolean;
	thinking: string;
	timeoutMs: number;
}

function parseArgs(argv: string[]): Args {
	const out: Args = { patrol: false, thinking: "medium", timeoutMs: 240_000 };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		const next = () => argv[++i] ?? "";
		if (arg === "--workspace") out.workspace = next();
		else if (arg === "--prompt") out.prompt = next();
		else if (arg === "--prompt-file") out.promptFile = next();
		else if (arg === "--provider") out.provider = next();
		else if (arg === "--model") out.model = next();
		else if (arg === "--patrol") out.patrol = true;
		else if (arg === "--thinking") out.thinking = next();
		else if (arg === "--timeout") out.timeoutMs = Math.max(10_000, Number(next()) * 1000 || out.timeoutMs);
	}
	return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.prompt && args.promptFile) {
	args.prompt = fs.readFileSync(path.resolve(args.promptFile), "utf8");
}
if (!args.workspace || !args.prompt?.trim()) {
	console.error("Usage: npx tsx scripts/run-mission.ts --workspace <dir> --prompt \"<text>\" [--provider id] [--model id] [--patrol] [--thinking medium] [--timeout seconds]");
	process.exit(2);
}

const config = await import("../server/config.js");
const db = await import("../server/db.js");
const wsMod = await import("../server/workspace-manager.js");
const { SessionRuntimeManager } = await import("../server/session-runtime.js");

const log = (line: string) => {
	process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const rootDir = path.resolve(args.workspace);
fs.mkdirSync(rootDir, { recursive: true });
let ws = db.listWorkspaces().find((w: { root_dir: string }) => path.resolve(w.root_dir) === rootDir);
if (!ws) {
	ws = wsMod.createWorkspace({
		name: `mission-${path.basename(rootDir)}-${Date.now().toString(36).slice(-4)}`,
		root_dir: rootDir,
		approval_mode: "auto",
		default_provider: args.provider ?? null,
		default_model: args.model ?? null,
	});
	log(`[mission] created workspace ${ws.id} root=${ws.root_dir} db=${config.DB_PATH}`);
} else {
	log(`[mission] using workspace ${ws.id} root=${ws.root_dir} db=${config.DB_PATH}`);
}

const runtime = new SessionRuntimeManager();
const session = runtime.createSessionRecord(ws, `Mission ${new Date().toISOString().slice(0, 19)}`, "worker");
db.updateSession(session.id, {
	...(args.provider ? { provider: args.provider } : {}),
	...(args.model ? { model: args.model } : {}),
	thinking_level: args.thinking,
	...(args.patrol ? { autonomous_patrol: 1, patrol_interval_ms: 180_000 } : {}),
});
if (args.patrol) runtime.warBoard.configurePatrolSession(session.id, true, 180_000);
const effectiveProvider = args.provider || ws.default_provider || "(default)";
const effectiveModel = args.model || ws.default_model || "(default)";
log(`[mission] session=${session.id} provider=${effectiveProvider} model=${effectiveModel} patrol=${args.patrol ? "on" : "off"}`);

const seenEvents = new Map<string, number>();
const logEvent = (line: string) => {
	if (line) log(line);
};
const unsubBus = runtime.eventBus.subscribeWorkspace(ws.id, (ev: any) => {
	const type = String(ev?.type || "");
	seenEvents.set(type, (seenEvents.get(type) ?? 0) + 1);
	if (type === "tree_node_event") {
		logEvent(`[tree] ${ev.action} mode=${ev.mode} run=${ev.runId} parent=${ev.parentRunId ?? "root"} depth=${ev.depth} dir=${ev.workingDir} role=${ev.role} model=${ev.model ?? "-"}`);
	} else if (type === "board_fact_committed") {
		const factPath = path.join(ws.root_dir, ".secdeck", "board", "facts", `${ev.nodeId}.md`);
		logEvent(`[board] fact kind=${ev.kind} closure=${ev.closureState}${ev.flagStatus ? ` flag=${ev.flagStatus}` : ""} node=${ev.nodeId} file=${factPath} exists=${fs.existsSync(factPath)}`);
	} else if (type === "ops_graph_delta") {
		const nodes = ev.patch?.upsertNodes?.length ?? 0;
		logEvent(`[canvas] delta nodes=${nodes} rev=${ev.boardRev ?? "?"}`);
	} else if (type === "war_board_wake") {
		logEvent(`[war-board] wake reason=${ev.reason} lines=${String(ev.board || "").split("\n").length} meta=${JSON.stringify(ev.meta || {})}`);
	} else if (type === "subagent_event" && ev.action === "completed") {
		logEvent(`[agent] completed run=${ev.run?.id} role=${ev.run?.role} status=${ev.run?.status}`);
	} else if (type === "subagent_event" && ev.action === "started") {
		logEvent(`[agent] started run=${ev.run?.id} role=${ev.run?.role} mode=${ev.run?.spawn_mode} dir=${ev.run?.working_dir || "-"}`);
	}
});

const unsubSession = await runtime.subscribe(session.id, (ev: any) => {
	if (ev?.type === "approval_request" && ev.approval?.approvalId) {
		runtime.approvalGateway.resolveApproval(ev.approval.approvalId, true, { rememberForSession: true });
		logEvent(`[approval] headless auto-approved ${ev.approval.toolName || "tool"}`);
	}
	if (ev?.type === "tool_execution_start" && ["subagent_spawn", "subagent_fork", "send_message", "peek_agent", "board_commit_fact", "list_agents", "load_skill", "kb_search", "kb_show", "kb_add", "tool_search", "tool_invoke", "list_mcps", "search_mcp_tools", "get_mcp_tool_schema", "call_mcp", "bash"].includes(ev.toolName)) {
		logEvent(`[root-tool] ${ev.toolName} ${JSON.stringify(ev.args ?? {}).slice(0, 220)}`);
	}
	if (ev?.type === "tool_execution_end") {
		const details = ev.result?.details || {};
		if (details.spilled || details.spillFilePath || details.spilledFilePath) {
			logEvent(`[spill] tool=${ev.toolName} file=${details.spilledFilePath || details.spillFilePath || "?"} omittedBytes=${details.omittedBytes ?? "?"} originalTokens=${details.originalTokens ?? "?"}`);
		}
		if (["tool_invoke", "kb_add", "kb_search", "kb_show", "load_skill", "call_mcp", "get_mcp_tool_schema", "search_mcp_tools", "list_mcps", "bash"].includes(ev.toolName)) {
			const text = Array.isArray(ev.result?.content)
				? ev.result.content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("\n")
				: "";
			logEvent(`[root-result] tool=${ev.toolName} isError=${Boolean(ev.isError)} text=${text.replace(/\s+/g, " ").slice(0, 260)}`);
		}
	}
});
try {
	const activeToolNames = runtime.getActiveToolNames(session.id);
	const mcpSchemaTools = activeToolNames.filter((n) => n.startsWith("mcp__"));
	const lazyMcpTools = activeToolNames.filter((n) => ["list_mcps", "search_mcp_tools", "get_mcp_tool_schema", "call_mcp"].includes(n));
	const skillCatalog = runtime.skillRegistry.buildCoreSkillCatalog(ws.id);
	const skillCatalogCount = skillCatalog.split("\n").filter((line: string) => line.startsWith("- ")).length;
	log(`[turn0] activeTools=${activeToolNames.length} tools=${activeToolNames.join(",")} mcpSchemaTools=${mcpSchemaTools.length} lazyMcpTools=${lazyMcpTools.length} skillCatalogCount=${skillCatalogCount}`);
} catch (err) {
	log(`[turn0] tool summary failed: ${err instanceof Error ? err.message : String(err)}`);
}

let exitCode = 0;
try {
	await runtime.sendPrompt(session.id, args.prompt!);
	log("[mission] root prompt settled; waiting for tree/board activity to drain");
	const deadline = Date.now() + args.timeoutMs;
	let idleSince = 0;
	while (Date.now() < deadline) {
		const usage = runtime.getAggregatedUsage(session.id);
		const idle = runtime.isRootIdle(session.id) && usage.runningCount === 0;
		if (idle) {
			if (!idleSince) idleSince = Date.now();
			if (Date.now() - idleSince >= 2_000) break;
		} else {
			idleSince = 0;
		}
		await sleep(400);
	}
	const finalUsage = runtime.getAggregatedUsage(session.id);
	const history = await runtime.getHistory(session.id);
	const messages = Array.isArray(history.messages) ? history.messages : [];
	let lastAssistant = "";
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const m = messages[i] as { role?: string; content?: unknown };
		if (m.role !== "assistant") continue;
		const content = m.content;
		lastAssistant =
			typeof content === "string"
				? content
				: Array.isArray(content)
					? content
							.filter((c: any) => c?.type === "text" && typeof c.text === "string")
							.map((c: any) => c.text)
							.join("\n")
					: "";
		if (lastAssistant.trim()) break;
	}
	log(`[usage] parent+children input=${finalUsage.inputTokens} output=${finalUsage.outputTokens} cacheRead=${finalUsage.cacheReadTokens} cacheWrite=${finalUsage.cacheWriteTokens} total=${finalUsage.totalTokens} cost=$${finalUsage.costUsd.toFixed(6)} runs=${finalUsage.runCount}`);
	log(`[events] ${Array.from(seenEvents.entries()).map(([k, v]) => `${k}=${v}`).join(" ")}`);
	log(`[final] ${lastAssistant.replace(/\s+/g, " ").trim().slice(0, 1400) || "(empty assistant response)"}`);
} catch (err) {
	exitCode = 1;
	log(`[error] ${err instanceof Error ? err.message : String(err)}`);
} finally {
	unsubBus();
	unsubSession();
	await runtime.shutdown().catch(() => {});
	db.closeDatabase();
}
process.exit(exitCode);
