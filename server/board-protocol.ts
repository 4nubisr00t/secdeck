import * as crypto from "node:crypto";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import {
	type CapabilityKind,
	type OpsNodeRow,
	getOpsNodeById,
	getWorkspaceBoardRev,
	listActiveClaimedIntents,
	listBoardDeltaSince,
	listCapabilitiesByWorkspace,
	listOpsEdgesByWorkspace,
	listOpsNodesByWorkspace,
	upsertCapabilityItem,
	upsertOpsEdge,
	upsertOpsNode,
} from "./db.js";
import { parseNodeHumanHints } from "./graph-projection.js";
import type { OpsGraphManager } from "./ops-graph.js";
import { evaluateFindingEvidence } from "./runtime/evidence-gate.js";

export interface WorkerReportFact {
	kind?: string;
	title: string;
	value: string;
	evidence_ref?: string;
	verified?: boolean;
}

export interface WorkerReportArtifact {
	path: string;
	desc: string;
}

export interface WorkerReportDeadEnd {
	hypothesis: string;
	why: string;
}

export interface WorkerReportProposal {
	title: string;
	domain?: string;
	action?: "split_worker" | "promote_leader" | "new_leader" | string;
	rationale?: string;
}

export interface WorkerStructuredReport {
	outcome: "solved" | "breakthrough" | "partial" | "blocked" | "dead_end" | string;
	summary?: string;
	facts: WorkerReportFact[];
	artifacts: WorkerReportArtifact[];
	dead_ends: WorkerReportDeadEnd[];
	next_proposals: WorkerReportProposal[];
}

const VALID_CAPABILITY_KINDS = new Set<CapabilityKind>([
	"credential",
	"session",
	"key",
	"offset",
	"primitive",
	"endpoint",
	"symbol",
	"other",
]);

function normalizeCapabilityKind(raw?: string): CapabilityKind {
	const v = String(raw || "").trim().toLowerCase();
	if (VALID_CAPABILITY_KINDS.has(v as CapabilityKind)) return v as CapabilityKind;
	if (v === "vuln" || v === "finding" || v === "exploit") return "primitive";
	if (v === "address" || v === "addr") return "offset";
	if (v === "token" || v === "cookie" || v === "password") return "credential";
	if (v === "url" || v === "route" || v === "api") return "endpoint";
	return "other";
}

function makeBoardNodeId(prefix: string, workspaceId: string, seed: string): string {
	return `${prefix}_${crypto
		.createHash("sha1")
		.update(`${workspaceId}:${seed.toLowerCase()}`)
		.digest("hex")
		.slice(0, 12)}`;
}

/**
 * Extracts a structured Worker report envelope from a fenced ```secdeck-report``` or ```json``` block
 * (or trailing JSON object) emitted at the end of a Worker turn.
 */
