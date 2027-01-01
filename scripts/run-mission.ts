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
	maxDepth?: number;
	maxConcurrency?: number;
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
		else if (arg === "--max-depth") {
			const raw = Number(next());
			if (Number.isFinite(raw)) out.maxDepth = raw;
		}
		else if (arg === "--max-concurrency") {
			const raw = Number(next());
			if (Number.isFinite(raw)) out.maxConcurrency = raw;
		}
	}
	return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.prompt && args.promptFile) {
	args.prompt = fs.readFileSync(path.resolve(args.promptFile), "utf8");
}
if (!args.workspace || !args.prompt?.trim()) {
	console.error("Usage: npx tsx scripts/run-mission.ts --workspace <dir> --prompt \"<text>\" [--provider id] [--model id] [--patrol] [--thinking medium] [--timeout seconds] [--max-depth N] [--max-concurrency N] (0 = unlimited)");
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
	...(args.maxDepth !== undefined ? { tree_max_depth: args.maxDepth } : {}),
	...(args.maxConcurrency !== undefined ? { tree_max_concurrency: args.maxConcurrency } : {}),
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
	} else if (type === "subagent_event" && ev.action === "waiting_children") {
		logEvent(`[agent] waiting_children run=${ev.run?.id} role=${ev.run?.role} scope=${ev.run?.board_scope_id ?? "-"}`);
	} else if (type === "subagent_event" && (ev.action === "failed" || ev.action === "aborted" || ev.action === "interrupted")) {
		logEvent(`[agent] ${ev.action} run=${ev.run?.id} role=${ev.run?.role} error=${String(ev.run?.error || "").slice(0, 160)}`);
	} else if (type === "subagent_event" && ev.action === "started") {
		logEvent(`[agent] started run=${ev.run?.id} role=${ev.run?.role} mode=${ev.run?.spawn_mode} dir=${ev.run?.working_dir || "-"}`);
	} else if (type === "branch_event" && (ev.action === "continued" || ev.action === "waiting_children")) {
		logEvent(`[branch] action=${ev.action} run=${ev.runId} node=${ev.nodeId}`);
	}
});

const unsubSession = await runtime.subscribe(session.id, (ev: any) => {
	if (ev?.type === "subagent_event" && ev.action) {
		logEvent(`[session-agent] action=${ev.action} run=${ev.run?.id} status=${ev.run?.status} scope=${ev.run?.board_scope_id ?? "-"}`);
	}
	if (ev?.type === "deferred_task_event" && ev.task) {
		logEvent(`[deferred] task=${ev.task.id} status=${ev.task.status}`);
	}
	if (ev?.type === "approval_request" && ev.approval?.approvalId) {
		runtime.approvalGateway.resolveApproval(ev.approval.approvalId, true, { rememberForSession: true });
		logEvent(`[approval] headless auto-approved ${ev.approval.toolName || "tool"}`);
	}
	if (ev?.type === "tool_execution_start" && ["todo_write", "read", "write", "edit", "bash", "subagent_spawn", "subagent_fork", "send_message", "peek_agent", "board_commit_fact", "board_recall", "board_doc", "list_agents", "load_skill", "kb_search", "kb_show", "kb_add", "tool_search", "tool_invoke", "list_mcps", "search_mcp_tools", "get_mcp_tool_schema", "call_mcp"].includes(ev.toolName)) {
		logEvent(`[root-tool] ${ev.toolName} ${JSON.stringify(ev.args ?? {}).slice(0, 220)}`);
	}
	if (ev?.type === "tool_execution_end") {
		const details = ev.result?.details || {};
		if (details.spilled || details.spillFilePath || details.spilledFilePath) {
			logEvent(`[spill] tool=${ev.toolName} file=${details.spilledFilePath || details.spillFilePath || "?"} omittedBytes=${details.omittedBytes ?? "?"} originalTokens=${details.originalTokens ?? "?"}`);
		}
		if (["todo_write", "tool_invoke", "kb_add", "kb_search", "kb_show", "load_skill", "call_mcp", "get_mcp_tool_schema", "search_mcp_tools", "list_mcps", "bash"].includes(ev.toolName)) {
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
	await printAudit();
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

async function printAudit(): Promise<void> {
	try {
		const runs = db.listSubagentRunsBySession(session.id).sort((a: any, b: any) => a.started_at - b.started_at);
		for (const r of runs) {
			const summary = String(r.summary || "");
			log(
				`[audit-run] id=${r.id} parent=${r.parent_run_id ?? "root"} depth=${r.depth} mode=${r.spawn_mode} scope=${r.board_scope_id ?? "-"} status=${r.status} summaryLen=${summary.length} thinkingLeak=${summary.includes("[thinking]")}`,
			);
		}
		const nodes = db.listOpsNodesByWorkspace(ws.id);
		const scopes = nodes.filter((n: any) => n.node_type === "scope");
		log(`[audit-scopes] count=${scopes.length} ids=${scopes.map((s: any) => `${s.id}:"${s.label}"(${s.status})`).join(" | ")}`);
		const facts = nodes.filter((n: any) => {
			try {
				return JSON.parse(n.meta_json || "{}").fact === true;
			} catch {
				return false;
			}
		});
		for (const f of facts) {
			let m: any = {};
			try {
				m = JSON.parse(f.meta_json || "{}");
			} catch {
				m = {};
			}
			const derived = Array.isArray(m.derived_from) ? m.derived_from.join("+") : "-";
			log(`[audit-fact] id=${f.id} scope=${f.scope_id} kind=${m.kind} flag=${m.flag_status ?? "-"} backfilled=${m.backfilled === true} derived=${derived} label=${String(f.label).slice(0, 80)}`);
		}
		const edges = db.listOpsEdgesByWorkspace(ws.id);
		const byRel: Record<string, number> = {};
		for (const e of edges) {
			let kind = "?";
			try {
				kind = JSON.parse(e.meta_json || "{}").edgeKind || "?";
			} catch {
				kind = "?";
			}
			const key = `${e.relation}/${kind}`;
			byRel[key] = (byRel[key] || 0) + 1;
		}
		log(`[audit-edges] total=${edges.length} ${Object.entries(byRel).map(([k, v]) => `${k}=${v}`).join(" ")}`);
		let indexCount = 0;
		let factMirrorCount = 0;
		const missing: string[] = [];
		for (const s of scopes) {
			const p = path.join(ws.root_dir, ".secdeck", "board", "scopes", s.id, "INDEX.md");
			if (fs.existsSync(p)) indexCount += 1;
			else missing.push(p);
		}
		for (const f of facts) {
			const p = path.join(ws.root_dir, ".secdeck", "board", "scopes", f.scope_id || "scope_root", "facts", `${f.id}.md`);
			if (fs.existsSync(p)) factMirrorCount += 1;
			else missing.push(p);
		}
		log(`[audit-disk] scopeIndex=${indexCount}/${scopes.length} scopedFactMirror=${factMirrorCount}/${facts.length} missing=${JSON.stringify(missing)}`);
		const connections = await runtime.mcpManager.listLazyMcpConnections(ws.id);
		log(`[audit-mcp] connections=${connections.map((c: any) => `${c.name}:${c.state}`).join(",") || "(none)"}`);
	} catch (err) {
		log(`[audit] failed: ${err instanceof Error ? err.message : String(err)}`);
	}
}
