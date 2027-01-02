import { useState, type FormEvent } from "react";
import { Check, ChevronUp, FileCode, FileText, FolderKanban, FolderOpen, Plus } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ApprovalMode } from "../../types";
import { WorkspaceExecBackendCard } from "./workspace/WorkspaceExecBackendCard";
import { WorkspaceTargetSourceCard } from "./workspace/WorkspaceTargetSourceCard";

export function WorkspaceSettingsTab() {
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const models = useWorkbenchStore((s) => s.models);
	const workspaceExecStatus = useWorkbenchStore((s) => s.workspaceExecStatus);
	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
	const setSelectedFile = useWorkbenchStore((s) => s.setSelectedFile);
	const closeSettings = useWorkbenchStore((s) => s.closeSettings);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const openFolderPicker = useWorkbenchStore((s) => s.openFolderPicker);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;

	const [createWsOpen, setCreateWsOpen] = useState(false);
	const [wsName, setWsName] = useState("");
	const [wsDesc, setWsDesc] = useState("");
	const [wsRootDir, setWsRootDir] = useState("");
	const [wsMode, setWsMode] = useState<ApprovalMode>("supervised");
	const [wsModelKey, setWsModelKey] = useState("");
	const [wsBusy, setWsBusy] = useState(false);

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

	return (
		<>
			<section className="settings-section-card" id="workspaceCurrentCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<span className="settings-section-icon"><FolderKanban size={14} strokeWidth={1.65} aria-hidden="true" /></span>
						<span>当前工作区</span>
					</div>
					<div className="settings-section-actions">
						<span className="badge">共 {workspaces.length} 个</span>
						<button type="button" id="btnOpenFolderPicker" className="btn-secondary btn-xs" onClick={openFolderPicker}>
							<FolderOpen size={12} strokeWidth={1.65} aria-hidden="true" />快速打开文件夹
						</button>
						<button type="button" id="btnToggleCreateWs" className={`btn-xs${createWsOpen ? " active" : ""}`} onClick={() => setCreateWsOpen((v) => !v)}>
							{createWsOpen ? <ChevronUp size={12} strokeWidth={1.65} aria-hidden="true" /> : <Plus size={12} strokeWidth={1.65} aria-hidden="true" />}
							{createWsOpen ? "收起新建" : "新建工作区"}
						</button>
					</div>
				</div>

				<div className="settings-section-body">
					<div className="settings-row">
						<div className="settings-row-main">
							<span className="settings-row-title">切换工作区</span>
							<span className="settings-row-desc">每个工作区独立绑定目标目录、scope 边界与审计上下文。</span>
						</div>
						<select id="wsSwitchSelect" className="select-control w-[240px]" value={activeWsId || ""} onChange={(e) => selectWorkspace(e.target.value)}>
							{workspaces.length === 0 && <option value="">暂无工作区</option>}
							{workspaces.map((ws) => <option key={ws.id} value={ws.id}>{ws.name} (/{ws.slug})</option>)}
						</select>
					</div>

					<div className="settings-row">
						<div className="settings-row-main">
							<span className="settings-row-title">工作区根目录</span>
							<span className="mono-sm">{activeWorkspace?.root_dir || "-"}</span>
						</div>
						<div className="flex flex-wrap justify-end gap-1.5">
							<span className={`badge ${activeWorkspace ? "ok" : "warn"}`}>{activeWorkspace ? `/${activeWorkspace.slug}` : "未选择"}</span>
							<span className="badge">审批 {activeWorkspace?.approval_mode === "auto" ? "自动放行" : "受控审批"}</span>
							<span className="badge">执行 {activeWorkspace?.exec_backend || workspaceExecStatus?.backend || "host"}</span>
						</div>
					</div>

					<div className="flex flex-wrap items-center gap-1.5">
						<span className="mono-sm mr-auto">工作区边界与配置：</span>
						<button type="button" className="btn-secondary btn-xs" onClick={() => void handleOpenConfigFile("scope.json")}>
							<FileCode size={12} strokeWidth={1.65} aria-hidden="true" />编辑 scope.json
						</button>
						<button type="button" className="btn-secondary btn-xs" onClick={() => void handleOpenConfigFile("AGENTS.md")}>
							<FileText size={12} strokeWidth={1.65} aria-hidden="true" />编辑 AGENTS.md
						</button>
						<button type="button" className="btn-secondary btn-xs" onClick={() => void handleOpenConfigFile("state/assets.json")}>
							<FileText size={12} strokeWidth={1.65} aria-hidden="true" />编辑 assets.json
						</button>
					</div>

					{createWsOpen && (
						<form id="createWorkspaceForm" onSubmit={handleCreateWorkspace} className="flex flex-col gap-2.5 border-t border-border pt-3">
							<div className="settings-section-title">
								<span className="settings-section-icon"><FolderKanban size={14} strokeWidth={1.65} aria-hidden="true" /></span>
								<span>创建隔离工作区</span>
							</div>
							<label className="form-field">
								<span>名称</span>
								<input id="wsNameInput" className="input-control" placeholder="例如：Target-Alpha" value={wsName} onChange={(e) => setWsName(e.target.value)} />
							</label>
							<label className="form-field">
								<span>说明</span>
								<input id="wsDescInput" className="input-control" placeholder="授权测试 / CTF 范围说明" value={wsDesc} onChange={(e) => setWsDesc(e.target.value)} />
							</label>
							<label className="form-field">
								<span>绑定本地文件夹（可选，留空自动创建）</span>
								<input id="wsRootDirInput" className="input-control" placeholder="例如：/path/to/your-project（不覆写原目录文件）" value={wsRootDir} onChange={(e) => setWsRootDir(e.target.value)} />
							</label>
							<div className="flex flex-wrap gap-2.5">
								<label className="form-field min-w-[180px] flex-1">
									<span>审批模式</span>
									<select id="wsModeSelect" className="select-control" value={wsMode} onChange={(e) => setWsMode(e.target.value as ApprovalMode)}>
										<option value="supervised">受控审批 (supervised)</option>
										<option value="auto">自动放行 (auto)</option>
									</select>
								</label>
								<label className="form-field min-w-[180px] flex-1">
									<span>默认模型</span>
									<select id="wsModelSelect" className="select-control" value={wsModelKey} onChange={(e) => setWsModelKey(e.target.value)}>
										<option value="">随全局默认</option>
										{models.map((m) => <option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>{m.provider} / {m.name}</option>)}
									</select>
								</label>
							</div>
							<div className="flex justify-end">
								<button type="submit" id="btnConfirmCreateWs" className="btn-primary" disabled={wsBusy || !wsName.trim()}>
									<Check size={13} strokeWidth={1.65} aria-hidden="true" />{wsBusy ? "创建中..." : "创建工作区"}
								</button>
							</div>
						</form>
					)}
				</div>
			</section>

			<WorkspaceExecBackendCard activeWorkspace={activeWorkspace} />
			<WorkspaceTargetSourceCard activeWorkspace={activeWorkspace} />
		</>
	);
}
