import { useEffect, useState } from "react";
import {
	Check,
	Columns2,
	Command,
	Cpu,
	Globe,
	Keyboard,
	LayoutGrid,
	MessageSquare,
	Moon,
	Palette,
	PanelLeft,
	PanelsTopLeft,
	RotateCcw,
	Search,
	Sun,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { WorkspaceMode } from "../../types";

function SectionIcon({ icon: Icon }: { icon: LucideIcon }) {
	return (
		<span className="settings-section-icon">
			<Icon size={14} strokeWidth={1.65} aria-hidden="true" />
		</span>
	);
}

const THEME_OPTIONS: Array<{
	id: "dark" | "light";
	name: string;
	title: string;
	desc: string;
	icon: LucideIcon;
}> = [
	{
		id: "dark" as const,
		name: "Obsidian Glass",
		title: "暗色 Dark",
		desc: "深潜暗色界面，适合夜间值守与长时间分析。",
		icon: Moon,
	},
	{
		id: "light" as const,
		name: "Alabaster Porcelain",
		title: "浅色 Light",
		desc: "通透浅色界面，适合明亮环境与文档审阅。",
		icon: Sun,
	},
];

const LAYOUT_OPTIONS: Array<{
	id: WorkspaceMode;
	label: string;
	desc: string;
	shortcut: string;
	icon: LucideIcon;
}> = [
	{
		id: "chat",
		label: "对话 Chat",
		desc: "专注对话流与工具时间轴。",
		shortcut: "Ctrl+1",
		icon: MessageSquare,
	},
	{
		id: "split",
		label: "分屏 Split",
		desc: "对话与图谱左右分屏联动。",
		shortcut: "Ctrl+2",
		icon: Columns2,
	},
	{
		id: "canvas",
		label: "画布 Canvas",
		desc: "全屏画布展开作战图谱。",
		shortcut: "Ctrl+3",
		icon: PanelsTopLeft,
	},
	{
		id: "browser",
		label: "浏览器 Browser",
		desc: "全屏呈现 FoxProfile 人机共用浏览器视口。",
		shortcut: "Ctrl+4",
		icon: Globe,
	},
];

const LAYOUT_LABELS: Record<WorkspaceMode, string> = {
	chat: "对话 Chat",
	split: "分屏 Split",
	canvas: "画布 Canvas",
	browser: "浏览器 Browser",
};

const SHORTCUTS: Array<{ keys: string[]; title: string; desc: string; icon: LucideIcon }> = [
	{ keys: ["Ctrl+K"], title: "打开命令面板", desc: "搜索命令、工作区与快捷操作", icon: Command },
	{
		keys: ["Ctrl+1/2/3/4"],
		title: "切换布局模式",
		desc: "对话 / 分屏 / 画布 / 浏览器四态布局",
		icon: LayoutGrid,
	},
	{ keys: ["Ctrl+B"], title: "展开或收起侧栏", desc: "快速释放主工作区空间", icon: PanelLeft },
	{ keys: ["Ctrl+F"], title: "搜索当前对话", desc: "定位会话内的消息关键词", icon: Search },
];

function ThemeMiniPreview({ theme, label }: { theme: "dark" | "light"; label: string }) {
	const isDark = theme === "dark";
	return (
		<div
			data-theme={theme}
			aria-hidden="true"
			style={{
				pointerEvents: "none",
				position: "relative",
				display: "flex",
				flexDirection: "column",
				height: "112px",
				borderRadius: "10px",
				border: "1px solid var(--border-strong)",
				background: "var(--bg)",
				overflow: "hidden",
				boxShadow: isDark
					? "0 12px 28px rgba(0, 0, 0, 0.38), var(--surface-highlight)"
					: "0 12px 24px rgba(15, 23, 42, 0.10), var(--surface-highlight)",
			}}
		>
			<span
				style={{
					position: "absolute",
					top: "-38px",
					right: "-12px",
					width: "130px",
					height: "92px",
					borderRadius: "999px",
					background: isDark ? "rgba(99, 102, 241, 0.24)" : "rgba(99, 102, 241, 0.10)",
					filter: "blur(24px)",
				}}
			/>
			{/* 窗口标题栏 */}
			<div
				style={{
					position: "relative",
					zIndex: 1,
					display: "flex",
					alignItems: "center",
					gap: "6px",
					height: "22px",
					padding: "0 8px",
					borderBottom: "1px solid var(--border)",
					background: "var(--bg-elevated)",
				}}
			>
				<span style={{ display: "inline-flex", gap: "3px" }}>
					<span
						style={{
							width: "5px",
							height: "5px",
							borderRadius: "999px",
							background: "var(--accent)",
						}}
					/>
					<span
						style={{
							width: "5px",
							height: "5px",
							borderRadius: "999px",
							background: "var(--amber)",
							opacity: 0.85,
						}}
					/>
					<span
						style={{
							width: "5px",
							height: "5px",
							borderRadius: "999px",
							background: "var(--green)",
							opacity: 0.85,
						}}
					/>
				</span>
				<span
					style={{
						width: "46px",
						height: "4px",
						borderRadius: "999px",
						background: "var(--text-muted)",
						opacity: 0.32,
					}}
				/>
				<span
					style={{
						marginLeft: "auto",
						display: "inline-flex",
						alignItems: "center",
						gap: "3px",
					}}
				>
					<span
						style={{
							width: "15px",
							height: "4px",
							borderRadius: "999px",
							background: "var(--text-muted)",
							opacity: 0.25,
						}}
					/>
					<span
						style={{
							width: "5px",
							height: "5px",
							borderRadius: "999px",
							background: "var(--accent)",
							opacity: 0.85,
						}}
					/>
				</span>
			</div>

			{/* 侧栏 + 主内容区 */}
			<div
				style={{
					position: "relative",
					zIndex: 1,
					display: "grid",
					gridTemplateColumns: "48px minmax(0, 1fr)",
					flex: 1,
					minHeight: 0,
				}}
			>
				<div
					style={{
						display: "flex",
						flexDirection: "column",
						gap: "6px",
						padding: "8px 7px",
						background: "var(--sidebar-bg)",
						borderRight: "1px solid var(--border)",
					}}
				>
					<span
						style={{
							width: "24px",
							height: "4px",
							borderRadius: "999px",
							background: "var(--accent)",
						}}
					/>
					<span
						style={{
							width: "30px",
							height: "3px",
							borderRadius: "999px",
							background: "var(--text-muted)",
							opacity: 0.55,
						}}
					/>
					<span
						style={{
							width: "22px",
							height: "3px",
							borderRadius: "999px",
							background: "var(--text-muted)",
							opacity: 0.38,
						}}
					/>
					<span
						style={{
							width: "27px",
							height: "3px",
							borderRadius: "999px",
							background: "var(--text-muted)",
							opacity: 0.38,
						}}
					/>
					<span
						style={{
							marginTop: "auto",
							width: "18px",
							height: "3px",
							borderRadius: "999px",
							background: "var(--text-muted)",
							opacity: 0.28,
						}}
					/>
				</div>
				<div
					style={{
						display: "flex",
						flexDirection: "column",
						gap: "6px",
						minWidth: 0,
						padding: "8px 9px",
						background: "var(--bg)",
					}}
				>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							gap: "6px",
						}}
					>
						<span
							style={{
								width: "48%",
								height: "6px",
								borderRadius: "999px",
								background: "var(--text-secondary)",
								opacity: 0.7,
							}}
						/>
						<span
							style={{
								display: "inline-flex",
								alignItems: "center",
								padding: "1px 5px",
								borderRadius: "999px",
								border: "1px solid var(--border)",
								background: "var(--bg-elevated)",
								color: "var(--accent)",
								fontSize: "7px",
								lineHeight: "10px",
								fontWeight: 600,
								letterSpacing: "0.04em",
								whiteSpace: "nowrap",
							}}
						>
							{label}
						</span>
					</div>
					<div
						style={{
							display: "flex",
							flexDirection: "column",
							gap: "4px",
							flex: 1,
							minHeight: 0,
							padding: "6px 7px",
							borderRadius: "6px",
							border: "1px solid var(--border)",
							background: "var(--bg-surface)",
							boxShadow: "var(--surface-highlight)",
						}}
					>
						<span
							style={{
								width: "76%",
								height: "3px",
								borderRadius: "999px",
								background: "var(--syntax-keyword)",
							}}
						/>
						<span
							style={{
								width: "58%",
								height: "3px",
								marginLeft: "7px",
								borderRadius: "999px",
								background: "var(--syntax-string)",
							}}
						/>
						<span
							style={{
								width: "64%",
								height: "3px",
								marginLeft: "7px",
								borderRadius: "999px",
								background: "var(--text-muted)",
								opacity: 0.42,
							}}
						/>
						<span
							style={{
								width: "44%",
								height: "3px",
								marginLeft: "7px",
								borderRadius: "999px",
								background: "var(--syntax-title)",
							}}
						/>
					</div>
					<div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
						<span
							style={{
								width: "38%",
								height: "5px",
								borderRadius: "999px",
								background: "var(--accent)",
								opacity: 0.85,
							}}
						/>
						<span
							style={{
								width: "20%",
								height: "5px",
								borderRadius: "999px",
								border: "1px solid var(--border-strong)",
							}}
						/>
					</div>
				</div>
			</div>
		</div>
	);
}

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
						<SectionIcon icon={Palette} />
						<span>外观主题切换</span>
					</div>
					<span className={`badge ${theme === "light" ? "info" : "ok"}`}>
						当前：{theme === "light" ? "浅色 Light" : "暗色 Dark"}
					</span>
				</div>
				<div className="settings-section-desc">
					即时切换界面主题并自动保存到本地偏好，卡片、代码与画布同步更新。
				</div>

				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
						gap: "12px",
					}}
				>
					{THEME_OPTIONS.map((opt) => {
						const active = theme === opt.id;
						const ThemeIcon = opt.icon;
						const shortLabel = opt.id === "dark" ? "Obsidian" : "Alabaster";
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
								<ThemeMiniPreview theme={opt.id} label={shortLabel} />
								<div
									style={{
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										gap: "8px",
									}}
								>
									<div style={{ minWidth: 0 }}>
										<div
											style={{
												display: "flex",
												alignItems: "center",
												gap: "6px",
												flexWrap: "wrap",
												minWidth: 0,
											}}
										>
											<ThemeIcon
												size={13}
												strokeWidth={1.65}
												aria-hidden="true"
												style={{ color: "var(--accent)", flexShrink: 0 }}
											/>
											<span className="settings-row-title">{opt.title}</span>
											<span
												className="mono-sm"
												style={{ color: "var(--text-muted)", fontSize: "10px" }}
											>
												{opt.name}
											</span>
										</div>
										<div className="settings-row-desc" style={{ marginTop: "3px" }}>
											{opt.desc}
										</div>
									</div>
									<span
										className={`badge ${active ? "ok" : ""}`}
										style={{ display: "inline-flex", alignItems: "center", gap: "4px", flexShrink: 0 }}
									>
										{active && <Check size={11} strokeWidth={1.65} aria-hidden="true" />}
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
						<SectionIcon icon={LayoutGrid} />
						<span>默认首屏布局模式</span>
					</div>
					<span className="badge ok">当前默认：{LAYOUT_LABELS[defaultLayoutMode]}</span>
				</div>
				<div className="settings-section-desc">
					选择下次启动默认进入的布局并保存到本地；当前窗口可随时用 Ctrl+1/2/3/4 切换。
				</div>

				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))",
						gap: "10px",
					}}
				>
					{LAYOUT_OPTIONS.map((opt) => {
						const active = defaultLayoutMode === opt.id;
						const saving = layoutSaving === opt.id;
						const LayoutIcon = opt.icon;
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
										<LayoutIcon size={16} strokeWidth={1.65} aria-hidden="true" />
									</span>
									<span className="badge">{opt.shortcut}</span>
								</div>
								<div className="settings-row-title">{opt.label}</div>
								<div className="settings-row-desc">{opt.desc}</div>
								<span
									className={`badge ${active ? "ok" : ""}`}
									style={{ alignSelf: "flex-start", display: "inline-flex", alignItems: "center", gap: "4px" }}
								>
									{active && <Check size={11} strokeWidth={1.65} aria-hidden="true" />}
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
						<SectionIcon icon={Keyboard} />
						<span>键盘快捷键速查</span>
					</div>
					<span className="badge">全局</span>
				</div>
				<div className="settings-section-desc">
					主界面与对话区全局生效，快速切换布局、打开命令面板与检索会话。
				</div>
				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
						gap: "8px",
					}}
				>
					{SHORTCUTS.map((item) => {
						const ShortcutIcon = item.icon;
						return (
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
									<span
										className="settings-row-title"
										style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
									>
										<ShortcutIcon
											size={13}
											strokeWidth={1.65}
											aria-hidden="true"
											style={{ color: "var(--accent)", flexShrink: 0 }}
										/>
										{item.title}
									</span>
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
						);
					})}
				</div>
			</section>

			<section className="settings-section-card" id="generalRuntimeCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={Cpu} />
						<span>系统内核与布局重置</span>
					</div>
					<span className="badge ok">统一底座</span>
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
					<span className="badge">OpenHanako 核心原语</span>
				</div>

				<div className="settings-section-desc">
					核心引擎由 Pi Coding Agent SDK、统一 AgentSessionFactory 与上下文压缩守卫组成。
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
						面板布局异常时，可一键恢复默认两栏布局。
					</span>
					<button
						type="button"
						id="btnResetLayout"
						className="btn-secondary"
						style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
						onClick={() => {
							resetLayout();
							showToast("面板布局已重置为默认极简两栏布局");
						}}
					>
						<RotateCcw size={13} strokeWidth={1.65} aria-hidden="true" />
						重置面板布局
					</button>
				</div>
			</section>
		</>
	);
}
