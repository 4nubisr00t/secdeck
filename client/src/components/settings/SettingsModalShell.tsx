import { useCallback, useEffect, useMemo, useState } from "react";
import {
	BookOpen,
	Boxes,
	Cpu,
	FolderKanban,
	Globe,
	Plug,
	Search,
	Server,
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
import { GeneralSettingsTab } from "./GeneralSettingsTab";
import { KbSkillsSettingsTab } from "./KbSkillsSettingsTab";
import { McpSettingsTab } from "./McpSettingsTab";
import { PacksRolesSettingsTab } from "./PacksRolesSettingsTab";
import { ProvidersSettingsPanel } from "./ProvidersSettingsPanel";
import { RuntimeTelemetryTab } from "./RuntimeTelemetryTab";
import { SecuritySettingsTab } from "./SecuritySettingsTab";
import { WorkspaceSettingsTab } from "./WorkspaceSettingsTab";

interface NavItemDef {
	id: SettingsTab;
	label: string;
	keywords: string;
	icon: LucideIcon;
}

const NAV_ITEMS: NavItemDef[] = [
	{ id: "providers", label: "模型与供应商", keywords: "provider model 模型 供应商 api key deepseek anthropic ollama 本地 路由", icon: Plug },
	{ id: "runtime", label: "并发调度与评测", keywords: "runtime scheduler concurrency budget trace cache critic routing nmap checksec 调度 并发 预算 评测 异构", icon: Cpu },
	{ id: "workspace", label: "工作区与执行环境", keywords: "workspace 工作区 创建 切换 scope agents.md 目录 execution wsl docker 执行后端 容器 .secdeck source", icon: FolderKanban },
	{ id: "assistants", label: "武器库与执行原型", keywords: "assistant archetype role profile toolpack pack 能力包 武器库 执行原型 子代理 subagent 技能装配 skills prompt sec-arsenal", icon: Boxes },
	{ id: "mcp", label: "MCP 工具服务", keywords: "mcp server stdio http json idapro 工具 服务 预设", icon: Server },
	{ id: "kb", label: "知识库与技能", keywords: "knowledge kb 知识库 技能 skill 挂载 aikb pentestrag ctf markdown sec-arsenal", icon: BookOpen },
	{ id: "security", label: "安全与审批", keywords: "approval supervised auto 安全 审批 沙箱 脱敏 policy 护栏", icon: ShieldCheck },
	{ id: "browser", label: "内置浏览器", keywords: "browser 浏览器 chromium playwright 会话 配置", icon: Globe },
	{ id: "general", label: "外观与通用", keywords: "general layout theme 通用 外观 主题 布局 重置 内核 模块 版本 快捷键", icon: Settings2 },
];

const GLOBAL_SETTINGS_TABS: SettingsTab[] = ["providers", "general", "kb"];

export function SettingsModalShell() {
	const settingsOpen = useWorkbenchStore((s) => s.settingsOpen);
	const settingsTab = useWorkbenchStore((s) => s.settingsTab);
	const closeSettings = useWorkbenchStore((s) => s.closeSettings);
	const setSettingsTab = useWorkbenchStore((s) => s.setSettingsTab);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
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
	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;

	const handleDirtyChange = useCallback((dirty: boolean) => {
		setIsDirty(dirty);
	}, []);

	const handleSelectTab = useCallback(
		(tab: SettingsTab) => {
			if (tab !== settingsTab) {
				setIsDirty(false);
				setDirtyPromptOpen(false);
			}
			setSettingsTab(tab);
		},
		[setSettingsTab, settingsTab],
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

	const activeNavItem = NAV_ITEMS.find((i) => i.id === settingsTab);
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

	const isGlobalSettingsTab = GLOBAL_SETTINGS_TABS.includes(settingsTab);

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
							onChange={(e) => {
								setSearchQuery(e.currentTarget.value);
							}}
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
										aria-selected={settingsTab === item.id}
										id={`settingsTab${item.id.charAt(0).toUpperCase()}${item.id.slice(1)}`}
										className={`settings-nav-item${settingsTab === item.id ? " active" : ""}`}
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
						<div
							className="settings-dirty-banner"
							role="alertdialog"
							aria-label="未保存修改提醒"
						>
							<span className="settings-dirty-banner-text">
								当前有未保存的修改（API Key 或角色配置），关闭将丢失更改。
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
							<span
								className="badge"
								title="该页配置为全局配置，所有工作区共享"
							>
								全局配置 · 所有工作区共享
							</span>
						) : (
							<span className="mono-sm">
								{activeWorkspace
									? `${activeWorkspace.name} (/${activeWorkspace.slug})`
									: "未选择工作区"}
							</span>
						)}
					</header>

					<div className="settings-main-body">
						{settingsTab === "providers" && (
							<ProvidersSettingsPanel
								providers={providers}
								models={models}
								modelRouting={modelRouting}
								setProvidersAndModels={setProvidersAndModels}
								setModelRouting={setModelRouting}
								showToast={showToast}
								onDirtyChange={handleDirtyChange}
							/>
						)}

						{settingsTab === "runtime" && <RuntimeTelemetryTab />}

						{settingsTab === "workspace" && <WorkspaceSettingsTab />}

						{settingsTab === "assistants" && (
							<PacksRolesSettingsTab onDirtyChange={handleDirtyChange} />
						)}

						{settingsTab === "mcp" && <McpSettingsTab />}

						{settingsTab === "kb" && <KbSkillsSettingsTab />}

						{settingsTab === "security" && (
							<SecuritySettingsTab
								activeWorkspace={activeWorkspace}
								onToggleMode={handleToggleMode}
							/>
						)}

						{settingsTab === "browser" && (
							<BrowserSettingsTab
								activeWorkspace={activeWorkspace}
								activeWsId={activeWsId}
								browserState={browserState}
								onCloseSettings={closeSettings}
								onOpenBrowserPreview={() => openPreview("browser")}
								onBrowserStateChange={setBrowserState}
								onToast={showToast}
							/>
						)}

						{settingsTab === "general" && <GeneralSettingsTab />}
					</div>
				</div>
			</div>
		</div>
	);
}
