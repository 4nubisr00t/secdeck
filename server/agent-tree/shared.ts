import type { AgentSessionEvent } from "@mariozechner/pi-coding-agent";
import { type OpsNodeRow, defaultScopeRootId, getOpsNodeById, updateOpsNodeRow, upsertOpsNode } from "../db.js";
import { OpsGraphManager } from "../ops-graph.js";
import { parseNodeMeta } from "./board-mirror.js";
import type { SubagentRunnerDeps } from "./types.js";
import type { SubagentSpawnMode } from "../types-canvas.js";

export const opsGraphManager = new OpsGraphManager();
const BRANCH_NODE_PLACEHOLDER_SUMMARY = "子代理分支运行中…";

/**
 * Session-scoped ● Root circle id (`root_agent_<sessionId>`).
 * - with a sessionId: idempotently materializes/refreshes the Root circle (same fields as the launcher path)
 *   and returns its id, so message edges / root facts anchor on the visible circle instead of the hidden scope_root;
 * - without a sessionId: falls back to the workspace scope_root id.
 */
export function resolveRootAgentNodeId(workspaceId: string, sessionId?: string | null): string {
	const sid = typeof sessionId === "string" ? sessionId.trim() : "";
	if (!sid) return defaultScopeRootId(workspaceId);
	const nodeId = `root_agent_${sid}`;
	opsGraphManager.ensureScopeNodes(workspaceId);
	const existing = getOpsNodeById(nodeId);
	upsertOpsNode({
		id: nodeId,
		workspace_id: workspaceId,
		session_id: sid,
		node_type: "agent",
		subtype: "root",
		label: "Root",
		status: "running",
		summary: existing?.summary ?? "",
		body_md: existing?.body_md ?? "",
		scope_id: defaultScopeRootId(workspaceId),
		meta: {
			...parseNodeMeta(existing),
			branch: true,
			role: "root",
			depth: 0,
			isRoot: true,
			taskSnippet: "全局总控调度",
		},
	});
	return nodeId;
}

export function canonicalMode(mode: SubagentSpawnMode): "spawn" | "fork" {
	return mode === "fork" ? "fork" : "spawn";
}

export function truncateSingleLine(value: string, maxLen: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > maxLen ? compact.slice(0, maxLen) : compact;
}

export function emitWorkspaceEvent(deps: SubagentRunnerDeps, workspaceId: string, event: unknown): void {
	if (deps.broadcastWorkspaceEvent) {
		try {
			deps.broadcastWorkspaceEvent(workspaceId, event);
			return;
		} catch (err) {
			console.warn("[agent-tree/shared] workspace event broadcast failed; falling back to parent emit", err instanceof Error ? err.message : String(err));
		}
	}
	try {
		deps.emitToParent(event);
	} catch (err) {
		console.warn("[agent-tree/shared] parent event emit listener failed", err instanceof Error ? err.message : String(err));
	}
}

export function emitGraphUpdated(deps: SubagentRunnerDeps, workspaceId: string): void {
	const sessionId =
		typeof deps.parentSessionId === "string" && deps.parentSessionId.trim()
			? deps.parentSessionId.trim()
			: null;
	let graph: unknown;
	try {
		graph = sessionId
			? opsGraphManager.getWorkspaceGraph(workspaceId, { sessionId, scopeMode: "session" })
			: opsGraphManager.getWorkspaceGraph(workspaceId);
	} catch {
		graph = undefined;
	}
	emitWorkspaceEvent(
		deps,
		workspaceId,
		graph
			? { type: "ops_graph_updated", workspaceId, ...(sessionId ? { sessionId } : {}), graph }
			: { type: "ops_graph_updated", workspaceId, ...(sessionId ? { sessionId } : {}) },
	);
}

