import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { PromptImageAttachment, ThinkingLevel } from "../../types";
import { FloatingPanelHost } from "../panels/FloatingPanelHost";
import { ApprovalCard } from "./ApprovalCard";
import { BrowserCard } from "./BrowserCard";
import { ComposerBox, type ComposerBoxHandle } from "./ComposerBox";
import { EmptyStage } from "./EmptyStage";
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
	const pendingApprovals = useWorkbenchStore((s) => s.pendingApprovals);
	const isStreaming = useWorkbenchStore((s) => s.isStreaming);
	const openSettings = useWorkbenchStore((s) => s.openSettings);

	const workspace = workspaces.find((w) => w.id === activeWsId) || null;
	const activeSession = sessions.find((s) => s.id === activeSessionId) || null;

	const [findOpen, setFindOpen] = useState(false);
	const [findQuery, setFindQuery] = useState("");
	const [findCursor, setFindCursor] = useState(0);
	const [showJump, setShowJump] = useState(false);

	const listRef = useRef<HTMLDivElement | null>(null);
	const findInputRef = useRef<HTMLInputElement | null>(null);
	const composerRef = useRef<ComposerBoxHandle | null>(null);
	const nearBottomRef = useRef(true);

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
	}

	// Reset scroll position when switching sessions.
	useEffect(() => {
		nearBottomRef.current = true;
		setShowJump(false);
		scrollToBottomInstant();
	}, [activeSessionId]);

	// Smart auto-scroll: follow new output only while the user is near the bottom.
	useEffect(() => {
		if (findOpen) return;
		if (!nearBottomRef.current) return;
		scrollToBottomInstant();
	}, [turns, pendingApprovals, findOpen]);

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
				<div className="chat-column" key={activeSessionId || "no-session"}>
					{turns.length === 0 ? (
						<EmptyStage
							workspaceName={workspace?.name || "默认工作区"}
							activeSession={activeSession}
							models={models}
							onOpenProviders={() => openSettings("providers")}
							onPickStarter={(prompt) => composerRef.current?.setDraft(prompt)}
						/>
					) : (
						turns.map((turn) => (
							<TurnCard
								key={turn.id}
								turn={turn}
								isFindHit={activeFindTurnId === turn.id}
								onResend={(text, images) => onSendPrompt(text, undefined, images)}
							/>
						))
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
		</main>
	);
}
