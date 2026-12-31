import * as crypto from "node:crypto";
import { type Api, type Context, type Model, completeSimple } from "@mariozechner/pi-ai";
import type { ModelRegistry } from "@mariozechner/pi-coding-agent";
import {
	type CapabilityKind,
	getOpsNodeById,
	upsertCapabilityItem,
	upsertOpsEdge,
	upsertOpsNode,
} from "./db.js";
import type { OpsGraphManager } from "./ops-graph.js";
import { isLocalOnlyProvider, resolveModelForTier } from "./role-profiles.js";
import { evaluateFindingEvidence } from "./runtime/evidence-gate.js";

export interface ObserverNodeOp {
	action: "upsert_node";
	id?: string;
	node_type?: string;
	subtype?: string;
	label: string;
	summary?: string;
	body_md?: string;
	status?: string;
	severity?: string;
	priority?: string;
	parent_id?: string;
	edge_label?: string;
	address?: string;
	original_name?: string;
	semantic_name?: string;
	repro_cmd?: string;
}

export interface ObserverCapabilityOp {
	action: "record_capability";
	kind?: string;
	holder: string;
	verb: string;
	object: string;
	value_summary?: string;
	evidence?: string;
	verified?: boolean;
}

export type ObserverOp = ObserverNodeOp | ObserverCapabilityOp;

export interface ObserverPayload {
	ops: ObserverOp[];
}

export type ObserverCompleteFn = (
	model: Model<Api>,
	context: Context,
	opts: {
		apiKey?: string;
		headers?: Record<string, string>;
		maxTokens: number;
		temperature: number;
		signal: AbortSignal;
	},
) => Promise<string>;

export interface CanvasObserverDeps {
	modelRegistry: ModelRegistry;
	opsGraph: OpsGraphManager;
	broadcastWorkspaceEvent: (workspaceId: string, event: unknown) => void;
	/** Optional injectable completion function (primarily for deterministic unit tests). */
	completeFn?: ObserverCompleteFn;
	/** Override debounce delay in ms (default: 700ms). */
	debounceMs?: number;
}

export interface CanvasObserverTargetOptions {
	/** Distinct stream key (e.g. subagent runId) so concurrent workers track independent message cursors. */
	streamKey?: string;
	/** Preferred parent OpsNode ID (e.g. subagent branchNodeId) for anchoring newly observed nodes. */
	preferredParentNodeId?: string | null;
	/** Human-readable worker/branch role label for observer context. */
	roleLabel?: string;
}

interface SessionObserverState {
	workspaceId: string;
	sessionId: string;
	preferredParentNodeId: string | null;
	roleLabel: string;
	lastSyncedMsgCount: number;
	toolsSinceSync: number;
	inFlight: boolean;
	dirty: boolean;
	timer: ReturnType<typeof setTimeout> | null;
	abortController: AbortController | null;
	latestGetMessages?: () => readonly unknown[];
	latestGetModel?: () => Model<Api> | undefined;
}

const VALID_NODE_TYPES = new Set(["asset", "analysis", "intent", "step", "finding", "report"]);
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

const OBSERVER_SYSTEM_PROMPT = [
	"你是 SecDeck 的后台异步画布观察者（Canvas Observer）。",
	"职责：根据主作战 Agent 刚刚产生的增量对话与工具执行摘要，输出极精简的 JSON 增量操作来实时更新作战图谱（OpsGraph）。",
	"严格规则：",
	"1. 只输出一个合法 JSON 对象：{\"ops\": [...]}，不要输出任何额外解释文字或 Markdown 包裹。",
	"2. 仅提炼真正有实质进展的内容（识别到目标资产、解开关键函数/模块/协议、验证或证伪一条假设、拿到关键凭据/密钥/偏移/漏洞/Flag）；如果增量里只有寒暄、重试或无实质进展，直接返回 {\"ops\": []}。",
	"3. 优先更新已有节点（填写对应的现有 `id`），避免创建重复节点；新子节点必须填合理的 `parent_id`（优先挂在当前会话的 `asset` 或父 `analysis` 节点下）。",
	"4. 每个 `upsert_node` 必须包含：",
	"   - `label`（8~24字清晰中文/技术标题，禁止“步骤1/分析2”）",
	"   - `summary`（30~80字人话结论，供画布外层卡片一眼看清）",
	"   - `body_md`（规范 Markdown，简要包含 `### 目标与动作`、`### 关键发现`、`### 关键证据`、`### 结论与下一步`）",
	"   - `node_type`: `asset` | `analysis` | `intent` | `finding` | `report`",
	"   - `status`: `active` | `in_progress` | `confirmed` | `dead_end` | `completed` | `hypothesis`",
	"5. 逆向/Pwn 函数节点可选填 `address`、`original_name`、`semantic_name`；证实的漏洞/结论可选填 `repro_cmd`；拿到的可复用凭据/密钥/偏移/原语可额外输出 `record_capability`。",
	"6. 单次最多输出 4 个高信噪比 ops，宁缺毋滥。",
].join("\n");

