import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ExecBackendType } from "../../types";

interface DirEntry {
	name: string;
	path: string;
	hasSecdeck: boolean;
	hasGit: boolean;
}

function getFolderBaseName(dirPath: string): string {
	const cleaned = dirPath.replace(/[\\/]+$/, "");
	const parts = cleaned.split(/[\\/]/).filter(Boolean);
	return parts[parts.length - 1] || "workspace";
}

export function FolderPickerModal() {
	const open = useWorkbenchStore((s) => s.folderPickerOpen);
	const close = useWorkbenchStore((s) => s.closeFolderPicker);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const selectWorkspace = useWorkbenchStore((s) => s.selectWorkspace);
	const loadWorkspaceResources = useWorkbenchStore((s) => s.loadWorkspaceResources);
	const refreshAllWorkspaceSessions = useWorkbenchStore((s) => s.refreshAllWorkspaceSessions);
	const selectSession = useWorkbenchStore((s) => s.selectSession);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [currentPath, setCurrentPath] = useState("");
	const [pathInput, setPathInput] = useState("");
	const [parentPath, setParentPath] = useState<string | null>(null);
	const [homePath, setHomePath] = useState("");
	const [entries, setEntries] = useState<DirEntry[]>([]);
	const [loading, setLoading] = useState(false);
	const [customName, setCustomName] = useState("");
	const [execBackend, setExecBackend] = useState<ExecBackendType>("host");
	const [busy, setBusy] = useState(false);

	async function loadDir(targetPath?: string) {
		setLoading(true);
		try {
			const res = await api.browseDirectories(targetPath);
			setCurrentPath(res.currentPath);
			setPathInput(res.currentPath);
			setParentPath(res.parentPath);
			setHomePath(res.homePath);
			setEntries(res.entries);
		} catch (err) {
			showToast(`读取目录失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setLoading(false);
		}
	}

	useEffect(() => {
		if (!open) return;
		setCustomName("");
		setExecBackend("host");
		loadDir().catch(() => {});
	}, [open]);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				close();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, close]);

	if (!open) return null;

	const normalizedCur = currentPath.replace(/[\\/]+$/, "").toLowerCase();
	const existingWs = workspaces.find(
		(w) => w.root_dir.replace(/[\\/]+$/, "").toLowerCase() === normalizedCur,
	);

	async function handleJumpSubmit(e: FormEvent) {
		e.preventDefault();
		if (!pathInput.trim()) return;
		await loadDir(pathInput.trim());
	}

	async function handleConfirmFolder() {
		if (!currentPath) return;
		if (existingWs) {
			selectWorkspace(existingWs.id);
			close();
			showToast(`已切换到已有工作区：${existingWs.name}`);
			return;
		}
		setBusy(true);
		try {
			const wsName = customName.trim() || getFolderBaseName(currentPath);
			const res = await api.createWorkspace({
				name: wsName,
				root_dir: currentPath,
				exec_backend: execBackend,
				role_profile: "general",
			});
			setWorkspaces((prev) => [...prev, res.workspace]);
			useWorkbenchStore.setState({
				activeWsId: res.workspace.id,
				activeSessionId: res.initialSession.id,
			});
			await Promise.all([
				loadWorkspaceResources(res.workspace.id),
				refreshAllWorkspaceSessions(),
			]);
			selectSession(res.initialSession.id);
			close();
			showToast(`已打开文件夹工作区：${res.workspace.name}（运行态保存在 .secdeck/）`);
		} catch (err) {
			showToast(`绑定文件夹失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusy(false);
		}
	}

	return (
		<div
			className="modal-backdrop"
			id="folderPickerBackdrop"
			onClick={(e) => {
				if (e.target === e.currentTarget) close();
			}}
		>
			<div
				className="modal-card guide-modal"
				id="folderPickerModal"
				role="dialog"
				aria-modal="true"
				aria-label="打开本地文件夹作为工作区"
				style={{ maxWidth: "680px" }}
			>
				<div className="modal-header">
					<div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
						<h3 style={{ margin: 0 }}>打开本地文件夹</h3>
						<span className="badge">状态收敛至 .secdeck/，不污染项目文件</span>
					</div>
					<button type="button" className="btn-xs" onClick={close}>
						取消 (Esc)
					</button>
				</div>

				<div className="guide-modal-body" style={{ gap: "10px" }}>
					<form onSubmit={handleJumpSubmit} style={{ display: "flex", gap: "6px" }}>
						<button
							type="button"
							className="btn-xs"
							disabled={!parentPath || loading}
							onClick={() => parentPath && loadDir(parentPath)}
						>
							↑ 上级
						</button>
						<button
							type="button"
							className="btn-xs"
							disabled={!homePath || loading}
							onClick={() => homePath && loadDir(homePath)}
						>
							主目录
						</button>
						<input
							className="input-control"
							style={{ flex: 1 }}
							value={pathInput}
							onChange={(e) => setPathInput(e.target.value)}
							placeholder="输入或粘贴绝对路径后按回车跳转..."
						/>
						<button type="submit" className="btn-xs" disabled={loading}>
							跳转
						</button>
					</form>

					<div
						className="inspector-card"
						style={{
							maxHeight: "280px",
							overflowY: "auto",
							padding: "6px",
							gap: "2px",
						}}
					>
						{loading ? (
							<div className="mono-sm" style={{ padding: "12px" }}>正在读取目录...</div>
						) : entries.length === 0 ? (
							<div className="mono-sm" style={{ padding: "12px" }}>当前目录下没有子文件夹，可直接选择当前目录。</div>
						) : (
							entries.map((item) => (
								<button
									key={item.path}
									type="button"
									className="sidebar-activity-bar"
									style={{ justifyContent: "space-between", padding: "6px 8px" }}
									onClick={() => loadDir(item.path)}
								>
									<span style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
										<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" style={{ flexShrink: 0, opacity: 0.8 }} aria-hidden="true">
											<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
										</svg>
										<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
											{item.name}
										</span>
									</span>
									<span style={{ display: "flex", gap: "4px", flexShrink: 0 }}>
										{item.hasSecdeck && <span className="badge ok">.secdeck</span>}
										{item.hasGit && <span className="badge">git</span>}
									</span>
								</button>
							))
						)}
					</div>

					<div className="inspector-card" style={{ gap: "8px" }}>
						<div className="mono-sm" style={{ wordBreak: "break-all" }}>
							当前选中：<strong>{currentPath || "-"}</strong>
						</div>
						{existingWs ? (
							<div className="mono-sm" style={{ color: "var(--accent)" }}>
								该目录已绑定为工作区「{existingWs.name}」，点击下方按钮将直接切换过去。
							</div>
						) : (
							<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
								<label className="form-field" style={{ flex: 1, minWidth: "180px" }}>
									<span>显示名称（可选，默认取目录名）</span>
									<input
										className="input-control"
										value={customName}
										onChange={(e) => setCustomName(e.target.value)}
										placeholder={currentPath ? getFolderBaseName(currentPath) : "workspace"}
									/>
								</label>
								<label className="form-field" style={{ width: "160px" }}>
									<span>执行后端</span>
									<select
										className="select-control"
										value={execBackend}
										onChange={(e) => setExecBackend(e.target.value as ExecBackendType)}
									>
										<option value="host">宿主机 (Host)</option>
										<option value="wsl">WSL2 Linux</option>
										<option value="docker">Docker 容器</option>
									</select>
								</label>
							</div>
						)}
					</div>

					<div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
						<button type="button" className="btn-xs" onClick={close}>
							取消
						</button>
						<button
							type="button"
							id="btnConfirmFolderWorkspace"
							className="btn-primary"
							disabled={!currentPath || busy}
							onClick={handleConfirmFolder}
						>
							{busy
								? "正在绑定..."
								: existingWs
									? `切换到「${existingWs.name}」`
									: "在此文件夹打开工作区"}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
