import {
	BookMarked,
	Braces,
	Check,
	CircleX,
	Copy,
	FileText,
	GitBranch,
	MapPin,
	MessageSquare,
	SkipForward,
	Terminal,
} from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../../../api";
import type {
	DistilledExperienceDraft,
	HumanVerdict,
	NodeDomainPayload,
	NodeHintItem,
	OpsNode,
} from "../../../types";
import { renderMarkdownSafe } from "../../../utils/markdownSafe";

interface SubWinOverviewTabProps {
	nodeId: string;
	activeWsId: string;
	node: OpsNode | null;
	payload: NodeDomainPayload | null;
	currentVerdict: HumanVerdict;
	isLive: boolean;
	onVerdictUpdated: (verdict: HumanVerdict) => void;
	onJumpTab: (tab: "overview" | "dual" | "session") => void;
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
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	const hh = String(d.getHours()).padStart(2, "0");
	const mi = String(d.getMinutes()).padStart(2, "0");
	return `${mm}-${dd} ${hh}:${mi}`;
}

export function SubWinOverviewTab({
	nodeId,
	activeWsId,
	node,
	payload,
	currentVerdict,
	isLive,
	onVerdictUpdated,
	onJumpTab,
	loadSession,
	refreshOpsGraph,
	showToast,
}: SubWinOverviewTabProps) {
	const [verdictBusy, setVerdictBusy] = useState(false);
	const [copiedMd, setCopiedMd] = useState(false);
	const [hintText, setHintText] = useState("");
	const [steerIfRunning, setSteerIfRunning] = useState(true);
	const [hintBusy, setHintBusy] = useState(false);
	const [togglingHintId, setTogglingHintId] = useState<string | null>(null);
	const [deepDiveBusy, setDeepDiveBusy] = useState(false);
	const [distillBusy, setDistillBusy] = useState(false);
	const [distillSaveBusy, setDistillSaveBusy] = useState(false);
	const [distillDraft, setDistillDraft] = useState<DistilledExperienceDraft | null>(null);
	const [distillSlug, setDistillSlug] = useState("");
	const [distillTargetKind, setDistillTargetKind] = useState<"skill" | "kb">("skill");
	const [distillDomain, setDistillDomain] = useState("general");
	const [distillMarkdown, setDistillMarkdown] = useState("");

	const allHints = useMemo(() => parseAllHints(node?.human_hints_json), [node?.human_hints_json]);
	const bodyMd = node?.body_md?.trim() || "";
	const summary = node?.summary?.trim() || "";

	const semanticName = typeof payload?.semantic_name === "string" ? payload.semantic_name.trim() : "";
	const originalName = typeof payload?.original_name === "string" ? payload.original_name.trim() : "";
	const address = typeof payload?.address === "string" ? payload.address.trim() : "";
	const reproCmd = typeof payload?.repro_cmd === "string" ? payload.repro_cmd.trim() : "";
	const sourceRef = typeof payload?.source_ref === "string" ? payload.source_ref.trim() : "";
	const capabilityGained =
		typeof payload?.capability_gained === "string" ? payload.capability_gained.trim() : "";
	const hasDualCode = Boolean(
		(typeof payload?.raw_pseudocode === "string" && payload.raw_pseudocode.trim()) ||
			(typeof payload?.cleaned_code === "string" && payload.cleaned_code.trim()) ||
			(typeof payload?.raw_asm === "string" && payload.raw_asm.trim()),
	);

	async function handleQuickVerdict(verdict: HumanVerdict) {
		if (verdictBusy) return;
		const nextVerdict: HumanVerdict = currentVerdict === verdict ? "unreviewed" : verdict;
		setVerdictBusy(true);
		try {
			const res = await api.setOpsNodeVerdict(activeWsId, nodeId, nextVerdict);
			onVerdictUpdated(nextVerdict);
			await refreshOpsGraph();
			const steerSuffix =
				res.steeredTarget === "subagent"
					? "（已即时通知子代理）"
					: res.steeredTarget === "main_session"
						? "（已即时 Steer 主会话）"
						: "";
			showToast(`节点裁决已更新：${VERDICT_LABELS[nextVerdict]}${steerSuffix}`);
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
			if (res.steeredTarget === "leader") {
				showToast("Hint 已沿指挥链路由并立即 Steer 所属 Leader");
			} else if (res.steeredTarget === "subagent") {
				showToast("Hint 已写入并立即 Steer 节点子代理");
			} else if (res.steeredTarget === "main_session") {
				showToast("Hint 已写入并立即 Steer 运行中的主会话");
			} else {
				showToast("Hint 已写入共享黑板（将在 Leader/Worker 下一轮生效）");
			}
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
			showToast(hint.active ? "已归档该 Hint" : "已重新激活该 Hint");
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
			const res = await api.requestOpsNodeDeepDive(activeWsId, nodeId, {
				reason: hintText.trim() || undefined,
			});
			if (hintText.trim()) setHintText("");
			await refreshOpsGraph();
			await loadSession(true);
			const revSuffix = res.chainRoute?.boardRev ? ` (Board rev=${res.chainRoute.boardRev})` : "";
			if (res.steeredTarget === "leader") {
				showToast(`已沿指挥链通知所属 Leader 拆分支深挖${revSuffix}`);
			} else if (res.steeredTarget === "main_session") {
				showToast(`已通知主控 Planner 评估拆分支深挖${revSuffix}`);
			} else {
				showToast(`已写入指挥链深挖指令，将在下一轮生效${revSuffix}`);
			}
		} catch (err) {
			showToast(`提交指挥链深挖失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setDeepDiveBusy(false);
		}
	}

	async function handleOpenDistill() {
		if (distillBusy) return;
		setDistillBusy(true);
		try {
			const res = await api.distillOpsNode(activeWsId, nodeId);
			setDistillDraft(res.draft);
			setDistillSlug(res.draft.suggestedSlug);
			setDistillTargetKind(res.draft.targetKind);
			setDistillDomain(res.draft.domain);
			setDistillMarkdown(res.draft.markdown);
		} catch (err) {
			showToast(`生成经验卡草稿失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setDistillBusy(false);
		}
	}

	async function handleSaveDistill() {
		if (distillSaveBusy || !distillSlug.trim() || !distillMarkdown.trim()) return;
		setDistillSaveBusy(true);
		try {
			const res = await api.saveDistilledExperience(activeWsId, {
				slug: distillSlug.trim(),
				targetKind: distillTargetKind,
				domain: distillDomain.trim() || "general",
				markdown: distillMarkdown,
			});
			setDistillDraft(null);
			showToast(`经验卡已入库 (${res.targetKind.toUpperCase()}): ${res.slug}.md，已刷新索引`);
		} catch (err) {
			showToast(`经验卡入库失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setDistillSaveBusy(false);
		}
	}

	async function handleCopyMarkdown() {
		const content = [
			`# ${node?.label || nodeId}`,
			summary ? `\n> ${summary}` : "",
			bodyMd ? `\n${bodyMd}` : "",
		]
			.filter(Boolean)
			.join("\n");
		try {
			await navigator.clipboard.writeText(content);
			setCopiedMd(true);
			setTimeout(() => setCopiedMd(false), 1600);
			showToast("已复制节点 Markdown 详情");
		} catch {
			showToast("复制失败");
		}
	}

	if (!node) {
		return <div className="node-overview-scroll"><div className="mono-sm">加载节点详情中…</div></div>;
	}

	return (
		<div className="node-overview-scroll">
			{/* 1. Structured Meta Header */}
			<section className="node-overview-hero">
				<div className="node-overview-heading">{semanticName || node.label}</div>
				{semanticName && node.label && semanticName !== node.label ? (
					<div className="node-overview-sublabel">{node.label}</div>
				) : null}
				<div className="node-overview-meta-row">
					{originalName ? (
						<span className="ops-badge-re-addr" title="原始符号名">
							{originalName}
						</span>
					) : null}
					{address ? (
						<span className="ops-badge-re-addr" title="地址/偏移">
							<MapPin size={10} strokeWidth={1.8} aria-hidden="true" />
							<span>{address}</span>
						</span>
					) : null}
					{node.severity ? <span className="badge">{node.severity.toUpperCase()}</span> : null}
					{node.priority ? <span className="badge">{node.priority}</span> : null}
					{node.updated_at ? (
						<span className="mono-sm" style={{ marginLeft: "auto" }}>
							更新 {formatDateTime(node.updated_at)}
						</span>
					) : null}
				</div>
			</section>

			{/* 2. Summary Callout */}
			{summary ? (
				<section className="node-overview-summary-box">
					<div className="node-overview-section-label">核心摘要</div>
					<div className="node-overview-summary-text">{summary}</div>
				</section>
			) : null}

			{/* 3. Full Markdown Body */}
			<section className="node-overview-md-card">
				<div className="node-overview-section-head">
					<span className="node-overview-section-label" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
						<FileText size={12} strokeWidth={1.8} aria-hidden="true" />
						<span>详细分析记录 (Markdown)</span>
					</span>
					<div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
						<button
							type="button"
							className="btn-xs"
							disabled={distillBusy}
							title="将本节点与关联原语/死胡同提炼为可复用的本地 Skill 或 KB 经验卡"
							onClick={() => void handleOpenDistill()}
						>
							<BookMarked size={11} strokeWidth={1.8} aria-hidden="true" />
							<span>{distillBusy ? "提炼中…" : "沉淀经验卡"}</span>
						</button>
						{(bodyMd || summary) ? (
							<button type="button" className="btn-xs" onClick={() => void handleCopyMarkdown()}>
								{copiedMd ? <Check size={11} strokeWidth={2} aria-hidden="true" /> : <Copy size={11} strokeWidth={1.8} aria-hidden="true" />}
								<span>{copiedMd ? "已复制" : "复制 MD"}</span>
							</button>
						) : null}
					</div>
				</div>
				{distillDraft ? (
					<div className="node-distill-box">
						<div className="node-distill-head">
							<span className="mono-sm" style={{ color: "var(--accent)", fontWeight: 600 }}>
								经验蒸馏草稿（人工审校后入库）
							</span>
							<div style={{ display: "inline-flex", gap: 6 }}>
								<button
									type="button"
									className="btn-xs"
									onClick={() => setDistillDraft(null)}
								>
									取消
								</button>
								<button
									type="button"
									className="btn-xs primary"
									disabled={distillSaveBusy || !distillSlug.trim() || !distillMarkdown.trim()}
									onClick={() => void handleSaveDistill()}
								>
									{distillSaveBusy ? "入库中…" : "确认入库"}
								</button>
							</div>
						</div>
						<div className="node-distill-meta">
							<select
								className="node-distill-select"
								value={distillTargetKind}
								onChange={(e) => setDistillTargetKind(e.target.value === "kb" ? "kb" : "skill")}
							>
								<option value="skill">沉淀为 Skill 技能卡</option>
								<option value="kb">沉淀为 KB 静态知识库</option>
							</select>
							<input
								type="text"
								className="node-distill-input"
								value={distillDomain}
								onChange={(e) => setDistillDomain(e.target.value)}
								placeholder="领域 (reverse/pwn/web)"
								style={{ width: 108 }}
							/>
							<input
								type="text"
								className="node-distill-input"
								value={distillSlug}
								onChange={(e) => setDistillSlug(e.target.value)}
								placeholder="文件名 slug"
								style={{ flex: 1, minWidth: 120 }}
							/>
						</div>
						<textarea
							className="node-distill-textarea"
							rows={8}
							value={distillMarkdown}
							onChange={(e) => setDistillMarkdown(e.target.value)}
						/>
					</div>
				) : null}
				{bodyMd ? (
					<div
						className="markdown-body node-overview-md-body"
						dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(bodyMd) }}
					/>
				) : (
					<div className="mono-sm" style={{ padding: "6px 0" }}>
						该节点暂无详细 Markdown 正文（仅记录了上方摘要）。
					</div>
				)}
			</section>

			{/* 4. Quick Technical Evidence & Dual-track Shortcut */}
			{(hasDualCode || reproCmd || sourceRef || capabilityGained) ? (
				<section className="node-overview-evidence-card">
					<div className="node-overview-section-head">
						<span className="node-overview-section-label" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
							<Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
							<span>附带技术证据</span>
						</span>
						{hasDualCode ? (
							<button type="button" className="btn-xs" onClick={() => onJumpTab("dual")}>
								<Braces size={11} strokeWidth={1.8} aria-hidden="true" />
								<span>双轨代码对照 →</span>
							</button>
						) : null}
					</div>
					{capabilityGained ? (
						<div className="node-overview-kv">
							<span className="mono-sm">获得能力</span>
							<span>{capabilityGained}</span>
						</div>
					) : null}
					{sourceRef ? (
						<div className="node-overview-kv">
							<span className="mono-sm">源码/位置</span>
							<code style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-word" }}>
								{sourceRef}
							</code>
						</div>
					) : null}
					{reproCmd ? (
						<pre className="node-overview-repro">{reproCmd}</pre>
					) : null}
				</section>
			) : null}

			{/* 5. Integrated Verdict + Inline Hints & Live Steer */}
			<section className="node-overview-actions">
				<div className="node-overview-section-head" style={{ marginBottom: 2 }}>
					<span className="node-overview-section-label">指挥链裁决与 Hint 纠偏</span>
					<div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
						<button
							type="button"
							className="btn-xs primary"
							disabled={deepDiveBusy}
							title="沿 Planner -> 所属 Leader 指挥链请求拆分子分支或升格统筹（不绕过 Leader 直接乱派子代理）"
							onClick={() => void handleRequestLeaderDeepDive()}
						>
							<GitBranch size={11} strokeWidth={1.8} aria-hidden="true" />
							<span>{deepDiveBusy ? "路由中…" : "请 Leader 拆分支深挖"}</span>
						</button>
						<button type="button" className="btn-xs" onClick={() => onJumpTab("session")}>
							<MessageSquare size={11} strokeWidth={1.8} aria-hidden="true" />
							<span>分支日志</span>
						</button>
					</div>
				</div>

				<div className="node-overview-verdict-row">
					<button
						type="button"
						className={`node-verdict-btn confirmed${currentVerdict === "confirmed" ? " active" : ""}`}
						disabled={verdictBusy}
						onClick={() => void handleQuickVerdict("confirmed")}
					>
						<Check size={12} strokeWidth={2} aria-hidden="true" />
						<span>确认</span>
					</button>
					<button
						type="button"
						className={`node-verdict-btn refuted${currentVerdict === "refuted" ? " active" : ""}`}
						disabled={verdictBusy}
						onClick={() => void handleQuickVerdict("refuted")}
					>
						<CircleX size={12} strokeWidth={1.9} aria-hidden="true" />
						<span>证伪</span>
					</button>
					<button
						type="button"
						className={`node-verdict-btn waived${currentVerdict === "waived" ? " active" : ""}`}
						disabled={verdictBusy}
						onClick={() => void handleQuickVerdict("waived")}
					>
						<SkipForward size={12} strokeWidth={1.9} aria-hidden="true" />
						<span>跳过</span>
					</button>
				</div>

				{allHints.length > 0 && (
					<div className="node-overview-hints-box">
						<div className="node-overview-hints-list">
							{allHints.map((hint, idx) => (
								<div
									key={hint.id || `${hint.created_at}-${idx}`}
									className="node-overview-hint-line"
									style={hint.active ? undefined : { opacity: 0.5, borderLeftColor: "var(--text-muted)" }}
								>
									<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 2 }}>
										<span className="mono-sm" style={{ color: "var(--text-muted)" }}>
											{hint.author === "planner" ? "AI 规划" : "人工 Hint"}
											{hint.active ? "" : " · 已归档"}
											{hint.created_at ? ` · ${formatDateTime(hint.created_at)}` : ""}
										</span>
										{hint.id && (
											<button
												type="button"
												className="btn-xs"
												style={{ height: 19, padding: "0 6px", fontSize: 10 }}
												disabled={togglingHintId === hint.id}
												onClick={() => void handleToggleHint(hint)}
											>
												{hint.active ? "已处理" : "重新激活"}
											</button>
										)}
									</div>
									<div>{hint.text}</div>
								</div>
							))}
						</div>
					</div>
				)}

				<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
					<textarea
						className="node-composer-input"
						rows={2}
						value={hintText}
						onChange={(e) => setHintText(e.target.value)}
						placeholder="输入节点 Hint / 纠偏提醒（运行中即时 Steer 主会话或子代理）…"
						onKeyDown={(e) => {
							if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
								e.preventDefault();
								void handleAddHint();
							}
						}}
					/>
					<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
						<label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--text-muted)", cursor: "pointer" }}>
							<input
								type="checkbox"
								checked={steerIfRunning}
								onChange={(e) => setSteerIfRunning(e.target.checked)}
							/>
							运行中立即 Steer
						</label>
						<button
							type="button"
							className={isLive ? "node-composer-steer" : "node-composer-send"}
							style={{ height: 26, fontSize: 11.5 }}
							disabled={hintBusy || !hintText.trim()}
							onClick={() => void handleAddHint()}
						>
							{hintBusy ? "写入中…" : "发送 Hint"}
						</button>
					</div>
				</div>
			</section>
		</div>
	);
}
