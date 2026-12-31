import * as crypto from "node:crypto";
import type { Hono } from "hono";
import { resolveCanvasHintCommandChain } from "../board-protocol.js";
import { distillNodeToExperienceCard, saveDistilledExperienceCard } from "../experience-distiller.js";
import {
	type CapabilityItemPatch,
	type WorkspaceRow,
	appendOpsNodeHint,
	deleteCapabilityItem,
	getCapabilityItemById,
	getFrontierCellById,
	getOpsNodeById,
	getSessionById,
	getWorkspaceById,
	listCapabilitiesByWorkspace,
	listFrontierByWorkspace,
	listOpsEdgesByWorkspace,
	listOpsNodesByWorkspace,
	listSessionsByWorkspace,
	setOpsGroupCollapsed,
	setOpsNodeGroup,
	setOpsNodeHintActive,
	setOpsNodeVerdict,
	updateCapabilityItem,
	updateFrontierCell,
	upsertCapabilityItem,
	upsertFrontierCell,
	upsertOpsEdge,
	upsertOpsNode,
} from "../db.js";
import { buildBranchProjection, computeHotColdSets } from "../graph-projection.js";
import { type OpsNodeType, isPentestPhase } from "../ops-graph.js";
import { autoIngestSecurityToolOutput } from "../runtime/tool-output-parsers.js";
import {
	type SubagentRunnerDeps,
	continueNodeSubSession,
	getNodeSubSessionHistory,
	launchNodeBranchSubagent,
	steerNodeSubagent,
} from "../subagent-runner.js";
import type {
	CapabilityKind,
	CapabilityStatus,
	FrontierState,
	HumanVerdict,
	SubagentSpawnMode,
} from "../types-canvas.js";
import type { RouteContext } from "./context.js";

const VALID_HUMAN_VERDICTS = new Set<HumanVerdict>(["unreviewed", "confirmed", "refuted", "waived"]);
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
const VALID_CAPABILITY_STATUSES = new Set<CapabilityStatus>(["active", "revoked"]);
const VALID_FRONTIER_STATES = new Set<FrontierState>([
	"untested",
	"running",
	"verified_clean",
	"vulnerable",
	"out_of_scope",
	"waived",
]);
const VALID_SPAWN_MODES = new Set<SubagentSpawnMode>(["deep_dive", "verify", "parallel_explore"]);

