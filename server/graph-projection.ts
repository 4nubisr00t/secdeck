import {
	type OpsEdgeRow,
	type OpsNodeRow,
	type SubagentRunRow,
	db,
	listCapabilitiesByWorkspace,
	listFrontierByWorkspace,
	listOpsEdgesByWorkspace,
	listOpsNodesByWorkspace,
} from "./db.js";
import type {
	CapabilityItemRow,
	CoverageFrontierRow,
	HumanVerdict,
	NodeHintItem,
} from "./types-canvas.js";

export interface BranchProjectionOptions {
	maxFacts?: number;
	maxFindings?: number;
	maxFrontier?: number;
	maxCapabilities?: number;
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
	capabilities: CapabilityItemRow[];
	heldCapabilities: CapabilityItemRow[];
	frontier: CoverageFrontierRow[];
	openFrontier: CoverageFrontierRow[];
	activeSiblingBranches: BranchSiblingRun[];
	activeHints: BranchProjectionHint[];
	limits: {
		maxFacts: number;
		maxFindings: number;
		maxFrontier: number;
		maxCapabilities: number;
	};
}

export interface ColdCluster {
	rootParentId: string | null;
	memberIds: string[];
	suggestedLabel: string;
}

export interface HotColdSets {
	hotIds: Set<string>;
	coldCandidateIds: Set<string>;
	coldClusters: ColdCluster[];
}

const DEFAULT_MAX_FACTS = 12;
const DEFAULT_MAX_FINDINGS = 8;
const DEFAULT_MAX_FRONTIER = 12;
const DEFAULT_MAX_CAPABILITIES = 12;

const ACTIVE_NODE_STATUSES = new Set(["in_progress", "running", "scanning", "pending", "open", "paused"]);
const NON_FOLDABLE_NODE_TYPES = new Set(["scope", "finding", "report", "group"]);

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
	} catch {
		/* ignore malformed payload */
	}
	return {};
}

