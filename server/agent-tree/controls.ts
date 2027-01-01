import { ignoreExpectedError } from "../ignore-expected-error.js";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { SessionManager } from "@mariozechner/pi-coding-agent";
import {
	type OpsNodeRow,
	type SubagentRunRow,
	appendOpsNodeHint,
	getOpsNodeById,
	getSessionById,
	getSubagentRunById,
	getWorkspaceById,
	insertSubagentRun,
	listSubagentRunsBySession,
	updateSubagentRun,
	updateOpsNodeRow,
	upsertMessageEdge,
} from "../db.js";
import { buildBranchProjection, renderBranchProjectionPrompt } from "../graph-projection.js";
import { getEffectiveRoleProfile } from "../role-profiles.js";
import { getWorkspaceSubagentsDir } from "../workspace-manager.js";
import { readSessionMessages } from "./fork-snapshot.js";
import {
	buildRegisteredChildTools,
	ensureRunWorkingDir,
	ensureRuntimeStats,
	findActiveNodeByNodeId,
	getActiveNode,
	getPendingDeferredTask,
	listActiveNodes,
	resetNodeStallCounter,
	unregisterActiveNode,
} from "./node-registry.js";
import { runSubagentSession } from "./run-session.js";
import { scheduleParentWake, setParentWakeResumer } from "./parent-wake.js";
import { emitGraphUpdated, emitWorkspaceEvent, finalizeBoundNode, resolveRootAgentNodeId } from "./shared.js";
import type { SubagentRunnerDeps } from "./types.js";

export interface SteerNodeSubagentResult {
	steered: boolean;
	live: boolean;
	runId: string | null;
	nodeId: string | null;
}

export async function steerNodeSubagent(
	targetNodeIdOrRunId: string,
	message: string,
	opts?: { recordHint?: boolean; author?: "human" | "planner" },
): Promise<SteerNodeSubagentResult> {
	const target = targetNodeIdOrRunId.trim();
	let active = getActiveNode(target);
	let runId: string | null = active?.runId ?? null;
	let nodeId: string | null = active?.nodeId ?? null;
	if (!active) {
		active = findActiveNodeByNodeId(target);
		if (active) {
			runId = active.runId;
			nodeId = active.nodeId;
		}
	}
	if (!runId) {
		const node = getOpsNodeById(target);
		if (node?.subagent_run_id) {
			runId = node.subagent_run_id;
			nodeId = node.id;
			active = getActiveNode(runId);
		} else {
			const run = getSubagentRunById(target);
			if (run) {
				runId = run.id;
				nodeId = run.branch_node_id ?? null;
			}
		}
	}
	if (!nodeId && runId) nodeId = getSubagentRunById(runId)?.branch_node_id ?? null;
	if (opts?.recordHint !== false && nodeId) {
		appendOpsNodeHint(nodeId, { text: message, author: opts?.author === "planner" ? "planner" : "human" });
	}
	if (active) {
		try {
			await active.steer(message);
			return { steered: true, live: true, runId: active.runId, nodeId: active.nodeId ?? nodeId };
		} catch {
			return { steered: false, live: true, runId: active.runId, nodeId: active.nodeId ?? nodeId };
		}
	}
	return { steered: false, live: false, runId, nodeId };
}

export interface ContinueNodeSubSessionOptions {
	workspaceId: string;
	parentSessionId: string;
	nodeId: string;
	message: string;
	roleProfile?: string;
	provider?: string;
	model?: string;
	thinkingLevel?: string;
}

export interface ContinueNodeSubSessionResult {
	ok: boolean;
	mode: "steered" | "continued" | "error";
	steered: boolean;
	live: boolean;
	runId: string | null;
	branchNodeId: string;
	status: string;
	error?: string;
}

