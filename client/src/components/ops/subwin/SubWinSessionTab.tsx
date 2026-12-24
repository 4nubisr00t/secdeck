import { useEffect, useRef, useState, type CSSProperties } from "react";
import { api } from "../../../api";
import { type BranchLiveStream, useWorkbenchStore } from "../../../stores/useWorkbenchStore";
import { renderMarkdownSafe } from "../../../utils/markdownSafe";
import type { NodeSubSessionData, NodeSubSessionMessage, OpsNode, SubagentSpawnMode } from "../../../types";

interface SubWinSessionTabProps {
	nodeId: string; activeWsId: string; loading: boolean; isLive: boolean;
	liveStream: BranchLiveStream | undefined; sessionData: NodeSubSessionData | null; node: OpsNode | null;
	roleOptions: Array<{ id: string; label: string }>;
	appendOptimisticMessage: (message: NodeSubSessionMessage) => void;
	loadSession: (silent: boolean) => Promise<void>; refreshOpsGraph: () => Promise<void>;
	openNodeWindow: (nodeId: string) => void; showToast: (msg: string) => void;
}

const LIVE_WRAP: CSSProperties = { flexDirection: "column", alignItems: "flex-start", alignSelf: "stretch", gap: 4 };
const EVENT_WRAP: CSSProperties = {
	display: "flex", flexDirection: "column", gap: 2, width: "100%",
	fontFamily: "var(--font-mono)", fontSize: "var(--fs-2xs)", color: "var(--text-muted)",
};
const STREAM_PRE: CSSProperties = {
	margin: 0, width: "100%", maxHeight: 160, overflowY: "auto", padding: "6px 8px",
	borderRadius: "var(--radius-sm)", background: "var(--bg)", border: "1px solid var(--border)",
	color: "var(--text-secondary)", fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)",
	whiteSpace: "pre-wrap", wordBreak: "break-word",
};
const FLEX_END: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 4 };
const CHECK_LABEL: CSSProperties = {
	display: "inline-flex", alignItems: "center", gap: 5,
	fontSize: "var(--fs-hint)", color: "var(--text-secondary)", cursor: "pointer",
};

function truncateText(value: string, maxLen: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	return compact.length > maxLen ? `${compact.slice(0, Math.max(0, maxLen - 1))}…` : compact;
}

function formatClock(ts: number | undefined): string {
	if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
	const d = new Date(ts);
	return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

function renderMessage(msg: NodeSubSessionMessage, idx: number) {
	const role = (msg.role || "").toLowerCase();
	const text = msg.text || msg.content || "";
	const isTool = role === "tool" || role === "tool_result" || Boolean(msg.toolName) || msg.entryType === "tool";
	if (isTool) {
		return (
			<div key={`tool-${msg.timestamp ?? idx}-${idx}`} className="node-msg-tool"
				style={msg.isError ? { borderLeftColor: "var(--danger)", color: "var(--danger)" } : undefined}>
				<div className="mono-sm" style={{ color: msg.isError ? "var(--danger)" : "var(--accent)", marginBottom: 2 }}>
					{msg.isError ? "[ERR]" : "[TOOL]"} {msg.toolName || msg.entryType || "tool"}
					{msg.timestamp ? ` · ${formatClock(msg.timestamp)}` : ""}
				</div>
				<pre>{text}</pre>
			</div>
		);
	}
	if (role === "user" || role === "human") {
		return (
			<div key={`user-${msg.timestamp ?? idx}-${idx}`} className="node-msg-user" style={{ whiteSpace: "pre-wrap" }}>
				{text}
			</div>
		);
	}
	return (
		<div key={`assistant-${msg.timestamp ?? idx}-${idx}`} className="node-msg-assistant">
			<div className="markdown-body" dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(text) }} />
			{msg.isError ? <div className="mono-sm" style={{ color: "var(--danger)", marginTop: 4 }}>错误输出</div> : null}
		</div>
	);
}