export function parseWorkerStructuredReport(rawText: string): WorkerStructuredReport | null {
	const text = String(rawText || "").trim();
	if (!text) return null;

	const candidates: string[] = [];
	const specialBlock = /```(?:secdeck-report|board-report)\s*([\s\S]*?)```/i.exec(text);
	if (specialBlock?.[1]) candidates.push(specialBlock[1].trim());

	const jsonBlocks = Array.from(text.matchAll(/```json\s*([\s\S]*?)```/gi));
	for (let i = jsonBlocks.length - 1; i >= 0; i -= 1) {
		if (jsonBlocks[i]?.[1]) candidates.push(jsonBlocks[i][1].trim());
	}

	const firstBrace = text.indexOf("{");
	const lastBrace = text.lastIndexOf("}");
	if (firstBrace >= 0 && lastBrace > firstBrace) {
		candidates.push(text.slice(firstBrace, lastBrace + 1));
	}

	for (const candidate of candidates) {
		try {
			const parsed = JSON.parse(candidate) as unknown;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
			const rec = parsed as Record<string, unknown>;
			const hasReportShape =
				typeof rec.outcome === "string" ||
				Array.isArray(rec.facts) ||
				Array.isArray(rec.artifacts) ||
				Array.isArray(rec.dead_ends) ||
				Array.isArray(rec.next_proposals);
			if (!hasReportShape) continue;

			const facts: WorkerReportFact[] = Array.isArray(rec.facts)
				? rec.facts
						.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
						.map((f) => ({
							kind: typeof f.kind === "string" ? f.kind.trim() : "other",
							title: String(f.title || f.object || f.name || "").trim().slice(0, 80),
							value: String(f.value || f.value_summary || f.detail || "").trim().slice(0, 400),
							evidence_ref: typeof f.evidence_ref === "string" ? f.evidence_ref.trim().slice(0, 300) : undefined,
							verified: f.verified !== false,
						}))
						.filter((f) => f.title && f.value)
				: [];

			const artifacts: WorkerReportArtifact[] = Array.isArray(rec.artifacts)
				? rec.artifacts
						.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
						.map((a) => ({
							path: String(a.path || "").trim().slice(0, 300),
							desc: String(a.desc || a.summary || "").trim().slice(0, 240),
						}))
						.filter((a) => a.path)
				: [];

			const deadEnds: WorkerReportDeadEnd[] = Array.isArray(rec.dead_ends)
				? rec.dead_ends
						.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
						.map((d) => ({
							hypothesis: String(d.hypothesis || d.title || d.label || "").trim().slice(0, 120),
							why: String(d.why || d.reason || d.summary || "").trim().slice(0, 320),
						}))
						.filter((d) => d.hypothesis)
				: [];

			const proposals: WorkerReportProposal[] = Array.isArray(rec.next_proposals)
				? rec.next_proposals
						.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
						.map((p) => ({
							title: String(p.title || p.label || "").trim().slice(0, 120),
							domain: typeof p.domain === "string" ? p.domain.trim() : undefined,
							action: typeof p.action === "string" ? p.action.trim() : "split_worker",
							rationale: typeof p.rationale === "string" ? p.rationale.trim().slice(0, 260) : undefined,
						}))
						.filter((p) => p.title)
				: [];

			return {
				outcome: typeof rec.outcome === "string" ? rec.outcome.trim() : "partial",
				summary: typeof rec.summary === "string" ? rec.summary.trim().slice(0, 600) : undefined,
				facts,
				artifacts,
				dead_ends: deadEnds,
				next_proposals: proposals,
			};
		} catch {
			/* try next candidate */
		}
	}

	return null;
}

/**
 * Deterministically commits a Worker's structured report onto the Shared Board (SQLite OpsGraph),
 * eliminating telephone-game precision loss and growing verified Facts / Dead-Ends without guessing.
 */