export function hasActiveHumanHint(node: Pick<OpsNodeRow, "human_hints_json">): boolean {
	if (!node.human_hints_json) return false;
	try {
		const parsed = JSON.parse(node.human_hints_json) as unknown;
		if (!Array.isArray(parsed)) return false;
		return parsed.some(
			(item) => Boolean(item) && typeof item === "object" && (item as { active?: unknown }).active === true,
		);
	} catch {
		return false;
	}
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

function listRunningSubagentRuns(workspaceId: string): SubagentRunRow[] {
	try {
		const rows = db
			.prepare("SELECT * FROM subagent_runs WHERE workspace_id = ? AND status = 'running' ORDER BY started_at DESC")
			.all(workspaceId) as unknown as Array<Record<string, unknown>>;
		return rows.map((row) => ({ ...row }) as unknown as SubagentRunRow);
	} catch {
		return [];
	}
}

function getRunningSubagentRunIds(): Set<string> {
	try {
		const rows = db
			.prepare("SELECT id FROM subagent_runs WHERE status = 'running'")
			.all() as unknown as Array<{ id?: unknown }>;
		const ids = new Set<string>();
		for (const row of rows) {
			if (typeof row.id === "string" && row.id) ids.add(row.id);
		}
		return ids;
	} catch {
		return new Set();
	}
}

function getKnownSubagentRunIds(): Set<string> {
	try {
		const rows = db.prepare("SELECT id FROM subagent_runs").all() as unknown as Array<{ id?: unknown }>;
		const ids = new Set<string>();
		for (const row of rows) {
			if (typeof row.id === "string" && row.id) ids.add(row.id);
		}
		return ids;
	} catch {
		return new Set();
	}
}

export function buildBranchProjection(
	workspaceId: string,
	anchorNodeId?: string | null,
	opts?: BranchProjectionOptions,
): BranchProjection {
	const maxFacts = clampLimit(opts?.maxFacts, DEFAULT_MAX_FACTS);
	const maxFindings = clampLimit(opts?.maxFindings, DEFAULT_MAX_FINDINGS);
	const maxFrontier = clampLimit(opts?.maxFrontier, DEFAULT_MAX_FRONTIER);
	const maxCapabilities = clampLimit(opts?.maxCapabilities, DEFAULT_MAX_CAPABILITIES);

	const nodes = listOpsNodesByWorkspace(workspaceId);
	const edges = listOpsEdgesByWorkspace(workspaceId);
	const nodeMap = new Map<string, OpsNodeRow>();
	for (const node of nodes) nodeMap.set(node.id, node);

	const anchorId = anchorNodeId?.trim() || null;
	const anchorNode = anchorId ? nodeMap.get(anchorId) : undefined;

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
				if (target && target.id !== anchorNode.id && !ancestorIds.has(target.id)) {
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
			if (other.node_type === "asset" || other.node_type === "finding") {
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

	const allFindings = nodes.filter((node) => node.node_type === "finding");
	allFindings.sort((a, b) => {
		const connA = connectedFindingIds.has(a.id) ? 1 : 0;
		const connB = connectedFindingIds.has(b.id) ? 1 : 0;
		if (connA !== connB) return connB - connA;
		return b.updated_at - a.updated_at || a.id.localeCompare(b.id);
	});
	const findings = allFindings.slice(0, maxFindings).map(toProjectionNode);

	// ── 3. Global capability ledger (active, pinned/verified first) ──
	const capabilities = listCapabilitiesByWorkspace(workspaceId)
		.filter((cap) => cap.status === "active")
		.sort(
			(a, b) =>
				b.pinned - a.pinned ||
				b.verified - a.verified ||
				b.updated_at - a.updated_at ||
				a.id.localeCompare(b.id),
		)
		.slice(0, maxCapabilities);

	// ── 4. Open coverage frontier ──
	const frontier = listFrontierByWorkspace(workspaceId)
		.filter((cell) => cell.state === "untested" || cell.state === "running")
		.slice(0, maxFrontier);

	// ── 5. Parallel sibling branches currently running ──
	const activeSiblingBranches: BranchSiblingRun[] = listRunningSubagentRuns(workspaceId).map((run) => ({
		runId: run.id,
		role: run.role,
		anchorNodeId: run.anchor_node_id ?? null,
		branchNodeId: run.branch_node_id ?? null,
		task: run.task,
		taskSummary: summarizeTask(run.task),
		startedAt: run.started_at,
	}));

	// ── 6. Active human hints flattened & highlighted (human authors first) ──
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
		capabilities,
		heldCapabilities: capabilities,
		frontier,
		openFrontier: frontier,
		activeSiblingBranches,
		activeHints,
		limits: { maxFacts, maxFindings, maxFrontier, maxCapabilities },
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

	// 2. Capability ledger
	lines.push("## 已获能力账本 (Held Capabilities)");
	if (proj.capabilities.length > 0) {
		for (const cap of proj.capabilities) {
			const badges: string[] = [];
			if (cap.pinned) badges.push("PINNED");
			if (cap.verified) badges.push("VERIFIED");
			const badgeText = badges.length > 0 ? ` (${badges.join(",")})` : "";
			const valueText = cap.value_summary ? ` — ${truncateInline(cap.value_summary, 160)}` : "";
			const evidenceText = cap.evidence ? ` | 证据: ${truncateInline(cap.evidence, 160)}` : "";
			lines.push(
				`- [${cap.kind}]${badgeText} ${cap.holder} ${cap.verb} ${cap.object}${valueText}${evidenceText} (\`${cap.id}\`)`,
			);
		}
	} else {
		lines.push("- 暂无活跃能力条目。");
	}
	lines.push("");

	// 3. Node lineage root -> anchor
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

	// 4. Parallel sibling branches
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

	// 5. Open frontier
	lines.push("## 未测覆盖前沿 (Open Frontier)");
	if (proj.frontier.length > 0) {
		for (const cell of proj.frontier) {
			const vectorText = cell.vector ? ` [${cell.vector}]` : "";
			const actorText = cell.actor ? ` @${cell.actor}` : "";
			const noteText = cell.notes ? ` — ${truncateInline(cell.notes, 120)}` : "";
			lines.push(
				`- ${cell.surface} / ${cell.risk_area}${vectorText}${actorText} (${cell.state})${noteText} (\`${cell.id}\`)`,
			);
		}
	} else {
		lines.push("- 当前没有未测/运行中的覆盖前沿单元。");
	}
	lines.push("");

	// 6. Related facts
	if (proj.relatedNodes.length > 0) {
		lines.push("## 关联近邻事实 (Related Context)");
		for (const node of proj.relatedNodes) {
			const summaryText = node.summary ? ` — ${truncateInline(node.summary, 160)}` : "";
			lines.push(`- [${node.node_type}] ${node.label} (\`${node.id}\`) | status=${node.status}${summaryText}`);
		}
		lines.push("");
	}

	// 7. Findings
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
		"- 协作落盘提示：关键阶段成果请通过 `canvas_upsert_node` / `canvas_group_nodes` / `canvas_record_capability` 挂载到当前分支节点（`parent_ids: [branchNodeId]`）下，避免与并行兄弟分支重复扫描同一目标。",
	);
	return lines.join("\n");
}

export function computeHotColdSets(nodes: OpsNodeRow[], edges: OpsEdgeRow[]): HotColdSets {
	const nodeMap = new Map<string, OpsNodeRow>();
	for (const node of nodes) nodeMap.set(node.id, node);

	const runningRunIds = getRunningSubagentRunIds();
	const knownRunIds = getKnownSubagentRunIds();
	const activeIds = new Set<string>();
	for (const node of nodes) {
		if (ACTIVE_NODE_STATUSES.has(node.status)) {
			activeIds.add(node.id);
			continue;
		}
		const boundRunId = node.subagent_run_id || node.branch_session_id || null;
		// Treat unknown (not persisted) run IDs as active so purely in-memory callers stay safe;
		// persisted runs only keep the node hot while their status is "running".
		if (boundRunId && (runningRunIds.has(boundRunId) || !knownRunIds.has(boundRunId))) {
			activeIds.add(node.id);
		}
	}

	const incomingParents = new Map<string, string[]>();
	const children = new Map<string, string[]>();
	for (const edge of edges) {
		if (!nodeMap.has(edge.source_id) || !nodeMap.has(edge.target_id)) continue;
		if (edge.source_id === edge.target_id) continue;
		const parents = incomingParents.get(edge.target_id) ?? [];
		parents.push(edge.source_id);
		incomingParents.set(edge.target_id, parents);
		const kids = children.get(edge.source_id) ?? [];
		kids.push(edge.target_id);
		children.set(edge.source_id, kids);
	}

	// Hot = active nodes + all their upstream ancestors + direct downstream outputs
	const hotIds = new Set<string>();
	const markWithAncestors = (startId: string): void => {
		const stack: string[] = [startId];
		const seen = new Set<string>();
		while (stack.length > 0) {
			const current = stack.pop() as string;
			if (seen.has(current)) continue;
			seen.add(current);
			if (nodeMap.has(current)) hotIds.add(current);
			for (const parentId of incomingParents.get(current) ?? []) {
				if (!seen.has(parentId)) stack.push(parentId);
			}
		}
	};
	for (const activeId of activeIds) {
		markWithAncestors(activeId);
		for (const childId of children.get(activeId) ?? []) {
			if (nodeMap.has(childId)) hotIds.add(childId);
		}
	}

	// Cold candidates = converged, ungrouped, non-hot, non-protected nodes
	const coldCandidateIds = new Set<string>();
	for (const node of nodes) {
		if (hotIds.has(node.id)) continue;
		if (node.group_id) continue;
		if (NON_FOLDABLE_NODE_TYPES.has(node.node_type)) continue;
		if (node.human_verdict === "confirmed") continue;
		if (hasActiveHumanHint(node)) continue;
		if (ACTIVE_NODE_STATUSES.has(node.status)) continue;
		coldCandidateIds.add(node.id);
	}

	// Cluster cold candidates by shared parent node (>= 2 members)
	const byParent = new Map<string | null, string[]>();
	for (const node of nodes) {
		if (!coldCandidateIds.has(node.id)) continue;
		const parents = (incomingParents.get(node.id) ?? []).filter((parentId) => nodeMap.has(parentId));
		const parentKey = parents.length > 0 ? (parents[0] as string) : null;
		const members = byParent.get(parentKey) ?? [];
		members.push(node.id);
		byParent.set(parentKey, members);
	}

	const coldClusters: ColdCluster[] = [];
	for (const [rootParentId, memberIds] of byParent) {
		if (memberIds.length < 2) continue;
		const parentNode = rootParentId ? nodeMap.get(rootParentId) : undefined;
		const suggestedLabel = parentNode
			? `${parentNode.label} · 冷分支簇 (${memberIds.length})`
			: `冷分支簇 (${memberIds.length})`;
		coldClusters.push({ rootParentId, memberIds: [...memberIds], suggestedLabel });
	}
	coldClusters.sort((a, b) => {
		if (a.memberIds.length !== b.memberIds.length) return b.memberIds.length - a.memberIds.length;
		return (a.rootParentId ?? "").localeCompare(b.rootParentId ?? "");
	});

	return { hotIds, coldCandidateIds, coldClusters };
}