export function finalizeBoundNode(
	workspaceId: string,
	nodeId: string | null,
	runStatus: string,
	summaryText: string,
	bodyMd?: string,
): void {
	if (!nodeId) return;
	const node = getOpsNodeById(nodeId);
	if (!node || node.workspace_id !== workspaceId) return;
	const status =
		runStatus === "completed"
			? "completed"
			: runStatus === "waiting_children"
				? "waiting_children"
			: runStatus === "aborted"
				? "dead_end"
				: runStatus === "interrupted"
					? "paused"
					: "failed";
	const patch: Partial<Pick<OpsNodeRow, "status" | "summary" | "body_md">> = { status };
	const compactSummary = summaryText.replace(/\s+$/, "");
	const current = (node.summary || "").trim();
	if ((!current || current === BRANCH_NODE_PLACEHOLDER_SUMMARY) && compactSummary) {
		patch.summary = compactSummary.length > 2000 ? `${compactSummary.slice(0, 1997)}...` : compactSummary;
	}
	const fullBody = (bodyMd ?? "").trim();
	if (fullBody && !(node.body_md || "").trim()) {
		patch.body_md = fullBody.length > 24000 ? `${fullBody.slice(0, 23997)}...` : fullBody;
	}
	updateOpsNodeRow(nodeId, patch);
}

export function extractOrange(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return content == null ? "" : String(content);
	const chunks: string[] = [];
	for (const part of content) {
		if (typeof part === "string") chunks.push(part);
		else if (part && typeof part === "object") {
			const p = part as Record<string, unknown>;
			if (p.type === "text" && typeof p.text === "string") chunks.push(p.text);
			else if (p.type === "thinking" && typeof p.thinking === "string") chunks.push(`[thinking] ${p.thinking}`);
			else if ((p.type === "toolCall" || p.type === "tool_use") && typeof p.name === "string") {
				chunks.push(`[tool ${p.name}] ${typeof p.arguments === "object" ? JSON.stringify(p.arguments) : String(p.arguments ?? "")}`);
			}
		}
	}
	return chunks.join("\n").trim();
}

/**
 * Strict plain-assistant-text extraction: ONLY `type === "text"` blocks.
 * Never concatenates `[thinking]` / tool calls, so run summaries and canvas node cards stay clean.
 */
export function extractPlainAssistantText(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const chunks: string[] = [];
	for (const part of content) {
		if (typeof part === "string") {
			chunks.push(part);
			continue;
		}
		if (part && typeof part === "object") {
			const p = part as Record<string, unknown>;
			if (p.type === "text" && typeof p.text === "string") chunks.push(p.text);
		}
	}
	return chunks.join("\n").trim();
}

export function extractLastAssistantOutcome(messages: ReadonlyArray<unknown>): { text: string; isError: boolean; errorMessage: string } {
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const m = messages[i] as { role?: string; content?: unknown; stopReason?: string; errorMessage?: string } | undefined;
		if (!m || m.role !== "assistant") continue;
		const text = extractPlainAssistantText(m.content);
		if (m.stopReason === "error" || (!text && typeof m.errorMessage === "string" && m.errorMessage.trim())) {
			return { text, isError: true, errorMessage: (m.errorMessage || "Model returned stopReason=error").trim() };
		}
		if (text) return { text, isError: false, errorMessage: "" };
	}
	return { text: "(no assistant output)", isError: false, errorMessage: "" };
}

export function buildBranchStreamEvent(workspaceId: string, nodeId: string | null, runId: string, ev: AgentSessionEvent): Record<string, unknown> | null {
	if (ev.type === "message_update") {
		const ame = ev.assistantMessageEvent as unknown as { type?: string; delta?: string } | undefined;
		if (!ame || typeof ame.delta !== "string" || !ame.delta.length) return null;
		return { type: "branch_stream_event", workspaceId, nodeId, runId, eventType: ev.type, deltaText: ame.delta, deltaKind: ame.type, timestamp: Date.now() };
	}
	if (ev.type === "tool_execution_update") return null;
	const event: Record<string, unknown> = { type: "branch_stream_event", workspaceId, nodeId, runId, eventType: ev.type, timestamp: Date.now() };
	if (ev.type === "tool_execution_start" || ev.type === "tool_execution_end") {
		const toolName = ev.toolName || "";
		event.toolName = toolName;
		event.message = ev.type === "tool_execution_start" ? `调用工具 ${toolName}` : `工具 ${toolName} 执行结束`;
	} else if (ev.type === "message_end") {
		const text = extractPlainAssistantText((ev.message as unknown as { content?: unknown })?.content);
		if (text) event.message = text.length > 2000 ? `${text.slice(0, 1997)}...` : text;
	}
	return event;
}
