import * as crypto from "node:crypto";
import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import {
	type OpsNodeRow,
	getOpsNodeById,
	getWorkspaceById,
	getWorkspaceBoardRev,
	listBoardDeltaSince,
	listOpsBoardFacts,
	listOpsEdgesByWorkspace,
	upsertOpsEdge,
	upsertOpsNode,
} from "./db.js";
import {
	getBoardFactFilePath,
	parseNodeMeta,
	readBoardFactMirror,
	syncBoardFactMirror,
} from "./agent-tree/board-mirror.js";
import { parseNodeHumanHints } from "./graph-projection.js";
import type { OpsGraphManager } from "./ops-graph.js";

export type BoardFactKind =
	| "host"
	| "service"
	| "cred"
	| "vuln"
	| "loot"
	| "flag"
	| "dead_end"
	| "hypothesis"
	| "help";
export type BoardClosureState = "confirmed" | "ruled_out" | "open_proof_gap";
export type BoardFlagStatus = "recorded" | "submitted" | "rejected";

const BOARD_FACT_KINDS: BoardFactKind[] = [
	"host",
	"service",
	"cred",
	"vuln",
	"loot",
	"flag",
	"dead_end",
	"hypothesis",
	"help",
];
const LEGACY_FACT_KIND_MAP: Record<string, BoardFactKind> = {
	key: "loot",
	credential: "cred",
	password: "cred",
	offset: "loot",
	endpoint: "service",
	symbol: "loot",
	primitive: "loot",
	other: "loot",
	finding: "vuln",
	exploit: "vuln",
	vulnerability: "vuln",
	deadend: "dead_end",
};
const BOARD_CLOSURE_STATES: BoardClosureState[] = ["confirmed", "ruled_out", "open_proof_gap"];
const BOARD_FLAG_STATUSES: BoardFlagStatus[] = ["recorded", "submitted", "rejected"];

export function normalizeBoardFactKind(raw?: string | null): BoardFactKind {
	const clean = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
	if (BOARD_FACT_KINDS.includes(clean as BoardFactKind)) return clean as BoardFactKind;
	return LEGACY_FACT_KIND_MAP[clean] ?? "loot";
}

export function normalizeClosureState(raw: unknown, kind: BoardFactKind, verified?: boolean): BoardClosureState {
	const clean = String(raw || "").trim().toLowerCase();
	if (BOARD_CLOSURE_STATES.includes(clean as BoardClosureState)) return clean as BoardClosureState;
	if (kind === "dead_end") return "ruled_out";
	if (kind === "hypothesis" || kind === "help") return "open_proof_gap";
	if (verified === false) return "open_proof_gap";
	return "confirmed";
}

export function normalizeFlagStatus(raw: unknown): BoardFlagStatus {
	const clean = String(raw || "").trim().toLowerCase();
	return BOARD_FLAG_STATUSES.includes(clean as BoardFlagStatus) ? (clean as BoardFlagStatus) : "recorded";
}

export interface BoardFactCommitResult {
	nodeId: string;
	node: OpsNodeRow;
	edge?: ReturnType<typeof upsertOpsEdge>;
	factPath: string;
	boardRev: number;
	kind: BoardFactKind;
	closureState: BoardClosureState;
	flagStatus?: BoardFlagStatus;
}

export interface BoardFactCommitOptions {
	workspaceId: string;
	sessionId?: string | null;
	parentNodeId?: string | null;
	ownerLeaderId?: string | null;
	runId?: string | null;
	role?: string;
	kind: string;
	title: string;
	description?: string;
	/** Legacy abbreviated alias for description. */
	value?: string;
	doc?: string;
	tags?: string[];
	verified?: boolean;
	closureState?: string;
	flagStatus?: string;
	artifacts?: string[];
	opsGraph?: OpsGraphManager;
	broadcast?: (event: unknown) => void;
}