function truncateMiddle(text: string, maxLen: number): string {
	const clean = text.replace(/\r\n/g, "\n").trim();
	if (clean.length <= maxLen) return clean;
	const head = Math.floor(maxLen * 0.65);
	const tail = Math.max(0, maxLen - head - 12);
	return `${clean.slice(0, head)}\n...[截断]...\n${clean.slice(clean.length - tail)}`;
}

function extractTextBlocks(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const b = block as { type?: string; text?: string };
		if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
			parts.push(b.text.trim());
		}
	}
	return parts.join("\n");
}

/**
 * Compacts a slice of session messages into a high-signal, low-token digest for the
 * background canvas observer (strips long thinking blocks and noisy tool outputs).
 */
export function buildObserverTranscriptDigest(
	messages: readonly unknown[],
	fromIndex: number,
	maxChars = 5500,
): { digest: string; hasSubstantiveSignal: boolean } {
	const safeStart = Math.max(0, Math.min(fromIndex, messages.length));
	const windowStart = Math.max(safeStart, messages.length - 16);
	const slice = messages.slice(windowStart);

	const lines: string[] = [];
	let toolCount = 0;
	let assistantChars = 0;
	let totalLen = 0;

	for (const raw of slice) {
		if (!raw || typeof raw !== "object") continue;
		const m = raw as Record<string, unknown>;
		const role = String(m.role || "");
		let line = "";

		if (role === "user") {
			const txt = truncateMiddle(extractTextBlocks(m.content), 500);
			if (txt) line = `[USER] ${txt}`;
		} else if (role === "assistant") {
			const blocks = Array.isArray(m.content) ? m.content : [];
			const textParts: string[] = [];
			const callParts: string[] = [];
			for (const b of blocks) {
				if (!b || typeof b !== "object") continue;
				const item = b as Record<string, unknown>;
				if (item.type === "text" && typeof item.text === "string" && item.text.trim()) {
					textParts.push(item.text.trim());
				} else if (item.type === "toolCall") {
					const name = String(item.name || "tool");
					if (name.startsWith("canvas_") || name.startsWith("ops_")) continue;
					toolCount += 1;
					let argsStr = "";
					try {
						argsStr = truncateMiddle(JSON.stringify(item.arguments ?? {}), 200);
					} catch {
						argsStr = "{}";
					}
					callParts.push(`${name}(${argsStr})`);
				}
			}
			const joinedText = truncateMiddle(textParts.join("\n"), 650);
			assistantChars += joinedText.length;
			const parts: string[] = [];
			if (joinedText) parts.push(`[ASSISTANT] ${joinedText}`);
			if (callParts.length > 0) parts.push(`[TOOLS] ${callParts.join(" ; ")}`);
			line = parts.join("\n");
		} else if (role === "toolResult") {
			const toolName = String(m.toolName || "tool");
			if (toolName.startsWith("canvas_") || toolName.startsWith("ops_")) continue;
			const out = truncateMiddle(extractTextBlocks(m.content), 320);
			if (out) {
				const errTag = m.isError ? " ERROR" : "";
				line = `[RESULT:${toolName}${errTag}] ${out}`;
			}
		}

		if (!line) continue;
		if (totalLen + line.length + 2 > maxChars) {
			const remaining = maxChars - totalLen;
			if (remaining > 120) {
				lines.push(truncateMiddle(line, remaining));
			}
			break;
		}
		lines.push(line);
		totalLen += line.length + 2;
	}

	return {
		digest: lines.join("\n\n"),
		hasSubstantiveSignal: toolCount > 0 || assistantChars >= 120,
	};
}

