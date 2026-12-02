import { useCallback, useEffect, useRef } from "react";
import { api } from "./api";
import { AppTitlebar } from "./components/app/AppTitlebar";
import { ChatSidebar } from "./components/app/ChatSidebar";
import { ChatPage } from "./components/chat/ChatPage";
import { RegionalErrorBoundary } from "./components/common/ErrorBoundary";
import { QuickStartGuideModal } from "./components/guide/QuickStartGuideModal";
import { OpsGraphPanel } from "./components/ops/OpsGraphPanel";
import { PreviewPanel } from "./components/preview/PreviewPanel";
import { WorkspaceCompanionRail } from "./components/right-workspace/WorkspaceCompanionRail";
import { NewSessionModal } from "./components/session/NewSessionModal";
import { SettingsModalShell } from "./components/settings/SettingsModalShell";
import { usePanelResize } from "./hooks/usePanelResize";
import { useWorkbenchStore } from "./stores/useWorkbenchStore";
import type { PromptImageAttachment, ThinkingLevel } from "./types";

export function App() {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const opsOpen = useWorkbenchStore((s) => s.opsOpen);
	const opsFullscreen = useWorkbenchStore((s) => s.opsFullscreen);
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
		document.documentElement.dataset.theme = "midnight";
		initLoad().catch((err) => {
			showToast(`初始化失败：${err instanceof Error ? err.message : String(err)}`);
		});
	}, [initLoad, showToast]);

	useEffect(() => {
		if (!activeSessionId) {
			resetSessionRuntimeState();
			return;
		}

		const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
		const socket = new WebSocket(`${proto}//${window.location.host}/ws?sessionId=${encodeURIComponent(activeSessionId)}`);
		wsRef.current = socket;

		socket.onopen = () => setWsConnected(true);
		socket.onclose = () => setWsConnected(false);
		socket.onmessage = (ev) => {
			const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
			handleWsMessage(msg);
		};

		return () => {
			socket.close();
			wsRef.current = null;
		};
	}, [activeSessionId, handleWsMessage, resetSessionRuntimeState, setWsConnected]);

	const sendWs = useCallback((payload: unknown) => {
		if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
			wsRef.current.send(JSON.stringify(payload));
		}
	}, []);

	async function handleCreateSession() {
		openNewSessionModal();
	}

	async function handleForkSession(sessionId: string) {
		const res = await api.forkSession(sessionId);
		setSessions((prev) => [res.session, ...prev]);
		selectSession(res.session.id);
		showToast(`已派生分支会话：${res.session.title}`);
	}

	async function handleDeleteSession(sessionId: string) {
		await api.deleteSession(sessionId);
		if (!activeWsId) return;
		const res = await api.listSessions(activeWsId);
		setSessions(() => res.sessions);
		if (activeSessionId === sessionId) {
			selectSession(res.sessions[0]?.id || null);
		}
	}

	function handleSendPrompt(text: string, mode?: "steer" | "followUp", images?: PromptImageAttachment[]) {
		if (!mode) {
			appendUserTurn(text, images);
		}
		sendWs({
			type: mode || "prompt",
			text,
			...(images && images.length > 0 ? { images: images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType })) } : {}),
		});
	}

	return (
		<div className="app-shell">
			<AppTitlebar />

			<div className={opsOpen && opsFullscreen ? "app ops-fullscreen" : "app"}>
				<RegionalErrorBoundary region="侧边栏" resetKeys={[activeWsId]}>
					<ChatSidebar
						onNewSession={handleCreateSession}
						onForkSession={handleForkSession}
						onCompactSession={() => sendWs({ type: "compact" })}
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
						onSelectThinking={(level: ThinkingLevel) => sendWs({ type: "set_thinking_level", level })}
						onSelectRoleProfile={(profileId: string) => sendWs({ type: "set_role_profile", profileId })}
					/>
				</RegionalErrorBoundary>

				<RegionalErrorBoundary region="作战图谱" resetKeys={[activeWsId]}>
					<OpsGraphPanel onStartResize={(e) => startResize("ops", e)} />
				</RegionalErrorBoundary>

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

			{toast && <div className="toast-bar">{toast}</div>}
		</div>
	);
}
