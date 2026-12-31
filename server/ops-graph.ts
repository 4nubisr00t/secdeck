import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { type ExtensionFactory, type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import {
	type OpsEdgeRow,
	type OpsNodeRow,
	deleteOpsNodeRow,
	getOpsNodeById,
	getPrimaryActivitySessionId,
	getWorkspaceById,
	listCapabilitiesByWorkspace,
	listOpsBoardFacts,
	listFrontierByWorkspace,
	listOpsEdgesByWorkspace,
	listOpsNodesByWorkspace,
	listSessionsByWorkspace,
	setOpsNodeGroup,
	updateOpsNodeRow,
	upsertCapabilityItem,
	upsertFrontierCell,
	upsertOpsEdge,
	upsertOpsNode,
} from "./db.js";
import { evaluateFindingEvidence } from "./runtime/evidence-gate.js";
import type { SkillRegistry } from "./skill-registry.js";
import type {
	CapabilityItemRow,
	CapabilityKind,
	CoverageFrontierRow,
	FrontierState,
} from "./types-canvas.js";
import type { WorkflowStepSpec } from "./types-runtime.js";
import { getWorkspaceScopePath, getWorkspaceStateDir } from "./workspace-manager.js";

export type OpsNodeType = "scope" | "asset" | "intent" | "step" | "finding" | "report" | "group" | "analysis" | "leader";
export type PentestPhase = "recon" | "attack_surface" | "exploitation" | "verification" | "reporting";

export const PENTEST_PHASES: Array<{ id: PentestPhase; label: string; guidance: string }> = [
	{
		id: "recon",
		label: "1. 信息收集与资产测绘",
		guidance: "先全面盘点授权范围内的域名、端口、路由、技术栈、认证方式与源码入口，全部通过 ops_asset_upsert 落盘，不要跳过资产测绘直接盲打漏洞。",
	},
	{
		id: "attack_surface",
		label: "2. 攻击面建模与意图排队",
		guidance: "基于已落盘资产与源码入口梳理高价值攻击面，用 ops_intent_manage 按 high/medium/low 优先级建立待测意图队列并产出阶段报告。",
	},
	{
		id: "exploitation",
		label: "3. 定向探测与漏洞验证",
		guidance: "按高优意图逐项开展最小化探测与利用验证，记录 ops_step_log，发现漏洞用 ops_finding_upsert 写入结构化复现回执（reproCommand/reproHttpUrl/expectedIndicator）。",
	},
	{
		id: "verification",
		label: "4. 独立复核与误报剔除",
		guidance: "不扩散新攻击面；委派只读 verifier 逐条复测 hypothesis/verified_poc，剔除无法复现的 false_positive。",
	},
	{
		id: "reporting",
		label: "5. 证据汇总与报告交付",
		guidance: "核对所有 verified_poc 证据与影响面，调用 ops_phase_report 输出最终可执行交付报告。",
	},
];

export function isPentestPhase(v: unknown): v is PentestPhase {
	return PENTEST_PHASES.some((p) => p.id === v);
}

export interface OpsScopeConfig {
	enabled: boolean;
	strictMode: boolean;
	allowedDomains: string[];
	allowedIPs: string[];
	blockedTargets: string[];
	ignoredHostTokens: string[];
	seedTargets: string[];
	notes: string;
}

export interface OpsGraphStats {
	assetsTotal: number;
	assetsCovered: number;
	intentsOpen: number;
	stepsTotal: number;
	findingsConfirmed: number;
	findingsHypothesis: number;
	reportsTotal: number;
	groupsTotal: number;
	capabilitiesActive: number;
	frontierOpen: number;
	humanConfirmed: number;
}

export interface OpsGraphSnapshot {
	scope: OpsScopeConfig;
	currentPhase: PentestPhase;
	nodes: OpsNodeRow[];
	edges: OpsEdgeRow[];
	capabilities: CapabilityItemRow[];
	frontier: CoverageFrontierRow[];
	stats: OpsGraphStats;
}

const DEFAULT_SCOPE: OpsScopeConfig = {
	enabled: true,
	strictMode: true,
	allowedDomains: ["localhost", "*.local", "*.lab", "*.ctf", "*.internal"],
	allowedIPs: ["127.0.0.1", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
	blockedTargets: ["169.254.169.254", "metadata.google.internal"],
	ignoredHostTokens: ["kali-linux", "pentest-workspace", "pentest-skills"],
	seedTargets: [],
	notes: "",
};

function makeDeterministicId(prefix: string, workspaceId: string, key: string): string {
	const hash = crypto.createHash("sha1").update(`${workspaceId}:${prefix}:${key.toLowerCase()}`).digest("hex").slice(0, 12);
	return `${prefix}_${hash}`;
}

function normalizeStringList(raw: unknown, fallback: string[]): string[] {
	if (!Array.isArray(raw)) return fallback;
	return [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))];
}

