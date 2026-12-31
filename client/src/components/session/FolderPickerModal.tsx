import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
	ArrowUp,
	Check,
	ChevronRight,
	Folder,
	FolderOpen,
	FolderPlus,
	HardDrive,
	Home,
	Search,
	X,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ExecBackendType } from "../../types";

interface DirEntry {
	name: string;
	path: string;
	hasSecdeck: boolean;
	hasGit: boolean;
}

interface QuickPathItem {
	label: string;
	path: string;
}

function getFolderBaseName(dirPath: string): string {
	const cleaned = dirPath.replace(/[\\/]+$/, "");
	const parts = cleaned.split(/[\\/]/).filter(Boolean);
	return parts[parts.length - 1] || "workspace";
}

function splitPathBreadcrumbs(dirPath: string): Array<{ label: string; path: string }> {
	if (!dirPath) return [];
	const normalized = dirPath.replace(/\/+$/, "");
	const isWinDrive = /^[A-Za-z]:/.test(normalized);
	if (isWinDrive) {
		const parts = normalized.split(/[\\/]+/).filter(Boolean);
		const crumbs: Array<{ label: string; path: string }> = [];
		let acc = "";
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];
			acc = i === 0 ? `${part}\\` : `${acc.replace(/\\+$/, "")}\\${part}`;
			crumbs.push({ label: part, path: acc });
		}
		return crumbs;
	}
	const parts = normalized.split("/").filter(Boolean);
	const crumbs: Array<{ label: string; path: string }> = [{ label: "/", path: "/" }];
	let acc = "";
	for (const part of parts) {
		acc += `/${part}`;
		crumbs.push({ label: part, path: acc });
	}
	return crumbs;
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

	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeWs = workspaces.find((w) => w.id === activeWsId) ?? null;

	const [currentPath, setCurrentPath] = useState("");
	const [pathInput, setPathInput] = useState("");
	const [parentPath, setParentPath] = useState<string | null>(null);
	const [homePath, setHomePath] = useState("");
	const [drives, setDrives] = useState<string[]>([]);
	const [quickPaths, setQuickPaths] = useState<QuickPathItem[]>([]);
	const [entries, setEntries] = useState<DirEntry[]>([]);
	const [filterText, setFilterText] = useState("");
	const [dirError, setDirError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [nativeBusy, setNativeBusy] = useState(false);
	const [mkdirOpen, setMkdirOpen] = useState(false);
	const [mkdirName, setMkdirName] = useState("");
	const [mkdirBusy, setMkdirBusy] = useState(false);
	const [customName, setCustomName] = useState("");
	const [execBackend, setExecBackend] = useState<ExecBackendType>("wsl");
	const [busy, setBusy] = useState(false);

	async function loadDir(targetPath?: string, syncDefaultBackend = false) {
		setLoading(true);
		setDirError(null);
		try {
			const res = await api.browseDirectories(targetPath);
			setCurrentPath(res.currentPath);
			setPathInput(res.currentPath);
			setParentPath(res.parentPath);
			setHomePath(res.homePath);
			setDrives(Array.isArray(res.drives) ? res.drives : []);
			setQuickPaths(Array.isArray(res.quickPaths) ? res.quickPaths : []);
			setEntries(Array.isArray(res.entries) ? res.entries : []);
			setFilterText("");
			if (syncDefaultBackend && res.defaultExecBackend) {
				setExecBackend(res.defaultExecBackend);
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			setDirError(msg);
		} finally {
			setLoading(false);
		}
	}

	useEffect(() => {
		if (!open) return;
		setCustomName("");
		setFilterText("");
		setDirError(null);
		setMkdirOpen(false);
		setMkdirName("");
		// Open at the active workspace's parent directory (much handier than always landing in C:\Users\...)
		const initialDir = activeWs?.root_dir
			? activeWs.root_dir.replace(/[\\/]+[^\\/]+[\\/]*$/, "") || activeWs.root_dir
			: undefined;
		loadDir(initialDir, true).catch(() => loadDir(undefined, true).catch(() => {}));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				if (mkdirOpen) {
					setMkdirOpen(false);
				} else {
					close();
				}
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, close, mkdirOpen]);

	const workspaceByPath = useMemo(() => {
		const map = new Map<string, (typeof workspaces)[number]>();
		for (const w of workspaces) {
			map.set(w.root_dir.replace(/[\\/]+$/, "").toLowerCase(), w);
		}
		return map;
	}, [workspaces]);

	const filteredEntries = useMemo(() => {
		const q = filterText.trim().toLowerCase();
		if (!q) return entries;
		return entries.filter((e) => e.name.toLowerCase().includes(q));
	}, [entries, filterText]);

	const breadcrumbs = useMemo(() => splitPathBreadcrumbs(currentPath), [currentPath]);

	if (!open) return null;

	const normalizedCur = currentPath.replace(/[\\/]+$/, "").toLowerCase();
	const existingWs = workspaceByPath.get(normalizedCur) ?? null;
	const currentDrive = currentPath.match(/^[A-Za-z]:\\/)?.[0]?.toUpperCase() || "";

	async function handleJumpSubmit(e: FormEvent) {
		e.preventDefault();
		const target = pathInput.trim();
		if (!target) return;
		await loadDir(target);
	}

	async function handleNativePick() {
		if (nativeBusy) return;
		setNativeBusy(true);
		setDirError(null);
		try {
			const res = await api.pickNativeFolder(currentPath || undefined);
			if (!res.supported) {
				showToast("当前环境不支持系统原生弹窗，请直接在下方浏览或粘贴路径");
				return;
			}
			if (res.cancelled || !res.path) return;
			await loadDir(res.path);
			showToast(`已选中系统目录：${res.path}`);
		} catch (err) {
			showToast(`调用系统文件夹弹窗失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setNativeBusy(false);
		}
	}

	async function handleCreateSubfolder(e: FormEvent) {
		e.preventDefault();
		const name = mkdirName.trim();
		if (!name || !currentPath || mkdirBusy) return;
		setMkdirBusy(true);
		setDirError(null);
		try {
			const res = await api.createDirectory(currentPath, name);
			setMkdirOpen(false);
			setMkdirName("");
			await loadDir(res.path);
			showToast(`已创建并进入目录：${res.name}`);
		} catch (err) {
			setDirError(err instanceof Error ? err.message : "创建目录失败");
		} finally {
			setMkdirBusy(false);
		}
	}

	async function confirmFolderPath(targetPath: string) {
		if (!targetPath || busy) return;
		const key = targetPath.replace(/[\\/]+$/, "").toLowerCase();
		const matched = workspaceByPath.get(key);
		if (matched) {
			selectWorkspace(matched.id);
			close();
			showToast(`已切换到已有工作区：${matched.name}`);
			return;
		}
		setBusy(true);
		try {
			const wsName =
				targetPath === currentPath && customName.trim()
					? customName.trim()
					: getFolderBaseName(targetPath);
			const res = await api.createWorkspace({
				name: wsName,
				root_dir: targetPath,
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
			showToast(`已添加工作区文件夹：${res.workspace.name}`);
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
				className="modal-card guide-modal folder-picker-modal"
				id="folderPickerModal"
				role="dialog"
				aria-modal="true"
				aria-label="选择本地文件夹作为工作区"
				style={{ maxWidth: "740px" }}
			>
				<div className="modal-header">
					<div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
						<FolderOpen size={16} strokeWidth={1.8} aria-hidden="true" />
						<h3 style={{ margin: 0 }}>选择工作区文件夹</h3>
						<span className="badge">状态收敛至 .secdeck/</span>
					</div>
					<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
						<button
							type="button"
							id="btnNativeFolderPicker"
							className="btn-secondary btn-xs"
							disabled={nativeBusy || busy}
							title="直接呼出操作系统原生文件夹选择弹窗"
							onClick={() => void handleNativePick()}
						>
							<FolderOpen size={12} strokeWidth={1.8} aria-hidden="true" />
							<span>{nativeBusy ? "等待系统窗口…" : "系统原生选目录"}</span>
						</button>
						<button type="button" className="btn-xs" onClick={close} aria-label="关闭">
							<X size={13} strokeWidth={1.8} aria-hidden="true" />
						</button>
					</div>
				</div>

				<div className="guide-modal-body" style={{ gap: "10px" }}>
					{/* Row 1: Drive Switcher (Windows) + Quick-Jump Shortcuts */}
					{(drives.length > 0 || quickPaths.length > 0) && (
						<div className="folder-picker-quick-bar">
							{drives.map((drv) => (
								<button
									key={drv}
									type="button"
									className={`folder-quick-chip is-drive${currentDrive === drv.toUpperCase() ? " is-active" : ""}`}
									disabled={loading}
									onClick={() => void loadDir(drv)}
								>
									<HardDrive size={11} strokeWidth={1.8} aria-hidden="true" />
									<span>{drv.replace(/\\$/, "")}</span>
								</button>
							))}
							{drives.length > 0 && quickPaths.length > 0 && (
								<span className="folder-quick-sep" aria-hidden="true" />
							)}
							{quickPaths.map((qp) => (
								<button
									key={qp.path}
									type="button"
									className={`folder-quick-chip${normalizedCur === qp.path.replace(/[\\/]+$/, "").toLowerCase() ? " is-active" : ""}`}
									disabled={loading}
									title={qp.path}
									onClick={() => void loadDir(qp.path)}
								>
									{qp.path === homePath ? (
										<Home size={11} strokeWidth={1.8} aria-hidden="true" />
									) : (
										<Folder size={11} strokeWidth={1.8} aria-hidden="true" />
									)}
									<span>{qp.label}</span>
								</button>
							))}
						</div>
					)}

					{/* Row 2: Direct Path Input + Up Button */}
					<form onSubmit={handleJumpSubmit} style={{ display: "flex", gap: "6px", alignItems: "center" }}>
						<button
							type="button"
							className="btn-xs"
							disabled={!parentPath || loading}
							title="返回上级目录"
							onClick={() => parentPath && void loadDir(parentPath)}
						>
							<ArrowUp size={12} strokeWidth={1.9} aria-hidden="true" />
							<span>上级</span>
						</button>
						<input
							id="folderPickerPathInput"
							className="input-control mono-sm"
							style={{ flex: 1 }}
							value={pathInput}
							onChange={(e) => setPathInput(e.target.value)}
							placeholder="输入或粘贴绝对路径（如 G:\ctf-2026）后按回车跳转..."
						/>
						<button type="submit" className="btn-xs" disabled={loading}>
							跳转
						</button>
					</form>

					{/* Row 3: Interactive Path Breadcrumbs + Filter + New Subfolder */}
					<div className="folder-picker-toolbar">
						<div className="folder-breadcrumbs" aria-label="当前路径面包屑">
							{breadcrumbs.map((crumb, idx) => (
								<span key={crumb.path} className="folder-crumb-seg">
									{idx > 0 && <ChevronRight size={11} strokeWidth={1.8} style={{ opacity: 0.45 }} aria-hidden="true" />}
									<button
										type="button"
										className={`folder-crumb-btn${idx === breadcrumbs.length - 1 ? " is-current" : ""}`}
										onClick={() => void loadDir(crumb.path)}
									>
										{crumb.label}
									</button>
								</span>
							))}
						</div>

						<div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
							<div className="folder-filter-box">
								<Search size={11} strokeWidth={1.8} style={{ opacity: 0.55 }} aria-hidden="true" />
								<input
									type="text"
									value={filterText}
									onChange={(e) => setFilterText(e.target.value)}
									placeholder="筛选子目录…"
									aria-label="筛选当前目录下的子文件夹"
								/>
							</div>
							<button
								type="button"
								className="btn-xs"
								title="在当前目录下新建子文件夹"
								onClick={() => setMkdirOpen((v) => !v)}
							>
								<FolderPlus size={12} strokeWidth={1.8} aria-hidden="true" />
								<span>新建目录</span>
							</button>
						</div>
					</div>

					{mkdirOpen && (
						<form onSubmit={handleCreateSubfolder} className="folder-mkdir-row">
							<input
								type="text"
								className="input-control"
								style={{ flex: 1 }}
								autoFocus
								value={mkdirName}
								onChange={(e) => setMkdirName(e.target.value)}
								placeholder="输入新文件夹名称（例如：ctf-2026-finals）"
							/>
							<button type="submit" className="btn-primary btn-xs" disabled={!mkdirName.trim() || mkdirBusy}>
								{mkdirBusy ? "创建中…" : "创建并进入"}
							</button>
							<button type="button" className="btn-xs" onClick={() => setMkdirOpen(false)}>
								取消
							</button>
						</form>
					)}

					{dirError && (
						<div className="mono-sm" style={{ color: "var(--danger)", padding: "2px 4px" }}>
							{dirError}
						</div>
					)}

					{/* Row 4: Directory Listing with Click-to-Enter + Direct Quick-Select Button */}
					<div className="inspector-card folder-picker-list">
						{loading ? (
							<div className="mono-sm" style={{ padding: "16px", textAlign: "center", opacity: 0.7 }}>
								正在读取目录…
							</div>
						) : filteredEntries.length === 0 ? (
							<div className="mono-sm" style={{ padding: "16px", textAlign: "center", opacity: 0.7 }}>
								{filterText
									? `没有匹配 "${filterText}" 的子文件夹`
									: "当前目录下没有子文件夹，可直接点击下方按钮选择当前目录。"}
							</div>
						) : (
							filteredEntries.map((item) => {
								const boundWs = workspaceByPath.get(item.path.replace(/[\\/]+$/, "").toLowerCase());
								return (
									<div key={item.path} className="folder-entry-row">
										<button
											type="button"
											className="folder-entry-open"
											title={`进入 ${item.path}`}
											onClick={() => void loadDir(item.path)}
										>
											<Folder size={14} strokeWidth={1.75} style={{ flexShrink: 0, opacity: 0.8 }} aria-hidden="true" />
											<span className="folder-entry-name">{item.name}</span>
											<span className="folder-entry-badges">
												{boundWs && <span className="badge ok">已添加</span>}
												{item.hasSecdeck && !boundWs && <span className="badge ok">.secdeck</span>}
												{item.hasGit && <span className="badge">git</span>}
											</span>
										</button>
										<button
											type="button"
											className="folder-entry-pick"
											disabled={busy}
											title={boundWs ? `切换到工作区 ${boundWs.name}` : `直接选用 ${item.name} 作为工作区`}
											onClick={() => void confirmFolderPath(item.path)}
										>
											<Check size={11} strokeWidth={2.1} aria-hidden="true" />
											<span>{boundWs ? "切换" : "选此目录"}</span>
										</button>
									</div>
								);
							})
						)}
					</div>

					{/* Row 5: Selection Summary + Backend Selector */}
					<div className="inspector-card" style={{ gap: "8px", padding: "10px 12px" }}>
						<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
							<div className="mono-sm" style={{ wordBreak: "break-all", flex: 1, minWidth: 200 }}>
								当前目录：<strong>{currentPath || "-"}</strong>
							</div>
							{!existingWs && (
								<div className="folder-backend-pills" role="radiogroup" aria-label="默认执行后端">
									{(
										[
											["wsl", "WSL2"],
											["host", "Host"],
											["docker", "Docker"],
										] as const
									).map(([id, label]) => (
										<button
											key={id}
											type="button"
											role="radio"
											aria-checked={execBackend === id}
											className={`folder-backend-pill${execBackend === id ? " is-active" : ""}`}
											onClick={() => setExecBackend(id)}
										>
											{label}
										</button>
									))}
								</div>
							)}
						</div>

						{existingWs ? (
							<div className="mono-sm" style={{ color: "#2dd4bf" }}>
								该目录已在工作区列中（{existingWs.name}），点击下方按钮直接切换过去。
							</div>
						) : (
							<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
								<span className="mono-sm" style={{ color: "var(--text-muted)", flexShrink: 0 }}>
									显示名称（可选）
								</span>
								<input
									className="input-control"
									style={{ flex: 1, height: 28, fontSize: 12 }}
									value={customName}
									onChange={(e) => setCustomName(e.target.value)}
									placeholder={currentPath ? getFolderBaseName(currentPath) : "workspace"}
								/>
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
							onClick={() => void confirmFolderPath(currentPath)}
						>
							{busy
								? "正在添加…"
								: existingWs
									? `切换到「${existingWs.name}」`
									: `选用「${getFolderBaseName(currentPath || "当前目录")}」`}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
