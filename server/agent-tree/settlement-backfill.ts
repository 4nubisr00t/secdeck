import * as crypto from "node:crypto";
import { type OpsNodeRow, defaultScopeRootId, getOpsNodeById, getSubagentRunById, listOpsBoardFacts, upsertOpsEdge, upsertOpsNode } from "../db.js";
import { parseNodeMeta, syncBoardFactMirror } from "./board-mirror.js";

const TROPHY_KINDS = new Set(["flag", "vuln", "cred"]);

export interface SettlementBackfillResult {
	skipped: boolean;
	reason?: string;
	stepIds: string[];
	outcomeNodeId?: string;
}

function sha(seed: string): string {
	return crypto.createHash("sha1").update(seed).digest("hex").slice(0, 12);
}

function clip(value: string, max: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > max ? `${compact.slice(0, Math.max(0, max - 1))}…` : compact;
}

/** Deterministic (0 LLM, 0 token) extraction of 2~3 key steps from a plain assistant report. */
export function extractDeterministicSteps(report: string): Array<{ title: string; detail: string }> {
	const raw = String(report || "");
	const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
	const picked: string[] = [];
	for (const line of lines) {
		const cleaned = line.replace(/^#{1,6}\s+/, "").replace(/^[-*•]\s+/, "").replace(/^\d+[.)、]\s*/, "").replace(/\*\*/g, "").trim();
		if (cleaned.length >= 4 && cleaned.length <= 220) picked.push(cleaned);
		if (picked.length >= 3) break;
	}
	if (picked.length < 2) {
		const sentences = raw
			.split(/[。！？!?\n]+|(?<=\S)\.\s+/)
			.map((s) => s.replace(/^[-*•#\d.)、\s]+/, "").replace(/\*\*/g, "").trim())
			.filter((s) => s.length >= 8);
		for (const s of sentences) {
			if (picked.every((p) => p !== s)) picked.push(s);
			if (picked.length >= 3) break;
		}
	}
	return picked.slice(0, 3).map((text) => ({ title: clip(text, 36), detail: clip(text, 180) }));
}

/**
 * Plan B deterministic settlement backfill (0 token): a node that delivered a real outcome
 * (flag/vuln/cred or >=120 char plain report) but recorded < 2 intermediate facts gets a
 * readable causal chain: ● Agent -> ■ Step 1 -> ■ Step 2 -> ■ Outcome/Flag.
 */
export function runSettlementBackfill(input: {
	workspaceId: string;
	runId: string;
	nodeId?: string | null;
	scopeId?: string | null;
	summary?: string;
}): SettlementBackfillResult {
	const run = getSubagentRunById(input.runId);
	if (!run || run.workspace_id !== input.workspaceId) return { skipped: true, reason: "run_missing", stepIds: [] };
	const rootScope = defaultScopeRootId(input.workspaceId);
	const scopeId = input.scopeId || run.board_scope_id || rootScope;
	const ownFacts = listOpsBoardFacts(input.workspaceId).filter((n) => {
		const m = parseNodeMeta(n);
		return (n.scope_id || rootScope) === scopeId && (n.subagent_run_id === input.runId || m.runId === input.runId);
	});
	if (ownFacts.some((n) => parseNodeMeta(n).backfilled === true)) return { skipped: true, reason: "already_backfilled", stepIds: [] };
	const intermediate = ownFacts.filter((n) => !TROPHY_KINDS.has(String(parseNodeMeta(n).kind || n.subtype || "")));
	if (intermediate.length >= 2) return { skipped: true, reason: "has_intermediate_facts", stepIds: [] };
	const trophies = ownFacts
		.filter((n) => TROPHY_KINDS.has(String(parseNodeMeta(n).kind || n.subtype || "")))
		.sort((a, b) => b.updated_at - a.updated_at);
	const summary = String(input.summary || run.summary || "").trim();
	if (trophies.length === 0 && summary.length < 120) return { skipped: true, reason: "no_result", stepIds: [] };
	const steps = extractDeterministicSteps(summary || trophies.map((n) => `${n.label}: ${n.summary}`).join("\n"));
	if (steps.length < 2) return { skipped: true, reason: "insufficient_steps", stepIds: [] };
	const agentNodeId = input.nodeId || run.branch_node_id;
	if (!agentNodeId || !getOpsNodeById(agentNodeId)) return { skipped: true, reason: "agent_node_missing", stepIds: [] };

	const created: OpsNodeRow[] = [];
	const stepIds: string[] = [];
	let prev = agentNodeId;
	steps.forEach((step, idx) => {
		const id = `fact_step_${sha(`${input.workspaceId}:${input.runId}:step:${idx}`)}`;
		created.push(
			upsertOpsNode({
				id,
				workspace_id: input.workspaceId,
				session_id: run.parent_session_id,
				subagent_run_id: input.runId,
				node_type: "step",
				subtype: "step",
				label: step.title,
				status: "confirmed",
				summary: step.detail,
				body_md: step.detail,
				scope_id: scopeId,
				meta: { fact: true, kind: "step", backfilled: true, stepIndex: idx + 1, runId: input.runId, role: run.role, closure_state: "confirmed" },
			}),
		);
		stepIds.push(id);
		upsertOpsEdge({
			workspace_id: input.workspaceId,
			source_id: prev,
			target_id: id,
			relation: "leads_to",
			label: "leads_to",
			meta: { edgeKind: "causal", relation: "leads_to", backfilled: true },
		});
		prev = id;
	});

	let outcome = trophies[0];
	if (!outcome) {
		const outcomeId = `fact_out_${sha(`${input.workspaceId}:${input.runId}:outcome`)}`;
		outcome = upsertOpsNode({
			id: outcomeId,
			workspace_id: input.workspaceId,
			session_id: run.parent_session_id,
			subagent_run_id: input.runId,
			node_type: "finding",
			subtype: "loot",
			label: clip(summary.split(/\r?\n/).find((l) => l.trim()) || "最终结论", 48),
			status: "confirmed",
			summary: clip(summary, 400),
			body_md: summary.slice(0, 2000),
			scope_id: scopeId,
			meta: { fact: true, kind: "loot", backfilled: true, outcome: true, runId: input.runId, role: run.role, closure_state: "confirmed" },
		});
		created.push(outcome);
	}
	upsertOpsEdge({
		workspace_id: input.workspaceId,
		source_id: prev,
		target_id: outcome.id,
		relation: "leads_to",
		label: "leads_to",
		meta: { edgeKind: "causal", relation: "leads_to", backfilled: true },
	});
	for (const node of created) syncBoardFactMirror(input.workspaceId, node.id);
	return { skipped: false, stepIds, outcomeNodeId: outcome.id };
}