/**
 * Extracts and validates a structured `{ ops: [...] }` payload from raw LLM text,
 * tolerating markdown code fences or brief leading/trailing commentary.
 */
export function parseObserverJsonPayload(rawText: string): ObserverPayload | null {
	const trimmed = String(rawText || "").trim();
	if (!trimmed) return null;

	const candidates: string[] = [trimmed];
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
	if (fenced?.[1]) candidates.unshift(fenced[1].trim());

	const firstBrace = trimmed.indexOf("{");
	const lastBrace = trimmed.lastIndexOf("}");
	if (firstBrace >= 0 && lastBrace > firstBrace) {
		candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
	}

	for (const candidate of candidates) {
		try {
			const parsed = JSON.parse(candidate) as unknown;
			if (!parsed || typeof parsed !== "object") continue;
			const opsRaw = (parsed as { ops?: unknown }).ops;
			if (!Array.isArray(opsRaw)) continue;
			const validOps: ObserverOp[] = [];
			for (const item of opsRaw.slice(0, 6)) {
				if (!item || typeof item !== "object") continue;
				const rec = item as Record<string, unknown>;
				if (rec.action === "upsert_node" && typeof rec.label === "string" && rec.label.trim()) {
					validOps.push({
						action: "upsert_node",
						id: typeof rec.id === "string" ? rec.id.trim() : undefined,
						node_type: typeof rec.node_type === "string" ? rec.node_type.trim() : undefined,
						subtype: typeof rec.subtype === "string" ? rec.subtype.trim() : undefined,
						label: rec.label.trim().slice(0, 64),
						summary: typeof rec.summary === "string" ? rec.summary.trim().slice(0, 260) : undefined,
						body_md: typeof rec.body_md === "string" ? rec.body_md.trim().slice(0, 4000) : undefined,
						status: typeof rec.status === "string" ? rec.status.trim() : undefined,
						severity: typeof rec.severity === "string" ? rec.severity.trim() : undefined,
						priority: typeof rec.priority === "string" ? rec.priority.trim() : undefined,
						parent_id: typeof rec.parent_id === "string" ? rec.parent_id.trim() : undefined,
						edge_label: typeof rec.edge_label === "string" ? rec.edge_label.trim() : undefined,
						address: typeof rec.address === "string" ? rec.address.trim() : undefined,
						original_name: typeof rec.original_name === "string" ? rec.original_name.trim() : undefined,
						semantic_name: typeof rec.semantic_name === "string" ? rec.semantic_name.trim() : undefined,
						repro_cmd: typeof rec.repro_cmd === "string" ? rec.repro_cmd.trim() : undefined,
					});
				} else if (
					rec.action === "record_capability" &&
					typeof rec.holder === "string" &&
					typeof rec.verb === "string" &&
					typeof rec.object === "string" &&
					rec.holder.trim() &&
					rec.object.trim()
				) {
					validOps.push({
						action: "record_capability",
						kind: typeof rec.kind === "string" ? rec.kind.trim() : undefined,
						holder: rec.holder.trim().slice(0, 120),
						verb: rec.verb.trim().slice(0, 60) || "has",
						object: rec.object.trim().slice(0, 160),
						value_summary: typeof rec.value_summary === "string" ? rec.value_summary.trim().slice(0, 240) : "",
						evidence: typeof rec.evidence === "string" ? rec.evidence.trim().slice(0, 320) : "",
						verified: Boolean(rec.verified),
					});
				}
			}
			return { ops: validOps };
		} catch {
			/* try next candidate */
		}
	}
	return null;
}

function makeObserverNodeId(workspaceId: string, sessionId: string, nodeType: string, label: string): string {
	const digest = crypto
		.createHash("sha1")
		.update(`${workspaceId}:${sessionId}:${nodeType}:${label.toLowerCase()}`)
		.digest("hex")
		.slice(0, 12);
	return `${nodeType}_${digest}`;
}

/**
 * Safely applies parsed observer operations onto OpsGraph SQLite storage, preserving
 * human verdicts/hints, linking parent edges cleanly, and enforcing finding evidence gates.
 */