function escapeHtml(src: string): string {
	return src
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

export class OpsGraphManager {
	/** Newest-first three-layer Fact nodes for the live war board/canvas. */
	getBoardFacts(workspaceId: string): OpsNodeRow[] {
		return listOpsBoardFacts(workspaceId);
	}

	getScopeRootId(workspaceId: string): string {
		return `scope_root_${workspaceId.slice(0, 8)}`;
	}

	getScopeConfig(workspaceId: string): OpsScopeConfig {
		const ws = getWorkspaceById(workspaceId);
		if (!ws) return { ...DEFAULT_SCOPE };
		const scopeFile = getWorkspaceScopePath(ws);
		if (!fs.existsSync(scopeFile)) {
			return { ...DEFAULT_SCOPE };
		}
		try {
			const parsed = JSON.parse(fs.readFileSync(scopeFile, "utf8")) as Record<string, unknown>;
			return {
				enabled: parsed.enabled !== false,
				strictMode: parsed.strictMode !== false,
				allowedDomains: normalizeStringList(parsed.allowedDomains, DEFAULT_SCOPE.allowedDomains),
				allowedIPs: normalizeStringList(parsed.allowedIPs, DEFAULT_SCOPE.allowedIPs),
				blockedTargets: normalizeStringList(parsed.blockedTargets, DEFAULT_SCOPE.blockedTargets),
				ignoredHostTokens: normalizeStringList(parsed.ignoredHostTokens, DEFAULT_SCOPE.ignoredHostTokens),
				seedTargets: normalizeStringList(parsed.seedTargets, []),
				notes: typeof parsed.notes === "string" ? parsed.notes : "",
			};
		} catch {
			return { ...DEFAULT_SCOPE };
		}
	}

	ensureScopeNodes(workspaceId: string): void {
		const scope = this.getScopeConfig(workspaceId);
		const rootId = this.getScopeRootId(workspaceId);
		const ws = getWorkspaceById(workspaceId);
		const summaryParts = [
			`域名 ${scope.allowedDomains.length} 项`,
			`网段/IP ${scope.allowedIPs.length} 项`,
			`种子目标 ${scope.seedTargets.length} 项`,
			scope.strictMode ? "严格越界拦截" : "宽松模式",
		];
		const bodyMd = [
			`# 授权测试范围 (${ws?.name || workspaceId})`,
			"",
			`- **严格作用域校验**: ${scope.strictMode ? "开启" : "关闭"}`,
			`- **允许域名**: ${scope.allowedDomains.join(", ") || "无"}`,
			`- **允许 IP/CIDR**: ${scope.allowedIPs.join(", ") || "无"}`,
			`- **黑名单排除**: ${scope.blockedTargets.join(", ") || "无"}`,
			`- **起始种子目标**: ${scope.seedTargets.join(", ") || "暂未设定"}`,
			scope.notes ? `\n## 备注\n${scope.notes}` : "",
		].join("\n");

		const existingRoot = getOpsNodeById(rootId);
		let preservedPhase: PentestPhase = "recon";
		if (existingRoot?.meta_json) {
			try {
				const parsedMeta = JSON.parse(existingRoot.meta_json) as { currentPhase?: unknown };
				if (isPentestPhase(parsedMeta.currentPhase)) preservedPhase = parsedMeta.currentPhase;
			} catch {
				/* ignore */
			}
		}
		upsertOpsNode({
			id: rootId,
			workspace_id: workspaceId,
			node_type: "scope",
			subtype: scope.strictMode ? "strict" : "relaxed",
			label: `授权范围 (${ws?.slug || "workspace"})`,
			status: scope.enabled ? "covered" : "disabled",
			summary: summaryParts.join(" | "),
			body_md: bodyMd,
			meta: {
				allowedDomains: scope.allowedDomains,
				allowedIPs: scope.allowedIPs,
				seedTargets: scope.seedTargets,
				currentPhase: preservedPhase,
			},
		});

		for (const seed of scope.seedTargets) {
			const seedId = makeDeterministicId("seed", workspaceId, seed);
			const existing = getOpsNodeById(seedId);
			upsertOpsNode({
				id: seedId,
				workspace_id: workspaceId,
				node_type: "asset",
				subtype: seed.startsWith("http") ? "webapp" : "host",
				label: seed,
				status: existing?.status || "unscanned",
				summary: existing?.summary || "人工设定的起始种子资产",
				body_md: existing?.body_md || `种子目标：\`${seed}\``,
				meta: { seed: true, target: seed },
			});
			upsertOpsEdge({
				workspace_id: workspaceId,
				source_id: rootId,
				target_id: seedId,
				relation: "contains",
				label: "种子目标",
			});
		}
	}

	syncAssetsJsonMirror(workspaceId: string): void {
		const ws = getWorkspaceById(workspaceId);
		if (!ws) return;
		const assets = listOpsNodesByWorkspace(workspaceId).filter((n) => n.node_type === "asset");
		const assetsPath = path.join(getWorkspaceStateDir(ws), "assets.json");
		const payload = {
			workspace: ws.slug,
			updated_at: new Date().toISOString(),
			subdomains: assets.filter((a) => a.subtype === "subdomain").map((a) => a.label),
			hosts: assets.filter((a) => a.subtype === "host" || a.subtype === "ip").map((a) => a.label),
			ports: assets.filter((a) => a.subtype === "port" || a.subtype === "service").map((a) => a.label),
			endpoints: assets.filter((a) => a.subtype === "webapp" || a.subtype === "endpoint").map((a) => a.label),
			technologies: assets.filter((a) => a.subtype === "tech").map((a) => a.label),
			total: assets.length,
		};
		try {
			fs.mkdirSync(path.dirname(assetsPath), { recursive: true });
			fs.writeFileSync(assetsPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
		} catch {
			/* ignore mirror write error */
		}
	}

	saveScopeConfig(workspaceId: string, nextPatch: Partial<OpsScopeConfig>): OpsGraphSnapshot {
		const ws = getWorkspaceById(workspaceId);
		if (!ws) throw new Error(`Workspace not found: ${workspaceId}`);
		const current = this.getScopeConfig(workspaceId);
		const merged: OpsScopeConfig = {
			enabled: nextPatch.enabled ?? current.enabled,
			strictMode: nextPatch.strictMode ?? current.strictMode,
			allowedDomains: nextPatch.allowedDomains ? normalizeStringList(nextPatch.allowedDomains, []) : current.allowedDomains,
			allowedIPs: nextPatch.allowedIPs ? normalizeStringList(nextPatch.allowedIPs, []) : current.allowedIPs,
			blockedTargets: nextPatch.blockedTargets ? normalizeStringList(nextPatch.blockedTargets, []) : current.blockedTargets,
			ignoredHostTokens: nextPatch.ignoredHostTokens
				? normalizeStringList(nextPatch.ignoredHostTokens, DEFAULT_SCOPE.ignoredHostTokens)
				: current.ignoredHostTokens,
			seedTargets: nextPatch.seedTargets ? normalizeStringList(nextPatch.seedTargets, []) : current.seedTargets,
			notes: nextPatch.notes !== undefined ? String(nextPatch.notes) : current.notes,
		};
		const scopeFile = getWorkspaceScopePath(ws);
		fs.mkdirSync(path.dirname(scopeFile), { recursive: true });
		fs.writeFileSync(scopeFile, JSON.stringify(merged, null, 2) + "\n", "utf8");
		this.ensureScopeNodes(workspaceId);
		this.syncAssetsJsonMirror(workspaceId);
		return this.getWorkspaceGraph(workspaceId);
	}

	getWorkspaceGraph(
		workspaceId: string,
		opts?: { sessionId?: string | null; scopeMode?: "session" | "workspace" },
	): OpsGraphSnapshot {
		this.ensureScopeNodes(workspaceId);
		const scope = this.getScopeConfig(workspaceId);
		const allNodes = listOpsNodesByWorkspace(workspaceId);
		const allEdges = listOpsEdgesByWorkspace(workspaceId);
		const allCapabilities = listCapabilitiesByWorkspace(workspaceId);
		const allFrontier = listFrontierByWorkspace(workspaceId);

		let nodes = allNodes;
		let edges = allEdges;
		let capabilities = allCapabilities;
		let frontier = allFrontier;

		if (opts?.scopeMode === "session" && opts.sessionId) {
			const sid = opts.sessionId;
			const allSessions = listSessionsByWorkspace(workspaceId, true);
			const primaryLegacySessionId = this.resolvePrimaryLegacySessionId(workspaceId, allSessions);
			const isPrimaryLegacySession = Boolean(primaryLegacySessionId && sid === primaryLegacySessionId);

			nodes = allNodes.filter((n) => {
				if (n.node_type === "scope") return true;
				if (n.session_id === sid || n.branch_session_id === sid) return true;
				if (!n.session_id && isPrimaryLegacySession) return true;
				return false;
			});
			const visibleIds = new Set(nodes.map((n) => n.id));
			edges = allEdges.filter((e) => visibleIds.has(e.source_id) && visibleIds.has(e.target_id));
			capabilities = allCapabilities.filter((c) => {
				if (c.source_node_id) return visibleIds.has(c.source_node_id);
				return isPrimaryLegacySession;
			});
			frontier = allFrontier.filter((f) => {
				if (f.linked_node_id) return visibleIds.has(f.linked_node_id);
				return isPrimaryLegacySession;
			});
		}

		const assets = nodes.filter((n) => n.node_type === "asset");
		const intents = nodes.filter((n) => n.node_type === "intent");
		const steps = nodes.filter((n) => n.node_type === "step");
		const findings = nodes.filter((n) => n.node_type === "finding");
		const reports = nodes.filter((n) => n.node_type === "report");
		const groups = nodes.filter((n) => n.node_type === "group");

		const isConfirmedFinding = (f: OpsNodeRow) =>
			f.status === "verified_poc" ||
			f.status === "confirmed" ||
			f.status === "verified" ||
			f.status === "submitted" ||
			f.status === "solved" ||
			f.human_verdict === "confirmed";
		const isRuledOutFinding = (f: OpsNodeRow) =>
			f.status === "false_positive" || f.status === "dead_end" || f.human_verdict === "refuted";
		const CLOSED_INTENT_STATUSES = new Set([
			"completed",
			"confirmed",
			"verified_poc",
			"dropped",
			"dead_end",
			"false_positive",
			"disabled",
			"out_of_scope",
		]);
		const isOpenIntent = (i: OpsNodeRow) =>
			!CLOSED_INTENT_STATUSES.has(i.status) && i.human_verdict !== "refuted" && i.human_verdict !== "waived";

		const stats: OpsGraphStats = {
			assetsTotal: assets.length,
			assetsCovered: assets.filter((a) => a.status === "covered" || a.status === "completed").length,
			intentsOpen: intents.filter(isOpenIntent).length,
			stepsTotal: steps.length,
			findingsConfirmed: findings.filter(isConfirmedFinding).length,
			findingsHypothesis: findings.filter((f) => !isConfirmedFinding(f) && !isRuledOutFinding(f)).length,
			reportsTotal: reports.length,
			groupsTotal: groups.length,
			capabilitiesActive: capabilities.filter((c) => c.status === "active").length,
			frontierOpen: frontier.filter(
				(f) => f.state === "untested" || f.state === "running" || f.state === "vulnerable",
			).length,
			humanConfirmed: nodes.filter((n) => n.human_verdict === "confirmed").length,
		};

		const currentPhase = this.getWorkspacePhase(workspaceId);
		return { scope, currentPhase, nodes, edges, capabilities, frontier, stats };
	}

	private resolvePrimaryLegacySessionId(
		workspaceId: string,
		allSessions: Array<{ id: string; title: string; session_file: string; created_at: number }>,
	): string | null {
		if (allSessions.length === 0) return null;
		const validIds = new Set(allSessions.map((s) => s.id));

		// 1. Prefer the session that actually executed tools (audit_logs activity)
		const auditOwner = getPrimaryActivitySessionId(workspaceId);
		if (auditOwner && validIds.has(auditOwner)) return auditOwner;

		// 2. Otherwise prefer sessions that actually have a persisted non-empty transcript file
		const withTranscript: Array<{ id: string; size: number; createdAt: number }> = [];
		for (const s of allSessions) {
			if (!s.session_file) continue;
			try {
				const st = fs.statSync(s.session_file);
				if (st.isFile() && st.size > 0) {
					withTranscript.push({ id: s.id, size: st.size, createdAt: s.created_at });
				}
			} catch {
				/* session file not yet created */
			}
		}
		if (withTranscript.length > 0) {
			withTranscript.sort((a, b) => b.size - a.size || a.createdAt - b.createdAt);
			return withTranscript[0].id;
		}

		// 3. Otherwise prefer a named session over auto-created generic empty sessions
		const genericTitles = new Set(["新会话", "session 1", "new session", ""]);
		const named = allSessions
			.filter((s) => !genericTitles.has(s.title.trim().toLowerCase()))
			.sort((a, b) => a.created_at - b.created_at);
		if (named.length > 0) return named[0].id;

		// 4. Only fall back to earliest session when the workspace has a single session
		if (allSessions.length === 1) return allSessions[0].id;
		return null;
	}

	getWorkspacePhase(workspaceId: string): PentestPhase {
		const root = getOpsNodeById(this.getScopeRootId(workspaceId));
		if (root?.meta_json) {
			try {
				const meta = JSON.parse(root.meta_json) as { currentPhase?: unknown };
				if (isPentestPhase(meta.currentPhase)) return meta.currentPhase;
			} catch {
				/* ignore */
			}
		}
		return "recon";
	}

	setWorkspacePhase(workspaceId: string, phase: PentestPhase): OpsGraphSnapshot {
		this.ensureScopeNodes(workspaceId);
		const rootId = this.getScopeRootId(workspaceId);
		const root = getOpsNodeById(rootId);
		let meta: Record<string, unknown> = {};
		if (root?.meta_json) {
			try {
				meta = JSON.parse(root.meta_json) as Record<string, unknown>;
			} catch {
				meta = {};
			}
		}
		meta.currentPhase = phase;
		if (root) {
			upsertOpsNode({
				id: root.id,
				workspace_id: workspaceId,
				node_type: "scope",
				subtype: root.subtype,
				label: root.label,
				status: root.status,
				summary: root.summary,
				body_md: root.body_md,
				meta,
			});
		}
		return this.getWorkspaceGraph(workspaceId);
	}

	buildStandardPentestCampaignSteps(workspaceId: string): WorkflowStepSpec[] {
		const ws = getWorkspaceById(workspaceId);
		const hasSource = Boolean(ws?.target_source_dir);
		const steps: WorkflowStepSpec[] = [
			{
				id: "recon",
				role: "web-audit",
				roleProfile: "web-audit",
				dependsOn: [],
				promptTemplate: [
					"【阶段一：信息收集与资产测绘】",
					"目标上下文：{{input}}",
					"1. 先调用 ops_scope_get 确认授权范围与起始种子目标。",
					"2. 对目标开展可控的信息收集（端口、子域、Web 路由、技术栈、认证机制），将每个发现的资产实时通过 ops_asset_upsert 写入 OpsGraph。",
					"3. 梳理首批高价值测试切入点，调用 ops_intent_manage 写入意图队列（按 high/medium/low 标优先级）。",
					"4. 完成后调用 ops_phase_advance(phase='attack_surface') 并调用 ops_phase_report 产出《阶段一：信息收集与资产清单》节点。",
				].join("\n"),
			},
		];

		if (hasSource) {
			steps.push({
				id: "whitebox_map",
				role: "whitebox",
				roleProfile: "whitebox",
				readOnly: true,
				dependsOn: [],
				promptTemplate: [
					"【并行阶段：白盒源码攻击面建模】",
					"1. 使用 source_list / source_grep / source_read 梳理已挂载目标源码的路由入口、鉴权中间件与高危 Sink。",
					"2. 将定位到的敏感路由写入 ops_asset_upsert，将可疑漏洞链按优先级写入 ops_intent_manage（附精确文件路径与行号）。",
					"3. 严禁修改源码，最后输出结构化白盒高危线索摘要。",
				].join("\n"),
			});
		}

		steps.push(
			{
				id: "exploit_probe",
				role: "web-audit",
				roleProfile: "web-audit",
				dependsOn: hasSource ? ["recon", "whitebox_map"] : ["recon"],
				promptTemplate: [
					"【阶段三：定向探测与漏洞验证】",
					"上游侦察/建模结果：\n{{prev}}",
					"1. 调用 ops_phase_advance(phase='exploitation') 进入定向验证阶段。",
					"2. 严格按 OpsGraph 中高优先级 intent 逐项执行最小化验证（优先使用 http_inspect 或授权内工具），每条验证记录 ops_step_log。",
					"3. 发现疑似或证实漏洞时，务必调用 ops_finding_upsert 并填写 reproCommand / reproHttpUrl / expectedIndicator 复现回执。",
					"4. 完成后调用 ops_phase_advance(phase='verification')。",
				].join("\n"),
			},
			{
				id: "verify_report",
				role: "verifier",
				roleProfile: "verifier",
				dependsOn: ["exploit_probe"],
				promptTemplate: [
					"【阶段四 & 五：独立复核去误报与最终报告落盘】",
					"验证阶段输出：\n{{prev}}",
					"1. 不扩展新攻击面；对 OpsGraph 中的所有 hypothesis / verified_poc 逐条按回执复核，无法复现的标记为 false_positive。",
					"2. 调用 ops_phase_advance(phase='reporting')，并调用 ops_phase_report 输出最终中文阶段交付报告节点。",
				].join("\n"),
			},
		);

		return steps;
	}

	upsertManualNode(
		workspaceId: string,
		input: {
			id?: string;
			sessionId?: string | null;
			node_type: OpsNodeType;
			subtype?: string;
			label: string;
			status?: string;
			severity?: string | null;
			priority?: string | null;
			summary?: string;
			body_md?: string;
			parentId?: string;
			relation?: string;
			edgeLabel?: string;
		},
	): OpsGraphSnapshot {
		this.ensureScopeNodes(workspaceId);
		const rootId = this.getScopeRootId(workspaceId);
		const nodeId =
			input.id ||
			makeDeterministicId(input.node_type, workspaceId, `${input.subtype || "item"}:${input.label}`);
		upsertOpsNode({
			id: nodeId,
			workspace_id: workspaceId,
			session_id: input.sessionId ?? undefined,
			node_type: input.node_type,
			subtype: input.subtype || "",
			label: input.label,
			status: input.status || "pending",
			severity: input.severity ?? null,
			priority: input.priority ?? null,
			summary: input.summary || "",
			body_md: input.body_md || "",
		});
		const parentId = input.parentId || rootId;
		if (parentId && parentId !== nodeId && getOpsNodeById(parentId)) {
			upsertOpsEdge({
				workspace_id: workspaceId,
				source_id: parentId,
				target_id: nodeId,
				relation: input.relation || "links",
				label: input.edgeLabel || "",
			});
		}
		if (input.node_type === "asset") this.syncAssetsJsonMirror(workspaceId);
		return this.getWorkspaceGraph(workspaceId);
	}

	updateManualNode(
		workspaceId: string,
		nodeId: string,
		patch: {
			label?: string;
			subtype?: string;
			status?: string;
			severity?: string | null;
			priority?: string | null;
			summary?: string;
			body_md?: string;
		},
	): OpsGraphSnapshot {
		const existing = getOpsNodeById(nodeId);
		if (!existing || existing.workspace_id !== workspaceId) {
			throw new Error(`Node not found: ${nodeId}`);
		}
		updateOpsNodeRow(nodeId, patch);
		if (existing.node_type === "asset") this.syncAssetsJsonMirror(workspaceId);
		return this.getWorkspaceGraph(workspaceId);
	}

	deleteManualNode(workspaceId: string, nodeId: string): OpsGraphSnapshot {
		const existing = getOpsNodeById(nodeId);
		if (!existing || existing.workspace_id !== workspaceId) {
			throw new Error(`Node not found: ${nodeId}`);
		}
		if (existing.node_type === "scope") {
			throw new Error("不能删除授权范围根节点");
		}
		deleteOpsNodeRow(nodeId);
		if (existing.node_type === "asset") this.syncAssetsJsonMirror(workspaceId);
		return this.getWorkspaceGraph(workspaceId);
	}

	exportReport(workspaceId: string, format: "markdown" | "html" | "sarif"): {
		format: string;
		filename: string;
		content: string;
	} {
		const ws = getWorkspaceById(workspaceId);
		const slug = ws?.slug || "workspace";
		const graph = this.getWorkspaceGraph(workspaceId);
		const assets = graph.nodes.filter((n) => n.node_type === "asset");
		const allFindings = graph.nodes.filter((n) => n.node_type === "finding");
		const verifiedFindings = allFindings.filter((n) => n.status === "verified_poc" || n.status === "confirmed");
		const hypothesisFindings = allFindings.filter(
			(n) =>
				n.status !== "verified_poc" &&
				n.status !== "confirmed" &&
				n.status !== "false_positive" &&
				n.status !== "dead_end",
		);
		const falsePositiveFindings = allFindings.filter((n) => n.status === "false_positive" || n.status === "dead_end");
		const findings = [...verifiedFindings, ...hypothesisFindings];
		const reports = graph.nodes.filter((n) => n.node_type === "report");
		const steps = graph.nodes.filter((n) => n.node_type === "step");

		const mdLines: string[] = [
			`# 安全评估与作战图谱报告 - ${ws?.name || slug}`,
			"",
			`生成时间：${new Date().toISOString()}`,
			"",
			"## 一、授权测试范围 (Scope)",
			`- 允许域名：${graph.scope.allowedDomains.join(", ") || "无"}`,
			`- 允许 IP/CIDR：${graph.scope.allowedIPs.join(", ") || "无"}`,
			`- 起始种子目标：${graph.scope.seedTargets.join(", ") || "无"}`,
			`- 黑名单排除：${graph.scope.blockedTargets.join(", ") || "无"}`,
			"",
			"## 二、统计概览",
			`- 资产总数：${graph.stats.assetsTotal}（已覆盖 ${graph.stats.assetsCovered}）`,
			`- 待测攻击意图：${graph.stats.intentsOpen}`,
			`- 推进步骤记录：${graph.stats.stepsTotal}`,
			`- 已证实漏洞：${graph.stats.findingsConfirmed} | 疑似假设：${graph.stats.findingsHypothesis}`,
			`- 阶段性报告节点：${graph.stats.reportsTotal}`,
			"",
			"## 三、已证实漏洞清单与 PoC 证据 (Verified)",
			...(verifiedFindings.length === 0
				? ["暂无已证实漏洞。"]
				: verifiedFindings.flatMap((f, idx) => [
						`### ${idx + 1}. [${(f.severity || "info").toUpperCase()}] ${f.label}`,
						f.summary ? `- 摘要：${f.summary}` : "",
						f.body_md ? `\n${f.body_md}` : "",
						"",
				  ])),
			...(hypothesisFindings.length > 0
				? [
						"### 待进一步确认的疑似线索 (Hypothesis)",
						...hypothesisFindings.map((f) => `- [${(f.severity || "info").toUpperCase()}] ${f.label}${f.summary ? ` — ${f.summary}` : ""}`),
						"",
				  ]
				: []),
			...(falsePositiveFindings.length > 0
				? [
						`> 注：已排除误报 ${falsePositiveFindings.length} 项（未计入正式漏洞与 SARIF 导出）。`,
						"",
				  ]
				: []),
			"## 四、阶段性报告",
			...(reports.length === 0
				? ["暂无阶段性报告节点。"]
				: reports.flatMap((r) => [`### ${r.label}`, r.summary ? `> ${r.summary}` : "", r.body_md || "", ""])),
			"## 五、发现资产列表",
			...(assets.length === 0
				? ["暂无资产记录。"]
				: assets.map((a) => `- [${a.subtype || "asset"}] \`${a.label}\` (${a.status})${a.summary ? ` - ${a.summary}` : ""}`)),
			"",
			"## 六、推进步骤日志",
			...(steps.length === 0
				? ["暂无推进步骤记录。"]
				: steps.map((s) => `- [${s.status}] ${s.label}${s.summary ? ` — ${s.summary}` : ""}`)),
		];

		const markdown = mdLines.filter((line) => line !== undefined).join("\n");

		if (format === "html") {
			const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>作战图谱报告 - ${escapeHtml(ws?.name || slug)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f141c; color: #e5ecf5; max-width: 980px; margin: 32px auto; padding: 0 20px; line-height: 1.65; }
  h1, h2, h3 { color: #93c5fd; }
  pre { background: #18202c; padding: 14px; border-radius: 8px; overflow-x: auto; border: 1px solid #283548; white-space: pre-wrap; }
  .card { background: #161d27; border: 1px solid #283548; border-radius: 10px; padding: 14px 18px; margin-bottom: 14px; }
</style>
</head>
<body>
  <div class="card"><pre>${escapeHtml(markdown)}</pre></div>
</body>
</html>`;
			return { format: "html", filename: `${slug}-ops-report.html`, content: html };
		}

		if (format === "sarif") {
			const levelMap: Record<string, "error" | "warning" | "note"> = {
				critical: "error",
				high: "error",
				medium: "warning",
				low: "note",
				info: "note",
			};
			const sarif = {
				$schema: "https://json.schemastore.org/sarif-2.1.0.json",
				version: "2.1.0",
				runs: [
					{
						tool: {
							driver: {
								name: "Agent Workbench OpsGraph",
								version: "0.1.0",
								informationUri: "https://localhost",
							},
						},
						results: findings.map((f) => ({
							ruleId: f.subtype || f.id,
							level: levelMap[String(f.severity || "info").toLowerCase()] || "note",
							message: {
								text: `${f.label}${f.summary ? ` - ${f.summary}` : ""}`,
							},
							properties: {
								status: f.status,
								severity: f.severity || "info",
								bodyMarkdown: f.body_md,
							},
						})),
					},
				],
			};
			return {
				format: "sarif",
				filename: `${slug}-findings.sarif.json`,
				content: JSON.stringify(sarif, null, 2),
			};
		}

		return { format: "markdown", filename: `${slug}-ops-report.md`, content: markdown };
	}

	createTools(
		workspaceId: string,
		broadcast: (event: unknown) => void,
		sessionId?: string,
		opts?: { includeLegacyOps?: boolean },
	): ToolDefinition[] {
		const self = this;
		const stampSession = sessionId || undefined;
		const emitGraph = () => {
			const graph = self.getWorkspaceGraph(workspaceId);
			broadcast({ type: "ops_graph_updated", workspaceId, sessionId: stampSession, graph });
			return graph;
		};

		const opsScopeGet = defineTool({
			name: "ops_scope_get",
			label: "读取授权范围与种子目标",
			description: "Read the operator-defined authorized Scope (domains, IPs/CIDRs, blocked targets, seed targets) and current graph stats.",
			parameters: Type.Object({}),
			async execute() {
				const graph = self.getWorkspaceGraph(workspaceId);
				return {
					content: [{ type: "text" as const, text: JSON.stringify({ scope: graph.scope, stats: graph.stats }, null, 2) }],
					details: { scope: graph.scope, stats: graph.stats },
				};
			},
		});

		const opsAssetUpsert = defineTool({
			name: "ops_asset_upsert",
			label: "录入/更新资产图谱节点",
			description:
				"Add or update discovered target assets (host, subdomain, ip, port, service, webapp, endpoint, tech, credential) in the Ops Graph.",
			parameters: Type.Object({
				assets: Type.Array(
					Type.Object({
						id: Type.Optional(Type.String({ description: "Optional existing asset node ID" })),
						label: Type.String({ description: "Display identifier, e.g. 10.10.0.12:8080 or /api/v1/orders" }),
						subtype: Type.String({
							description: "Asset category: host | subdomain | ip | port | service | webapp | endpoint | tech | credential",
						}),
						status: Type.Optional(
							Type.String({ description: "unscanned | scanning | covered | out_of_scope" }),
						),
						parentId: Type.Optional(Type.String({ description: "Parent asset or scope node ID" })),
						summary: Type.Optional(Type.String({ description: "Concise status / banner summary" })),
						detailsMd: Type.Optional(Type.String({ description: "Markdown details (headers, versions, parameters)" })),
					}),
					{ description: "List of assets to upsert" },
				),
			}),
			async execute(_id, params) {
				self.ensureScopeNodes(workspaceId);
				const rootId = self.getScopeRootId(workspaceId);
				const createdIds: string[] = [];
				for (const item of params.assets || []) {
					const nodeId =
						item.id?.trim() || makeDeterministicId("asset", workspaceId, `${item.subtype}:${item.label}`);
					upsertOpsNode({
						id: nodeId,
						workspace_id: workspaceId,
						session_id: stampSession,
						node_type: "asset",
						subtype: item.subtype || "host",
						label: item.label,
						status: item.status || "scanning",
						summary: item.summary || "",
						body_md: item.detailsMd || "",
					});
					const parent = item.parentId?.trim() || rootId;
					if (parent !== nodeId && getOpsNodeById(parent)) {
						upsertOpsEdge({
							workspace_id: workspaceId,
							source_id: parent,
							target_id: nodeId,
							relation: "discovers",
							label: item.subtype || "资产",
						});
					}
					createdIds.push(nodeId);
				}
				self.syncAssetsJsonMirror(workspaceId);
				const graph = emitGraph();
				return {
					content: [
						{
							type: "text" as const,
							text: `已更新 ${createdIds.length} 个资产节点 (${createdIds.join(", ")})，当前总资产数 ${graph.stats.assetsTotal}。`,
						},
					],
					details: { nodeIds: createdIds },
				};
			},
		});

		const opsIntentManage = defineTool({
			name: "ops_intent_manage",
			label: "记录待测攻击意图",
			description: "Create or update a prioritized attack hypothesis / intent in the Ops Graph queue.",
			parameters: Type.Object({
				id: Type.Optional(Type.String()),
				label: Type.String({ description: "Attack hypothesis title, e.g. 水平越权 IDOR 检测" }),
				priority: Type.Optional(Type.String({ description: "P0 | P1 | P2 | P3" })),
				status: Type.Optional(Type.String({ description: "pending | in_progress | completed | dropped" })),
				targetAssetId: Type.Optional(Type.String({ description: "Target asset node ID" })),
				summary: Type.Optional(Type.String()),
				bodyMd: Type.Optional(Type.String()),
			}),
			async execute(_id, params) {
				self.ensureScopeNodes(workspaceId);
				const rootId = self.getScopeRootId(workspaceId);
				const nodeId = params.id?.trim() || makeDeterministicId("intent", workspaceId, params.label);
				upsertOpsNode({
					id: nodeId,
					workspace_id: workspaceId,
					session_id: stampSession,
					node_type: "intent",
					subtype: "hypothesis",
					label: params.label,
					priority: params.priority || "P1",
					status: params.status || "pending",
					summary: params.summary || "",
					body_md: params.bodyMd || "",
				});
				const parent = params.targetAssetId?.trim() || rootId;
				if (parent !== nodeId && getOpsNodeById(parent)) {
					upsertOpsEdge({
						workspace_id: workspaceId,
						source_id: parent,
						target_id: nodeId,
						relation: "targets",
						label: params.priority || "待测",
					});
				}
				emitGraph();
				return {
					content: [{ type: "text" as const, text: `已更新攻击意图 [${nodeId}] ${params.label} (${params.status || "pending"})。` }],
					details: { nodeId },
				};
			},
		});

		const opsStepLog = defineTool({
			name: "ops_step_log",
			label: "记录推进步骤与死胡同",
			description:
				"Log an exploration or exploitation step (signal / dead_end / confirmed) in the Ops Graph to track progress and avoid repeating dead ends.",
			parameters: Type.Object({
				id: Type.Optional(Type.String()),
				label: Type.String({ description: "Short action description" }),
				toolName: Type.Optional(Type.String({ description: "Tool or technique used" })),
				status: Type.String({ description: "in_progress | signal | dead_end | confirmed" }),
				parentId: Type.Optional(Type.String({ description: "Parent intent, asset, or step node ID" })),
				summary: Type.Optional(Type.String()),
				outputSnippet: Type.Optional(Type.String({ description: "Markdown/code evidence of what happened" })),
			}),
			async execute(_id, params) {
				self.ensureScopeNodes(workspaceId);
				const rootId = self.getScopeRootId(workspaceId);
				const nodeId =
					params.id?.trim() ||
					`step_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 4)}`;
				upsertOpsNode({
					id: nodeId,
					workspace_id: workspaceId,
					session_id: stampSession,
					node_type: "step",
					subtype: params.toolName || "probe",
					label: params.label,
					status: params.status || "signal",
					summary: params.summary || "",
					body_md: params.outputSnippet || "",
				});
				const parent = params.parentId?.trim() || rootId;
				if (parent !== nodeId && getOpsNodeById(parent)) {
					upsertOpsEdge({
						workspace_id: workspaceId,
						source_id: parent,
						target_id: nodeId,
						relation: "executes",
						label: params.toolName || "推进",
					});
				}
				emitGraph();
				return {
					content: [{ type: "text" as const, text: `已记录推进步骤 [${nodeId}] ${params.label} -> ${params.status}。` }],
					details: { nodeId },
				};
			},
		});

		const opsFindingUpsert = defineTool({
			name: "ops_finding_upsert",
			label: "登记漏洞与 PoC 证据",
			description: "Record or verify a vulnerability finding in the Ops Graph with severity, status, PoC, and raw evidence.",
			parameters: Type.Object({
				id: Type.Optional(Type.String()),
				title: Type.String({ description: "Vulnerability title" }),
				severity: Type.String({ description: "critical | high | medium | low | info" }),
				status: Type.String({ description: "hypothesis | verified_poc | false_positive" }),
				cwe: Type.Optional(Type.String({ description: "CWE or vulnerability class e.g. CWE-639 / IDOR" })),
				assetId: Type.Optional(Type.String({ description: "Affected asset node ID" })),
				stepId: Type.Optional(Type.String({ description: "Confirming step node ID" })),
				summary: Type.Optional(Type.String()),
				pocMarkdown: Type.Optional(Type.String({ description: "Reproduction steps, HTTP request/response, or exploit script" })),
				reproCommand: Type.Optional(Type.String({ description: "Minimal deterministic command (e.g. curl/python) to retest this finding" })),
				reproHttpUrl: Type.Optional(Type.String({ description: "Target HTTP URL for single-step http_inspect retesting" })),
				expectedIndicator: Type.Optional(Type.String({ description: "Expected status code, header, or response substring proving exploitability" })),
			}),
			async execute(_id, params) {
				self.ensureScopeNodes(workspaceId);
				const rootId = self.getScopeRootId(workspaceId);
				const nodeId = params.id?.trim() || makeDeterministicId("finding", workspaceId, params.title);
				const existingFinding = getOpsNodeById(nodeId);
				const gate = evaluateFindingEvidence({
					nodeType: "finding",
					requestedStatus: params.status,
					humanVerdict: existingFinding?.human_verdict,
					workspaceId,
					sessionId: stampSession,
					reproCmd: params.reproCommand,
					httpExchange: params.reproHttpUrl && params.expectedIndicator ? `${params.reproHttpUrl} -> ${params.expectedIndicator}` : undefined,
					bodyMd: params.pocMarkdown || existingFinding?.body_md,
				});
				upsertOpsNode({
					id: nodeId,
					workspace_id: workspaceId,
					session_id: stampSession,
					node_type: "finding",
					subtype: params.cwe || "vuln",
					label: params.title,
					severity: params.severity,
					status: gate.effectiveStatus,
					summary: params.summary || "",
					body_md: params.pocMarkdown || "",
					meta:
						params.reproCommand || params.reproHttpUrl || params.expectedIndicator
							? {
									receipt: {
										reproCommand: params.reproCommand || "",
										reproHttpUrl: params.reproHttpUrl || "",
										expectedIndicator: params.expectedIndicator || "",
										updatedAt: Date.now(),
									},
								}
							: undefined,
				});
				const sourceId = params.stepId?.trim() || params.assetId?.trim() || rootId;
				if (sourceId !== nodeId && getOpsNodeById(sourceId)) {
					upsertOpsEdge({
						workspace_id: workspaceId,
						source_id: sourceId,
						target_id: nodeId,
						relation: "proves",
						label: params.status === "verified_poc" ? "已证实" : "发现",
					});
				}
				if (params.assetId?.trim() && params.stepId?.trim() && getOpsNodeById(params.assetId.trim())) {
					upsertOpsEdge({
						workspace_id: workspaceId,
						source_id: params.assetId.trim(),
						target_id: nodeId,
						relation: "affects",
						label: params.severity,
					});
				}
				emitGraph();
				return {
					content: [
						{
							type: "text" as const,
							text: `已写入漏洞节点 [${nodeId}] [${params.severity}] ${params.title} (${params.status})。`,
						},
					],
					details: { nodeId },
				};
			},
		});

		const opsPhaseReport = defineTool({
			name: "ops_phase_report",
			label: "产出阶段性报告节点",
			description:
				"Publish a milestone phase report node directly into the Ops Graph (e.g. after Recon or Verification) so the operator can click and review progress.",
			parameters: Type.Object({
				id: Type.Optional(Type.String()),
				phase: Type.String({ description: "Phase label, e.g. 阶段一：信息收集" }),
				title: Type.String({ description: "Report node title" }),
				summary: Type.String({ description: "1-2 sentence executive takeaway" }),
				bodyMd: Type.String({ description: "Full Markdown phase report content" }),
				linkedNodeIds: Type.Optional(
					Type.Array(Type.String(), { description: "Asset, step, or finding node IDs summarized by this phase report" }),
				),
			}),
			async execute(_id, params) {
				self.ensureScopeNodes(workspaceId);
				const rootId = self.getScopeRootId(workspaceId);
				const nodeId = params.id?.trim() || makeDeterministicId("report", workspaceId, `${params.phase}:${params.title}`);
				upsertOpsNode({
					id: nodeId,
					workspace_id: workspaceId,
					session_id: stampSession,
					node_type: "report",
					subtype: params.phase || "阶段报告",
					label: params.title,
					status: "covered",
					summary: params.summary,
					body_md: params.bodyMd,
				});
				const parents = params.linkedNodeIds?.filter(Boolean) || [];
				if (parents.length === 0) {
					upsertOpsEdge({
						workspace_id: workspaceId,
						source_id: rootId,
						target_id: nodeId,
						relation: "summarizes",
						label: params.phase || "阶段报告",
					});
				} else {
					for (const p of parents) {
						if (p !== nodeId && getOpsNodeById(p)) {
							upsertOpsEdge({
								workspace_id: workspaceId,
								source_id: p,
								target_id: nodeId,
								relation: "summarizes",
								label: params.phase || "阶段报告",
							});
						}
					}
				}
				emitGraph();
				return {
					content: [{ type: "text" as const, text: `已生成阶段性报告节点 [${nodeId}] ${params.title}。` }],
					details: { nodeId },
				};
			},
		});

		const opsPhaseAdvance = defineTool({
			name: "ops_phase_advance",
			label: "推进渗透阶段",
			description:
				"Transition the workspace OpsGraph engagement phase (recon -> attack_surface -> exploitation -> verification -> reporting) so the visual phase stepper updates live for the human operator.",
			parameters: Type.Object({
				phase: Type.String({
					description: "Target phase: recon | attack_surface | exploitation | verification | reporting",
				}),
				note: Type.Optional(Type.String({ description: "Optional brief rationale for transitioning to this phase" })),
			}),
			async execute(_id, params) {
				if (!isPentestPhase(params.phase)) {
					return {
						content: [{ type: "text" as const, text: `无效阶段：${params.phase}。允许值：recon, attack_surface, exploitation, verification, reporting。` }],
						details: { ok: false, phase: "" },
						isError: true,
					};
				}
				self.setWorkspacePhase(workspaceId, params.phase);
				emitGraph();
				const meta = PENTEST_PHASES.find((p) => p.id === params.phase)!;
				return {
					content: [
						{
							type: "text" as const,
							text: `已将作战图谱阶段推进至【${meta.label}】${params.note ? `（${params.note}）` : ""}。`,
						},
					],
					details: { ok: true, phase: params.phase },
				};
			},
		});

		const canvasTools = createOpsGraphTools(self, workspaceId, broadcast, stampSession);
		if (opts?.includeLegacyOps === false) {
			return [opsScopeGet, ...canvasTools];
		}

		return [
			opsScopeGet,
			opsAssetUpsert,
			opsIntentManage,
			opsStepLog,
			opsFindingUpsert,
			opsPhaseReport,
			opsPhaseAdvance,
			...canvasTools,
		];
	}

	createExtensionFactory(workspaceId: string, skillRegistry?: SkillRegistry): ExtensionFactory {
		const self = this;
		return (pi) => {
			pi.on("before_agent_start", (event) => {
				const scope = self.getScopeConfig(workspaceId);
				const graph = self.getWorkspaceGraph(workspaceId);
				const phaseDef = PENTEST_PHASES.find((p) => p.id === graph.currentPhase) ?? PENTEST_PHASES[0];

				const priorityRank: Record<string, number> = { high: 0, medium: 1, low: 2 };
				const topAssets = graph.nodes
					.filter((n) => n.node_type === "asset")
					.slice(0, 10)
					.map((a) => `  - [${a.id}] ${a.label} (${a.subtype || "asset"}, ${a.status})`);

				const openIntents = graph.nodes
					.filter((n) => n.node_type === "intent" && (n.status === "pending" || n.status === "in_progress"))
					.sort((a, b) => (priorityRank[a.priority || "medium"] ?? 1) - (priorityRank[b.priority || "medium"] ?? 1))
					.slice(0, 8)
					.map((i) => `  - [${i.id}] (${i.priority || "medium"}) ${i.label} [${i.status}]`);

				const activeFindings = graph.nodes
					.filter((n) => n.node_type === "finding" && n.status !== "false_positive")
					.slice(0, 8)
					.map((f) => `  - [${f.id}] [${f.severity || "info"}] ${f.label} (${f.status})`);

				const ruledOut = graph.nodes
					.filter((n) => n.node_type === "finding" && n.status === "false_positive")
					.slice(0, 5)
					.map((f) => `  - ${f.label}`);

				const lines: string[] = [
					"\n\n## 共享作战图谱与当前阶段纪律 (Shared OpsGraph Whiteboard)",
					`- 当前渗透阶段：【${phaseDef.label}】(${phaseDef.id})`,
					`- 阶段纪律：${phaseDef.guidance}`,
					`- 授权范围：域名 [${scope.allowedDomains.join(", ")}]，IP/CIDR [${scope.allowedIPs.join(", ")}]，种子目标 [${scope.seedTargets.join(", ") || "无"}]。`,
					`- 实时统计：资产 ${graph.stats.assetsTotal}（已覆盖 ${graph.stats.assetsCovered}），待测意图 ${graph.stats.intentsOpen}，已证实漏洞 ${graph.stats.findingsConfirmed}，疑似线索 ${graph.stats.findingsHypothesis}，阶段报告 ${graph.stats.reportsTotal}。`,
				];
				if (topAssets.length > 0) {
					lines.push("- 已落盘关键资产（避免重复测绘）：", ...topAssets);
				}
				if (openIntents.length > 0) {
					lines.push("- 待推进高优攻击意图（优先领取）：", ...openIntents);
				}
				if (activeFindings.length > 0) {
					lines.push("- 已有漏洞/线索：", ...activeFindings);
				}
				if (ruledOut.length > 0) {
					lines.push("- 已排除误报/死胡同（勿重复验证）：", ...ruledOut);
				}
				if (skillRegistry) {
					const assetContextText = graph.nodes
						.filter((n) => n.node_type === "asset" || n.node_type === "intent")
						.map((n) => `${n.subtype} ${n.label} ${n.summary}`)
						.join(" ");
					const recSkills = skillRegistry.recommendSkillsForContext(workspaceId, assetContextText, 5);
					if (recSkills.length > 0) {
						lines.push(
							"- 命中已知资产的推荐专项技能（优先调用 skill_read 加载打法）：",
							...recSkills.map((s) => `  - ${s.name}: ${s.description.slice(0, 100)}`),
						);
					}
				}
				lines.push(
					"- 资产优先利用纪律：面对新技术栈/组件/漏洞类型，先查 `skill_search`/`skill_read` 与 `kb_search` 复用成熟打法，再用 `tool_search` 检查现成 MCP/能力包工具，避免盲目手写脚本；同时尊重上方已覆盖资产与已排除误报，禁止重复踩坑。",
					"- 协作落盘纪律：每完成发现/验证/阶段切换，务必主动调用 `ops_asset_upsert`、`ops_intent_manage`、`ops_step_log`、`ops_finding_upsert`、`ops_phase_advance`、`ops_phase_report` 实时写入图谱，保证人工与多子代理共享同一战情视图。",
				);

				return {
					systemPrompt: `${event.systemPrompt}${lines.join("\n")}`,
				};
			});
		};
	}
}

// ── Canvas-First Framework-Agnostic Tools ──

const CANVAS_DOMAIN_FIELDS = [
	"original_name",
	"semantic_name",
	"address",
	"raw_pseudocode",
	"cleaned_code",
	"raw_asm",
	"extracted_data",
	"repro_cmd",
	"http_exchange",
	"source_ref",
	"capability_gained",
] as const;

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		/* ignore malformed JSON */
	}
	return {};
}

export function createOpsGraphTools(
	managerOrWorkspaceId: OpsGraphManager | string,
	workspaceIdOrBroadcast?: string | ((event: unknown) => void),
	maybeBroadcast?: (event: unknown) => void,
	sessionId?: string,
): ToolDefinition[] {
	let manager: OpsGraphManager;
	let workspaceId: string;
	let broadcast: (event: unknown) => void;
	const stampSession = sessionId || undefined;
	if (typeof managerOrWorkspaceId === "string") {
		manager = new OpsGraphManager();
		workspaceId = managerOrWorkspaceId;
		broadcast = typeof workspaceIdOrBroadcast === "function" ? workspaceIdOrBroadcast : () => {};
	} else {
		manager = managerOrWorkspaceId;
		workspaceId = String(workspaceIdOrBroadcast ?? "");
		broadcast = maybeBroadcast ?? (() => {});
	}

	const emitGraph = () => {
		const graph = manager.getWorkspaceGraph(workspaceId);
		broadcast({ type: "ops_graph_updated", workspaceId, sessionId: stampSession, graph });
		return graph;
	};

	const canvasUpsertNode = defineTool({
		name: "canvas_upsert_node",
		label: "写入/更新画布节点",
		description:
			"Live Canvas-First node upsert: create the asset node and initial branches IMMEDIATELY after triage (first 2-3 calls, NEVER backfill at the end). Always provide a crisp label (8-24 chars), a human-readable 1-2 sentence summary (30-90 chars for card preview), and structured Markdown body_md (### 目标与动作 / ### 关键发现 / ### 关键证据 / ### 结论与下一步) so single-clicking the node renders complete readable notes.",
		parameters: Type.Object({
			id: Type.Optional(Type.String({ description: "Optional existing node ID" })),
			node_type: Type.Optional(
				Type.String({
					description:
						"Node type: analysis (default) | group | scope | asset | intent | step | finding | report",
				}),
			),
			subtype: Type.Optional(Type.String({ description: "Optional subtype / skill category" })),
			label: Type.String({ description: "Concise, self-explanatory title (8-24 chars, e.g. 'FUN_00401070 异或差分校验')" }),
			status: Type.Optional(Type.String({ description: "Node status (e.g. analyzing, in_progress, confirmed, verified_poc, dead_end, false_positive, submitted)" })),
			severity: Type.Optional(Type.String({ description: "critical | high | medium | low | info" })),
			priority: Type.Optional(Type.String({ description: "P0 | P1 | P2 | P3 | high | medium | low" })),
			summary: Type.Optional(Type.String({ description: "Required-quality 1-2 sentence plain summary (30-90 chars) for card preview: what was done + key finding/next step (no raw hex dumps)" })),
			body_md: Type.Optional(Type.String({ description: "Structured Markdown detail shown on single-click: ### 目标与动作 / ### 关键发现 / ### 关键证据 / ### 结论与下一步" })),
			parent_ids: Type.Optional(Type.Array(Type.String(), { description: "Parent node IDs to link from" })),
			edge_label: Type.Optional(Type.String({ description: "Label for created edges" })),
			edge_relation: Type.Optional(Type.String({ description: "Relation for created edges (default links)" })),
			group_id: Type.Optional(Type.String({ description: "Macro group node ID" })),
			original_name: Type.Optional(Type.String({ description: "Reverse: original symbol/function name" })),
			semantic_name: Type.Optional(Type.String({ description: "Reverse: inferred semantic name" })),
			address: Type.Optional(Type.String({ description: "Reverse/pwn: address or offset" })),
			raw_pseudocode: Type.Optional(Type.String({ description: "Reverse: raw decompiled pseudocode" })),
			cleaned_code: Type.Optional(Type.String({ description: "Reverse: cleaned/reconstructed code" })),
			raw_asm: Type.Optional(Type.String({ description: "Reverse: raw assembly" })),
			extracted_data: Type.Optional(
				Type.Union([
					Type.Record(Type.String(), Type.Unknown()),
					Type.Array(Type.Unknown()),
					Type.String(),
				]),
			),
			repro_cmd: Type.Optional(Type.String({ description: "Reproduction command" })),
			http_exchange: Type.Optional(Type.String({ description: "HTTP request/response exchange evidence" })),
			source_ref: Type.Optional(Type.String({ description: "Source file/line reference" })),
			capability_gained: Type.Optional(Type.String({ description: "Capability gained from this node" })),
			meta: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Extra node metadata" })),
		}),
		async execute(_id, params) {
			const existing = params.id?.trim() ? getOpsNodeById(params.id.trim()) : undefined;
			const nodeType = params.node_type?.trim() || "analysis";
			const idSeed = stampSession
				? `${stampSession}:${params.subtype || "item"}:${params.label}`
				: `${params.subtype || "item"}:${params.label}`;
			const nodeId = params.id?.trim() || makeDeterministicId(nodeType, workspaceId, idSeed);
			const mergedDomain = parseJsonObject(existing?.domain_payload_json);
			const paramRecord = params as unknown as Record<string, unknown>;
			for (const field of CANVAS_DOMAIN_FIELDS) {
				const value = paramRecord[field];
				if (value !== undefined) mergedDomain[field] = value;
			}
			const gate = evaluateFindingEvidence({
				nodeType,
				requestedStatus: params.status,
				humanVerdict: existing?.human_verdict,
				workspaceId,
				sessionId: stampSession,
				reproCmd: typeof mergedDomain.repro_cmd === "string" ? mergedDomain.repro_cmd : undefined,
				httpExchange: typeof mergedDomain.http_exchange === "string" ? mergedDomain.http_exchange : undefined,
				sourceRef: typeof mergedDomain.source_ref === "string" ? mergedDomain.source_ref : undefined,
				rawPseudocode: typeof mergedDomain.raw_pseudocode === "string" ? mergedDomain.raw_pseudocode : undefined,
				cleanedCode: typeof mergedDomain.cleaned_code === "string" ? mergedDomain.cleaned_code : undefined,
				rawAsm: typeof mergedDomain.raw_asm === "string" ? mergedDomain.raw_asm : undefined,
				extractedData: mergedDomain.extracted_data,
				bodyMd: params.body_md ?? existing?.body_md,
			});
			const effectiveStatus = params.status !== undefined ? gate.effectiveStatus : undefined;
			upsertOpsNode({
				id: nodeId,
				workspace_id: workspaceId,
				session_id: stampSession,
				node_type: nodeType,
				subtype: params.subtype,
				label: params.label,
				status: effectiveStatus,
				severity: params.severity,
				priority: params.priority,
				summary: params.summary,
				body_md: params.body_md,
				group_id: params.group_id,
				domain_payload_json: JSON.stringify(mergedDomain),
				meta: params.meta as Record<string, unknown> | undefined,
			});
			const relation = params.edge_relation?.trim() || "links";
			const edgeLabel = params.edge_label || "";
			const linkedParents: string[] = [];
			for (const rawParent of params.parent_ids ?? []) {
				const parentId = String(rawParent).trim();
				if (!parentId || parentId === nodeId) continue;
				if (!getOpsNodeById(parentId)) continue;
				upsertOpsEdge({
					workspace_id: workspaceId,
					source_id: parentId,
					target_id: nodeId,
					relation,
					label: edgeLabel,
				});
				linkedParents.push(parentId);
			}
			// Prevent disconnected orphan islands on OpsGraph when agent omits parent_ids
			if (linkedParents.length === 0 && nodeType !== "scope" && nodeType !== "group") {
				const hasIncoming = listOpsEdgesByWorkspace(workspaceId).some((e) => e.target_id === nodeId);
				if (!hasIncoming) {
					manager.ensureScopeNodes(workspaceId);
					const scopeRootId = manager.getScopeRootId(workspaceId);
					if (scopeRootId && scopeRootId !== nodeId && getOpsNodeById(scopeRootId)) {
						upsertOpsEdge({
							workspace_id: workspaceId,
							source_id: scopeRootId,
							target_id: nodeId,
							relation: "contains",
							label: "",
						});
						linkedParents.push(scopeRootId);
					}
				}
			}
			emitGraph();
			const row = getOpsNodeById(nodeId);
			const gateNotice = gate.downgraded && gate.reason ? `\n${gate.reason}` : "";
			// Soft Nudge (non-blocking): if a single long analysis/intent node is carrying the whole session,
			// gently remind the agent that splitting distinct modules/hypotheses into sibling branches improves clarity.
			let softNudge = "";
			if ((nodeType === "analysis" || nodeType === "intent") && (params.body_md?.length ?? 0) >= 450) {
				const sessionNodes = listOpsNodesByWorkspace(workspaceId).filter(
					(n) => n.node_type !== "scope" && (!stampSession || n.session_id === stampSession),
				);
				if (sessionNodes.length <= 2) {
					softNudge = `\n（软提示：当前会话画布仅 ${sessionNodes.length} 个节点，如已拆出多个独立子模块或待测方向，建议按「1 模块/假设 = 1 分支节点」拆开挂在 asset 下，便于人工审阅与热插拔纠偏。）`;
				}
			}
			return {
				content: [
					{
						type: "text" as const,
						text: `已写入画布节点 [${nodeId}] (${nodeType}) ${params.label}，父节点 ${linkedParents.length} 个。${gateNotice}${softNudge}`,
					},
				],
				details: {
					nodeId,
					nodeType,
					parentIds: linkedParents,
					node: row,
					evidenceGateDowngraded: gate.downgraded,
					evidenceSignals: gate.matchedSignals,
				},
			};
		},
	});

	const canvasGroupNodes = defineTool({
		name: "canvas_group_nodes",
		label: "创建/更新画布宏节点分组",
		description:
			"Create or update a node_type=group macro node, bind member node_ids via group_id, and store memberIds plus aggregate stats in meta_json.",
		parameters: Type.Object({
			group_id: Type.Optional(Type.String({ description: "Optional existing group node ID" })),
			label: Type.String({ description: "Group label" }),
			summary: Type.Optional(Type.String({ description: "Group summary" })),
			node_ids: Type.Array(Type.String(), { description: "Member node IDs to bind into this group" }),
			collapsed: Type.Optional(Type.Boolean({ description: "Whether the group is collapsed on the canvas" })),
			parent_ids: Type.Optional(Type.Array(Type.String(), { description: "Optional parent node IDs for the group" })),
		}),
		async execute(_id, params) {
			const groupId =
				params.group_id?.trim() || makeDeterministicId("group", workspaceId, params.label);
			const existing = getOpsNodeById(groupId);
			const memberIds = [
				...new Set((params.node_ids || []).map((id) => String(id).trim()).filter((id) => id && id !== groupId)),
			];
			const byType: Record<string, number> = {};
			const byStatus: Record<string, number> = {};
			const bySeverity: Record<string, number> = {};
			let existingCount = 0;
			for (const memberId of memberIds) {
				const member = getOpsNodeById(memberId);
				if (!member) continue;
				existingCount += 1;
				byType[member.node_type] = (byType[member.node_type] || 0) + 1;
				byStatus[member.status] = (byStatus[member.status] || 0) + 1;
				if (member.severity) bySeverity[member.severity] = (bySeverity[member.severity] || 0) + 1;
			}
			upsertOpsNode({
				id: groupId,
				workspace_id: workspaceId,
				session_id: stampSession,
				node_type: "group",
				subtype: existing?.subtype || "group",
				label: params.label,
				status: existing?.status || "covered",
				summary: params.summary,
				body_md: existing?.body_md ?? "",
				is_collapsed:
					params.collapsed !== undefined ? (params.collapsed ? 1 : 0) : undefined,
				meta: {
					memberIds,
					memberCount: memberIds.length,
					existingCount,
					aggregate: {
						byType,
						byStatus,
						bySeverity,
					},
					byType,
					byStatus,
					bySeverity,
				},
			});
			setOpsNodeGroup(memberIds, groupId);
			for (const rawParent of params.parent_ids ?? []) {
				const parentId = String(rawParent).trim();
				if (!parentId || parentId === groupId) continue;
				if (!getOpsNodeById(parentId)) continue;
				upsertOpsEdge({
					workspace_id: workspaceId,
					source_id: parentId,
					target_id: groupId,
					relation: "contains",
					label: "分组",
				});
			}
			emitGraph();
			const group = getOpsNodeById(groupId);
			return {
				content: [
					{
						type: "text" as const,
						text: `已归组宏节点 [${groupId}] ${params.label}，成员 ${memberIds.length} 个，折叠=${group?.is_collapsed ? "是" : "否"}。`,
					},
				],
				details: { groupId, memberIds, collapsed: Boolean(group?.is_collapsed), group },
			};
		},
	});

	const canvasRecordCapability = defineTool({
		name: "canvas_record_capability",
		label: "记录全局能力账本条目",
		description:
			"Record or update a capability (credential, session, key, offset, primitive, endpoint, symbol) in the workspace-global capability_ledger shared by all parallel subagents.",
		parameters: Type.Object({
			kind: Type.String({
				description: "credential | session | key | offset | primitive | endpoint | symbol | other",
			}),
			holder: Type.String({ description: "Who/where the capability is held (user, session, node, process)" }),
			verb: Type.String({ description: "Action the capability enables" }),
			object: Type.String({ description: "Target object of the action" }),
			value_summary: Type.String({ description: "Redacted value summary" }),
			evidence: Type.Optional(Type.String({ description: "Evidence / reference" })),
			source_node_id: Type.Optional(Type.String({ description: "Owning canvas node ID" })),
			verified: Type.Optional(Type.Boolean({ description: "Whether the capability was verified" })),
			pinned: Type.Optional(Type.Boolean({ description: "Pin to keep visible at top of ledger" })),
		}),
		async execute(_id, params) {
			const row = upsertCapabilityItem({
				workspace_id: workspaceId,
				source_node_id: params.source_node_id,
				kind: params.kind as CapabilityKind,
				holder: params.holder,
				verb: params.verb,
				object: params.object,
				value_summary: params.value_summary,
				evidence: params.evidence,
				verified: params.verified !== undefined ? (params.verified ? 1 : 0) : undefined,
				pinned: params.pinned !== undefined ? (params.pinned ? 1 : 0) : undefined,
			});
			const graph = emitGraph();
			return {
				content: [
					{
						type: "text" as const,
						text: `已写入能力账本 [${row.id}] ${row.kind}: ${row.holder} ${row.verb} ${row.object}，当前活跃能力 ${graph.stats.capabilitiesActive} 项。`,
					},
				],
				details: { capabilityId: row.id, capability: row },
			};
		},
	});

	const canvasUpdateFrontier = defineTool({
		name: "canvas_update_frontier",
		label: "更新覆盖前沿矩阵单元",
		description:
			"Upsert a coverage_frontier matrix cell identified by (surface, risk_area, vector, actor) and update its state, linked node, and notes.",
		parameters: Type.Object({
			surface: Type.String({ description: "Attack surface / component" }),
			risk_area: Type.String({ description: "Risk area / vulnerability class" }),
			vector: Type.Optional(Type.String({ description: "Attack vector (default empty string)" })),
			actor: Type.Optional(Type.String({ description: "Actor / attacker role (default empty string)" })),
			state: Type.String({
				description: "untested | running | verified_clean | vulnerable | out_of_scope | waived",
			}),
			linked_node_id: Type.Optional(Type.String({ description: "Linked canvas node ID" })),
			notes: Type.Optional(Type.String({ description: "Free-form notes" })),
		}),
		async execute(_id, params) {
			const row = upsertFrontierCell({
				workspace_id: workspaceId,
				surface: params.surface,
				risk_area: params.risk_area,
				vector: params.vector,
				actor: params.actor,
				state: params.state as FrontierState,
				linked_node_id: params.linked_node_id,
				notes: params.notes,
			});
			const graph = emitGraph();
			return {
				content: [
					{
						type: "text" as const,
						text: `已更新覆盖前沿 [${row.id}] ${row.surface}/${row.risk_area} -> ${row.state}，当前未闭合单元 ${graph.stats.frontierOpen} 个。`,
					},
				],
				details: { frontierId: row.id, frontier: row },
			};
		},
	});

	return [canvasUpsertNode, canvasGroupNodes, canvasRecordCapability, canvasUpdateFrontier];
}
