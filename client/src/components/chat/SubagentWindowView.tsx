import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	ArrowLeft,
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
	XCircle,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type {
	ChatTurnItem,
	SubagentRunTranscript,
	SubagentTranscriptMessage,
	ToolCallItem,
} from "../../types";
import { renderMarkdownSafe } from "../../utils/markdownSafe";
import { TurnCard } from "./TurnCard";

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

function statusLabel(status: string): string {
	if (status === "running") return "运行中";
	if (status === "waiting_children") return "等待子节点";
	if (status === "completed") return "已完成";
	if (status === "failed") return "失败";
	if (status === "aborted") return "已中止";
	return "已中断";
}

function toEpochMs(ts: number | string | null | undefined): number | undefined {
	if (typeof ts === "number" && Number.isFinite(ts)) return ts;
	if (typeof ts === "string" && ts.trim()) {
		const parsed = Date.parse(ts);
		if (!Number.isNaN(parsed)) return parsed;
	}
	return undefined;
}

/**
 * Converts a raw subagent JSONL transcript into compact, TurnCard-compatible turns:
 * - Message 0 (initial task prompt) is separated into a single collapsed dispatch header;
 * - Consecutive silent tool-execution steps are merged into ONE collapsible ToolCallTimeline
 *   ("已执行 N 步工具 · 展开详情") paired cleanly with their tool results by toolCallId;
 * - Assistant turns with prose conclude cleanly with collapsed thinking + collapsed tools + Markdown.
 */
