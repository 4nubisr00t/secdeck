import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	ArrowLeft,
	Brain,
	CheckCircle2,
	Compass,
	Cpu,
	Crosshair,
	Download,
	GitBranch,
	Loader2,
	RefreshCw,
	Send,
	ShieldCheck,
	Square,
	Terminal,
	Wrench,
	XCircle,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { SubagentRun, SubagentRunTranscript, SubagentTranscriptMessage } from "../../types";
import { renderMarkdownSafe } from "../../utils/markdownSafe";

interface SubagentWindowViewProps {
	runId: string;
}

const ROLE_META: Record<string, { label: string; color: string; Icon: typeof Cpu }> = {
	explore: { label: "探索", color: "#22d3ee", Icon: Compass },
	worker: { label: "深挖", color: "#fb923c", Icon: Crosshair },
	verify: { label: "复核", color: "#2dd4bf", Icon: ShieldCheck },
	general: { label: "编排", color: "#a78bfa", Icon: Cpu },
};

function resolveRoleMeta(role: string) {
	const r = (role || "").toLowerCase();
	if (r.includes("explore") || r.includes("recon") || r.includes("whitebox")) return ROLE_META.explore;
	if (r.includes("verify") || r.includes("verifier") || r.includes("critic")) return ROLE_META.verify;
	if (r.includes("worker") || r.includes("pwn") || r.includes("re") || r.includes("web")) return ROLE_META.worker;
	return { ...ROLE_META.general, label: role || "子代理" };
}

