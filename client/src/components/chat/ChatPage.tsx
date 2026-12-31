import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Cpu } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { PromptImageAttachment, ThinkingLevel } from "../../types";
import { FloatingPanelHost } from "../panels/FloatingPanelHost";
import { ApprovalCard } from "./ApprovalCard";
import { BrowserCard } from "./BrowserCard";
import { ComposerBox, type ComposerBoxHandle } from "./ComposerBox";
import { EmptyStage } from "./EmptyStage";
import { SubagentWindowView } from "./SubagentWindowView";
import { TurnCard } from "./TurnCard";

export interface ChatPageProps {
	onSendPrompt: (text: string, mode?: "steer" | "followUp", images?: PromptImageAttachment[]) => void;
	onAbort: () => void;
	onCompactSession: () => void;
	onNewSession: () => void;
	onSelectModel: (provider: string, modelId: string) => void;
	onSelectThinking: (level: ThinkingLevel) => void;
	onSelectRoleProfile: (profileId: string) => void;
}

const NEAR_BOTTOM_PX = 72;
const INITIAL_VISIBLE_TURNS = 20;
const LOAD_MORE_TURNS_STEP = 24;

function ChatLoadingSkeleton() {
	return (
		<div className="chat-loading-skeleton" role="status" aria-busy="true" aria-label="正在载入对话内容">
			<div className="chat-skel-turn is-user">
				<div className="chat-skel-line" style={{ width: "58%" }} />
				<div className="chat-skel-line" style={{ width: "36%" }} />
			</div>
			<div className="chat-skel-turn is-assistant">
				<div className="chat-skel-pill" />
				<div className="chat-skel-line" style={{ width: "92%" }} />
				<div className="chat-skel-line" style={{ width: "84%" }} />
				<div className="chat-skel-line" style={{ width: "62%" }} />
			</div>
			<div className="chat-skel-turn is-assistant">
				<div className="chat-skel-line" style={{ width: "78%" }} />
				<div className="chat-skel-line" style={{ width: "48%" }} />
			</div>
			<div className="chat-skel-caption">DECRYPTING SESSION STREAM // 正在载入会话…</div>
		</div>
	);
}

