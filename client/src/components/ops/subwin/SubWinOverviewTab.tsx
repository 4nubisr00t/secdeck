import {
	ArrowUpRight,
	Check,
	ChevronDown,
	ChevronRight,
	CircleX,
	Clock,
	Copy,
	FileText,
	Flag,
	GitBranch,
	ListOrdered,
	MapPin,
	Send,
	SkipForward,
	Sparkles,
	Terminal,
} from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../../../api";
import type {
	HumanVerdict,
	NodeDomainPayload,
	NodeHintItem,
	NodeSubSessionMessage,
	OpsGraphSnapshot,
	OpsNode,
	SubagentRun,
} from "../../../types";
import { renderMarkdownSafe } from "../../../utils/markdownSafe";
import { extractSolvingSteps, formatRunDuration } from "./subwinSteps";

interface SubWinOverviewTabProps {
	nodeId: string;
	activeWsId: string;
	node: OpsNode | null;
	payload: NodeDomainPayload | null;
	opsGraph: OpsGraphSnapshot | null;
	runs: SubagentRun[];
	messages: NodeSubSessionMessage[];
	loadingSession: boolean;
	currentVerdict: HumanVerdict;
	isLive: boolean;
	onVerdictUpdated: (verdict: HumanVerdict) => void;
	onOpenNode: (id: string) => void;
	loadSession: (silent: boolean) => Promise<void>;
	refreshOpsGraph: () => Promise<void>;
	showToast: (msg: string) => void;
}

const VERDICT_LABELS: Record<HumanVerdict, string> = {
	confirmed: "已确认",
	refuted: "已证伪",
	waived: "已跳过",
	unreviewed: "待审",
};

const ARTIFACT_RELATIONS = new Set(["captures", "proves", "discovers", "summarizes", "reports"]);

function parseAllHints(raw: string | null | undefined): NodeHintItem[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
			.map((rec) => ({
				id: typeof rec.id === "string" ? rec.id : "",
				text: typeof rec.text === "string" ? rec.text : "",
				author: (rec.author === "planner" ? "planner" : "human") as "human" | "planner",
				created_at: typeof rec.created_at === "number" ? rec.created_at : 0,
				active: rec.active === true,
			}))
			.filter((h) => Boolean(h.text))
			.sort((a, b) => a.created_at - b.created_at);
	} catch {
		return [];
	}
}

