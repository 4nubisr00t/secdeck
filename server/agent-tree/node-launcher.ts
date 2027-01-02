import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { SessionManager, type ToolDefinition } from "@mariozechner/pi-coding-agent";
import {
	type OpsNodeRow,
	type SubagentRunRow,
	type WorkspaceRow,
	claimOpsIntentAtomic,
	defaultScopeRootId,
	getOpsNodeById,
	getSessionById,
	getSubagentRunById,
	getWorkspaceById,
	insertSubagentRun,
	listOpsBoardFacts,
	listSubagentRunsBySession,
	updateOpsNodeRow,
	upsertOpsEdge,
	upsertOpsNode,
} from "../db.js";
import { buildBranchProjection, renderBranchProjectionPrompt } from "../graph-projection.js";
import { resolveArchetypeAndPacks } from "../role-profiles.js";
import type { SkillTier } from "../skill-registry.js";
import { getWorkspaceSubagentsDir } from "../workspace-manager.js";
import type { SubagentSpawnMode } from "../types-canvas.js";
import { readSessionMessages, seedForkedSession, type ForkPrefixResult } from "./fork-snapshot.js";
import {
	buildRegisteredChildTools,
	ensureRunWorkingDir,
	ensureRuntimeStats,
	getActiveNode,
	setPendingDeferredTask,
	touchNodeSubBranch,
} from "./node-registry.js";
import { parseNodeMeta, syncScopeMirror } from "./board-mirror.js";
import {
	canonicalMode,
	emitGraphUpdated,
	emitWorkspaceEvent,
	opsGraphManager,
	resolveRootAgentNodeId,
	truncateSingleLine,
} from "./shared.js";
import type { LaunchNodeBranchParams, LaunchNodeBranchResult, SubagentRunnerDeps } from "./types.js";
import { runSubagentSession, type RunChildSessionResult } from "./run-session.js";
import {
	getRunSubtreeQuota,
	normalizeSubtreeMaxConcurrency,
	readSessionTreeQuota,
	registerRunSubtreeQuota,
	resolveEffectiveSubtreeQuota,
	SAFETY_MAX_DEPTH,
} from "./tree-quota.js";

const DEFAULT_INTENT_LEASE_MS = 24 * 60 * 60 * 1000;
const BRANCH_NODE_PLACEHOLDER_SUMMARY = "子代理分支运行中…";
const LEGACY_SPAWN_MODES: SpawnMode[] = ["spawn", "fork", "deep_dive", "verify", "parallel_explore"];
type SpawnMode = SubagentSpawnMode;

function normalizeSpawnMode(raw: unknown, fork?: boolean): SubagentSpawnMode {
	if (fork) return "fork";
	const clean = String(raw || "").trim();
	return LEGACY_SPAWN_MODES.includes(clean as SpawnMode) ? (clean as SubagentSpawnMode) : "spawn";
}

interface QuotaSlot {
	runId: string;
	role: string;
	depth: number;
}

function collectRunningSlots(sessionId: string): { rows: SubagentRunRow[]; slots: QuotaSlot[] } {
	const rows = listSubagentRunsBySession(sessionId).sort((a, b) => a.started_at - b.started_at);
	const slots = rows
		.filter((row) => row.status === "running")
		.map((row) => {
			const live = getActiveNode(row.id);
			return { runId: row.id, role: live?.role || row.role, depth: live?.depth ?? (row.depth || 0) };
		});
	return { rows, slots };
}

function describeQuotaSlots(slots: QuotaSlot[]): string {
	if (slots.length === 0) return "（无）";
	return slots.map((slot) => `${slot.runId}（角色=${slot.role}，深度=${slot.depth}）`).join("；");
}

function isRunInSubtree(runId: string, rootRunId: string, rows: SubagentRunRow[]): boolean {
	const byId = new Map(rows.map((row) => [row.id, row]));
	const seen = new Set<string>();
	let cursor: string | null = runId;
	while (cursor && !seen.has(cursor)) {
		if (cursor === rootRunId) return true;
		seen.add(cursor);
		cursor = byId.get(cursor)?.parent_run_id ?? null;
	}
	return false;
}

/** Real-time session model: the single source of truth for new spawns (ws default only when the session has none). */
function resolveSessionModel(deps: SubagentRunnerDeps, ws: WorkspaceRow): { provider: string | null; model: string | null } {
	const session = getSessionById(deps.parentSessionId);
	return { provider: session?.provider ?? ws.default_provider ?? null, model: session?.model ?? ws.default_model ?? null };
}

