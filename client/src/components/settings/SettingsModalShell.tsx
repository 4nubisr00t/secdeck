import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { type SettingsTab, useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ApprovalMode, ExecBackendType, RoleSkillMode } from "../../types";

type ProviderApiProtocol =
	| "openai-completions"
	| "anthropic-messages"
	| "google-generative-ai"
	| "openai-responses";

interface NavItemDef {
	id: SettingsTab;
	label: string;
	keywords: string;
	iconPath: string;
}

const NAV_ITEMS: NavItemDef[] = [
	{
		id: "workspace",
		label: "工作区",
		keywords: "workspace 工作区 创建 切换 scope agents.md 目录 execution wsl docker 执行后端 容器 .secdeck",
		iconPath:
			'<rect x="2" y="7" width="20" height="14" rx="2" ry="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/>',
	},
	{
		id: "assistants",
		label: "助手预设",
		keywords: "assistant role profile 助手 角色 子代理 subagent 技能装配 skills prompt",
		iconPath:
			'<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
	},
	{
		id: "providers",
		label: "模型供应商",
		keywords: "provider model 模型 供应商 api key deepseek anthropic ollama 本地",
		iconPath: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
	},
	{
		id: "security",
		label: "安全与沙箱",
		keywords: "approval supervised auto 安全 审批 沙箱 脱敏 policy",
		iconPath: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
	},
	{
		id: "mcp",
		label: "MCP 配置",
		keywords: "mcp server stdio http json idapro 工具 服务",
		iconPath:
			'<rect x="2" y="9" width="6" height="6" rx="1"/><rect x="16" y="9" width="6" height="6" rx="1"/><path d="M8 12h8"/>',
	},
	{
		id: "kb",
		label: "知识库",
		keywords: "knowledge kb 知识库 挂载 aikb pentestrag ctf markdown",
		iconPath:
			'<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
	},
	{
		id: "browser",
		label: "浏览器",
		keywords: "browser 浏览器 chromium playwright 会话 配置",
		iconPath:
			'<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 0 20"/><path d="M12 2a15.3 15.3 0 0 0 0 20"/>',
	},
	{
		id: "general",
		label: "通用与内核",
		keywords: "general layout 通用 布局 重置 内核 模块 版本",
		iconPath:
			'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
	},
];