export function applyObserverOperations(
	workspaceId: string,
	sessionId: string,
	opsGraph: OpsGraphManager,
	ops: ObserverOp[],
	opts?: { preferredParentNodeId?: string | null },
): { appliedNodes: number; appliedCapabilities: number; changed: boolean } {
	if (!ops || ops.length === 0) {
		return { appliedNodes: 0, appliedCapabilities: 0, changed: false };
	}

	opsGraph.ensureScopeNodes(workspaceId);
	const scopeRootId = opsGraph.getScopeRootId(workspaceId);
	const currentGraph = opsGraph.getWorkspaceGraph(workspaceId, { sessionId, scopeMode: "session" });

	const aliasToId = new Map<string, string>();
	const preferredParent =
		opts?.preferredParentNodeId && getOpsNodeById(opts.preferredParentNodeId)?.workspace_id === workspaceId
			? opts.preferredParentNodeId
			: "";
	let primaryAssetId =
		preferredParent ||
		currentGraph.nodes.find((n) => n.node_type === "asset" && n.session_id === sessionId)?.id ||
		"";

	let appliedNodes = 0;
	let appliedCapabilities = 0;
	let lastNodeId: string | null = primaryAssetId || null;

	for (const op of ops) {
		if (op.action === "upsert_node") {
			const nodeType = op.node_type && VALID_NODE_TYPES.has(op.node_type) ? op.node_type : "analysis";
			const explicitId = op.id?.trim();
			const existingById = explicitId ? getOpsNodeById(explicitId) : undefined;
			const nodeId =
				existingById && existingById.workspace_id === workspaceId
					? existingById.id
					: makeObserverNodeId(workspaceId, sessionId, nodeType, op.label);
			const existing = getOpsNodeById(nodeId);

			let effectiveStatus = op.status || existing?.status || (nodeType === "asset" ? "active" : "in_progress");
			if (nodeType === "finding") {
				const gate = evaluateFindingEvidence({
					nodeType,
					requestedStatus: effectiveStatus,
					humanVerdict: existing?.human_verdict,
					reproCmd: op.repro_cmd,
					bodyMd: op.body_md || existing?.body_md,
				});
				effectiveStatus = gate.effectiveStatus;
			}

			let prevDomain: Record<string, unknown> = {};
			if (existing?.domain_payload_json) {
				try {
					const parsed = JSON.parse(existing.domain_payload_json);
					if (parsed && typeof parsed === "object") prevDomain = parsed as Record<string, unknown>;
				} catch {
					/* ignore */
				}
			}
			const nextDomain: Record<string, unknown> = { ...prevDomain };
			if (op.address) nextDomain.address = op.address;
			if (op.original_name) nextDomain.original_name = op.original_name;
			if (op.semantic_name) nextDomain.semantic_name = op.semantic_name;
			if (op.repro_cmd) nextDomain.repro_cmd = op.repro_cmd;

			upsertOpsNode({
				id: nodeId,
				workspace_id: workspaceId,
				session_id: sessionId,
				node_type: nodeType,
				subtype: op.subtype || existing?.subtype || (nodeType === "asset" ? "target" : "observer"),
				label: op.label,
				status: effectiveStatus,
				severity: op.severity ?? existing?.severity ?? null,
				priority: op.priority ?? existing?.priority ?? null,
				summary: op.summary || existing?.summary || op.label,
				body_md: op.body_md || existing?.body_md || `### 关键发现\n${op.summary || op.label}`,
				domain_payload_json: JSON.stringify(nextDomain),
				meta: { updatedBy: "canvas_observer" },
			});

			aliasToId.set(op.label, nodeId);
			if (explicitId) aliasToId.set(explicitId, nodeId);
			if (nodeType === "asset" && !primaryAssetId) {
				primaryAssetId = nodeId;
			}
			lastNodeId = nodeId;

			// Determine clean parent edge so no orphan nodes float disconnected on the canvas
			const rawParent = op.parent_id?.trim() || "";
			let resolvedParent = rawParent ? aliasToId.get(rawParent) || rawParent : "";
			if (resolvedParent && (!getOpsNodeById(resolvedParent) || resolvedParent === nodeId)) {
				resolvedParent = "";
			}
			if (!resolvedParent) {
				resolvedParent =
					preferredParent ||
					(nodeType === "asset" ? scopeRootId : primaryAssetId || scopeRootId);
			}
			if (resolvedParent && resolvedParent !== nodeId && getOpsNodeById(resolvedParent)) {
				upsertOpsEdge({
					workspace_id: workspaceId,
					source_id: resolvedParent,
					target_id: nodeId,
					relation: nodeType === "asset" ? "contains" : nodeType === "finding" ? "proves" : "links",
					label: op.edge_label || (nodeType === "asset" ? "目标资产" : ""),
				});
			}

			appliedNodes += 1;
		} else if (op.action === "record_capability") {
			const kind: CapabilityKind =
				op.kind && VALID_CAPABILITY_KINDS.has(op.kind as CapabilityKind)
					? (op.kind as CapabilityKind)
					: "other";
			upsertCapabilityItem({
				workspace_id: workspaceId,
				source_node_id: lastNodeId,
				kind,
				holder: op.holder,
				verb: op.verb,
				object: op.object,
				value_summary: op.value_summary || "",
				evidence: op.evidence || "",
				verified: Boolean(op.verified),
				status: "active",
			});
			appliedCapabilities += 1;
		}
	}

	return {
		appliedNodes,
		appliedCapabilities,
		changed: appliedNodes > 0 || appliedCapabilities > 0,
	};
}

