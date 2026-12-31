import { useCallback, useEffect, useRef } from "react";
import { api, ensureClientAuthToken, refreshClientAuthToken } from "./api";
import { AppTitlebar } from "./components/app/AppTitlebar";
import { ChatSidebar } from "./components/app/ChatSidebar";
import { ChatPage } from "./components/chat/ChatPage";
import { CommandPalette } from "./components/common/CommandPalette";
import { RegionalErrorBoundary } from "./components/common/ErrorBoundary";
import { QuickStartGuideModal } from "./components/guide/QuickStartGuideModal";
import { OpsGraphPanel } from "./components/ops/OpsGraphPanel";
import { PreviewPanel } from "./components/preview/PreviewPanel";
import { WorkspaceCompanionRail } from "./components/right-workspace/WorkspaceCompanionRail";
import { ExportLogModal } from "./components/session/ExportLogModal";
import { FolderPickerModal } from "./components/session/FolderPickerModal";
import { NewSessionModal } from "./components/session/NewSessionModal";
import { SettingsModalShell } from "./components/settings/SettingsModalShell";
import { usePanelResize } from "./hooks/usePanelResize";
import { useWorkbenchStore } from "./stores/useWorkbenchStore";
import type { PromptImageAttachment, ThinkingLevel } from "./types";

const WS_INITIAL_RECONNECT_MS = 1000;
const WS_MAX_RECONNECT_MS = 15000;
const SPLIT_SIDEBAR_COLLAPSE_BELOW = 1400;

