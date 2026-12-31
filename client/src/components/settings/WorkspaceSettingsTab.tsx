import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import {
	ArrowUp,
	Boxes,
	Check,
	ChevronUp,
	Cpu,
	FileCode,
	FileText,
	FlaskConical,
	Folder,
	FolderKanban,
	FolderOpen,
	FolderSearch,
	Monitor,
	Play,
	Plus,
	RefreshCw,
	Save,
	Square,
	Terminal,
	Trash,
	X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ApprovalMode, ExecBackendType } from "../../types";

function SectionIcon({ icon: Icon }: { icon: LucideIcon }) {
	return (
		<span className="settings-section-icon">
			<Icon size={14} strokeWidth={1.65} aria-hidden="true" />
		</span>
	);
}

const ICON_BTN_STYLE: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	gap: "5px",
};

interface BrowseEntry {
	name: string;
	path: string;
	hasSecdeck: boolean;
	hasGit: boolean;
}

export function WorkspaceSettingsTab() {
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const models = useWorkbenchStore((s) => s.models);
	const execEnv = useWorkbenchStore((s) => s.execEnv);
	const workspaceExecStatus = useWorkbenchStore((s) => s.workspaceExecStatus);

	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
	const refreshTargetSourceFiles = useWorkbenchStore((s) => s.refreshTargetSourceFiles);
	const setSelectedFile = useWorkbenchStore((s) => s.setSelectedFile);
	const closeSettings = useWorkbenchStore((s) => s.closeSettings);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const openFolderPicker = useWorkbenchStore((s) => s.openFolderPicker);
	const setExecEnv = useWorkbenchStore((s) => s.setExecEnv);
	const setWorkspaceExecStatus = useWorkbenchStore((s) => s.setWorkspaceExecStatus);
	const refreshExecutionState = useWorkbenchStore((s) => s.refreshExecutionState);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;

	// Create workspace state
	const [createWsOpen, setCreateWsOpen] = useState(false);
	const [wsName, setWsName] = useState("");
	const [wsDesc, setWsDesc] = useState("");
	const [wsRootDir, setWsRootDir] = useState("");
	const [wsMode, setWsMode] = useState<ApprovalMode>("supervised");
	const [wsModelKey, setWsModelKey] = useState("");
	const [wsBusy, setWsBusy] = useState(false);

	// Target source mount state
	const [targetSourceInput, setTargetSourceInput] = useState("");
	const [savingSource, setSavingSource] = useState(false);
	const [sourceBrowseOpen, setSourceBrowseOpen] = useState(false);
	const [sourceBrowsePath, setSourceBrowsePath] = useState("");
	const [sourceBrowseParent, setSourceBrowseParent] = useState<string | null>(null);
	const [sourceBrowseEntries, setSourceBrowseEntries] = useState<BrowseEntry[]>([]);
	const [sourceBrowseBusy, setSourceBrowseBusy] = useState(false);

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
		setTargetSourceInput(activeWorkspace?.target_source_dir || "");
	}, [activeWorkspace?.id, activeWorkspace?.target_source_dir]);

	// Self-heal stale cold-start probe results (e.g. WslService waking up after sleep)
	// whenever the user opens Workspace Settings and WSL/env looks unavailable.
	useEffect(() => {
		if (!execEnv || (execEnv.platform === "win32" && !execEnv.wslAvailable)) {
			void refreshExecutionState();
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [activeWsId]);

	const execConfig = {
		wslDistro: execWslDistro,
		wslWorkdir: execWslWorkdir,
		dockerContainer: execDockerContainer,
		dockerImage: execDockerImage,
		dockerWorkdir: execDockerWorkdir,
		dockerNetwork: execDockerNetwork,
		mountWorkspace: execMountWorkspace,
		mountTargetSourceRo: execMountSourceRo,
	};

	async function handleCreateWorkspace(e: FormEvent) {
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
			setCreateWsOpen(false);
			showToast(`已创建工作区：${res.workspace.name}`);
		} catch (err) {
			showToast(err instanceof Error ? err.message : "创建工作区失败");
		} finally {
			setWsBusy(false);
		}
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

	async function handleRefreshExecEnv() {
		setExecBusy(true);
		try {
			await refreshExecutionState();
			showToast("已刷新本地 WSL2 / Docker 环境状态");
		} finally {
			setExecBusy(false);
		}
	}

	async function handleContainerAction(action: "start" | "stop" | "remove") {
		if (!activeWorkspace) return;
		setExecBusy(true);
		try {
			if (action === "start") {
				await api.updateWorkspaceExecution(activeWorkspace.id, {
					backend: execBackend,
					config: execConfig,
				});
			}
			const res = await api.manageWorkspaceContainer(activeWorkspace.id, action);
			setExecEnv(res.env);
			setWorkspaceExecStatus(res.status);
			showToast(res.message);
		} catch (err) {
			showToast(`容器操作失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setExecBusy(false);
		}
	}

	async function handleTestExecBackend() {
		if (!activeWorkspace) return;
		setExecBusy(true);
		try {
			const saved = await api.updateWorkspaceExecution(activeWorkspace.id, {
				backend: execBackend,
				config: execConfig,
			});
			setWorkspaces((prev) =>
				prev.map((w) => (w.id === activeWorkspace.id ? saved.workspace : w)),
			);
			setWorkspaceExecStatus(saved.status);
			const testRes = await api.testWorkspaceExecution(activeWorkspace.id);
			setExecTestResult(testRes.result);
			showToast(
				testRes.result.ok
					? `连通性测试通过 (${testRes.result.durationMs}ms)`
					: "连通性测试未通过",
			);
		} catch (err) {
			showToast(`测试失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setExecBusy(false);
		}
	}

	async function handleSaveExecBackend() {
		if (!activeWorkspace) return;
		setExecBusy(true);
		try {
			const res = await api.updateWorkspaceExecution(activeWorkspace.id, {
				backend: execBackend,
				config: execConfig,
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
	}

	async function handleSaveTargetSource(e: FormEvent) {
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
	}

	async function handleClearTargetSource() {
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
		} catch (err) {
			showToast(err instanceof Error ? err.message : "取消挂载失败");
		} finally {
			setSavingSource(false);
		}
	}

	async function loadSourceBrowse(dirPath?: string) {
		setSourceBrowseBusy(true);
		try {
			const res = await api.browseDirectories(dirPath);
			setSourceBrowsePath(res.currentPath);
			setSourceBrowseParent(res.parentPath);
			setSourceBrowseEntries(res.entries);
		} catch (err) {
			showToast(`浏览目录失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSourceBrowseBusy(false);
		}
	}

	const wslStatus = execEnv?.wslAvailable
		? `可用 (${execEnv.wslDistros.join(", ") || "kali-linux"})`
		: "不可用";
	const dockerStatus = execEnv?.dockerAvailable
		? `${execEnv.dockerVersion}${execEnv.dockerContainers.length > 0 ? ` · ${execEnv.dockerContainers.length} 个容器` : ""}`
		: "未检测到";
	const backendCards: Array<{
		id: ExecBackendType;
		label: string;
		icon: LucideIcon;
		hint: string;
		status: string;
		available: boolean;
	}> = [
		{
			id: "host",
			label: "Host 宿主机",
			icon: Monitor,
			hint: "本机 PowerShell / Shell 直接执行",
			status: execEnv?.platform ? `本机环境 · ${execEnv.platform}` : "本机环境可用",
			available: true,
		},
		{
			id: "wsl",
			label: "WSL2 Linux",
			icon: Terminal,
			hint: `发行版 ${execEnv?.wslDistros[0] || "kali-linux"}`,
			status: wslStatus,
			available: Boolean(execEnv?.wslAvailable),
		},
		{
			id: "docker",
			label: "Docker 容器",
			icon: Boxes,
			hint: "持久化隔离沙箱 · 可托管启停",
			status: dockerStatus,
			available: Boolean(execEnv?.dockerAvailable),
		},
	];

	return (
		<>
			<section className="settings-section-card" id="workspaceCurrentCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={FolderKanban} />
						<span>当前工作区</span>
					</div>
					<div className="settings-section-actions">
						<span className="badge">共 {workspaces.length} 个</span>
						<button
							type="button"
							id="btnOpenFolderPicker"
							className="btn-secondary btn-xs"
							style={ICON_BTN_STYLE}
							onClick={openFolderPicker}
						>
							<FolderOpen size={12} strokeWidth={1.65} aria-hidden="true" />
							快速打开文件夹
						</button>
						<button
							type="button"
							id="btnToggleCreateWs"
							className={`btn-xs${createWsOpen ? " active" : ""}`}
							style={ICON_BTN_STYLE}
							onClick={() => setCreateWsOpen((v) => !v)}
						>
							{createWsOpen ? (
								<ChevronUp size={12} strokeWidth={1.65} aria-hidden="true" />
							) : (
								<Plus size={12} strokeWidth={1.65} aria-hidden="true" />
							)}
							{createWsOpen ? "收起新建" : "新建工作区"}
						</button>
					</div>
				</div>

				<div className="settings-section-body">
					<div className="settings-row">
						<div className="settings-row-main">
							<span className="settings-row-title">切换工作区</span>
							<span className="settings-row-desc">
								每个工作区独立绑定目标目录、scope 边界与审计上下文。
							</span>
						</div>
						<select
							id="wsSwitchSelect"
							className="select-control"
							style={{ width: "240px" }}
							value={activeWsId || ""}
							onChange={(e) => selectWorkspace(e.target.value)}
						>
							{workspaces.length === 0 && <option value="">暂无工作区</option>}
							{workspaces.map((ws) => (
								<option key={ws.id} value={ws.id}>
									{ws.name} (/{ws.slug})
								</option>
							))}
						</select>
					</div>

					<div className="settings-row">
						<div className="settings-row-main">
							<span className="settings-row-title">工作区根目录</span>
							<span className="mono-sm">{activeWorkspace?.root_dir || "-"}</span>
						</div>
						<div style={{ display: "flex", gap: "6px", flexWrap: "wrap", justifyContent: "flex-end" }}>
							<span className={`badge ${activeWorkspace ? "ok" : "warn"}`}>
								{activeWorkspace ? `/${activeWorkspace.slug}` : "未选择"}
							</span>
							<span className="badge">
								审批 {activeWorkspace?.approval_mode === "auto" ? "自动放行" : "受控审批"}
							</span>
							<span className="badge">
								执行 {activeWorkspace?.exec_backend || workspaceExecStatus?.backend || "host"}
							</span>
						</div>
					</div>

					<div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
						<span className="mono-sm" style={{ marginRight: "auto" }}>
							工作区边界与配置：
						</span>
						<button
							type="button"
							className="btn-secondary btn-xs"
							style={ICON_BTN_STYLE}
							onClick={() => void handleOpenConfigFile("scope.json")}
						>
							<FileCode size={12} strokeWidth={1.65} aria-hidden="true" />
							编辑 scope.json
						</button>
						<button
							type="button"
							className="btn-secondary btn-xs"
							style={ICON_BTN_STYLE}
							onClick={() => void handleOpenConfigFile("AGENTS.md")}
						>
							<FileText size={12} strokeWidth={1.65} aria-hidden="true" />
							编辑 AGENTS.md
						</button>
						<button
							type="button"
							className="btn-secondary btn-xs"
							style={ICON_BTN_STYLE}
							onClick={() => void handleOpenConfigFile("state/assets.json")}
						>
							<FileText size={12} strokeWidth={1.65} aria-hidden="true" />
							编辑 assets.json
						</button>
					</div>

					{createWsOpen && (
						<form
							id="createWorkspaceForm"
							onSubmit={handleCreateWorkspace}
							style={{
								display: "flex",
								flexDirection: "column",
								gap: "10px",
								paddingTop: "12px",
								borderTop: "1px solid var(--border)",
							}}
						>
							<div className="settings-section-title">
								<SectionIcon icon={FolderKanban} />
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
								<span>绑定本地文件夹（可选，留空自动创建）</span>
								<input
									id="wsRootDirInput"
									className="input-control"
									placeholder="例如：/path/to/your-project（不覆写原目录文件）"
									value={wsRootDir}
									onChange={(e) => setWsRootDir(e.target.value)}
								/>
							</label>
							<div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
								<label className="form-field" style={{ flex: 1, minWidth: "180px" }}>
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
								<label className="form-field" style={{ flex: 1, minWidth: "180px" }}>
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
								<button
									type="submit"
									id="btnConfirmCreateWs"
									className="btn-primary"
									style={ICON_BTN_STYLE}
									disabled={wsBusy || !wsName.trim()}
								>
									<Check size={13} strokeWidth={1.65} aria-hidden="true" />
									{wsBusy ? "创建中..." : "创建工作区"}
								</button>
							</div>
						</form>
					)}
				</div>
			</section>

			<section className="settings-section-card" id="workspaceExecBackendCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={Cpu} />
						<span>执行后端 (Execution Backend)</span>
					</div>
					<div className="settings-section-actions">
						<span className={`badge ${workspaceExecStatus?.ready ? "ok" : "warn"}`}>
							{workspaceExecStatus?.summary || "未探测"}
						</span>
						<button
							type="button"
							id="btnRefreshExecEnv"
							className="btn-xs"
							style={ICON_BTN_STYLE}
							disabled={execBusy}
							onClick={() => void handleRefreshExecEnv()}
						>
							<RefreshCw size={12} strokeWidth={1.65} aria-hidden="true" />
							重新探测
						</button>
					</div>
				</div>

				<div className="settings-section-body">
					<div className="settings-section-desc">
						选择命令路由目标；探针实时反馈 WSL2 与 Docker 就绪状态。
					</div>

					<div
						id="wsExecBackendSelect"
						role="radiogroup"
						aria-label="命令路由目标"
						style={{
							display: "grid",
							gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))",
							gap: "10px",
						}}
					>
						{backendCards.map((card) => {
							const selected = execBackend === card.id;
							const BackendIcon = card.icon;
							return (
								<button
									key={card.id}
									type="button"
									role="radio"
									aria-checked={selected}
									data-exec-backend={card.id}
									disabled={execBusy || !activeWorkspace}
									className="settings-section-card"
									style={{
										textAlign: "left",
										cursor: "pointer",
										padding: "12px",
										gap: "6px",
										borderColor: selected ? "var(--accent)" : undefined,
										background: selected ? "var(--accent-soft)" : undefined,
										boxShadow: selected ? "0 0 0 1px var(--accent)" : undefined,
									}}
									onClick={() => setExecBackend(card.id)}
								>
									<div
										style={{
											display: "flex",
											alignItems: "center",
											justifyContent: "space-between",
											gap: "8px",
										}}
									>
										<strong
											style={{
												display: "inline-flex",
												alignItems: "center",
												gap: "6px",
												minWidth: 0,
												fontSize: "12.5px",
											}}
										>
											<BackendIcon
												size={14}
												strokeWidth={1.65}
												aria-hidden="true"
												style={{ color: "var(--accent)", flexShrink: 0 }}
											/>
											<span className="truncate">{card.label}</span>
										</strong>
										<span className={`status-dot ${card.available ? "ok" : "warn"}`} />
									</div>
									<div className="mono-sm">{card.hint}</div>
									<div
										className="mono-sm"
										style={{
											color: card.available ? "var(--green)" : "var(--amber)",
										}}
									>
										{card.status}
									</div>
								</button>
							);
						})}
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
									{Array.from(
										new Set([execWslDistro, ...(execEnv?.wslDistros || ["kali-linux"])]),
									).map((d) => (
										<option key={d} value={d}>
											{d}
										</option>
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
						<div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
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
											const picked = execEnv?.dockerContainers.find(
												(c) => c.name === e.target.value,
											);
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

							<div
								style={{
									display: "flex",
									gap: "10px",
									flexWrap: "wrap",
									alignItems: "flex-end",
								}}
							>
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
										onChange={(e) =>
											setExecDockerNetwork(e.target.value as "bridge" | "host" | "none")
										}
									>
										<option value="bridge">bridge (默认)</option>
										<option value="host">host</option>
										<option value="none">none (断网隔离)</option>
									</select>
								</label>
								<label
									className="mono-sm"
									style={{ display: "flex", alignItems: "center", gap: "4px", paddingBottom: "6px" }}
								>
									<input
										type="checkbox"
										checked={execMountWorkspace}
										onChange={(e) => setExecMountWorkspace(e.target.checked)}
									/>
									挂载工作区目录
								</label>
								<label
									className="mono-sm"
									style={{ display: "flex", alignItems: "center", gap: "4px", paddingBottom: "6px" }}
								>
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
									style={ICON_BTN_STYLE}
									disabled={execBusy || !activeWorkspace || !execEnv?.dockerAvailable}
									onClick={() => void handleContainerAction("start")}
								>
									<Play size={13} strokeWidth={1.65} aria-hidden="true" />
									启动 / 创建容器
								</button>
								<button
									type="button"
									id="btnDockerStop"
									className="btn-xs"
									style={ICON_BTN_STYLE}
									disabled={
										execBusy ||
										!activeWorkspace ||
										workspaceExecStatus?.containerState !== "running"
									}
									onClick={() => void handleContainerAction("stop")}
								>
									<Square size={11} strokeWidth={1.65} aria-hidden="true" />
									停止容器
								</button>
								<button
									type="button"
									id="btnDockerRemove"
									className="btn-xs"
									style={{ ...ICON_BTN_STYLE, color: "var(--danger)" }}
									disabled={
										execBusy ||
										!activeWorkspace ||
										workspaceExecStatus?.containerState === "missing" ||
										!workspaceExecStatus?.containerManaged
									}
									title="出于安全保护，仅允许销毁由 SecDeck 创建并托管的容器"
									onClick={() => void handleContainerAction("remove")}
								>
									<Trash size={12} strokeWidth={1.65} aria-hidden="true" />
									删除托管容器
								</button>
								{workspaceExecStatus?.containerState && (
									<span className="mono-sm" style={{ marginLeft: "auto" }}>
										容器状态：{workspaceExecStatus.containerState}
										{workspaceExecStatus.containerManaged ? " · 托管" : " · 非托管"}
									</span>
								)}
							</div>
						</div>
					)}

					<div
						style={{
							display: "flex",
							gap: "8px",
							justifyContent: "flex-end",
							flexWrap: "wrap",
							paddingTop: "4px",
							borderTop: "1px solid var(--border)",
						}}
					>
						<button
							type="button"
							id="btnTestExecBackend"
							className="btn-secondary"
							style={ICON_BTN_STYLE}
							disabled={execBusy || !activeWorkspace}
							onClick={() => void handleTestExecBackend()}
						>
							<FlaskConical size={13} strokeWidth={1.65} aria-hidden="true" />
							测试连通性
						</button>
						<button
							type="button"
							id="btnSaveExecBackend"
							className="btn-primary"
							style={ICON_BTN_STYLE}
							disabled={execBusy || !activeWorkspace}
							onClick={() => void handleSaveExecBackend()}
						>
							<Save size={13} strokeWidth={1.65} aria-hidden="true" />
							{execBusy ? "处理中..." : "保存执行后端"}
						</button>
					</div>

					{execTestResult && (
						<pre
							id="execTestResultPre"
							className="kb-preview-pre"
							style={{ maxHeight: "140px", marginTop: "4px" }}
						>
							{`[${execTestResult.ok ? "OK" : "FAIL"} | ${execTestResult.durationMs}ms | exit=${execTestResult.exitCode}]\n${execTestResult.output}`}
						</pre>
					)}
				</div>
			</section>

			<section className="settings-section-card" id="workspaceTargetSourceCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={FolderSearch} />
						<span>只读目标源码挂载</span>
					</div>
					<span className={`badge ${activeWorkspace?.target_source_dir ? "ok" : ""}`}>
						{activeWorkspace?.target_source_dir ? "已挂载" : "未挂载"}
					</span>
				</div>

				<form className="settings-section-body" onSubmit={handleSaveTargetSource}>
					<div className="settings-section-desc">
						将待审计源码或解包目录只读挂载到当前工作区；Agent 可检索查阅，但不会修改原文件。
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
							type="button"
							id="btnToggleSourceBrowse"
							className={`btn-secondary${sourceBrowseOpen ? " active" : ""}`}
							style={ICON_BTN_STYLE}
							onClick={() => {
								if (sourceBrowseOpen) {
									setSourceBrowseOpen(false);
									return;
								}
								setSourceBrowseOpen(true);
								void loadSourceBrowse(targetSourceInput.trim() || undefined);
							}}
						>
							<FolderSearch size={13} strokeWidth={1.65} aria-hidden="true" />
							{sourceBrowseOpen ? "收起浏览" : "浏览目录"}
						</button>
						<button
							type="submit"
							id="btnSaveTargetSource"
							className="btn-primary"
							style={ICON_BTN_STYLE}
							disabled={savingSource || !activeWorkspace}
						>
							<Save size={13} strokeWidth={1.65} aria-hidden="true" />
							{savingSource ? "保存中..." : "保存源码目录"}
						</button>
						{activeWorkspace?.target_source_dir && (
							<button
								type="button"
								id="btnClearTargetSource"
								className="btn-secondary"
								style={ICON_BTN_STYLE}
								disabled={savingSource}
								onClick={() => void handleClearTargetSource()}
							>
								<X size={13} strokeWidth={1.65} aria-hidden="true" />
								取消挂载
							</button>
						)}
					</div>

					{sourceBrowseOpen && (
						<div
							style={{
								display: "flex",
								flexDirection: "column",
								gap: "8px",
								padding: "10px",
								border: "1px solid var(--border)",
								borderRadius: "var(--radius-md)",
								background: "var(--bg)",
							}}
						>
							<div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
								<span
									className="mono-sm"
									style={{ flex: 1, minWidth: "160px", color: "var(--text-secondary)" }}
								>
									{sourceBrowsePath || "读取目录中..."}
								</span>
								<button
									type="button"
									className="btn-xs"
									style={ICON_BTN_STYLE}
									disabled={!sourceBrowseParent || sourceBrowseBusy}
									onClick={() => {
										if (sourceBrowseParent) void loadSourceBrowse(sourceBrowseParent);
									}}
								>
									<ArrowUp size={12} strokeWidth={1.65} aria-hidden="true" />
									上一级
								</button>
								<button
									type="button"
									className="btn-xs"
									style={ICON_BTN_STYLE}
									disabled={sourceBrowseBusy}
									onClick={() => void loadSourceBrowse()}
								>
									<FolderOpen size={12} strokeWidth={1.65} aria-hidden="true" />
									主目录
								</button>
								<button
									type="button"
									className="btn-primary btn-xs"
									style={ICON_BTN_STYLE}
									disabled={!sourceBrowsePath || sourceBrowseBusy}
									onClick={() => {
										setTargetSourceInput(sourceBrowsePath);
										setSourceBrowseOpen(false);
									}}
								>
									<Check size={12} strokeWidth={1.65} aria-hidden="true" />
									使用当前目录
								</button>
							</div>
							<div
								style={{
									display: "flex",
									flexDirection: "column",
									gap: "2px",
									maxHeight: "170px",
									overflowY: "auto",
								}}
							>
								{sourceBrowseEntries.map((entry) => (
									<button
										key={entry.path}
										type="button"
										className="pv-item"
										onClick={() => void loadSourceBrowse(entry.path)}
									>
										<span
											className="pv-item-left"
											style={{ display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0 }}
										>
											<Folder
												size={13}
												strokeWidth={1.65}
												aria-hidden="true"
												style={{ color: "var(--accent)", flexShrink: 0 }}
											/>
											<span className="pv-item-name">{entry.name}</span>
										</span>
										<span className="mono-sm">
											{entry.hasSecdeck ? ".secdeck" : entry.hasGit ? ".git" : "目录"}
										</span>
									</button>
								))}
								{!sourceBrowseBusy && sourceBrowseEntries.length === 0 && (
									<span className="mono-sm">当前目录下没有可进入的子目录</span>
								)}
							</div>
						</div>
					)}
				</form>
			</section>
		</>
	);
}