/**
 * Decoupled, zero-overhead background Canvas Observer.
 * Watches combat session progress asynchronously and syncs OpsGraph nodes/edges
 * using a fast non-thinking completion call, completely removing canvas secretary
 * burden from the main solver loop.
 */
export class CanvasObserver {
	private readonly sessions = new Map<string, SessionObserverState>();
	private readonly debounceMs: number;
	private disposed = false;

	constructor(private readonly deps: CanvasObserverDeps) {
		this.debounceMs = deps.debounceMs ?? 700;
	}

	private getOrCreateState(
		workspaceId: string,
		sessionId: string,
		currentMsgCount: number,
		opts?: CanvasObserverTargetOptions,
	): { key: string; state: SessionObserverState } {
		const key = opts?.streamKey?.trim() || sessionId;
		let state = this.sessions.get(key);
		if (!state) {
			const isSubagentStream = key !== sessionId;
			const graph = this.deps.opsGraph.getWorkspaceGraph(workspaceId, { sessionId, scopeMode: "session" });
			const hasExistingNodes = graph.nodes.some((n) => n.node_type !== "scope");
			// Subagent streams always start fresh from 0; main sessions resuming an already-graphed session observe the new tail
			const initialCursor = isSubagentStream
				? 0
				: hasExistingNodes
					? Math.max(0, currentMsgCount - 4)
					: Math.max(0, currentMsgCount - 16);
			state = {
				workspaceId,
				sessionId,
				preferredParentNodeId: opts?.preferredParentNodeId ?? null,
				roleLabel: opts?.roleLabel?.trim() || "",
				lastSyncedMsgCount: initialCursor,
				toolsSinceSync: 0,
				inFlight: false,
				dirty: false,
				timer: null,
				abortController: null,
			};
			this.sessions.set(key, state);
		} else {
			if (opts?.preferredParentNodeId !== undefined) {
				state.preferredParentNodeId = opts.preferredParentNodeId;
			}
			if (opts?.roleLabel?.trim()) {
				state.roleLabel = opts.roleLabel.trim();
			}
		}
		return { key, state };
	}

	onToolComplete(
		workspaceId: string,
		sessionId: string,
		toolName: string,
		getMessages: () => readonly unknown[],
		getSessionModel: () => Model<Api> | undefined,
		opts?: CanvasObserverTargetOptions,
	): void {
		if (this.disposed || process.env.SECDECK_DISABLE_CANVAS_OBSERVER === "1") return;
		const msgs = getMessages();
		const { key, state } = this.getOrCreateState(workspaceId, sessionId, msgs.length, opts);
		state.latestGetMessages = getMessages;
		state.latestGetModel = getSessionModel;

		if (toolName.startsWith("canvas_") || toolName.startsWith("ops_")) {
			state.toolsSinceSync = 0;
			state.lastSyncedMsgCount = msgs.length;
			return;
		}
		if (toolName === "tool_search" || toolName === "skill_search" || toolName === "kb_search" || toolName === "list_subagents") {
			return;
		}

		state.toolsSinceSync += 1;
		const graph = this.deps.opsGraph.getWorkspaceGraph(workspaceId, { sessionId, scopeMode: "session" });
		const nonScopeCount = graph.nodes.filter((n) => n.node_type !== "scope").length;
		const threshold = nonScopeCount <= 2 ? 2 : 3;
		if (state.toolsSinceSync >= threshold) {
			state.toolsSinceSync = 0;
			this.scheduleSync(key);
		}
	}

