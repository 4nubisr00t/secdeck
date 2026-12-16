import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { api } from "../../api";
import { useWorkbenchStore, type BranchLiveStream } from "../../stores/useWorkbenchStore";
import { renderMarkdownSafe } from "../../utils/markdownSafe";
import type {
	CapabilityItem,
	CoverageFrontierCell,
	FrontierState,
	HumanVerdict,
	NodeDomainPayload,
	NodeHintItem,
	NodeSubSessionData,
	NodeSubSessionMessage,
	OpsGraphSnapshot,
	OpsNode,
	RoleProfileDef,
	SubagentSpawnMode,
} from "../../types";

type DockLayout = "stacked" | "side-by-side";
type SubWindowTab = "session" | "review" | "dual" | "projection";

const ACTIVE_BTN_STYLE: CSSProperties = {
	borderColor: "rgba(var(--accent-rgb), 0.55)",
	color: "var(--accent)",
	background: "var(--accent-light)",
};

const FALLBACK_ROLE_OPTIONS: Array<{ id: string; label: string }> = [
	{ id: "general", label: "general · 通用" },
	{ id: "web-audit", label: "web-audit · Web 审计" },
	{ id: "whitebox", label: "whitebox · 白盒审计" },
	{ id: "binary-re", label: "binary-re · 二进制逆向" },
	{ id: "pwn-exploit", label: "pwn-exploit · 漏洞利用" },
	{ id: "miniprogram", label: "miniprogram · 小程序" },
	{ id: "mobile-re", label: "mobile-re · 移动端逆向" },
	{ id: "verifier", label: "verifier · 只读复核" },
];

const NODE_TYPE_LABELS: Record<string, string> = {
	scope: "授权范围",
	asset: "目标资产",
	intent: "待测意图",
	step: "推进步骤",
	finding: "发现漏洞",
	report: "阶段报告",
	group: "分组",
	analysis: "分析",
};

const NODE_STATUS_LABELS: Record<string, string> = {
	unscanned: "未探测",
	scanning: "探测中",
	covered: "已覆盖",
	out_of_scope: "越界排除",
	disabled: "已关闭",
	pending: "待测试",
	in_progress: "推进中",
	completed: "已完成",
	dropped: "已放弃",
	signal: "发现线索",
	dead_end: "死胡同",
	confirmed: "已确认",
	hypothesis: "待验证",
	verified_poc: "PoC 已验证",
	false_positive: "误报",
	running: "运行中",
	open: "待处理",
};

const VERDICT_LABELS: Record<HumanVerdict, string> = {
	confirmed: "已确认",
	refuted: "证伪",
	waived: "跳过",
	unreviewed: "待审",
};

const VERDICT_OPTIONS: Array<[HumanVerdict, string]> = [
	["confirmed", "已确认"],
	["refuted", "证伪"],
	["waived", "跳过"],
	["unreviewed", "待审"],
];

const FRONTIER_STATE_LABELS: Record<FrontierState, string> = {
	untested: "未测",
	running: "运行中",
	verified_clean: "无洞",
	vulnerable: "漏洞",
	out_of_scope: "范围外",
	waived: "已跳过",
};

const TAB_OPTIONS: Array<{ id: SubWindowTab; label: string }> = [
	{ id: "session", label: "深度子会话" },
	{ id: "review", label: "人工验收 & Hint" },
	{ id: "dual", label: "双轨视图 & 详情" },
	{ id: "projection", label: "血缘局部投影" },
];

function truncateText(value: string, maxLen: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > maxLen ? `${compact.slice(0, Math.max(0, maxLen - 1))}…` : compact;
}

function formatClock(ts: number | undefined): string {
	if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
	const d = new Date(ts);
	const hh = String(d.getHours()).padStart(2, "0");
	const mm = String(d.getMinutes()).padStart(2, "0");
	const ss = String(d.getSeconds()).padStart(2, "0");
	return `${hh}:${mm}:${ss}`;
}

function formatDateTime(ts: number | undefined): string {
	if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "—";
	const d = new Date(ts);
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	const hh = String(d.getHours()).padStart(2, "0");
	const mi = String(d.getMinutes()).padStart(2, "0");
	return `${d.getFullYear()}-${mm}-${dd} ${hh}:${mi}`;
}

function nodeStatusTone(node: OpsNode | null): string {
	if (!node) return "";
	if (node.status === "verified_poc" || node.status === "confirmed" || node.status === "covered") return "ok";
	if (node.status === "dead_end" || node.status === "false_positive" || node.status === "out_of_scope") return "danger";
	if (node.status === "scanning" || node.status === "in_progress" || node.status === "signal" || node.status === "running") {
		return "warn";
	}
	return "";
}

function parseDomainPayload(raw: string | null | undefined): NodeDomainPayload | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as NodeDomainPayload;
		}
	} catch {
		/* ignore malformed payload */
	}
	return null;
}

function parseHumanHints(raw: string | null | undefined): NodeHintItem[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		const items: NodeHintItem[] = [];
		for (const entry of parsed) {
			if (!entry || typeof entry !== "object") continue;
			const record = entry as Record<string, unknown>;
			const text = typeof record.text === "string" ? record.text : "";
			if (!text) continue;
			items.push({
				id: typeof record.id === "string" ? record.id : "",
				text,
				author: record.author === "planner" ? "planner" : "human",
				created_at: typeof record.created_at === "number" ? record.created_at : 0,
				active: record.active === true,
			});
		}
		return items.sort((a, b) => a.created_at - b.created_at);
	} catch {
		return [];
	}
}

function formatPayloadValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
}

function buildExtractedRows(data: NodeDomainPayload["extracted_data"] | undefined): Array<{ key: string; value: string }> {
	if (data === undefined || data === null) return [];
	if (typeof data === "string") {
		if (!data.trim()) return [];
		return [{ key: "text", value: data }];
	}
	if (Array.isArray(data)) {
		return data.map((item, idx) => ({ key: `[${idx}]`, value: formatPayloadValue(item) }));
	}
	if (typeof data === "object") {
		return Object.entries(data as Record<string, unknown>).map(([key, value]) => ({
			key,
			value: formatPayloadValue(value),
		}));
	}
	return [{ key: "value", value: formatPayloadValue(data) }];
}

interface ProjectionNodeItem {
	id?: string;
	node_type?: string;
	label?: string;
	status?: string;
	summary?: string;
	human_verdict?: HumanVerdict;
}