function compactSingleLine(value: unknown, max = 800): string {
	return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function factNodeType(kind: BoardFactKind): string {
	if (kind === "host" || kind === "service") return "asset";
	if (kind === "vuln" || kind === "cred" || kind === "loot" || kind === "flag") return "finding";
	return "analysis";
}

function factRelation(kind: BoardFactKind): string {
	if (kind === "dead_end") return "rules_out";
	if (kind === "hypothesis") return "tests";
	if (kind === "help") return "requests_help";
	if (kind === "flag") return "captures";
	if (kind === "vuln") return "proves";
	if (kind === "cred") return "discovers";
	return "records";
}

/**
 * Single authoritative board-fact writer:
 * SQLite ops_nodes/ops_edges -> disk mirror (INDEX.md + facts/<nodeId>.md) -> ops_graph_delta broadcast.
 */
export function commitBoardFact(opts: BoardFactCommitOptions): BoardFactCommitResult {
	const ws = getWorkspaceById(opts.workspaceId);
	if (!ws) throw new Error(`Workspace not found: ${opts.workspaceId}`);
	const kind = normalizeBoardFactKind(opts.kind);
	const title = compactSingleLine(opts.title, 120) || `${kind} fact`;
	const description = compactSingleLine(opts.description ?? opts.value ?? opts.title, 800);
	const doc = typeof opts.doc === "string" ? opts.doc : "";
	const closureState = normalizeClosureState(opts.closureState, kind, opts.verified);
	const flagStatus = kind === "flag" ? normalizeFlagStatus(opts.flagStatus) : undefined;
	const nodeType = factNodeType(kind);
	const tags = Array.from(new Set((opts.tags ?? []).map((t) => compactSingleLine(t, 48)).filter(Boolean))).slice(0, 16);
	const seed = `${opts.workspaceId}:${opts.sessionId || ""}:${opts.runId || opts.role || "root"}:${kind}:${title.toLowerCase()}`;
	const nodeId = makeBoardNodeId("fact", opts.workspaceId, seed);
	const existing = getOpsNodeById(nodeId);
	const effectiveStatus =
		closureState === "ruled_out" && kind === "dead_end" ? "dead_end" : closureState;
	const artifacts = (opts.artifacts ?? []).map((a) => String(a || "").trim()).filter(Boolean).slice(0, 24);
	const meta = {
		...parseNodeMeta(existing),
		fact: true,
		kind,
		title,
		description,
		closure_state: closureState,
		...(flagStatus ? { flag_status: flagStatus } : {}),
		tags,
		runId: opts.runId ?? opts.sessionId ?? null,
		role: opts.role || null,
		...(artifacts.length > 0 ? { artifacts } : {}),
	};
	const node = upsertOpsNode({
		id: nodeId,
		workspace_id: opts.workspaceId,
		session_id: opts.sessionId ?? existing?.session_id ?? null,
		owner_leader_id: opts.ownerLeaderId ?? existing?.owner_leader_id ?? null,
		subagent_run_id: opts.runId ?? existing?.subagent_run_id ?? null,
		node_type: nodeType,
		subtype: kind,
		label: title,
		status: effectiveStatus,
		summary: description,
		body_md: doc,
		meta,
		domain_payload_json: JSON.stringify({
			extracted_data: { description, ...(artifacts.length ? { artifacts } : {}) },
			...(artifacts[0] ? { source_ref: artifacts[0] } : {}),
			doc_excerpt: doc.slice(0, 240),
		}),
	});

	opts.opsGraph?.ensureScopeNodes(opts.workspaceId);
	let edge: ReturnType<typeof upsertOpsEdge> | undefined;
	let anchorId = opts.parentNodeId?.trim() || opts.opsGraph?.getScopeRootId(opts.workspaceId) || "";
	if (anchorId) {
		const anchor = getOpsNodeById(anchorId);
		if (!anchor || anchor.workspace_id !== opts.workspaceId || anchor.id === nodeId) anchorId = "";
	}
	if (anchorId) {
		edge = upsertOpsEdge({
			workspace_id: opts.workspaceId,
			source_id: anchorId,
			target_id: nodeId,
			relation: factRelation(kind),
			label: kind,
		});
	}

	const mirror = syncBoardFactMirror(opts.workspaceId, nodeId);
	const factPath = mirror.factPath ?? getBoardFactFilePath(ws.root_dir, nodeId);
	const boardRev = getWorkspaceBoardRev(opts.workspaceId);
	if (opts.broadcast) {
		// 1ms fan-out: compact delta first (canvas updates at 0 LLM cost), then a domain signal for Root observers.
		opts.broadcast({
			type: "ops_graph_delta",
			workspaceId: opts.workspaceId,
			patch: {
				upsertNodes: [node],
				...(edge ? { upsertEdges: [edge] } : {}),
			},
			boardRev,
			source: "board_commit_fact",
		});
		opts.broadcast({
			type: "board_fact_committed",
			workspaceId: opts.workspaceId,
			sessionId: opts.sessionId ?? node.session_id ?? null,
			nodeId,
			kind,
			title,
			closureState,
			...(flagStatus ? { flagStatus } : {}),
			runId: opts.runId ?? null,
			boardRev,
		});
	}
	return { nodeId, node, edge, factPath, boardRev, kind, closureState, flagStatus };
}

export function recallBoardFacts(workspaceId: string, query: string, limit = 6): OpsNodeRow[] {
	const needle = compactSingleLine(query, 200).toLowerCase();
	if (!needle) return [];
	const tokens = Array.from(new Set(needle.split(/\s+/).filter((t) => t.length > 0)));
	const scored: Array<{ node: OpsNodeRow; score: number }> = [];
	for (const node of listOpsBoardFacts(workspaceId)) {
		const meta = parseNodeMeta(node);
		const title = node.label.toLowerCase();
		const desc = (node.summary || String(meta.description || "")).toLowerCase();
		const tags = (Array.isArray(meta.tags) ? meta.tags.join(" ") : String(meta.tags || "")).toLowerCase();
		let score = 0;
		if (title.includes(needle)) score += 40;
		if (desc.includes(needle)) score += 22;
		if (tags.includes(needle)) score += 28;
		for (const tok of tokens) {
			if (title.includes(tok)) score += 10;
			if (desc.includes(tok)) score += 6;
			if (tags.includes(tok)) score += 8;
		}
		if (score > 0) scored.push({ node, score });
	}
	scored.sort((a, b) => b.score - a.score || b.node.updated_at - a.node.updated_at);
	return scored.slice(0, Math.max(1, Math.min(20, Math.floor(limit)))).map((s) => s.node);
}

export function readBoardFactDoc(nodeId: string): { node: OpsNodeRow; doc: string; mirrorPath?: string } | null {
	const node = getOpsNodeById(nodeId);
	if (!node) return null;
	const ws = getWorkspaceById(node.workspace_id);
	const mirrorPath = ws ? getBoardFactFilePath(ws.root_dir, node.id) : undefined;
	let doc = node.body_md || "";
	if (!doc && ws) {
		const disk = readBoardFactMirror(ws.root_dir, node.id);
		if (disk) doc = disk;
	}
	return { node, doc, ...(mirrorPath ? { mirrorPath } : {}) };
}

function makeBoardNodeId(prefix: string, workspaceId: string, seed: string): string {
	return `${prefix}_${crypto
		.createHash("sha1")
		.update(`${workspaceId}:${seed.toLowerCase()}`)
		.digest("hex")
		.slice(0, 12)}`;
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
				? "请先由你评估该指令：若属战术微调，请用 `send_message` 转发给该 Worker；若需改方向或止损，请 `interrupt_agent` 中止其当前轮次或拆新分支。"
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
			"将已验证事实写入共享黑板三层文档：title 上画布、description 注入摘要、可选 doc 保存精确命令/回包/产物路径（不默认预注入）。同步落 SQLite 与 .secdeck/board/facts/<id>.md，并广播 ops_graph_delta。",
		parameters: Type.Object({
			kind: Type.String({
				description: "host | service | cred | vuln | loot | flag | dead_end | hypothesis | help",
			}),
			title: Type.String({ description: "2~10 字短标题，上画布节点卡片。" }),
			description: Type.Optional(Type.String({ description: "1 句话关键证据摘要（≤4000 字符快照的默认信息来源）。" })),
			value: Type.Optional(Type.String({ description: "旧版参数别名；与 description 等价。" })),
			doc: Type.Optional(Type.String({ description: "可选完整 Markdown：精确命令、回包、artifact 路径；按需 board_doc 读取。" })),
			closure_state: Type.Optional(
				Type.String({ description: "confirmed | ruled_out | open_proof_gap（默认按 kind/verified 推断）" }),
			),
			flag_status: Type.Optional(Type.String({ description: "仅 flag：recorded | submitted | rejected" })),
			tags: Type.Optional(Type.Array(Type.String(), { description: "可选检索标签。" })),
			artifacts: Type.Optional(Type.Array(Type.String(), { description: "可选产物文件路径列表。" })),
			evidence_ref: Type.Optional(
				Type.String({ description: "Artifact file path, command, or file:line reference." }),
			),
			verified: Type.Optional(Type.Boolean({ description: "True if verified by real execution (default true)." })),
			parent_node_id: Type.Optional(Type.String({ description: "Optional parent Board node ID." })),
		}),
		async execute(_id, params) {
			const description = params.description ?? params.value ?? params.title;
			const doc =
				params.doc ??
				(params.evidence_ref ? `- evidence_ref: \`${params.evidence_ref}\`` : undefined);
			const res = commitBoardFact({
				workspaceId: opts.workspaceId,
				sessionId: opts.sessionId,
				parentNodeId: params.parent_node_id?.trim() || opts.parentNodeId,
				ownerLeaderId: opts.ownerLeaderId ?? null,
				runId: opts.runId ?? null,
				role: opts.role || "worker",
				kind: params.kind,
				title: params.title,
				description,
				doc,
				tags: params.tags,
				artifacts: params.artifacts,
				verified: params.verified,
				closureState: params.closure_state,
				flagStatus: params.flag_status,
				opsGraph: opts.opsGraph,
				broadcast: opts.broadcast,
			});
			return {
				content: [
					{
						type: "text",
						text: `已双落盘共享 Board (rev=${res.boardRev})：${res.nodeId} [${res.kind}/${res.closureState}${res.flagStatus ? `/${res.flagStatus}` : ""}] ${params.title} → ${res.factPath}`,
					},
				],
				details: {
					ok: true,
					nodeId: res.nodeId,
					boardRev: res.boardRev,
					factPath: res.factPath,
					kind: res.kind,
					closureState: res.closureState,
					flagStatus: res.flagStatus,
					isDeadEnd: res.kind === "dead_end",
					node: res.node,
				},
			};
		},
	}) as unknown as ToolDefinition;
}

