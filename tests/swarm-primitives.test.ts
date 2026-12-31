import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-swarm-prim-test-"));
process.env.WORKBENCH_DATA_DIR = path.join(tmpRoot, "data");
process.env.PI_CODING_AGENT_DIR = path.join(tmpRoot, "pi-agent");
fs.mkdirSync(process.env.WORKBENCH_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });

const dbMod = await import("../server/db.ts");
const wsMod = await import("../server/workspace-manager.ts");
const deferredMod = await import("../server/deferred-coordinator.ts");
const execMod = await import("../server/execution-backend.ts");
const bgMod = await import("../server/bg-process-manager.ts");
const monitorMod = await import("../server/monitor-manager.ts");
const manifestMod = await import("../server/tools-manifest.ts");
const agentFactoryMod = await import("../server/agent-factory.ts");

after(() => {
	try {
		dbMod.closeDatabase();
	} catch {
		/* ignore */
	}
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
});

function sleep(ms: number): Promise<void> {
	return new Promise((r) => setTimeout(r, ms));
}

test("Local tools directory manifest lists workspace .tools/ cleanly without schema bloat", () => {
	const wsDir = path.join(tmpRoot, "manifest-ws");
	const toolsDir = path.join(wsDir, ".tools");
	fs.mkdirSync(toolsDir, { recursive: true });
	fs.writeFileSync(path.join(toolsDir, "decode_helper.py"), "print(1)\n", "utf8");
	fs.writeFileSync(path.join(toolsDir, "scan.sh"), "echo hi\n", "utf8");

	const manifest = manifestMod.buildLocalToolsManifest({
		workspaceRootDir: wsDir,
		execBackend: "host",
	});
	assert.match(manifest, /<local_tools_directory>/);
	assert.match(manifest, /decode_helper\.py/);
	assert.match(manifest, /scan\.sh/);
});

test("BgProcessManager runs real background job, captures log, wakes parent on exit, and stops running jobs cleanly", async () => {
	const ws = wsMod.createWorkspace({ name: "bg-ws", rootDir: path.join(tmpRoot, "bg-ws") });
	const session = dbMod.insertSession({
		workspace_id: ws.id,
		title: "bg-test-session",
		session_file: path.join(tmpRoot, "bg-ses.jsonl"),
	});
	// New DB sessions default to Solo ("worker") mode
	assert.equal(session.role_profile, "worker");

	const wakeups: Array<{ sessionId: string; message: string; kind: string }> = [];
	const coordinator = new deferredMod.DeferredResultCoordinator();
	coordinator.setDeliverHandler(async (sid, message, task) => {
		wakeups.push({ sessionId: sid, message, kind: task.kind });
	});

	const bgMgr = new bgMod.BgProcessManager({ deferredCoordinator: coordinator });
	const job = bgMgr.startJob({
		ws,
		sessionId: session.id,
		label: "quick-node-job",
		command: 'node -e "console.log(\'BG_HELLO_VERIFIED\')"',
		notifyOnExit: true,
	});
	assert.equal(job.status, "running");
	assert.ok(fs.existsSync(job.logPath));

	// Wait for fast child exit + 800ms DeferredResultCoordinator coalesce window
	const deadline = Date.now() + 5000;
	while (wakeups.length === 0 && Date.now() < deadline) {
		await sleep(60);
	}
	assert.equal(wakeups.length, 1, "background job completion must wake parent session");
	assert.equal(wakeups[0].kind, "bg_process");
	assert.match(wakeups[0].message, /BG_HELLO_VERIFIED/);

	const statusRes = bgMgr.getJobOutput(session.id, job.id);
	assert.equal(statusRes.ok, true);
	assert.equal(statusRes.job?.status, "exited");
	assert.match(statusRes.text, /BG_HELLO_VERIFIED/);

	// Start a long-running sleeper job and confirm bg_stop kills it cleanly
	const sleeper = bgMgr.startJob({
		ws,
		sessionId: session.id,
		label: "sleeper-job",
		command: 'node -e "setTimeout(() => {}, 30000)"',
		notifyOnExit: true,
	});
	assert.equal(sleeper.status, "running");
	const stopRes = bgMgr.stopJob(session.id, sleeper.id);
	assert.equal(stopRes.ok, true);
	assert.equal(bgMgr.listSessionJobs(session.id).find((j) => j.id === sleeper.id)?.status, "stopped");

	// WSL root-scan guard applies to background jobs too
	assert.throws(
		() =>
			bgMgr.startJob({
				ws: { ...ws, exec_backend: "wsl" },
				sessionId: session.id,
				command: "find / -name foo",
			}),
		/WSL2 防扫根保护/,
	);

	bgMgr.shutdown();
	coordinator.stop();
});