export function applyWorkerStructuredReportToBoard(opts: {
	workspaceId: string;
	sessionId?: string | null;
	parentNodeId?: string | null;
	ownerLeaderId?: string | null;
	runId: string;
	role: string;
	report: WorkerStructuredReport;
	opsGraph: OpsGraphManager;
}): {
	appliedFacts: number;
	appliedArtifacts: number;
	appliedDeadEnds: number;
	proposals: WorkerReportProposal[];
	boardRev: number;
} {
	opts.opsGraph.ensureScopeNodes(opts.workspaceId);
	const scopeRootId = opts.opsGraph.getScopeRootId(opts.workspaceId);
	const anchorId =
		opts.parentNodeId && getOpsNodeById(opts.parentNodeId) ? opts.parentNodeId : scopeRootId;

	let appliedFacts = 0;
	let appliedArtifacts = 0;
	let appliedDeadEnds = 0;

	for (const fact of opts.report.facts.slice(0, 12)) {
		const kind = normalizeCapabilityKind(fact.kind);
		upsertCapabilityItem({
			workspace_id: opts.workspaceId,
			source_node_id: anchorId,
			kind,
			holder: opts.role || "worker",
			verb: "verified",
			object: fact.title,
			value_summary: fact.value,
			evidence: fact.evidence_ref || `run:${opts.runId}`,
			verified: Boolean(fact.verified),
			status: "active",
		});

		const nodeType = fact.kind === "vuln" || fact.kind === "finding" ? "finding" : "analysis";
		const requestedStatus = fact.verified ? "confirmed" : "hypothesis";
		const effectiveStatus =
			nodeType === "finding"
				? evaluateFindingEvidence({
						nodeType,
						requestedStatus,
						workspaceId: opts.workspaceId,
						sessionId: opts.sessionId ?? null,
						artifactPath: fact.evidence_ref,
						reproCmd: fact.evidence_ref,
						bodyMd: `${fact.value}\n${fact.evidence_ref || ""}`,
					}).effectiveStatus
				: requestedStatus;
		const factNodeId = makeBoardNodeId("fact", opts.workspaceId, `${opts.sessionId || ""}:${fact.title}`);
		upsertOpsNode({
			id: factNodeId,
			workspace_id: opts.workspaceId,
			session_id: opts.sessionId ?? null,
			owner_leader_id: opts.ownerLeaderId ?? null,
			node_type: nodeType,
			subtype: kind,
			label: fact.title,
			status: effectiveStatus,
			summary: `${fact.value}${fact.evidence_ref ? ` (ref: ${fact.evidence_ref})` : ""}`.slice(0, 240),
			body_md: [
				`### Verified Fact (${kind})`,
				`- **精确值**: \`${fact.value}\``,
				fact.evidence_ref ? `- **证据/产物路径**: \`${fact.evidence_ref}\`` : "",
				`- **来源 Worker**: \`${opts.role}\` (\`${opts.runId}\`)`,
			]
				.filter(Boolean)
				.join("\n"),
			domain_payload_json: JSON.stringify({
				extracted_data: { value: fact.value, evidence_ref: fact.evidence_ref || "" },
				source_ref: fact.evidence_ref || "",
			}),
			meta: { reportedByRunId: opts.runId, source: "structured_report" },
		});
		if (anchorId && anchorId !== factNodeId) {
			upsertOpsEdge({
				workspace_id: opts.workspaceId,
				source_id: anchorId,
				target_id: factNodeId,
				relation: nodeType === "finding" ? "proves" : "discovers",
				label: kind,
			});
		}
		appliedFacts += 1;
	}

	if (opts.report.artifacts.length > 0) {
		for (const art of opts.report.artifacts.slice(0, 8)) {
			upsertCapabilityItem({
				workspace_id: opts.workspaceId,
				source_node_id: anchorId,
				kind: "other",
				holder: opts.role || "worker",
				verb: "produces_artifact",
				object: art.path,
				value_summary: art.desc || art.path,
				evidence: art.path,
				verified: true,
				status: "active",
			});
			appliedArtifacts += 1;
		}
	}

	for (const dead of opts.report.dead_ends.slice(0, 8)) {
		const deadId = makeBoardNodeId("dead", opts.workspaceId, `${opts.sessionId || ""}:${dead.hypothesis}`);
		upsertOpsNode({
			id: deadId,
			workspace_id: opts.workspaceId,
			session_id: opts.sessionId ?? null,
			owner_leader_id: opts.ownerLeaderId ?? null,
			node_type: "analysis",
			subtype: "dead_end",
			label: dead.hypothesis,
			status: "dead_end",
			summary: dead.why || "已证伪方向（请勿重复投入）",
			body_md: `### 已证伪假设\n${dead.hypothesis}\n\n### 实测依据\n${dead.why || "未复现"}\n\n- 来源 Worker: \`${opts.role}\` (\`${opts.runId}\`)`,
			meta: { reportedByRunId: opts.runId, source: "structured_report" },
		});
		if (anchorId && anchorId !== deadId) {
			upsertOpsEdge({
				workspace_id: opts.workspaceId,
				source_id: anchorId,
				target_id: deadId,
				relation: "rules_out",
				label: "死胡同",
			});
		}
		appliedDeadEnds += 1;
	}

	return {
		appliedFacts,
		appliedArtifacts,
		appliedDeadEnds,
		proposals: opts.report.next_proposals,
		boardRev: getWorkspaceBoardRev(opts.workspaceId),
	};
}

/**
 * Builds a concise Pass-by-Reference Layer 1+2 `<board_snapshot rev=R>` injected at Turn 0
 * when spawning any Leader or Worker so parallel agents share verified Facts, respect sibling
 * Intent locks, skip known Dead-Ends, and obey Human Hints.
 */
