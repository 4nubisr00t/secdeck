import { useEffect, useState } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { WorkspaceMode } from "../../types";

function SectionIcon({ path }: { path: string }) {
	return (
		<span className="settings-section-icon">
			<svg
				width="14"
				height="14"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.7"
				strokeLinecap="round"
				strokeLinejoin="round"
				dangerouslySetInnerHTML={{ __html: path }}
			/>
		</span>
	);
}

const THEME_OPTIONS = [
	{
		id: "dark" as const,
		title: "暗色 Dark",
		desc: "深潜暗色界面，适合长时间安全分析与夜间值守。",
	},
	{
		id: "light" as const,
		title: "浅色 Light",
		desc: "高对比浅色界面，适合明亮环境与文档审阅。",
	},
];

const LAYOUT_OPTIONS: Array<{
	id: WorkspaceMode;
	label: string;
	desc: string;
	shortcut: string;
	iconPath: string;
}> = [
	{
		id: "chat",
		label: "对话 Chat",
		desc: "专注对话流，侧栏 + 主对话区。",
		shortcut: "Ctrl+1",
		iconPath:
			'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10"/><path d="M7 13h7"/>',
	},
	{
		id: "split",
		label: "分屏 Split",
		desc: "对话与作战图谱左右分屏，实时联动。",
		shortcut: "Ctrl+2",
		iconPath:
			'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
	},
	{
		id: "canvas",
		label: "画布 Canvas",
		desc: "以画布为主视觉，全屏展开 Ops Graph。",
		shortcut: "Ctrl+3",
		iconPath:
			'<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><circle cx="15" cy="14" r="1.5"/><path d="M9.5 9.5l4 4"/>',
	},
];

const LAYOUT_LABELS: Record<WorkspaceMode, string> = {
	chat: "对话 Chat",
	split: "分屏 Split",
	canvas: "画布 Canvas",
};

const SHORTCUTS = [
	{ keys: ["Ctrl+K"], title: "打开命令面板", desc: "搜索命令、工作区与快捷操作" },
	{
		keys: ["Ctrl+1/2/3"],
		title: "切换布局模式",
		desc: "对话 Chat / 分屏 Split / 画布 Canvas",
	},
	{ keys: ["Ctrl+B"], title: "展开或收起侧栏", desc: "快速释放主工作区空间" },
	{ keys: ["Ctrl+F"], title: "搜索当前对话", desc: "定位会话内的消息关键词" },
];