/** Fork reuses the parentRun model only while it is still registered + authenticated; otherwise falls back to the session. */
function resolveParentRunModel(deps: SubagentRunnerDeps, ws: WorkspaceRow): { provider: string | null; model: string | null } {
	if (deps.parentRunId) {
		const run = getSubagentRunById(deps.parentRunId);
		if (run && (run.provider || run.model)) {
			const factory = deps.agentFactory as unknown as {
				hasAvailableModel?: (provider?: string | null, modelId?: string | null) => boolean;
			};
			if (factory.hasAvailableModel?.(run.provider, run.model)) {
				return { provider: run.provider, model: run.model };
			}
		}
	}
	return resolveSessionModel(deps, ws);
}

function resolveTierModel(deps: SubagentRunnerDeps, tier: string): { provider: string; id?: string; model?: string } | undefined {
	const raw = String(tier || "").trim().toLowerCase();
	if (raw !== "strong" && raw !== "fast") return undefined;
	const factory = deps.agentFactory as unknown as {
		resolveTierModel?: (t: "strong" | "fast") => { provider: string; id?: string; model?: string } | undefined;
	};
	return factory.resolveTierModel?.(raw);
}

const MAX_BOUND_SKILLS = 3;
const SKILL_PAYLOAD_TOTAL_BUDGET = 24_000;
const SKILL_PAYLOAD_SINGLE_CAP = 12_000;

type BoundSkill = { name: string; description: string; filePath: string; enabled: boolean; content: string };

/**
 * Loads 1~3 orthogonal primary Skills bound to a child node.
 * - merges `skill` + `skills`, trims, drops empties, dedupes case-insensitively
 * - hard cap 3 (explicit error), missing names are reported explicitly (never swallowed)
 * - single skill: <=12_000 chars; multiple skills: <=24_000 total, evenly split, truncated with `...[truncated]`
 */
function loadSkillPayload(
	deps: SubagentRunnerDeps,
	workspaceId: string,
	skillName?: string,
	skillNames?: string[],
): { name: string | null; prompt: string; error?: string; count: number } {
	const merged: string[] = [];
	const seen = new Set<string>();
	for (const raw of [skillName, ...(Array.isArray(skillNames) ? skillNames : [])]) {
		const clean = String(raw ?? "").trim();
		if (!clean) continue;
		const key = clean.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(clean);
	}
	if (merged.length === 0) return { name: null, prompt: "", count: 0 };
	if (merged.length > MAX_BOUND_SKILLS) {
		return {
			name: merged.join(","),
			prompt: "",
			count: merged.length,
			error: `最多只能为单个节点绑定 3 个正交 Skill（当前传入 ${merged.length} 个），请拆分职责或按需调用 load_skill。`,
		};
	}
	const registry = deps.skillRegistry;
	if (!registry) {
		return {
			name: merged.join(","),
			prompt: "",
			count: merged.length,
			error: `SkillRegistry unavailable for requested skill(s) "${merged.join(", ")}".`,
		};
	}
	const resolved: BoundSkill[] = [];
	const missing: string[] = [];
	for (const clean of merged) {
		const skill = typeof registry.getSingleSkill === "function" ? registry.getSingleSkill(workspaceId, clean) : null;
		if (skill) resolved.push(skill as BoundSkill);
		else missing.push(clean);
	}
	if (missing.length > 0) {
		return {
			name: merged.join(","),
			prompt: "",
			count: merged.length,
			error: `Skill(s) not found in SkillRegistry: ${missing.map((m) => `"${m}"`).join(", ")}.`,
		};
	}
	const joinedName = resolved.map((s) => s.name).join(",");
	const clip = (text: string, cap: number): string =>
		text.length > cap ? `${text.slice(0, cap)}\n...[truncated]` : text;

	if (resolved.length === 1) {
		const skill = resolved[0];
		const prompt = [
			`<primary_skill name="${skill.name}" path="${skill.filePath}" enabled="${skill.enabled ? "true" : "false"}">`,
			`描述: ${skill.description}`,
			"仅绑定这 1 个主 Skill；按需读取其 playbooks / references，不要预加载其它技能。",
			"",
			clip(skill.content, SKILL_PAYLOAD_SINGLE_CAP),
			"</primary_skill>",
		].join("\n");
		return { name: joinedName, prompt, count: 1 };
	}

	const perCap = Math.min(SKILL_PAYLOAD_SINGLE_CAP, Math.floor(SKILL_PAYLOAD_TOTAL_BUDGET / resolved.length));
	const blocks = resolved.map((skill) =>
		[
			`<primary_skill name="${skill.name}" path="${skill.filePath}" enabled="${skill.enabled ? "true" : "false"}">`,
			`描述: ${skill.description}`,
			"",
			clip(skill.content, perCap),
			"</primary_skill>",
		].join("\n"),
	);
	const prompt = [
		`<primary_skills count="${resolved.length}" names="${joinedName}">`,
		`已为该节点绑定 ${resolved.length} 个正交主 Skill（总预算 ${SKILL_PAYLOAD_TOTAL_BUDGET} 字符，单份上限 ${perCap} 字符）；按任务阶段选择使用，按需读取其 playbooks / references，不要预加载其它技能。`,
		...blocks,
		"</primary_skills>",
	].join("\n");
	return { name: joinedName, prompt, count: resolved.length };
}

