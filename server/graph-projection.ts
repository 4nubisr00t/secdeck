import {
	type OpsEdgeRow,
	type OpsNodeRow,
	type SubagentRunRow,
	db,
	defaultScopeRootId,
	getScopeSummaryCounts,
	listChildScopes,
	listOpsEdgesByWorkspace,
	listOpsNodesByWorkspace,
} from "./db.js";
import { parseNodeMeta } from "./agent-tree/board-mirror.js";
import type { HumanVerdict, NodeHintItem } from "./types-canvas.js";

export interface BranchProjectionOptions {
	maxFacts?: number;
	maxFindings?: number;
	/** Battle-room scope to project (defaults to anchor node scope, else workspace scope_root). */
	scopeId?: string | null;
	/** When present, project only this session's branches/facts (plus the shared workspace scope_root). */
	sessionId?: string | null;
}

export interface BranchProjectionHint extends NodeHintItem {
	nodeId: string;
	nodeLabel: string;
}

export interface BranchProjectionNode {
	id: string;
	node_type: string;
	label: string;
	status: string;
	summary: string;
	human_verdict: HumanVerdict;
	human_hints: NodeHintItem[];
	domain_payload: Record<string, unknown>;
}

export interface BranchSiblingRun {
	runId: string;
	role: string;
	anchorNodeId: string | null;
	branchNodeId: string | null;
	task: string;
	taskSummary: string;
	startedAt: number;
}

export interface BranchProjection {
	workspaceId: string;
	anchorNodeId: string | null;
	ancestors: BranchProjectionNode[];
	relatedNodes: BranchProjectionNode[];
	relatedFacts: BranchProjectionNode[];
	findings: BranchProjectionNode[];
	relatedFindings: BranchProjectionNode[];
	activeSiblingBranches: BranchSiblingRun[];
	activeHints: BranchProjectionHint[];
	scopeId: string;
	handoffFacts: BranchProjectionNode[];
	childScopePointers: string[];
	limits: {
		maxFacts: number;
		maxFindings: number;
	};
}

const DEFAULT_MAX_FACTS = 12;
const DEFAULT_MAX_FINDINGS = 8;

function clampLimit(value: number | undefined, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
	return Math.floor(value);
}

export function parseNodeHumanHints(raw: string | null | undefined): NodeHintItem[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		const hints: NodeHintItem[] = [];
		for (const item of parsed) {
			if (!item || typeof item !== "object") continue;
			const record = item as Record<string, unknown>;
			const text = typeof record.text === "string" ? record.text : "";
			if (!text) continue;
			hints.push({
				id: typeof record.id === "string" ? record.id : "",
				text,
				author: record.author === "planner" ? "planner" : "human",
				created_at: typeof record.created_at === "number" ? record.created_at : 0,
				active: record.active === true,
			});
		}
		return hints;
	} catch {
		return [];
	}
}

export function parseNodeDomainPayload(raw: string | null | undefined): Record<string, unknown> {
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch (err) {
		console.warn("[graph-projection] ignored malformed node domain payload", err instanceof Error ? err.message : String(err));
	}
	return {};
}

function toProjectionNode(node: OpsNodeRow): BranchProjectionNode {
	return {
		id: node.id,
		node_type: node.node_type,
		label: node.label,
		status: node.status,
		summary: node.summary,
		human_verdict: node.human_verdict,
		human_hints: parseNodeHumanHints(node.human_hints_json),
		domain_payload: parseNodeDomainPayload(node.domain_payload_json),
	};
}

function summarizeTask(task: string): string {
	const compact = task.replace(/\s+/g, " ").trim();
	return compact.length > 160 ? `${compact.slice(0, 157)}...` : compact;
}

function listRunningSubagentRuns(workspaceId: string, sessionId?: string | null): SubagentRunRow[] {
	try {
		const rows = sessionId
			? (db
					.prepare(
						"SELECT * FROM subagent_runs WHERE workspace_id = ? AND parent_session_id = ? AND status IN ('running', 'waiting_children') ORDER BY started_at DESC",
					)
					.all(workspaceId, sessionId) as unknown as Array<Record<string, unknown>>)
			: (db
					.prepare(
						"SELECT * FROM subagent_runs WHERE workspace_id = ? AND status IN ('running', 'waiting_children') ORDER BY started_at DESC",
					)
					.all(workspaceId) as unknown as Array<Record<string, unknown>>);
		return rows.map((row) => ({ ...row }) as unknown as SubagentRunRow);
	} catch {
		return [];
	}
}