function formatDurationMs(startedAt?: number, endedAt?: number | null): string {
	if (!startedAt || !Number.isFinite(startedAt)) return "";
	const end = endedAt && Number.isFinite(endedAt) ? endedAt : Date.now();
	const secs = Math.max(0, Math.round((end - startedAt) / 1000));
	if (secs < 60) return `${secs}s`;
	return `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

function formatClock(ts: number | string | null | undefined): string {
	if (ts === null || ts === undefined) return "";
	const d = typeof ts === "number" ? new Date(ts) : new Date(ts);
	if (Number.isNaN(d.getTime())) return "";
	return [d.getHours(), d.getMinutes(), d.getSeconds()]
		.map((n) => String(n).padStart(2, "0"))
		.join(":");
}

function statusLabel(status: SubagentRun["status"]): string {
	if (status === "running") return "运行中";
	if (status === "completed") return "已完成";
	if (status === "failed") return "失败";
	if (status === "aborted") return "已中止";
	return "已中断";
}

function SubagentMessageBlock({ msg, index }: { msg: SubagentTranscriptMessage; index: number }) {
	const role = (msg.role || "").toLowerCase();

	if (role === "toolresult" || role === "tool" || msg.toolName) {
		return (
			<details className={`subagent-msg-tool${msg.isError ? " is-error" : ""}`} open={Boolean(msg.isError)}>
				<summary className="subagent-msg-tool-head">
					<span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
						<Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
						<span className="mono-sm" style={{ fontWeight: 600 }}>
							{msg.toolName || "tool_result"}
						</span>
						{msg.isError && <span className="badge danger">错误</span>}
					</span>
					<span className="mono-sm" style={{ opacity: 0.65 }}>
						{formatClock(msg.timestamp)} · {msg.content.length} 字符
					</span>
				</summary>
				<pre className="subagent-msg-tool-body">{msg.content.slice(0, 6000)}</pre>
			</details>
		);
	}

	if (role === "user" || role === "human") {
		if (index === 0) {
			return (
				<details className="subagent-msg-prompt">
					<summary className="subagent-msg-prompt-head">
						<span>派发任务提示词（点击展开完整指令）</span>
						<span className="mono-sm" style={{ opacity: 0.65 }}>
							{formatClock(msg.timestamp)}
						</span>
					</summary>
					<pre className="subagent-msg-prompt-body">{msg.content}</pre>
				</details>
			);
		}
		return (
			<div className="subagent-msg-user">
				<div className="mono-sm" style={{ color: "var(--accent)", marginBottom: 4 }}>
					人工纠偏 / Steer · {formatClock(msg.timestamp)}
				</div>
				<div style={{ whiteSpace: "pre-wrap" }}>{msg.content}</div>
			</div>
		);
	}

	if (role === "system") {
		return (
			<div className="subagent-msg-system mono-sm">
				{msg.content}
			</div>
		);
	}

	return (
		<div className="subagent-msg-assistant">
			{msg.thinking && (
				<details className="subagent-msg-thinking">
					<summary>
						<Brain size={12} strokeWidth={1.8} aria-hidden="true" />
						<span>思考链（{msg.thinking.length} 字）</span>
					</summary>
					<pre>{msg.thinking}</pre>
				</details>
			)}
			{msg.toolCalls && msg.toolCalls.length > 0 && (
				<div className="subagent-msg-toolcalls">
					{msg.toolCalls.map((tc, i) => (
						<details key={tc.id || `${index}-tc-${i}`} className="subagent-toolcall-chip">
							<summary>
								<Wrench size={11} strokeWidth={1.8} aria-hidden="true" />
								<span className="mono-sm" style={{ fontWeight: 600 }}>
									{tc.name}
								</span>
							</summary>
							<pre>{tc.argsText}</pre>
						</details>
					))}
				</div>
			)}
			{msg.content && (
				<div
					className="markdown-body"
					dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(msg.content) }}
				/>
			)}
		</div>
	);
}

export function SubagentWindowView({ runId }: SubagentWindowViewProps) {
	const subagents = useWorkbenchStore((s) => s.subagents);
	const subagentProgress = useWorkbenchStore((s) => s.subagentProgress);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const setActiveSubagentRunId = useWorkbenchStore((s) => s.setActiveSubagentRunId);
	const setSubagents = useWorkbenchStore((s) => s.setSubagents);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const openExportModal = useWorkbenchStore((s) => s.openExportModal);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [data, setData] = useState<SubagentRunTranscript | null>(null);
	const [loading, setLoading] = useState(true);
	const [steerDraft, setSteerDraft] = useState("");
	const [steerBusy, setSteerBusy] = useState(false);
	const [abortBusy, setAbortBusy] = useState(false);
	const [, setClockTick] = useState(0);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const prevMsgCountRef = useRef(0);

	const loadTranscript = useCallback(
		async (silent = false) => {
			if (!silent) setLoading(true);
			try {
				const res = await api.getSubagentTranscript(runId);
				setData(res);
				if (Array.isArray(res.siblings) && res.siblings.length > 0) {
					setSubagents(() => res.siblings);
				}
			} catch (err) {
				if (!silent) {
					showToast(`加载子代理记录失败：${err instanceof Error ? err.message : String(err)}`);
				}
			} finally {
				if (!silent) setLoading(false);
			}
		},
		[runId, setSubagents, showToast],
	);

	useEffect(() => {
		prevMsgCountRef.current = 0;
		void loadTranscript(false);
	}, [loadTranscript]);

	// Escape returns cleanly to parent main session
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			const tag = (document.activeElement as HTMLElement | null)?.tagName;
			if (tag === "INPUT" || tag === "TEXTAREA") return;
			e.preventDefault();
			setActiveSubagentRunId(null);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [setActiveSubagentRunId]);

	const liveStoreRun = useMemo(
		() => subagents.find((r) => r.id === runId) ?? null,
		[subagents, runId],
	);
	const run = liveStoreRun ?? data?.run ?? null;
	const isLive = Boolean(data?.isLive) || run?.status === "running";
	const liveProg = subagentProgress[runId];
	const siblings = useMemo(() => {
		const map = new Map<string, SubagentRun>();
		for (const s of data?.siblings ?? []) map.set(s.id, s);
		for (const s of subagents) map.set(s.id, s);
		return Array.from(map.values()).sort((a, b) => a.started_at - b.started_at);
	}, [data?.siblings, subagents]);

	// Poll transcript & live timer while subagent is running
	useEffect(() => {
		if (!isLive) return;
		const pollTimer = window.setInterval(() => {
			void loadTranscript(true);
		}, 1800);
		const tickTimer = window.setInterval(() => {
			setClockTick((t) => t + 1);
		}, 1000);
		return () => {
			window.clearInterval(pollTimer);
			window.clearInterval(tickTimer);
		};
	}, [isLive, loadTranscript]);

	// Auto-scroll when new messages arrive
	useEffect(() => {
		const count = data?.messages.length ?? 0;
		if (count > prevMsgCountRef.current && scrollRef.current) {
			scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
		}
		prevMsgCountRef.current = count;
	}, [data?.messages.length, liveProg?.toolName]);

	async function handleSteerSubmit() {
		const msg = steerDraft.trim();
		if (!msg || steerBusy) return;
		setSteerBusy(true);
		try {
			const res = await api.steerSubagent(runId, msg);
			if (res.steered) {
				setSteerDraft("");
				showToast("已向子代理注入实时纠偏指令 (Steer)");
				void loadTranscript(true);
			} else {
				showToast("该子代理已结束，无法继续注入纠偏");
				void loadTranscript(true);
			}
		} catch (err) {
			showToast(`纠偏发送失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSteerBusy(false);
		}
	}

	async function handleAbort() {
		if (abortBusy) return;
		setAbortBusy(true);
		try {
			await api.abortSubagent(runId);
			showToast("已中止子代理");
			if (activeSessionId) {
				const r = await api.listSubagents(activeSessionId);
				setSubagents(() => r.runs);
			}
			void loadTranscript(true);
		} catch (err) {
			showToast(`中止失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setAbortBusy(false);
		}
	}

	const roleMeta = resolveRoleMeta(run?.role || "subagent");
	const RoleIcon = roleMeta.Icon;

	return (
		<div className="subagent-window" id="subagentWindowView">
			{/* dsh-style Top Parent + Sibling Breadcrumb Bar */}
			<div className="subagent-breadcrumb-bar">
				<button
					type="button"
					id="btnBackToMainSession"
					className="subagent-back-btn"
					title="返回主会话 (Esc)"
					onClick={() => setActiveSubagentRunId(null)}
				>
					<ArrowLeft size={13} strokeWidth={1.9} aria-hidden="true" />
					<span>返回主会话</span>
				</button>

				<span className="subagent-crumb-sep" aria-hidden="true">/</span>

				<div className="subagent-siblings-strip" role="tablist" aria-label="并行子代理切换">
					{siblings.map((sib, idx) => {
						const meta = resolveRoleMeta(sib.role);
						const active = sib.id === runId;
						const sibProg = subagentProgress[sib.id];
						return (
							<button
								key={sib.id}
								type="button"
								role="tab"
								aria-selected={active}
								className={`subagent-sibling-pill${active ? " is-active" : ""}${sib.status === "running" ? " is-running" : ""}`}
								title={`${sib.role} · ${statusLabel(sib.status)} · ${sib.task.slice(0, 120)}`}
								onClick={() => setActiveSubagentRunId(sib.id)}
							>
								<span
									className={`subagent-sib-dot is-${sib.status}`}
									style={sib.status === "running" ? { background: meta.color } : undefined}
								/>
								<span>
									{meta.label} #{idx + 1}
								</span>
								{sib.status === "running" && sibProg?.toolName && (
									<span className="subagent-sib-tool">{sibProg.toolName}</span>
								)}
							</button>
						);
					})}
				</div>

				<div className="subagent-crumb-actions">
					{run?.branch_node_id && (
						<button
							type="button"
							className="btn-xs"
							title="定位到画布对应节点"
							onClick={() => {
								if (workspaceMode === "chat") setWorkspaceMode("split");
								openNodeWindow(run.branch_node_id!);
							}}
						>
							<GitBranch size={12} strokeWidth={1.8} aria-hidden="true" />
							<span>画布节点</span>
						</button>
					)}
					<button
						type="button"
						id="btnExportSubagentLog"
						className="btn-xs"
						title="导出此子代理对话日志（Markdown / HTML-PDF / JSON / JSONL）"
						onClick={() =>
							openExportModal({
								kind: "subagent",
								runId,
								role: run?.role,
								parentSessionId: run?.parent_session_id ?? activeSessionId,
							})
						}
					>
						<Download size={12} strokeWidth={1.8} aria-hidden="true" />
						<span>导出</span>
					</button>
					<button
						type="button"
						className="btn-xs"
						title="刷新子代理日志"
						onClick={() => void loadTranscript(false)}
					>
						<RefreshCw size={12} strokeWidth={1.8} aria-hidden="true" />
					</button>
					{isLive && (
						<button
							type="button"
							className="btn-danger"
							style={{ height: 24, padding: "0 8px", fontSize: 11 }}
							disabled={abortBusy}
							onClick={() => void handleAbort()}
						>
							<Square size={10} strokeWidth={2} aria-hidden="true" />
							<span>中止</span>
						</button>
					)}
				</div>
			</div>

			{/* Subagent Metadata Header */}
			{run && (
				<div className="subagent-meta-banner">
					<div className="subagent-meta-top">
						<span
							className="subagent-role-tag"
							style={{ color: roleMeta.color, borderColor: `${roleMeta.color}55`, background: `${roleMeta.color}16` }}
						>
							<RoleIcon size={12} strokeWidth={1.85} aria-hidden="true" />
							<span>{run.role}</span>
						</span>
						<span className={`subagent-status-chip is-${run.status}`}>
							{run.status === "running" ? (
								<Loader2 size={11} className="spin-icon" aria-hidden="true" />
							) : run.status === "completed" ? (
								<CheckCircle2 size={11} aria-hidden="true" />
							) : (
								<XCircle size={11} aria-hidden="true" />
							)}
							<span>{statusLabel(run.status)}</span>
						</span>
						<span className="mono-sm" style={{ opacity: 0.72 }}>
							{run.provider && run.model ? `${run.provider}/${run.model}` : "继承主会话模型"}
						</span>
						<span className="mono-sm" style={{ marginLeft: "auto", opacity: 0.72 }}>
							耗时 {formatDurationMs(run.started_at, run.ended_at)} · ID {run.id}
						</span>
					</div>
					<div className="subagent-meta-task" title={run.task}>
						{run.task}
					</div>
				</div>
			)}

			{/* Subagent Transcript Stream */}
			<div className="subagent-stream" ref={scrollRef}>
				<div className="subagent-stream-inner">
					{loading && !data ? (
						<div className="mono-sm" style={{ padding: 24, textAlign: "center", opacity: 0.7 }}>
							正在加载子代理对话与工具调用轨迹…
						</div>
					) : !run ? (
						<div className="mono-sm" style={{ padding: 24, textAlign: "center", opacity: 0.7 }}>
							未找到该子代理运行记录（{runId}）。
						</div>
					) : (
						<>
							{(data?.messages ?? []).length === 0 && isLive && (
								<div className="subagent-live-card">
									<Loader2 size={14} className="spin-icon" aria-hidden="true" />
									<span>
										子代理正在启动并执行首轮思考
										{liveProg?.toolName ? ` · 当前工具：${liveProg.toolName}` : "…"}
									</span>
								</div>
							)}

							{(data?.messages ?? []).map((msg, idx) => (
								<SubagentMessageBlock key={`${runId}-msg-${idx}`} msg={msg} index={idx} />
							))}

							{isLive && (
								<div className="subagent-live-card">
									<Loader2 size={13} className="spin-icon" aria-hidden="true" />
									<span>
										子代理持续推进中
										{liveProg?.toolName ? ` · 正在调用 ${liveProg.toolName}` : "（每 1.8 秒自动同步轨迹）"}
									</span>
								</div>
							)}

							{!isLive && run.summary && (
								<div className="subagent-summary-card">
									<div className="mono-sm" style={{ fontWeight: 650, color: "#2dd4bf", marginBottom: 6 }}>
										最终汇报摘要（已回传主会话）
									</div>
									<div
										className="markdown-body"
										dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(run.summary) }}
									/>
								</div>
							)}

							{!isLive && run.error && (
								<div className="subagent-error-card">
									<div className="mono-sm" style={{ fontWeight: 650, marginBottom: 4 }}>
										异常终止原因
									</div>
									<pre>{run.error}</pre>
								</div>
							)}
						</>
					)}
				</div>
			</div>

			{/* Bottom Steer / Status Dock */}
			<div className="subagent-bottom-dock">
				{isLive ? (
					<div className="subagent-steer-bar">
						<input
							type="text"
							id="subagentSteerInput"
							className="input-control"
							style={{ flex: 1 }}
							value={steerDraft}
							disabled={steerBusy}
							placeholder="发现方向偏移？输入纠偏指令直接注入给这个子代理（Enter 发送）..."
							onChange={(e) => setSteerDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.shiftKey) {
									e.preventDefault();
									void handleSteerSubmit();
								}
							}}
						/>
						<button
							type="button"
							className="btn-primary"
							style={{ height: 32, padding: "0 12px", gap: 5 }}
							disabled={!steerDraft.trim() || steerBusy}
							onClick={() => void handleSteerSubmit()}
						>
							<Send size={12} strokeWidth={1.9} aria-hidden="true" />
							<span>发送纠偏</span>
						</button>
					</div>
				) : (
					<div className="subagent-readonly-bar">
						<span className="mono-sm" style={{ opacity: 0.72 }}>
							该子代理已结束（只读回放视图） · 结果已汇总回主会话
						</span>
						<button
							type="button"
							className="btn-xs"
							onClick={() => setActiveSubagentRunId(null)}
						>
							<ArrowLeft size={11} strokeWidth={1.8} aria-hidden="true" />
							<span>返回主会话继续编排</span>
						</button>
					</div>
				)}
			</div>
		</div>
	);
}
