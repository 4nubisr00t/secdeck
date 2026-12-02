import { useWorkbenchStore } from "../../stores/useWorkbenchStore";

export function AppTitlebar() {
	const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen);
	const jianOpen = useWorkbenchStore((s) => s.jianOpen);
	const previewOpen = useWorkbenchStore((s) => s.previewOpen);
	const opsOpen = useWorkbenchStore((s) => s.opsOpen);
	const guideOpen = useWorkbenchStore((s) => s.guideOpen);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const deferredTasks = useWorkbenchStore((s) => s.deferredTasks);

	const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar);
	const toggleJian = useWorkbenchStore((s) => s.toggleJian);
	const togglePreview = useWorkbenchStore((s) => s.togglePreview);
	const toggleOps = useWorkbenchStore((s) => s.toggleOps);
	const toggleGuide = useWorkbenchStore((s) => s.toggleGuide);
	const openSettings = useWorkbenchStore((s) => s.openSettings);

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;
	const activeSession = sessions.find((s) => s.id === activeSessionId) || null;
	const pendingAsyncCount = deferredTasks.filter((t) => t.status === "running").length;

	return (
		<header className="titlebar">
			<div className="tb-left-group">
				<button
					type="button"
					className={`tb-toggle${sidebarOpen ? " active" : ""}`}
					id="tbToggleLeft"
					title="展开/收起左侧工作台"
					onClick={toggleSidebar}
				>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
						<rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
						<line x1="9" y1="3" x2="9" y2="21" />
					</svg>
				</button>
				<span className="tb-brand">SecDeck</span>
				{activeWorkspace && (
					<button
						type="button"
						id="tbWorkspaceChip"
						className="tb-ws-chip"
						title={`当前工作区：${activeWorkspace.name}（点击进入工作区设置）`}
						onClick={() => openSettings("workspace")}
					>
						{activeWorkspace.name}
					</button>
				)}
			</div>

			<div className="tb-center-group">
				<span className="tb-session-title" title={activeSession?.title || "安全智能体工作台"}>
					{activeSession?.title || "安全智能体工作台"}
				</span>
				{pendingAsyncCount > 0 && <span className="badge warn">后台任务：{pendingAsyncCount}</span>}
			</div>

			<div className="tb-right-group">
				<button
					type="button"
					className={`tb-pill${opsOpen ? " active" : ""}`}
					id="tbToggleOps"
					title="打开/收起独立作战图谱面板（范围设定 / 资产收集图 / 推进拓扑图 / 阶段报告）"
					onClick={toggleOps}
				>
					<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
						<circle cx="6" cy="12" r="2.5" />
						<circle cx="18" cy="6" r="2.5" />
						<circle cx="18" cy="18" r="2.5" />
						<line x1="8.3" y1="10.9" x2="15.7" y2="7.1" />
						<line x1="8.3" y1="13.1" x2="15.7" y2="16.9" />
					</svg>
					<span>作战图谱</span>
				</button>

				<button
					type="button"
					className={`tb-pill${previewOpen ? " active" : ""}`}
					id="tbTogglePreview"
					title="打开/收起预览窗格（内置浏览器 / PTY 终端 / 文件编辑器）"
					onClick={togglePreview}
				>
					<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
						<path d="M7 3.5h7l3 3v14H7z" />
						<path d="M14 3.5v3h3" />
						<path d="M9.5 11h5" />
						<path d="M9.5 14.5h5" />
					</svg>
					<span>预览</span>
				</button>

				<button
					type="button"
					className={`tb-pill${jianOpen ? " active" : ""}`}
					id="tbToggleRight"
					title="打开/收起右侧工作区文件与监控栏"
					onClick={toggleJian}
				>
					<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
						<rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
						<line x1="15" y1="3" x2="15" y2="21" />
					</svg>
					<span>工作区</span>
				</button>

				<button
					type="button"
					className={`tb-pill${guideOpen ? " active" : ""}`}
					id="tbOpenGuide"
					title="打开上手指南与核心概念速查 (/help)"
					onClick={toggleGuide}
				>
					<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
						<circle cx="12" cy="12" r="10" />
						<path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
						<line x1="12" y1="17" x2="12.01" y2="17" />
					</svg>
					<span>新手指南</span>
				</button>
			</div>
		</header>
	);
}