function resolveBoardToolWorkspace(opts: { workspaceId: string } | string): string {
	return typeof opts === "string" ? opts : opts.workspaceId;
}

/** Deterministic keyword/substring retrieval over title/description/tags — zero LLM cost. */
export function createBoardRecallTool(opts: { workspaceId: string } | string): ToolDefinition {
	const workspaceId = resolveBoardToolWorkspace(opts);
	return defineTool({
		name: "board_recall",
		label: "检索共享 Board",
		description:
			"确定性关键词/子串检索共享黑板 Facts（title/description/tags），返回匹配的节点 ID；完整 doc 用 board_doc(node_id) 按需读取。",
		parameters: Type.Object({
			query: Type.String({ description: "关键词或子串（中文/英文均可）" }),
			limit: Type.Optional(Type.Number({ description: "最多返回条数（默认 6，最大 20）" })),
		}),
		async execute(_id, params) {
			const hits = recallBoardFacts(workspaceId, params.query, params.limit ?? 6);
			const lines = hits.map((n) => {
				const m = parseNodeMeta(n);
				return `- ${n.id} [${m.kind || n.subtype}/${m.closure_state || n.status}] ${n.label}: ${n.summary}`;
			});
			return {
				content: [{ type: "text", text: hits.length > 0 ? lines.join("\n") : "未命中共享 Board Facts。" }],
				details: { ids: hits.map((n) => n.id), count: hits.length },
			};
		},
	}) as unknown as ToolDefinition;
}