export function SubWinSessionTab({
	nodeId, activeWsId, loading, isLive, liveStream, sessionData, node, roleOptions,
	appendOptimisticMessage, loadSession, refreshOpsGraph, openNodeWindow, showToast,
}: SubWinSessionTabProps) {
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);
	const [messageText, setMessageText] = useState("");
	const [sending, setSending] = useState(false);
	const [spawnOpen, setSpawnOpen] = useState(false);
	const [execMode, setExecMode] = useState<"explore" | "worker" | "verify">("worker");
	const [focusPacks, setFocusPacks] = useState<string[]>([]);
	const [spawnTitle, setSpawnTitle] = useState("");
	const [spawnTask, setSpawnTask] = useState("");
	const [spawning, setSpawning] = useState(false);
	const [verifierBusy, setVerifierBusy] = useState(false);
	const streamRef = useRef<HTMLDivElement | null>(null);
	void roleOptions;

	useEffect(() => {
		const el = streamRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [sessionData?.messages.length, liveStream?.streamingText, liveStream?.events.length]);

	async function handleSend() {
		const message = messageText.trim();
		if (!message || sending) return;
		setSending(true);
		const wasLive = isLive;
		setMessageText("");
		appendOptimisticMessage({ role: "user", text: message, timestamp: Date.now() });
		try {
			await api.sendOpsNodeMessage(activeWsId, nodeId, { message });
			showToast(wasLive ? "已注入飞行中 Hint (Steer)" : "已发送，继续深挖对话");
			void loadSession(true);
		} catch (err) {
			showToast(`发送失败：${err instanceof Error ? err.message : String(err)}`);
			setMessageText(message);
			void loadSession(true);
		} finally { setSending(false); }
	}

	async function handleSpawnSubagent() {
		const task = spawnTask.trim();
		if (!task || spawning) return;
		setSpawning(true);
		const mappedSpawnMode: SubagentSpawnMode =
			execMode === "verify" ? "verify" : execMode === "explore" ? "parallel_explore" : "deep_dive";
		try {
			const res = await api.spawnOpsNodeSubagent(activeWsId, nodeId, {
				mode: execMode,
				roleProfile: execMode,
				packs: focusPacks.length > 0 ? focusPacks : undefined,
				spawnMode: mappedSpawnMode,
				readOnly: execMode === "explore" ? true : undefined,
				task,
				...(spawnTitle.trim() ? { branchTitle: spawnTitle.trim() } : {}),
			});
			await refreshOpsGraph();
			if (res.branchNodeId) openNodeWindow(res.branchNodeId);
			showToast(`已按 ${execMode} 模式派生隔离分支，并已打开分支子窗口`);
			setSpawnTask("");
			setSpawnTitle("");
			setFocusPacks([]);
			setSpawnOpen(false);
			void loadSession(true);
		} catch (err) { showToast(`派生分支失败：${err instanceof Error ? err.message : String(err)}`); }
		finally { setSpawning(false); }
	}

	async function handleSpawnVerifier() {
		if (verifierBusy) return;
		setVerifierBusy(true);
		try {
			const label = node?.label || nodeId;
			const summary = node?.summary ? `\n节点摘要：${node.summary}` : "";
			const res = await api.spawnOpsNodeSubagent(activeWsId, nodeId, {
				mode: "verify",
				roleProfile: "verify",
				spawnMode: "verify",
				branchTitle: `异构复核：${label}`,
				task: `请以独立复核官（Critic）身份脱离原对话上下文，独立验证节点「${label}」（${nodeId}）的结论与可复现证据，给出证实或证伪结论。${summary}`,
			});
			await refreshOpsGraph();
			if (res.branchNodeId) openNodeWindow(res.branchNodeId);
			showToast("已派发独立复核官（verify / Critic 档位）分支");
			void loadSession(true);
		} catch (err) { showToast(`派发独立复核官失败：${err instanceof Error ? err.message : String(err)}`); }
		finally { setVerifierBusy(false); }
	}

	return (
		<>
			<div className="node-subwin-stream" ref={streamRef}>
				{loading && !sessionData ? <div className="mono-sm">加载节点子会话历史中…</div> : null}
				{!loading && sessionData && sessionData.messages.length === 0 && !isLive ? (
					<div className="mono-sm">该节点暂无持久化子会话消息。可在下方继续深挖对话，或派生子代理分支。</div>
				) : null}
				{sessionData?.messages.map((msg, idx) => renderMessage(msg, idx))}
				{isLive ? (
					<div className="node-live-indicator" style={LIVE_WRAP}>
						<span style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-hint)" }}>
							{liveStream?.activeTool ? `运行中 · 当前工具：${liveStream.activeTool}` : "子代理实时运行中…"}
						</span>
						{liveStream && liveStream.events.length > 0 ? (
							<div style={EVENT_WRAP}>
								{liveStream.events.slice(-6).map((ev, idx) => (
									<div key={`${ev.ts}-${idx}`} className="truncate">
										<span style={{ color: "var(--text-muted)" }}>{formatClock(ev.ts)}</span>{" "}
										<span style={{ color: "var(--accent)" }}>{ev.eventType || "event"}</span>
										{ev.toolName ? ` · ${ev.toolName}` : ""}
										{ev.message ? ` · ${truncateText(ev.message, 80)}` : ""}
										{ev.deltaText ? ` · ${truncateText(ev.deltaText, 60)}` : ""}
									</div>
								))}
							</div>
						) : null}
						{liveStream?.streamingText ? (
							<pre style={STREAM_PRE}>{liveStream.streamingText}</pre>
						) : null}
					</div>
				) : null}
			</div>

			<div className="node-subwin-composer">
				{spawnOpen ? (
					<div className="inspector-card" style={{ padding: 8, gap: 6 }}>
						<div className="section-header"><span>派生隔离分支子代理</span></div>
						<div className="ops-scope-fields">
							<label className="form-field">
								<span>正交执行模式</span>
								<select
									className="select-control"
									value={execMode}
									onChange={(e) => setExecMode(e.target.value as "explore" | "worker" | "verify")}
								>
									<option value="worker">worker · 隔离深挖 (Reasoning / 读写)</option>
									<option value="explore">explore · 只读测绘 (Fast / 只读)</option>
									<option value="verify">verify · 独立复核 (Critic / 异构)</option>
								</select>
							</label>
							<label className="form-field">
								<span>分支标题（可选）</span>
								<input type="text" className="input-control" value={spawnTitle}
									onChange={(e) => setSpawnTitle(e.target.value)}
									placeholder={`例如：${node?.label || nodeId} · 专项深挖`} />
							</label>
						</div>
						{toolpacks.length > 0 && (
							<div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
								<span className="mono-sm" style={{ color: "var(--text-muted)" }}>聚焦能力包：</span>
								{toolpacks.slice(0, 6).map((p) => {
									const active = focusPacks.includes(p.id);
									return (
										<button
											key={p.id}
											type="button"
											className="deck-pack-chip"
											style={{ height: 22, padding: "0 7px", fontSize: 10.5 }}
											aria-pressed={active}
											onClick={() =>
												setFocusPacks((prev) =>
													prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id],
												)
											}
										>
											<span className="deck-pack-dot" aria-hidden="true" />
											<span>{p.name}</span>
										</button>
									);
								})}
							</div>
						)}
						<label className="form-field">
							<span>专项任务</span>
							<textarea className="node-composer-input" rows={2} value={spawnTask}
								onChange={(e) => setSpawnTask(e.target.value)} placeholder="输入该分支子代理的专项任务目标…" />
						</label>
						<div style={FLEX_END}>
							<button type="button" className="btn-xs" onClick={() => setSpawnOpen(false)}>取消</button>
							<button type="button" className="btn-primary" disabled={spawning || !spawnTask.trim()}
								onClick={() => void handleSpawnSubagent()}>
								{spawning ? "派生中…" : "确认派生分支"}
							</button>
						</div>
					</div>
				) : null}
				<div className="node-composer-row">
					<textarea className="node-composer-input" rows={2} value={messageText}
						onChange={(e) => setMessageText(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
								e.preventDefault();
								void handleSend();
							}
						}}
						placeholder={isLive ? "输入飞行中 Hint，Ctrl+Enter 立即 Steer…" : "继续深挖该节点，Ctrl+Enter 发送…"} />
					<button type="button" className={isLive ? "node-composer-steer" : "node-composer-send"}
						disabled={sending || !messageText.trim()} onClick={() => void handleSend()}>
						{sending ? "发送中…" : isLive ? "飞行中注入 Hint (Steer)" : "继续深挖对话"}
					</button>
				</div>
				<div className="node-composer-quick">
					<button type="button" className="node-quick-action" aria-expanded={spawnOpen}
						onClick={() => setSpawnOpen((v) => !v)}>
						派生分支子代理
					</button>
					<button type="button" className="node-quick-action" disabled={verifierBusy}
						onClick={() => void handleSpawnVerifier()}>
						{verifierBusy ? "派发中…" : "一键派 Critic 复核"}
					</button>
					<span className="mono-sm" style={{ marginLeft: "auto" }}>
						{isLive ? "实时运行中，可直接 Steer" : "非运行态：发送将续跑子会话"}
					</span>
				</div>
			</div>
		</>
	);
}
