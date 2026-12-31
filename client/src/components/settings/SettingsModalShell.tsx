import { useCallback, useEffect, useMemo, useState } from "react";
import {
	Blocks,
	Cpu,
	FolderKanban,
	Globe,
	Plug,
	Search,
	Settings,
	Settings2,
	ShieldCheck,
	X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { type SettingsTab, useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ApprovalMode } from "../../types";
import { BrowserSettingsTab } from "./BrowserSettingsTab";
import { CapabilitiesSettingsTab, type CapabilitiesInitialMode } from "./CapabilitiesSettingsTab";
import { GeneralSettingsTab } from "./GeneralSettingsTab";
import { ProvidersSettingsPanel } from "./ProvidersSettingsPanel";
import { RuntimeTelemetryTab } from "./RuntimeTelemetryTab";
import { SecuritySettingsTab } from "./SecuritySettingsTab";
import { WorkspaceSettingsTab } from "./WorkspaceSettingsTab";

type CanonicalSettingsTab = "providers" | "assistants" | "workspace" | "security" | "general";

interface NavItemDef {
	id: CanonicalSettingsTab;
	label: string;
	keywords: string;
	icon: LucideIcon;
}

const NAV_ITEMS: NavItemDef[] = [
	{
		id: "providers",
		label: "模型与路由",
		keywords: "provider model runtime scheduler concurrency budget trace cache critic routing 模型 供应商 api key deepseek anthropic ollama 路由 并发 调度 评测",
		icon: Plug,
	},
	{
		id: "assistants",
		label: "能力中心",
		keywords: "capability capabilities toolpack pack mcp server stdio http oauth skill kb knowledge 能力 能力包 武器库 技能 知识库 工具 服务 预设",
		icon: Blocks,
	},
	{
		id: "workspace",
		label: "工作区与环境",
		keywords: "workspace folder scope agents.md execution wsl docker browser chromium playwright 工作区 文件夹 执行后端 容器 浏览器",
		icon: FolderKanban,
	},
	{
		id: "security",
		label: "安全与审批",
		keywords: "approval supervised auto security policy 安全 审批 沙箱 脱敏 护栏",
		icon: ShieldCheck,
	},
	{
		id: "general",
		label: "通用与外观",
		keywords: "general layout theme 通用 外观 主题 布局 重置 快捷键",
		icon: Settings2,
	},
];

const GLOBAL_SETTINGS_TABS: CanonicalSettingsTab[] = ["providers", "assistants", "general"];

function mapToCanonicalTab(tab: SettingsTab): CanonicalSettingsTab {
	if (tab === "runtime") return "providers";
	if (tab === "mcp" || tab === "kb" || tab === "assistants") return "assistants";
	if (tab === "browser" || tab === "workspace") return "workspace";
	if (tab === "security") return "security";
	if (tab === "general") return "general";
	return "providers";
}

export function SettingsModalShell() {
	const settingsOpen = useWorkbenchStore((s) => s.settingsOpen);
	const settingsTab = useWorkbenchStore((s) => s.settingsTab);
	const closeSettings = useWorkbenchStore((s) => s.closeSettings);
	const setSettingsTab = useWorkbenchStore((s) => s.setSettingsTab);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const models = useWorkbenchStore((s) => s.models);
	const providers = useWorkbenchStore((s) => s.providers);
	const modelRouting = useWorkbenchStore((s) => s.modelRouting);
	const browserState = useWorkbenchStore((s) => s.browserState);

	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const setProvidersAndModels = useWorkbenchStore((s) => s.setProvidersAndModels);
	const setModelRouting = useWorkbenchStore((s) => s.setModelRouting);
	const setBrowserState = useWorkbenchStore((s) => s.setBrowserState);

	const [searchQuery, setSearchQuery] = useState("");
	const [isDirty, setIsDirty] = useState(false);
	const [dirtyPromptOpen, setDirtyPromptOpen] = useState(false);
	const [providersSubTab, setProvidersSubTab] = useState<"models" | "runtime">("models");
	const [workspaceSubTab, setWorkspaceSubTab] = useState<"folder" | "browser">("folder");
	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;
	const canonicalTab = mapToCanonicalTab(settingsTab);

	// Sync sub-tab automatically when opened via legacy tab keys (e.g. openSettings("mcp"), openSettings("runtime"))
	useEffect(() => {
		if (settingsTab === "runtime") setProvidersSubTab("runtime");
		else if (settingsTab === "providers") setProvidersSubTab("models");
		if (settingsTab === "browser") setWorkspaceSubTab("browser");
		else if (settingsTab === "workspace") setWorkspaceSubTab("folder");
	}, [settingsTab]);

	const capabilitiesInitialMode: CapabilitiesInitialMode =
		settingsTab === "mcp" ? "global-mcp" : settingsTab === "kb" ? "global-skills" : "packs";

	const handleDirtyChange = useCallback((dirty: boolean) => {
		setIsDirty(dirty);
	}, []);

	const handleSelectTab = useCallback(
		(tab: CanonicalSettingsTab) => {
			if (tab !== canonicalTab) {
				setIsDirty(false);
				setDirtyPromptOpen(false);
			}
			setSettingsTab(tab);
		},
		[setSettingsTab, canonicalTab],
	);

	const requestClose = useCallback(() => {
		if (!isDirty) {
			closeSettings();
			return;
		}
		setDirtyPromptOpen(true);
	}, [closeSettings, isDirty]);

	const discardAndClose = useCallback(() => {
		setIsDirty(false);
		setDirtyPromptOpen(false);
		closeSettings();
	}, [closeSettings]);

	useEffect(() => {
		if (!settingsOpen) {
			setIsDirty(false);
			setDirtyPromptOpen(false);
			setSearchQuery("");
		}
	}, [settingsOpen]);

	useEffect(() => {
		if (!isDirty && dirtyPromptOpen) setDirtyPromptOpen(false);
	}, [isDirty, dirtyPromptOpen]);

	useEffect(() => {
		if (!settingsOpen) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				requestClose();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [settingsOpen, requestClose]);

	const filteredNav = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		if (!q) return NAV_ITEMS;
		return NAV_ITEMS.filter(
			(item) => item.label.toLowerCase().includes(q) || item.keywords.includes(q),
		);
	}, [searchQuery]);

	if (!settingsOpen) return null;

	const activeNavItem = NAV_ITEMS.find((i) => i.id === canonicalTab);
	const activeTabLabel = activeNavItem?.label || "系统设置";
	const ActiveTabIcon = activeNavItem?.icon;

	async function handleToggleMode(mode: ApprovalMode) {
		if (!activeWorkspace || activeWorkspace.approval_mode === mode) return;
		try {
			const res = await api.updateWorkspace(activeWorkspace.id, { approval_mode: mode });
			setWorkspaces((prev) =>
				prev.map((w) => (w.id === activeWorkspace.id ? res.workspace : w)),
			);
			showToast(`已切换审批策略：${mode === "supervised" ? "受控审批" : "自动放行"}`);
		} catch (err) {
			showToast(`切换审批策略失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	const isGlobalSettingsTab = GLOBAL_SETTINGS_TABS.includes(canonicalTab);

	return (
		<div className="settings-backdrop" id="settingsModal" onClick={requestClose}>
			<div
				className="settings-shell"
				role="dialog"
				aria-modal="true"
				aria-label="系统设置"
				onClick={(e) => e.stopPropagation()}
			>
				<nav className="settings-nav" aria-label="设置分区">
					<div className="settings-nav-header">
						<span
							className="sidebar-title"
							style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
						>
							<Settings size={14} strokeWidth={1.65} aria-hidden="true" />
							系统设置
						</span>
						<button
							type="button"
							id="btnCloseSettings"
							className="btn-xs"
							title="关闭设置 (Esc)"
							onClick={requestClose}
							style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
						>
							<X size={12} strokeWidth={1.65} aria-hidden="true" />
							Esc
						</button>
					</div>

					<div style={{ position: "relative" }}>
						<Search
							size={13}
							strokeWidth={1.65}
							aria-hidden="true"
							style={{
								position: "absolute",
								left: "9px",
								top: "50%",
								transform: "translateY(-50%)",
								color: "var(--text-muted)",
								pointerEvents: "none",
							}}
						/>
						<input
							id="settingsSearchInput"
							type="search"
							className="input-control settings-search-input"
							value={searchQuery}
							placeholder="搜索设置项..."
							aria-label="搜索设置项"
							style={{ paddingLeft: "27px" }}
							onChange={(e) => setSearchQuery(e.currentTarget.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter") {
									e.preventDefault();
									const first = filteredNav[0];
									if (first) handleSelectTab(first.id);
								}
							}}
						/>
					</div>

					<div className="settings-nav-list" role="tablist" aria-orientation="vertical">
						{filteredNav.length === 0 ? (
							<div
								style={{
									display: "flex",
									flexDirection: "column",
									alignItems: "center",
									gap: "6px",
									padding: "16px 8px",
									color: "var(--text-muted)",
								}}
							>
								<Search size={15} strokeWidth={1.65} aria-hidden="true" />
								<span className="mono-sm">无匹配设置项</span>
							</div>
						) : (
							filteredNav.map((item) => {
								const ItemIcon = item.icon;
								return (
									<button
										key={item.id}
										type="button"
										role="tab"
										aria-selected={canonicalTab === item.id}
										id={`settingsTab${item.id.charAt(0).toUpperCase()}${item.id.slice(1)}`}
										className={`settings-nav-item${canonicalTab === item.id ? " active" : ""}`}
										onClick={() => handleSelectTab(item.id)}
									>
										<ItemIcon size={15} strokeWidth={1.65} aria-hidden="true" />
										<span>{item.label}</span>
									</button>
								);
							})
						)}
					</div>

					<div className="settings-nav-footer">
						<span className="mono-sm">SecDeck 设置中心</span>
						<span className="mono-sm">Esc 关闭 · 点击遮罩退出</span>
					</div>
				</nav>

				<div className="settings-main">
					{dirtyPromptOpen && isDirty && (
						<div className="settings-dirty-banner" role="alertdialog" aria-label="未保存修改提醒">
							<span className="settings-dirty-banner-text">
								当前有未保存的修改，关闭将丢失更改。
							</span>
							<div className="settings-dirty-banner-actions">
								<button
									type="button"
									id="btnKeepSettingsDirty"
									className="btn-xs"
									onClick={() => setDirtyPromptOpen(false)}
								>
									继续编辑
								</button>
								<button
									type="button"
									id="btnDiscardSettingsDirty"
									className="btn-danger btn-xs"
									onClick={discardAndClose}
								>
									放弃修改并关闭
								</button>
							</div>
						</div>
					)}

					<header className="settings-main-header">
						<h2
							className="settings-main-title"
							style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}
						>
							{ActiveTabIcon && (
								<ActiveTabIcon
									size={17}
									strokeWidth={1.65}
									aria-hidden="true"
									style={{ color: "var(--accent)", flexShrink: 0 }}
								/>
							)}
							{activeTabLabel}
						</h2>
						{isGlobalSettingsTab ? (
							<span className="badge" title="全局默认配置，所有文件夹工作区共享">
								全局优先 · 所有文件夹共享
							</span>
						) : (
							<span className="mono-sm">
								{activeWorkspace ? `${activeWorkspace.name} (${activeWorkspace.root_dir})` : "未选择文件夹"}
							</span>
						)}
					</header>

					<div className="settings-main-body">
						{canonicalTab === "providers" && (
							<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
								<div className="canvas-scope-seg" style={{ alignSelf: "flex-start" }}>
									<button
										type="button"
										className={`canvas-scope-btn${providersSubTab === "models" ? " is-active" : ""}`}
										style={{ height: 27, padding: "0 10px" }}
										onClick={() => setProvidersSubTab("models")}
									>
										供应商与模型
									</button>
									<button
										type="button"
										className={`canvas-scope-btn${providersSubTab === "runtime" ? " is-active" : ""}`}
										style={{ display: "inline-flex", alignItems: "center", gap: 4, height: 27, padding: "0 10px" }}
										onClick={() => setProvidersSubTab("runtime")}
									>
										<Cpu size={12} strokeWidth={1.7} />
										<span>并发调度与评测</span>
									</button>
								</div>
								{providersSubTab === "models" ? (
									<ProvidersSettingsPanel
										providers={providers}
										models={models}
										modelRouting={modelRouting}
										setProvidersAndModels={setProvidersAndModels}
										setModelRouting={setModelRouting}
										showToast={showToast}
										onDirtyChange={handleDirtyChange}
									/>
								) : (
									<RuntimeTelemetryTab />
								)}
							</div>
						)}

						{canonicalTab === "assistants" && (
							<CapabilitiesSettingsTab key={settingsTab} initialMode={capabilitiesInitialMode} />
						)}

						{canonicalTab === "workspace" && (
							<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
								<div className="canvas-scope-seg" style={{ alignSelf: "flex-start" }}>
									<button
										type="button"
										className={`canvas-scope-btn${workspaceSubTab === "folder" ? " is-active" : ""}`}
										style={{ height: 27, padding: "0 10px" }}
										onClick={() => setWorkspaceSubTab("folder")}
									>
										文件夹与执行环境
									</button>
									<button
										type="button"
										className={`canvas-scope-btn${workspaceSubTab === "browser" ? " is-active" : ""}`}
										style={{ display: "inline-flex", alignItems: "center", gap: 4, height: 27, padding: "0 10px" }}
										onClick={() => setWorkspaceSubTab("browser")}
									>
										<Globe size={12} strokeWidth={1.7} />
										<span>共享浏览器 / 兜底</span>
									</button>
								</div>
								{workspaceSubTab === "folder" ? (
									<WorkspaceSettingsTab />
								) : (
									<BrowserSettingsTab
										activeWorkspace={activeWorkspace}
										activeWsId={activeWsId}
										browserState={browserState}
										onCloseSettings={closeSettings}
										onOpenBrowserPreview={() => openPreview("browser")}
										onOpenSharedBrowser={() => setWorkspaceMode("browser")}
										onBrowserStateChange={setBrowserState}
										onToast={showToast}
									/>
								)}
							</div>
						)}

						{canonicalTab === "security" && (
							<SecuritySettingsTab
								activeWorkspace={activeWorkspace}
								onToggleMode={handleToggleMode}
							/>
						)}

						{canonicalTab === "general" && <GeneralSettingsTab />}
					</div>
				</div>
			</div>
		</div>
	);
}
