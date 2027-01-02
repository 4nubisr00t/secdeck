import { useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { Download, FolderKanban } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { WorkspaceMode } from "../../types";
import { DedSecSigil } from "../dedsec/DedSecSigil";
import {
	IconArsenal,
	IconCommand,
	IconDrawer,
	IconGuideBook,
	IconModeBrowser,
	IconModeCanvas,
	IconModeChat,
	IconModeSplit,
	IconSettingsHex,
	type TacticalIconProps,
} from "../icons/SecDeckIcons";

const ICON_STROKE = 1.65;

const MODE_OPTIONS: Array<{
	mode: WorkspaceMode;
	label: string;
	title: string;
	Icon: ComponentType<TacticalIconProps>;
}> = [
	{ mode: "chat", label: "对话", title: "对话模式 · 专注主对话 (Ctrl+1)", Icon: IconModeChat },
	{ mode: "split", label: "分屏", title: "分屏模式 · 对话与画布并排 (Ctrl+2)", Icon: IconModeSplit },
	{ mode: "canvas", label: "画布", title: "画布模式 · 作战图谱全屏展开 (Ctrl+3)", Icon: IconModeCanvas },
	{ mode: "browser", label: "浏览器", title: "浏览器模式 · 人机共用 FoxProfile 视图 (Ctrl+4)", Icon: IconModeBrowser },
];

function detectMacPlatform(): boolean {
	if (typeof navigator === "undefined") return false;
	const platform = navigator.platform || "";
	const userAgent = navigator.userAgent || "";
	return /Mac|iPhone|iPad|iPod/i.test(`${platform} ${userAgent}`);
}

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
	const subagents = useWorkbenchStore((s) => s.subagents);
	const activeSubagentRunId = useWorkbenchStore((s) => s.activeSubagentRunId);
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);

	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const openExportModal = useWorkbenchStore((s) => s.openExportModal);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const setCommandPaletteOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen);

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;
	const activeSession = sessions.find((s) => s.id === activeSessionId) || null;

	const runningBackgroundCount =
		deferredTasks.filter((t) => t.status === "running").length +
		subagents.filter((r) => r.status === "running").length;
	const hasActivity = pendingApprovals.length > 0 || runningBackgroundCount > 0;
	const activityTitle =
		[
			pendingApprovals.length > 0 ? `待审批 ${pendingApprovals.length}` : "",
			runningBackgroundCount > 0 ? `推进中 ${runningBackgroundCount}` : "",
		]
			.filter(Boolean)
			.join(" · ") || "无待处理事项";
	const activityLabel =
		pendingApprovals.length > 0 ? `待审批 ${pendingApprovals.length}` : `推进中 · ${runningBackgroundCount}`;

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

	const segWrapRef = useRef<HTMLDivElement | null>(null);
	const segBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
	const [segIndicator, setSegIndicator] = useState<{ left: number; width: number; ready: boolean }>({
		left: 0,
		width: 0,
		ready: false,
	});

	useLayoutEffect(() => {
		const update = () => {
			const btn = segBtnRefs.current[workspaceMode];
			if (!btn) return;
			setSegIndicator({ left: btn.offsetLeft, width: btn.offsetWidth, ready: true });
		};
		update();
		const wrap = segWrapRef.current;
		if (!wrap || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(update);
		ro.observe(wrap);
		return () => ro.disconnect();
	}, [workspaceMode]);

	return (
		<header className="titlebar">
			<div className="tb-left-group">
				<span className="tb-brand-wrap" title="SecDeck · Security Operations Workbench">
					<DedSecSigil size="sm" />
					<span className="tb-brand">SECDECK</span>
				</span>
				{activeWorkspace && (
					<>
						<span className="tb-breadcrumb-sep" aria-hidden="true">/</span>
						<button
							type="button"
							id="tbWorkspaceChip"
							className="tb-ws-chip"
							title={`当前工作区：${activeWorkspace.name}（点击进入工作区设置）`}
							onClick={() => openSettings("workspace")}
						>
							<FolderKanban size={12.5} strokeWidth={ICON_STROKE} aria-hidden="true" />
							<span className="truncate">{activeWorkspace.name}</span>
						</button>
						<span className="tb-breadcrumb-sep" aria-hidden="true">/</span>
					</>
				)}
				<span className="tb-session-title" title={activeSession?.title || "安全智能体工作台"}>
					{activeSession?.title || "安全智能体工作台"}
				</span>
			</div>

			<div className="tb-center-group">
				<div ref={segWrapRef} className="mode-segmented" role="tablist" aria-label="工作台四态布局">
					{segIndicator.ready && (
						<span
							className="mode-seg-indicator"
							aria-hidden="true"
							style={{
								width: segIndicator.width,
								transform: `translateX(${segIndicator.left - 3}px)`,
							}}
						/>
					)}
					{MODE_OPTIONS.map((opt) => {
						const active = workspaceMode === opt.mode;
						const ModeIcon = opt.Icon;
						return (
							<button
								key={opt.mode}
								ref={(el) => {
									segBtnRefs.current[opt.mode] = el;
								}}
								type="button"
								role="tab"
								id={`modeSeg-${opt.mode}`}
								aria-selected={active}
								className={`mode-seg-btn${active ? " active" : ""}`}
								title={opt.title}
								onClick={() => setWorkspaceMode(opt.mode)}
							>
								<ModeIcon size={13.5} strokeWidth={ICON_STROKE} aria-hidden="true" />
								<span>{opt.label}</span>
							</button>
						);
					})}
				</div>
				{hasActivity && (
					<span
						className="tb-activity-capsule"
						title={activityTitle}
						aria-label={activityTitle}
						role="status"
					>
						<span className="tb-activity-dot" aria-hidden="true" />
						<span>{activityLabel}</span>
					</span>
				)}
			</div>

			<div className="tb-right-group">
				<button
					type="button"
					className="tb-toggle"
					id="tbExportLog"
					disabled={!activeSessionId && !activeSubagentRunId}
					title="导出对话日志（Markdown / PDF 打印版 / JSON / JSONL）"
					aria-label="导出对话日志"
					onClick={() => {
						if (activeSubagentRunId) {
							const run = subagents.find((r) => r.id === activeSubagentRunId);
							openExportModal({
								kind: "subagent",
								runId: activeSubagentRunId,
								role: run?.role,
								parentSessionId: activeSessionId,
							});
						} else if (activeSessionId) {
							openExportModal({
								kind: "session",
								sessionId: activeSessionId,
								title: activeSession?.title,
							});
						}
					}}
				>
					<Download size={14.5} strokeWidth={ICON_STROKE} aria-hidden="true" />
				</button>

				<button
					type="button"
					className="tb-pill tb-runtime-pill"
					id="tbOpenRuntime"
					title={`打开统一能力中心（当前启用 ${enabledPackCount} 个能力包）`}
					aria-label={`能力包 ${enabledPackCount}`}
					onClick={() => openSettings("assistants")}
				>
					<IconArsenal size={13.5} strokeWidth={ICON_STROKE} aria-hidden="true" />
					<span className="tabular-nums">{enabledPackCount}</span>
				</button>

				<button
					type="button"
					className="tb-pill tb-cmdk-pill"
					id="tbCommandPalette"
					title={`打开命令面板 (${paletteShortcutLabel})`}
					aria-label="打开命令面板"
					aria-keyshortcuts="Control+K Meta+K"
					onClick={() => setCommandPaletteOpen(true)}
				>
					<IconCommand size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />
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
					<IconDrawer size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
				</button>

				<button
					type="button"
					className="tb-toggle"
					id="tbOpenGuide"
					title="上手指南"
					aria-label="打开上手指南"
					onClick={openGuide}
				>
					<IconGuideBook size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
				</button>

				<button
					type="button"
					className="tb-toggle"
					id="tbOpenSettings"
					title="设置"
					aria-label="设置"
					onClick={() => openSettings("providers")}
				>
					<IconSettingsHex size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
				</button>
			</div>
		</header>
	);
}