export function buildBranchProjection(
	workspaceId: string,
	anchorNodeId?: string | null,
	opts?: BranchProjectionOptions,
): BranchProjection {
	const maxFacts = clampLimit(opts?.maxFacts, DEFAULT_MAX_FACTS);
	const maxFindings = clampLimit(opts?.maxFindings, DEFAULT_MAX_FINDINGS);
	const sessionId = typeof opts?.sessionId === "string" && opts.sessionId.trim() ? opts.sessionId.trim() : null;

	const allNodes = listOpsNodesByWorkspace(workspaceId);
	const nodes = sessionId
		? allNodes.filter((n) => n.session_id === sessionId || (n.node_type === "scope" && !n.parent_scope_id))
		: allNodes;
	const visibleNodeIds = new Set(nodes.map((n) => n.id));
	const edges = listOpsEdgesByWorkspace(workspaceId).filter(
		(e) => visibleNodeIds.has(e.source_id) && visibleNodeIds.has(e.target_id),
	);
	const nodeMap = new Map<string, OpsNodeRow>();
	for (const node of nodes) nodeMap.set(node.id, node);

	const anchorId = anchorNodeId?.trim() || null;
	const anchorNode = anchorId ? nodeMap.get(anchorId) : undefined;
	const scopeId =
		opts?.scopeId?.trim() || anchorNode?.scope_id || defaultScopeRootId(workspaceId);
	const scopeNode = nodeMap.get(scopeId);
	const scopeMeta = scopeNode ? parseNodeMeta(scopeNode) : {};
	const linkIds = new Set<string>();
	for (const key of ["handoffFactIds", "transferredFactIds"]) {
		const list = (scopeMeta as Record<string, unknown>)[key];
		if (Array.isArray(list)) for (const id of list) if (typeof id === "string" && id) linkIds.add(id);
	}
	const isVisibleNode = (node: OpsNodeRow, meta = parseNodeMeta(node)): boolean =>
		node.scope_id === scopeId || linkIds.has(node.id) || meta.visibility === "global";

	// ── 1. Ancestor lineage (root -> anchor), cycle-safe reverse BFS ──
	let ancestors: BranchProjectionNode[] = [];
	let ancestorIds = new Set<string>();
	if (anchorNode) {
		const incoming = new Map<string, string[]>();
		for (const edge of edges) {
			if (!nodeMap.has(edge.source_id) || !nodeMap.has(edge.target_id)) continue;
			const parents = incoming.get(edge.target_id) ?? [];
			parents.push(edge.source_id);
			incoming.set(edge.target_id, parents);
		}
		const distance = new Map<string, number>();
		distance.set(anchorNode.id, 0);
		const queue: string[] = [anchorNode.id];
		for (let i = 0; i < queue.length; i += 1) {
			const current = queue[i];
			const currentDist = distance.get(current) ?? 0;
			for (const parentId of incoming.get(current) ?? []) {
				if (distance.has(parentId)) continue;
				if (!nodeMap.has(parentId)) continue;
				distance.set(parentId, currentDist + 1);
				queue.push(parentId);
			}
		}
		const ordered = [...distance.keys()]
			.map((id) => nodeMap.get(id))
			.filter((node): node is OpsNodeRow => Boolean(node));
		ordered.sort((a, b) => {
			const distA = distance.get(a.id) ?? 0;
			const distB = distance.get(b.id) ?? 0;
			if (distA !== distB) return distB - distA; // root-side (farthest) first
			if (a.created_at !== b.created_at) return a.created_at - b.created_at;
			return a.id.localeCompare(b.id);
		});
		ancestors = ordered.map(toProjectionNode);
		ancestorIds = new Set(ordered.map((node) => node.id));
	}

	// ── 2. Related downstream / linked asset context + findings ──
	const neighborIds = new Set<string>();
	const connectedFindingIds = new Set<string>();
	if (anchorNode) {
		for (const edge of edges) {
			if (!nodeMap.has(edge.source_id) || !nodeMap.has(edge.target_id)) continue;
			if (edge.source_id === anchorNode.id) {
				const target = nodeMap.get(edge.target_id);
				if (
					target &&
					target.id !== anchorNode.id &&
					!ancestorIds.has(target.id) &&
					target.node_type !== "scope" &&
					isVisibleNode(target)
				) {
					neighborIds.add(target.id);
				}
			}
			const sourceInChain = ancestorIds.has(edge.source_id);
			const targetInChain = ancestorIds.has(edge.target_id);
			if (!sourceInChain && !targetInChain) continue;
			const sourceNode = nodeMap.get(edge.source_id);
			const targetNode = nodeMap.get(edge.target_id);
			if (sourceNode?.node_type === "finding") connectedFindingIds.add(sourceNode.id);
			if (targetNode?.node_type === "finding") connectedFindingIds.add(targetNode.id);
			const otherId =
				sourceInChain && !targetInChain
					? edge.target_id
					: targetInChain && !sourceInChain
						? edge.source_id
						: null;
			if (!otherId || ancestorIds.has(otherId)) continue;
			const other = nodeMap.get(otherId);
			if (!other) continue;
			if ((other.node_type === "asset" || other.node_type === "finding") && isVisibleNode(other)) {
				neighborIds.add(other.id);
			}
		}
	}

	const relatedNodes = [...neighborIds]
		.map((id) => nodeMap.get(id))
		.filter((node): node is OpsNodeRow => node !== undefined && node.node_type !== "finding")
		.sort((a, b) => b.updated_at - a.updated_at || a.id.localeCompare(b.id))
		.slice(0, maxFacts)
		.map(toProjectionNode);

	const allFindings = nodes.filter((node) => node.node_type === "finding" && isVisibleNode(node));
	allFindings.sort((a, b) => {
		const connA = connectedFindingIds.has(a.id) ? 1 : 0;
		const connB = connectedFindingIds.has(b.id) ? 1 : 0;
		if (connA !== connB) return connB - connA;
		return b.updated_at - a.updated_at || a.id.localeCompare(b.id);
	});
	const findings = allFindings.slice(0, maxFindings).map(toProjectionNode);

	// ── 3. Parallel sibling branches currently running ──
	const activeSiblingBranches: BranchSiblingRun[] = listRunningSubagentRuns(workspaceId, sessionId)
		.filter((run) => (run.board_scope_id || defaultScopeRootId(workspaceId)) === scopeId)
		.map((run) => ({
		runId: run.id,
		role: run.role,
		anchorNodeId: run.anchor_node_id ?? null,
		branchNodeId: run.branch_node_id ?? null,
		task: run.task,
		taskSummary: summarizeTask(run.task),
		startedAt: run.started_at,
	}));

	// Handoff / transferred / global facts visible inside this room.
	const handoffFacts = nodes
		.filter((node) => {
			if (!isVisibleNode(node, parseNodeMeta(node))) return false;
			const meta = parseNodeMeta(node);
			return meta.fact === true && (linkIds.has(node.id) || meta.visibility === "global");
		})
		.sort((a, b) => b.updated_at - a.updated_at)
		.slice(0, maxFacts)
		.map(toProjectionNode);

	// Direct child scopes: 1-line live pointer directory (PUSH pointer, PULL board_recall(scope_id)).
	const childScopePointers = listChildScopes(workspaceId, scopeId)
		.filter((child) => !sessionId || child.session_id === sessionId)
		.map((child) => {
		const counts = getScopeSummaryCounts(workspaceId, child.id);
		const status = ["running", "in_progress", "waiting_children"].includes(child.status) ? "running" : "done";
		return `📁 ${child.id} "${child.label}" | status=${status} agents=${counts.activeAgents} | facts=${counts.facts} (flag=${counts.flag} vuln=${counts.vuln} cred=${counts.cred} dead_end=${counts.dead_end} help=${counts.help}) | inspect: board_recall(scope_id="${child.id}")`;
	});

	// ── 4. Active human hints flattened & highlighted (human authors first) ──
	const activeHints: BranchProjectionHint[] = [];
	for (const node of ancestors) {
		for (const hint of node.human_hints) {
			if (!hint.active) continue;
			activeHints.push({ ...hint, nodeId: node.id, nodeLabel: node.label });
		}
	}
	activeHints.sort((a, b) => {
		const authorA = a.author === "human" ? 0 : 1;
		const authorB = b.author === "human" ? 0 : 1;
		if (authorA !== authorB) return authorA - authorB;
		return b.created_at - a.created_at;
	});

	return {
		workspaceId,
		anchorNodeId: anchorId,
		ancestors,
		relatedNodes,
		relatedFacts: relatedNodes,
		findings,
		relatedFindings: findings,
		activeSiblingBranches,
		activeHints,
		scopeId,
		handoffFacts,
		childScopePointers,
		limits: { maxFacts, maxFindings },
	};
}