type ProjectionHintItem = NodeHintItem & {
	nodeId?: string;
	nodeLabel?: string;
};

interface ProjectionSiblingItem {
	runId?: string;
	role?: string;
	anchorNodeId?: string | null;
	branchNodeId?: string | null;
	task?: string;
	taskSummary?: string;
	startedAt?: number;
}

interface ProjectionView {
	ancestors: ProjectionNodeItem[];
	relatedNodes: ProjectionNodeItem[];
	findings: ProjectionNodeItem[];
	activeHints: ProjectionHintItem[];
	capabilities: CapabilityItem[];
	siblings: ProjectionSiblingItem[];
	frontier: CoverageFrontierCell[];
}

function asRecordArray<T>(value: unknown): T[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item) => Boolean(item) && typeof item === "object") as unknown as T[];
}

function buildProjectionView(raw: Record<string, unknown> | undefined): ProjectionView {
	if (!raw) {
		return {
			ancestors: [],
			relatedNodes: [],
			findings: [],
			activeHints: [],
			capabilities: [],
			siblings: [],
			frontier: [],
		};
	}
	return {
		ancestors: asRecordArray<ProjectionNodeItem>(raw.ancestors),
		relatedNodes: asRecordArray<ProjectionNodeItem>(raw.relatedNodes ?? raw.relatedFacts),
		findings: asRecordArray<ProjectionNodeItem>(raw.findings ?? raw.relatedFindings),
		activeHints: asRecordArray<ProjectionHintItem>(raw.activeHints),
		capabilities: asRecordArray<CapabilityItem>(raw.capabilities ?? raw.heldCapabilities),
		siblings: asRecordArray<ProjectionSiblingItem>(raw.activeSiblingBranches),
		frontier: asRecordArray<CoverageFrontierCell>(raw.openFrontier ?? raw.frontier),
	};
}

interface NodeSubWindowPaneProps {
	nodeId: string;
	activeWsId: string;
	isActive: boolean;
	liveStream: BranchLiveStream | undefined;
	graphNode: OpsNode | null;
	opsGraph: OpsGraphSnapshot | null;
	roleOptions: Array<{ id: string; label: string }>;
	onFocus: () => void;
	onClose: () => void;
	openNodeWindow: (nodeId: string) => void;
	setOpsGraph: (graph: OpsGraphSnapshot | null) => void;
	showToast: (msg: string) => void;
}