async function startContinuedRun(
	deps: SubagentRunnerDeps,
	opts: {
		node: OpsNodeRow;
		latestRun: SubagentRunRow | undefined;
		message: string;
		role?: string;
		roleProfile?: string;
		provider?: string;
		model?: string;
		thinkingLevel?: string;
	},
): Promise<{ run: SubagentRunRow; workingDir: string }> {
	const ws = getWorkspaceById(deps.workspaceId);
	if (!ws) throw new Error("Workspace not found");
	const subagentsDir = getWorkspaceSubagentsDir(ws);
	fs.mkdirSync(subagentsDir, { recursive: true });
	const resumeFile = [opts.latestRun?.session_file].find((f): f is string => Boolean(f && fs.existsSync(f)));
	const sessionManager = resumeFile
		? SessionManager.open(resumeFile, subagentsDir, ws.root_dir)
		: SessionManager.create(ws.root_dir, subagentsDir);
	const priorMessages = readSessionMessages(sessionManager).length;
	const runId = opts.latestRun?.id ?? `sub_${crypto.randomUUID().slice(0, 10)}`;
	const workingDir = opts.latestRun?.working_dir || ensureRunWorkingDir(ws.root_dir, runId);
	fs.mkdirSync(workingDir, { recursive: true });
	const role = opts.role?.trim() || opts.latestRun?.role || "branch-followup";
	const sessionRow = getSessionById(deps.parentSessionId);
	// Cold wake of ANY settled run (waiting_children / completed / failed / aborted) follows the live session model:
	// explicit caller override wins, then the current session row, then the latest run, then workspace defaults.
	const provider = opts.provider ?? sessionRow?.provider ?? opts.latestRun?.provider ?? ws.default_provider ?? null;
	const model = opts.model ?? sessionRow?.model ?? opts.latestRun?.model ?? ws.default_model ?? null;
	const sessionFile = sessionManager.getSessionFile() ?? resumeFile ?? opts.latestRun?.session_file ?? null;
	let runRow: SubagentRunRow;
	if (opts.latestRun) {
		const resumed = updateSubagentRun(runId, {
			status: "running",
			error: null,
			ended_at: null,
			summary: null,
			task: opts.message,
			provider,
			model,
			session_file: sessionFile,
			working_dir: workingDir,
			branch_node_id: opts.node.id,
			spawn_mode: opts.latestRun.spawn_mode ?? "spawn",
			forked_from_run_id: opts.latestRun.forked_from_run_id ?? null,
		});
		if (!resumed) throw new Error(`Subagent run not found for resume: ${runId}`);
		runRow = resumed;
	} else {
		runRow = insertSubagentRun({
			id: runId,
			workspace_id: ws.id,
			parent_session_id: deps.parentSessionId,
			parent_run_id: deps.parentRunId ?? null,
			depth: (deps.depth ?? 0) + 1,
			role,
			task: opts.message,
			provider,
			model,
			session_file: sessionFile,
			anchor_node_id: null,
			branch_node_id: opts.node.id,
			spawn_mode: "spawn",
			forked_from_run_id: null,
			working_dir: workingDir,
			skill_name: null,
		});
	}
	ensureRuntimeStats({
		runId: runRow.id,
		parentSessionId: runRow.parent_session_id,
		parentRunId: runRow.parent_run_id,
		nodeId: opts.node.id,
		workspaceId: ws.id,
		depth: runRow.depth,
		spawnMode: runRow.spawn_mode,
		role,
		task: opts.message,
		workingDir,
		startedAt: Date.now(),
		status: "running",
	}, true);
	updateOpsNodeRow(opts.node.id, { status: "in_progress", subagent_run_id: runRow.id, branch_session_id: runRow.id });
	deps.emitToParent({ type: "subagent_event", action: "updated", run: runRow });
	// M6A: the tool-definition set never changes with depth (KV-cache identity + leaf nodes keep
	// send_message). Depth/quota enforcement lives precisely in launchNodeBranchSubagent.
	const recursiveTools = buildRegisteredChildTools<SubagentRunnerDeps>({
		...deps,
		parentRunId: runRow.id,
		depth: runRow.depth || 1,
		ownerLeaderId: opts.node.owner_leader_id || opts.node.id,
	});
	emitGraphUpdated(deps, ws.id);
	emitWorkspaceEvent(deps, ws.id, {
		type: "branch_event",
		action: "continued",
		workspaceId: ws.id,
		nodeId: opts.node.id,
		runId: runRow.id,
		role,
		run: runRow,
	});
	const profile = getEffectiveRoleProfile(opts.roleProfile || (opts.node.node_type === "step" ? "verifier" : "general"));
	const projection = resumeFile
		? ""
		: renderBranchProjectionPrompt(
				buildBranchProjection(ws.id, opts.node.id, {
					scopeId: runRow.board_scope_id || opts.node.scope_id || undefined,
					sessionId: runRow.parent_session_id,
				}),
			);
	const prompt = [
		`You are continuing persistent sub-session ${runRow.id} (${role}) on Board node ${opts.node.id}.`,
		"Continue from existing history; do not redo completed work. Use board_commit_fact for new verified facts.",
		projection,
		`Operator follow-up:\n${opts.message}`,
		`<subagent_envelope parent_id="${runRow.parent_run_id ?? runRow.parent_session_id}" run_id="${runRow.id}" working_dir="${workingDir}">`,
		"</subagent_envelope>",
	].filter(Boolean).join("\n\n");
	void runSubagentSession({
		deps,
		ws,
		runRow,
		nodeId: opts.node.id,
		role,
		parentSessionId: runRow.parent_session_id,
		sessionManager,
		initialPrompt: prompt,
		roleProfileId: profile.id,
		workingDir,
		forkPrefixLen: priorMessages,
		extraTools: recursiveTools.length > 0 ? recursiveTools : undefined,
		provider: runRow.provider ?? opts.provider,
		model: runRow.model ?? opts.model,
		sessionFallbackModel:
			sessionRow?.provider && sessionRow?.model
				? { provider: sessionRow.provider, modelId: sessionRow.model }
				: null,
		thinkingLevel: opts.thinkingLevel,
		timeoutMs: 0,
		deferredTaskId: getPendingDeferredTask(runRow.id),
	}).catch(() => {});
	return { run: runRow, workingDir };
}

