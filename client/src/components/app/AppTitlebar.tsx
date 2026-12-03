import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { PentestPhase } from "../../types";

const PHASE_SHORT_LABEL: Record<PentestPhase, string> = {
	recon: "① 信息收集",
	attack_surface: "② 攻击面",
	exploitation: "③ 定向验证",
	verification: "④ 独立复核",
	reporting: "⑤ 报告交付",
};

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
	const pendingApprovals = useWorkbenchStore((s) => s.pendingApprovals);
	const workflows = useWorkbenchStore((s) => s.workflows);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);

	const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar);
	const toggleJian = useWorkbenchStore((s) => s.toggleJian);
	const togglePreview = useWorkbenchStore((s) => s.togglePreview);
	const toggleOps = useWorkbenchStore((s) => s.toggleOps);
	const openOps = useWorkbenchStore((s) => s.openOps);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const toggleGuide = useWorkbenchStore((s) => s.toggleGuide);
	const openSettings = useWorkbenchStore((s) => s.openSettings);

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;
	const activeSession = sessions.find((s) => s.id === activeSessionId) || null;
	const runningBgCount =
		deferredTasks.filter((t) => t.status === "running").length +
		workflows.filter((w) => w.status === "running").length +
		subagents.filter((r) => r.status === "running").length;
	const currentPhase: PentestPhase = opsGraph?.currentPhase || "recon";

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
						<button
							type="button"
							id="tbPhaseChip"
							className="btn-xs"
							title="当前渗透推进阶段（点击打开作战图谱切换或启动五阶段流程）"
							onClick={() => openOps("all")}
						>
							{PHASE_SHORT_LABEL[currentPhase]}
						</button>
					</>
				)}
			</div>

			<div className="tb-center-group">
				<span className="tb-session-title" title={activeSession?.title || "安全智能体工作台"}>
					{activeSession?.title || "安全智能体工作台"}
				</span>
				{pendingApprovals.length > 0 && (
					<span className="badge danger" title="有待确认的工具执行审批，请在主对话区处理">
						待审批 {pendingApprovals.length}
					</span>
				)}
				{runningBgCount > 0 && (
					<button
						type="button"
						className="btn-xs"
						style={{ borderColor: "var(--warn)", color: "var(--warn)" }}
						title="点击查看运行中的工作流与子代理"
						onClick={() => togglePanel("workflows")}
					>
						运行中 {runningBgCount}
					</button>
				)}
			</div>

			<div className="tb-right-group">
				<button
					type="button"
					className={`tb-pill${opsOpen ? " active" : ""}`}
					id="tbToggleOps"
					title="打开/收起作战图谱（五阶段推进 / 范围设定 / 资产与漏洞拓扑）"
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
					{opsGraph && (opsGraph.stats.assetsTotal > 0 || opsGraph.stats.findingsConfirmed > 0) && (
						<span className={`badge ${opsGraph.stats.findingsConfirmed > 0 ? "danger" : ""}`} style={{ marginLeft: "2px" }}>
							{opsGraph.stats.assetsTotal}/{opsGraph.stats.findingsConfirmed}
						</span>
					)}
				</button>

				<button
					type="button"
					className={`tb-pill${previewOpen ? " active" : ""}`}
					id="tbTogglePreview"
					title="打开/收起预览窗格（浏览器 / 终端 / 编辑器）"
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
					title="打开/收起右侧文件树与检查点栏"
					onClick={toggleJian}
				>
					<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
						<rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
						<line x1="15" y1="3" x2="15" y2="21" />
					</svg>
					<span>文件</span>
				</button>

				<button
					type="button"
					className={`tb-toggle${guideOpen ? " active" : ""}`}
					id="tbOpenGuide"
					title="新手上手指南与快捷键 (/help)"
					onClick={toggleGuide}
				>
					<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
						<circle cx="12" cy="12" r="10" />
						<path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
						<line x1="12" y1="17" x2="12.01" y2="17" />
					</svg>
				</button>
			</div>
		</header>
	);
}