export function registerOpsRoutes(app: Hono, ctx: RouteContext): void {
	const { runtime } = ctx;

	const broadcastFullGraph = (workspaceId: string) => {
		const graph = runtime.opsGraph.getWorkspaceGraph(workspaceId);
		runtime.broadcastWorkspaceEvent(workspaceId, { type: "ops_graph_updated", workspaceId, graph });
		return graph;
	};

	const findWorkspaceNode = (workspaceId: string, nodeId: string) => {
		const node = getOpsNodeById(nodeId);
		if (!node || node.workspace_id !== workspaceId) return undefined;
		return node;
	};

	const resolveNodeParentSessionId = (ws: WorkspaceRow, requested?: string | null): string => {
		if (requested) {
			const session = getSessionById(requested);
			if (session && session.workspace_id === ws.id) return session.id;
		}
		const existing = listSessionsByWorkspace(ws.id);
		if (existing.length > 0) return existing[0].id;
		const created = runtime.createSessionRecord(ws, `${ws.name} · Canvas`, "general");
		return created.id;
	};

	const makeNodeRunnerDeps = (ws: WorkspaceRow, parentSessionId: string): SubagentRunnerDeps => ({
		workspaceId: ws.id,
		parentSessionId,
		agentFactory: runtime.agentFactory,
		deferredCoordinator: runtime.deferredCoordinator,
		canvasObserver: runtime.canvasObserver,
		emitToParent: (event) => runtime.broadcastWorkspaceEvent(ws.id, event),
		broadcastWorkspaceEvent: (workspaceId, event) => runtime.broadcastWorkspaceEvent(workspaceId, event),
	});

	const createOrUpdateOpsGroup = (
		workspaceId: string,
		input: {
			id?: string;
			label: string;
			summary?: string;
			nodeIds: string[];
			collapsed?: boolean;
			parentIds?: string[];
			extraMeta?: Record<string, unknown>;
		},
	): { groupId: string; memberIds: string[] } => {
		const groupId = input.id?.trim() || `group_${crypto.randomUUID().slice(0, 10)}`;
		const existing = getOpsNodeById(groupId);
		const memberIds = [
			...new Set(
				(input.nodeIds || [])
					.map((id) => String(id).trim())
					.filter((id) => id && id !== groupId)
					.filter((id) => {
						const node = getOpsNodeById(id);
						return Boolean(node && node.workspace_id === workspaceId);
					}),
			),
		];

		const byType: Record<string, number> = {};
		const byStatus: Record<string, number> = {};
		const bySeverity: Record<string, number> = {};
		for (const memberId of memberIds) {
			const member = getOpsNodeById(memberId);
			if (!member) continue;
			byType[member.node_type] = (byType[member.node_type] || 0) + 1;
			byStatus[member.status] = (byStatus[member.status] || 0) + 1;
			if (member.severity) bySeverity[member.severity] = (bySeverity[member.severity] || 0) + 1;
		}

		upsertOpsNode({
			id: groupId,
			workspace_id: workspaceId,
			node_type: "group",
			subtype: existing?.subtype || "group",
			label: input.label,
			status: existing?.status || "covered",
			summary: input.summary ?? existing?.summary ?? `已归组 ${memberIds.length} 个节点`,
			body_md: existing?.body_md ?? "",
			is_collapsed: input.collapsed !== undefined ? (input.collapsed ? 1 : 0) : undefined,
			meta: {
				memberIds,
				memberCount: memberIds.length,
				existingCount: memberIds.length,
				aggregate: { byType, byStatus, bySeverity },
				byType,
				byStatus,
				bySeverity,
				...(input.extraMeta ?? {}),
			},
		});
		setOpsNodeGroup(memberIds, groupId);
		for (const rawParent of input.parentIds ?? []) {
			const parentId = String(rawParent).trim();
			if (!parentId || parentId === groupId) continue;
			const parent = findWorkspaceNode(workspaceId, parentId);
			if (!parent) continue;
			upsertOpsEdge({
				workspace_id: workspaceId,
				source_id: parentId,
				target_id: groupId,
				relation: "contains",
				label: "分组",
			});
		}
		return { groupId, memberIds };
	};

	// ── Ops Graph Core ──

	app.get("/api/workspaces/:id/ops-graph", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const sessionId = c.req.query("sessionId") || undefined;
		const rawScope = c.req.query("scope");
		const scopeMode: "session" | "workspace" =
			rawScope === "session" && sessionId ? "session" : "workspace";
		return c.json({
			graph: runtime.opsGraph.getWorkspaceGraph(ws.id, { sessionId, scopeMode }),
		});
	});

	app.put("/api/workspaces/:id/ops-graph/phase", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as { phase?: string };
		if (!isPentestPhase(body.phase)) {
			return c.json(
				{ error: "Invalid phase. Allowed: recon, attack_surface, exploitation, verification, reporting" },
				400,
			);
		}
		const graph = runtime.opsGraph.setWorkspacePhase(ws.id, body.phase);
		runtime.broadcastWorkspaceDelta(ws.id, { phase: body.phase });
		return c.json({ graph });
	});

	app.post("/api/workspaces/:id/ops-graph/launch-campaign", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as { sessionId?: string | null; input?: string };
		const scope = runtime.opsGraph.getScopeConfig(ws.id);
		const defaultInput =
			body.input?.trim() ||
			`授权域名: ${scope.allowedDomains.join(", ")} | 授权IP: ${scope.allowedIPs.join(", ")} | 种子目标: ${scope.seedTargets.join(", ") || "请从工作区与scope.json发现"}`;
		runtime.opsGraph.setWorkspacePhase(ws.id, "recon");
		broadcastFullGraph(ws.id);
		const steps = runtime.opsGraph.buildStandardPentestCampaignSteps(ws.id);
		const run = await runtime.workflowEngine.runWorkflow({
			workspaceId: ws.id,
			sessionId: body.sessionId ?? null,
			name: `标准五阶段渗透战役 (${ws.name})`,
			input: defaultInput,
			steps,
			agentFactory: runtime.agentFactory,
			emit: (ev) => runtime.broadcastWorkspaceEvent(ws.id, ev),
			deferredCoordinator: runtime.deferredCoordinator,
			asyncTask: true,
		});
		return c.json({ run }, 202);
	});

	app.put("/api/workspaces/:id/ops-graph/scope", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
		const graph = runtime.opsGraph.saveScopeConfig(ws.id, body);
		runtime.broadcastWorkspaceDelta(ws.id, { scope: graph.scope as unknown as Record<string, unknown> });
		return c.json({ graph });
	});

	app.post("/api/workspaces/:id/ops-graph/nodes", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			id?: string;
			node_type?: OpsNodeType;
			subtype?: string;
			label?: string;
			status?: string;
			severity?: string | null;
			priority?: string | null;
			summary?: string;
			body_md?: string;
			parentId?: string;
			relation?: string;
			edgeLabel?: string;
		};
		if (!body.node_type || !body.label?.trim()) {
			return c.json({ error: "node_type and label are required" }, 400);
		}
		const graph = runtime.opsGraph.upsertManualNode(ws.id, {
			id: body.id,
			node_type: body.node_type,
			subtype: body.subtype,
			label: body.label.trim(),
			status: body.status,
			severity: body.severity,
			priority: body.priority,
			summary: body.summary,
			body_md: body.body_md,
			parentId: body.parentId,
			relation: body.relation,
			edgeLabel: body.edgeLabel,
		});
		runtime.broadcastWorkspaceEvent(ws.id, { type: "ops_graph_updated", workspaceId: ws.id, graph });
		return c.json({ graph }, 201);
	});

	app.patch("/api/workspaces/:id/ops-graph/nodes/:nodeId", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const nodeId = c.req.param("nodeId");
		const body = (await c.req.json().catch(() => ({}))) as {
			label?: string;
			subtype?: string;
			status?: string;
			severity?: string | null;
			priority?: string | null;
			summary?: string;
			body_md?: string;
		};
		try {
			const graph = runtime.opsGraph.updateManualNode(ws.id, nodeId, body);
			const updated = getOpsNodeById(nodeId);
			if (updated) {
				runtime.broadcastWorkspaceDelta(ws.id, { upsertNodes: [updated] });
			} else {
				runtime.broadcastWorkspaceEvent(ws.id, { type: "ops_graph_updated", workspaceId: ws.id, graph });
			}
			return c.json({ graph });
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
		}
	});

	app.delete("/api/workspaces/:id/ops-graph/nodes/:nodeId", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const nodeId = c.req.param("nodeId");
		try {
			const graph = runtime.opsGraph.deleteManualNode(ws.id, nodeId);
			runtime.broadcastWorkspaceDelta(ws.id, { removeNodeIds: [nodeId] });
			return c.json({ graph });
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
	});

	app.post("/api/workspaces/:id/ops-graph/edges", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			sourceId?: string;
			targetId?: string;
			relation?: string;
			label?: string;
		};
		if (!body.sourceId || !body.targetId) {
			return c.json({ error: "sourceId and targetId are required" }, 400);
		}
		const edge = upsertOpsEdge({
			workspace_id: ws.id,
			source_id: body.sourceId,
			target_id: body.targetId,
			relation: body.relation || "relates",
			label: body.label || "",
		});
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		if (edge) {
			runtime.broadcastWorkspaceDelta(ws.id, { upsertEdges: [edge] });
		}
		return c.json({ graph }, 201);
	});

	app.get("/api/workspaces/:id/ops-graph/export", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const rawFmt = (c.req.query("format") || "markdown").toLowerCase();
		const format = rawFmt === "html" || rawFmt === "sarif" ? rawFmt : "markdown";
		return c.json(runtime.opsGraph.exportReport(ws.id, format));
	});

	// ── Canvas-First Branch Orchestration ──

	app.get("/api/workspaces/:id/ops/nodes/:nodeId/session", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
		if (!node) return c.json({ error: "Node not found" }, 404);
		const history = getNodeSubSessionHistory(node.id);
		const projection = buildBranchProjection(ws.id, node.id);
		return c.json({ ...history, projection, branchProjection: projection });
	});

	app.post("/api/workspaces/:id/ops/nodes/:nodeId/spawn", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
		if (!node) return c.json({ error: "Node not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			role?: string;
			task?: string;
			mode?: string;
			packs?: string[];
			spawnMode?: string;
			roleProfile?: string;
			provider?: string;
			model?: string;
			thinkingLevel?: string;
			readOnly?: boolean;
			timeoutSeconds?: number;
			async?: boolean;
			parentSessionId?: string;
			anchorNodeId?: string;
			branchTitle?: string;
		};
		const spawnMode: SubagentSpawnMode = VALID_SPAWN_MODES.has(body.spawnMode as SubagentSpawnMode)
			? (body.spawnMode as SubagentSpawnMode)
			: "deep_dive";
		const role = body.role?.trim() || (spawnMode === "verify" ? "verifier" : "branch-explorer");
		const task =
			body.task?.trim() ||
			`围绕画布节点「${node.label}」(${node.node_type}/${node.status}) 开展${
				spawnMode === "verify" ? "独立复核验证" : spawnMode === "parallel_explore" ? "并行探索" : "定向深挖"
			}，将关键证据与结论回写到画布节点。`;
		const parentSessionId = resolveNodeParentSessionId(ws, body.parentSessionId ?? null);
		const anchorNodeId =
			body.anchorNodeId && findWorkspaceNode(ws.id, body.anchorNodeId) ? body.anchorNodeId : node.id;
		const deps = makeNodeRunnerDeps(ws, parentSessionId);
		const result = await launchNodeBranchSubagent(deps, {
			role,
			task,
			mode: body.mode,
			packs: Array.isArray(body.packs) ? body.packs.map(String) : undefined,
			spawnMode,
			roleProfile: body.roleProfile,
			provider: body.provider,
			model: body.model,
			thinkingLevel: body.thinkingLevel,
			readOnly: body.readOnly,
			timeoutSeconds: body.timeoutSeconds,
			async: body.async !== false,
			anchorNodeId,
			branchTitle: body.branchTitle,
		});
		if (!result.ok) {
			return c.json({ ...result, error: result.error || "Failed to spawn branch subagent" }, 400);
		}
		broadcastFullGraph(ws.id);
		return c.json({
			ok: true,
			runId: result.runId,
			branchNodeId: result.branchNodeId,
			anchorNodeId: result.anchorNodeId,
			role: result.role,
			status: result.status,
			spawnMode: result.spawnMode,
		});
	});

	app.post("/api/workspaces/:id/ops/nodes/:nodeId/message", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
		if (!node) return c.json({ error: "Node not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			message?: string;
			text?: string;
			roleProfile?: string;
			provider?: string;
			model?: string;
			thinkingLevel?: string;
			parentSessionId?: string;
		};
		const message = (body.message ?? body.text ?? "").trim();
		if (!message) return c.json({ error: "message is required" }, 400);
		const parentSessionId = resolveNodeParentSessionId(ws, body.parentSessionId ?? null);
		const deps = makeNodeRunnerDeps(ws, parentSessionId);
		try {
			const result = await continueNodeSubSession(deps, {
				workspaceId: ws.id,
				parentSessionId,
				nodeId: node.id,
				message,
				roleProfile: body.roleProfile,
				provider: body.provider,
				model: body.model,
				thinkingLevel: body.thinkingLevel,
			});
			const graph = broadcastFullGraph(ws.id);
			return c.json({ ...result, graph });
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
	});

	app.post("/api/workspaces/:id/ops/nodes/:nodeId/hints", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
		if (!node) return c.json({ error: "Node not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			text?: string;
			steerIfRunning?: boolean;
			author?: string;
		};
		const text = (body.text ?? "").trim();
		if (!text) return c.json({ error: "text is required" }, 400);
		const author: "human" | "planner" = body.author === "planner" ? "planner" : "human";
		const updated = appendOpsNodeHint(node.id, { text, author });
		if (!updated) return c.json({ error: "Node not found" }, 404);
		const chainRoute = resolveCanvasHintCommandChain(ws.id, node.id, text, "hint");
		let steered = false;
		let live = false;
		let runId: string | null = null;
		let steeredTarget: "leader" | "subagent" | "main_session" | "none" = "none";
		let steeredSessionIds: string[] = [];
		if (body.steerIfRunning !== false) {
			const routedMsg =
				chainRoute?.envelopeMessage ??
				`[画布节点人工 Hint / 标记提醒 | 节点: ${node.label} (${node.id})]\n${text}\n\n请优先响应该画布提醒并同步更新画布节点状态。`;
			if (chainRoute?.routeType === "owning_leader" && chainRoute.ownerLeaderId) {
				// First try steering a live Depth-1 Domain Leader directly; fallback to active workspace main session
				const liveLeaderSteer = await steerNodeSubagent(chainRoute.ownerLeaderId, routedMsg, {
					recordHint: false,
					author,
				});
				if (liveLeaderSteer.steered) {
					steered = true;
					live = true;
					runId = liveLeaderSteer.runId;
					steeredTarget = "leader";
				} else {
					const leaderSteer = await runtime.steerRunningWorkspaceMainSessions(ws.id, routedMsg);
					if (leaderSteer.steered) {
						steered = true;
						live = true;
						steeredTarget = "leader";
						steeredSessionIds = leaderSteer.steeredSessionIds;
					}
				}
			}
			if (!steered) {
				const steerResult = await steerNodeSubagent(node.id, routedMsg, { recordHint: false, author });
				steered = steerResult.steered;
				live = steerResult.live;
				runId = steerResult.runId;
				if (steered) {
					steeredTarget = "subagent";
				} else {
					const mainSteer = await runtime.steerRunningWorkspaceMainSessions(ws.id, routedMsg);
					if (mainSteer.steered) {
						steered = true;
						live = true;
						steeredTarget = "main_session";
						steeredSessionIds = mainSteer.steeredSessionIds;
					}
				}
			}
		}
		const latestNode = getOpsNodeById(node.id) ?? updated;
		runtime.broadcastWorkspaceDelta(ws.id, { upsertNodes: [latestNode] });
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		return c.json({
			ok: true,
			node: latestNode,
			steered,
			live,
			runId,
			steeredTarget,
			steeredSessionIds,
			chainRoute: chainRoute
				? {
						routeType: chainRoute.routeType,
						ownerLeaderId: chainRoute.ownerLeaderId,
						activeWorkerRunId: chainRoute.activeWorkerRunId,
						boardRev: chainRoute.boardRev,
					}
				: null,
			graph,
		});
	});

	app.patch("/api/workspaces/:id/ops/nodes/:nodeId/hints/:hintId", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
		if (!node) return c.json({ error: "Node not found" }, 404);
		const hintId = c.req.param("hintId");
		const body = (await c.req.json().catch(() => ({}))) as { active?: unknown };
		if (typeof body.active !== "boolean") {
			return c.json({ error: "active boolean is required" }, 400);
		}
		const updated = setOpsNodeHintActive(node.id, hintId, body.active);
		if (!updated) return c.json({ error: "Hint not found" }, 404);
		runtime.broadcastWorkspaceDelta(ws.id, { upsertNodes: [updated] });
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		return c.json({ ok: true, node: updated, graph });
	});

	app.patch("/api/workspaces/:id/ops/nodes/:nodeId/verdict", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
		if (!node) return c.json({ error: "Node not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as { verdict?: string };
		if (!body.verdict || !VALID_HUMAN_VERDICTS.has(body.verdict as HumanVerdict)) {
			return c.json({ error: "Invalid verdict. Allowed: unreviewed, confirmed, refuted, waived" }, 400);
		}
		const verdict = body.verdict as HumanVerdict;
		const updated = setOpsNodeVerdict(node.id, verdict);
		if (!updated) return c.json({ error: "Node not found" }, 404);
		let steered = false;
		let steeredTarget: "subagent" | "main_session" | "none" = "none";
		if (verdict !== "unreviewed") {
			const verdictNoticeMap: Record<Exclude<HumanVerdict, "unreviewed">, string> = {
				confirmed: "已确认（请优先沿此分支推进）",
				refuted: "已证伪（请停止在该分支继续投入，不要再将其作为前提）",
				waived: "已跳过（暂不处理该分支，请切换其它方向）",
			};
			const verdictSteerMsg = `[画布节点人工裁决 | 节点: ${node.label} (${node.id}) → ${verdictNoticeMap[verdict]}]`;
			const subSteer = await steerNodeSubagent(node.id, verdictSteerMsg, { recordHint: false, author: "human" });
			if (subSteer.steered) {
				steered = true;
				steeredTarget = "subagent";
			} else {
				const mainSteer = await runtime.steerRunningWorkspaceMainSessions(ws.id, verdictSteerMsg);
				if (mainSteer.steered) {
					steered = true;
					steeredTarget = "main_session";
				}
			}
		}
		runtime.broadcastWorkspaceDelta(ws.id, { upsertNodes: [updated] });
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		return c.json({ ok: true, node: updated, steered, steeredTarget, graph });
	});

	// ── Command-Chain Deep-Dive Request (Routes via Planner -> Owning Leader; NEVER bypasses Leader) ──

	app.post("/api/workspaces/:id/ops/nodes/:nodeId/request-deep-dive", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
		if (!node) return c.json({ error: "Node not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			reason?: string;
			domain?: string;
			author?: string;
		};
		const reason =
			(body.reason ?? "").trim() ||
			`请围绕节点「${node.label}」评估是否拆分子分支并行深挖或升格领域 Leader。`;
		const author: "human" | "planner" = body.author === "planner" ? "planner" : "human";
		const hintEntryText = `[请 Leader 拆分支深挖${body.domain ? ` / ${body.domain}` : ""}] ${reason}`;
		const updated = appendOpsNodeHint(node.id, { text: hintEntryText, author });
		if (!updated) return c.json({ error: "Node not found" }, 404);

		const chainRoute = resolveCanvasHintCommandChain(ws.id, node.id, reason, "deep_dive");
		let steered = false;
		let live = false;
		let runId: string | null = null;
		let steeredTarget: "leader" | "main_session" | "none" = "none";
		let steeredSessionIds: string[] = [];

		if (chainRoute) {
			if (chainRoute.routeType === "owning_leader" && chainRoute.ownerLeaderId) {
				const liveLeaderSteer = await steerNodeSubagent(chainRoute.ownerLeaderId, chainRoute.envelopeMessage, {
					recordHint: false,
					author,
				});
				if (liveLeaderSteer.steered) {
					steered = true;
					live = true;
					runId = liveLeaderSteer.runId;
					steeredTarget = "leader";
				}
			}
			if (!steered) {
				const mainSteer = await runtime.steerRunningWorkspaceMainSessions(ws.id, chainRoute.envelopeMessage);
				if (mainSteer.steered) {
					steered = true;
					live = true;
					steeredTarget = chainRoute.routeType === "owning_leader" ? "leader" : "main_session";
					steeredSessionIds = mainSteer.steeredSessionIds;
				}
			}
		}

		const latestNode = getOpsNodeById(node.id) ?? updated;
		runtime.broadcastWorkspaceDelta(ws.id, { upsertNodes: [latestNode] });
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		return c.json({
			ok: true,
			node: latestNode,
			steered,
			live,
			runId,
			steeredTarget,
			steeredSessionIds,
			chainRoute: chainRoute
				? {
						routeType: chainRoute.routeType,
						ownerLeaderId: chainRoute.ownerLeaderId,
						activeWorkerRunId: chainRoute.activeWorkerRunId,
						boardRev: chainRoute.boardRev,
					}
				: null,
			graph,
		});
	});

	// ── One-Click Experience Distillation (Node -> Editable Markdown Draft -> Local Skill / KB) ──

	app.post("/api/workspaces/:id/ops/nodes/:nodeId/distill", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const node = findWorkspaceNode(ws.id, c.req.param("nodeId"));
		if (!node) return c.json({ error: "Node not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			targetKind?: "skill" | "kb";
			domain?: string;
		};
		try {
			const draft = distillNodeToExperienceCard({
				workspaceId: ws.id,
				nodeId: node.id,
				targetKind: body.targetKind,
				domain: body.domain,
			});
			return c.json({ ok: true, draft });
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
	});

	app.post("/api/workspaces/:id/ops/distill/save", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			slug?: string;
			targetKind?: "skill" | "kb";
			domain?: string;
			markdown?: string;
		};
		if (!body.slug?.trim() || !body.markdown?.trim()) {
			return c.json({ error: "slug and markdown are required" }, 400);
		}
		try {
			const saved = saveDistilledExperienceCard({
				slug: body.slug.trim(),
				targetKind: body.targetKind === "kb" ? "kb" : "skill",
				domain: body.domain?.trim() || "general",
				markdown: body.markdown,
			});
			// Immediately refresh in-memory registries so the distilled card takes effect on the next turn
			runtime.skillRegistry.invalidateCache();
			runtime.kbManager.invalidateCache();
			return c.json({ ...saved }, 201);
		} catch (err) {
			return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
		}
	});

	app.post("/api/workspaces/:id/ops/groups", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			label?: string;
			summary?: string;
			nodeIds?: string[];
			node_ids?: string[];
			collapsed?: boolean;
			groupId?: string;
			parentIds?: string[];
		};
		const label = body.label?.trim();
		const rawNodeIds = Array.isArray(body.nodeIds)
			? body.nodeIds
			: Array.isArray(body.node_ids)
				? body.node_ids
				: [];
		if (!label) return c.json({ error: "label is required" }, 400);
		if (rawNodeIds.length === 0) return c.json({ error: "nodeIds[] is required" }, 400);
		const { groupId, memberIds } = createOrUpdateOpsGroup(ws.id, {
			id: body.groupId?.trim(),
			label,
			summary: body.summary,
			nodeIds: rawNodeIds.map(String),
			collapsed: Boolean(body.collapsed),
			parentIds: Array.isArray(body.parentIds) ? body.parentIds.map(String) : undefined,
		});
		const graph = broadcastFullGraph(ws.id);
		return c.json({ ok: true, groupId, group: getOpsNodeById(groupId) ?? null, memberIds, graph }, 201);
	});

	app.patch("/api/workspaces/:id/ops/groups/:groupId/collapse", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const group = findWorkspaceNode(ws.id, c.req.param("groupId"));
		if (!group) return c.json({ error: "Group not found" }, 404);
		if (group.node_type !== "group") return c.json({ error: "Node is not a group macro node" }, 400);
		const body = (await c.req.json().catch(() => ({}))) as { collapsed?: boolean };
		if (typeof body.collapsed !== "boolean") {
			return c.json({ error: "collapsed boolean is required" }, 400);
		}
		const updated = setOpsGroupCollapsed(group.id, body.collapsed);
		if (updated) {
			runtime.broadcastWorkspaceDelta(ws.id, { upsertNodes: [updated] });
		}
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		return c.json({ ok: true, group: updated, graph });
	});

	app.post("/api/workspaces/:id/ops/cold-fold", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const nodes = listOpsNodesByWorkspace(ws.id);
		const edges = listOpsEdgesByWorkspace(ws.id);
		const sets = computeHotColdSets(nodes, edges);
		const existingGroups = nodes.filter((node) => node.node_type === "group");

		const foldedGroups: Array<{
			groupId: string;
			label: string;
			rootParentId: string | null;
			memberIds: string[];
		}> = [];

		for (const cluster of sets.coldClusters) {
			if (cluster.memberIds.length < 2) continue;
			const foldKey = cluster.rootParentId ?? [...cluster.memberIds].sort().join("|");
			let existingGroupId: string | undefined;
			for (const group of existingGroups) {
				try {
					const meta = JSON.parse(group.meta_json || "{}") as Record<string, unknown>;
					if (meta.coldFoldKey === foldKey) {
						existingGroupId = group.id;
						break;
					}
				} catch {
					/* ignore malformed meta */
				}
			}

			let memberIds = cluster.memberIds.filter((id) => {
				const node = getOpsNodeById(id);
				return Boolean(node && node.workspace_id === ws.id);
			});
			if (existingGroupId) {
				const existingGroup = getOpsNodeById(existingGroupId);
				if (existingGroup) {
					try {
						const meta = JSON.parse(existingGroup.meta_json || "{}") as { memberIds?: unknown };
						if (Array.isArray(meta.memberIds)) {
							const previous = meta.memberIds.map(String).filter((id) => {
								const node = getOpsNodeById(id);
								return Boolean(node && node.workspace_id === ws.id) && !sets.hotIds.has(id);
							});
							memberIds = [...new Set([...previous, ...memberIds])];
						}
					} catch {
						/* ignore malformed meta */
					}
				}
			}

			const groupId =
				existingGroupId ||
				`group_cold_${crypto.createHash("sha1").update(`${ws.id}:${foldKey}`).digest("hex").slice(0, 10)}`;
			const result = createOrUpdateOpsGroup(ws.id, {
				id: groupId,
				label: cluster.suggestedLabel,
				summary: `自动冷分支折叠：共同父节点 ${cluster.rootParentId ?? "无"}，成员 ${memberIds.length} 个`,
				nodeIds: memberIds,
				collapsed: true,
				extraMeta: {
					coldFold: true,
					coldFoldKey: foldKey,
					rootParentId: cluster.rootParentId,
				},
			});
			foldedGroups.push({
				groupId: result.groupId,
				label: cluster.suggestedLabel,
				rootParentId: cluster.rootParentId,
				memberIds: result.memberIds,
			});
		}

		const snapshot = broadcastFullGraph(ws.id);
		return c.json({
			ok: true,
			foldedClusters: foldedGroups.length,
			foldedNodes: foldedGroups.reduce((sum, group) => sum + group.memberIds.length, 0),
			hotCount: sets.hotIds.size,
			coldCandidateCount: sets.coldCandidateIds.size,
			hotIds: [...sets.hotIds],
			coldCandidateIds: [...sets.coldCandidateIds],
			groups: foldedGroups,
			snapshot,
			graph: snapshot,
		});
	});

	// ── Capability Ledger ──

	app.get("/api/workspaces/:id/ops/capabilities", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		return c.json({ capabilities: listCapabilitiesByWorkspace(ws.id) });
	});

	app.post("/api/workspaces/:id/ops/capabilities", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			kind?: string;
			holder?: string;
			verb?: string;
			object?: string;
			value_summary?: string;
			evidence?: string;
			source_node_id?: string | null;
			verified?: boolean;
			pinned?: boolean;
			status?: string;
		};
		if (!body.kind || !VALID_CAPABILITY_KINDS.has(body.kind as CapabilityKind)) {
			return c.json(
				{ error: "Invalid kind. Allowed: credential, session, key, offset, primitive, endpoint, symbol, other" },
				400,
			);
		}
		if (!body.holder?.trim() || !body.verb?.trim() || !body.object?.trim()) {
			return c.json({ error: "holder, verb and object are required" }, 400);
		}
		if (body.status !== undefined && !VALID_CAPABILITY_STATUSES.has(body.status as CapabilityStatus)) {
			return c.json({ error: "Invalid status. Allowed: active, revoked" }, 400);
		}
		const capability = upsertCapabilityItem({
			workspace_id: ws.id,
			kind: body.kind as CapabilityKind,
			holder: body.holder.trim(),
			verb: body.verb.trim(),
			object: body.object.trim(),
			value_summary: body.value_summary ?? "",
			evidence: body.evidence ?? "",
			source_node_id: body.source_node_id ?? null,
			verified: body.verified,
			pinned: body.pinned,
			status: body.status as CapabilityStatus | undefined,
		});
		runtime.broadcastWorkspaceDelta(ws.id, { upsertCapabilities: [capability] });
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		return c.json({ capability, capabilities: listCapabilitiesByWorkspace(ws.id), graph }, 201);
	});

	app.patch("/api/workspaces/:id/ops/capabilities/:capId", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const existing = getCapabilityItemById(c.req.param("capId"));
		if (!existing || existing.workspace_id !== ws.id) {
			return c.json({ error: "Capability not found" }, 404);
		}
		const body = (await c.req.json().catch(() => ({}))) as {
			source_node_id?: string | null;
			kind?: string;
			holder?: string;
			verb?: string;
			object?: string;
			value_summary?: string;
			evidence?: string;
			verified?: boolean;
			pinned?: boolean;
			status?: string;
		};
		const patch: CapabilityItemPatch = {};
		if (body.source_node_id !== undefined) patch.source_node_id = body.source_node_id;
		if (body.kind !== undefined) {
			if (!VALID_CAPABILITY_KINDS.has(body.kind as CapabilityKind)) {
				return c.json({ error: "Invalid kind" }, 400);
			}
			patch.kind = body.kind as CapabilityKind;
		}
		if (body.holder !== undefined) patch.holder = String(body.holder);
		if (body.verb !== undefined) patch.verb = String(body.verb);
		if (body.object !== undefined) patch.object = String(body.object);
		if (body.value_summary !== undefined) patch.value_summary = String(body.value_summary);
		if (body.evidence !== undefined) patch.evidence = String(body.evidence);
		if (body.verified !== undefined) patch.verified = body.verified ? 1 : 0;
		if (body.pinned !== undefined) patch.pinned = body.pinned ? 1 : 0;
		if (body.status !== undefined) {
			if (!VALID_CAPABILITY_STATUSES.has(body.status as CapabilityStatus)) {
				return c.json({ error: "Invalid status" }, 400);
			}
			patch.status = body.status as CapabilityStatus;
		}
		const capability = updateCapabilityItem(existing.id, patch);
		if (capability) {
			runtime.broadcastWorkspaceDelta(ws.id, { upsertCapabilities: [capability] });
		}
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		return c.json({ ok: true, capability, graph });
	});

	app.delete("/api/workspaces/:id/ops/capabilities/:capId", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const existing = getCapabilityItemById(c.req.param("capId"));
		if (!existing || existing.workspace_id !== ws.id) {
			return c.json({ error: "Capability not found" }, 404);
		}
		const ok = deleteCapabilityItem(existing.id);
		if (ok) {
			runtime.broadcastWorkspaceDelta(ws.id, { removeCapabilityIds: [existing.id] });
		}
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		return c.json({ ok, graph });
	});

	// ── Coverage Frontier Matrix ──

	app.get("/api/workspaces/:id/ops/frontier", (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		return c.json({ frontier: listFrontierByWorkspace(ws.id) });
	});

	app.post("/api/workspaces/:id/ops/frontier", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			surface?: string;
			risk_area?: string;
			vector?: string;
			actor?: string;
			state?: string;
			linked_node_id?: string | null;
			notes?: string;
		};
		if (!body.surface?.trim() || !body.risk_area?.trim()) {
			return c.json({ error: "surface and risk_area are required" }, 400);
		}
		if (body.state !== undefined && !VALID_FRONTIER_STATES.has(body.state as FrontierState)) {
			return c.json(
				{ error: "Invalid state. Allowed: untested, running, verified_clean, vulnerable, out_of_scope, waived" },
				400,
			);
		}
		const cell = upsertFrontierCell({
			workspace_id: ws.id,
			surface: body.surface.trim(),
			risk_area: body.risk_area.trim(),
			vector: body.vector ?? "",
			actor: body.actor ?? "",
			state: body.state as FrontierState | undefined,
			linked_node_id: body.linked_node_id ?? null,
			notes: body.notes ?? "",
		});
		runtime.broadcastWorkspaceDelta(ws.id, { upsertFrontier: [cell] });
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		return c.json({ cell, frontier: listFrontierByWorkspace(ws.id), graph }, 201);
	});

	app.patch("/api/workspaces/:id/ops/frontier/:cellId", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const existing = getFrontierCellById(c.req.param("cellId"));
		if (!existing || existing.workspace_id !== ws.id) {
			return c.json({ error: "Frontier cell not found" }, 404);
		}
		const body = (await c.req.json().catch(() => ({}))) as {
			surface?: string;
			risk_area?: string;
			vector?: string;
			actor?: string;
			state?: string;
			linked_node_id?: string | null;
			notes?: string;
		};
		const patch: {
			surface?: string;
			risk_area?: string;
			vector?: string;
			actor?: string;
			state?: FrontierState;
			linked_node_id?: string | null;
			notes?: string;
		} = {};
		if (body.surface !== undefined) patch.surface = String(body.surface);
		if (body.risk_area !== undefined) patch.risk_area = String(body.risk_area);
		if (body.vector !== undefined) patch.vector = String(body.vector);
		if (body.actor !== undefined) patch.actor = String(body.actor);
		if (body.state !== undefined) {
			if (!VALID_FRONTIER_STATES.has(body.state as FrontierState)) {
				return c.json({ error: "Invalid state" }, 400);
			}
			patch.state = body.state as FrontierState;
		}
		if (body.linked_node_id !== undefined) patch.linked_node_id = body.linked_node_id;
		if (body.notes !== undefined) patch.notes = String(body.notes);
		const cell = updateFrontierCell(existing.id, patch);
		if (cell) {
			runtime.broadcastWorkspaceDelta(ws.id, { upsertFrontier: [cell] });
		}
		const graph = runtime.opsGraph.getWorkspaceGraph(ws.id);
		return c.json({ ok: true, cell, graph });
	});

	// ── Deterministic CLI Output Parser -> Ops Graph & Frontier Auto-Ingest ──

	app.post("/api/workspaces/:id/ops/ingest-output", async (c) => {
		const ws = getWorkspaceById(c.req.param("id"));
		if (!ws) return c.json({ error: "Workspace not found" }, 404);
		const body = (await c.req.json().catch(() => ({}))) as {
			toolHint?: string;
			command?: string;
			stdout?: string;
			sessionId?: string | null;
		};
		if (!body.stdout || !body.stdout.trim()) {
			return c.json({ error: "stdout is required" }, 400);
		}
		const summary = autoIngestSecurityToolOutput({
			workspaceId: ws.id,
			sessionId: body.sessionId ?? null,
			toolHint: body.toolHint,
			command: body.command,
			stdout: body.stdout,
		});
		if (summary.nodesUpserted > 0) {
			broadcastFullGraph(ws.id);
		}
		const graph = runtime.opsGraph.getWorkspaceGraph(
			ws.id,
			body.sessionId ? { sessionId: body.sessionId, scopeMode: "session" } : undefined,
		);
		return c.json({ ok: true, summary, graph });
	});
}