function formatDateTime(ts: number | undefined): string {
	if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
	const d = new Date(ts);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SubWinOverviewTab({
	nodeId, activeWsId, node, payload, opsGraph, runs, messages, loadingSession,
	currentVerdict, isLive, onVerdictUpdated, onOpenNode, loadSession, refreshOpsGraph, showToast,
}: SubWinOverviewTabProps) {
	const [verdictBusy, setVerdictBusy] = useState(false);
	const [copiedMd, setCopiedMd] = useState(false);
	const [hintText, setHintText] = useState("");
	const [steerIfRunning, setSteerIfRunning] = useState(true);
	const [hintBusy, setHintBusy] = useState(false);
	const [togglingHintId, setTogglingHintId] = useState<string | null>(null);
	const [deepDiveBusy, setDeepDiveBusy] = useState(false);
	const [expandedSteps, setExpandedSteps] = useState<Set<number>>(() => new Set());
	const [hintsOpen, setHintsOpen] = useState(false);

	const allHints = useMemo(() => parseAllHints(node?.human_hints_json), [node?.human_hints_json]);
	const latestRun = runs[0] ?? null;
	const steps = useMemo(() => extractSolvingSteps(messages), [messages]);
	const duration = useMemo(
		() => (latestRun ? formatRunDuration(latestRun.started_at, latestRun.ended_at) : ""),
		[latestRun],
	);

	// Prefer full node.body_md; transparently fall back to the untruncated subagent settlement report.
	const bodyMd = useMemo(() => {
		const nodeBody = node?.body_md?.trim() || "";
		if (nodeBody) return nodeBody;
		const runSummary = latestRun?.summary?.trim() || "";
		if (runSummary) return runSummary;
		return "";
	}, [node?.body_md, latestRun?.summary]);
	const summary = node?.summary?.trim() || "";
	const showSummarySeparately = Boolean(summary && !bodyMd);

	const producedArtifacts = useMemo(() => {
		if (!node || !opsGraph || node.node_type !== "agent") return [];
		const targetIds = new Set<string>();
		for (const edge of opsGraph.edges) {
			if (edge.source_id === node.id && ARTIFACT_RELATIONS.has(edge.relation)) targetIds.add(edge.target_id);
		}
		const runId = node.subagent_run_id || latestRun?.id || "";
		return opsGraph.nodes.filter((cand) => {
			if (cand.id === node.id || cand.node_type === "agent" || cand.node_type === "scope") return false;
			if (targetIds.has(cand.id)) return true;
			return Boolean(runId && cand.subagent_run_id === runId && ["finding", "report"].includes(cand.node_type));
		});
	}, [node, opsGraph, latestRun?.id]);

	const originalName = typeof payload?.original_name === "string" ? payload.original_name.trim() : "";
	const address = typeof payload?.address === "string" ? payload.address.trim() : "";
	const reproCmd = typeof payload?.repro_cmd === "string" ? payload.repro_cmd.trim() : "";
	const sourceRef = typeof payload?.source_ref === "string" ? payload.source_ref.trim() : "";
	const capabilityGained = typeof payload?.capability_gained === "string" ? payload.capability_gained.trim() : "";

	function toggleStep(idx: number) {
		setExpandedSteps((prev) => {
			const next = new Set(prev);
			if (next.has(idx)) next.delete(idx);
			else next.add(idx);
			return next;
		});
	}

	function toggleAllSteps() {
		setExpandedSteps((prev) =>
			prev.size === steps.length ? new Set() : new Set(steps.map((s) => s.index)),
		);
	}

	async function handleQuickVerdict(verdict: HumanVerdict) {
		if (verdictBusy) return;
		const nextVerdict: HumanVerdict = currentVerdict === verdict ? "unreviewed" : verdict;
		setVerdictBusy(true);
		try {
			const res = await api.setOpsNodeVerdict(activeWsId, nodeId, nextVerdict);
			onVerdictUpdated(nextVerdict);
			await refreshOpsGraph();
			const steerSuffix =
				res.steeredTarget === "subagent" ? "（已通知子代理）" : res.steeredTarget === "main_session" ? "（已 Steer 主会话）" : "";
			showToast(`裁决已更新：${VERDICT_LABELS[nextVerdict]}${steerSuffix}`);
		} catch (err) {
			showToast(`更新裁决失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setVerdictBusy(false);
		}
	}

	async function handleAddHint() {
		const text = hintText.trim();
		if (!text || hintBusy) return;
		setHintBusy(true);
		try {
			const res = await api.addOpsNodeHint(activeWsId, nodeId, { text, steerIfRunning });
			setHintText("");
			await refreshOpsGraph();
			await loadSession(true);
			const targetMsg =
				res.steeredTarget === "leader"
					? "Hint 已路由并 Steer 所属 Leader"
					: res.steeredTarget === "subagent"
						? "Hint 已写入并 Steer 子代理"
						: res.steeredTarget === "main_session"
							? "Hint 已写入并 Steer 主会话"
							: "Hint 已写入共享黑板";
			showToast(targetMsg);
		} catch (err) {
			showToast(`写入 Hint 失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setHintBusy(false);
		}
	}

	async function handleToggleHint(hint: NodeHintItem) {
		if (!hint.id || togglingHintId) return;
		setTogglingHintId(hint.id);
		try {
			await api.setOpsNodeHintActive(activeWsId, nodeId, hint.id, !hint.active);
			await refreshOpsGraph();
			await loadSession(true);
			showToast(hint.active ? "已归档 Hint" : "已重新激活 Hint");
		} catch (err) {
			showToast(`切换 Hint 失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setTogglingHintId(null);
		}
	}

	async function handleRequestLeaderDeepDive() {
		if (deepDiveBusy) return;
		setDeepDiveBusy(true);
		try {
			const res = await api.requestOpsNodeDeepDive(activeWsId, nodeId, { reason: hintText.trim() || undefined });
			if (hintText.trim()) setHintText("");
			await refreshOpsGraph();
			await loadSession(true);
			showToast(res.steeredTarget === "leader" ? "已通知所属 Leader 拆分支深挖" : "已提交深挖指令至指挥链");
		} catch (err) {
			showToast(`提交深挖失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setDeepDiveBusy(false);
		}
	}

	async function handleCopyMarkdown() {
		const content = [`# ${node?.label || nodeId}`, bodyMd || summary].filter(Boolean).join("\n\n");
		try {
			await navigator.clipboard.writeText(content);
			setCopiedMd(true);
			setTimeout(() => setCopiedMd(false), 1600);
			showToast("已复制 Markdown");
		} catch {
			showToast("复制失败");
		}
	}

	if (!node) {
		return <div className="node-overview-scroll"><div className="mono-sm">加载节点详情中…</div></div>;
	}

	return (
		<div className="node-overview-root">
			<div className="node-overview-scroll">
				{/* 1. Compact Telemetry Strip (no redundant hero title — pane header already shows it) */}
				<div className="subwin-meta-strip">
					{originalName && <span className="subwin-meta-chip">{originalName}</span>}
					{address && (
						<span className="subwin-meta-chip">
							<MapPin size={10} strokeWidth={1.8} aria-hidden="true" />
							{address}
						</span>
					)}
					{steps.length > 0 && (
						<span className="subwin-meta-chip is-accent">
							<ListOrdered size={10} strokeWidth={1.9} aria-hidden="true" />
							{`${steps.length} 步操作`}
						</span>
					)}
					{duration && (
						<span className="subwin-meta-chip">
							<Clock size={10} strokeWidth={1.8} aria-hidden="true" />
							{duration}
						</span>
					)}
					{node.severity && <span className="subwin-meta-chip is-carmine">{node.severity.toUpperCase()}</span>}
					{node.updated_at ? <span className="subwin-meta-time">{formatDateTime(node.updated_at)}</span> : null}
				</div>

				{/* 2. Full Settlement Report / Conclusion Card */}
				<section className="subwin-card subwin-card-gold">
					<div className="subwin-card-head">
						<span className="subwin-card-title">
							<Sparkles size={12} strokeWidth={1.85} aria-hidden="true" />
							<span>{latestRun ? "结案结论与解法" : "节点结论记录"}</span>
						</span>
						{(bodyMd || summary) && (
							<button type="button" className="subwin-mini-btn" onClick={() => void handleCopyMarkdown()}>
								{copiedMd ? <Check size={11} strokeWidth={2} /> : <Copy size={11} strokeWidth={1.8} />}
								<span>{copiedMd ? "已复制" : "复制 MD"}</span>
							</button>
						)}
					</div>
					{showSummarySeparately && <div className="subwin-summary-lead">{summary}</div>}
					{bodyMd ? (
						<div
							className="markdown-body subwin-md-body"
							dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(bodyMd) }}
						/>
					) : !summary ? (
						<div className="subwin-empty-line">暂无结案正文或摘要。</div>
					) : null}
				</section>

				{/* 3. Produced Findings / Artifacts (when inspecting an Agent node) */}
				{producedArtifacts.length > 0 && (
					<section className="subwin-card">
						<div className="subwin-card-head">
							<span className="subwin-card-title">
								<Flag size={12} strokeWidth={1.85} aria-hidden="true" />
								<span>产出证据与结果</span>
							</span>
							<span className="subwin-count-pill">{producedArtifacts.length}</span>
						</div>
						<div className="subwin-artifact-list">
							{producedArtifacts.map((art) => {
								const isFlag = (art.subtype || "").toLowerCase() === "flag";
								return (
									<button
										key={art.id}
										type="button"
										className={`subwin-artifact-item${isFlag ? " is-flag" : ""}`}
										onClick={() => onOpenNode(art.id)}
									>
										<div className="subwin-artifact-main">
											<span className="subwin-artifact-label">{art.label}</span>
											{art.summary && <span className="subwin-artifact-desc">{art.summary}</span>}
										</div>
										<ArrowUpRight size={13} strokeWidth={1.8} className="subwin-artifact-arrow" aria-hidden="true" />
									</button>
								);
							})}
						</div>
					</section>
				)}

				{/* 4. Deterministic Step-by-Step Solving Timeline */}
				{(steps.length > 0 || loadingSession) && (
					<section className="subwin-card">
						<div className="subwin-card-head">
							<span className="subwin-card-title">
								<ListOrdered size={12} strokeWidth={1.85} aria-hidden="true" />
								<span>解题步骤拆解</span>
							</span>
							{steps.length > 0 && (
								<button type="button" className="subwin-mini-btn" onClick={toggleAllSteps}>
									{expandedSteps.size === steps.length ? "全部收起" : `展开全部 (${steps.length})`}
								</button>
							)}
						</div>
						{steps.length === 0 ? (
							<div className="subwin-empty-line">正在读取执行轨迹…</div>
						) : (
							<ol className="subwin-timeline" data-testid="subwin-solving-timeline">
								{steps.map((step) => {
									const isOpen = expandedSteps.has(step.index);
									return (
										<li key={step.index} className={`subwin-step is-${step.kind}${isOpen ? " is-open" : ""}`}>
											<button
												type="button"
												className="subwin-step-row"
												aria-expanded={isOpen}
												onClick={() => toggleStep(step.index)}
											>
												<span className="subwin-step-dot" aria-hidden="true" />
												<span className="subwin-step-idx">{String(step.index).padStart(2, "0")}</span>
												<span className="subwin-step-tool">{step.toolName}</span>
												<span className="subwin-step-text" title={step.summary}>{step.summary}</span>
												{isOpen ? (
													<ChevronDown size={12} strokeWidth={1.8} className="subwin-step-chev" aria-hidden="true" />
												) : (
													<ChevronRight size={12} strokeWidth={1.8} className="subwin-step-chev" aria-hidden="true" />
												)}
											</button>
											{isOpen && (
												<div className="subwin-step-detail">
													<pre className="subwin-code-block">{step.argsText}</pre>
													{step.resultSnippet && (
														<pre className={`subwin-code-block is-result${step.isError ? " is-err" : ""}`}>
															{step.resultSnippet}
														</pre>
													)}
												</div>
											)}
										</li>
									);
								})}
							</ol>
						)}
					</section>
				)}

				{/* 5. Technical Evidence (Finding / Asset / Repro) */}
				{(reproCmd || sourceRef || capabilityGained) && (
					<section className="subwin-card">
						<div className="subwin-card-head">
							<span className="subwin-card-title">
								<Terminal size={12} strokeWidth={1.85} aria-hidden="true" />
								<span>附带技术证据</span>
							</span>
						</div>
						{capabilityGained && (
							<div className="subwin-kv">
								<span className="subwin-kv-k">获得能力</span>
								<span>{capabilityGained}</span>
							</div>
						)}
						{sourceRef && (
							<div className="subwin-kv">
								<span className="subwin-kv-k">源码/位置</span>
								<code className="subwin-kv-code">{sourceRef}</code>
							</div>
						)}
						{reproCmd && <pre className="subwin-code-block">{reproCmd}</pre>}
					</section>
				)}

				{/* 6. Historical Hints (shown only when present, collapsible) */}
				{allHints.length > 0 && (
					<section className="subwin-card">
						<button
							type="button"
							className="subwin-card-head subwin-collapse-trigger"
							aria-expanded={hintsOpen}
							onClick={() => setHintsOpen((v) => !v)}
						>
							<span className="subwin-card-title">
								<FileText size={12} strokeWidth={1.85} aria-hidden="true" />
								<span>历史纠偏 Hints</span>
							</span>
							<span className="subwin-count-pill">{allHints.length}</span>
						</button>
						{hintsOpen && (
							<div className="subwin-hint-list">
								{allHints.map((hint, idx) => (
									<div key={hint.id || `${hint.created_at}-${idx}`} className={`subwin-hint-item${hint.active ? "" : " is-archived"}`}>
										<div className="subwin-hint-meta">
											<span>{hint.author === "planner" ? "AI 规划" : "人工"}{hint.created_at ? ` · ${formatDateTime(hint.created_at)}` : ""}</span>
											{hint.id && (
												<button
													type="button"
													className="subwin-mini-btn"
													disabled={togglingHintId === hint.id}
													onClick={() => void handleToggleHint(hint)}
												>
													{hint.active ? "已处理" : "激活"}
												</button>
											)}
										</div>
										<div>{hint.text}</div>
									</div>
								))}
							</div>
						)}
					</section>
				)}
			</div>

			{/* Restrained Sticky Intervention Dock */}
			<footer className="subwin-dock">
				<div className="subwin-verdict-seg" role="group" aria-label="人工裁决">
					<button
						type="button"
						className={`subwin-verdict-btn is-confirmed${currentVerdict === "confirmed" ? " active" : ""}`}
						disabled={verdictBusy}
						onClick={() => void handleQuickVerdict("confirmed")}
					>
						<Check size={12} strokeWidth={2.1} aria-hidden="true" />
						<span>确认</span>
					</button>
					<button
						type="button"
						className={`subwin-verdict-btn is-refuted${currentVerdict === "refuted" ? " active" : ""}`}
						disabled={verdictBusy}
						onClick={() => void handleQuickVerdict("refuted")}
					>
						<CircleX size={12} strokeWidth={1.9} aria-hidden="true" />
						<span>证伪</span>
					</button>
					<button
						type="button"
						className={`subwin-verdict-btn is-waived${currentVerdict === "waived" ? " active" : ""}`}
						disabled={verdictBusy}
						onClick={() => void handleQuickVerdict("waived")}
					>
						<SkipForward size={12} strokeWidth={1.9} aria-hidden="true" />
						<span>跳过</span>
					</button>
				</div>

				<div className="subwin-hint-composer">
					<textarea
						className="subwin-hint-input"
						rows={1}
						value={hintText}
						onChange={(e) => setHintText(e.target.value)}
						placeholder="留 Hint / 纠偏（Ctrl+Enter 发送）…"
						onKeyDown={(e) => {
							if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
								e.preventDefault();
								void handleAddHint();
							}
						}}
					/>
					<div className="subwin-dock-actions">
						<label className="subwin-steer-toggle" title="节点运行中时立即 Steer">
							<input type="checkbox" checked={steerIfRunning} onChange={(e) => setSteerIfRunning(e.target.checked)} />
							<span>即时 Steer</span>
						</label>
						<button
							type="button"
							className="subwin-mini-btn"
							disabled={deepDiveBusy}
							title="沿指挥链通知所属 Leader 拆分支深挖"
							onClick={() => void handleRequestLeaderDeepDive()}
						>
							<GitBranch size={11} strokeWidth={1.85} aria-hidden="true" />
							<span>{deepDiveBusy ? "路由中" : "深挖"}</span>
						</button>
						<button
							type="button"
							className={`subwin-send-btn${isLive ? " is-live" : ""}`}
							disabled={hintBusy || !hintText.trim()}
							onClick={() => void handleAddHint()}
						>
							<Send size={11} strokeWidth={1.9} aria-hidden="true" />
							<span>{hintBusy ? "发送中" : "发送"}</span>
						</button>
					</div>
				</div>
			</footer>
		</div>
	);
}
