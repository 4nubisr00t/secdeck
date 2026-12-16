import { useEffect, useState } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import { BrowserPanel } from "../BrowserPanel";
import { TerminalPanel } from "../TerminalPanel";

interface PreviewPanelProps {
	onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void;
}

export function PreviewPanel({ onStartResize }: PreviewPanelProps) {
	const previewOpen = useWorkbenchStore((s) => s.previewOpen);
	const previewTab = useWorkbenchStore((s) => s.previewTab);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const files = useWorkbenchStore((s) => s.files);
	const selectedFilePath = useWorkbenchStore((s) => s.selectedFilePath);
	const fileContent = useWorkbenchStore((s) => s.fileContent);
	const selectedFileReadOnly = useWorkbenchStore((s) => s.selectedFileReadOnly);

	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const closePreview = useWorkbenchStore((s) => s.closePreview);
	const setSelectedFile = useWorkbenchStore((s) => s.setSelectedFile);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;
	const [draft, setDraft] = useState(fileContent);
	const [saving, setSaving] = useState(false);
	const [terminalMounted, setTerminalMounted] = useState(false);

	const isDirty = !selectedFileReadOnly && draft !== fileContent;

	useEffect(() => {
		setDraft(fileContent);
	}, [fileContent, selectedFilePath]);

	useEffect(() => {
		if (previewOpen && previewTab === "terminal") {
			setTerminalMounted(true);
		}
	}, [previewOpen, previewTab]);

	async function handleSelectQuickFile(relPath: string) {
		if (!activeWsId) return;
		if (isDirty && !window.confirm(`当前文件 ${selectedFilePath} 有未保存修改，确定放弃并切换吗？`)) {
			return;
		}
		try {
			const res = await api.readWorkspaceFile(activeWsId, relPath);
			setSelectedFile(res.path, res.content);
		} catch (err) {
			showToast(`读取失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleSaveFile() {
		if (!activeWsId || !selectedFilePath) return;
		setSaving(true);
		try {
			await api.writeWorkspaceFile(activeWsId, selectedFilePath, draft);
			setSelectedFile(selectedFilePath, draft);
			showToast(`已保存：${selectedFilePath}`);
		} catch (err) {
			showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSaving(false);
		}
	}

	const showTerminal = previewOpen && previewTab === "terminal";
	const quickFiles = (() => {
		const metaPrefix = files.some((item) => item.name === ".secdeck" && item.kind === "dir") ? ".secdeck/" : "";
		return [
			{ label: "scope.json", path: `${metaPrefix}scope.json` },
			{ label: "AGENTS.md", path: `${metaPrefix}AGENTS.md` },
			{ label: "assets.json", path: `${metaPrefix}state/assets.json` },
			{ label: "findings.md", path: `${metaPrefix}state/findings.md` },
		];
	})();

	return (
		<section
			className={`utility-drawer preview-panel${previewOpen ? " open" : " collapsed"}`}
			id="previewPanel"
			data-open={previewOpen ? "true" : "false"}
			aria-hidden={!previewOpen}
		>
			<div className="resize-handle resize-handle-left" onMouseDown={onStartResize} />
			<div className="preview-panel-inner">
				<header className="utility-drawer-header preview-header">
					<div className="utility-drawer-tabs preview-mode-tabs" role="tablist" aria-label="实用工具">
						<button
							type="button"
							id="previewTabEditor"
							role="tab"
							aria-selected={previewTab === "editor"}
							className={`utility-drawer-tab preview-mode-btn${previewTab === "editor" ? " active" : ""}`}
							onClick={() => openPreview("editor")}
						>
							预览 Preview{isDirty ? " *" : ""}
						</button>
						<button
							type="button"
							id="previewTabTerminal"
							role="tab"
							aria-selected={previewTab === "terminal"}
							className={`utility-drawer-tab preview-mode-btn${previewTab === "terminal" ? " active" : ""}`}
							onClick={() => openPreview("terminal")}
						>
							终端 Terminal
						</button>
						<button
							type="button"
							id="previewTabBrowser"
							role="tab"
							aria-selected={previewTab === "browser"}
							className={`utility-drawer-tab preview-mode-btn${previewTab === "browser" ? " active" : ""}`}
							onClick={() => openPreview("browser")}
						>
							浏览器 Browser
						</button>
					</div>

					<button
						type="button"
						id="btnClosePreview"
						className="utility-drawer-close"
						title="关闭实用抽屉"
						aria-label="关闭实用抽屉"
						onClick={closePreview}
					>
						×
					</button>
				</header>

				<div className="utility-drawer-body preview-body">
					{previewOpen && previewTab === "browser" && (
						<BrowserPanel
							workspace={activeWorkspace}
							onError={(msg) => showToast(`浏览器错误：${msg}`)}
						/>
					)}

					{terminalMounted && (
						<div style={{ display: showTerminal ? "flex" : "none", flexDirection: "column", flex: 1, height: "100%" }}>
							<TerminalPanel workspace={activeWorkspace} />
						</div>
					)}

					{previewOpen && previewTab === "editor" && (
						<div
							className="inspector-card"
							style={{
								flex: 1,
								minHeight: 0,
								background: "var(--bg-surface)",
								border: "1px solid var(--border)",
							}}
						>
							<div className="section-header">
								<span style={{ color: "var(--text)" }}>
									{selectedFileReadOnly ? "目标源码只读预览" : "工作区文件编辑器"}
								</span>
								<div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
									{isDirty && <span className="badge warn">未保存</span>}
									{selectedFileReadOnly && <span className="badge ok">只读源码</span>}
									<span className="mono-sm">{activeWorkspace?.slug || "-"}</span>
								</div>
							</div>

							<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
								{quickFiles.map((f) => (
									<button
										key={f.path}
										type="button"
										className={`btn-xs${!selectedFileReadOnly && selectedFilePath === f.path ? " active" : ""}`}
										onClick={() => handleSelectQuickFile(f.path)}
									>
										{f.label}
									</button>
								))}
							</div>

							<textarea
								id="workspaceFileEditor"
								className="code-editor"
								style={{ flex: 1, minHeight: "340px" }}
								value={draft}
								readOnly={selectedFileReadOnly}
								onChange={(e) => setDraft(e.target.value)}
								spellCheck={false}
							/>

							<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
								<span
									className="mono-sm truncate"
									style={{ flex: 1, minWidth: 0, color: "var(--text-muted)" }}
									title={selectedFilePath}
								>
									{selectedFilePath}
								</span>
								<button
									type="button"
									id="btnSaveWorkspaceFile"
									className="btn-primary"
									disabled={selectedFileReadOnly || saving || !selectedFilePath || !activeWsId}
									onClick={handleSaveFile}
								>
									{selectedFileReadOnly ? "只读保护" : saving ? "保存中..." : "保存文件"}
								</button>
							</div>
						</div>
					)}
				</div>
			</div>
		</section>
	);
}