export function App() {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const theme = useWorkbenchStore((s) => s.theme);
	const toast = useWorkbenchStore((s) => s.toast);

	const initLoad = useWorkbenchStore((s) => s.initLoad);
	const setWsConnected = useWorkbenchStore((s) => s.setWsConnected);
	const resetSessionRuntimeState = useWorkbenchStore((s) => s.resetSessionRuntimeState);
	const handleWsMessage = useWorkbenchStore((s) => s.handleWsMessage);
	const appendUserTurn = useWorkbenchStore((s) => s.appendUserTurn);
	const setSessions = useWorkbenchStore((s) => s.setSessions);
	const selectSession = useWorkbenchStore((s) => s.selectSession);
	const openNewSessionModal = useWorkbenchStore((s) => s.openNewSessionModal);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const wsRef = useRef<WebSocket | null>(null);
	const { startResize } = usePanelResize();

	useEffect(() => {
		initLoad().catch((err) => {
			showToast(`初始化失败：${err instanceof Error ? err.message : String(err)}`);
		});
	}, [initLoad, showToast]);

	// Theme is owned by the store (loaded from /api/preferences); never hardcode a fixed theme here.
	useEffect(() => {
		document.documentElement.dataset.theme = theme;
	}, [theme]);

	// Auto-collapse the sidebar when entering/sizing into split mode on a narrow viewport so the two panes never squeeze.
	useEffect(() => {
		const guardSplitViewport = () => {
			if (typeof window === "undefined") return;
			if (window.innerWidth >= SPLIT_SIDEBAR_COLLAPSE_BELOW) return;
			const st = useWorkbenchStore.getState();
			if (st.workspaceMode === "split" && st.sidebarOpen) {
				st.toggleSidebar();
			}
		};
		guardSplitViewport();
		window.addEventListener("resize", guardSplitViewport);
		return () => window.removeEventListener("resize", guardSplitViewport);
	}, [workspaceMode]);

	// Global shell shortcuts: Ctrl/Cmd+K command palette, Ctrl+1/2/3/4 layout modes, Ctrl+B sidebar.
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
			const key = e.key.toLowerCase();
			const st = useWorkbenchStore.getState();
			if (key === "k") {
				e.preventDefault();
				if (st.guideOpen) return;
				st.toggleCommandPalette();
				return;
			}
			if (key === "b") {
				e.preventDefault();
				st.toggleSidebar();
				return;
			}
			if (key === "1") {
				e.preventDefault();
				st.setWorkspaceMode("chat");
				return;
			}
			if (key === "2") {
				e.preventDefault();
				st.setWorkspaceMode("split");
				return;
			}
			if (key === "3") {
				e.preventDefault();
				st.setWorkspaceMode("canvas");
				return;
			}
			if (key === "4") {
				e.preventDefault();
				st.setWorkspaceMode("browser");
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	useEffect(() => {
		// Restore cached turns immediately or enter skeleton loading state on session switch
		// so EmptyStage never flashes while a long conversation is loading.
		resetSessionRuntimeState(activeSessionId);
		if (!activeSessionId) {
			setWsConnected(false);
			return;
		}

		let disposed = false;
		let reconnectAttempt = 0;
		let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
		let currentSocket: WebSocket | null = null;

		const connect = async () => {
			if (disposed) return;
			const token =
				reconnectAttempt > 0
					? (await refreshClientAuthToken()) ?? (await ensureClientAuthToken())
					: await ensureClientAuthToken();
			if (disposed) return;
			const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
			const tokenQuery = token ? `&token=${encodeURIComponent(token)}` : "";
			const lastSeq = reconnectAttempt > 0 ? useWorkbenchStore.getState().workspaceEventSeq : 0;
			const seqQuery = lastSeq > 0 ? `&sinceSeq=${lastSeq}` : "";
			const socket = new WebSocket(
				`${proto}//${window.location.host}/ws?sessionId=${encodeURIComponent(activeSessionId)}${tokenQuery}${seqQuery}`,
			);
			currentSocket = socket;
			wsRef.current = socket;

			socket.onopen = () => {
				if (disposed || wsRef.current !== socket) return;
				const wasReconnecting = reconnectAttempt > 0;
				reconnectAttempt = 0;
				setWsConnected(true);
				if (wasReconnecting) {
					showToast("会话连接已恢复");
				}
			};

			socket.onclose = () => {
				if (wsRef.current === socket) {
					wsRef.current = null;
					setWsConnected(false);
				}
				if (disposed) return;
				const delay = Math.min(WS_MAX_RECONNECT_MS, WS_INITIAL_RECONNECT_MS * 2 ** reconnectAttempt);
				reconnectAttempt += 1;
				reconnectTimer = setTimeout(() => {
					void connect();
				}, delay);
			};

			socket.onerror = () => {
				// Let onclose handle exponential-backoff reconnect cleanly
			};

			socket.onmessage = (ev) => {
				if (disposed || wsRef.current !== socket) return;
				try {
					const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
					handleWsMessage(msg);
				} catch {
					/* ignore malformed frame */
				}
			};
		};

		void connect();

		return () => {
			disposed = true;
			if (reconnectTimer) {
				clearTimeout(reconnectTimer);
				reconnectTimer = null;
			}
			if (currentSocket) {
				currentSocket.onclose = null;
				currentSocket.close();
			}
			if (wsRef.current === currentSocket) {
				wsRef.current = null;
			}
			setWsConnected(false);
		};
	}, [activeSessionId, handleWsMessage, resetSessionRuntimeState, setWsConnected, showToast]);

	const sendWs = useCallback(
		(payload: unknown, silent = false): boolean => {
			if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
				wsRef.current.send(JSON.stringify(payload));
				return true;
			}
			if (!silent) {
				showToast("会话连接已断开，正在自动重连，请稍后重试");
			}
			return false;
		},
		[showToast],
	);

	async function handleCreateSession() {
		openNewSessionModal();
	}

	async function handleForkSession(sessionId: string) {
		try {
			const res = await api.forkSession(sessionId);
			setSessions((prev) => [res.session, ...prev]);
			selectSession(res.session.id);
			showToast(`已派生分支会话：${res.session.title}`);
		} catch (err) {
			showToast(`派生分支失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleDeleteSession(sessionId: string) {
		try {
			await api.deleteSession(sessionId);
			if (!activeWsId) return;
			const res = await api.listSessions(activeWsId);
			setSessions(() => res.sessions);
			if (activeSessionId === sessionId) {
				selectSession(res.sessions[0]?.id || null);
			}
		} catch (err) {
			showToast(`删除会话失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	const handleExportSession = useCallback(
		async (sessionId?: string) => {
			const st = useWorkbenchStore.getState();
			const targetId = sessionId || st.activeSessionId;
			if (!targetId) {
				showToast("当前没有可导出的会话");
				return;
			}
			const row =
				st.sessions.find((s) => s.id === targetId) ||
				Object.values(st.sessionsByWorkspace)
					.flat()
					.find((s) => s.id === targetId);
			st.openExportModal({
				kind: "session",
				sessionId: targetId,
				title: row?.title,
			});
		},
		[showToast],
	);

	function handleSelectRoleProfile(profileId: string) {
		const prev = useWorkbenchStore.getState().currentRoleProfile;
		if (prev === profileId) return;
		useWorkbenchStore.setState({ currentRoleProfile: profileId });
		const sent = sendWs({ type: "set_role_profile", profileId });
		if (!sent) {
			useWorkbenchStore.setState({ currentRoleProfile: prev });
		}
	}

	function handleSendPrompt(text: string, mode?: "steer" | "followUp", images?: PromptImageAttachment[]) {
		const sent = sendWs({
			type: mode || "prompt",
			text,
			...(images && images.length > 0
				? { images: images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType })) }
				: {}),
		});
		if (!sent) return;
		appendUserTurn(mode === "steer" ? `[插话纠偏] ${text}` : text, images);
	}

	return (
		<div className="app-shell">
			<AppTitlebar />

			<div className="app-stage" data-mode={workspaceMode}>
				<RegionalErrorBoundary region="侧边栏" resetKeys={[activeWsId]}>
					<ChatSidebar
						onNewSession={handleCreateSession}
						onForkSession={handleForkSession}
						onCompactSession={() => sendWs({ type: "compact" })}
						onExportSession={handleExportSession}
						onDeleteSession={handleDeleteSession}
						onStartResize={(e) => startResize("sidebar", e)}
					/>
				</RegionalErrorBoundary>

				<RegionalErrorBoundary region="主对话区" resetKeys={[activeSessionId]}>
					<ChatPage
						onSendPrompt={handleSendPrompt}
						onAbort={() => sendWs({ type: "abort" })}
						onCompactSession={() => sendWs({ type: "compact" })}
						onNewSession={handleCreateSession}
						onSelectModel={(provider, modelId) => sendWs({ type: "set_model", provider, modelId })}
						onSelectThinking={(level: ThinkingLevel) => {
							useWorkbenchStore.setState({ thinkingLevel: level });
							sendWs({ type: "set_thinking_level", level });
						}}
						onSelectRoleProfile={handleSelectRoleProfile}
					/>
				</RegionalErrorBoundary>

				{workspaceMode === "split" && (
					<div
						className="split-resizer"
						role="separator"
						aria-orientation="vertical"
						aria-label="调整对话与画布分屏比例"
						onMouseDown={(e) => startResize("ops", e)}
					/>
				)}

				<RegionalErrorBoundary region="作战图谱" resetKeys={[activeWsId]}>
					<OpsGraphPanel onStartResize={(e) => startResize("ops", e)} />
				</RegionalErrorBoundary>

				{/* Secondary utility drawers: only rendered as right-side overlays when explicitly opened. */}
				<RegionalErrorBoundary region="预览工作区" resetKeys={[activeWsId]}>
					<PreviewPanel onStartResize={(e) => startResize("preview", e)} />
				</RegionalErrorBoundary>

				<RegionalErrorBoundary region="右侧伴随面板" resetKeys={[activeWsId]}>
					<WorkspaceCompanionRail onStartResize={(e) => startResize("jian", e)} />
				</RegionalErrorBoundary>
			</div>

			<RegionalErrorBoundary region="系统设置">
				<SettingsModalShell />
			</RegionalErrorBoundary>

			<RegionalErrorBoundary region="新手指南">
				<QuickStartGuideModal />
			</RegionalErrorBoundary>

			<RegionalErrorBoundary region="开局装配台">
				<NewSessionModal />
			</RegionalErrorBoundary>

			<RegionalErrorBoundary region="文件夹选择器">
				<FolderPickerModal />
			</RegionalErrorBoundary>

			<RegionalErrorBoundary region="导出日志">
				<ExportLogModal />
			</RegionalErrorBoundary>

			<RegionalErrorBoundary region="命令面板">
				<CommandPalette
					onNewSession={handleCreateSession}
					onCompactSession={() => sendWs({ type: "compact" })}
					onSelectModel={(provider, modelId) => sendWs({ type: "set_model", provider, modelId })}
					onSelectRoleProfile={handleSelectRoleProfile}
					onExportSession={handleExportSession}
				/>
			</RegionalErrorBoundary>

			{toast && <div className="toast-bar">{toast}</div>}
		</div>
	);
}