export function buildBoardSnapshotPrompt(
	workspaceId: string,
	opts?: {
		sessionId?: string | null;
		excludeRunId?: string | null;
		maxChars?: number;
	},
): { rev: number; text: string } {
	const rev = getWorkspaceBoardRev(workspaceId);
	const allNodes = listOpsNodesByWorkspace(workspaceId);
	const scopedNodes = opts?.sessionId
		? allNodes.filter(
				(n) =>
					!n.session_id ||
					n.session_id === opts.sessionId ||
					n.node_type === "finding" ||
					n.node_type === "asset" ||
					n.status === "dead_end" ||
					n.status === "false_positive" ||
					Boolean(n.claimed_by_run_id),
			)
		: allNodes;

	const caps = listCapabilitiesByWorkspace(workspaceId)
		.filter((c) => c.status === "active")
		.slice(0, 10);
	const siblingLocks = listActiveClaimedIntents(workspaceId, opts?.excludeRunId).slice(0, 8);
	const deadEnds = scopedNodes
		.filter(
			(n) =>
				n.status === "dead_end" ||
				n.status === "false_positive" ||
				n.human_verdict === "refuted",
		)
		.slice(0, 8);

	const activeHints: string[] = [];
	for (const node of scopedNodes) {
		for (const h of parseNodeHumanHints(node.human_hints_json)) {
			if (!h.active) continue;
			activeHints.push(`  - [${h.author.toUpperCase()} @ ${node.label} (${node.id})]: ${h.text}`);
			if (activeHints.length >= 6) break;
		}
		if (activeHints.length >= 6) break;
	}

	const sections: string[] = [];
	if (activeHints.length > 0) {
		sections.push("- **[最高优先级] 画布人工 Hint**：", ...activeHints);
	}
	if (caps.length > 0) {
		sections.push(
			"- **已证实共享 Facts & Artifacts（直接引用，勿重复探测）**：",
			...caps.map(
				(c) =>
					`  - [${c.id.slice(0, 10)}|${c.kind}] ${c.object}: ${c.value_summary || c.verb}${c.evidence ? ` (ref: ${c.evidence})` : ""}`,
			),
		);
	}
	if (siblingLocks.length > 0) {
		sections.push(
			"- **兄弟 Worker 已认领锁定中的 Intents（严禁重复撞车）**：",
			...siblingLocks.map(
				(n) => `  - [LOCKED by ${n.claimed_by_role || "worker"} (${n.claimed_by_run_id})] ${n.label} (${n.id})`,
			),
		);
	}
	if (deadEnds.length > 0) {
		sections.push(
			"- **已证伪死胡同 Dead-Ends（勿重复踩坑）**：",
			...deadEnds.map((n) => `  - [${n.id}] ${n.label}${n.summary ? ` — ${n.summary.slice(0, 90)}` : ""}`),
		);
	}

	if (sections.length === 0) {
		return { rev, text: "" };
	}

	const maxChars = opts?.maxChars ?? 1800;
	let body = [`<board_snapshot rev="${rev}">`, ...sections, "</board_snapshot>"].join("\n");
	if (body.length > maxChars) {
		body = `${body.slice(0, maxChars - 32)}\n...[truncated]\n</board_snapshot>`;
	}
	return { rev, text: body };
}

/**
 * Builds a minimal KV-Cache-safe `<board_delta>` containing ONLY changes since `sinceRev`,
 * intended to be appended to the tail `toolResult` of an active session without mutating
 * the static system prompt or historical user messages.
 */
export function buildBoardDeltaPrompt(
	workspaceId: string,
	sinceRev: number,
	opts?: {
		sessionId?: string | null;
		excludeRunId?: string | null;
		maxChars?: number;
	},
): { latestRev: number; text: string } {
	const delta = listBoardDeltaSince(workspaceId, sinceRev, { sessionId: opts?.sessionId });
	if (delta.latestRev <= sinceRev) {
		return { latestRev: delta.latestRev, text: "" };
	}

	const lines: string[] = [];
	for (const c of delta.capabilities.slice(0, 6)) {
		if (c.status !== "active") continue;
		lines.push(
			`- [NEW FACT ${c.id.slice(0, 10)}|${c.kind}] ${c.object}: ${c.value_summary || c.verb}${c.evidence ? ` (ref: ${c.evidence})` : ""}`,
		);
	}

	for (const n of delta.nodes.slice(0, 8)) {
		if (n.claimed_by_run_id && n.claimed_by_run_id !== opts?.excludeRunId) {
			lines.push(`- [INTENT LOCKED] ${n.label} (${n.id}) 已由 ${n.claimed_by_role || "worker"} 认领，勿撞车`);
		} else if (n.status === "dead_end" || n.status === "false_positive" || n.human_verdict === "refuted") {
			lines.push(`- [DEAD_END] ${n.label} (${n.id}): ${n.summary || "已证伪"}`);
		} else if (n.node_type === "finding" && (n.status === "confirmed" || n.status === "verified_poc")) {
			lines.push(`- [VERIFIED FINDING] ${n.label} (${n.id}): ${n.summary.slice(0, 120)}`);
		}
		const hints = parseNodeHumanHints(n.human_hints_json).filter((h) => h.active);
		if (hints.length > 0) {
			const latestHint = hints[hints.length - 1];
			lines.push(`- [HUMAN HINT @ ${n.label} (${n.id})]: ${latestHint.text}`);
		}
	}

	if (lines.length === 0) {
		return { latestRev: delta.latestRev, text: "" };
	}

	const maxChars = opts?.maxChars ?? 1200;
	let text = [`<board_delta from="${sinceRev}" to="${delta.latestRev}">`, ...lines, "</board_delta>"].join("\n");
	if (text.length > maxChars) {
		text = `${text.slice(0, maxChars - 28)}\n...[truncated]\n</board_delta>`;
	}
	return { latestRev: delta.latestRev, text };
}