function NodeSubWindowPane({
	nodeId,
	activeWsId,
	isActive,
	liveStream,
	graphNode,
	opsGraph,
	roleOptions,
	onFocus,
	onClose,
	openNodeWindow,
	setOpsGraph,
	showToast,
}: NodeSubWindowPaneProps) {
	const [sessionData, setSessionData] = useState<NodeSubSessionData | null>(null);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [tab, setTab] = useState<SubWindowTab>("session");

	const [messageText, setMessageText] = useState("");
	const [sending, setSending] = useState(false);
	const [spawnOpen, setSpawnOpen] = useState(false);
	const [spawnRole, setSpawnRole] = useState(() => roleOptions[0]?.id ?? "general");
	const [spawnMode, setSpawnMode] = useState<SubagentSpawnMode>("deep_dive");
	const [spawnTitle, setSpawnTitle] = useState("");
	const [spawnTask, setSpawnTask] = useState("");
	const [spawning, setSpawning] = useState(false);
	const [verifierBusy, setVerifierBusy] = useState(false);
	const [verdictBusy, setVerdictBusy] = useState(false);
	const [hintText, setHintText] = useState("");
	const [steerIfRunning, setSteerIfRunning] = useState(true);
	const [hintBusy, setHintBusy] = useState(false);
	const [leftSource, setLeftSource] = useState<"pseudocode" | "asm">("pseudocode");

	const requestSeqRef = useRef(0);
	const prevLiveRef = useRef(false);
	const prevGraphRef = useRef<OpsGraphSnapshot | null | undefined>(undefined);
	const streamRef = useRef<HTMLDivElement | null>(null);

	const loadSession = useCallback(
		async (silent: boolean) => {
			const seq = ++requestSeqRef.current;
			if (silent) setRefreshing(true);
			else setLoading(true);
			try {
				const data = await api.getOpsNodeSession(activeWsId, nodeId);
				if (seq !== requestSeqRef.current) return;
				setSessionData(data);
			} catch (err) {
				if (seq !== requestSeqRef.current) return;
				if (!silent) {
					showToast(`加载节点会话失败：${err instanceof Error ? err.message : String(err)}`);
				}
			} finally {
				if (seq === requestSeqRef.current) {
					setLoading(false);
					setRefreshing(false);
				}
			}
		},
		[activeWsId, nodeId, showToast],
	);

	useEffect(() => {
		void loadSession(false);
	}, [loadSession]);

	// Silent refresh once a live run transitions to finished.
	useEffect(() => {
		const liveNow = Boolean(liveStream?.isLive);
		if (prevLiveRef.current && !liveNow) {
			void loadSession(true);
		}
		prevLiveRef.current = liveNow;
	}, [liveStream?.isLive, loadSession]);

	// Silent refresh whenever the ops graph snapshot updates.
	useEffect(() => {
		if (prevGraphRef.current !== undefined && prevGraphRef.current !== opsGraph) {
			void loadSession(true);
		}
		prevGraphRef.current = opsGraph;
	}, [opsGraph, loadSession]);

	const node = sessionData?.node ?? graphNode;
	const payload = useMemo(() => parseDomainPayload(node?.domain_payload_json), [node?.domain_payload_json]);
	const hints = useMemo(() => parseHumanHints(node?.human_hints_json), [node?.human_hints_json]);
	const activeHintCount = hints.filter((hint) => hint.active).length;
	const projectionView = useMemo(() => buildProjectionView(sessionData?.projection), [sessionData?.projection]);
	const isLive = Boolean(liveStream?.isLive || sessionData?.isLive);
	const currentVerdict: HumanVerdict = node?.human_verdict ?? "unreviewed";
	const effectiveRole = roleOptions.some((opt) => opt.id === spawnRole)
		? spawnRole
		: roleOptions[0]?.id ?? "general";

	const hasReverse = Boolean(
		payload &&
			(payload.semantic_name ||
				payload.original_name ||
				payload.raw_pseudocode ||
				payload.cleaned_code ||
				payload.raw_asm ||
				(payload.extracted_data !== undefined && payload.extracted_data !== null) ||
				payload.address),
	);
	const extractedRows = useMemo(
		() => buildExtractedRows(payload?.extracted_data),
		[payload?.extracted_data],
	);
	const leftCode = leftSource === "asm" ? payload?.raw_asm || "" : payload?.raw_pseudocode || "";

	useEffect(() => {
		if (!payload) return;
		if (!payload.raw_pseudocode && payload.raw_asm) {
			setLeftSource("asm");
		}
	}, [payload]);

	useEffect(() => {
		if (tab !== "session") return;
		const el = streamRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [tab, sessionData?.messages.length, liveStream?.streamingText, liveStream?.events.length]);

	const refreshOpsGraph = useCallback(async () => {
		try {
			const res = await api.getOpsGraph(activeWsId);
			if (res.graph) setOpsGraph(res.graph);
		} catch {
			/* best-effort graph refresh */
		}
	}, [activeWsId, setOpsGraph]);

	async function handleSend() {
		const message = messageText.trim();
		if (!message || sending) return;
		setSending(true);
		const wasLive = isLive;
		setMessageText("");
		const optimistic: NodeSubSessionMessage = { role: "user", text: message, timestamp: Date.now() };
		setSessionData((prev) =>
			prev ? { ...prev, messages: [...prev.messages, optimistic], isLive: true } : prev,
		);
		try {
			await api.sendOpsNodeMessage(activeWsId, nodeId, { message });
			showToast(wasLive ? "已注入飞行中 Hint (Steer)" : "已发送，继续深挖对话");
			void loadSession(true);
		} catch (err) {
			showToast(`发送失败：${err instanceof Error ? err.message : String(err)}`);
			setMessageText(message);
			void loadSession(true);
		} finally {
			setSending(false);
		}
	}

	async function handleSpawnSubagent() {
		const task = spawnTask.trim();
		if (!task || spawning) return;
		setSpawning(true);
		try {
			const res = await api.spawnOpsNodeSubagent(activeWsId, nodeId, {
				roleProfile: effectiveRole,
				spawnMode,
				task,
				...(spawnTitle.trim() ? { branchTitle: spawnTitle.trim() } : {}),
			});
			await refreshOpsGraph();
			if (res.branchNodeId) openNodeWindow(res.branchNodeId);
			showToast(`已派生分支子代理${res.role ? `（${res.role}）` : ""}，并已打开分支子窗口`);
			setSpawnTask("");
			setSpawnTitle("");
			setSpawnOpen(false);
			void loadSession(true);
		} catch (err) {
			showToast(`派生分支失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSpawning(false);
		}
	}

	async function handleSpawnVerifier() {
		if (verifierBusy) return;
		setVerifierBusy(true);
		try {
			const label = node?.label || nodeId;
			const summary = node?.summary ? `\n节点摘要：${node.summary}` : "";
			const res = await api.spawnOpsNodeSubagent(activeWsId, nodeId, {
				roleProfile: "verifier",
				spawnMode: "verify",
				readOnly: true,
				branchTitle: `复核：${label}`,
				task: `请以只读 Verifier 身份独立复核节点「${label}」（${nodeId}）的结论、证据与可复现性，指出任何证据不足或误报风险，并输出复核结论。${summary}`,
			});
			await refreshOpsGraph();
			if (res.branchNodeId) openNodeWindow(res.branchNodeId);
			showToast("已派发 Verifier 只读复核分支，并已打开分支子窗口");
			void loadSession(true);
		} catch (err) {
			showToast(`派发 Verifier 失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setVerifierBusy(false);
		}
	}

	async function handleVerdict(verdict: HumanVerdict) {
		if (verdictBusy) return;
		setVerdictBusy(true);
		try {
			await api.setOpsNodeVerdict(activeWsId, nodeId, verdict);
			setSessionData((prev) =>
				prev ? { ...prev, node: { ...prev.node, human_verdict: verdict } } : prev,
			);
			await refreshOpsGraph();
			showToast(`人工验收状态已更新：${VERDICT_LABELS[verdict]}`);
		} catch (err) {
			showToast(`更新验收状态失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setVerdictBusy(false);
		}
	}

	async function handleAddHint() {
		const text = hintText.trim();
		if (!text || hintBusy) return;
		setHintBusy(true);
		try {
			await api.addOpsNodeHint(activeWsId, nodeId, { text, steerIfRunning });
			setHintText("");
			await refreshOpsGraph();
			await loadSession(true);
			showToast(steerIfRunning && isLive ? "Hint 已写入并立即 Steer" : "Hint 已写入节点");
		} catch (err) {
			showToast(`写入 Hint 失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setHintBusy(false);
		}
	}

	async function copyToClipboard(text: string) {
		if (!text) return;
		try {
			if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
				await navigator.clipboard.writeText(text);
			} else {
				const helper = document.createElement("textarea");
				helper.value = text;
				helper.style.position = "fixed";
				helper.style.opacity = "0";
				document.body.appendChild(helper);
				helper.select();
				document.execCommand("copy");
				helper.remove();
			}
			showToast("已复制");
		} catch {
			showToast("复制失败，请手动复制");
		}
	}

	function renderMessage(msg: NodeSubSessionMessage, idx: number) {
		const role = (msg.role || "").toLowerCase();
		const text = msg.text || msg.content || "";
		const isTool = role === "tool" || role === "tool_result" || Boolean(msg.toolName) || msg.entryType === "tool";
		if (isTool) {
			return (
				<div
					key={`tool-${msg.timestamp ?? idx}-${idx}`}
					className="node-msg-tool"
					style={msg.isError ? { borderLeftColor: "var(--danger)", color: "#fca5a5" } : undefined}
				>
					<div
						className="mono-sm"
						style={{ color: msg.isError ? "#fca5a5" : "var(--accent)", marginBottom: 2 }}
					>
						{msg.isError ? "✖" : "⚙"} {msg.toolName || msg.entryType || "tool"}
						{msg.timestamp ? ` · ${formatClock(msg.timestamp)}` : ""}
					</div>
					<pre>{text}</pre>
				</div>
			);
		}
		if (role === "user" || role === "human") {
			return (
				<div
					key={`user-${msg.timestamp ?? idx}-${idx}`}
					className="node-msg-user"
					style={{ whiteSpace: "pre-wrap" }}
				>
					{text}
				</div>
			);
		}
		return (
			<div key={`assistant-${msg.timestamp ?? idx}-${idx}`} className="node-msg-assistant">
				<div
					className="markdown-body"
					dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(text) }}
				/>
				{msg.isError ? (
					<div className="mono-sm" style={{ color: "#fca5a5", marginTop: 4 }}>
						错误输出
					</div>
				) : null}
			</div>
		);
	}

	const typeLabel = node ? NODE_TYPE_LABELS[node.node_type] || node.node_type : "节点";
	const statusLabel = node ? NODE_STATUS_LABELS[node.status] || node.status : "加载中";

	return (
		<article
			className="node-subwin"
			onMouseDown={() => {
				if (!isActive) onFocus();
			}}
		>
			<header className="node-subwin-header">
				<div className="node-subwin-title">
					<span className={`badge ${nodeStatusTone(node)}`}>{typeLabel}</span>
					<span className="badge">{statusLabel}</span>
					{payload?.semantic_name || payload?.original_name ? (
						<span className="ops-node-dualname" style={{ minWidth: 0 }}>
							<span className="semantic-name" title={payload?.semantic_name || node?.label || nodeId}>
								{payload?.semantic_name || node?.label || nodeId}
							</span>
							{payload?.original_name ? (
								<span className="original-name" title={payload.original_name}>
									{payload.original_name}
								</span>
							) : null}
						</span>
					) : (
						<span
							title={node?.label || nodeId}
							style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
						>
							{node?.label || nodeId}
						</span>
					)}
				</div>
				<div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
					{isLive ? (
						<span className="ops-badge-live" title="子代理实时运行中">
							LIVE
						</span>
					) : null}
					{currentVerdict !== "unreviewed" ? (
						<span
							className={`ops-badge-verdict is-${currentVerdict}`}
							data-verdict={currentVerdict}
						>
							{VERDICT_LABELS[currentVerdict]}
						</span>
					) : null}
					{activeHintCount > 0 ? (
						<span className="ops-badge-hint" title="存在活跃人工 Hint">
							Hint {activeHintCount}
						</span>
					) : null}
					<button
						type="button"
						className="btn-xs"
						title="刷新节点会话历史"
						disabled={loading || refreshing}
						onClick={(e) => {
							e.stopPropagation();
							void loadSession(true);
						}}
					>
						{refreshing ? "…" : "↻"}
					</button>
					<button
						type="button"
						className="node-subwin-close"
						title="关闭节点子窗口"
						aria-label="关闭节点子窗口"
						onClick={(e) => {
							e.stopPropagation();
							onClose();
						}}
					>
						×
					</button>
				</div>
			</header>

			<div className="node-subwin-tabs" role="tablist">
				{TAB_OPTIONS.map((item) => (
					<button
						key={item.id}
						type="button"
						role="tab"
						aria-selected={tab === item.id}
						className={`node-subwin-tab${tab === item.id ? " active" : ""}`}
						onClick={() => setTab(item.id)}
					>
						{item.label}
					</button>
				))}
			</div>

			<div className="node-subwin-body">
				{tab === "session" ? (
					<>
						<div className="node-subwin-stream" ref={streamRef}>
							{loading && !sessionData ? (
								<div className="mono-sm">加载节点子会话历史中…</div>
							) : null}
							{!loading && sessionData && sessionData.messages.length === 0 && !isLive ? (
								<div className="mono-sm">
									该节点暂无持久化子会话消息。可在下方继续深挖对话，或派生子代理分支。
								</div>
							) : null}
							{sessionData?.messages.map((msg, idx) => renderMessage(msg, idx))}
							{isLive ? (
								<div
									className="node-live-indicator"
									style={{
										flexDirection: "column",
										alignItems: "flex-start",
										alignSelf: "stretch",
										gap: 4,
									}}
								>
									<span style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-hint)" }}>
										{liveStream?.activeTool
											? `运行中 · 当前工具：${liveStream.activeTool}`
											: "子代理实时运行中…"}
									</span>
									{liveStream && liveStream.events.length > 0 ? (
										<div
											style={{
												display: "flex",
												flexDirection: "column",
												gap: 2,
												width: "100%",
												fontFamily: "var(--font-mono)",
												fontSize: "10px",
												color: "var(--text-muted)",
											}}
										>
											{liveStream.events.slice(-6).map((ev, idx) => (
												<div
													key={`${ev.ts}-${idx}`}
													style={{
														overflow: "hidden",
														textOverflow: "ellipsis",
														whiteSpace: "nowrap",
													}}
												>
													<span style={{ color: "var(--text-light)" }}>
														{formatClock(ev.ts)}
													</span>{" "}
													<span style={{ color: "var(--accent)" }}>
														{ev.eventType || "event"}
													</span>
													{ev.toolName ? ` · ${ev.toolName}` : ""}
													{ev.message ? ` · ${truncateText(ev.message, 80)}` : ""}
													{ev.deltaText ? ` · ${truncateText(ev.deltaText, 60)}` : ""}
												</div>
											))}
										</div>
									) : null}
									{liveStream?.streamingText ? (
										<pre
											style={{
												margin: 0,
												width: "100%",
												maxHeight: 160,
												overflowY: "auto",
												padding: "6px 8px",
												borderRadius: "var(--radius-sm)",
												background: "var(--bg)",
												border: "1px solid var(--border)",
												color: "var(--text-light)",
												fontFamily: "var(--font-mono)",
												fontSize: "11px",
												whiteSpace: "pre-wrap",
												wordBreak: "break-word",
											}}
										>
											{liveStream.streamingText}
										</pre>
									) : null}
								</div>
							) : null}
						</div>

						<div className="node-subwin-composer">
							{spawnOpen ? (
								<div className="inspector-card" style={{ padding: "8px", gap: 6 }}>
									<div className="section-header">
										<span>派生分支子代理</span>
									</div>
									<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
										<label className="form-field">
											<span>角色 Profile</span>
											<select
												className="select-control"
												value={effectiveRole}
												onChange={(e) => setSpawnRole(e.target.value)}
											>
												{roleOptions.map((opt) => (
													<option key={opt.id} value={opt.id}>
														{opt.label}
													</option>
												))}
											</select>
										</label>
										<label className="form-field">
											<span>派生模式</span>
											<select
												className="select-control"
												value={spawnMode}
												onChange={(e) => setSpawnMode(e.target.value as SubagentSpawnMode)}
											>
												<option value="deep_dive">deep_dive · 深入深挖</option>
												<option value="parallel_explore">parallel_explore · 并行探索</option>
												<option value="verify">verify · 独立复核</option>
											</select>
										</label>
									</div>
									<label className="form-field">
										<span>分支标题（可选）</span>
										<input
											type="text"
											className="input-control"
											style={{ flex: "none", width: "100%" }}
											value={spawnTitle}
											onChange={(e) => setSpawnTitle(e.target.value)}
											placeholder={`例如：${node?.label || nodeId} · 专项深挖`}
										/>
									</label>
									<label className="form-field">
										<span>专项任务</span>
										<textarea
											className="node-composer-input"
											rows={2}
											value={spawnTask}
											onChange={(e) => setSpawnTask(e.target.value)}
											placeholder="输入该分支子代理的专项任务目标…"
										/>
									</label>
									<div style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
										<button
											type="button"
											className="btn-xs"
											onClick={() => setSpawnOpen(false)}
										>
											取消
										</button>
										<button
											type="button"
											className="btn-primary"
											disabled={spawning || !spawnTask.trim()}
											onClick={() => void handleSpawnSubagent()}
										>
											{spawning ? "派生中…" : "确认派生分支"}
										</button>
									</div>
								</div>
							) : null}

							<div className="node-composer-row">
								<textarea
									className="node-composer-input"
									rows={2}
									value={messageText}
									onChange={(e) => setMessageText(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
											e.preventDefault();
											void handleSend();
										}
									}}
									placeholder={
										isLive
											? "输入飞行中 Hint，Ctrl+Enter 立即 Steer…"
											: "继续深挖该节点，Ctrl+Enter 发送…"
									}
								/>
								<button
									type="button"
									className={isLive ? "node-composer-steer" : "node-composer-send"}
									disabled={sending || !messageText.trim()}
									onClick={() => void handleSend()}
								>
									{sending
										? "发送中…"
										: isLive
											? "飞行中注入 Hint (Steer)"
											: "继续深挖对话"}
								</button>
							</div>
							<div className="node-composer-quick">
								<button
									type="button"
									className="node-quick-action"
									aria-expanded={spawnOpen}
									onClick={() => setSpawnOpen((v) => !v)}
								>
									🧬 派生分支子代理
								</button>
								<button
									type="button"
									className="node-quick-action"
									disabled={verifierBusy}
									onClick={() => void handleSpawnVerifier()}
								>
									{verifierBusy ? "派发中…" : "🛡 一键派 Verifier 复核"}
								</button>
								<span className="mono-sm" style={{ marginLeft: "auto" }}>
									{isLive ? "实时运行中，可直接 Steer" : "非运行态：发送将续跑子会话"}
								</span>
							</div>
						</div>
					</>
				) : null}

				{tab === "review" ? (
					<>
						<div
							className="node-verdict-bar"
							style={{ borderTop: "none", borderBottom: "1px solid var(--border)" }}
						>
							{VERDICT_OPTIONS.map(([verdict, label]) => {
								const active = currentVerdict === verdict;
								return (
									<button
										key={verdict}
										type="button"
										className={`node-verdict-btn ${verdict}${active ? " active" : ""}`}
										data-verdict={verdict}
										aria-pressed={active}
										disabled={verdictBusy}
										onClick={() => void handleVerdict(verdict)}
									>
										{label}
									</button>
								);
							})}
						</div>
						<div className="node-hint-list" style={{ flex: 1 }}>
							{hints.length === 0 ? (
								<div className="mono-sm">
									当前节点暂无人工 Hint。下方写入后将持久化，并在子代理运行时即时 Steer。
								</div>
							) : (
								hints.map((hint, idx) => (
									<div
										key={hint.id || `${hint.created_at}-${idx}`}
										className="node-hint-item"
										style={hint.active ? undefined : { opacity: 0.55 }}
									>
										<div className="node-hint-item-head">
											<span>
												{hint.author === "planner"
													? "AI 规划 (planner)"
													: "人工指令 (human)"}
												{hint.active ? "" : " · 已失效"}
											</span>
											<span className="node-hint-item-meta">
												{formatDateTime(hint.created_at)}
											</span>
										</div>
										<div style={{ whiteSpace: "pre-wrap" }}>{hint.text}</div>
									</div>
								))
							)}
						</div>
						<div className="node-subwin-composer">
							<textarea
								className="node-composer-input"
								rows={2}
								value={hintText}
								onChange={(e) => setHintText(e.target.value)}
								placeholder="输入节点 Hint（持久化写入并在运行时 Steer）…"
							/>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									justifyContent: "space-between",
									gap: 8,
									flexWrap: "wrap",
								}}
							>
								<label
									style={{
										display: "inline-flex",
										alignItems: "center",
										gap: 5,
										fontSize: "var(--fs-hint)",
										color: "var(--text-light)",
										cursor: "pointer",
									}}
								>
									<input
										type="checkbox"
										checked={steerIfRunning}
										onChange={(e) => setSteerIfRunning(e.target.checked)}
									/>
									若子代理正在运行则立即 Steer
								</label>
								<button
									type="button"
									className={isLive ? "node-composer-steer" : "node-composer-send"}
									style={{ height: 28 }}
									disabled={hintBusy || !hintText.trim()}
									onClick={() => void handleAddHint()}
								>
									{hintBusy ? "写入中…" : "写入 Hint"}
								</button>
							</div>
						</div>
					</>
				) : null}

				{tab === "dual" ? (
					<div className="node-subwin-stream">
						{payload && hasReverse ? (
							<>
								<div className="dual-track-pane">
									<div className="dual-track-pane-header">
										<span className="dual-track-pane-title">逆向双轨标识</span>
										{payload.address ? (
											<span className="ops-badge-re-addr">{payload.address}</span>
										) : null}
									</div>
									<div
										style={{
											display: "grid",
											gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
											gap: 8,
											padding: "8px 10px",
										}}
									>
										<div>
											<div className="mono-sm">semantic_name（语义名）</div>
											<div
												className="semantic-name"
												style={{ fontWeight: 700, color: "var(--text)" }}
											>
												{payload.semantic_name || "—"}
											</div>
										</div>
										<div>
											<div className="mono-sm">original_name（原始名）</div>
											<div
												className="original-name"
												style={{
													fontFamily: "var(--font-mono)",
													color: "var(--text-light)",
												}}
											>
												{payload.original_name || "—"}
											</div>
										</div>
										<div>
											<div className="mono-sm">address（地址）</div>
											<div>
												<span className="ops-badge-re-addr">
													{payload.address || "—"}
												</span>
											</div>
										</div>
									</div>
								</div>

								<div className="dual-track-grid">
									<div className="dual-track-pane">
										<div className="dual-track-pane-header">
											<span className="dual-track-pane-title">原始轨</span>
											<div style={{ display: "flex", alignItems: "center", gap: 3 }}>
												<button
													type="button"
													className={`btn-xs${leftSource === "pseudocode" ? " active" : ""}`}
													style={
														leftSource === "pseudocode"
															? ACTIVE_BTN_STYLE
															: undefined
													}
													onClick={() => setLeftSource("pseudocode")}
												>
													原始伪代码
												</button>
												<button
													type="button"
													className={`btn-xs${leftSource === "asm" ? " active" : ""}`}
													style={
														leftSource === "asm" ? ACTIVE_BTN_STYLE : undefined
													}
													onClick={() => setLeftSource("asm")}
												>
													原始汇编
												</button>
											</div>
										</div>
										<pre className="dual-track-code">
											<code>{leftCode || "（未提供）"}</code>
										</pre>
									</div>
									<div className="dual-track-pane">
										<div className="dual-track-pane-header">
											<span className="dual-track-pane-title">整理后的语义代码</span>
										</div>
										<pre className="dual-track-code">
											<code>
												{payload.cleaned_code || "（未提供整理后的语义代码）"}
											</code>
										</pre>
									</div>
								</div>

								{extractedRows.length > 0 ? (
									<div>
										<div
											className="section-header"
											style={{ marginBottom: 4 }}
										>
											<span>提取数据 (extracted_data)</span>
										</div>
										<div className="dual-track-kv-wrap">
											<table className="dual-track-kv-table">
												<thead>
													<tr>
														<th>键</th>
														<th>值</th>
														<th>复制</th>
													</tr>
												</thead>
												<tbody>
													{extractedRows.map((row, idx) => (
														<tr key={`${row.key}-${idx}`}>
															<td>
																<code>{row.key}</code>
															</td>
															<td
																className="dual-track-kv-value"
																style={{ whiteSpace: "pre-wrap" }}
															>
																{row.value || "—"}
															</td>
															<td style={{ whiteSpace: "nowrap" }}>
																<button
																	type="button"
																	className="dual-track-kv-copy"
																	style={{
																		border: "none",
																		background: "transparent",
																		padding: 0,
																	}}
																	onClick={() =>
																		void copyToClipboard(row.value)
																	}
																>
																	复制
																</button>
															</td>
														</tr>
													))}
												</tbody>
											</table>
										</div>
									</div>
								) : null}
							</>
						) : (
							<div className="mono-sm">
								该节点暂无逆向双轨载荷（domain_payload_json 中未发现逆向字段）。
							</div>
						)}

						{payload?.source_ref ||
						payload?.repro_cmd ||
						payload?.http_exchange ||
						payload?.capability_gained ||
						node?.body_md ? (
							<div className="inspector-card" style={{ gap: 8 }}>
								{payload?.source_ref ? (
									<div>
										<div className="mono-sm">source_ref</div>
										<div style={{ wordBreak: "break-all", fontSize: 12 }}>
											{payload?.source_ref || ""}
										</div>
									</div>
								) : null}
								{payload?.capability_gained ? (
									<div>
										<div className="mono-sm">capability_gained</div>
										<div style={{ wordBreak: "break-word", fontSize: 12 }}>
											{payload?.capability_gained || ""}
										</div>
									</div>
								) : null}
								{payload?.repro_cmd ? (
									<div>
										<div className="section-header">
											<span>repro_cmd</span>
											<button
												type="button"
												className="btn-xs"
												onClick={() =>
													void copyToClipboard(payload?.repro_cmd || "")
												}
											>
												复制
											</button>
										</div>
										<pre
											className="dual-track-code"
											style={{ borderRadius: "var(--radius-md)" }}
										>
											<code>{payload?.repro_cmd || ""}</code>
										</pre>
									</div>
								) : null}
								{payload?.http_exchange ? (
									<div>
										<div className="section-header">
											<span>http_exchange</span>
											<button
												type="button"
												className="btn-xs"
												onClick={() =>
													void copyToClipboard(payload?.http_exchange || "")
												}
											>
												复制
											</button>
										</div>
										<pre
											className="dual-track-code"
											style={{ borderRadius: "var(--radius-md)" }}
										>
											<code>{payload?.http_exchange || ""}</code>
										</pre>
									</div>
								) : null}
								{node?.body_md ? (
									<div>
										<div className="section-header">
											<span>节点正文</span>
										</div>
										<div
											className="markdown-body"
											dangerouslySetInnerHTML={{
												__html: renderMarkdownSafe(node.body_md),
											}}
										/>
									</div>
								) : null}
							</div>
						) : null}
					</div>
				) : null}

				{tab === "projection" ? (
					<div className="node-subwin-stream">
						{!sessionData?.projection ? (
							<div className="mono-sm">
								暂无局部投影数据（服务端会为分支节点生成祖先血缘、Hints、能力账本、并行兄弟分支与未测前沿）。
							</div>
						) : (
							<>
								<section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
									<div className="section-header">
										<span>祖先节点血缘链</span>
										<span>{projectionView.ancestors.length}</span>
									</div>
									{projectionView.ancestors.length === 0 ? (
										<div className="mono-sm">无祖先血缘节点。</div>
									) : (
										<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
											{projectionView.ancestors.map((anc, idx) => {
												const ancId = anc.id || "";
												const isSelf = ancId === nodeId;
												return (
													<button
														key={ancId || idx}
														type="button"
														className="node-quick-action"
														style={{
															width: "100%",
															justifyContent: "flex-start",
															textAlign: "left",
															whiteSpace: "normal",
															gap: 6,
														}}
														title={
															ancId
																? `点击打开节点 ${anc.label || ancId}`
																: undefined
														}
														onClick={() => {
															if (!ancId) return;
															if (isSelf) onFocus();
															else openNodeWindow(ancId);
														}}
													>
														<span
															className="mono-sm"
															style={{ color: "var(--accent)" }}
														>
															{idx + 1}.
														</span>
														<span className="badge">
															{NODE_TYPE_LABELS[anc.node_type || ""] ||
																anc.node_type ||
																"node"}
														</span>
														<span style={{ fontWeight: 600 }}>
															{anc.label || ancId || "未命名节点"}
														</span>
														{anc.status ? (
															<span className="mono-sm">
																[{anc.status}]
															</span>
														) : null}
														{anc.human_verdict &&
														anc.human_verdict !== "unreviewed" ? (
															<span className="badge">
																{VERDICT_LABELS[anc.human_verdict]}
															</span>
														) : null}
														{isSelf ? (
															<span className="badge ok">当前</span>
														) : null}
													</button>
												);
											})}
										</div>
									)}
								</section>

								<section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
									<div className="section-header">
										<span>置顶继承的活跃人工 Hints</span>
										<span>{projectionView.activeHints.length}</span>
									</div>
									{projectionView.activeHints.length === 0 ? (
										<div className="mono-sm">当前无继承的活跃人工 Hint。</div>
									) : (
										projectionView.activeHints.map((hint, idx) => {
											const hintNodeId = hint.nodeId || "";
											return (
												<div
													key={hint.id || `${hint.created_at ?? 0}-${idx}`}
													className="node-hint-item"
												>
													<div className="node-hint-item-head">
														<span>
															{hint.author === "planner"
																? "PLANNER"
																: "HUMAN"}
															{hint.nodeLabel
																? ` · ${hint.nodeLabel}`
																: ""}
														</span>
														<span className="node-hint-item-meta">
															{formatDateTime(hint.created_at)}
														</span>
													</div>
													<div style={{ whiteSpace: "pre-wrap" }}>
														{hint.text || ""}
													</div>
													{hintNodeId && hintNodeId !== nodeId ? (
														<div style={{ marginTop: 4 }}>
															<button
																type="button"
																className="btn-xs"
																onClick={() =>
																	openNodeWindow(hintNodeId)
																}
															>
																打开来源节点
															</button>
														</div>
													) : null}
												</div>
											);
										})
									)}
								</section>

								<section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
									<div className="section-header">
										<span>注入的全局能力账本</span>
										<span>{projectionView.capabilities.length}</span>
									</div>
									{projectionView.capabilities.length === 0 ? (
										<div className="mono-sm">无注入的活跃能力条目。</div>
									) : (
										projectionView.capabilities.map((cap, idx) => {
											const sourceId = cap.source_node_id;
											return (
												<div
													key={cap.id || idx}
													className={`ledger-card${cap.pinned ? " pinned" : ""}`}
												>
													<div className="ledger-card-head">
														<div
															style={{
																display: "flex",
																alignItems: "center",
																gap: 5,
																flexWrap: "wrap",
																minWidth: 0,
															}}
														>
															<span className="ledger-kind-tag">
																{cap.kind || "other"}
															</span>
															<span
																className="ledger-card-title"
																style={{ whiteSpace: "normal" }}
															>
																{cap.holder} → {cap.verb} → {cap.object}
															</span>
														</div>
														{sourceId ? (
															<button
																type="button"
																className="btn-xs"
																title="打开能力来源节点"
																onClick={() =>
																	openNodeWindow(sourceId)
																}
															>
																来源
															</button>
														) : null}
													</div>
													{cap.value_summary ? (
														<div
															className="mono-sm"
															style={{
																color: "var(--accent)",
																whiteSpace: "pre-wrap",
															}}
														>
															{cap.value_summary}
														</div>
													) : null}
													{cap.evidence ? (
														<div
															className="ledger-card-meta"
															style={{ whiteSpace: "pre-wrap" }}
														>
															证据：{cap.evidence}
														</div>
													) : null}
												</div>
											);
										})
									)}
								</section>

								<section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
									<div className="section-header">
										<span>正在并行运行的兄弟分支</span>
										<span>{projectionView.siblings.length}</span>
									</div>
									{projectionView.siblings.length === 0 ? (
										<div className="mono-sm">当前无并行运行的兄弟分支。</div>
									) : (
										projectionView.siblings.map((sib, idx) => {
											const branchId = sib.branchNodeId || "";
											const anchorId = sib.anchorNodeId || "";
											return (
												<div
													key={sib.runId || idx}
													className="ledger-card"
												>
													<div className="ledger-card-head">
														<span className="ops-badge-live">
															并行运行中
														</span>
														<span className="ledger-card-meta">
															{sib.role || "subagent"}
															{sib.runId ? ` · ${sib.runId}` : ""}
														</span>
													</div>
													<div style={{ fontSize: 12 }}>
														{sib.taskSummary ||
															sib.task ||
															"（无任务摘要）"}
													</div>
													<div
														style={{
															display: "flex",
															flexWrap: "wrap",
															gap: 4,
														}}
													>
														{branchId ? (
															<button
																type="button"
																className="node-quick-action"
																onClick={() =>
																	openNodeWindow(branchId)
																}
															>
																打开分支节点
															</button>
														) : null}
														{anchorId && anchorId !== nodeId ? (
															<button
																type="button"
																className="node-quick-action"
																onClick={() =>
																	openNodeWindow(anchorId)
																}
															>
																打开锚点节点
															</button>
														) : null}
													</div>
												</div>
											);
										})
									)}
								</section>

								<section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
									<div className="section-header">
										<span>未测覆盖前沿</span>
										<span>{projectionView.frontier.length}</span>
									</div>
									{projectionView.frontier.length === 0 ? (
										<div className="mono-sm">当前无未测覆盖前沿单元。</div>
									) : (
										<div className="frontier-grid">
											{projectionView.frontier.map((cell, idx) => {
												const state = (cell.state || "untested") as FrontierState;
												const linkedId = cell.linked_node_id;
												return (
													<div
														key={cell.id || idx}
														className={`frontier-row state-${state}`}
														data-state={state}
													>
														<span
															className={`frontier-state-pill state-${state}`}
															data-state={state}
														>
															{FRONTIER_STATE_LABELS[state] || state}
														</span>
														<span
															className="frontier-row-main"
															title={`${cell.surface || ""} / ${cell.risk_area || ""}`}
														>
															{cell.surface || "—"} /{" "}
															{cell.risk_area || "—"}
															{cell.vector ? ` [${cell.vector}]` : ""}
															{cell.actor ? ` @${cell.actor}` : ""}
														</span>
														{linkedId ? (
															<button
																type="button"
																className="btn-xs"
																onClick={() =>
																	openNodeWindow(linkedId)
																}
															>
																节点
															</button>
														) : null}
														{cell.notes ? (
															<div
																className="mono-sm"
																style={{
																	flexBasis: "100%",
																	whiteSpace: "normal",
																}}
															>
																{cell.notes}
															</div>
														) : null}
													</div>
												);
											})}
										</div>
									)}
								</section>

								{projectionView.relatedNodes.length > 0 ? (
									<section
										style={{
											display: "flex",
											flexDirection: "column",
											gap: 6,
										}}
									>
										<div className="section-header">
											<span>关联近邻上下文</span>
											<span>{projectionView.relatedNodes.length}</span>
										</div>
										<div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
											{projectionView.relatedNodes.map((item, idx) => {
												const id = item.id || "";
												return (
													<button
														key={id || idx}
														type="button"
														className="node-quick-action"
														title={item.summary || item.label}
														onClick={() => {
															if (id) openNodeWindow(id);
														}}
													>
														<span className="badge">
															{NODE_TYPE_LABELS[item.node_type || ""] ||
																item.node_type ||
																"node"}
														</span>
														<span>
															{truncateText(
																item.label || id || "未命名",
																24,
															)}
														</span>
													</button>
												);
											})}
										</div>
									</section>
								) : null}

								{projectionView.findings.length > 0 ? (
									<section
										style={{
											display: "flex",
											flexDirection: "column",
											gap: 6,
										}}
									>
										<div className="section-header">
											<span>已知发现 / 漏洞</span>
											<span>{projectionView.findings.length}</span>
										</div>
										<div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
											{projectionView.findings.map((item, idx) => {
												const id = item.id || "";
												return (
													<button
														key={id || idx}
														type="button"
														className="node-quick-action"
														title={item.summary || item.label}
														onClick={() => {
															if (id) openNodeWindow(id);
														}}
													>
														<span className="badge danger">
															{NODE_TYPE_LABELS[item.node_type || ""] ||
																item.node_type ||
																"finding"}
														</span>
														<span>
															{truncateText(
																item.label || id || "未命名发现",
																24,
															)}
														</span>
													</button>
												);
											})}
										</div>
									</section>
								) : null}
							</>
						)}
					</div>
				) : null}
			</div>
		</article>
	);
}