test("MonitorManager stays silent when stdout is unchanged (0 wakeups) and wakes immediately on output diff", async () => {
	const ws = wsMod.createWorkspace({ name: "mon-ws", rootDir: path.join(tmpRoot, "mon-ws") });
	const session = dbMod.insertSession({
		workspace_id: ws.id,
		title: "mon-test-session",
		session_file: path.join(tmpRoot, "mon-ses.jsonl"),
	});
	const targetFile = path.join(ws.root_dir, "watch_feed.txt");
	fs.writeFileSync(targetFile, "item-1\n", "utf8");

	const wakeups: Array<{ message: string; kind: string }> = [];
	const coordinator = new deferredMod.DeferredResultCoordinator();
	coordinator.setDeliverHandler(async (_sid, message, task) => {
		wakeups.push({ message, kind: task.kind });
	});

	const execMgr = new execMod.ExecutionBackendManager();
	const monMgr = new monitorMod.MonitorManager({
		executionBackend: execMgr,
		deferredCoordinator: coordinator,
		minIntervalMs: 80,
	});

	const readCmd = `node -e "process.stdout.write(require('fs').readFileSync('watch_feed.txt','utf8'))"`;
	const mon = monMgr.startMonitor({
		ws,
		sessionId: session.id,
		name: "feed-watch",
		command: readCmd,
		intervalSec: 0.1,
		mode: "diff",
	});
	assert.equal(mon.status, "active");

	// Wait deterministically for initial baseline poll to finish under heavy parallel test load
	const baselineDeadline = Date.now() + 5000;
	while ((monMgr.listSessionMonitors(session.id)[0]?.pollCount ?? 0) < 1 && Date.now() < baselineDeadline) {
		await sleep(50);
	}
	await sleep(250);
	assert.equal(wakeups.length, 0, "unchanged stdout must trigger 0 wakeups (0 idle token cost)");

	// Now mutate the watched file -> diff should trigger a wakeup
	fs.writeFileSync(targetFile, "item-1\nitem-2-NEW_TARGET\n", "utf8");
	const deadline = Date.now() + 5000;
	while (wakeups.length === 0 && Date.now() < deadline) {
		await sleep(60);
	}
	assert.equal(wakeups.length, 1, "changed stdout must trigger exactly 1 wakeup");
	assert.equal(wakeups[0].kind, "monitor");
	assert.match(wakeups[0].message, /item-2-NEW_TARGET/);

	const stopRes = monMgr.stopMonitor(session.id, mon.id);
	assert.equal(stopRes.ok, true);
	monMgr.shutdown();
	coordinator.stop();
});

test("Strict Coordinator (general) vs Solo (worker) dual topology separates tool surfaces cleanly", () => {
	assert.equal(agentFactoryMod.isCoordinatorTopology("main", "general"), true);
	assert.equal(agentFactoryMod.isCoordinatorTopology("main", "worker"), false);
	assert.equal(agentFactoryMod.isCoordinatorTopology("subagent", "general"), false);

	const makeStub = (name: string): ToolDefinition =>
		defineTool({
			name,
			label: name,
			description: name,
			parameters: Type.Object({}),
			async execute() {
				return { content: [{ type: "text", text: "ok" }], details: {} };
			},
		}) as unknown as ToolDefinition;

	const pool = [
		"bash",
		"bg_exec",
		"bg_status",
		"bg_stop",
		"monitor_start",
		"monitor_list",
		"monitor_stop",
		"subagent_spawn",
		"subagent_fork",
		"send_message",
		"interrupt_agent",
		"list_agents",
		"peek_agent",
		"web_search",
		"web_fetch",
		"canvas_upsert_node",
		"skill_search",
	].map(makeStub);

	// Swarm Coordinator ("general"): retains execution tools (bash/bg_exec) + full worker fleet + monitor direct;
	// heavy/canvas tools remain deferred while RuntimeGuards enforces soft delegation brake.
	const coordSplit = agentFactoryMod.partitionWorkspaceCustomTools(pool, {
		hasTargetSource: false,
		coordinatorMode: true,
	});
	const coordDirect = new Set(coordSplit.directCoreTools.map((t) => t.name));
	assert.equal(coordDirect.has("bash"), true, "Coordinator retains bash for quick checks & flag submission");
	assert.equal(coordDirect.has("bg_exec"), true, "Coordinator retains bg_exec for persistent daemons/auto-submitters");
	assert.equal(coordDirect.has("subagent_spawn"), true);
	assert.equal(coordDirect.has("subagent_fork"), true);
	assert.equal(coordDirect.has("send_message"), true);
	assert.equal(coordDirect.has("interrupt_agent"), true);
	assert.equal(coordDirect.has("list_agents"), true);
	assert.equal(coordDirect.has("peek_agent"), true);
	assert.equal(coordDirect.has("monitor_start"), true);
	assert.equal(coordDirect.has("canvas_upsert_node"), false);

	// Solo ("worker"): gets foreground bash + bg_exec + canonical tree primitives directly
	const soloSplit = agentFactoryMod.partitionWorkspaceCustomTools(pool, {
		hasTargetSource: false,
		coordinatorMode: false,
	});
	const soloDirect = new Set(soloSplit.directCoreTools.map((t) => t.name));
	assert.equal(soloDirect.has("bash"), true, "Solo mode must have direct foreground bash");
	assert.equal(soloDirect.has("bg_exec"), true);
	assert.equal(soloDirect.has("subagent_spawn"), true);
	assert.equal(soloDirect.has("subagent_fork"), true);
	assert.equal(soloDirect.has("monitor_start"), false, "Monitor tools stay deferred in Solo mode");
	assert.equal(soloDirect.has("canvas_upsert_node"), false);
});
