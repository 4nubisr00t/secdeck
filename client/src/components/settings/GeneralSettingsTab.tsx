import { useEffect, useState } from "react";
import {
	Check, Columns2, Command, Cpu, FileText, GitBranch, Globe, Keyboard, LayoutGrid,
	MessageSquare, Moon, Palette, PanelLeft, PanelsTopLeft, RotateCcw, Save, Search, Sun,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import { normalizeTreeQuotaPresets, type TreeQuotaPreset, type WorkspaceMode } from "../../types";
import { ThemeMiniPreview } from "./general/ThemeMiniPreview";

function SectionIcon({ icon: Icon }: { icon: LucideIcon }) {
	return (
		<span className="settings-section-icon">
			<Icon size={14} strokeWidth={1.65} aria-hidden="true" />
		</span>
	);
}

const THEME_OPTIONS: Array<{ id: "dark" | "light"; name: string; title: string; short: string; desc: string; icon: LucideIcon }> = [
	{
		id: "dark",
		name: "Milky Way Observatory",
		title: "暗色 Dark",
		short: "Milky Way",
		desc: "深空星河暗色界面，适合夜间值守与长时间作战分析。",
		icon: Moon,
	},
	{
		id: "light",
		name: "Sunlit Xuan Paper",
		title: "浅色 Light",
		short: "Xuan Paper",
		desc: "窗边暖光宣纸浅色界面，适合日间环境与报告审阅。",
		icon: Sun,
	},
];

const LAYOUT_OPTIONS: Array<{ id: WorkspaceMode; label: string; desc: string; shortcut: string; icon: LucideIcon }> = [
	{ id: "chat", label: "对话 Chat", desc: "专注对话流与工具时间轴。", shortcut: "Ctrl+1", icon: MessageSquare },
	{ id: "split", label: "分屏 Split", desc: "对话与图谱左右分屏联动。", shortcut: "Ctrl+2", icon: Columns2 },
	{ id: "canvas", label: "画布 Canvas", desc: "全屏画布展开作战图谱。", shortcut: "Ctrl+3", icon: PanelsTopLeft },
	{ id: "browser", label: "浏览器 Browser", desc: "全屏呈现 FoxProfile 人机共用浏览器视口。", shortcut: "Ctrl+4", icon: Globe },
];

const LAYOUT_LABELS: Record<WorkspaceMode, string> = {
	chat: "对话 Chat",
	split: "分屏 Split",
	canvas: "画布 Canvas",
	browser: "浏览器 Browser",
};

const SHORTCUTS: Array<{ keys: string[]; title: string; desc: string; icon: LucideIcon }> = [
	{ keys: ["Ctrl+K"], title: "打开命令面板", desc: "搜索命令、工作区与快捷操作", icon: Command },
	{ keys: ["Ctrl+1/2/3/4"], title: "切换布局模式", desc: "对话 / 分屏 / 画布 / 浏览器四态布局", icon: LayoutGrid },
	{ keys: ["Ctrl+B"], title: "展开或收起侧栏", desc: "快速释放主工作区空间", icon: PanelLeft },
	{ keys: ["Ctrl+F"], title: "搜索当前对话", desc: "定位会话内的消息关键词", icon: Search },
];

export function GeneralSettingsTab() {
	const theme = useWorkbenchStore((s) => s.theme);
	const setTheme = useWorkbenchStore((s) => s.setTheme);
	const resetLayout = useWorkbenchStore((s) => s.resetLayout);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const treeQuotaPresets = useWorkbenchStore((s) => s.treeQuotaPresets);
	const setTreeQuotaPresets = useWorkbenchStore((s) => s.setTreeQuotaPresets);
	const finalReportEnabled = useWorkbenchStore((s) => s.finalReportEnabled);
	const setFinalReportEnabled = useWorkbenchStore((s) => s.setFinalReportEnabled);
	const toggleFinalReport = useWorkbenchStore((s) => s.toggleFinalReport);

	const [defaultLayoutMode, setDefaultLayoutMode] = useState<WorkspaceMode>("chat");
	const [layoutSaving, setLayoutSaving] = useState<WorkspaceMode | null>(null);
	const [quotaDrafts, setQuotaDrafts] = useState<TreeQuotaPreset[]>(() => normalizeTreeQuotaPresets(treeQuotaPresets));
	const [quotaSaving, setQuotaSaving] = useState(false);
	const [quotaNotice, setQuotaNotice] = useState<string | null>(null);

	useEffect(() => {
		setQuotaDrafts(normalizeTreeQuotaPresets(treeQuotaPresets));
	}, [treeQuotaPresets]);

	useEffect(() => {
		let cancelled = false;
		api.getPreferences()
			.then((res) => {
				if (cancelled) return;
				const mode = res.preferences?.defaultLayoutMode;
				if (mode === "chat" || mode === "split" || mode === "canvas") setDefaultLayoutMode(mode);
				if (res.preferences?.treeQuotaPresets) setTreeQuotaPresets(normalizeTreeQuotaPresets(res.preferences.treeQuotaPresets));
				if (typeof res.preferences?.finalReportEnabled === "boolean") setFinalReportEnabled(res.preferences.finalReportEnabled, false);
			})
			.catch(() => {});
		return () => { cancelled = true; };
	}, [setTreeQuotaPresets, setFinalReportEnabled]);

	async function handleSelectLayoutMode(mode: WorkspaceMode) {
		if (layoutSaving) return;
		setLayoutSaving(mode);
		try {
			const res = await api.savePreferences({ defaultLayoutMode: mode });
			const savedMode = res.preferences?.defaultLayoutMode;
			setDefaultLayoutMode(savedMode === "chat" || savedMode === "split" || savedMode === "canvas" ? savedMode : mode);
			showToast(`默认首屏布局已保存：${LAYOUT_LABELS[mode]}`);
		} catch (err) {
			showToast(`保存默认布局失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setLayoutSaving(null);
		}
	}

	function updateQuotaDraft(index: number, patch: Partial<TreeQuotaPreset>) {
		setQuotaDrafts((prev) => prev.map((p, i) => (i === index ? { ...p, ...patch } : p)));
		setQuotaNotice(null);
	}

	function handleQuotaNumberInput(index: number, field: "maxDepth" | "maxConcurrency", raw: string) {
		const parsed = Number(raw);
		const value = Number.isFinite(parsed) ? parsed : 0;
		updateQuotaDraft(index, field === "maxDepth" ? { maxDepth: value } : { maxConcurrency: value });
	}

	function clampQuotaNumber(index: number, field: "maxDepth" | "maxConcurrency") {
		setQuotaDrafts((prev) =>
			prev.map((p, i) => {
				if (i !== index) return p;
				const max = field === "maxDepth" ? 8 : 16;
				const clamped = Number.isFinite(p[field]) ? Math.min(max, Math.max(1, Math.round(p[field]))) : 1;
				return field === "maxDepth" ? { ...p, maxDepth: clamped } : { ...p, maxConcurrency: clamped };
			}),
		);
	}

	async function persistQuotaPresets(next: TreeQuotaPreset[], successNotice: string) {
		if (quotaSaving) return;
		setQuotaSaving(true);
		setQuotaNotice(null);
		try {
			const res = await api.saveTreeQuotaPresets(normalizeTreeQuotaPresets(next));
			const savedRaw = res.preferences?.treeQuotaPresets;
			if (!Array.isArray(savedRaw)) throw new Error("服务端尚未返回 treeQuotaPresets 字段");
			const saved = normalizeTreeQuotaPresets(savedRaw);
			setTreeQuotaPresets(saved);
			setQuotaDrafts(saved);
			setQuotaNotice(successNotice);
			showToast(successNotice);
		} catch (err) {
			showToast(`保存树形配额预设失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setQuotaSaving(false);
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
				<div className="settings-section-desc">即时切换界面主题并自动保存到本地偏好，卡片、代码与画布同步更新。</div>
				<div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-3">
					{THEME_OPTIONS.map((opt) => {
						const active = theme === opt.id;
						const ThemeIcon = opt.icon;
						return (
							<button
								key={opt.id}
								type="button"
								id={`btnSelectTheme-${opt.id}`}
								aria-pressed={active}
								className="settings-section-card cursor-pointer gap-2.5 p-3 text-left"
								style={{
									borderColor: active ? "var(--accent-gold)" : undefined,
									background: active ? "var(--accent-soft)" : undefined,
								}}
								onClick={() => {
									if (active) return;
									setTheme(opt.id);
									showToast(`已切换主题：${opt.title}`);
								}}
							>
								<ThemeMiniPreview theme={opt.id} label={opt.short} />
								<div className="flex items-center justify-between gap-2">
									<div className="min-w-0">
										<div className="flex min-w-0 flex-wrap items-center gap-1.5">
											<ThemeIcon size={13} strokeWidth={1.65} aria-hidden="true" className="shrink-0 text-gold" />
											<span className="settings-row-title">{opt.title}</span>
											<span className="mono-sm text-[10px]">{opt.name}</span>
										</div>
										<div className="settings-row-desc mt-0.5">{opt.desc}</div>
									</div>
									<span className={`badge shrink-0 ${active ? "ok" : ""}`}>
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
				<div className="settings-section-desc">选择下次启动默认进入的布局并保存到本地；当前窗口可随时用 Ctrl+1/2/3/4 切换。</div>
				<div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-2.5">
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
								className="settings-section-card cursor-pointer gap-2 p-3 text-left"
								style={{
									borderColor: active ? "var(--accent-gold)" : undefined,
									background: active ? "var(--accent-soft)" : undefined,
								}}
								onClick={() => void handleSelectLayoutMode(opt.id)}
							>
								<div className="flex items-center justify-between gap-2">
									<span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-bg-elevated text-gold">
										<LayoutIcon size={16} strokeWidth={1.65} aria-hidden="true" />
									</span>
									<span className="badge">{opt.shortcut}</span>
								</div>
								<div className="settings-row-title">{opt.label}</div>
								<div className="settings-row-desc">{opt.desc}</div>
								<span className={`badge self-start ${active ? "ok" : ""}`}>
									{active && <Check size={11} strokeWidth={1.65} aria-hidden="true" />}
									{saving ? "保存中..." : active ? "默认首屏" : "设为默认"}
								</span>
							</button>
						);
					})}
				</div>
			</section>

			<section className="settings-section-card" id="generalTreeQuotaCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={GitBranch} />
						<span>子代理树形配额预设</span>
					</div>
					<span className={`badge ${quotaSaving ? "warn" : "ok"}`}>{quotaSaving ? "保存中..." : "3 档 · 实时同步"}</span>
				</div>
				<div className="settings-section-desc">会话 Composer 的树形配额浮层直接读取这 3 档预设；最大深度 1~8，横向并发 1~16（1 = 严格串行）。</div>
				<div className="flex flex-col gap-2">
					{quotaDrafts.map((preset, idx) => (
						<div key={preset.id || idx} className="flex flex-wrap items-end gap-2 rounded-md border border-border bg-bg-inset px-2.5 py-2">
							<label className="form-field min-w-[120px] flex-[1_1_150px] gap-1">
								<span className="mono-sm text-[10px]">预设 {idx + 1} 名称</span>
								<input
									id={`treeQuotaPresetName-${idx}`}
									className="input-control h-7 px-2 text-[11.5px]"
									value={preset.name}
									maxLength={24}
									onChange={(e) => updateQuotaDraft(idx, { name: e.target.value })}
								/>
							</label>
							<label className="form-field min-w-[88px] flex-[0_1_104px] gap-1">
								<span className="mono-sm text-[10px]">最大深度 (1~8)</span>
								<input
									id={`treeQuotaPresetDepth-${idx}`}
									className="input-control h-7 px-2 font-mono text-[11.5px]"
									type="number"
									min={1}
									max={8}
									step={1}
									value={preset.maxDepth}
									onChange={(e) => handleQuotaNumberInput(idx, "maxDepth", e.target.value)}
									onBlur={() => clampQuotaNumber(idx, "maxDepth")}
								/>
							</label>
							<label className="form-field min-w-[108px] flex-[0_1_132px] gap-1">
								<span className="mono-sm text-[10px]">横向并发 (1~16, 1=串行)</span>
								<input
									id={`treeQuotaPresetConcurrency-${idx}`}
									className="input-control h-7 px-2 font-mono text-[11.5px]"
									type="number"
									min={1}
									max={16}
									step={1}
									value={preset.maxConcurrency}
									onChange={(e) => handleQuotaNumberInput(idx, "maxConcurrency", e.target.value)}
									onBlur={() => clampQuotaNumber(idx, "maxConcurrency")}
								/>
							</label>
						</div>
					))}
				</div>
				<div className="mt-0.5 flex flex-wrap items-center gap-2">
					<button
						type="button"
						id="btnSaveTreeQuotaPresets"
						className="btn-primary btn-sm"
						disabled={quotaSaving}
						onClick={() => void persistQuotaPresets(quotaDrafts, "树形配额预设已保存")}
					>
						<Save size={13} strokeWidth={1.7} aria-hidden="true" />
						{quotaSaving ? "保存中..." : "保存预设"}
					</button>
					<button
						type="button"
						id="btnResetTreeQuotaPresets"
						className="btn-secondary btn-sm"
						disabled={quotaSaving}
						onClick={() => {
							const defaults = normalizeTreeQuotaPresets(undefined);
							setQuotaDrafts(defaults);
							setQuotaNotice(null);
							void persistQuotaPresets(defaults, "已恢复默认三档预设");
						}}
					>
						<RotateCcw size={13} strokeWidth={1.65} aria-hidden="true" />
						恢复默认
					</button>
					{quotaNotice && (
						<span id="treeQuotaSaveNotice" className="mono-sm text-celadon">
							{quotaNotice}
						</span>
					)}
				</div>
			</section>

			<section className="settings-section-card" id="generalFinalReportCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={FileText} />
						<span>最终人工报告（阶段 3 终审交付）</span>
					</div>
					<span className={`badge ${finalReportEnabled ? "ok" : ""}`}>{finalReportEnabled ? "已开启" : "已关闭（精简）"}</span>
				</div>
				<div className="settings-section-desc">
					默认关闭：阶段 2 收口抽检后 Root 直接在对话中按三态输出复现结论，省去额外采图成稿耗时。开启后（或在输入框点「报告 / 精简」胶囊），阶段 2 全部收口将自动启动 1 个阶段 3 报告头节点（vuln-report-evidence + whitebox-variant-fp）产出正式人工味报告。
				</div>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<span className="mono-sm">与对话输入框工具栏「{finalReportEnabled ? "报告" : "精简"}」胶囊实时联动，下一轮对话即刻生效。</span>
					<button
						type="button"
						id="btnSettingsFinalReportToggle"
						aria-pressed={finalReportEnabled}
						className={finalReportEnabled ? "btn-primary btn-sm" : "btn-secondary btn-sm"}
						onClick={toggleFinalReport}
					>
						{finalReportEnabled ? "切换为精简模式" : "开启最终人工报告"}
					</button>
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
				<div className="settings-section-desc">主界面与对话区全局生效，快速切换布局、打开命令面板与检索会话。</div>
				<div className="grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] gap-2">
					{SHORTCUTS.map((item) => {
						const ShortcutIcon = item.icon;
						return (
							<div key={item.title} className="settings-section-card gap-1.5 px-3 py-2.5">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<span className="settings-row-title inline-flex items-center gap-1.5">
										<ShortcutIcon size={13} strokeWidth={1.65} aria-hidden="true" className="shrink-0 text-gold" />
										{item.title}
									</span>
									<span className="flex flex-wrap gap-1">
										{item.keys.map((key) => <kbd key={key} className="cmdk-kbd">{key}</kbd>)}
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
				<div className="flex flex-wrap gap-1.5">
					<span className="badge">Pi Coding Agent SDK</span>
					<span className="badge">AgentSessionFactory</span>
					<span className="badge">三层防死锁上下文压缩守卫</span>
					<span className="badge">OpenHanako 核心原语</span>
				</div>
				<div className="settings-section-desc">核心引擎由 Pi Coding Agent SDK、统一 AgentSessionFactory 与上下文压缩守卫组成。</div>
				<div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border pt-2.5">
					<span className="mono-sm">面板布局异常时，可一键恢复默认两栏布局。</span>
					<button
						type="button"
						id="btnResetLayout"
						className="btn-secondary"
						onClick={() => { resetLayout(); showToast("面板布局已重置为默认极简两栏布局"); }}
					>
						<RotateCcw size={13} strokeWidth={1.65} aria-hidden="true" />
						重置面板布局
					</button>
				</div>
			</section>
		</>
	);
}
