import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	type OpsEdgeRow,
	type OpsNodeRow,
	deleteOpsNodeRow,
	getOpsNodeById,
	getPrimaryActivitySessionId,
	getWorkspaceById,
	listOpsBoardFacts,
	listOpsEdgesByWorkspace,
	listOpsNodesByWorkspace,
	listSessionsByWorkspace,
	updateOpsNodeRow,
	upsertOpsEdge,
	upsertOpsNode,
} from "./db.js";
import { getWorkspaceScopePath, getWorkspaceStateDir } from "./workspace-manager.js";

export type OpsNodeType = "scope" | "asset" | "intent" | "step" | "finding" | "report" | "group" | "analysis" | "leader";
export type PentestPhase = "recon" | "attack_surface" | "exploitation" | "verification" | "reporting";

export const PENTEST_PHASES: PentestPhase[] = ["recon", "attack_surface", "exploitation", "verification", "reporting"];

export function isPentestPhase(v: unknown): v is PentestPhase {
	return typeof v === "string" && (PENTEST_PHASES as string[]).includes(v);
}

export interface OpsScopeConfig {
	enabled: boolean; strictMode: boolean; allowedDomains: string[]; allowedIPs: string[];
	blockedTargets: string[]; ignoredHostTokens: string[]; seedTargets: string[]; notes: string;
}

export interface OpsGraphStats {
	assetsTotal: number; assetsCovered: number; intentsOpen: number; stepsTotal: number;
	findingsConfirmed: number; findingsHypothesis: number; reportsTotal: number; groupsTotal: number; humanConfirmed: number;
}

export interface OpsGraphSnapshot {
	scope: OpsScopeConfig; currentPhase: PentestPhase; nodes: OpsNodeRow[]; edges: OpsEdgeRow[]; stats: OpsGraphStats;
}

const DEFAULT_SCOPE: OpsScopeConfig = {
	enabled: true, strictMode: true,
	allowedDomains: ["localhost", "*.local", "*.lab", "*.ctf", "*.internal"],
	allowedIPs: ["127.0.0.1", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
	blockedTargets: ["169.254.169.254", "metadata.google.internal"],
	ignoredHostTokens: ["kali-linux", "pentest-workspace", "pentest-skills"],
	seedTargets: [], notes: "",
};

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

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
		} catch (err) {
			console.warn(`[ops-graph] failed to read scope config for ${workspaceId}: ${errorMessage(err)}`);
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
			} catch (err) {
				console.warn(`[ops-graph] invalid scope root meta_json, resetting phase: ${errorMessage(err)}`);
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
		} catch (err) {
			console.warn(`[ops-graph] failed to write assets mirror for ${workspaceId}: ${errorMessage(err)}`);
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
		let nodes = allNodes;
		let edges = allEdges;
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
			humanConfirmed: nodes.filter((n) => n.human_verdict === "confirmed").length,
		};
		const currentPhase = this.getWorkspacePhase(workspaceId);
		return { scope, currentPhase, nodes, edges, stats };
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
			} catch (err) {
				if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
					console.warn(`[ops-graph] failed to stat session file ${s.session_file}: ${errorMessage(err)}`);
				}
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
			} catch (err) {
				console.warn(`[ops-graph] failed to parse workspace phase for ${workspaceId}: ${errorMessage(err)}`);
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
			} catch (err) {
				console.warn(`[ops-graph] invalid scope root meta_json while setting phase: ${errorMessage(err)}`);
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
	exportReport(workspaceId: string, format: "markdown" | "html" | "sarif"): { format: string; filename: string; content: string } {
		const ws = getWorkspaceById(workspaceId);
		const slug = ws?.slug || "workspace";
		const graph = this.getWorkspaceGraph(workspaceId);
		const assets = graph.nodes.filter((n) => n.node_type === "asset");
		const allFindings = graph.nodes.filter((n) => n.node_type === "finding");
		const verifiedFindings = allFindings.filter((n) => n.status === "verified_poc" || n.status === "confirmed");
		const hypothesisFindings = allFindings.filter((n) =>
			!["verified_poc", "confirmed", "false_positive", "dead_end"].includes(n.status),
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
						f.summary ? `- 摘要：${f.summary}` : "", f.body_md ? `\n${f.body_md}` : "", "",
				  ])),
			...(hypothesisFindings.length > 0
				? [
						"### 待进一步确认的疑似线索 (Hypothesis)",
						...hypothesisFindings.map((f) => `- [${(f.severity || "info").toUpperCase()}] ${f.label}${f.summary ? ` — ${f.summary}` : ""}`), "",
				  ]
				: []),
			...(falsePositiveFindings.length > 0
				? [`> 注：已排除误报 ${falsePositiveFindings.length} 项（未计入正式漏洞与 SARIF 导出）。`, ""]
				: []),
			"## 四、阶段性报告",
			...(reports.length === 0 ? ["暂无阶段性报告节点。"] : reports.flatMap((r) => [`### ${r.label}`, r.summary ? `> ${r.summary}` : "", r.body_md || "", ""])),
			"## 五、发现资产列表",
			...(assets.length === 0 ? ["暂无资产记录。"] : assets.map((a) => `- [${a.subtype || "asset"}] \`${a.label}\` (${a.status})${a.summary ? ` - ${a.summary}` : ""}`)),
			"",
			"## 六、推进步骤日志",
			...(steps.length === 0 ? ["暂无推进步骤记录。"] : steps.map((s) => `- [${s.status}] ${s.label}${s.summary ? ` — ${s.summary}` : ""}`)),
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
				critical: "error", high: "error", medium: "warning", low: "note", info: "note",
			};
			const sarif = {
				$schema: "https://json.schemastore.org/sarif-2.1.0.json",
				version: "2.1.0",
				runs: [{
						tool: { driver: { name: "Agent Workbench OpsGraph", version: "0.1.0", informationUri: "https://localhost" } },
						results: findings.map((f) => ({
							ruleId: f.subtype || f.id,
							level: levelMap[String(f.severity || "info").toLowerCase()] || "note",
							message: { text: `${f.label}${f.summary ? ` - ${f.summary}` : ""}` },
							properties: { status: f.status, severity: f.severity || "info", bodyMarkdown: f.body_md },
						})),
					}],
			};
			return { format: "sarif", filename: `${slug}-findings.sarif.json`, content: JSON.stringify(sarif, null, 2) };
		}
		return { format: "markdown", filename: `${slug}-ops-report.md`, content: markdown };
	}
}