function truncateInline(value: string, maxLen: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > maxLen ? `${compact.slice(0, Math.max(0, maxLen - 3))}...` : compact;
}

function formatPayloadValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return truncateInline(value, 120);
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	try {
		return truncateInline(JSON.stringify(value), 120);
	} catch {
		return "[unserializable]";
	}
}

export function renderBranchProjectionPrompt(proj: BranchProjection): string {
	const lines: string[] = [];
	lines.push("# 分支局部子图投影 (Branch Projection)");
	lines.push(
		`- workspace: \`${proj.workspaceId}\` | anchorNodeId: ${proj.anchorNodeId ? `\`${proj.anchorNodeId}\`` : "（未锚定）"}`,
	);
	lines.push("");

	// 1. Human hints (highest priority)
	lines.push("## [重要] 人工 Hint（最高优先级，必须优先满足）");
	if (proj.activeHints.length > 0) {
		for (const hint of proj.activeHints) {
			const authorLabel = hint.author === "human" ? "HUMAN" : "PLANNER";
			lines.push(`- **${authorLabel}** ${hint.text} —— 节点: ${hint.nodeLabel} (\`${hint.nodeId}\`)`);
		}
	} else {
		lines.push("- 当前没有激活的人工 Hint。");
	}
	lines.push("");

	// 2. Node lineage root -> anchor
	lines.push("## 当前节点血缘 (Node Lineage)");
	if (proj.ancestors.length > 0) {
		for (let i = 0; i < proj.ancestors.length; i += 1) {
			const node = proj.ancestors[i];
			const marker = i === proj.ancestors.length - 1 ? "▶" : "-";
			const summaryText = node.summary ? ` | 摘要: ${truncateInline(node.summary, 240)}` : "";
			lines.push(
				`${marker} [${node.node_type}] ${node.label} (\`${node.id}\`) | status=${node.status} | verdict=${node.human_verdict}${summaryText}`,
			);
			const payloadEntries = Object.entries(node.domain_payload).filter(([, value]) => value !== undefined && value !== null);
			if (payloadEntries.length > 0) {
				const rendered = payloadEntries
					.slice(0, 6)
					.map(([key, value]) => `${key}=${formatPayloadValue(value)}`)
					.join("; ");
				if (rendered) lines.push(`    domain_payload: ${truncateInline(rendered, 320)}`);
			}
		}
	} else {
		lines.push("- 当前没有可回溯的祖先血缘节点。");
	}
	lines.push("");

	// 3. Parallel sibling branches
	lines.push("## 并行兄弟分支（避免重复工作）");
	if (proj.activeSiblingBranches.length > 0) {
		for (const sibling of proj.activeSiblingBranches) {
			lines.push(
				`- role=${sibling.role} | run=\`${sibling.runId}\` | anchor=${sibling.anchorNodeId ?? "-"} -> branch=${sibling.branchNodeId ?? "-"} | 任务: ${sibling.taskSummary}`,
			);
		}
	} else {
		lines.push("- 当前没有其他并行运行的子代理。");
	}
	lines.push("");

	// 4. Related facts
	if (proj.relatedNodes.length > 0) {
		lines.push("## 关联近邻事实 (Related Context)");
		for (const node of proj.relatedNodes) {
			const summaryText = node.summary ? ` — ${truncateInline(node.summary, 160)}` : "";
			lines.push(`- [${node.node_type}] ${node.label} (\`${node.id}\`) | status=${node.status}${summaryText}`);
		}
		lines.push("");
	}

	// 5. Findings
	if (proj.findings.length > 0) {
		lines.push("## 已知发现/漏洞 (Findings)");
		for (const node of proj.findings) {
			const summaryText = node.summary ? ` — ${truncateInline(node.summary, 160)}` : "";
			lines.push(
				`- [${node.node_type}] ${node.label} (\`${node.id}\`) | status=${node.status} | verdict=${node.human_verdict}${summaryText}`,
			);
		}
		lines.push("");
	}

	lines.push(
		"- 协作落盘提示：关键阶段成果请通过 `board_commit_fact` 挂载到当前分支节点（`parent_node_id: branchNodeId`）下，避免与并行兄弟分支重复扫描同一目标。",
	);
	lines.push("");
	lines.push("## 直属子房间实时指针（PUSH 零噪音；PULL 用 board_recall(scope_id) 穿透巡视原件）");
	if (proj.childScopePointers.length > 0) {
		for (const ptr of proj.childScopePointers) lines.push(`- ${ptr}`);
	} else {
		lines.push("- 当前 Scope 无直属子房间。");
	}
	if (proj.handoffFacts.length > 0) {
		lines.push("");
		lines.push("## 跨房移交 / 全局情报（handoff / transferred / global）");
		for (const node of proj.handoffFacts) {
			const summaryText = node.summary ? ` — ${truncateInline(node.summary, 160)}` : "";
			lines.push(`- [${node.node_type}] ${node.label} (\`${node.id}\`)${summaryText}`);
		}
	}
	return lines.join("\n");
}