export function GeneralSettingsTab() {
	const theme = useWorkbenchStore((s) => s.theme);
	const setTheme = useWorkbenchStore((s) => s.setTheme);
	const resetLayout = useWorkbenchStore((s) => s.resetLayout);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [defaultLayoutMode, setDefaultLayoutMode] = useState<WorkspaceMode>("chat");
	const [layoutSaving, setLayoutSaving] = useState<WorkspaceMode | null>(null);

	useEffect(() => {
		let cancelled = false;
		api.getPreferences()
			.then((res) => {
				if (cancelled) return;
				const mode = res.preferences?.defaultLayoutMode;
				if (mode === "chat" || mode === "split" || mode === "canvas") {
					setDefaultLayoutMode(mode);
				}
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []);

	async function handleSelectLayoutMode(mode: WorkspaceMode) {
		if (layoutSaving) return;
		setLayoutSaving(mode);
		try {
			const res = await api.savePreferences({ defaultLayoutMode: mode });
			const savedMode = res.preferences?.defaultLayoutMode;
			setDefaultLayoutMode(
				savedMode === "chat" || savedMode === "split" || savedMode === "canvas"
					? savedMode
					: mode,
			);
			showToast(`默认首屏布局已保存：${LAYOUT_LABELS[mode]}`);
		} catch (err) {
			showToast(`保存默认布局失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setLayoutSaving(null);
		}
	}

	return (
		<>
			<section className="settings-section-card" id="generalAppearanceCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon path='<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="M4.93 4.93l1.41 1.41"/><path d="M17.66 17.66l1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="M4.93 19.07l1.41-1.41"/><path d="M17.66 6.34l1.41-1.41"/>' />
						<span>外观主题切换</span>
					</div>
					<span className={`badge ${theme === "light" ? "info" : "ok"}`}>
						当前：{theme === "light" ? "浅色 Light" : "暗色 Dark"}
					</span>
				</div>
				<div className="settings-section-desc">
					调用主题令牌即时切换界面观感并自动持久化到本地偏好；所有卡片、代码与画布将同步更新。
				</div>

				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
						gap: "12px",
					}}
				>
					{THEME_OPTIONS.map((opt) => {
						const active = theme === opt.id;
						return (
							<button
								key={opt.id}
								type="button"
								id={`btnSelectTheme-${opt.id}`}
								aria-pressed={active}
								className="settings-section-card"
								style={{
									textAlign: "left",
									padding: "12px",
									gap: "10px",
									cursor: "pointer",
									borderColor: active ? "var(--accent)" : undefined,
									background: active ? "var(--accent-soft)" : undefined,
									boxShadow: active ? "0 0 0 1px var(--accent)" : undefined,
								}}
								onClick={() => {
									if (active) return;
									setTheme(opt.id);
									showToast(`已切换主题：${opt.title}`);
								}}
							>
								<div
									data-theme={opt.id}
									aria-hidden="true"
									style={{
										pointerEvents: "none",
										display: "grid",
										gridTemplateColumns: "54px minmax(0, 1fr)",
										gap: "7px",
										height: "78px",
										padding: "7px",
										borderRadius: "var(--radius-md)",
										border: "1px solid var(--border)",
										background: "var(--bg)",
										overflow: "hidden",
									}}
								>
									<div
										style={{
											borderRadius: "6px",
											background: "var(--bg-surface)",
											border: "1px solid var(--border)",
											display: "flex",
											flexDirection: "column",
											gap: "5px",
											padding: "6px",
										}}
									>
										<span
											style={{
												display: "block",
												width: "22px",
												height: "4px",
												borderRadius: "var(--radius-pill)",
												background: "var(--accent)",
											}}
										/>
										<span
											style={{
												display: "block",
												width: "30px",
												height: "3px",
												borderRadius: "var(--radius-pill)",
												background: "var(--text-muted)",
												opacity: 0.55,
											}}
										/>
										<span
											style={{
												display: "block",
												width: "24px",
												height: "3px",
												borderRadius: "var(--radius-pill)",
												background: "var(--text-muted)",
												opacity: 0.35,
											}}
										/>
									</div>
									<div
										style={{
											display: "flex",
											flexDirection: "column",
											gap: "5px",
											minWidth: 0,
										}}
									>
										<span
											style={{
												display: "block",
												width: "58%",
												height: "7px",
												borderRadius: "var(--radius-pill)",
												background: "var(--text-secondary)",
												opacity: 0.65,
											}}
										/>
										<span
											style={{
												display: "block",
												flex: 1,
												borderRadius: "6px",
												background: "var(--bg-surface)",
												border: "1px solid var(--border)",
											}}
										/>
										<span
											style={{
												display: "block",
												width: "40%",
												height: "4px",
												borderRadius: "var(--radius-pill)",
												background: "var(--accent)",
												opacity: 0.8,
											}}
										/>
									</div>
								</div>
								<div
									style={{
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										gap: "8px",
									}}
								>
									<div style={{ minWidth: 0 }}>
										<div className="settings-row-title">{opt.title}</div>
										<div className="settings-row-desc">{opt.desc}</div>
									</div>
									<span className={`badge ${active ? "ok" : ""}`}>
										{active ? "当前" : "切换"}
									</span>
								</div>
							</button>
						);
					})}
				</div>
			</section>

			<section className="settings-section-card" id="generalLayoutCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon path='<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>' />
						<span>默认首屏布局模式</span>
					</div>
					<span className="badge ok">当前默认：{LAYOUT_LABELS[defaultLayoutMode]}</span>
				</div>
				<div className="settings-section-desc">
					选择下次启动 SecDeck 时默认进入的工作区布局，并同步保存到
					<code className="badge">api.savePreferences</code> 的 defaultLayoutMode 偏好；当前窗口可随时用
					Ctrl+1/2/3 即时切换。
				</div>

				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
						gap: "10px",
					}}
				>
					{LAYOUT_OPTIONS.map((opt) => {
						const active = defaultLayoutMode === opt.id;
						const saving = layoutSaving === opt.id;
						return (
							<button
								key={opt.id}
								type="button"
								id={`btnDefaultLayout-${opt.id}`}
								aria-pressed={active}
								aria-busy={saving}
								className="settings-section-card"
								style={{
									textAlign: "left",
									padding: "12px",
									gap: "8px",
									cursor: "pointer",
									borderColor: active ? "var(--accent)" : undefined,
									background: active ? "var(--accent-soft)" : undefined,
									boxShadow: active ? "0 0 0 1px var(--accent)" : undefined,
								}}
								onClick={() => void handleSelectLayoutMode(opt.id)}
							>
								<div
									style={{
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										gap: "8px",
									}}
								>
									<span
										style={{
											display: "inline-flex",
											alignItems: "center",
											justifyContent: "center",
											width: "28px",
											height: "28px",
											borderRadius: "var(--radius-sm)",
											background: "var(--accent-light)",
											color: "var(--accent)",
										}}
									>
										<svg
											width="16"
											height="16"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											strokeWidth="1.7"
											strokeLinecap="round"
											strokeLinejoin="round"
											dangerouslySetInnerHTML={{ __html: opt.iconPath }}
										/>
									</span>
									<span className="badge">{opt.shortcut}</span>
								</div>
								<div className="settings-row-title">{opt.label}</div>
								<div className="settings-row-desc">{opt.desc}</div>
								<span className={`badge ${active ? "ok" : ""}`} style={{ alignSelf: "flex-start" }}>
									{saving ? "保存中..." : active ? "默认首屏" : "设为默认"}
								</span>
							</button>
						);
					})}
				</div>
			</section>

			<section className="settings-section-card" id="generalShortcutsCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon path='<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 13h6"/>' />
						<span>键盘快捷键速查</span>
					</div>
					<span className="badge">全局</span>
				</div>
				<div className="settings-section-desc">
					以下快捷键在主界面与对话区全局生效，帮助快速切换布局、打开命令面板与检索会话内容。
				</div>
				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
						gap: "8px",
					}}
				>
					{SHORTCUTS.map((item) => (
						<div
							key={item.title}
							className="settings-section-card"
							style={{ padding: "10px 12px", gap: "5px" }}
						>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									justifyContent: "space-between",
									gap: "8px",
									flexWrap: "wrap",
								}}
							>
								<span className="settings-row-title">{item.title}</span>
								<span style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
									{item.keys.map((key) => (
										<kbd key={key} className="cmdk-kbd">
											{key}
										</kbd>
									))}
								</span>
							</div>
							<span className="settings-row-desc">{item.desc}</span>
						</div>
					))}
				</div>
			</section>

			<section className="settings-section-card" id="generalRuntimeCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon path='<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>' />
						<span>系统内核与布局重置</span>
					</div>
					<span className="badge ok">统一底座 + DAG 编排</span>
				</div>

				<div
					style={{
						display: "flex",
						gap: "6px",
						flexWrap: "wrap",
					}}
				>
					<span className="badge">Pi Coding Agent SDK</span>
					<span className="badge">AgentSessionFactory</span>
					<span className="badge">三层防死锁上下文压缩守卫</span>
					<span className="badge">断点续跑 DAG 工作流引擎</span>
					<span className="badge">OpenHanako 核心原语</span>
				</div>

				<div className="settings-section-desc">
					核心引擎：Pi Coding Agent SDK + 统一 AgentSessionFactory + 三层防死锁上下文压缩守卫 +
					可断点续跑 DAG 工作流引擎 + OpenHanako 核心原语（StreamStore、SessionLock、CheckpointStore、WorkflowJournal、McpStdio/AutoHttp、PinnedMemory、StreamGuard、ToolPairing）。
				</div>

				<div
					style={{
						display: "flex",
						gap: "10px",
						justifyContent: "space-between",
						alignItems: "center",
						flexWrap: "wrap",
						paddingTop: "10px",
						borderTop: "1px solid var(--border)",
					}}
				>
					<span className="mono-sm">
						当面板宽度异常或布局错乱时，可一键恢复为默认极简两栏布局。
					</span>
					<button
						type="button"
						id="btnResetLayout"
						className="btn-secondary"
						onClick={() => {
							resetLayout();
							showToast("面板布局已重置为默认极简两栏布局");
						}}
					>
						重置面板布局
					</button>
				</div>
			</section>
		</>
	);
}
