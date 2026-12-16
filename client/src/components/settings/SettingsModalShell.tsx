import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { type SettingsTab, useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ApprovalMode } from "../../types";
import { BrowserSettingsTab } from "./BrowserSettingsTab";
import { GeneralSettingsTab } from "./GeneralSettingsTab";
import { KbSkillsSettingsTab } from "./KbSkillsSettingsTab";
import { McpSettingsTab } from "./McpSettingsTab";
import { PacksRolesSettingsTab } from "./PacksRolesSettingsTab";
import { ProvidersSettingsPanel } from "./ProvidersSettingsPanel";
import { SecuritySettingsTab } from "./SecuritySettingsTab";
import { WorkspaceSettingsTab } from "./WorkspaceSettingsTab";

interface NavItemDef {
	id: SettingsTab;
	label: string;
	keywords: string;
	iconPath: string;
}

const NAV_ITEMS: NavItemDef[] = [
	{ id: "providers", label: "模型与供应商", keywords: "provider model 模型 供应商 api key deepseek anthropic ollama 本地 路由", iconPath: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>' },
	{ id: "workspace", label: "工作区与执行环境", keywords: "workspace 工作区 创建 切换 scope agents.md 目录 execution wsl docker 执行后端 容器 .secdeck source", iconPath: '<rect x="2" y="7" width="20" height="14" rx="2" ry="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/>' },
	{ id: "assistants", label: "能力包与角色预设", keywords: "assistant role profile toolpack pack 能力包 助手 角色 子代理 subagent 技能装配 skills prompt sec-arsenal", iconPath: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>' },
	{ id: "mcp", label: "MCP 工具服务", keywords: "mcp server stdio http json idapro 工具 服务 预设", iconPath: '<rect x="2" y="9" width="6" height="6" rx="1"/><rect x="16" y="9" width="6" height="6" rx="1"/><path d="M8 12h8"/>' },
	{ id: "kb", label: "知识库与技能", keywords: "knowledge kb 知识库 技能 skill 挂载 aikb pentestrag ctf markdown sec-arsenal", iconPath: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>' },
	{ id: "security", label: "安全与审批", keywords: "approval supervised auto 安全 审批 沙箱 脱敏 policy 护栏", iconPath: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>' },
	{ id: "browser", label: "内置浏览器", keywords: "browser 浏览器 chromium playwright 会话 配置", iconPath: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 0 20"/><path d="M12 2a15.3 15.3 0 0 0 0 20"/>' },
	{ id: "general", label: "外观与通用", keywords: "general layout theme 通用 外观 主题 布局 重置 内核 模块 版本 快捷键", iconPath: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>' },
];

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
	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;

	useEffect(() => {
		if (!settingsOpen) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				closeSettings();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [settingsOpen, closeSettings]);

	const filteredNav = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		if (!q) return NAV_ITEMS;
		return NAV_ITEMS.filter(
			(item) => item.label.toLowerCase().includes(q) || item.keywords.includes(q),
		);
	}, [searchQuery]);

	if (!settingsOpen) return null;

	const activeTabLabel = NAV_ITEMS.find((i) => i.id === settingsTab)?.label || "系统设置";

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

	return (
		<div className="settings-backdrop" id="settingsModal" onClick={closeSettings}>
			<div
				className="settings-shell"
				role="dialog"
				aria-modal="true"
				aria-label="系统设置"
				onClick={(e) => e.stopPropagation()}
			>
				<nav className="settings-nav" aria-label="设置分区">
					<div className="settings-nav-header">
						<span className="sidebar-title">系统设置</span>
						<button
							type="button"
							id="btnCloseSettings"
							className="btn-xs"
							onClick={closeSettings}
						>
							Esc
						</button>
					</div>

					<input
						id="settingsSearchInput"
						type="search"
						className="input-control settings-search-input"
						value={searchQuery}
						placeholder="搜索设置项..."
						aria-label="搜索设置项"
						onChange={(e) => {
							const nextQ = e.currentTarget.value;
							setSearchQuery(nextQ);
							const q = nextQ.trim().toLowerCase();
							if (q) {
								const first = NAV_ITEMS.find(
									(it) => it.label.toLowerCase().includes(q) || it.keywords.includes(q),
								);
								if (first) setSettingsTab(first.id);
							}
						}}
					/>

					<div className="settings-nav-list" role="tablist" aria-orientation="vertical">
						{filteredNav.length === 0 ? (
							<span className="mono-sm" style={{ padding: "8px" }}>
								无匹配设置项
							</span>
						) : (
							filteredNav.map((item) => (
								<button
									key={item.id}
									type="button"
									role="tab"
									aria-selected={settingsTab === item.id}
									id={`settingsTab${item.id.charAt(0).toUpperCase()}${item.id.slice(1)}`}
									className={`settings-nav-item${settingsTab === item.id ? " active" : ""}`}
									onClick={() => setSettingsTab(item.id)}
								>
									<svg
										width="15"
										height="15"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										strokeWidth="1.6"
										strokeLinecap="round"
										strokeLinejoin="round"
										dangerouslySetInnerHTML={{ __html: item.iconPath }}
									/>
									<span>{item.label}</span>
								</button>
							))
						)}
					</div>

					<div className="settings-nav-footer">
						<span className="mono-sm">SecDeck 设置中心</span>
						<span className="mono-sm">Esc 关闭 · 点击遮罩退出</span>
					</div>
				</nav>

				<div className="settings-main">
					<header className="settings-main-header">
						<h2 className="settings-main-title">{activeTabLabel}</h2>
						<span className="mono-sm">
							{activeWorkspace ? `${activeWorkspace.name} (/${activeWorkspace.slug})` : "未选择工作区"}
						</span>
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
							/>
						)}

						{settingsTab === "workspace" && <WorkspaceSettingsTab />}

						{settingsTab === "assistants" && <PacksRolesSettingsTab />}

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