	onTurnEnd(
		workspaceId: string,
		sessionId: string,
		getMessages: () => readonly unknown[],
		getSessionModel: () => Model<Api> | undefined,
		opts?: CanvasObserverTargetOptions,
	): void {
		if (this.disposed || process.env.SECDECK_DISABLE_CANVAS_OBSERVER === "1") return;
		const msgs = getMessages();
		const { key, state } = this.getOrCreateState(workspaceId, sessionId, msgs.length, opts);
		state.latestGetMessages = getMessages;
		state.latestGetModel = getSessionModel;
		if (msgs.length <= state.lastSyncedMsgCount) return;
		state.toolsSinceSync = 0;
		this.scheduleSync(key);
	}

	private scheduleSync(streamKey: string): void {
		const state = this.sessions.get(streamKey);
		if (!state || this.disposed) return;

		if (state.inFlight) {
			state.dirty = true;
			return;
		}
		if (state.timer) clearTimeout(state.timer);
		state.timer = setTimeout(() => {
			state.timer = null;
			const cur = this.sessions.get(streamKey);
			if (this.disposed || !cur) return;
			const messages = cur.latestGetMessages?.() ?? [];
			const sessionModel = cur.latestGetModel?.();
			void this.syncSessionNow(cur.workspaceId, cur.sessionId, messages, sessionModel, {
				streamKey,
				preferredParentNodeId: cur.preferredParentNodeId,
				roleLabel: cur.roleLabel,
			}).catch((err) => {
				console.warn("[canvas-observer] scheduled sync error:", err instanceof Error ? err.message : String(err));
			});
		}, this.debounceMs);
	}

	private resolveObserverModel(sessionModel?: Model<Api>): Model<Api> | undefined {
		const candidates: Array<Model<Api> | undefined> = [
			resolveModelForTier(this.deps.modelRegistry, "fast"),
			sessionModel,
			resolveModelForTier(this.deps.modelRegistry, "reasoning"),
			...this.deps.modelRegistry.getAvailable().filter((m) => !isLocalOnlyProvider(m.provider)),
		];
		return candidates.find((m) => Boolean(m) && this.deps.modelRegistry.hasConfiguredAuth(m!));
	}