function findLatestRunForNode(node: OpsNodeRow): SubagentRunRow | undefined {
	const runs = listSubagentRunsBySession(node.session_id || "").filter((r) => r.branch_node_id === node.id);
	if (runs.length) return runs[0];
	if (node.subagent_run_id) return getSubagentRunById(node.subagent_run_id);
	return undefined;
}

export async function continueNodeSubSession(
	deps: SubagentRunnerDeps,
	opts: ContinueNodeSubSessionOptions,
): Promise<ContinueNodeSubSessionResult> {
	const ws = getWorkspaceById(opts.workspaceId);
	if (!ws) throw new Error("Workspace not found");
	const node = getOpsNodeById(opts.nodeId);
	if (!node || node.workspace_id !== ws.id) throw new Error(`Node not found: ${opts.nodeId}`);
	const message = opts.message.trim();
	if (!message) throw new Error("message is required");
	const live = findActiveNodeByNodeId(node.id);
	if (live) {
		const steered = await steerNodeSubagent(node.id, message, { recordHint: true, author: "human" });
		return { ok: true, mode: "steered", steered: steered.steered, live: true, runId: steered.runId ?? live.runId, branchNodeId: node.id, status: "running" };
	}
	const latest = findLatestRunForNode(node);
	const started = await startContinuedRun(deps, { node, latestRun: latest, message, roleProfile: opts.roleProfile, provider: opts.provider, model: opts.model, thinkingLevel: opts.thinkingLevel });
	return { ok: true, mode: "continued", steered: false, live: false, runId: started.run.id, branchNodeId: node.id, status: "running" };
}