export function createBoardDocTool(opts?: { workspaceId?: string } | string): ToolDefinition {
	const workspaceId = typeof opts === "string" ? opts : opts?.workspaceId;
	return defineTool({
		name: "board_doc",
		label: "读取 Fact 完整文档",
		description: "按节点 ID 读取共享黑板 Fact 的完整 doc Markdown（与直接 read .secdeck/board/facts/<id>.md 等价）。",
		parameters: Type.Object({
			node_id: Type.String({ description: "board_recall 或画布返回的节点 ID" }),
		}),
		async execute(_id, params): Promise<any> {
			const res = readBoardFactDoc(params.node_id);
			if (!res || (workspaceId && res.node.workspace_id !== workspaceId)) {
				return {
					content: [{ type: "text", text: `Board node not found: ${params.node_id}` }],
					details: { ok: false, nodeId: params.node_id },
					isError: true,
				};
			}
			const meta = parseNodeMeta(res.node);
			return {
				content: [
					{
						type: "text",
						text: `# ${res.node.label}\nkind=${meta.kind || res.node.subtype} closure=${meta.closure_state || res.node.status}\n${res.doc || "_(no doc)_"}`,
					},
				],
				details: { ok: true, nodeId: res.node.id, doc: res.doc, mirrorPath: res.mirrorPath, node: res.node },
			};
		},
	}) as unknown as ToolDefinition;
}
