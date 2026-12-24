import type { CSSProperties } from "react";
import {
	CircleQuestionMark,
	Columns2,
	Command,
	Cpu,
	FolderKanban,
	MessageSquare,
	Network,
	PanelRight,
	Search,
	Settings,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { WorkspaceMode } from "../../types";

const ICON_STROKE = 1.65;

const MODE_OPTIONS: Array<{ mode: WorkspaceMode; label: string; title: string; Icon: LucideIcon }> = [
	{ mode: "chat", label: "对话", title: "对话模式 · 专注主对话 (Ctrl+1)", Icon: MessageSquare },
	{ mode: "split", label: "分屏", title: "分屏模式 · 对话与画布并排 (Ctrl+2)", Icon: Columns2 },
	{ mode: "canvas", label: "画布", title: "画布模式 · 作战图谱全屏展开 (Ctrl+3)", Icon: Network },
];

function detectMacPlatform(): boolean {
	if (typeof navigator === "undefined") return false;
	const platform = navigator.platform || "";
	const userAgent = navigator.userAgent || "";
	return /Mac|iPhone|iPad|iPod/i.test(`${platform} ${userAgent}`);
}

const BRAND_MARK_STYLE: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	justifyContent: "center",
	width: 21,
	height: 21,
	borderRadius: 6,
	flexShrink: 0,
	background: "linear-gradient(135deg, var(--accent), var(--cyan))",
	boxShadow: "0 0 12px rgba(var(--accent-rgb), 0.28), var(--shadow-sm)",
};

const BRAND_MARK_CORE_STYLE: CSSProperties = {
	width: 7,
	height: 7,
	borderRadius: 1.5,
	background: "var(--bg)",
	transform: "rotate(45deg)",
};

const ACTIVITY_CAPSULE_STYLE: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	gap: 6,
	height: 22,
	padding: "0 8px 0 7px",
	borderRadius: "var(--radius-pill)",
	border: "1px solid var(--border-strong)",
	background: "var(--overlay-1)",
	color: "var(--text-secondary)",
	fontSize: 10.5,
	fontWeight: 600,
	lineHeight: 1,
	whiteSpace: "nowrap",
	flexShrink: 0,
};

const BREADCRUMB_SEP_STYLE: CSSProperties = {
	color: "var(--text-muted)",
	fontSize: 11,
	lineHeight: 1,
	opacity: 0.7,
	flexShrink: 0,
};

export function AppTitlebar() {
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
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);

	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const openGuide = useWorkbenchStore((s) => s.openGuide);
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
	const activityLabel =
		pendingApprovals.length > 0 ? `待审批 ${pendingApprovals.length}` : `运行 ${runningBackgroundCount}`;

	const isMacPlatform = detectMacPlatform();
	const paletteShortcutLabel = isMacPlatform ? "⌘K" : "Ctrl K";

	const secondaryDrawerOpen = previewOpen || jianOpen;
	const toggleSecondaryDrawer = () => {
		const st = useWorkbenchStore.getState();
		if (st.previewOpen || st.jianOpen) {
			useWorkbenchStore.setState({ previewOpen: false, jianOpen: false });
		} else {
			st.openPreview("browser");
		}
	};

	const enabledPackCount = toolpacks.filter((p) => p.enabled).length;

	return (
		<header className="titlebar">
			<div className="tb-left-group">
				<span className="tb-brand-mark" style={BRAND_MARK_STYLE} aria-hidden="true">
					<span style={BRAND_MARK_CORE_STYLE} />
				</span>
				<span className="tb-brand">SecDeck</span>
				{activeWorkspace && (
					<>
						<span className="tb-breadcrumb-sep" style={BREADCRUMB_SEP_STYLE} aria-hidden="true">
							/
						</span>
						<button
							type="button"
							id="tbWorkspaceChip"
							className="tb-ws-chip"
							title={`当前工作区：${activeWorkspace.name}（点击进入工作区设置）`}
							onClick={() => openSettings("workspace")}
						>
							<FolderKanban size={12} strokeWidth={ICON_STROKE} aria-hidden="true" style={{ flexShrink: 0, opacity: 0.8 }} />
							<span className="truncate">{activeWorkspace.name}</span>
						</button>
						<span className="tb-breadcrumb-sep" style={BREADCRUMB_SEP_STYLE} aria-hidden="true">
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
						const ModeIcon = opt.Icon;
						const enabledPackCount = toolpacks.filter((p) => p.enabled).length;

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
								<ModeIcon size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
								<span>{opt.label}</span>
							</button>
						);
					})}
				</div>
				{hasActivity && (
					<span
						className="tb-activity-capsule"
						style={ACTIVITY_CAPSULE_STYLE}
						title={activityTitle}
						aria-label={activityTitle}
						role="status"
					>
						<span className="session-status-dot is-running" aria-hidden="true" style={{ width: 6, height: 6 }} />
						<span>{activityLabel}</span>
					</span>
				)}
			</div>

			<div className="tb-right-group">
				<button
					type="button"
					className="tb-runtime-pill"
					id="tbOpenRuntime"
					title="打开并发调度器、三档异构模型路由与 Trace 评测中心"
					onClick={() => openSettings("runtime")}
				>
					<Cpu size={12} strokeWidth={ICON_STROKE} aria-hidden="true" style={{ color: "var(--accent)" }} />
					<span>能力包 {enabledPackCount}</span>
				</button>

				<button
					type="button"
					className="tb-pill"
					id="tbCommandPalette"
					title={`打开命令面板 (${paletteShortcutLabel})`}
					aria-label="打开命令面板"
					aria-keyshortcuts="Control+K Meta+K"
					onClick={() => setCommandPaletteOpen(true)}
				>
					{detectMacPlatform() ? (
						<Command size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
					) : (
						<Search size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
					)}
					<span>{paletteShortcutLabel}</span>
				</button>

				<button
					type="button"
					className={`tb-toggle${secondaryDrawerOpen ? " active" : ""}`}
					id="tbToggleDrawer"
					title="终端 / 文件 / 浏览器实用抽屉"
					aria-label="切换实用抽屉"
					aria-pressed={secondaryDrawerOpen}
					onClick={toggleSecondaryDrawer}
				>
					<PanelRight size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
				</button>

				<button
					type="button"
					className="tb-toggle"
					id="tbOpenGuide"
					title="上手指南"
					aria-label="打开上手指南"
					onClick={openGuide}
				>
					<CircleQuestionMark size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
				</button>

				<button
					type="button"
					className="tb-toggle"
					id="tbOpenSettings"
					title="设置"
					aria-label="设置"
					onClick={() => openSettings("providers")}
				>
					<Settings size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
				</button>
			</div>
		</header>
	);
}
