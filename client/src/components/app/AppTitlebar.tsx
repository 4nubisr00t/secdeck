import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { WorkspaceMode } from "../../types";

const MODE_OPTIONS: Array<{ mode: WorkspaceMode; label: string; title: string }> = [
	{ mode: "chat", label: "对话", title: "对话模式 · 专注主对话 (Ctrl+1)" },
	{ mode: "split", label: "分屏", title: "分屏模式 · 对话与画布并排 (Ctrl+2)" },
	{ mode: "canvas", label: "画布", title: "画布模式 · 作战图谱全屏展开 (Ctrl+3)" },
];

export function AppTitlebar() {
	const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen);
	const previewOpen = useWorkbenchStore((s) => s.previewOpen);
	const jianOpen = useWorkbenchStore((s) => s.jianOpen);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const deferredTasks = useWorkbenchStore((s) => s.deferredTasks);
	const pendingApprovals = useWorkbenchStore((s) => s.pendingApprovals);
	const workflows = useWorkbenchStore((s) => s.workflows);
	const subagents = useWorkbenchStore((s) => s.subagents);

	const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const setCommandPaletteOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen);

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;
	const activeSession = sessions.find((s) => s.id === activeSessionId) || null;

	const runningBackgroundCount =
		deferredTasks.filter((t) => t.status === "running").length +
		workflows.filter((w) => w.status === "running").length +
		subagents.filter((r) => r.status === "running").length;
	const hasActivity = pendingApprovals.length > 0 || runningBackgroundCount > 0;
	const activityTitle =
		[
			pendingApprovals.length > 0 ? `待审批 ${pendingApprovals.length}` : "",
			runningBackgroundCount > 0 ? `运行中 ${runningBackgroundCount}` : "",
		]
			.filter(Boolean)
			.join(" · ") || "无待处理事项";

	const secondaryDrawerOpen = previewOpen || jianOpen;
	const toggleSecondaryDrawer = () => {
		const st = useWorkbenchStore.getState();
		if (st.previewOpen || st.jianOpen) {
			useWorkbenchStore.setState({ previewOpen: false, jianOpen: false });
		} else {
			st.openPreview("browser");
		}
	};

	return (
		<header className="titlebar">
			<div className="tb-left-group">
				<button
					type="button"
					className={`tb-toggle${sidebarOpen ? " active" : ""}`}
					id="tbToggleLeft"
					title={sidebarOpen ? "收起侧边栏 (Ctrl+B)" : "展开侧边栏 (Ctrl+B)"}
					aria-pressed={sidebarOpen}
					onClick={toggleSidebar}
				>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
						<rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
						<line x1="9" y1="3" x2="9" y2="21" />
					</svg>
				</button>
				<span className="tb-brand">SecDeck</span>
				{activeWorkspace && (
					<>
						<button
							type="button"
							id="tbWorkspaceChip"
							className="tb-ws-chip"
							title={`当前工作区：${activeWorkspace.name}（点击进入工作区设置）`}
							onClick={() => openSettings("workspace")}
						>
							{activeWorkspace.name}
						</button>
						<span className="tb-breadcrumb-sep" aria-hidden="true" style={{ color: "var(--text-muted)", fontSize: 11 }}>
							/
						</span>
					</>
				)}
				<span className="tb-session-title" title={activeSession?.title || "安全智能体工作台"}>
					{activeSession?.title || "安全智能体工作台"}
				</span>
			</div>

			<div className="tb-center-group">
				<div className="mode-segmented" role="tablist" aria-label="工作台三态布局">
					{MODE_OPTIONS.map((opt) => {
						const active = workspaceMode === opt.mode;
						return (
							<button
								key={opt.mode}
								type="button"
								role="tab"
								id={`modeSeg-${opt.mode}`}
								aria-selected={active}
								className={`mode-seg-btn${active ? " active" : ""}`}
								title={opt.title}
								onClick={() => setWorkspaceMode(opt.mode)}
							>
								{opt.mode === "chat" && (
									<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
										<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
									</svg>
								)}
								{opt.mode === "split" && (
									<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
										<rect x="3" y="4" width="18" height="16" rx="2" />
										<line x1="12" y1="4" x2="12" y2="20" />
									</svg>
								)}
								{opt.mode === "canvas" && (
									<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
										<circle cx="6" cy="12" r="2.5" />
										<circle cx="18" cy="6" r="2.5" />
										<circle cx="18" cy="18" r="2.5" />
										<line x1="8.3" y1="10.9" x2="15.7" y2="7.1" />
										<line x1="8.3" y1="13.1" x2="15.7" y2="16.9" />
									</svg>
								)}
								<span>{opt.label}</span>
							</button>
						);
					})}
				</div>
				{hasActivity && (
					<span
						className="status-dot warn"
						title={activityTitle}
						aria-label={activityTitle}
						role="status"
					/>
				)}
			</div>

			<div className="tb-right-group">
				<button
					type="button"
					className="tb-pill"
					id="tbCommandPalette"
					title="打开命令面板 (Ctrl/Cmd+K)"
					onClick={() => setCommandPaletteOpen(true)}
				>
					<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
						<rect x="2" y="4" width="20" height="16" rx="2" />
						<path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M18 12h.01M10 12h4" />
					</svg>
					<span>⌘K</span>
				</button>

				<button
					type="button"
					className={`tb-toggle${secondaryDrawerOpen ? " active" : ""}`}
					id="tbToggleDrawer"
					title="终端 / 文件 / 浏览器辅助抽屉"
					aria-pressed={secondaryDrawerOpen}
					onClick={toggleSecondaryDrawer}
				>
					<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
						<rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
						<line x1="15" y1="3" x2="15" y2="21" />
					</svg>
				</button>

				<button
					type="button"
					className="tb-toggle"
					id="tbOpenSettings"
					title="系统设置"
					onClick={() => openSettings("providers")}
				>
					<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
						<circle cx="12" cy="12" r="3" />
						<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
					</svg>
				</button>
			</div>
		</header>
	);
}
