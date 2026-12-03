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

	return (
		<section className={`preview-panel${previewOpen ? "" : " collapsed"}`} id="previewPanel">
			<div className="resize-handle resize-handle-left" onMouseDown={onStartResize} />
			<div className="preview-panel-inner">
				<div className="preview-header">
					<div className="preview-mode-tabs">
						<button
							type="button"
							id="previewTabBrowser"
							className={`preview-mode-btn${previewTab === "browser" ? " active" : ""}`}
							onClick={() => openPreview("browser")}
						>
							浏览器
						</button>
						<button
							type="button"
							id="previewTabTerminal"
							className={`preview-mode-btn${previewTab === "terminal" ? " active" : ""}`}
							onClick={() => openPreview("terminal")}
						>
							终端
						</button>
						<button
							type="button"
							id="previewTabEditor"
							className={`preview-mode-btn${previewTab === "editor" ? " active" : ""}`}
							onClick={() => openPreview("editor")}
						>
							文件编辑{isDirty ? " *" : ""}
						</button>
					</div>

					<button
						type="button"
						id="btnClosePreview"
						className="btn-xs"
						title="关闭预览面板"
						onClick={closePreview}
					>
						关闭
					</button>
				</div>

				<div className="preview-body">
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
						<div className="inspector-card" style={{ flex: 1 }}>
							<div className="section-header">
								<span>{selectedFileReadOnly ? "目标源码只读预览" : "工作区文件编辑器"}</span>
								<div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
									{isDirty && <span className="badge warn">未保存</span>}
									{selectedFileReadOnly && <span className="badge ok">只读源码</span>}
									<span className="mono-sm">{activeWorkspace?.slug || "-"}</span>
								</div>
							</div>

							<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
								{(() => {
									const metaPrefix = files.some((item) => item.name === ".secdeck" && item.kind === "dir") ? ".secdeck/" : "";
									return [
										{ label: "scope.json", path: `${metaPrefix}scope.json` },
										{ label: "AGENTS.md", path: `${metaPrefix}AGENTS.md` },
										{ label: "assets.json", path: `${metaPrefix}state/assets.json` },
										{ label: "findings.md", path: `${metaPrefix}state/findings.md` },
									].map((f) => (
										<button
											key={f.path}
											type="button"
											className="btn-xs"
											style={!selectedFileReadOnly && selectedFilePath === f.path ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}
											onClick={() => handleSelectQuickFile(f.path)}
										>
											{f.label}
										</button>
									));
								})()}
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

							<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
								<span className="mono-sm">{selectedFilePath}</span>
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