export interface HintChainRouteDecision {
	routeType: "owning_leader" | "main_session" | "planner_root";
	nodeId: string;
	nodeLabel: string;
	ownerLeaderId: string | null;
	activeWorkerRunId: string | null;
	activeWorkerRole: string | null;
	boardRev: number;
	envelopeMessage: string;
}

/**
 * Deterministic (<5ms, 0 LLM tokens) Chain-of-Command Hint Router:
 * Resolves a canvas node's owning Leader & active Worker by walking `owner_leader_id`
 * and parent edges so human Hints and Deep-Dive requests never bypass the command chain.
 */
export function resolveCanvasHintCommandChain(
	workspaceId: string,
	nodeId: string,
	hintText: string,
	action: "hint" | "deep_dive" | "verdict" = "hint",
): HintChainRouteDecision | null {
	const node = getOpsNodeById(nodeId);
	if (!node || node.workspace_id !== workspaceId) return null;

	const edges = listOpsEdgesByWorkspace(workspaceId);
	const incoming = new Map<string, string[]>();
	for (const e of edges) {
		const list = incoming.get(e.target_id) ?? [];
		list.push(e.source_id);
		incoming.set(e.target_id, list);
	}

	let ownerLeaderId: string | null = node.owner_leader_id || null;
	if (!ownerLeaderId) {
		const visited = new Set<string>([node.id]);
		const queue = [...(incoming.get(node.id) ?? [])];
		while (queue.length > 0 && !ownerLeaderId) {
			const pid = queue.shift()!;
			if (visited.has(pid)) continue;
			visited.add(pid);
			const pNode = getOpsNodeById(pid);
			if (!pNode) continue;
			if (pNode.owner_leader_id) {
				ownerLeaderId = pNode.owner_leader_id;
				break;
			}
			if (pNode.subtype === "leader" || pNode.node_type === "leader") {
				ownerLeaderId = pNode.subagent_run_id || pNode.id;
				break;
			}
			for (const grand of incoming.get(pid) ?? []) {
				if (!visited.has(grand)) queue.push(grand);
			}
		}
	}

	const activeWorkerRunId = node.claimed_by_run_id || node.subagent_run_id || null;
	const activeWorkerRole = node.claimed_by_role || null;
	const boardRev = getWorkspaceBoardRev(workspaceId);

	const routeType: HintChainRouteDecision["routeType"] =
		node.node_type === "scope"
			? "planner_root"
			: ownerLeaderId && ownerLeaderId !== activeWorkerRunId
				? "owning_leader"
				: "main_session";

	const actionTitle =
		action === "deep_dive"
			? "画布深挖/拆分支指令"
			: action === "verdict"
				? "画布人工裁决"
				: "画布人工 Hint";

	const workerLine = activeWorkerRunId
		? `- 关联运行中 Worker: \`${activeWorkerRunId}\`${activeWorkerRole ? ` (${activeWorkerRole})` : ""}`
		: "- 当前无锁定运行中 Worker";

	const guidance =
		action === "deep_dive"
			? "请以指挥官视角评估此节点成果，决定拆出 1~2 个子分支并派新 Worker 深挖（必要时上报跨方向新 Leader），不要把脏活堆回主上下文。"
			: activeWorkerRunId
				? "请先由你（Leader）评估该指令：若属战术微调，请用 `steer_subagent` 转发给该 Worker；若需改方向或止损，请 `abort_subagent` 换路或拆新分支。"
				: "请优先响应此画布指令，并同步推进对应分支。";

	const envelopeMessage = [
		`[${actionTitle} | 经 Planner 路由 → ${routeType} | board_rev=${boardRev}]`,
		`- 目标节点: ${node.label} (\`${node.id}\`, type=${node.node_type}, status=${node.status})`,
		workerLine,
		`- 指令内容: ${hintText}`,
		`- 调度要求: ${guidance}`,
	].join("\n");

	return {
		routeType,
		nodeId: node.id,
		nodeLabel: node.label,
		ownerLeaderId,
		activeWorkerRunId,
		activeWorkerRole,
		boardRev,
		envelopeMessage,
	};
}