	async syncSessionNow(
		workspaceId: string,
		sessionId: string,
		messages: readonly unknown[],
		sessionModel?: Model<Api>,
		opts?: CanvasObserverTargetOptions,
	): Promise<{ appliedNodes: number; appliedCapabilities: number; changed: boolean }> {
		if (this.disposed) return { appliedNodes: 0, appliedCapabilities: 0, changed: false };
		const { key: streamKey, state } = this.getOrCreateState(workspaceId, sessionId, messages.length, opts);
		if (state.inFlight) {
			state.dirty = true;
			return { appliedNodes: 0, appliedCapabilities: 0, changed: false };
		}

		const targetMsgCount = messages.length;
		const { digest, hasSubstantiveSignal } = buildObserverTranscriptDigest(messages, state.lastSyncedMsgCount);
		if (!digest || !hasSubstantiveSignal) {
			state.lastSyncedMsgCount = targetMsgCount;
			return { appliedNodes: 0, appliedCapabilities: 0, changed: false };
		}

		const model = this.deps.completeFn
			? (sessionModel ?? this.resolveObserverModel(sessionModel) ?? ({ id: "mock-observer", provider: "mock" } as unknown as Model<Api>))
			: this.resolveObserverModel(sessionModel);
		if (!model) {
			console.warn(`[canvas-observer] skipped sync for ${streamKey}: no authenticated observer model available`);
			return { appliedNodes: 0, appliedCapabilities: 0, changed: false };
		}

		state.inFlight = true;
		state.dirty = false;
		const ac = new AbortController();
		state.abortController = ac;
		const timeoutHandle = setTimeout(() => ac.abort(), 30_000);

		try {
			const graph = this.deps.opsGraph.getWorkspaceGraph(workspaceId, { sessionId, scopeMode: "session" });
			const existingSummary = graph.nodes
				.filter((n) => n.node_type !== "scope")
				.slice(0, 24)
				.map((n) => `- [${n.id}] (${n.node_type}/${n.status}) ${n.label}${n.summary ? ` — ${n.summary.slice(0, 70)}` : ""}`)
				.join("\n");

			const parentAnchorNote = state.preferredParentNodeId
				? `【当前观察目标】子代理分支 ${state.roleLabel || streamKey}（请优先将新发现/分析/证据节点的 parent_id 挂在 \`${state.preferredParentNodeId}\` 下）`
				: "";

			const userPrompt = [
				parentAnchorNote,
				"【当前会话已有画布节点】",
				existingSummary || "（当前为空，请优先为目标建立 1 个 asset 节点及初始 analysis/intent 节点）",
				"",
				"【最新增量进展摘要】",
				digest,
				"",
				'请仅输出严格 JSON（形如 {"ops": [...]}）：',
			]
				.filter(Boolean)
				.join("\n");

			const context: Context = {
				systemPrompt: OBSERVER_SYSTEM_PROMPT,
				messages: [{ role: "user", content: userPrompt, timestamp: Date.now() }],
			};

			let rawText = "";
			if (this.deps.completeFn) {
				rawText = await this.deps.completeFn(model, context, {
					maxTokens: 1400,
					temperature: 0.1,
					signal: ac.signal,
				});
			} else {
				const auth = await this.deps.modelRegistry.getApiKeyAndHeaders(model);
				if (!auth.ok) {
					console.warn(`[canvas-observer] auth failed for ${model.provider}/${model.id}`);
					return { appliedNodes: 0, appliedCapabilities: 0, changed: false };
				}
				const cleanSid = streamKey.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "default";
				const headers: Record<string, string> = {
					...(auth.headers ?? {}),
					"x-opencode-session": `secdeck-canvas-observer-${cleanSid}`,
				};
				const res = await completeSimple(model, context, {
					apiKey: auth.apiKey,
					headers,
					maxTokens: 1400,
					temperature: 0.1,
					signal: ac.signal,
				});
				rawText = extractTextBlocks(res.content);
			}

			state.lastSyncedMsgCount = Math.max(state.lastSyncedMsgCount, targetMsgCount);
			const payload = parseObserverJsonPayload(rawText);
			if (!payload || payload.ops.length === 0) {
				return { appliedNodes: 0, appliedCapabilities: 0, changed: false };
			}

			const applied = applyObserverOperations(workspaceId, sessionId, this.deps.opsGraph, payload.ops, {
				preferredParentNodeId: state.preferredParentNodeId,
			});
			if (applied.changed) {
				const updatedGraph = this.deps.opsGraph.getWorkspaceGraph(workspaceId);
				this.deps.broadcastWorkspaceEvent(workspaceId, {
					type: "ops_graph_updated",
					workspaceId,
					sessionId,
					graph: updatedGraph,
					source: "canvas_observer",
				});
			}
			return applied;
		} catch (err) {
			console.warn(
				`[canvas-observer] sync failed (${streamKey}, model=${model.provider}/${model.id}):`,
				err instanceof Error ? err.message : String(err),
			);
			return { appliedNodes: 0, appliedCapabilities: 0, changed: false };
		} finally {
			clearTimeout(timeoutHandle);
			state.inFlight = false;
			if (state.abortController === ac) state.abortController = null;
			if (state.dirty && !this.disposed && this.sessions.has(streamKey)) {
				state.dirty = false;
				this.scheduleSync(streamKey);
			}
		}
	}

	disposeSession(streamOrSessionId: string): void {
		const state = this.sessions.get(streamOrSessionId);
		if (!state) return;
		if (state.timer) clearTimeout(state.timer);
		state.abortController?.abort();
		this.sessions.delete(streamOrSessionId);
	}

	shutdown(): void {
		this.disposed = true;
		for (const sessionId of Array.from(this.sessions.keys())) {
			this.disposeSession(sessionId);
		}
	}
}