export async function sendMessageToAgent(
	deps: SubagentRunnerDeps,
	input: { agent_id: string; message: string; from_run_id?: string | null },
): Promise<{ ok: boolean; messageId?: string; runId?: string | null; mode?: "steered" | "woke" | "parent"; error?: string }> {
	const message = input.message.trim();
	if (!message) return { ok: false, error: "message is required" };
	const fromRunId = input.from_run_id ?? null;
	const targetId = input.agent_id.trim();
	const isHelp = /\[HELP\]|\[\s*HELP\s*\]/i.test(message);
	const recordMessageEdge = (workspaceId: string, sourceNodeId: string | null, targetNodeId: string | null) => {
		if (!sourceNodeId || !targetNodeId || sourceNodeId === targetNodeId) return;
		const edge = upsertMessageEdge({
			workspace_id: workspaceId,
			source_id: sourceNodeId,
			target_id: targetNodeId,
			preview: message,
		});
		if (!edge) return;
		const event = {
			type: "ops_graph_delta",
			workspaceId,
			patch: { upsertEdges: [edge] },
			source: "send_message",
		};
		if (deps.broadcastWorkspaceEvent) deps.broadcastWorkspaceEvent(workspaceId, event);
		else deps.emitToParent(event);
	};
	// Child -> direct parent (which may be Root session id or parent run id).
	if (fromRunId) {
		const fromRun = getSubagentRunById(fromRunId);
		const parentRunId = fromRun?.parent_run_id ?? null;
		const parentSessionId = fromRun?.parent_session_id ?? deps.parentSessionId;
		if (targetId === parentSessionId || (parentRunId && targetId === parentRunId)) {
			const parentRunRow = parentRunId ? getSubagentRunById(parentRunId) : undefined;
			const sourceNodeId = fromRun?.branch_node_id ?? null;
			const targetNodeId = parentRunRow?.branch_node_id ?? resolveRootAgentNodeId(deps.workspaceId, parentSessionId);
			recordMessageEdge(deps.workspaceId, sourceNodeId, targetNodeId);
			const parentActive = parentRunId ? getActiveNode(parentRunId) : null;
			if (parentActive) {
				await parentActive.steer(message);
				if (parentRunId) resetNodeStallCounter(parentRunId);
				// Only an explicit [HELP] is carbon-copied to Root; ordinary progress/settlement reports stay with the direct parent.
				if (isHelp) deps.onAgentMessage?.(fromRunId, message);
				return { ok: true, runId: parentRunId, mode: "parent" };
			}
			// Direct parent run exists and is still alive (waiting_children / completed / starting):
			// route through the coalesced parent-wake path — NEVER skip over it to Root.
			if (parentRunId && parentRunRow && ["waiting_children", "completed", "running"].includes(parentRunRow.status)) {
				scheduleParentWake(deps, parentRunId, message);
				resetNodeStallCounter(parentRunId);
				if (isHelp) deps.onAgentMessage?.(fromRunId, message);
				return { ok: true, runId: parentRunId, mode: "parent" };
			}
			// Only a dead/missing direct parent (or a Root parent, parentRunId === null) falls back to Root wake.
			// Root is woken EXACTLY ONCE here (wakeSession); never additionally notify onAgentMessage (double wake).
			if (deps.wakeSession) {
				await deps.wakeSession(parentSessionId, message);
				deps.emitToParent({ type: "agent_message", fromRunId, message });
				return { ok: true, runId: parentRunId, mode: "parent" };
			}
			deps.emitToParent({ type: "agent_message", fromRunId, message });
			deps.onAgentMessage?.(fromRunId, message);
			return { ok: true, runId: parentRunId, mode: "parent" };
		}
	}
	const targetRun = getSubagentRunById(targetId) ?? (() => {
		const node = getOpsNodeById(targetId);
		return node?.subagent_run_id ? getSubagentRunById(node.subagent_run_id) : undefined;
	})();
	if (!targetRun) {
		const activeByNode = findActiveNodeByNodeId(targetId);
		if (!activeByNode) return { ok: false, error: `Agent not found: ${targetId}` };
		const sourceNodeId = fromRunId
			? getSubagentRunById(fromRunId)?.branch_node_id ?? null
			: resolveRootAgentNodeId(deps.workspaceId, deps.parentSessionId);
		recordMessageEdge(deps.workspaceId, sourceNodeId, activeByNode.nodeId ?? null);
		await activeByNode.steer(message);
		if (fromRunId && isHelp) deps.onAgentMessage?.(fromRunId, message);
		return { ok: true, runId: activeByNode.runId, mode: "steered" };
	}
	if (fromRunId && targetRun.parent_run_id !== fromRunId) {
		return { ok: false, error: "send_message only supports direct parent <-> child targets." };
	}
	{
		const sourceNode = fromRunId
			? getSubagentRunById(fromRunId)?.branch_node_id ?? null
			: resolveRootAgentNodeId(deps.workspaceId, deps.parentSessionId);
		recordMessageEdge(deps.workspaceId, sourceNode, targetRun.branch_node_id ?? null);
	}
	const live = getActiveNode(targetRun.id);
	if (live) {
		await live.steer(message);
		if (fromRunId && isHelp) deps.onAgentMessage?.(fromRunId, message);
		return { ok: true, runId: live.runId, mode: "steered" };
	}
	const nodeId = targetRun.branch_node_id;
	const node = nodeId ? getOpsNodeById(nodeId) : undefined;
	if (!node) return { ok: false, error: "Inactive target has no bound node to resume." };
	const started = await startContinuedRun(deps, { node, latestRun: targetRun, message });
	if (fromRunId && isHelp) deps.onAgentMessage?.(fromRunId, message);
	return { ok: true, messageId: `msg_${Date.now().toString(36)}`, runId: started.run.id, mode: "woke" };
}

