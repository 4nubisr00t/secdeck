import { useEffect, useState, type FormEvent } from "react";
import { ArrowUp, Check, Folder, FolderOpen, FolderSearch, Save, X } from "lucide-react";
import { api } from "../../../api";
import { useWorkbenchStore } from "../../../stores/useWorkbenchStore";
import type { Workspace } from "../../../types";

interface BrowseEntry {
	name: string;
	path: string;
	hasSecdeck: boolean;
	hasGit: boolean;
}

export function WorkspaceTargetSourceCard({ activeWorkspace }: { activeWorkspace: Workspace | null }) {
	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const refreshTargetSourceFiles = useWorkbenchStore((s) => s.refreshTargetSourceFiles);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [targetSourceInput, setTargetSourceInput] = useState("");
	const [savingSource, setSavingSource] = useState(false);
	const [sourceBrowseOpen, setSourceBrowseOpen] = useState(false);
	const [sourceBrowsePath, setSourceBrowsePath] = useState("");
	const [sourceBrowseParent, setSourceBrowseParent] = useState<string | null>(null);
	const [sourceBrowseEntries, setSourceBrowseEntries] = useState<BrowseEntry[]>([]);
	const [sourceBrowseBusy, setSourceBrowseBusy] = useState(false);

	useEffect(() => {
		setTargetSourceInput(activeWorkspace?.target_source_dir || "");
	}, [activeWorkspace?.id, activeWorkspace?.target_source_dir]);

	async function handleSaveTargetSource(e: FormEvent) {
		e.preventDefault();
		if (!activeWorkspace) return;
		setSavingSource(true);
		try {
			const res = await api.updateWorkspace(activeWorkspace.id, { target_source_dir: targetSourceInput.trim() });
			setWorkspaces((prev) => prev.map((w) => (w.id === activeWorkspace.id ? res.workspace : w)));
			await refreshTargetSourceFiles("");
			showToast(res.workspace.target_source_dir ? "目标源码已挂载（只读）" : "已取消挂载目标源码");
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
			const res = await api.updateWorkspace(activeWorkspace.id, { target_source_dir: "" });
			setWorkspaces((prev) => prev.map((w) => (w.id === activeWorkspace.id ? res.workspace : w)));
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

	return (
		<section className="settings-section-card" id="workspaceTargetSourceCard">
			<div className="settings-section-head">
				<div className="settings-section-title">
					<span className="settings-section-icon"><FolderSearch size={14} strokeWidth={1.65} aria-hidden="true" /></span>
					<span>只读目标源码挂载</span>
				</div>
				<span className={`badge ${activeWorkspace?.target_source_dir ? "ok" : ""}`}>
					{activeWorkspace?.target_source_dir ? "已挂载" : "未挂载"}
				</span>
			</div>

			<form className="settings-section-body" onSubmit={handleSaveTargetSource}>
				<div className="settings-section-desc">将待审计源码或解包目录只读挂载到当前工作区；Agent 可检索查阅，但不会修改原文件。</div>
				<div className="flex flex-wrap gap-1.5">
					<input
						id="wsTargetSourceInput"
						className="input-control min-w-[220px] flex-1"
						value={targetSourceInput}
						onChange={(e) => setTargetSourceInput(e.target.value)}
						placeholder="输入本地源码目录路径（如 /path/to/target-src 或解包输出目录）"
					/>
					<button
						type="button"
						id="btnToggleSourceBrowse"
						className={`btn-secondary${sourceBrowseOpen ? " active" : ""}`}
						onClick={() => {
							if (sourceBrowseOpen) { setSourceBrowseOpen(false); return; }
							setSourceBrowseOpen(true);
							void loadSourceBrowse(targetSourceInput.trim() || undefined);
						}}
					>
						<FolderSearch size={13} strokeWidth={1.65} aria-hidden="true" />
						{sourceBrowseOpen ? "收起浏览" : "浏览目录"}
					</button>
					<button type="submit" id="btnSaveTargetSource" className="btn-primary" disabled={savingSource || !activeWorkspace}>
						<Save size={13} strokeWidth={1.65} aria-hidden="true" />
						{savingSource ? "保存中..." : "保存源码目录"}
					</button>
					{activeWorkspace?.target_source_dir && (
						<button type="button" id="btnClearTargetSource" className="btn-secondary" disabled={savingSource} onClick={() => void handleClearTargetSource()}>
							<X size={13} strokeWidth={1.65} aria-hidden="true" />取消挂载
						</button>
					)}
				</div>

				{sourceBrowseOpen && (
					<div className="flex flex-col gap-2 rounded-md border border-border bg-bg p-2.5">
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="mono-sm min-w-[160px] flex-1 text-fg-secondary">{sourceBrowsePath || "读取目录中..."}</span>
							<button type="button" className="btn-xs" disabled={!sourceBrowseParent || sourceBrowseBusy} onClick={() => { if (sourceBrowseParent) void loadSourceBrowse(sourceBrowseParent); }}>
								<ArrowUp size={12} strokeWidth={1.65} aria-hidden="true" />上一级
							</button>
							<button type="button" className="btn-xs" disabled={sourceBrowseBusy} onClick={() => void loadSourceBrowse()}>
								<FolderOpen size={12} strokeWidth={1.65} aria-hidden="true" />主目录
							</button>
							<button type="button" className="btn-primary btn-xs" disabled={!sourceBrowsePath || sourceBrowseBusy} onClick={() => { setTargetSourceInput(sourceBrowsePath); setSourceBrowseOpen(false); }}>
								<Check size={12} strokeWidth={1.65} aria-hidden="true" />使用当前目录
							</button>
						</div>
						<div className="flex max-h-[170px] flex-col gap-0.5 overflow-y-auto">
							{sourceBrowseEntries.map((entry) => (
								<button key={entry.path} type="button" className="pv-item" onClick={() => void loadSourceBrowse(entry.path)}>
									<span className="pv-item-left">
										<Folder size={13} strokeWidth={1.65} aria-hidden="true" className="shrink-0 text-gold" />
										<span className="pv-item-name">{entry.name}</span>
									</span>
									<span className="mono-sm">{entry.hasSecdeck ? ".secdeck" : entry.hasGit ? ".git" : "目录"}</span>
								</button>
							))}
							{!sourceBrowseBusy && sourceBrowseEntries.length === 0 && <span className="mono-sm">当前目录下没有可进入的子目录</span>}
						</div>
					</div>
				)}
			</form>
		</section>
	);
}
