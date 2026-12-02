import { useWorkbenchStore } from "../../stores/useWorkbenchStore";

export function AppTitlebar() {
	const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen);
	const jianOpen = useWorkbenchStore((s) => s.jianOpen);
	const previewOpen = useWorkbenchStore((s) => s.previewOpen);
	const opsOpen = useWorkbenchStore((s) => s.opsOpen);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const deferredTasks = useWorkbenchStore((s) => s.deferredTasks);

	const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar);
	const toggleJian = useWorkbenchStore((s) => s.toggleJian);
	const togglePreview = useWorkbenchStore((s) => s.togglePreview);
	const toggleOps = useWorkbenchStore((s) => s.toggleOps);

	const activeSession = sessions.find((s) => s.id === activeSessionId) || null;
	const pendingAsyncCount = deferredTasks.filter((t) => t.status === "running").length;

	return (
		<header className="titlebar">
			<div className="tb-left-group">
				<button
					type="button"
					className={`tb-toggle${sidebarOpen ? " active" : ""}`}
					id="tbToggleLeft"
					title="展开/收起左侧边栏"
					onClick={toggleSidebar}
				>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
						<rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
						<line x1="9" y1="3" x2="9" y2="21" />
					</svg>
				</button>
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
					className={`tb-toggle${opsOpen ? " active" : ""}`}
					id="tbToggleOps"
					title="打开/收起独立作战图谱面板（范围设定 / 资产收集图 / 推进拓扑图 / 阶段报告）"
					onClick={toggleOps}
				>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
						<circle cx="6" cy="12" r="2.5" />
						<circle cx="18" cy="6" r="2.5" />
						<circle cx="18" cy="18" r="2.5" />
						<line x1="8.3" y1="10.9" x2="15.7" y2="7.1" />
						<line x1="8.3" y1="13.1" x2="15.7" y2="16.9" />
					</svg>
				</button>

				<button
					type="button"
					className={`tb-toggle${previewOpen ? " active" : ""}`}
					id="tbTogglePreview"
					title="展开/收起预览面板（浏览器 / 终端 / 文件编辑器）"
					onClick={togglePreview}
				>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
						<path d="M7 3.5h7l3 3v14H7z" />
						<path d="M14 3.5v3h3" />
						<path d="M9.5 11h5" />
						<path d="M9.5 14.5h5" />
					</svg>
				</button>

				<button
					type="button"
					className={`tb-toggle${jianOpen ? " active" : ""}`}
					id="tbToggleRight"
					title="展开/收起右侧工作区面板"
					onClick={toggleJian}
				>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
						<rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
						<line x1="15" y1="3" x2="15" y2="21" />
					</svg>
				</button>
			</div>
		</header>
	);
}