export function SettingsModalShell() {
	const settingsOpen = useWorkbenchStore((s) => s.settingsOpen);
	const settingsTab = useWorkbenchStore((s) => s.settingsTab);
	const closeSettings = useWorkbenchStore((s) => s.closeSettings);
	const setSettingsTab = useWorkbenchStore((s) => s.setSettingsTab);
	const resetLayout = useWorkbenchStore((s) => s.resetLayout);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const setSelectedFile = useWorkbenchStore((s) => s.setSelectedFile);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const models = useWorkbenchStore((s) => s.models);
	const providers = useWorkbenchStore((s) => s.providers);
	const mcpServers = useWorkbenchStore((s) => s.mcpServers);
	const mcpPresets = useWorkbenchStore((s) => s.mcpPresets);
	const kbSources = useWorkbenchStore((s) => s.kbSources);
	const kbPresets = useWorkbenchStore((s) => s.kbPresets);
	const browserState = useWorkbenchStore((s) => s.browserState);
	const modelRouting = useWorkbenchStore((s) => s.modelRouting);
	const roleProfiles = useWorkbenchStore((s) => s.roleProfiles);
	const skills = useWorkbenchStore((s) => s.skills);
	const execEnv = useWorkbenchStore((s) => s.execEnv);
	const workspaceExecStatus = useWorkbenchStore((s) => s.workspaceExecStatus);

	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
	const refreshTargetSourceFiles = useWorkbenchStore((s) => s.refreshTargetSourceFiles);
	const setProvidersAndModels = useWorkbenchStore((s) => s.setProvidersAndModels);
	const setMcpServers = useWorkbenchStore((s) => s.setMcpServers);
	const setKbSources = useWorkbenchStore((s) => s.setKbSources);
	const setBrowserState = useWorkbenchStore((s) => s.setBrowserState);
	const setModelRouting = useWorkbenchStore((s) => s.setModelRouting);
	const setRoleProfiles = useWorkbenchStore((s) => s.setRoleProfiles);
	const setExecEnv = useWorkbenchStore((s) => s.setExecEnv);
	const setWorkspaceExecStatus = useWorkbenchStore((s) => s.setWorkspaceExecStatus);
	const refreshExecutionState = useWorkbenchStore((s) => s.refreshExecutionState);

	const [searchQuery, setSearchQuery] = useState("");

	// Create workspace state
	const [wsName, setWsName] = useState("");
	const [wsDesc, setWsDesc] = useState("");
	const [wsRootDir, setWsRootDir] = useState("");
	const [wsMode, setWsMode] = useState<ApprovalMode>("supervised");
	const [wsModelKey, setWsModelKey] = useState("");
	const [wsBusy, setWsBusy] = useState(false);
	const [targetSourceInput, setTargetSourceInput] = useState("");
	const [savingSource, setSavingSource] = useState(false);

	// Providers & Models state (Hana 2-column curation)
	const [selectedProviderId, setSelectedProviderId] = useState<string>("");
	const [addingProvider, setAddingProvider] = useState(false);
	const [pvDisplayName, setPvDisplayName] = useState("");
	const [pvBaseUrl, setPvBaseUrl] = useState("");
	const [pvApi, setPvApi] = useState<ProviderApiProtocol>("openai-completions");
	const [pvKey, setPvKey] = useState("");
	const [customPvId, setCustomPvId] = useState("");
	const [newModelId, setNewModelId] = useState("");
	const [newModelName, setNewModelName] = useState("");
	const [newModelReasoning, setNewModelReasoning] = useState(false);

	// Model tier routing state
	const [routingReasoning, setRoutingReasoning] = useState(modelRouting.reasoningModel || "");
	const [routingFast, setRoutingFast] = useState(modelRouting.fastModel || "");
	const [routingBusy, setRoutingBusy] = useState(false);

	useEffect(() => {
		setRoutingReasoning(modelRouting.reasoningModel || "");
		setRoutingFast(modelRouting.fastModel || "");
	}, [modelRouting.reasoningModel, modelRouting.fastModel]);

	// MCP config form state
	const [mcpName, setMcpName] = useState("");
	const [mcpTransport, setMcpTransport] = useState<"stdio" | "http">("stdio");
	const [mcpCommand, setMcpCommand] = useState("");
	const [mcpArgs, setMcpArgs] = useState("");
	const [mcpUrl, setMcpUrl] = useState("");
	const [mcpJsonOpen, setMcpJsonOpen] = useState(false);
	const [mcpJsonText, setMcpJsonText] = useState("");

	// KB mount form state
	const [kbName, setKbName] = useState("");
	const [kbPath, setKbPath] = useState("");
	const [kbKind, setKbKind] = useState("markdown");

	// Unified Role Assistant editor state
	const [selectedRoleEditId, setSelectedRoleEditId] = useState("general");
	const [roleSkillMode, setRoleSkillMode] = useState<RoleSkillMode>("curated");
	const [roleCustomSkills, setRoleCustomSkills] = useState<string[]>([]);
	const [rolePromptAddon, setRolePromptAddon] = useState("");
	const [roleSkillSearch, setRoleSkillSearch] = useState("");
	const [roleEditBusy, setRoleEditBusy] = useState(false);

	const activeRoleEdit = useMemo(() => {
		if (roleProfiles.length === 0) return null;
		return roleProfiles.find((r) => r.id === selectedRoleEditId) || roleProfiles[0];
	}, [roleProfiles, selectedRoleEditId]);

	useEffect(() => {
		if (!activeRoleEdit) return;
		setRoleSkillMode(activeRoleEdit.skillMode || "curated");
		setRoleCustomSkills(activeRoleEdit.customSkills || activeRoleEdit.activeSkills || []);
		setRolePromptAddon(activeRoleEdit.promptAddon || "");
	}, [activeRoleEdit?.id, activeRoleEdit?.skillMode, activeRoleEdit?.promptAddon]);

	// Execution backend state
	const [execBackend, setExecBackend] = useState<ExecBackendType>("host");
	const [execWslDistro, setExecWslDistro] = useState("kali-linux");
	const [execWslWorkdir, setExecWslWorkdir] = useState("");
	const [execDockerContainer, setExecDockerContainer] = useState("");
	const [execDockerImage, setExecDockerImage] = useState("kalilinux/kali-rolling");
	const [execDockerWorkdir, setExecDockerWorkdir] = useState("/workspace");
	const [execDockerNetwork, setExecDockerNetwork] = useState<"bridge" | "host" | "none">("bridge");
	const [execMountWorkspace, setExecMountWorkspace] = useState(true);
	const [execMountSourceRo, setExecMountSourceRo] = useState(true);
	const [execBusy, setExecBusy] = useState(false);
	const [execTestResult, setExecTestResult] = useState<{
		ok: boolean;
		exitCode: number | null;
		output: string;
		durationMs: number;
	} | null>(null);

	useEffect(() => {
		if (!workspaceExecStatus) return;
		setExecBackend(workspaceExecStatus.backend || "host");
		setExecWslDistro(workspaceExecStatus.config.wslDistro || "kali-linux");
		setExecWslWorkdir(workspaceExecStatus.config.wslWorkdir || "");
		setExecDockerContainer(workspaceExecStatus.config.dockerContainer || "");
		setExecDockerImage(workspaceExecStatus.config.dockerImage || "kalilinux/kali-rolling");
		setExecDockerWorkdir(workspaceExecStatus.config.dockerWorkdir || "/workspace");
		setExecDockerNetwork(workspaceExecStatus.config.dockerNetwork || "bridge");
		setExecMountWorkspace(workspaceExecStatus.config.mountWorkspace !== false);
		setExecMountSourceRo(workspaceExecStatus.config.mountTargetSourceRo !== false);
		setExecTestResult(null);
	}, [workspaceExecStatus, activeWsId]);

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

	const activeProvider = useMemo(() => {
		if (providers.length === 0) return null;
		return providers.find((p) => p.id === selectedProviderId) || providers[0];
	}, [providers, selectedProviderId]);

	useEffect(() => {
		if (!activeProvider || addingProvider) return;
		setPvDisplayName(activeProvider.displayName || activeProvider.id);
		setPvBaseUrl(activeProvider.baseUrl || "");
		setPvApi((activeProvider.api as ProviderApiProtocol) || "openai-completions");
		setPvKey("");
	}, [activeProvider?.id, activeProvider?.baseUrl, activeProvider?.api, addingProvider]);

	const filteredNav = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		if (!q) return NAV_ITEMS;
		return NAV_ITEMS.filter(
			(item) => item.label.toLowerCase().includes(q) || item.keywords.includes(q),
		);
	}, [searchQuery]);

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;

	useEffect(() => {
		setTargetSourceInput(activeWorkspace?.target_source_dir || "");
	}, [activeWorkspace?.id, activeWorkspace?.target_source_dir]);

	if (!settingsOpen) return null;

	const activeTabLabel = NAV_ITEMS.find((i) => i.id === settingsTab)?.label || "系统设置";

	async function handleCreateWorkspace(e: React.FormEvent) {
		e.preventDefault();
		if (!wsName.trim()) return;
		setWsBusy(true);
		try {
			let default_provider: string | null = null;
			let default_model: string | null = null;
			if (wsModelKey.includes("::")) {
				const [p, ...rest] = wsModelKey.split("::");
				default_provider = p;
				default_model = rest.join("::");
			}
			const res = await api.createWorkspace({
				name: wsName.trim(),
				description: wsDesc.trim(),
				root_dir: wsRootDir.trim() || undefined,
				approval_mode: wsMode,
				default_provider,
				default_model,
			});
			setWorkspaces((prev) => [...prev, res.workspace]);
			selectWorkspace(res.workspace.id);
			setWsName("");
			setWsDesc("");
			setWsRootDir("");
			showToast(`已创建工作区：${res.workspace.name}`);
		} finally {
			setWsBusy(false);
		}
	}

	async function handleToggleMode(mode: ApprovalMode) {
		if (!activeWorkspace) return;
		const res = await api.updateWorkspace(activeWorkspace.id, { approval_mode: mode });
		setWorkspaces((prev) => prev.map((w) => (w.id === activeWorkspace.id ? res.workspace : w)));
		showToast(`已切换审批模式：${mode === "supervised" ? "受控审批" : "自动放行"}`);
	}

	async function handleOpenConfigFile(relPath: string) {
		if (!activeWsId) return;
		try {
			const res = await api.readWorkspaceFile(activeWsId, relPath);
			setSelectedFile(res.path, res.content);
			closeSettings();
			openPreview("editor");
		} catch (err) {
			showToast(`读取失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	return (
		<div className="settings-overlay" id="settingsModal" onClick={closeSettings}>
			<div className="settings-card" role="dialog" aria-modal="true" aria-label="系统设置" onClick={(e) => e.stopPropagation()}>
				<nav className="settings-nav">
					<div className="settings-nav-header">
						<span className="sidebar-title">系统设置</span>
						<button type="button" id="btnCloseSettings" className="btn-xs" onClick={closeSettings}>
							Esc
						</button>
					</div>

					<input
						id="settingsSearchInput"
						type="search"
						className="input-control settings-search-input"
						value={searchQuery}
						placeholder="搜索设置项..."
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

					<div className="settings-nav-list">
						{filteredNav.length === 0 ? (
							<span className="mono-sm" style={{ padding: "8px" }}>无匹配设置项</span>
						) : (
							filteredNav.map((item) => (
								<button
									key={item.id}
									type="button"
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
				</nav>

				<div className="settings-main">
					<header className="settings-main-header">
						<h2 className="settings-main-title">{activeTabLabel}</h2>
						<span className="mono-sm">{activeWorkspace ? `${activeWorkspace.name} (/${activeWorkspace.slug})` : "-"}</span>
					</header>

					<div className="settings-main-body">
						{settingsTab === "workspace" && (
							<>
								<div className="inspector-card">
									<div className="section-header">
										<span>当前工作区</span>
										<span className="badge">共 {workspaces.length} 个</span>
									</div>
									<div className="mono-sm">根目录：{activeWorkspace?.root_dir || "-"}</div>
									<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
										<button type="button" className="btn-secondary" onClick={() => handleOpenConfigFile("scope.json")}>
											编辑 scope.json
										</button>
										<button type="button" className="btn-secondary" onClick={() => handleOpenConfigFile("AGENTS.md")}>
											编辑 AGENTS.md
										</button>
										<button type="button" className="btn-secondary" onClick={() => handleOpenConfigFile("state/assets.json")}>
											编辑 assets.json
										</button>
									</div>
								</div>

								<form
									className="inspector-card"
									onSubmit={async (e) => {
										e.preventDefault();
										if (!activeWorkspace) return;
										setSavingSource(true);
										try {
											const res = await api.updateWorkspace(activeWorkspace.id, {
												target_source_dir: targetSourceInput.trim(),
											});
											setWorkspaces((prev) =>
												prev.map((w) => (w.id === activeWorkspace.id ? res.workspace : w)),
											);
											await refreshTargetSourceFiles("");
											showToast(
												res.workspace.target_source_dir
													? "目标源码已挂载（只读）"
													: "已取消挂载目标源码",
											);
										} catch (err) {
											showToast(err instanceof Error ? err.message : "挂载目标源码失败");
										} finally {
											setSavingSource(false);
										}
									}}
								>
									<div className="section-header">
										<span>目标源码目录（只读白盒联动）</span>
										<span className={`badge ${activeWorkspace?.target_source_dir ? "ok" : ""}`}>
											{activeWorkspace?.target_source_dir ? "已挂载" : "未挂载"}
										</span>
									</div>
									<div className="mono-sm">
										可将待审计源码或解包目录（如 JADX / wxapkg 还原目录）只读挂载到当前工作区，Agent 可通过 source_list / source_read / source_grep 查阅且绝不会修改原文件。
									</div>
									<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
										<input
											id="wsTargetSourceInput"
											className="input-control"
											style={{ flex: 1, minWidth: "220px" }}
											value={targetSourceInput}
											onChange={(e) => setTargetSourceInput(e.target.value)}
											placeholder="输入本地源码目录路径（如 /path/to/target-src 或解包输出目录）"
										/>
										<button
											type="submit"
											id="btnSaveTargetSource"
											className="btn-primary"
											disabled={savingSource || !activeWorkspace}
										>
											{savingSource ? "保存中..." : "保存源码目录"}
										</button>
										{activeWorkspace?.target_source_dir && (
											<button
												type="button"
												id="btnClearTargetSource"
												className="btn-secondary"
												disabled={savingSource}
												onClick={async () => {
													if (!activeWorkspace) return;
													setSavingSource(true);
													try {
														const res = await api.updateWorkspace(activeWorkspace.id, {
															target_source_dir: "",
														});
														setWorkspaces((prev) =>
															prev.map((w) => (w.id === activeWorkspace.id ? res.workspace : w)),
														);
														setTargetSourceInput("");
														await refreshTargetSourceFiles("");
														showToast("已取消挂载目标源码");
													} finally {
														setSavingSource(false);
													}
												}}
											>
												取消挂载
											</button>
										)}
									</div>
								</form>

								<div className="inspector-card" id="workspaceExecBackendCard" style={{ gap: "10px" }}>
									<div className="section-header">
										<span>执行后端 (Execution Backend)</span>
										<div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
											<span className={`badge ${workspaceExecStatus?.ready ? "ok" : "warn"}`}>
												{workspaceExecStatus?.summary || "未探测"}
											</span>
											<button
												type="button"
												id="btnRefreshExecEnv"
												className="btn-xs"
												disabled={execBusy}
												onClick={async () => {
													setExecBusy(true);
													try {
														await refreshExecutionState();
														showToast("已刷新本地 WSL2 / Docker 环境状态");
													} finally {
														setExecBusy(false);
													}
												}}
											>
												重新探测
											</button>
										</div>
									</div>

									<div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "flex-end" }}>
										<label className="form-field" style={{ flex: 1, minWidth: "200px" }}>
											<span>命令路由目标</span>
											<select
												id="wsExecBackendSelect"
												className="select-control"
												value={execBackend}
												disabled={execBusy || !activeWorkspace}
												onChange={(e) => setExecBackend(e.target.value as ExecBackendType)}
											>
												<option value="host">宿主机 (Host PowerShell / Shell)</option>
												<option value="wsl">WSL2 Linux ({execEnv?.wslDistros[0] || "kali-linux"})</option>
												<option value="docker">Docker 容器 (持久化隔离沙箱)</option>
											</select>
										</label>
										<div className="mono-sm" style={{ flex: 2, minWidth: "220px", paddingBottom: "6px" }}>
											环境探测：WSL2 {execEnv?.wslAvailable ? `可用 (${execEnv.wslDistros.join(", ")})` : "不可用"} | Docker {execEnv?.dockerAvailable ? execEnv.dockerVersion : "未检测到"}
										</div>
									</div>

									{execBackend === "wsl" && (
										<div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
											<label className="form-field" style={{ flex: 1, minWidth: "180px" }}>
												<span>WSL2 发行版</span>
												<select
													id="execWslDistroSelect"
													className="select-control"
													value={execWslDistro}
													onChange={(e) => setExecWslDistro(e.target.value)}
												>
													{Array.from(new Set([execWslDistro, ...(execEnv?.wslDistros || ["kali-linux"])])).map((d) => (
														<option key={d} value={d}>{d}</option>
													))}
												</select>
											</label>
											<label className="form-field" style={{ flex: 2, minWidth: "220px" }}>
												<span>Linux 工作目录（留空则自动映射当前工作区）</span>
												<input
													id="execWslWorkdirInput"
													className="input-control"
													value={execWslWorkdir}
													onChange={(e) => setExecWslWorkdir(e.target.value)}
													placeholder="可选，例如 ~/pentest-workspace"
												/>
											</label>
										</div>
									)}

									{execBackend === "docker" && (
										<div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
											<div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
												<label className="form-field" style={{ flex: 1, minWidth: "170px" }}>
													<span>容器名称</span>
													<input
														id="execDockerContainerInput"
														className="input-control"
														value={execDockerContainer}
														onChange={(e) => setExecDockerContainer(e.target.value)}
														placeholder="secdeck-default-lab"
													/>
												</label>
												<label className="form-field" style={{ flex: 1, minWidth: "170px" }}>
													<span>绑定已有容器（可选）</span>
													<select
														id="execDockerExistingSelect"
														className="select-control"
														value=""
														onChange={(e) => {
															const picked = execEnv?.dockerContainers.find((c) => c.name === e.target.value);
															if (!picked) return;
															setExecDockerContainer(picked.name);
															setExecDockerImage(picked.image);
														}}
													>
														<option value="">从本机容器列表填入...</option>
														{(execEnv?.dockerContainers || []).map((c) => (
															<option key={c.name} value={c.name}>
																{c.name} ({c.state} / {c.image})
															</option>
														))}
													</select>
												</label>
												<label className="form-field" style={{ flex: 1, minWidth: "170px" }}>
													<span>镜像名称</span>
													<input
														id="execDockerImageInput"
														className="input-control"
														value={execDockerImage}
														onChange={(e) => setExecDockerImage(e.target.value)}
														placeholder="kalilinux/kali-rolling"
													/>
												</label>
											</div>

											<div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "flex-end" }}>
												<label className="form-field" style={{ flex: 1, minWidth: "160px" }}>
													<span>容器内工作目录</span>
													<input
														id="execDockerWorkdirInput"
														className="input-control"
														value={execDockerWorkdir}
														onChange={(e) => setExecDockerWorkdir(e.target.value)}
														placeholder="/workspace"
													/>
												</label>
												<label className="form-field" style={{ width: "140px" }}>
													<span>网络模式</span>
													<select
														id="execDockerNetworkSelect"
														className="select-control"
														value={execDockerNetwork}
														onChange={(e) => setExecDockerNetwork(e.target.value as "bridge" | "host" | "none")}
													>
														<option value="bridge">bridge (默认)</option>
														<option value="host">host</option>
														<option value="none">none (断网隔离)</option>
													</select>
												</label>
												<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px", paddingBottom: "6px" }}>
													<input
														type="checkbox"
														checked={execMountWorkspace}
														onChange={(e) => setExecMountWorkspace(e.target.checked)}
													/>
													挂载工作区目录
												</label>
												<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px", paddingBottom: "6px" }}>
													<input
														type="checkbox"
														checked={execMountSourceRo}
														onChange={(e) => setExecMountSourceRo(e.target.checked)}
													/>
													只读挂载源码至 /target-src
												</label>
											</div>

											<div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
												<button
													type="button"
													id="btnDockerStart"
													className="btn-secondary"
													disabled={execBusy || !activeWorkspace || !execEnv?.dockerAvailable}
													onClick={async () => {
														if (!activeWorkspace) return;
														setExecBusy(true);
														try {
															await api.updateWorkspaceExecution(activeWorkspace.id, {
																backend: execBackend,
																config: {
																	wslDistro: execWslDistro,
																	wslWorkdir: execWslWorkdir,
																	dockerContainer: execDockerContainer,
																	dockerImage: execDockerImage,
																	dockerWorkdir: execDockerWorkdir,
																	dockerNetwork: execDockerNetwork,
																	mountWorkspace: execMountWorkspace,
																	mountTargetSourceRo: execMountSourceRo,
																},
															});
															const res = await api.manageWorkspaceContainer(activeWorkspace.id, "start");
															setExecEnv(res.env);
															setWorkspaceExecStatus(res.status);
															showToast(res.message);
														} catch (err) {
															showToast(`容器操作失败：${err instanceof Error ? err.message : String(err)}`);
														} finally {
															setExecBusy(false);
														}
													}}
												>
													启动 / 创建容器
												</button>
												<button
													type="button"
													id="btnDockerStop"
													className="btn-xs"
													disabled={execBusy || !activeWorkspace || workspaceExecStatus?.containerState !== "running"}
													onClick={async () => {
														if (!activeWorkspace) return;
														setExecBusy(true);
														try {
															const res = await api.manageWorkspaceContainer(activeWorkspace.id, "stop");
															setExecEnv(res.env);
															setWorkspaceExecStatus(res.status);
															showToast(res.message);
														} catch (err) {
															showToast(`停止容器失败：${err instanceof Error ? err.message : String(err)}`);
														} finally {
															setExecBusy(false);
														}
													}}
												>
													停止容器
												</button>
												<button
													type="button"
													id="btnDockerRemove"
													className="btn-xs"
													disabled={
														execBusy ||
														!activeWorkspace ||
														workspaceExecStatus?.containerState === "missing" ||
														!workspaceExecStatus?.containerManaged
													}
													title="出于安全保护，仅允许销毁由 SecDeck 创建并托管的容器"
													onClick={async () => {
														if (!activeWorkspace) return;
														setExecBusy(true);
														try {
															const res = await api.manageWorkspaceContainer(activeWorkspace.id, "remove");
															setExecEnv(res.env);
															setWorkspaceExecStatus(res.status);
															showToast(res.message);
														} catch (err) {
															showToast(`删除容器失败：${err instanceof Error ? err.message : String(err)}`);
														} finally {
															setExecBusy(false);
														}
													}}
												>
													删除托管容器
												</button>
											</div>
										</div>
									)}

									<div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", flexWrap: "wrap" }}>
										<button
											type="button"
											id="btnTestExecBackend"
											className="btn-secondary"
											disabled={execBusy || !activeWorkspace}
											onClick={async () => {
												if (!activeWorkspace) return;
												setExecBusy(true);
												try {
													const saved = await api.updateWorkspaceExecution(activeWorkspace.id, {
														backend: execBackend,
														config: {
															wslDistro: execWslDistro,
															wslWorkdir: execWslWorkdir,
															dockerContainer: execDockerContainer,
															dockerImage: execDockerImage,
															dockerWorkdir: execDockerWorkdir,
															dockerNetwork: execDockerNetwork,
															mountWorkspace: execMountWorkspace,
															mountTargetSourceRo: execMountSourceRo,
														},
													});
													setWorkspaces((prev) =>
														prev.map((w) => (w.id === activeWorkspace.id ? saved.workspace : w)),
													);
													setWorkspaceExecStatus(saved.status);
													const testRes = await api.testWorkspaceExecution(activeWorkspace.id);
													setExecTestResult(testRes.result);
													showToast(testRes.result.ok ? `连通性测试通过 (${testRes.result.durationMs}ms)` : "连通性测试未通过");
												} catch (err) {
													showToast(`测试失败：${err instanceof Error ? err.message : String(err)}`);
												} finally {
													setExecBusy(false);
												}
											}}
										>
											测试连通性
										</button>
										<button
											type="button"
											id="btnSaveExecBackend"
											className="btn-primary"
											disabled={execBusy || !activeWorkspace}
											onClick={async () => {
												if (!activeWorkspace) return;
												setExecBusy(true);
												try {
													const res = await api.updateWorkspaceExecution(activeWorkspace.id, {
														backend: execBackend,
														config: {
															wslDistro: execWslDistro,
															wslWorkdir: execWslWorkdir,
															dockerContainer: execDockerContainer,
															dockerImage: execDockerImage,
															dockerWorkdir: execDockerWorkdir,
															dockerNetwork: execDockerNetwork,
															mountWorkspace: execMountWorkspace,
															mountTargetSourceRo: execMountSourceRo,
														},
													});
													setWorkspaces((prev) =>
														prev.map((w) => (w.id === activeWorkspace.id ? res.workspace : w)),
													);
													setWorkspaceExecStatus(res.status);
													showToast(`执行后端已保存：${res.status.summary}`);
												} catch (err) {
													showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
												} finally {
													setExecBusy(false);
												}
											}}
										>
											{execBusy ? "处理中..." : "保存执行后端"}
										</button>
									</div>

									{execTestResult && (
										<pre id="execTestResultPre" className="kb-preview-pre" style={{ maxHeight: "140px", marginTop: "4px" }}>
											{`[${execTestResult.ok ? "OK" : "FAIL"} | ${execTestResult.durationMs}ms | exit=${execTestResult.exitCode}]\n${execTestResult.output}`}
										</pre>
									)}
								</div>

								<form className="inspector-card" onSubmit={handleCreateWorkspace}>
									<div className="section-header">
										<span>创建隔离工作区</span>
									</div>
									<label className="form-field">
										<span>名称</span>
										<input
											id="wsNameInput"
											className="input-control"
											placeholder="例如：Target-Alpha"
											value={wsName}
											onChange={(e) => setWsName(e.target.value)}
										/>
									</label>
									<label className="form-field">
										<span>说明</span>
										<input
											id="wsDescInput"
											className="input-control"
											placeholder="授权测试 / CTF 范围说明"
											value={wsDesc}
											onChange={(e) => setWsDesc(e.target.value)}
										/>
									</label>
									<label className="form-field">
										<span>绑定本地文件夹（可选，留空则在 data/workspaces 下自动创建；运行态收敛到 .secdeck/）</span>
										<input
											id="wsRootDirInput"
											className="input-control"
											placeholder="例如：/path/to/your-project（不覆写原目录文件）"
											value={wsRootDir}
											onChange={(e) => setWsRootDir(e.target.value)}
										/>
									</label>
									<div style={{ display: "flex", gap: "10px" }}>
										<label className="form-field" style={{ flex: 1 }}>
											<span>审批模式</span>
											<select
												id="wsModeSelect"
												className="select-control"
												value={wsMode}
												onChange={(e) => setWsMode(e.target.value as ApprovalMode)}
											>
												<option value="supervised">受控审批 (supervised)</option>
												<option value="auto">自动放行 (auto)</option>
											</select>
										</label>
										<label className="form-field" style={{ flex: 1 }}>
											<span>默认模型</span>
											<select
												id="wsModelSelect"
												className="select-control"
												value={wsModelKey}
												onChange={(e) => setWsModelKey(e.target.value)}
											>
												<option value="">随全局默认</option>
												{models.map((m) => (
													<option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
														{m.provider} / {m.name}
													</option>
												))}
											</select>
										</label>
									</div>
									<div style={{ display: "flex", justifyContent: "flex-end" }}>
										<button type="submit" id="btnConfirmCreateWs" className="btn-primary" disabled={wsBusy || !wsName.trim()}>
											{wsBusy ? "创建中..." : "创建工作区"}
										</button>
									</div>
								</form>
							</>
						)}

						{settingsTab === "assistants" && (
							<div className="providers-split" id="assistantsSettingsPanel">
								<div className="pv-list">
									<div style={{ marginBottom: "4px" }}>
										<span className="mono-sm" style={{ fontWeight: 600 }}>
											统一助手预设 ({roleProfiles.length})
										</span>
									</div>
									{roleProfiles.map((rp) => {
										const isActive = activeRoleEdit?.id === rp.id;
										return (
											<button
												key={rp.id}
												type="button"
												id={`btnSelectRoleEdit-${rp.id}`}
												className={`pv-item${isActive ? " active" : ""}`}
												onClick={() => setSelectedRoleEditId(rp.id)}
											>
												<span className="pv-item-left">
													<span className="pv-item-name">{rp.name}</span>
												</span>
												<span className="badge">{rp.activeSkillCount ?? 0}</span>
											</button>
										);
									})}
								</div>

								<div className="pv-detail">
									{activeRoleEdit && (
										<div className="inspector-card" style={{ gap: "10px" }}>
											<div className="section-header">
												<span>{activeRoleEdit.name} ({activeRoleEdit.id})</span>
												<span className="badge ok">
													当前激活 {activeRoleEdit.activeSkillCount ?? 0} 项技能
												</span>
											</div>
											<div className="mono-sm">{activeRoleEdit.description}</div>

											<div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "flex-end" }}>
												<label className="form-field" style={{ flex: 1, minWidth: "200px" }}>
													<span>技能装配策略</span>
													<select
														id="roleSkillModeSelect"
														className="select-control"
														value={roleSkillMode}
														onChange={(e) => setRoleSkillMode(e.target.value as RoleSkillMode)}
													>
														<option value="curated">按助手领域自动精简装配（推荐）</option>
														<option value="custom">自定义勾选专属技能集</option>
														<option value="workspace">跟随当前工作区全部启用技能</option>
														<option value="none">零技能模式（仅保留提示词与工具）</option>
													</select>
												</label>
												<div className="mono-sm" style={{ paddingBottom: "6px" }}>
													模型分层：{activeRoleEdit.defaultTier} | 推荐能力包：{activeRoleEdit.recommendedToolpacks.join(", ") || "无"}
												</div>
											</div>

											<div style={{ display: "flex", gap: "4px", flexWrap: "wrap", alignItems: "center" }}>
												<span className="mono-sm">本次注入技能：</span>
												{(activeRoleEdit.activeSkills || []).length === 0 ? (
													<span className="mono-sm">无</span>
												) : (
													(activeRoleEdit.activeSkills || []).map((name) => (
														<code key={name} className="badge">{name}</code>
													))
												)}
											</div>

											{roleSkillMode === "custom" && (
												<div style={{ display: "flex", flexDirection: "column", gap: "6px", borderTop: "1px solid var(--border)", paddingTop: "8px" }}>
													<input
														id="roleCustomSkillSearch"
														className="input-control"
														value={roleSkillSearch}
														onChange={(e) => setRoleSkillSearch(e.target.value)}
														placeholder="筛选技能名称以加入当前助手..."
													/>
													<div className="bundle-skills-list" style={{ maxHeight: "170px" }}>
														{skills
															.filter((s) => {
																const q = roleSkillSearch.trim().toLowerCase();
																return !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
															})
															.slice(0, 60)
															.map((s) => {
																const checked = roleCustomSkills.includes(s.name);
																return (
																	<label key={s.name} className="bundle-skill-row">
																		<input
																			type="checkbox"
																			checked={checked}
																			onChange={(e) => {
																				const on = e.target.checked;
																				setRoleCustomSkills((prev) =>
																					on ? [...prev, s.name] : prev.filter((n) => n !== s.name),
																				);
																			}}
																		/>
																		<span className="bundle-skill-meta">
																			<strong style={{ fontSize: "12px" }}>{s.name}</strong>
																			<div className="mono-sm">{s.description}</div>
																		</span>
																	</label>
																);
															})}
													</div>
												</div>
											)}

											<label className="form-field">
												<span>助手系统提示词（主会话与 spawn_subagent 子代理共用）</span>
												<textarea
													id="rolePromptAddonInput"
													className="input-control"
													rows={4}
													value={rolePromptAddon}
													onChange={(e) => setRolePromptAddon(e.target.value)}
												/>
											</label>

											<div style={{ display: "flex", justifyContent: "flex-end" }}>
												<button
													type="button"
													id="btnSaveRoleProfile"
													className="btn-primary"
													disabled={roleEditBusy}
													onClick={async () => {
														setRoleEditBusy(true);
														try {
															const res = await api.updateRoleProfile(
																activeRoleEdit.id,
																{
																	skillMode: roleSkillMode,
																	customSkills: roleCustomSkills,
																	promptAddon: rolePromptAddon,
																	workspaceId: activeWsId || undefined,
																},
															);
															setRoleProfiles(res.profiles);
															showToast(`已保存助手「${activeRoleEdit.name}」装配配置`);
														} catch (err) {
															showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
														} finally {
															setRoleEditBusy(false);
														}
													}}
												>
													{roleEditBusy ? "保存中..." : "保存助手配置"}
												</button>
											</div>
										</div>
									)}
								</div>
							</div>
						)}

						{settingsTab === "providers" && (
							<div style={{ display: "flex", flexDirection: "column", gap: "12px", height: "100%", minHeight: 0 }}>
								<div className="inspector-card" id="modelTierRoutingCard" style={{ gap: "8px", flexShrink: 0 }}>
									<div className="section-header">
										<span>模型分层路由 (Model Tier Routing)</span>
										<span className="mono-sm">切换角色配置或子代理时按分层自动选取对应模型</span>
									</div>
									<div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "flex-end" }}>
										<label className="form-field" style={{ flex: 1, minWidth: "200px" }}>
											<span>深度推理模型 (reasoning)</span>
											<select
												id="routingReasoningSelect"
												className="select-control"
												value={routingReasoning}
												onChange={(e) => setRoutingReasoning(e.target.value)}
											>
												<option value="">跟随当前会话默认</option>
												{models.map((m) => (
													<option key={`r::${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
														{m.provider} / {m.name}
													</option>
												))}
											</select>
										</label>
										<label className="form-field" style={{ flex: 1, minWidth: "200px" }}>
											<span>快速执行模型 (fast)</span>
											<select
												id="routingFastSelect"
												className="select-control"
												value={routingFast}
												onChange={(e) => setRoutingFast(e.target.value)}
											>
												<option value="">跟随当前会话默认</option>
												{models.map((m) => (
													<option key={`f::${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
														{m.provider} / {m.name}
													</option>
												))}
											</select>
										</label>
										<button
											type="button"
											id="btnSaveModelRouting"
											className="btn-primary"
											disabled={routingBusy}
											onClick={async () => {
												setRoutingBusy(true);
												try {
													const res = await api.saveModelRouting({
														reasoningModel: routingReasoning,
														fastModel: routingFast,
													});
													setModelRouting(res.modelRouting);
													showToast("模型分层路由已保存");
												} catch (err) {
													showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
												} finally {
													setRoutingBusy(false);
												}
											}}
										>
											{routingBusy ? "保存中..." : "保存路由"}
										</button>
									</div>
								</div>

								<div className="providers-split" style={{ flex: 1, minHeight: 0 }}>
								<div className="pv-list">
									<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
										<span className="mono-sm" style={{ fontWeight: 600 }}>供应商 ({providers.length})</span>
										<button
											type="button"
											id="btnAddCustomProvider"
											className="btn-xs"
											onClick={() => {
												setAddingProvider((v) => !v);
												setCustomPvId("");
												setPvDisplayName("");
												setPvBaseUrl("https://api.openai.com/v1");
												setPvApi("openai-completions");
												setPvKey("");
											}}
										>
											{addingProvider ? "取消" : "+ 自定义"}
										</button>
									</div>
									{providers.map((pv) => {
										const enabledCount = pv.models.filter((m) => m.enabled).length;
										const isActive = !addingProvider && activeProvider?.id === pv.id;
										return (
											<button
												key={pv.id}
												type="button"
												data-provider-id={pv.id}
												className={`pv-item${isActive ? " active" : ""}`}
												onClick={() => {
													setAddingProvider(false);
													setSelectedProviderId(pv.id);
												}}
											>
												<span className="pv-item-left">
													<span className={`pv-status-dot ${pv.hasKey ? "ready" : "off"}`} />
													<span className="pv-item-name">{pv.displayName}</span>
												</span>
												<span className="badge">{enabledCount}/{pv.models.length}</span>
											</button>
										);
									})}
								</div>

								<div className="pv-detail">
									{addingProvider ? (
										<form
											className="inspector-card"
											onSubmit={async (e) => {
												e.preventDefault();
												if (!customPvId.trim() || !pvBaseUrl.trim()) return;
												const res = await api.saveProvider(customPvId.trim(), {
													displayName: pvDisplayName.trim() || customPvId.trim(),
													baseUrl: pvBaseUrl.trim(),
													api: pvApi,
													apiKey: pvKey.trim() || undefined,
													isCustom: true,
												});
												setProvidersAndModels(res.providers, res.models);
												setSelectedProviderId(customPvId.trim());
												setAddingProvider(false);
												showToast(`已添加供应商：${customPvId.trim()}`);
											}}
										>
											<div className="section-header">
												<span>新增自定义供应商</span>
											</div>
											<label className="form-field">
												<span>供应商 ID (slug)</span>
												<input
													id="customProviderId"
													className="input-control"
													value={customPvId}
													onChange={(e) => setCustomPvId(e.target.value)}
													placeholder="例如 openrouter 或 my-vllm"
												/>
											</label>
											<label className="form-field">
												<span>显示名称</span>
												<input
													id="customProviderName"
													className="input-control"
													value={pvDisplayName}
													onChange={(e) => setPvDisplayName(e.target.value)}
													placeholder="界面展示名称"
												/>
											</label>
											<label className="form-field">
												<span>Base URL</span>
												<input
													id="customProviderBaseUrl"
													className="input-control"
													value={pvBaseUrl}
													onChange={(e) => setPvBaseUrl(e.target.value)}
													placeholder="https://api.example.com/v1"
												/>
											</label>
											<label className="form-field">
												<span>API 协议</span>
												<select
													id="customProviderApi"
													className="select-control"
													value={pvApi}
													onChange={(e) => setPvApi(e.target.value as ProviderApiProtocol)}
												>
													<option value="openai-completions">openai-completions</option>
													<option value="anthropic-messages">anthropic-messages</option>
													<option value="google-generative-ai">google-generative-ai</option>
													<option value="openai-responses">openai-responses</option>
												</select>
											</label>
											<label className="form-field">
												<span>API Key（本地模型可留空）</span>
												<input
													id="customProviderKey"
													type="password"
													className="input-control"
													value={pvKey}
													onChange={(e) => setPvKey(e.target.value)}
													placeholder="sk-..."
												/>
											</label>
											<button type="submit" className="btn-primary">保存供应商</button>
										</form>
									) : activeProvider ? (
										<>
											<form
												className="inspector-card"
												onSubmit={async (e) => {
													e.preventDefault();
													const res = await api.saveProvider(activeProvider.id, {
														displayName: pvDisplayName.trim() || activeProvider.displayName,
														baseUrl: pvBaseUrl.trim() || activeProvider.baseUrl,
														api: pvApi,
														apiKey: pvKey.trim() || undefined,
														isCustom: activeProvider.isCustom,
													});
													setProvidersAndModels(res.providers, res.models);
													setPvKey("");
													showToast(`已保存供应商配置：${activeProvider.id}`);
												}}
											>
												<div className="section-header">
													<span>{activeProvider.displayName} ({activeProvider.id})</span>
													<span className={`badge ${activeProvider.hasKey ? "ok" : ""}`}>
														{activeProvider.hasKey ? "密钥已就绪" : "未配置密钥"}
													</span>
												</div>
												<div style={{ display: "flex", gap: "8px" }}>
													<label className="form-field" style={{ flex: 1 }}>
														<span>显示名称</span>
														<input
															className="input-control"
															value={pvDisplayName}
															onChange={(e) => setPvDisplayName(e.target.value)}
														/>
													</label>
													<label className="form-field" style={{ width: "175px" }}>
														<span>API 协议</span>
														<select
															className="select-control"
															value={pvApi}
															onChange={(e) => setPvApi(e.target.value as ProviderApiProtocol)}
														>
															<option value="openai-completions">openai-completions</option>
															<option value="anthropic-messages">anthropic-messages</option>
															<option value="google-generative-ai">google-generative-ai</option>
															<option value="openai-responses">openai-responses</option>
														</select>
													</label>
												</div>
												<label className="form-field">
													<span>Base URL</span>
													<input
														id="pvBaseUrlInput"
														className="input-control"
														value={pvBaseUrl}
														onChange={(e) => setPvBaseUrl(e.target.value)}
														placeholder="https://api.deepseek.com/v1"
													/>
												</label>
												<label className="form-field">
													<span>API Key</span>
													<input
														id="pvApiKeyInput"
														type="password"
														className="input-control"
														value={pvKey}
														onChange={(e) => setPvKey(e.target.value)}
														placeholder={activeProvider.hasKey ? "********（留空则保持当前密钥）" : "输入 API Key..."}
													/>
												</label>
												<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
													{activeProvider.isCustom ? (
														<button
															type="button"
															className="btn-danger"
															onClick={async () => {
																const res = await api.deleteProvider(activeProvider.id);
																setProvidersAndModels(res.providers, res.models);
																setSelectedProviderId("");
																showToast(`已移除供应商：${activeProvider.id}`);
															}}
														>
															删除供应商
														</button>
													) : (
														<span className="mono-sm">对话页模型选择框仅展示下方勾选启用的模型。</span>
													)}
													<button type="submit" id="btnSaveProvider" className="btn-primary">
														保存配置
													</button>
												</div>
											</form>

											<div className="inspector-card">
												<div className="section-header">
													<span>模型清单（当前已勾选 {activeProvider.models.filter((m) => m.enabled).length} 个）</span>
													<span className="badge ok">对话区共 {models.length} 个可用</span>
												</div>
												<div style={{ display: "flex", flexDirection: "column", gap: "4px", maxHeight: "240px", overflowY: "auto" }}>
													{activeProvider.models.map((m) => (
														<div key={m.id} className="pv-model-row">
															<label style={{ display: "flex", alignItems: "center", gap: "8px", flex: 1, minWidth: 0, cursor: "pointer" }}>
																<input
																	type="checkbox"
																	data-model-toggle={`${activeProvider.id}::${m.id}`}
																	checked={m.enabled}
																	onChange={async (e) => {
																		const res = await api.toggleModel(
																			activeProvider.id,
																			m.id,
																			e.target.checked,
																		);
																		setProvidersAndModels(res.providers, res.models);
																	}}
																/>
																<div style={{ minWidth: 0 }}>
																	<div style={{ fontSize: "12.5px", fontWeight: 600 }}>{m.name}</div>
																	<div className="mono-sm">{m.id}</div>
																</div>
															</label>
															<div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
																{m.reasoning && <span className="badge">推理</span>}
																<span className="badge">{Math.round(m.contextWindow / 1000)}k</span>
																{!m.inCatalog && (
																	<button
																		type="button"
																		className="btn-xs"
																		onClick={async () => {
																			const res = await api.deleteProviderModel(activeProvider.id, m.id);
																			setProvidersAndModels(res.providers, res.models);
																		}}
																	>
																		删除
																	</button>
																)}
															</div>
														</div>
													))}
												</div>

												<form
													style={{ display: "flex", gap: "6px", alignItems: "center", marginTop: "6px", flexWrap: "wrap" }}
													onSubmit={async (e) => {
														e.preventDefault();
														if (!newModelId.trim()) return;
														const res = await api.addProviderModel(activeProvider.id, {
															modelId: newModelId.trim(),
															displayName: newModelName.trim() || newModelId.trim(),
															reasoning: newModelReasoning,
															enabled: true,
														});
														setProvidersAndModels(res.providers, res.models);
														setNewModelId("");
														setNewModelName("");
														setNewModelReasoning(false);
														showToast("模型已添加并启用");
													}}
												>
													<input
														id="newModelIdInput"
														className="input-control"
														style={{ flex: 1, minWidth: "120px" }}
														value={newModelId}
														onChange={(e) => setNewModelId(e.target.value)}
														placeholder="新增模型 ID（如 qwen3:14b）"
													/>
													<input
														id="newModelNameInput"
														className="input-control"
														style={{ width: "120px" }}
														value={newModelName}
														onChange={(e) => setNewModelName(e.target.value)}
														placeholder="显示名称"
													/>
													<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
														<input
															type="checkbox"
															checked={newModelReasoning}
															onChange={(e) => setNewModelReasoning(e.target.checked)}
														/>
														支持推理
													</label>
													<button type="submit" id="btnAddProviderModel" className="btn-secondary">
														+ 添加模型
													</button>
												</form>
											</div>
										</>
									) : null}
								</div>
							</div>
							</div>
						)}

						{settingsTab === "security" && (
							<div className="inspector-card">
								<div className="section-header">
									<span>执行策略与 Hanako 安全护栏</span>
									<span className={`pill-toggle ${activeWorkspace?.approval_mode || "supervised"}`}>
										{activeWorkspace?.approval_mode === "auto" ? "自动放行" : "受控审批"}
									</span>
								</div>
								<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
									<button
										type="button"
										className={activeWorkspace?.approval_mode === "supervised" ? "btn-primary" : "btn-secondary"}
										onClick={() => handleToggleMode("supervised")}
									>
										受控审批（写文件 / 执行命令前需确认）
									</button>
									<button
										type="button"
										className={activeWorkspace?.approval_mode === "auto" ? "btn-primary" : "btn-secondary"}
										onClick={() => handleToggleMode("auto")}
									>
										自动放行（仅限作用域内目标自动执行）
									</button>
								</div>
								<div className="mono-sm">
									已强制启用模块：win32-bash-guard（&gt;nul 重定向防护）、link-aware-fs 符号链接路径校验、scope.json 网段/域名严格校验、log-redactor + pii-guard + secret-fingerprint 自动脱敏。可在左侧“活动记录”查看工具调用审计日志。
								</div>
							</div>
						)}

						{settingsTab === "mcp" && (
							<>
								{mcpPresets.length > 0 && (
									<div className="inspector-card">
										<div className="section-header">
											<span>检测到的本地 MCP 预设</span>
										</div>
										<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
											{mcpPresets.map((preset) => {
												const alreadyAdded = mcpServers.some((s) => s.server.name === preset.name);
												return (
													<button
														key={preset.id}
														type="button"
														id={`btnInstallMcpPreset-${preset.id}`}
														className="btn-secondary"
														disabled={!preset.available || !activeWsId || alreadyAdded}
														onClick={async () => {
															if (!activeWsId) return;
															const res = await api.addMcpServer(activeWsId, {
																name: preset.name,
																transport: preset.transport,
																command: preset.command,
																args: preset.args,
															});
															setMcpServers((prev) => [...prev, res.server]);
															showToast(`已添加 MCP：${preset.name}`);
														}}
													>
														{alreadyAdded
															? `${preset.name}（已添加）`
															: preset.available
																? `+ 一键安装 ${preset.name}`
																: `${preset.name}（未检测到文件）`}
													</button>
												);
											})}
											<button
												type="button"
												id="btnToggleMcpJson"
												className="btn-xs"
												onClick={() => setMcpJsonOpen((v) => !v)}
											>
												{mcpJsonOpen ? "收起 JSON 导入" : "粘贴 mcpServers JSON"}
											</button>
										</div>
									</div>
								)}

								{mcpJsonOpen && (
									<div className="inspector-card" id="mcpJsonImportCard">
										<div className="section-header">
											<span>批量导入标准 mcpServers JSON</span>
										</div>
										<textarea
											id="mcpJsonInput"
											className="input-control"
											rows={5}
											value={mcpJsonText}
											onChange={(e) => setMcpJsonText(e.target.value)}
											placeholder='{"mcpServers":{"my-tool":{"command":"node","args":["index.js"]}}}'
										/>
										<div style={{ display: "flex", justifyContent: "flex-end" }}>
											<button
												type="button"
												id="btnImportMcpJson"
												className="btn-primary"
												disabled={!activeWsId || !mcpJsonText.trim()}
												onClick={async () => {
													if (!activeWsId) return;
													try {
														const res = await api.importMcpJson(activeWsId, mcpJsonText);
														setMcpServers(() => res.servers);
														setMcpJsonText("");
														setMcpJsonOpen(false);
														showToast(`成功导入 ${res.added.length} 个 MCP 服务`);
													} catch (err) {
														showToast(err instanceof Error ? err.message : "JSON 导入失败");
													}
												}}
											>
												导入并连接
											</button>
										</div>
									</div>
								)}

								<form
									className="inspector-card"
									onSubmit={async (e) => {
										e.preventDefault();
										if (!activeWsId || !mcpName.trim()) return;
										const args = mcpArgs.trim() ? mcpArgs.trim().split(/\s+/) : [];
										const res = await api.addMcpServer(activeWsId, {
											name: mcpName.trim(),
											transport: mcpTransport,
											command: mcpTransport === "stdio" ? mcpCommand.trim() : undefined,
											args: mcpTransport === "stdio" ? args : undefined,
											url: mcpTransport === "http" ? mcpUrl.trim() : undefined,
										});
										setMcpServers((prev) => [...prev, res.server]);
										setMcpName("");
										setMcpCommand("");
										setMcpArgs("");
										setMcpUrl("");
										showToast(`MCP ${res.server.server.name}：${res.server.connected ? "连接成功" : "连接失败"}`);
									}}
								>
									<div className="section-header">
										<span>手动添加 MCP 服务 (Hanako Stdio / AutoHttp)</span>
									</div>
									<div style={{ display: "flex", gap: "6px" }}>
										<input
											id="mcpNameInput"
											className="input-control"
											value={mcpName}
											onChange={(e) => setMcpName(e.target.value)}
											placeholder="服务名称"
										/>
										<select
											id="mcpTransportSelect"
											className="select-control"
											style={{ width: "100px" }}
											value={mcpTransport}
											onChange={(e) => setMcpTransport(e.target.value as "stdio" | "http")}
										>
											<option value="stdio">stdio</option>
											<option value="http">http</option>
										</select>
									</div>
									{mcpTransport === "stdio" ? (
										<div style={{ display: "flex", gap: "6px" }}>
											<input
												id="mcpCommandInput"
												className="input-control"
												value={mcpCommand}
												onChange={(e) => setMcpCommand(e.target.value)}
												placeholder="启动命令（如 npx / node）"
											/>
											<input
												id="mcpArgsInput"
												className="input-control"
												value={mcpArgs}
												onChange={(e) => setMcpArgs(e.target.value)}
												placeholder="参数列表（空格分隔）"
											/>
										</div>
									) : (
										<input
											id="mcpUrlInput"
											className="input-control"
											value={mcpUrl}
											onChange={(e) => setMcpUrl(e.target.value)}
											placeholder="http://127.0.0.1:8000/mcp"
										/>
									)}
									<button type="submit" id="btnAddMcp" className="btn-primary">
										添加并连接
									</button>
								</form>

								{mcpServers.length === 0 ? (
									<div className="inspector-card"><span className="mono-sm">当前工作区尚未添加任何 MCP 服务。</span></div>
								) : (
									mcpServers.map((st) => (
										<div key={st.server.id} className="inspector-card">
											<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
												<strong>{st.server.name} ({st.server.transport})</strong>
												<span className={`badge ${st.connected ? "ok" : st.server.enabled ? "danger" : ""}`}>
													{st.connected ? `${st.tools.length} 个工具` : st.server.enabled ? "连接异常" : "已停用"}
												</span>
											</div>
											<div className="mono-sm">
												{st.server.transport === "stdio" ? `${st.server.command} ${st.server.args_json}` : st.server.url}
											</div>
											{st.error && <div className="mono-sm" style={{ color: "var(--danger)" }}>{st.error}</div>}
											{st.tools.length > 0 && (() => {
												const disabledSet = new Set(st.disabledTools || []);
												const enabledCount = st.tools.filter((t) => !disabledSet.has(t.name)).length;
												return (
													<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
														<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
															<span className="mono-sm">工具级上下文过滤：已启用 {enabledCount} / {st.tools.length}</span>
															<div style={{ display: "flex", gap: "4px" }}>
																<button
																	type="button"
																	className="btn-xs"
																	onClick={async () => {
																		const res = await api.setMcpDisabledTools(st.server.id, []);
																		setMcpServers((prev) =>
																			prev.map((s) => (s.server.id === st.server.id ? res.server : s)),
																		);
																	}}
																>
																	全开
																</button>
																<button
																	type="button"
																	className="btn-xs"
																	onClick={async () => {
																		const res = await api.setMcpDisabledTools(
																			st.server.id,
																			st.tools.map((t) => t.name),
																		);
																		setMcpServers((prev) =>
																			prev.map((s) => (s.server.id === st.server.id ? res.server : s)),
																		);
																	}}
																>
																	全关
																</button>
															</div>
														</div>
														<div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
															{st.tools.map((tool) => {
																const isOn = !disabledSet.has(tool.name);
																return (
																	<button
																		key={tool.name}
																		type="button"
																		data-mcp-tool={`${st.server.id}:${tool.name}`}
																		className={`btn-xs toggle-pill${isOn ? " on" : ""}`}
																		onClick={async () => {
																			const nextDisabled = isOn
																				? [...disabledSet, tool.name]
																				: [...disabledSet].filter((x) => x !== tool.name);
																			const res = await api.setMcpDisabledTools(st.server.id, nextDisabled);
																			setMcpServers((prev) =>
																				prev.map((s) => (s.server.id === st.server.id ? res.server : s)),
																			);
																		}}
																	>
																		{tool.name}
																	</button>
																);
															})}
														</div>
													</div>
												);
											})()}
											<div style={{ display: "flex", gap: "6px", justifyContent: "flex-end" }}>
												<button
													type="button"
													className="btn-xs"
													onClick={async () => {
														const res = await api.toggleMcpServer(st.server.id, !st.server.enabled);
														setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
													}}
												>
													{st.server.enabled ? "停用" : "启用"}
												</button>
												<button
													type="button"
													className="btn-xs"
													onClick={async () => {
														const res = await api.reconnectMcpServer(st.server.id);
														setMcpServers((prev) => prev.map((s) => (s.server.id === st.server.id ? res.server : s)));
													}}
												>
													重连
												</button>
												<button
													type="button"
													className="btn-danger"
													onClick={async () => {
														await api.deleteMcpServer(st.server.id);
														setMcpServers((prev) => prev.filter((s) => s.server.id !== st.server.id));
													}}
												>
													移除
												</button>
											</div>
										</div>
									))
								)}
							</>
						)}

						{settingsTab === "kb" && (
							<>
								<div className="inspector-card">
									<div className="section-header">
										<span>本地安全知识库一键挂载</span>
									</div>
									<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
										{kbPresets.map((preset, idx) => {
											const mounted = kbSources.some(
												(s) => s.root_path.toLowerCase() === preset.rootPath.toLowerCase(),
											);
											return (
												<button
													key={preset.rootPath}
													type="button"
													id={`btnMountKbPreset-${idx}`}
													className="btn-secondary"
													disabled={!preset.exists || !activeWsId || mounted}
													onClick={async () => {
														if (!activeWsId) return;
														const res = await api.mountKbSource(activeWsId, {
															name: preset.name,
															rootPath: preset.rootPath,
															kind: preset.kind,
															enabled: true,
														});
														setKbSources((prev) => [...prev, res.source]);
														showToast(`已挂载知识库：${preset.name}`);
													}}
												>
													{mounted
														? `${preset.name}（已挂载）`
														: preset.exists
															? `+ 挂载 ${preset.name}`
															: `${preset.name}（路径不存在）`}
												</button>
											);
										})}
									</div>
								</div>

								<form
									className="inspector-card"
									onSubmit={async (e) => {
										e.preventDefault();
										if (!activeWsId || !kbName.trim() || !kbPath.trim()) return;
										try {
											const res = await api.mountKbSource(activeWsId, {
												name: kbName.trim(),
												rootPath: kbPath.trim(),
												kind: kbKind,
												enabled: true,
											});
											setKbSources((prev) => [...prev, res.source]);
											setKbName("");
											setKbPath("");
											showToast(`已挂载知识库：${res.source.name}`);
										} catch (err) {
											showToast(err instanceof Error ? err.message : "挂载失败");
										}
									}}
								>
									<div className="section-header">
										<span>挂载自定义知识库目录（只读）</span>
									</div>
									<div style={{ display: "flex", gap: "6px" }}>
										<input
											id="kbNameInput"
											className="input-control"
											value={kbName}
											onChange={(e) => setKbName(e.target.value)}
											placeholder="显示名称"
										/>
										<select
											id="kbKindSelect"
											className="select-control"
											style={{ width: "130px" }}
											value={kbKind}
											onChange={(e) => setKbKind(e.target.value)}
										>
											<option value="markdown">markdown</option>
											<option value="ctf">ctf</option>
											<option value="pwn">pwn</option>
										</select>
									</div>
									<div style={{ display: "flex", gap: "6px" }}>
										<input
											id="kbPathInput"
											className="input-control"
											value={kbPath}
											onChange={(e) => setKbPath(e.target.value)}
											placeholder="本地目录（如 /path/to/security-kb）"
										/>
										<button type="submit" id="btnMountKb" className="btn-primary">
											挂载
										</button>
									</div>
								</form>

								{kbSources.map((kb) => (
									<div key={kb.id} className="inspector-card">
										<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
											<strong>{kb.name}</strong>
											<span className={`badge ${kb.enabled === 1 ? "ok" : ""}`}>
												{kb.enabled === 1 ? "已启用" : "已停用"} / {kb.file_count} 篇文档
											</span>
										</div>
										<div className="mono-sm">{kb.root_path}</div>
										<div style={{ display: "flex", gap: "6px", justifyContent: "flex-end" }}>
											<button
												type="button"
												className="btn-xs"
												onClick={async () => {
													const res = await api.toggleKbSource(kb.id, kb.enabled !== 1);
													setKbSources((prev) => prev.map((x) => (x.id === kb.id ? res.source : x)));
												}}
											>
												{kb.enabled === 1 ? "停用" : "启用"}
											</button>
											<button
												type="button"
												className="btn-danger"
												onClick={async () => {
													await api.deleteKbSource(kb.id);
													setKbSources((prev) => prev.filter((x) => x.id !== kb.id));
												}}
											>
												卸载
											</button>
										</div>
									</div>
								))}
							</>
						)}

						{settingsTab === "browser" && (
							<div className="inspector-card">
								<div className="section-header">
									<span>内置作用域受控浏览器配置</span>
									<span className={`badge ${browserState?.active ? "ok" : ""}`}>
										{browserState?.active ? "运行中" : "空闲"}
									</span>
								</div>
								<div className="mono-sm">
									数据目录：{activeWorkspace ? `${activeWorkspace.root_dir}\\browser-profile` : "-"}
								</div>
								<div className="mono-sm">当前地址：{browserState?.url || "(无)"}</div>
								<div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
									<button
										type="button"
										className="btn-primary"
										onClick={() => {
											closeSettings();
											openPreview("browser");
										}}
									>
										在右侧预览打开浏览器
									</button>
									{browserState?.active && activeWsId && (
										<button
											type="button"
											className="btn-danger"
											onClick={async () => {
												await api.browserClose(activeWsId);
												const res = await api.browserState(activeWsId);
												setBrowserState(res.state);
												showToast("浏览器会话已关闭");
											}}
										>
											关闭浏览器会话
										</button>
									)}
								</div>
							</div>
						)}

						{settingsTab === "general" && (
							<div className="inspector-card">
								<div className="section-header">
									<span>界面与核心运行时</span>
									<span className="badge ok">34 个 Hanako 核心模块</span>
								</div>
								<div className="mono-sm">
									核心引擎：Pi Coding Agent SDK + OpenHanako 核心原语（StreamStore、SessionLock、CheckpointStore、DeferredCoordinator、WorkflowJournal、McpStdio/AutoHttp、PinnedMemory、TerminalSessionManager、SkillBundles、StreamGuard、ToolProtocolSanitizer、ToolPairing）。
								</div>
								<div style={{ display: "flex", gap: "8px", marginTop: "6px" }}>
									<button
										type="button"
										id="btnResetLayout"
										className="btn-secondary"
										onClick={() => {
											resetLayout();
											showToast("面板布局已重置为默认尺寸");
										}}
									>
										重置面板布局
									</button>
								</div>
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