export async function abortSubagentRun(runId: string): Promise<boolean> {
	const active = getActiveNode(runId);
	if (!active) return false;
	active.aborted = true;
	await active.abort();
	const updated = updateSubagentRun(runId, { status: "aborted", error: "Aborted by operator", ended_at: Date.now() });
	if (updated) {
		finalizeBoundNode(active.workspaceId, active.nodeId, "aborted", "子代理已中止");
		active.emitWorkspace?.({ type: "branch_event", action: "aborted", workspaceId: active.workspaceId, nodeId: active.nodeId, runId, role: updated.role, run: updated });
	}
	return Boolean(updated);
}

export async function abortAllActiveSubagents(reason = "Interrupted by server shutdown"): Promise<void> {
	await Promise.allSettled(
		listActiveNodes().map(async (active) => {
			active.aborted = true;
			try {
				await active.abort();
			} catch (err) {
				ignoreExpectedError("agent-tree/controls: abort of subagent during shutdown", err);
			}
			try {
				updateSubagentRun(active.runId, { status: "interrupted", error: reason, ended_at: Date.now() });
				finalizeBoundNode(active.workspaceId, active.nodeId, "interrupted", "服务关闭导致子代理中断");
				unregisterActiveNode(active.runId, "interrupted");
			} catch (err) {
				console.warn("[agent-tree/controls] failed to finalize interrupted subagent during shutdown", err instanceof Error ? err.message : String(err));
			}
		}),
	);
}

// Parent-wake cold resume: reuse the SAME runId / persistent session (no duplicate run rows).
setParentWakeResumer(async (deps, parentRun, message) => {
	const node = parentRun.branch_node_id ? getOpsNodeById(parentRun.branch_node_id) : undefined;
	if (!node) throw new Error(`Parent run ${parentRun.id} has no bound Board node to resume.`);
	const resumeDeps: SubagentRunnerDeps = {
		...deps,
		parentRunId: parentRun.parent_run_id ?? null,
		depth: Math.max(0, (parentRun.depth || 1) - 1),
		ownerLeaderId: node.owner_leader_id || deps.ownerLeaderId || null,
	};
	await startContinuedRun(resumeDeps, {
		node,
		latestRun: parentRun,
		message,
		role: parentRun.role,
	});
});