export function NodeSubSessionWindow() {
	const openNodeWindows = useWorkbenchStore((s) => s.openNodeWindows);
	const activeNodeWindowId = useWorkbenchStore((s) => s.activeNodeWindowId);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const branchLiveStreams = useWorkbenchStore((s) => s.branchLiveStreams);
	const closeNodeWindow = useWorkbenchStore((s) => s.closeNodeWindow);
	const focusNodeWindow = useWorkbenchStore((s) => s.focusNodeWindow);
	const setOpsGraph = useWorkbenchStore((s) => s.setOpsGraph);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const roleProfiles = useWorkbenchStore((s) => s.roleProfiles);

	const [layout, setLayout] = useState<DockLayout>("stacked");

	const roleOptions = useMemo(() => {
		const profiles: RoleProfileDef[] = roleProfiles ?? [];
		if (profiles.length > 0) {
			return profiles.map((profile) => ({
				id: profile.id,
				label: `${profile.shortLabel || profile.name || profile.id} · ${profile.id}`,
			}));
		}
		return FALLBACK_ROLE_OPTIONS;
	}, [roleProfiles]);

	if (!activeWsId || openNodeWindows.length === 0) return null;

	const activeId =
		activeNodeWindowId && openNodeWindows.includes(activeNodeWindowId)
			? activeNodeWindowId
			: openNodeWindows[openNodeWindows.length - 1] ?? null;
	const visibleIds =
		layout === "side-by-side" ? openNodeWindows : activeId ? [activeId] : [];

	const nodesById = new Map<string, OpsNode>();
	for (const node of opsGraph?.nodes ?? []) {
		nodesById.set(node.id, node);
	}

	return (
		<div
			className={`node-subwin-dock ${layout === "side-by-side" ? "is-side-by-side" : "is-stacked"}`}
			style={layout === "side-by-side" ? { flexDirection: "column" } : undefined}
		>
			<div
				style={{
					pointerEvents: "auto",
					flexShrink: 0,
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 6,
					flexWrap: "wrap",
					padding: "4px 8px",
					borderRadius: "var(--radius-md)",
					border: "1px solid var(--border)",
					background: "color-mix(in srgb, var(--bg-card) 90%, transparent)",
					boxShadow: "0 6px 18px rgba(0, 0, 0, 0.32)",
				}}
			>
				<div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", minWidth: 0 }}>
					<span
						style={{
							fontSize: "var(--fs-hint)",
							fontWeight: 600,
							color: "var(--text-muted)",
						}}
					>
						节点子窗口
					</span>
					{openNodeWindows.map((id) => {
						const gNode = nodesById.get(id);
						const live = Boolean(branchLiveStreams[id]?.isLive);
						return (
							<button
								key={id}
								type="button"
								className="node-quick-action"
								style={id === activeId ? ACTIVE_BTN_STYLE : undefined}
								title={gNode?.label || id}
								onClick={() => focusNodeWindow(id)}
							>
								{live ? <span style={{ color: "#22d3ee" }}>●</span> : null}
								{truncateText(gNode?.label || id, 16)}
							</button>
						);
					})}
				</div>
				<div style={{ display: "flex", alignItems: "center", gap: 4 }}>
					<button
						type="button"
						className={`btn-xs${layout === "stacked" ? " active" : ""}`}
						style={layout === "stacked" ? ACTIVE_BTN_STYLE : undefined}
						title="多标签单窗口聚焦"
						onClick={() => setLayout("stacked")}
					>
						单窗聚焦
					</button>
					<button
						type="button"
						className={`btn-xs${layout === "side-by-side" ? " active" : ""}`}
						style={layout === "side-by-side" ? ACTIVE_BTN_STYLE : undefined}
						title="并排对比查看 2~3 个打开的节点窗口"
						onClick={() => setLayout("side-by-side")}
					>
						并排对比
					</button>
				</div>
			</div>

			<div
				style={{
					display: "flex",
					flexDirection: layout === "side-by-side" ? "row" : "column",
					gap: 10,
					flex: 1,
					minHeight: 0,
					minWidth: 0,
					pointerEvents: "none",
				}}
			>
				{visibleIds.map((id) => (
					<NodeSubWindowPane
						key={id}
						nodeId={id}
						activeWsId={activeWsId}
						isActive={id === activeId}
						liveStream={branchLiveStreams[id]}
						graphNode={nodesById.get(id) ?? null}
						opsGraph={opsGraph}
						roleOptions={roleOptions}
						onFocus={() => focusNodeWindow(id)}
						onClose={() => closeNodeWindow(id)}
						openNodeWindow={openNodeWindow}
						setOpsGraph={setOpsGraph}
						showToast={showToast}
					/>
				))}
			</div>
		</div>
	);
}