function buildSubagentTurnGroups(
	runId: string,
	messages: SubagentTranscriptMessage[],
	isLive: boolean,
): { dispatchPrompt: SubagentTranscriptMessage | null; turns: ChatTurnItem[] } {
	let dispatchPrompt: SubagentTranscriptMessage | null = null;
	const turns: ChatTurnItem[] = [];
	const toolById = new Map<string, ToolCallItem>();
	const pendingQueue: ToolCallItem[] = [];

	let activeAssistant: ChatTurnItem | null = null;
	let seq = 0;

	const ensureAssistant = (ts?: number): ChatTurnItem => {
		if (!activeAssistant) {
			seq += 1;
			activeAssistant = {
				id: `${runId}-turn-${seq}`,
				role: "assistant",
				text: "",
				thinking: "",
				tools: [],
				timestamp: ts,
			};
			turns.push(activeAssistant);
		}
		return activeAssistant;
	};

	const flushAssistant = () => {
		activeAssistant = null;
	};

	for (let i = 0; i < messages.length; i++) {
		const msg = messages[i];
		const role = (msg.role || "").toLowerCase();
		const ts = toEpochMs(msg.timestamp);

		if (i === 0 && (role === "user" || role === "human")) {
			dispatchPrompt = msg;
			continue;
		}

		if (role === "user" || role === "human") {
			flushAssistant();
			seq += 1;
			turns.push({
				id: `${runId}-steer-${seq}`,
				role: "user",
				text: `[人工纠偏 / Steer]\n${msg.content}`,
				timestamp: ts,
			});
			continue;
		}

		if (role === "toolresult" || role === "tool" || msg.toolName) {
			let matched: ToolCallItem | undefined;
			if (msg.toolCallId && toolById.has(msg.toolCallId)) {
				matched = toolById.get(msg.toolCallId);
			}
			if (!matched) {
				matched = pendingQueue.find((t) => !msg.toolName || t.name === msg.toolName) ?? pendingQueue[0];
			}
			if (matched) {
				const idxInQueue = pendingQueue.indexOf(matched);
				if (idxInQueue >= 0) pendingQueue.splice(idxInQueue, 1);
				matched.resultText = msg.content.slice(0, 6000);
				matched.status = msg.isError ? "error" : "done";
				if (matched.startedAt && ts && ts >= matched.startedAt) {
					matched.durationMs = ts - matched.startedAt;
				}
			} else {
				const target = ensureAssistant(ts);
				target.tools = target.tools || [];
				target.tools.push({
					id: msg.toolCallId || `${runId}-res-${i}`,
					name: msg.toolName || "tool",
					argsText: "",
					resultText: msg.content.slice(0, 6000),
					status: msg.isError ? "error" : "done",
					startedAt: ts,
				});
			}
			continue;
		}

		if (role === "system") {
			if (!msg.content.trim()) continue;
			flushAssistant();
			seq += 1;
			turns.push({
				id: `${runId}-sys-${seq}`,
				role: "assistant",
				text: `> ${msg.content.trim()}`,
				timestamp: ts,
			});
			continue;
		}

		// Assistant turn: if previous accumulated assistant already has prose, start a fresh card
		const prevAssistant = activeAssistant as ChatTurnItem | null;
		if (prevAssistant && prevAssistant.text.trim()) {
			flushAssistant();
		}
		const target = ensureAssistant(ts);
		if (msg.thinking?.trim()) {
			target.thinking = target.thinking ? `${target.thinking}\n\n---\n\n${msg.thinking.trim()}` : msg.thinking.trim();
		}
		if (msg.toolCalls && msg.toolCalls.length > 0) {
			target.tools = target.tools || [];
			for (let j = 0; j < msg.toolCalls.length; j++) {
				const tc = msg.toolCalls[j];
				const item: ToolCallItem = {
					id: tc.id || `${runId}-tc-${i}-${j}`,
					name: tc.name,
					argsText: tc.argsText || "",
					resultText: "",
					status: isLive ? "running" : "done",
					startedAt: ts,
				};
				target.tools.push(item);
				if (tc.id) toolById.set(tc.id, item);
				pendingQueue.push(item);
			}
		}
		if (msg.content?.trim()) {
			target.text = target.text ? `${target.text}\n\n${msg.content.trim()}` : msg.content.trim();
		}
	}

	return { dispatchPrompt, turns };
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
	const runStatus: string = run?.status ?? "";
	const isActivelyRunning = Boolean(data?.isLive) || runStatus === "running";
	// waiting_children is suspended (no active handle, 0-token sleep), but still alive: keep polling so
	// the window picks up its cold-wake/resume, while live-only controls stay limited to running.
	const isWaitingChildren = !isActivelyRunning && runStatus === "waiting_children";
	const isLive = isActivelyRunning || isWaitingChildren;
	const liveProg = subagentProgress[runId];

	// Poll transcript & live timer while subagent is running or waiting for its children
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
			} else if (res.ok && res.mode === "woke" && res.runId) {
				setSteerDraft("");
				showToast("已冷唤醒该子代理续跑（保留历史，不重做已完成工作）");
				setActiveSubagentRunId(res.runId);
			} else {
				showToast("消息未被接受，请查看子代理状态");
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
	const { dispatchPrompt, turns: subagentTurns } = useMemo(
		() => buildSubagentTurnGroups(runId, data?.messages ?? [], isActivelyRunning),
		[runId, data?.messages, isActivelyRunning],
	);

	return (
		<div className="subagent-window" id="subagentWindowView">
			{/* Compact Subagent Metadata + Actions Bar (browser-style tab strip lives stationary in ChatPage) */}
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
							{runStatus === "running" ? (
								<Loader2 size={11} className="spin-icon" aria-hidden="true" />
							) : isWaitingChildren ? (
								<Loader2 size={11} aria-hidden="true" />
							) : runStatus === "completed" ? (
								<CheckCircle2 size={11} aria-hidden="true" />
							) : (
								<XCircle size={11} aria-hidden="true" />
							)}
							<span>{statusLabel(run.status)}</span>
						</span>
						<span className="mono-sm" style={{ opacity: 0.72 }}>
							{run.provider && run.model ? `${run.provider}/${run.model}` : "继承主会话模型"}
						</span>
						<span className="mono-sm" style={{ opacity: 0.68 }}>
							· {formatDurationMs(run.started_at, run.ended_at)}
						</span>

						<div className="subagent-crumb-actions" style={{ marginLeft: "auto" }}>
							{run.branch_node_id && (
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
										role: run.role,
										parentSessionId: run.parent_session_id ?? activeSessionId,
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
							{isActivelyRunning && (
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
							{(data?.messages ?? []).length === 0 && isActivelyRunning && (
								<div className="subagent-live-card">
									<Loader2 size={14} className="spin-icon" aria-hidden="true" />
									<span>
										子代理正在启动并执行首轮思考
										{liveProg?.toolName ? ` · 当前工具：${liveProg.toolName}` : "…"}
									</span>
								</div>
							)}

							{dispatchPrompt && (
								<details className="subagent-msg-prompt">
									<summary className="subagent-msg-prompt-head">
										<span>派发任务提示词（点击展开完整指令）</span>
										<span className="mono-sm" style={{ opacity: 0.65 }}>
											{formatClock(dispatchPrompt.timestamp)}
										</span>
									</summary>
									<pre className="subagent-msg-prompt-body">{dispatchPrompt.content}</pre>
								</details>
							)}

							{subagentTurns.map((turn) => (
								<TurnCard key={turn.id} turn={turn} defaultCollapsedTools={!isActivelyRunning} />
							))}

							{isWaitingChildren && (
								<div className="subagent-live-card">
									<Loader2 size={13} aria-hidden="true" />
									<span>
										子代理正在等待子节点完成
										{liveProg?.toolName ? ` · 最近工具：${liveProg.toolName}` : "（0 Token 挂起，子节点结案后自动续跑）"}
									</span>
								</div>
							)}

							{isActivelyRunning && (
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
				{run ? (
					<div className="subagent-steer-bar">
						<input
							type="text"
							id={isActivelyRunning ? "subagentSteerInput" : "subagentColdWakeInput"}
							className="input-control"
							style={{ flex: 1 }}
							value={steerDraft}
							disabled={steerBusy}
							placeholder={
								isActivelyRunning
									? "发现方向偏移？输入纠偏指令直接注入给这个子代理（Enter 发送）..."
									: isWaitingChildren
										? "输入后续指令可立即冷唤醒续跑…"
										: "该子代理已停稳：输入后续消息冷唤醒其持久化会话（保留历史，不重做已完成工作）..."
							}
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
							<span>{isActivelyRunning ? "发送纠偏" : "冷唤醒续跑"}</span>
						</button>
					</div>
				) : (
					<div className="dsh-sub-readonly-frame" role="status">
						<strong>未找到执行记录</strong>
						<span>该子代理记录不可用或已被移除</span>
						<button
							type="button"
							className="btn-xs"
							style={{ marginLeft: "auto" }}
							onClick={() => setActiveSubagentRunId(null)}
						>
							<ArrowLeft size={11} strokeWidth={1.8} aria-hidden="true" />
							<span>返回主会话</span>
						</button>
					</div>
				)}
			</div>
		</div>
	);
}