/**
 * Ultra-compact 6-field Board commit tool so Workers and Leaders can publish verified Facts
 * or Dead-Ends mid-run (triggering immediate `<board_delta>` sync to siblings within 1 turn)
 * without re-introducing bloated 25-parameter canvas schemas.
 */
export function createBoardCommitTool(opts: {
	workspaceId: string;
	sessionId?: string | null;
	ownerLeaderId?: string | null;
	parentNodeId?: string | null;
	runId?: string | null;
	role?: string;
	opsGraph: OpsGraphManager;
	broadcast?: (event: unknown) => void;
}): ToolDefinition {
	return defineTool({
		name: "board_commit_fact",
		label: "同步关键发现到共享 Board",
		description:
			"将刚验证的精确 Fact（密钥/偏移/凭据/入口/核心函数/产物路径）或已证伪的 Dead-End 立即写入共享 Board，1 轮内同步给 Leader 与所有兄弟 Worker（避免重复踩坑与信息丢失）。",
		parameters: Type.Object({
			kind: Type.String({
				description: "key | credential | offset | endpoint | symbol | primitive | dead_end | other",
			}),
			title: Type.String({ description: "Short 6-30 char title." }),
			value: Type.String({ description: "Exact value, address, path, or refutation reason (no fluff)." }),
			evidence_ref: Type.Optional(
				Type.String({ description: "Artifact file path, command, or file:line reference." }),
			),
			verified: Type.Optional(Type.Boolean({ description: "True if verified by real execution (default true)." })),
			parent_node_id: Type.Optional(Type.String({ description: "Optional parent Board node ID." })),
		}),
		async execute(_id, params) {
			const isDeadEnd = params.kind.trim().toLowerCase() === "dead_end";
			const report: WorkerStructuredReport = isDeadEnd
				? {
						outcome: "partial",
						facts: [],
						artifacts: [],
						dead_ends: [{ hypothesis: params.title, why: params.value }],
						next_proposals: [],
					}
				: {
						outcome: "breakthrough",
						facts: [
							{
								kind: params.kind,
								title: params.title,
								value: params.value,
								evidence_ref: params.evidence_ref,
								verified: params.verified !== false,
							},
						],
						artifacts: [],
						dead_ends: [],
						next_proposals: [],
					};

			const applied = applyWorkerStructuredReportToBoard({
				workspaceId: opts.workspaceId,
				sessionId: opts.sessionId,
				parentNodeId: params.parent_node_id?.trim() || opts.parentNodeId,
				ownerLeaderId: opts.ownerLeaderId,
				runId: opts.runId || opts.sessionId || "main",
				role: opts.role || "worker",
				report,
				opsGraph: opts.opsGraph,
			});

			if (opts.broadcast) {
				const graph = opts.opsGraph.getWorkspaceGraph(opts.workspaceId);
				opts.broadcast({
					type: "ops_graph_updated",
					workspaceId: opts.workspaceId,
					sessionId: opts.sessionId ?? undefined,
					graph,
					boardRev: applied.boardRev,
					source: "board_commit",
				});
			}

			return {
				content: [
					{
						type: "text",
						text: `已同步至共享 Board (rev=${applied.boardRev})：${isDeadEnd ? "[DEAD_END]" : `[${params.kind}]`} ${params.title}。`,
					},
				],
				details: { ok: true, boardRev: applied.boardRev, isDeadEnd },
			};
		},
	}) as unknown as ToolDefinition;
}
