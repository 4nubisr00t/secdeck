import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import plaintext from "highlight.js/lib/languages/plaintext";
import python from "highlight.js/lib/languages/python";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import {
	Eye,
	FileCode,
	FileText,
	Globe,
	Lock,
	Pencil,
	Save,
	Terminal,
	X,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import { BrowserPanel } from "../BrowserPanel";

const TerminalPanel = lazy(() =>
	import("../TerminalPanel").then((m) => ({ default: m.TerminalPanel })),
);

hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("python", python);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("json", json);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("css", css);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("plaintext", plaintext);

const EXTENSION_LANGUAGE: Record<string, string> = {
	ts: "typescript",
	tsx: "typescript",
	mts: "typescript",
	cts: "typescript",
	js: "javascript",
	jsx: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	py: "python",
	pyw: "python",
	c: "c",
	h: "c",
	cc: "cpp",
	cpp: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	hh: "cpp",
	hxx: "cpp",
	json: "json",
	jsonc: "json",
	webmanifest: "json",
	sh: "bash",
	bash: "bash",
	zsh: "bash",
	ksh: "bash",
	yaml: "yaml",
	yml: "yaml",
	css: "css",
	scss: "css",
	sass: "css",
	less: "css",
	xml: "xml",
	html: "xml",
	htm: "xml",
	xhtml: "xml",
	svg: "xml",
	vue: "xml",
	md: "markdown",
	markdown: "markdown",
	mdx: "markdown",
	sql: "sql",
	txt: "plaintext",
	text: "plaintext",
	log: "plaintext",
	conf: "plaintext",
	ini: "plaintext",
	env: "plaintext",
	toml: "plaintext",
	csv: "plaintext",
};

const LANGUAGE_LABEL: Record<string, string> = {
	typescript: "TypeScript",
	javascript: "JavaScript",
	python: "Python",
	c: "C",
	cpp: "C++",
	json: "JSON",
	bash: "Bash",
	yaml: "YAML",
	css: "CSS",
	xml: "XML",
	markdown: "Markdown",
	sql: "SQL",
	plaintext: "Plain Text",
};

const ICON_BTN_STYLE = {
	display: "inline-flex",
	alignItems: "center",
	gap: "5px",
} as const;

const PREVIEW_STYLE = {
	flex: 1,
	minHeight: "340px",
	maxHeight: "62vh",
	margin: 0,
	padding: "12px 14px",
	borderRadius: "var(--radius-sm)",
	border: "1px solid var(--border)",
	background: "var(--code-bg)",
	overflow: "auto",
	fontFamily: "var(--font-mono)",
	fontSize: "var(--fs-code)",
	lineHeight: "var(--lh-code)",
	tabSize: 2,
} as const;

function detectLanguage(filePath: string | null): string {
	if (!filePath) return "plaintext";
	const fileName = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
	if (!fileName) return "plaintext";
	if (fileName === "dockerfile" || fileName.startsWith("dockerfile.")) return "bash";
	const dotIndex = fileName.lastIndexOf(".");
	if (dotIndex <= 0) return "plaintext";
	const ext = fileName.slice(dotIndex + 1);
	return EXTENSION_LANGUAGE[ext] ?? "plaintext";
}

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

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
	const [editorMode, setEditorMode] = useState<"preview" | "edit">("preview");

	const isDirty = !selectedFileReadOnly && draft !== fileContent;
	const isPreviewMode = selectedFileReadOnly || editorMode === "preview";
	const language = useMemo(() => detectLanguage(selectedFilePath), [selectedFilePath]);
	const languageLabel = LANGUAGE_LABEL[language] ?? language;

	const highlightedHtml = useMemo(() => {
		if (!isPreviewMode) return "";
		try {
			return hljs.highlight(draft, { language, ignoreIllegals: true }).value;
		} catch {
			return escapeHtml(draft);
		}
	}, [draft, language, isPreviewMode]);

	useEffect(() => {
		setDraft(fileContent);
	}, [fileContent, selectedFilePath]);

	useEffect(() => {
		if (selectedFileReadOnly) setEditorMode("preview");
	}, [selectedFileReadOnly, selectedFilePath]);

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
							style={ICON_BTN_STYLE}
							onClick={() => openPreview("editor")}
						>
							<FileText size={13} strokeWidth={1.65} aria-hidden="true" />
							预览 Preview{isDirty ? " *" : ""}
						</button>
						<button
							type="button"
							id="previewTabTerminal"
							role="tab"
							aria-selected={previewTab === "terminal"}
							className={`utility-drawer-tab preview-mode-btn${previewTab === "terminal" ? " active" : ""}`}
							style={ICON_BTN_STYLE}
							onClick={() => openPreview("terminal")}
						>
							<Terminal size={13} strokeWidth={1.65} aria-hidden="true" />
							终端 Terminal
						</button>
						<button
							type="button"
							id="previewTabBrowser"
							role="tab"
							aria-selected={previewTab === "browser"}
							className={`utility-drawer-tab preview-mode-btn${previewTab === "browser" ? " active" : ""}`}
							style={ICON_BTN_STYLE}
							onClick={() => openPreview("browser")}
						>
							<Globe size={13} strokeWidth={1.65} aria-hidden="true" />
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
						<X size={15} strokeWidth={1.65} aria-hidden="true" />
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
							<Suspense fallback={null}>
								<TerminalPanel workspace={activeWorkspace} />
							</Suspense>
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
							<div
								className="section-header"
								style={{ alignItems: "center", flexWrap: "wrap", gap: "8px" }}
							>
								<span
									style={{
										color: "var(--text)",
										display: "inline-flex",
										alignItems: "center",
										gap: "6px",
										minWidth: 0,
									}}
								>
									{selectedFileReadOnly ? (
										<Lock
											size={13}
											strokeWidth={1.65}
											aria-hidden="true"
											style={{ color: "var(--accent)", flexShrink: 0 }}
										/>
									) : (
										<FileCode
											size={13}
											strokeWidth={1.65}
											aria-hidden="true"
											style={{ color: "var(--accent)", flexShrink: 0 }}
										/>
									)}
									{selectedFileReadOnly ? "目标源码只读预览" : "工作区文件"}
								</span>
								<div
									style={{
										display: "flex",
										gap: "6px",
										alignItems: "center",
										flexWrap: "wrap",
									}}
								>
									{isDirty && <span className="badge warn">未保存</span>}
									{selectedFileReadOnly && <span className="badge ok">只读源码</span>}
									{selectedFilePath && <span className="badge">{languageLabel}</span>}
									<div
										style={{
											display: "inline-flex",
											gap: "2px",
											padding: "2px",
											borderRadius: "var(--radius-sm)",
											border: "1px solid var(--border)",
											background: "var(--bg)",
										}}
									>
										<button
											type="button"
											id="btnPreviewModePreview"
											aria-pressed={isPreviewMode}
											className={`btn-xs${isPreviewMode ? " active" : ""}`}
											style={ICON_BTN_STYLE}
											title="只读语法高亮预览"
											onClick={() => setEditorMode("preview")}
										>
											<Eye size={11} strokeWidth={1.65} aria-hidden="true" />
											预览
										</button>
										<button
											type="button"
											id="btnPreviewModeEdit"
											aria-pressed={!isPreviewMode}
											className={`btn-xs${!isPreviewMode ? " active" : ""}`}
											style={ICON_BTN_STYLE}
											disabled={selectedFileReadOnly}
											title={selectedFileReadOnly ? "只读源码不可编辑" : "编辑文件"}
											onClick={() => setEditorMode("edit")}
										>
											<Pencil size={11} strokeWidth={1.65} aria-hidden="true" />
											编辑
										</button>
									</div>
									<span className="mono-sm">{activeWorkspace?.slug || "-"}</span>
								</div>
							</div>

							<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
								{quickFiles.map((f) => (
									<button
										key={f.path}
										type="button"
										className={`btn-xs${!selectedFileReadOnly && selectedFilePath === f.path ? " active" : ""}`}
										style={ICON_BTN_STYLE}
										onClick={() => handleSelectQuickFile(f.path)}
									>
										<FileText size={11} strokeWidth={1.65} aria-hidden="true" />
										{f.label}
									</button>
								))}
							</div>

							{isPreviewMode ? (
								!selectedFilePath ? (
									<div
										id="workspaceFilePreviewEmpty"
										style={{
											flex: 1,
											minHeight: "340px",
											display: "flex",
											flexDirection: "column",
											alignItems: "center",
											justifyContent: "center",
											gap: "8px",
											padding: "24px",
											borderRadius: "var(--radius-sm)",
											border: "1px dashed var(--border-strong)",
											background: "var(--code-bg)",
											color: "var(--text-muted)",
											fontSize: "12px",
											textAlign: "center",
										}}
									>
										<FileText size={22} strokeWidth={1.65} aria-hidden="true" />
										<span>未选择文件，点击上方快捷入口预览工作区配置。</span>
									</div>
								) : draft.length === 0 ? (
									<div
										id="workspaceFilePreviewEmpty"
										style={{
											flex: 1,
											minHeight: "340px",
											display: "flex",
											flexDirection: "column",
											alignItems: "center",
											justifyContent: "center",
											gap: "8px",
											padding: "24px",
											borderRadius: "var(--radius-sm)",
											border: "1px dashed var(--border-strong)",
											background: "var(--code-bg)",
											color: "var(--text-muted)",
											fontSize: "12px",
											textAlign: "center",
										}}
									>
										<FileCode size={22} strokeWidth={1.65} aria-hidden="true" />
										<span>当前文件内容为空。</span>
									</div>
								) : (
									<pre id="workspaceFilePreview" style={PREVIEW_STYLE}>
										<code
											className={`hljs language-${language}`}
											style={{
												display: "block",
												overflow: "visible",
												whiteSpace: "pre",
												tabSize: 2,
											}}
											dangerouslySetInnerHTML={{ __html: highlightedHtml }}
										/>
									</pre>
								)
							) : (
								<textarea
									id="workspaceFileEditor"
									className="code-editor"
									style={{ flex: 1, minHeight: "340px" }}
									value={draft}
									readOnly={selectedFileReadOnly}
									onChange={(e) => setDraft(e.target.value)}
									spellCheck={false}
								/>
							)}

							<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
								<span
									className="mono-sm truncate"
									style={{
										display: "inline-flex",
										alignItems: "center",
										gap: "5px",
										flex: 1,
										minWidth: 0,
										color: "var(--text-muted)",
									}}
									title={selectedFilePath}
								>
									<FileCode
										size={12}
										strokeWidth={1.65}
										aria-hidden="true"
										style={{ flexShrink: 0 }}
									/>
									<span className="truncate" style={{ minWidth: 0 }}>
										{selectedFilePath || "尚未选择文件"}
									</span>
								</span>
								<button
									type="button"
									id="btnSaveWorkspaceFile"
									className="btn-primary"
									style={ICON_BTN_STYLE}
									disabled={selectedFileReadOnly || saving || !selectedFilePath || !activeWsId}
									onClick={handleSaveFile}
								>
									<Save size={13} strokeWidth={1.65} aria-hidden="true" />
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