function getParentSessionManagerForFork(deps: SubagentRunnerDeps, ws: WorkspaceRow): SessionManager | undefined {
	if (deps.parentSessionManager) return deps.parentSessionManager;
	if (deps.parentRunId) {
		const active = getActiveNode(deps.parentRunId);
		if (active?.sessionManager) return active.sessionManager;
		const parentRun = getSubagentRunById(deps.parentRunId);
		if (parentRun?.session_file && fs.existsSync(parentRun.session_file)) {
			return SessionManager.open(parentRun.session_file, getWorkspaceSubagentsDir(ws), ws.root_dir);
		}
		return undefined;
	}
	const live = deps.getParentSessionManager?.(deps.parentSessionId);
	if (live) return live;
	const session = getSessionById(deps.parentSessionId);
	if (session?.session_file && fs.existsSync(session.session_file)) {
		return SessionManager.open(session.session_file, path.dirname(session.session_file), ws.root_dir);
	}
	return undefined;
}

export async function launchNodeBranchSubagent(
	deps: SubagentRunnerDeps,
	params: LaunchNodeBranchParams,
): Promise<LaunchNodeBranchResult> {
	const ws = getWorkspaceById(deps.workspaceId);
	const spawnMode = normalizeSpawnMode(params.spawnMode, params.fork);
	const requestText = String(params.task ?? params.direction ?? "").trim();
	const role = (params.label || params.role || (spawnMode === "verify" ? "verifier" : "subagent")).trim();
	if (!ws) {
		return { ok: false, runId: "", branchNodeId: null, anchorNodeId: params.anchorNodeId?.trim() || null, role, status: "failed", error: "Workspace not found.", summary: "", deferredTaskId: null, roleProfile: "general", spawnMode };
	}
	if (!requestText) {
		return { ok: false, runId: "", branchNodeId: null, anchorNodeId: params.anchorNodeId?.trim() || null, role, status: "failed", error: "task/direction is required.", summary: "", deferredTaskId: null, roleProfile: "general", spawnMode };
	}
	const quotaFailure = (error: string): LaunchNodeBranchResult => ({
		ok: false,
		runId: "",
		branchNodeId: null,
		anchorNodeId: params.anchorNodeId?.trim() || null,
		role,
		status: "failed",
		error,
		summary: "",
		deferredTaskId: null,
		roleProfile: "general",
		spawnMode,
	});
	const parentRunRow = deps.parentRunId ? getSubagentRunById(deps.parentRunId) : undefined;
	const callerDepth = deps.depth ?? (deps.parentRunId ? parentRunRow?.depth ?? 1 : 0);
	const childDepth = callerDepth + 1;
	const sessionQuota = readSessionTreeQuota(getSessionById(deps.parentSessionId));
	if (sessionQuota.maxDepth > 0 && childDepth > sessionQuota.maxDepth) {
		return quotaFailure(`已达到本会话最大递归深度上限 (${sessionQuota.maxDepth})，请在当前层直接推进或用 send_message 汇报父节点。`);
	}
	if (sessionQuota.maxDepth === 0 && childDepth > SAFETY_MAX_DEPTH) {
		return quotaFailure(`已达到系统最大递归深度安全上限 (${SAFETY_MAX_DEPTH})，请在当前层直接推进或用 send_message 汇报父节点。`);
	}
	const parentRuntimeQuota = deps.parentRunId ? getRunSubtreeQuota(deps.parentRunId) : undefined;
	const callerSubtreeCap = parentRuntimeQuota?.maxConcurrency ?? normalizeSubtreeMaxConcurrency(deps.subtreeMaxConcurrency);
	const subtreeRootId = parentRuntimeQuota?.rootRunId ?? (callerSubtreeCap > 0 ? deps.parentRunId ?? null : null);
	const sessionRuns = collectRunningSlots(deps.parentSessionId);
	const otherRunningSlots = sessionRuns.slots.filter((slot) => slot.runId !== deps.parentRunId);
	if (sessionQuota.maxConcurrency > 0 && otherRunningSlots.length >= sessionQuota.maxConcurrency) {
		return quotaFailure(
			`并发槽位已满（本会话上限 ${sessionQuota.maxConcurrency}）：当前占槽 ${otherRunningSlots.length} 个：${describeQuotaSlots(otherRunningSlots)}。请等待在跑节点收尾，或用 peek_agent 巡视、send_message 调度；确需换人先用 interrupt_agent 中止后再放下一波，绝不强杀或静默丢弃。`,
		);
	}
	if (callerSubtreeCap > 0 && subtreeRootId) {
		const subtreeSlots = otherRunningSlots.filter((slot) => isRunInSubtree(slot.runId, subtreeRootId, sessionRuns.rows));
		if (subtreeSlots.length >= callerSubtreeCap) {
			return quotaFailure(
				`并发槽位已满（当前子树收窄上限 ${callerSubtreeCap}）：占槽清单 ${describeQuotaSlots(subtreeSlots)}。请等待本子树在跑节点收尾，或用 peek_agent 巡视、send_message 调度下一波，绝不强杀或静默丢弃。`,
			);
		}
	}
	const runId = `sub_${crypto.randomUUID().slice(0, 10)}`;
	const effectiveSubtreeQuota = resolveEffectiveSubtreeQuota({
		parentRunId: deps.parentRunId,
		parentCap: deps.subtreeMaxConcurrency,
		requested: params.child_max_concurrency,
		sessionMaxConcurrency: sessionQuota.maxConcurrency,
		childRunId: runId,
	});
	const rawMode = String(params.mode || "").trim().toLowerCase();
	const inferred = rawMode === "explore" || rawMode === "worker" || rawMode === "verify" ? rawMode : params.roleProfile?.trim() || (spawnMode === "verify" ? "verify" : spawnMode === "parallel_explore" ? "explore" : "worker");
	const resolved = resolveArchetypeAndPacks(inferred, params.packs);
	const profile = resolved.profile;
	const readOnly = params.readOnly !== undefined ? params.readOnly : resolved.archetypeId === "explore" ? true : Boolean(profile.readOnlySubagentDefault);
	const skillBinding = loadSkillPayload(deps, ws.id, params.skill, params.skills);
	if (skillBinding.error) {
		return { ok: false, runId: "", branchNodeId: null, anchorNodeId: params.anchorNodeId?.trim() || null, role, status: "failed", error: skillBinding.error, summary: "", deferredTaskId: null, roleProfile: profile.id, spawnMode };
	}

	const sessionModel = resolveSessionModel(deps, ws);
	const sessionFallbackModel =
		sessionModel.provider && sessionModel.model ? { provider: sessionModel.provider, modelId: sessionModel.model } : null;
	let provider = params.provider?.trim() || undefined;
	let model = params.model?.trim() || undefined;
	const tierName = params.model_tier || params.modelTier;
	if (tierName && !(provider && model)) {
		const picked = resolveTierModel(deps, String(tierName));
		if (picked) {
			provider = picked.provider;
			model = picked.id || picked.model;
		}
	}
	if (!provider && !model) {
		// spawn (no shared KV-cache) always inherits the CURRENT session model, never a stale parentRun record;
		// fork (shared KV-cache) prefers the parentRun model while it is still available in the registry.
		const inherited = spawnMode === "fork" ? resolveParentRunModel(deps, ws) : sessionModel;
		provider = inherited.provider ?? undefined;
		model = inherited.model ?? undefined;
	}

	opsGraphManager.ensureScopeNodes(ws.id);
	const parentScopeId =
		deps.parentRunId && parentRunRow?.board_scope_id
			? parentRunRow.board_scope_id
			: defaultScopeRootId(ws.id);
	const isRootCommander = !deps.parentRunId && callerDepth === 0;
	const rootAgentNodeId = isRootCommander ? `root_agent_${deps.parentSessionId}` : null;
	if (isRootCommander && rootAgentNodeId && canonicalMode(spawnMode) === "spawn") {
		// Root has no subagent_run row of its own; materialize a session-scoped ● Root circle so
		// opens_scope edges connect Root -> child folders visibly (the workspace scope_root is hidden).
		resolveRootAgentNodeId(ws.id, deps.parentSessionId);
	}
	// Hard rule: fork always stays in the parent scope; spawn defaults to "new" for Root, "inherit" for depth >= 1.
	const scopeMode: "new" | "inherit" =
		spawnMode === "fork"
			? "inherit"
			: params.boardScope === "new"
				? "new"
				: params.boardScope === "inherit"
					? "inherit"
					: callerDepth === 0
						? "new"
						: "inherit";

	let anchorNode: OpsNodeRow | undefined = params.anchorNodeId?.trim() ? getOpsNodeById(params.anchorNodeId.trim()) : undefined;
	if (anchorNode && anchorNode.workspace_id !== ws.id) anchorNode = undefined;

	// Honest anchor resolution (never fabricate an empty fact square):
	// 1) explicit anchor_fact_id inside parent scope; 2) legacy explicit anchor node;
	// 3) latest Fact authored by the parent run in the parent scope; 4) parent agent circle (or scope_root).
	let resolvedAnchorId = "";
	let resolvedAnchorIsFact = false;
	const explicitFactId = params.anchorFactId?.trim();
	if (explicitFactId) {
		const factNode = getOpsNodeById(explicitFactId);
		if (
			factNode &&
			factNode.workspace_id === ws.id &&
			(factNode.scope_id || defaultScopeRootId(ws.id)) === parentScopeId &&
			parseNodeMeta(factNode).fact === true
		) {
			resolvedAnchorId = factNode.id;
			resolvedAnchorIsFact = true;
		}
	}
	if (!resolvedAnchorId && anchorNode) {
		resolvedAnchorId = anchorNode.id;
		resolvedAnchorIsFact = parseNodeMeta(anchorNode).fact === true;
	}
	if (!resolvedAnchorId && deps.parentRunId) {
		const latestOwnFact = listOpsBoardFacts(ws.id)
			.filter(
				(n) =>
					(n.scope_id || defaultScopeRootId(ws.id)) === parentScopeId &&
					(n.subagent_run_id ?? null) === deps.parentRunId,
			)
			.sort((a, b) => b.updated_at - a.updated_at)[0];
		if (latestOwnFact) {
			resolvedAnchorId = latestOwnFact.id;
			resolvedAnchorIsFact = true;
		}
	}
	if (!resolvedAnchorId && deps.parentRunId) {
		const parentBranchNode = parentRunRow?.branch_node_id ? getOpsNodeById(parentRunRow.branch_node_id) : undefined;
		if (parentBranchNode && parentBranchNode.workspace_id === ws.id) resolvedAnchorId = parentBranchNode.id;
	}
	if (!resolvedAnchorId) {
		const hasExplicitAnchor = Boolean(params.anchorFactId?.trim() || params.anchorNodeId?.trim());
		resolvedAnchorId =
			isRootCommander && !hasExplicitAnchor && rootAgentNodeId && getOpsNodeById(rootAgentNodeId)
				? rootAgentNodeId
				: opsGraphManager.getScopeRootId(ws.id);
	}
	const effectiveAnchorNodeId = resolvedAnchorId || anchorNode?.id || params.anchorNodeId?.trim() || null;
	const reuseNodeId = params.reuseNodeId?.trim() || null;
	const existingReuseNode = reuseNodeId ? getOpsNodeById(reuseNodeId) : undefined;
	if (existingReuseNode && existingReuseNode.workspace_id !== ws.id) {
		return { ok: false, runId: "", branchNodeId: reuseNodeId, anchorNodeId: effectiveAnchorNodeId, role, status: "failed", error: "reuseNodeId belongs to another workspace.", summary: "", deferredTaskId: null, roleProfile: profile.id, spawnMode };
	}
	// Scope room creation for board_scope="new" (a real child scope node in the parent scope).
	let childScopeId = existingReuseNode?.scope_id || parentScopeId;
	if (scopeMode === "new" && !existingReuseNode) {
		childScopeId = `scope_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
		const scopeTitle = (params.scope_title?.trim() || params.branchTitle?.trim() || params.label?.trim() || role || "子作战室").slice(0, 80);
		upsertOpsNode({
			id: childScopeId,
			workspace_id: ws.id,
			session_id: deps.parentSessionId,
			node_type: "scope",
			subtype: "room",
			label: scopeTitle,
			status: "running",
			summary: `子作战室（父 Scope ${parentScopeId}）`,
			body_md: "",
			scope_id: parentScopeId,
			parent_scope_id: parentScopeId,
			meta: {
				room: true,
				handoffFactIds: resolvedAnchorIsFact && resolvedAnchorId ? [resolvedAnchorId] : [],
				transferredFactIds: [],
				anchorNodeId: resolvedAnchorId || null,
				createdByRunId: deps.parentRunId ?? null,
			},
		});
		if (resolvedAnchorId && resolvedAnchorId !== childScopeId && getOpsNodeById(resolvedAnchorId)) {
			upsertOpsEdge({
				workspace_id: ws.id,
				source_id: resolvedAnchorId,
				target_id: childScopeId,
				relation: "opens_scope",
				label: "开辟子房间",
				meta: { edgeKind: "causal", relation: "opens_scope" },
			});
		}
		try {
			syncScopeMirror(ws.id, childScopeId);
		} catch (err) {
			console.warn("[node-launcher] scope mirror initial sync failed", err instanceof Error ? err.message : String(err));
		}
	}
	const branchNodeId = reuseNodeId ?? `branch_${crypto.randomUUID().slice(0, 10)}`;
	const projection = buildBranchProjection(ws.id, effectiveAnchorNodeId ?? reuseNodeId, {
		scopeId: childScopeId,
		sessionId: deps.parentSessionId,
	});
	const projectionPrompt = renderBranchProjectionPrompt(projection);

	const subagentsDir = getWorkspaceSubagentsDir(ws);
	fs.mkdirSync(subagentsDir, { recursive: true });
	const childSessionManager = SessionManager.create(ws.root_dir, subagentsDir);
	let forkPrefix: ForkPrefixResult = { messages: [], forkPrefixLen: 0, droppedMessages: 0, balanced: true };
	if (spawnMode === "fork") {
		const parentManager = getParentSessionManagerForFork(deps, ws);
		if (parentManager) {
			forkPrefix = seedForkedSession({ parentSessionManager: parentManager, childSessionManager });
		}
	}
	const sessionFile = childSessionManager.getSessionFile() ?? null;
	const workingDir = ensureRunWorkingDir(ws.root_dir, runId);
	const forkedFromRunId = spawnMode === "fork" ? (deps.parentRunId ?? null) : null;
	registerRunSubtreeQuota(
		runId,
		effectiveSubtreeQuota.maxConcurrency > 0 && effectiveSubtreeQuota.rootRunId
			? { sessionId: deps.parentSessionId, maxConcurrency: effectiveSubtreeQuota.maxConcurrency, rootRunId: effectiveSubtreeQuota.rootRunId }
			: null,
	);
	const runRow = insertSubagentRun({
		id: runId,
		workspace_id: ws.id,
		parent_session_id: deps.parentSessionId,
		parent_run_id: deps.parentRunId ?? null,
		depth: childDepth,
		role,
		task: requestText,
		provider: provider ?? null,
		model: model ?? null,
		session_file: sessionFile,
		anchor_node_id: effectiveAnchorNodeId,
		branch_node_id: branchNodeId,
		spawn_mode: spawnMode,
		forked_from_run_id: forkedFromRunId,
		working_dir: workingDir,
		skill_name: skillBinding.name,
		board_scope_id: childScopeId,
	});
	ensureRuntimeStats({
		runId: runRow.id,
		parentSessionId: deps.parentSessionId,
		parentRunId: deps.parentRunId ?? null,
		nodeId: branchNodeId,
		workspaceId: ws.id,
		depth: childDepth,
		spawnMode,
		role,
		task: requestText,
		workingDir,
		startedAt: runRow.started_at,
		status: "running",
	});

	const branchTitle = params.branchTitle?.trim() || params.label?.trim();
	const nodeType = params.nodeTypeOverride ?? "agent";
	const effectiveOwnerLeaderId = nodeType === "leader" ? branchNodeId : deps.ownerLeaderId || deps.parentSessionId;
	if (existingReuseNode) {
		updateOpsNodeRow(existingReuseNode.id, {
			status: "in_progress",
			subagent_run_id: runRow.id,
			branch_session_id: runRow.id,
			...(branchTitle ? { label: branchTitle } : {}),
		});
	} else {
		upsertOpsNode({
			id: branchNodeId,
			workspace_id: ws.id,
			session_id: deps.parentSessionId,
			owner_leader_id: effectiveOwnerLeaderId,
			node_type: nodeType,
			subtype: params.domain?.trim() || canonicalMode(spawnMode),
			label: branchTitle || `${role}: ${truncateSingleLine(requestText, 40)}`,
			status: "in_progress",
			summary: BRANCH_NODE_PLACEHOLDER_SUMMARY,
			body_md: "",
			subagent_run_id: runRow.id,
			branch_session_id: runRow.id,
			scope_id: childScopeId,
			meta: {
				branch: true,
				spawnMode: canonicalMode(spawnMode),
				forkedFromRunId,
				role,
				workingDir,
				skill: skillBinding.name,
				depth: childDepth,
				subtreeMaxConcurrency: effectiveSubtreeQuota.maxConcurrency,
				subtreeQuotaRootRunId: effectiveSubtreeQuota.rootRunId,
				runId: runRow.id,
				anchorNodeId: effectiveAnchorNodeId,
				scopeId: childScopeId,
				boardScope: scopeMode,
				...(params.extraNodeMeta ?? {}),
			},
		});
		const edgeSource = scopeMode === "new" ? childScopeId : resolvedAnchorId;
		if (edgeSource && edgeSource !== branchNodeId && getOpsNodeById(edgeSource)) {
			upsertOpsEdge({
				workspace_id: ws.id,
				source_id: edgeSource,
				target_id: branchNodeId,
				relation: params.edgeRelationOverride || "spawns",
				label: role,
				meta: { edgeKind: "causal", relation: params.edgeRelationOverride || "spawns" },
			});
		}
	}
	claimOpsIntentAtomic({
		workspaceId: ws.id,
		nodeId: branchNodeId,
		runId: runRow.id,
		role,
		leaseMs: DEFAULT_INTENT_LEASE_MS,
		ownerLeaderId: effectiveOwnerLeaderId,
	});
	touchNodeSubBranch(deps.parentRunId);

	// Immediate graph + subagent + branch events so the canvas/switcher update at 0ms.
	deps.emitToParent({ type: "subagent_event", action: "started", run: runRow });
	emitGraphUpdated(deps, ws.id);
	emitWorkspaceEvent(deps, ws.id, {
		type: "branch_event",
		action: "started",
		workspaceId: ws.id,
		nodeId: branchNodeId,
		anchorNodeId: effectiveAnchorNodeId,
		runId: runRow.id,
		role,
		spawnMode: canonicalMode(spawnMode),
		workingDir,
		forkPrefixLen: forkPrefix.forkPrefixLen,
		run: runRow,
	});
	emitWorkspaceEvent(deps, ws.id, {
		type: "tree_node_event",
		action: "spawn",
		workspaceId: ws.id,
		runId: runRow.id,
		parentRunId: deps.parentRunId ?? null,
		depth: childDepth,
		mode: canonicalMode(spawnMode),
		workingDir,
		role,
		model: provider && model ? `${provider}/${model}` : null,
		forkedFromRunId,
	});

	const isAsync = params.run_in_background ?? params.async ?? true;
	let deferredTaskId: string | null = null;
	const notifyRootViaDeferred = !deps.parentRunId;
	if (isAsync && params.deferNotifyParent !== false) {
		const deferred = deps.deferredCoordinator.createTask({
			workspaceId: ws.id,
			parentSessionId: deps.parentSessionId,
			kind: "subagent",
			label: `${role} (${runRow.id})`,
			triggerParentTurn: notifyRootViaDeferred,
		});
		deferredTaskId = deferred.id;
		setPendingDeferredTask(runRow.id, deferred.id);
		deps.emitToParent({ type: "deferred_task_event", task: deferred });
	}
	const childToolSet = buildRegisteredChildTools<SubagentRunnerDeps>({
		...deps,
		parentRunId: runRow.id,
		depth: childDepth,
		subtreeMaxConcurrency: effectiveSubtreeQuota.maxConcurrency,
		ownerLeaderId: branchNodeId,
	});
	const recursiveChildTools = readOnly
		? childToolSet.filter((tool) => tool.name !== "subagent_spawn" && tool.name !== "subagent_fork")
		: childToolSet;
	const extraMap = new Map<string, ToolDefinition>();
	for (const t of recursiveChildTools) extraMap.set(t.name, t);
	for (const t of params.extraTools ?? []) extraMap.set(t.name, t);

	const parentIdLabel = deps.parentRunId ?? deps.parentSessionId;
	const taskBlock = [
		`You are a tree-node Agent (${role}, mode=${profile.id}, depth=${childDepth}) in workspace "${ws.name}", bound to Board node ${branchNodeId}.`,
		`当前作战室 Scope: ${childScopeId}（父 Scope ${parentScopeId}，board_scope=${scopeMode}）；board_commit_fact 自动归属当前 Scope，遇独立新目标用 subagent_spawn(board_scope="new") 开子房间、同目标平行假设用 subagent_fork 同房分叉。`,
		"关键突破立即用 board_commit_fact 双落盘（带 derived_from 关联前置 Fact）；遇多独立目标分房并行，禁止多条独立重路径单线程死磕。",
		`Shared read-only target root: ${ws.root_dir}. Private writable working dir: ${workingDir}. Save scripts/outputs here to avoid sibling collisions (TMPDIR/TEMP are set here).`,
		projectionPrompt,
		`Task:\n${requestText}`,
	].filter(Boolean).join("\n\n");
	const tail = [
		`<subagent_envelope parent_id="${parentIdLabel}" parent_run_id="${deps.parentRunId ?? ""}" run_id="${runRow.id}" depth="${childDepth}" mode="${canonicalMode(spawnMode)}" scope_id="${childScopeId}" working_dir="${workingDir}" shared_readonly_root="${ws.root_dir}" skill="${skillBinding.name ?? ""}">`,
		`私有可写目录：${workingDir}；原题目录 ${ws.root_dir} 仅只读共享，不要写回原题文件。`,
		skillBinding.prompt,
		"</subagent_envelope>",
	].filter(Boolean).join("\n\n");
	const initialPrompt = `${taskBlock}\n\n${tail}`;
	const timeoutMs =
		typeof params.timeoutSeconds === "number" && Number.isFinite(params.timeoutSeconds) && params.timeoutSeconds > 0
			? Math.max(10_000, Math.floor(params.timeoutSeconds * 1000))
			: 0;
	const executeChild = (): Promise<RunChildSessionResult> =>
		runSubagentSession({
			deps,
			ws,
			runRow,
			nodeId: branchNodeId,
			role,
			parentSessionId: deps.parentSessionId,
			sessionManager: childSessionManager,
			initialPrompt,
			roleProfileId: profile.id,
			workingDir,
			forkPrefixLen: forkPrefix.forkPrefixLen,
			hierarchyTier: params.hierarchyTier ?? (nodeType === "leader" ? "leader" : "worker"),
			domain: params.domain,
			taskQuery: requestText.slice(0, 240),
			focusPacks: resolved.focusPacks.length ? resolved.focusPacks : undefined,
			extraTools: extraMap.size > 0 ? Array.from(extraMap.values()) : undefined,
			toolGroups: params.toolGroups,
			provider,
			model,
			sessionFallbackModel,
			thinkingLevel: params.thinkingLevel,
			readOnly,
			timeoutMs,
			maxTurns: params.maxTurns,
			maxTokens: params.maxTokens,
			signal: params.signal,
			deferredTaskId,
		});
	if (isAsync) {
		executeChild().catch(() => {});
		return { ok: true, runId: runRow.id, branchNodeId, anchorNodeId: effectiveAnchorNodeId, scopeId: childScopeId, role, status: "running", error: "", summary: "", deferredTaskId, roleProfile: profile.id, spawnMode, workingDir, forkedFromRunId, forkPrefixLen: forkPrefix.forkPrefixLen, provider: provider ?? null, model: model ?? null };
	}
	const result = await executeChild();
	return { ok: result.ok, runId: runRow.id, branchNodeId, anchorNodeId: effectiveAnchorNodeId, scopeId: childScopeId, role, status: result.status, error: result.error, summary: result.summary, deferredTaskId, roleProfile: profile.id, spawnMode, workingDir, forkedFromRunId, forkPrefixLen: forkPrefix.forkPrefixLen, provider: provider ?? null, model: model ?? null };
}

export * from "./controls.js";
export * from "./transcript.js";
export { renderCompletionReport } from "./run-session.js";
export type { LaunchNodeBranchParams, LaunchNodeBranchResult, SubagentRunnerDeps } from "./types.js";
export { MAX_ORCHESTRATION_DEPTH, isSubagentActive } from "./node-registry.js";