export function ChatPage({
	onSendPrompt,
	onAbort,
	onCompactSession,
	onNewSession,
	onSelectModel,
	onSelectThinking,
	onSelectRoleProfile,
}: ChatPageProps) {
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const models = useWorkbenchStore((s) => s.models);
	const turns = useWorkbenchStore((s) => s.turns);
	const sessionLoading = useWorkbenchStore((s) => s.sessionLoading);
	const pendingApprovals = useWorkbenchStore((s) => s.pendingApprovals);
	const isStreaming = useWorkbenchStore((s) => s.isStreaming);
	const currentRoleProfile = useWorkbenchStore((s) => s.currentRoleProfile);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const subagentProgress = useWorkbenchStore((s) => s.subagentProgress);
	const activeSubagentRunId = useWorkbenchStore((s) => s.activeSubagentRunId);
	const setActiveSubagentRunId = useWorkbenchStore((s) => s.setActiveSubagentRunId);
	const openSettings = useWorkbenchStore((s) => s.openSettings);

	const orderedSubagents = useMemo(() => {
		const sorted = [...subagents].sort((a, b) => a.started_at - b.started_at);
		const roleTotals = new Map<string, number>();
		for (const r of sorted) roleTotals.set(r.role, (roleTotals.get(r.role) || 0) + 1);
		const roleSeen = new Map<string, number>();
		return sorted.map((run) => {
			const idx = (roleSeen.get(run.role) || 0) + 1;
			roleSeen.set(run.role, idx);
			const dup = (roleTotals.get(run.role) || 0) > 1;
			return { run, displayLabel: dup ? `${run.role} #${idx}` : run.role };
		});
	}, [subagents]);
	const runningSubagentCount = useMemo(
		() => subagents.filter((r) => r.status === "running").length,
		[subagents],
	);
	const [subagentMenuOpen, setSubagentMenuOpen] = useState(false);
	const subagentMenuRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!subagentMenuOpen) return;
		const onDocClick = (e: MouseEvent) => {
			if (subagentMenuRef.current && !subagentMenuRef.current.contains(e.target as Node)) {
				setSubagentMenuOpen(false);
			}
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setSubagentMenuOpen(false);
		};
		document.addEventListener("mousedown", onDocClick);
		window.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDocClick);
			window.removeEventListener("keydown", onKey);
		};
	}, [subagentMenuOpen]);

	// Keep the top tab strip compact: show at most 3 pinned tabs (prioritizing active + running + latest)
	// and cleanly fold older/extra subagents into a collapsible "+N 更多" dropdown menu.
	const { visibleSubagentTabs, overflowSubagentTabs } = useMemo(() => {
		const MAX_VISIBLE = 3;
		if (orderedSubagents.length <= MAX_VISIBLE) {
			return { visibleSubagentTabs: orderedSubagents, overflowSubagentTabs: [] as typeof orderedSubagents };
		}
		const picked = new Set<string>();
		if (activeSubagentRunId && orderedSubagents.some((x) => x.run.id === activeSubagentRunId)) {
			picked.add(activeSubagentRunId);
		}
		for (const item of [...orderedSubagents].reverse()) {
			if (picked.size >= MAX_VISIBLE) break;
			if (item.run.status === "running") picked.add(item.run.id);
		}
		for (const item of [...orderedSubagents].reverse()) {
			if (picked.size >= MAX_VISIBLE) break;
			picked.add(item.run.id);
		}
		return {
			visibleSubagentTabs: orderedSubagents.filter((item) => picked.has(item.run.id)),
			overflowSubagentTabs: orderedSubagents.filter((item) => !picked.has(item.run.id)),
		};
	}, [orderedSubagents, activeSubagentRunId]);

	const workspace = workspaces.find((w) => w.id === activeWsId) || null;
	const activeSession = sessions.find((s) => s.id === activeSessionId) || null;

	const [findOpen, setFindOpen] = useState(false);
	const [findQuery, setFindQuery] = useState("");
	const [findCursor, setFindCursor] = useState(0);
	const [showJump, setShowJump] = useState(false);
	const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_TURNS);

	const listRef = useRef<HTMLDivElement | null>(null);
	const findInputRef = useRef<HTMLInputElement | null>(null);
	const composerRef = useRef<ComposerBoxHandle | null>(null);
	const nearBottomRef = useRef(true);
	const initialScrolledSessionRef = useRef<string | null>(null);
	const pendingPrependRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);

	const effectiveLimit = findOpen ? turns.length : visibleLimit;
	const hiddenTurnCount = Math.max(0, turns.length - effectiveLimit);
	const visibleTurns = useMemo(
		() => (hiddenTurnCount > 0 ? turns.slice(hiddenTurnCount) : turns),
		[turns, hiddenTurnCount],
	);

	const loadEarlierTurns = useCallback(() => {
		if (hiddenTurnCount <= 0) return;
		const el = listRef.current;
		if (el && !pendingPrependRef.current) {
			pendingPrependRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
		}
		setVisibleLimit((prev) => prev + LOAD_MORE_TURNS_STEP);
	}, [hiddenTurnCount]);

	const matchedTurnIds = useMemo(() => {
		const q = findQuery.trim().toLowerCase();
		if (!q) return [] as string[];
		const hits: string[] = [];
		for (const turn of turns) {
			const haystack = [
				turn.text,
				turn.thinking || "",
				...(turn.tools || []).map((t) => `${t.name} ${t.argsText} ${t.resultText}`),
			]
				.join("\n")
				.toLowerCase();
			if (haystack.includes(q)) hits.push(turn.id);
		}
		return hits;
	}, [turns, findQuery]);

	const activeFindTurnId = useMemo(() => {
		if (!findOpen || matchedTurnIds.length === 0) return null;
		const idx = Math.min(findCursor, matchedTurnIds.length - 1);
		return matchedTurnIds[idx] || null;
	}, [findOpen, matchedTurnIds, findCursor]);

	function scrollToBottomInstant() {
		const el = listRef.current;
		if (!el) return;
		nearBottomRef.current = true;
		setShowJump(false);
		const prevBehavior = el.style.scrollBehavior;
		el.style.scrollBehavior = "auto";
		el.scrollTop = el.scrollHeight;
		el.style.scrollBehavior = prevBehavior;
	}

	function handleScroll() {
		const el = listRef.current;
		if (!el) return;
		const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
		const nearBottom = distance <= NEAR_BOTTOM_PX;
		nearBottomRef.current = nearBottom;
		setShowJump((prev) => {
			const next = !nearBottom;
			return prev === next ? prev : next;
		});
		if (
			initialScrolledSessionRef.current === activeSessionId &&
			hiddenTurnCount > 0 &&
			el.scrollTop < 220
		) {
			loadEarlierTurns();
		}
	}

	// Reset tail window & scroll state when switching sessions.
	useEffect(() => {
		setVisibleLimit(INITIAL_VISIBLE_TURNS);
		nearBottomRef.current = true;
		initialScrolledSessionRef.current = null;
		pendingPrependRef.current = null;
		setShowJump(false);
	}, [activeSessionId]);

	// Preserve exact scroll offset before paint when prepending earlier turns in a long session.
	useLayoutEffect(() => {
		const pending = pendingPrependRef.current;
		const el = listRef.current;
		if (!pending || !el) return;
		pendingPrependRef.current = null;
		const delta = el.scrollHeight - pending.prevHeight;
		if (delta > 0) {
			const prevBehavior = el.style.scrollBehavior;
			el.style.scrollBehavior = "auto";
			el.scrollTop = pending.prevTop + delta;
			el.style.scrollBehavior = prevBehavior;
		}
	}, [visibleTurns.length]);

	// Pre-paint scroll to bottom when a session finishes loading or receives new output near bottom.
	useLayoutEffect(() => {
		if (findOpen) return;
		if (pendingPrependRef.current) return;
		if (sessionLoading) return;
		if (turns.length === 0) {
			initialScrolledSessionRef.current = activeSessionId;
			return;
		}
		if (initialScrolledSessionRef.current !== activeSessionId || nearBottomRef.current) {
			scrollToBottomInstant();
			initialScrolledSessionRef.current = activeSessionId;
		}
	}, [activeSessionId, sessionLoading, turns, pendingApprovals, findOpen]);

	// Ctrl+F opens the in-conversation floating find bar; Escape closes it.
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.defaultPrevented) return;
			if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
				e.preventDefault();
				setFindOpen(true);
				setTimeout(() => {
					findInputRef.current?.focus();
					findInputRef.current?.select();
				}, 20);
			} else if (e.key === "Escape" && findOpen) {
				setFindOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [findOpen]);

	useEffect(() => {
		if (!findOpen) return;
		if (matchedTurnIds.length === 0) {
			if (findCursor !== 0) setFindCursor(0);
			return;
		}
		const idx = Math.min(findCursor, matchedTurnIds.length - 1);
		if (idx !== findCursor) {
			setFindCursor(idx);
			return;
		}
		const targetId = matchedTurnIds[idx];
		const el = document.getElementById(`turn-${targetId}`);
		el?.scrollIntoView({ block: "center", behavior: "smooth" });
	}, [matchedTurnIds, findCursor, findOpen]);

	return (
		<main className="chat-stage">
			<FloatingPanelHost />
			<BrowserCard />

			{orderedSubagents.length > 0 && (
				<div className="session-agent-tabbar" id="sessionAgentTabBar" role="tablist" aria-label="主会话与子代理页签">
					<div className="session-agent-tabs-scroll">
						<button
							type="button"
							role="tab"
							id="btnMainSessionTab"
							aria-selected={!activeSubagentRunId}
							className={`session-agent-tab is-main${!activeSubagentRunId ? " is-active" : ""}`}
							title="切换到主会话对话"
							onClick={() => setActiveSubagentRunId(null)}
						>
							<span className={`session-agent-tab-dot${isStreaming ? " is-running" : " is-done"}`} />
							<Cpu size={12} strokeWidth={1.8} aria-hidden="true" style={{ opacity: 0.85, flexShrink: 0 }} />
							<span className="session-agent-tab-label">
								主会话{currentRoleProfile === "general" ? " · 总控" : ""}
							</span>
						</button>

						{visibleSubagentTabs.map(({ run, displayLabel }) => {
							const active = activeSubagentRunId === run.id;
							const prog = subagentProgress[run.id];
							return (
								<button
									key={run.id}
									type="button"
									role="tab"
									aria-selected={active}
									className={`session-agent-tab${active ? " is-active" : ""}${run.status === "running" ? " is-running" : ""}`}
									title={`${displayLabel} (${run.status})${run.model ? ` · ${run.model}` : ""} · ${run.task.slice(0, 120)}`}
									onClick={() => {
										setSubagentMenuOpen(false);
										setActiveSubagentRunId(run.id);
									}}
								>
									<span className={`session-agent-tab-dot is-${run.status}`} />
									<span className="session-agent-tab-label">{displayLabel}</span>
									{run.status === "running" && prog?.toolName && (
										<span className="session-agent-tab-tool">{prog.toolName}</span>
									)}
								</button>
							);
						})}
					</div>

					{overflowSubagentTabs.length > 0 && (
						<div className="session-agent-overflow-wrap" ref={subagentMenuRef}>
							<button
								type="button"
								id="btnSubagentOverflowMenu"
								className={`session-agent-overflow-btn${subagentMenuOpen ? " is-open" : ""}`}
								aria-expanded={subagentMenuOpen}
								aria-haspopup="menu"
								title={`展开已折叠的 ${overflowSubagentTabs.length} 个子代理`}
								onClick={() => setSubagentMenuOpen((v) => !v)}
							>
								<span>+{overflowSubagentTabs.length} 更多</span>
								<ChevronDown
									size={11}
									strokeWidth={2}
									aria-hidden="true"
									style={{ transform: subagentMenuOpen ? "rotate(180deg)" : "none", transition: "transform 120ms ease" }}
								/>
							</button>
							{subagentMenuOpen && (
								<div className="session-agent-overflow-menu" role="menu">
									<div className="session-agent-overflow-head">
										全部子代理（{orderedSubagents.length}）
									</div>
									{orderedSubagents.map(({ run, displayLabel }) => {
										const active = activeSubagentRunId === run.id;
										const prog = subagentProgress[run.id];
										return (
											<button
												key={run.id}
												type="button"
												role="menuitem"
												className={`session-agent-overflow-item${active ? " is-active" : ""}`}
												onClick={() => {
													setSubagentMenuOpen(false);
													setActiveSubagentRunId(run.id);
												}}
											>
												<span className={`session-agent-tab-dot is-${run.status}`} />
												<span className="session-agent-overflow-name">{displayLabel}</span>
												<span className="session-agent-overflow-sub">
													{run.status === "running" && prog?.toolName
														? prog.toolName
														: run.status === "completed"
															? "已完成"
															: run.status === "running"
																? "运行中"
																: "失败/中止"}
												</span>
											</button>
										);
									})}
								</div>
							)}
						</div>
					)}

					<span className={`session-agent-tabbar-meta${runningSubagentCount > 0 ? " is-live" : ""}`}>
						{runningSubagentCount > 0
							? `运行 ${runningSubagentCount}/${orderedSubagents.length}`
							: `${orderedSubagents.length} 子代理`}
					</span>
				</div>
			)}

			{activeSubagentRunId ? (
				<SubagentWindowView runId={activeSubagentRunId} />
			) : (
				<>
					{findOpen && (
				<div
					className="chat-find-bar"
					id="chatFindBar"
					role="search"
					aria-label="会话内搜索"
					style={{
						position: "absolute",
						top: 10,
						right: 16,
						zIndex: 15,
						border: "1px solid var(--border)",
						borderRadius: "var(--radius-md)",
						boxShadow: "var(--shadow-sm)",
					}}
				>
					<input
						ref={findInputRef}
						id="chatFindInput"
						className="input-control"
						style={{ width: 220 }}
						value={findQuery}
						placeholder="在当前会话中搜索消息或工具输出..."
						aria-label="在当前会话中搜索"
						onChange={(e) => {
							setFindQuery(e.target.value);
							setFindCursor(0);
						}}
					/>
					<span className="mono-sm">
						{matchedTurnIds.length === 0
							? "0 / 0"
							: `${Math.min(findCursor, matchedTurnIds.length - 1) + 1} / ${matchedTurnIds.length}`}
					</span>
					<button
						type="button"
						className="btn-xs"
						disabled={matchedTurnIds.length === 0}
						onClick={() =>
							setFindCursor((prev) => (prev - 1 + matchedTurnIds.length) % matchedTurnIds.length)
						}
					>
						上一条
					</button>
					<button
						type="button"
						className="btn-xs"
						disabled={matchedTurnIds.length === 0}
						onClick={() => setFindCursor((prev) => (prev + 1) % matchedTurnIds.length)}
					>
						下一条
					</button>
					<button type="button" id="btnCloseChatFind" className="btn-xs" onClick={() => setFindOpen(false)}>
						关闭
					</button>
				</div>
			)}

			<div className="chat-scroll" ref={listRef} onScroll={handleScroll}>
				<div
					className={`chat-column${!sessionLoading && turns.length === 0 ? " is-empty-stage" : ""}`}
					key={activeSessionId || "no-session"}
				>
					{sessionLoading && turns.length === 0 ? (
						<ChatLoadingSkeleton />
					) : turns.length === 0 ? (
						<EmptyStage
							workspaceName={workspace?.name || "默认工作区"}
							activeSession={activeSession}
							models={models}
							onOpenProviders={() => openSettings("providers")}
							onPickStarter={(prompt) => composerRef.current?.setDraft(prompt)}
						/>
					) : (
						<div className="chat-turns-stage" key={`turns-${activeSessionId || "none"}`}>
							{hiddenTurnCount > 0 && (
								<div className="chat-load-more-row">
									<button
										type="button"
										className="chat-load-more-btn"
										onClick={loadEarlierTurns}
									>
										<ChevronUp size={13} strokeWidth={1.9} aria-hidden="true" />
										<span>还有 {hiddenTurnCount} 条更早对话 · 点击或上滑加载</span>
									</button>
								</div>
							)}
							{visibleTurns.map((turn) => (
								<TurnCard
									key={turn.id}
									turn={turn}
									isFindHit={activeFindTurnId === turn.id}
									onResend={(text, images) => onSendPrompt(text, undefined, images)}
								/>
							))}
						</div>
					)}

					{pendingApprovals.map((approval) => (
						<ApprovalCard
							key={approval.approvalId}
							approval={approval}
							onSendCorrection={(text) => onSendPrompt(text, isStreaming ? "steer" : undefined)}
						/>
					))}
				</div>
			</div>

			{showJump && !findOpen && turns.length > 0 && (
				<button
					type="button"
					className="btn-secondary"
					style={{
						position: "absolute",
						right: 20,
						bottom: 166,
						zIndex: 11,
						height: 32,
						borderRadius: "var(--radius-pill)",
						padding: "0 12px",
						boxShadow: "var(--shadow-md)",
					}}
					title="回到底部"
					onClick={scrollToBottomInstant}
				>
					回到底部 ↓
				</button>
			)}

			<ComposerBox
				ref={composerRef}
				onSendPrompt={onSendPrompt}
				onAbort={onAbort}
				onCompactSession={onCompactSession}
				onNewSession={onNewSession}
				onSelectModel={onSelectModel}
				onSelectThinking={onSelectThinking}
				onSelectRoleProfile={onSelectRoleProfile}
			/>
				</>
			)}
		</main>
	);
}
