import { useState } from "react";
import {
	ArrowUp,
	Brain,
	ChevronDown,
	ChevronRight,
	Clock,
	Eye,
	FileCode,
	FileText,
	Folder,
	FolderOpen,
	FolderTree,
	Lock,
	Plug,
	RotateCcw,
	Save,
	Search,
	ShieldCheck,
	Square,
	Users,
	WandSparkles,
	Workflow,
	X,
	Zap,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";

const ICON_BTN_STYLE = {
	display: "inline-flex",
	alignItems: "center",
	gap: "5px",
} as const;

export function RightWorkspacePanel() {
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const files = useWorkbenchStore((s) => s.files);
	const workspaceDirPath = useWorkbenchStore((s) => s.workspaceDirPath);
	const targetSourceFiles = useWorkbenchStore((s) => s.targetSourceFiles);
	const targetSourceDirPath = useWorkbenchStore((s) => s.targetSourceDirPath);
	const checkpoints = useWorkbenchStore((s) => s.checkpoints);
	const memoryItems = useWorkbenchStore((s) => s.memoryItems);
	const workflows = useWorkbenchStore((s) => s.workflows);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const deferredTasks = useWorkbenchStore((s) => s.deferredTasks);
	const mcpServers = useWorkbenchStore((s) => s.mcpServers);
	const skills = useWorkbenchStore((s) => s.skills);
	const rightWorkspaceTab = useWorkbenchStore((s) => s.rightWorkspaceTab);
	const memoryDrawerOpen = useWorkbenchStore((s) => s.memoryDrawerOpen);

	const setRightWorkspaceTab = useWorkbenchStore((s) => s.setRightWorkspaceTab);
	const setMemoryDrawerOpen = useWorkbenchStore((s) => s.setMemoryDrawerOpen);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const setSelectedFile = useWorkbenchStore((s) => s.setSelectedFile);
	const refreshWorkspaceFiles = useWorkbenchStore((s) => s.refreshWorkspaceFiles);
	const refreshTargetSourceFiles = useWorkbenchStore((s) => s.refreshTargetSourceFiles);
	const setMemoryItems = useWorkbenchStore((s) => s.setMemoryItems);
	const setWorkflows = useWorkbenchStore((s) => s.setWorkflows);
	const setSubagents = useWorkbenchStore((s) => s.setSubagents);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [memKind, setMemKind] = useState<"pinned" | "fact">("pinned");
	const [memCategory, setMemCategory] = useState("rule");
	const [memContent, setMemContent] = useState("");
	const [wfExpanded, setWfExpanded] = useState(false);
	const [subExpanded, setSubExpanded] = useState(false);
	const [fileQuery, setFileQuery] = useState("");

	const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || null;
	const connectedMcp = mcpServers.filter((m) => m.connected).length;
	const hasRunningWorkflow = workflows.some((w) => w.status === "running");
	const hasRunningSubagent = subagents.some((r) => r.status === "running") || deferredTasks.some((t) => t.status === "running");
	const showWorkflowsBody = wfExpanded || hasRunningWorkflow;
	const showSubagentsBody = subExpanded || hasRunningSubagent;

	const query = fileQuery.trim().toLowerCase();
	const visibleFiles = query
		? files.filter((item) => item.name.toLowerCase().includes(query) || item.path.toLowerCase().includes(query))
		: files;
	const visibleTargetSourceFiles = query
		? targetSourceFiles.filter((item) => item.name.toLowerCase().includes(query) || item.path.toLowerCase().includes(query))
		: targetSourceFiles;

	async function handleOpenFileInEditor(relPath: string) {
		if (!activeWsId) return;
		try {
			const res = await api.readWorkspaceFile(activeWsId, relPath);
			setSelectedFile(res.path, res.content);
			openPreview("editor");
		} catch (err) {
			showToast(`读取失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleRollback(chkId: string) {
		try {
			const res = await api.rollbackCheckpoint(chkId);
			if (activeWsId) {
				const f = await api.readWorkspaceFile(activeWsId, res.filePath);
				setSelectedFile(f.path, f.content);
			}
			showToast(`已回滚文件：${res.filePath}`);
		} catch (err) {
			showToast(`回滚失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	const sliderOffset = rightWorkspaceTab === "files" ? "0px" : "calc(100% + 2px)";

	return (
		<>
			<div className="universal-card rw-workspace-card">
				<div className="rw-header">
					<div
						className="rw-title"
						title={activeWorkspace?.root_dir}
						style={{ display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0 }}
					>
						<FolderOpen
							size={14}
							strokeWidth={1.65}
							aria-hidden="true"
							style={{ color: "var(--accent)", flexShrink: 0 }}
						/>
						<span className="truncate" style={{ minWidth: 0 }}>
							{activeWorkspace?.name || "工作区"}
						</span>
					</div>
					<button
						type="button"
						className="btn-xs"
						style={ICON_BTN_STYLE}
						onClick={() => openPreview("editor")}
					>
						<FileCode size={12} strokeWidth={1.65} aria-hidden="true" />
						编辑器
					</button>
				</div>

				<div className="rw-tabs" role="tablist">
					<div
						className="rw-tab-slider"
						style={{ transform: `translateX(${sliderOffset})` }}
						aria-hidden="true"
					/>
					<button
						type="button"
						id="rwTabFiles"
						className={`rw-tab-btn${rightWorkspaceTab === "files" ? " active" : ""}`}
						style={{
							display: "inline-flex",
							alignItems: "center",
							justifyContent: "center",
							gap: "5px",
						}}
						onClick={() => setRightWorkspaceTab("files")}
					>
						<FolderOpen size={12} strokeWidth={1.65} aria-hidden="true" />
						文件 ({files.length})
					</button>
					<button
						type="button"
						id="rwTabCheckpoints"
						className={`rw-tab-btn${rightWorkspaceTab === "checkpoints" ? " active" : ""}`}
						style={{
							display: "inline-flex",
							alignItems: "center",
							justifyContent: "center",
							gap: "5px",
						}}
						onClick={() => setRightWorkspaceTab("checkpoints")}
					>
						<RotateCcw size={12} strokeWidth={1.65} aria-hidden="true" />
						检查点 ({checkpoints.length})
					</button>
				</div>

				<div className="rw-content">
					{rightWorkspaceTab === "files" ? (
						<>
							<div style={{ position: "relative" }}>
								<Search
									size={12}
									strokeWidth={1.65}
									aria-hidden="true"
									style={{
										position: "absolute",
										left: "9px",
										top: "50%",
										transform: "translateY(-50%)",
										color: "var(--text-muted)",
										pointerEvents: "none",
									}}
								/>
								<input
									type="search"
									className="input-control"
									value={fileQuery}
									onChange={(e) => setFileQuery(e.target.value)}
									placeholder="搜索工作区文件..."
									aria-label="搜索工作区文件"
									style={{
										width: "100%",
										height: "28px",
										padding: "0 8px 0 26px",
										fontSize: "11.5px",
									}}
								/>
							</div>

							{workspaceDirPath && (
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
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
										title={`/${workspaceDirPath}`}
									>
										<FolderOpen
											size={12}
											strokeWidth={1.65}
											aria-hidden="true"
											style={{ flexShrink: 0 }}
										/>
										<span className="truncate" style={{ minWidth: 0 }}>
											/{workspaceDirPath}
										</span>
									</span>
									<button
										type="button"
										className="btn-xs"
										style={ICON_BTN_STYLE}
										onClick={() => {
											const parts = workspaceDirPath.split("/").filter(Boolean);
											parts.pop();
											refreshWorkspaceFiles(parts.join("/"));
										}}
									>
										<ArrowUp size={11} strokeWidth={1.65} aria-hidden="true" />
										上级
									</button>
								</div>
							)}

							{files.length === 0 ? (
								<span className="mono-sm">当前目录暂无文件</span>
							) : visibleFiles.length === 0 ? (
								<span className="mono-sm">无匹配文件</span>
							) : (
								visibleFiles.map((item) => (
									<div
										key={item.path}
										style={{
											display: "flex",
											justifyContent: "space-between",
											alignItems: "center",
											gap: "6px",
											padding: "5px 2px",
											borderBottom: "1px solid var(--border)",
										}}
									>
										<span
											className="mono-sm truncate"
											style={{
												display: "inline-flex",
												alignItems: "center",
												gap: "6px",
												flex: 1,
												minWidth: 0,
												color: "var(--text)",
											}}
											title={item.path}
										>
											{item.kind === "dir" ? (
												<Folder
													size={13}
													strokeWidth={1.65}
													aria-hidden="true"
													style={{ color: "var(--accent)", flexShrink: 0 }}
												/>
											) : (
												<FileText
													size={13}
													strokeWidth={1.65}
													aria-hidden="true"
													style={{ color: "var(--text-muted)", flexShrink: 0 }}
												/>
											)}
											<span className="truncate" style={{ minWidth: 0 }}>
												{item.name}
												{item.kind === "dir" ? "/" : ""}
											</span>
										</span>
										{item.kind === "dir" ? (
											<button
												type="button"
												className="btn-xs"
												style={ICON_BTN_STYLE}
												onClick={() => refreshWorkspaceFiles(item.path)}
											>
												<ChevronRight size={11} strokeWidth={1.65} aria-hidden="true" />
												进入
											</button>
										) : (
											<button
												type="button"
												className="btn-xs"
												style={ICON_BTN_STYLE}
												onClick={() => handleOpenFileInEditor(item.path)}
											>
												<Eye size={11} strokeWidth={1.65} aria-hidden="true" />
												预览
											</button>
										)}
									</div>
								))
							)}

							{activeWorkspace?.target_source_dir && (
								<div
									id="rwTargetSourceSection"
									style={{
										marginTop: "8px",
										paddingTop: "8px",
										borderTop: "1px solid var(--border)",
										display: "flex",
										flexDirection: "column",
										gap: "4px",
									}}
								>
									<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
										<span
											className="ui-pill is-ok"
											style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
										>
											<Lock size={10} strokeWidth={1.65} aria-hidden="true" />
											目标源码 · 只读
										</span>
										{targetSourceDirPath && (
											<button
												type="button"
												className="btn-xs"
												style={ICON_BTN_STYLE}
												onClick={() => {
													const parts = targetSourceDirPath.split("/").filter(Boolean);
													parts.pop();
													refreshTargetSourceFiles(parts.join("/"));
												}}
											>
												<ArrowUp size={11} strokeWidth={1.65} aria-hidden="true" />
												返回上级
											</button>
										)}
									</div>
									<div
										className="mono-sm truncate"
										style={{
											display: "inline-flex",
											alignItems: "center",
											gap: "5px",
											minWidth: 0,
											color: "var(--text-muted)",
										}}
										title={`${activeWorkspace.target_source_dir}${targetSourceDirPath ? `\\${targetSourceDirPath}` : ""}`}
									>
										<FolderTree
											size={12}
											strokeWidth={1.65}
											aria-hidden="true"
											style={{ flexShrink: 0 }}
										/>
										<span className="truncate" style={{ minWidth: 0 }}>
											{activeWorkspace.target_source_dir}
											{targetSourceDirPath ? `\\${targetSourceDirPath}` : ""}
										</span>
									</div>
									{targetSourceFiles.length === 0 ? (
										<span className="mono-sm">当前目录为空</span>
									) : visibleTargetSourceFiles.length === 0 ? (
										<span className="mono-sm">无匹配文件</span>
									) : (
										visibleTargetSourceFiles.map((item) => (
											<div
												key={`src-${item.path}`}
												style={{
													display: "flex",
													justifyContent: "space-between",
													alignItems: "center",
													gap: "6px",
													padding: "5px 2px",
													borderBottom: "1px solid var(--border)",
												}}
											>
												<span
													className="mono-sm truncate"
													style={{
														display: "inline-flex",
														alignItems: "center",
														gap: "6px",
														flex: 1,
														minWidth: 0,
														color: "var(--text)",
													}}
													title={item.path}
												>
													{item.kind === "dir" ? (
														<Folder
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
															style={{ color: "var(--text-muted)", flexShrink: 0 }}
														/>
													)}
													<span className="truncate" style={{ minWidth: 0 }}>
														{item.name}
														{item.kind === "dir" ? "/" : ""}
													</span>
												</span>
												{item.kind === "dir" ? (
													<button
														type="button"
														className="btn-xs"
														style={ICON_BTN_STYLE}
														onClick={() => refreshTargetSourceFiles(item.path)}
													>
														<ChevronRight size={11} strokeWidth={1.65} aria-hidden="true" />
														进入
													</button>
												) : (
													<button
														type="button"
														className="btn-xs"
														style={ICON_BTN_STYLE}
														onClick={async () => {
															if (!activeWsId) return;
															try {
																const res = await api.readTargetSourceFile(activeWsId, item.path);
																setSelectedFile(res.path, res.content, true);
																openPreview("editor");
															} catch (err) {
																showToast(`读取失败：${err instanceof Error ? err.message : String(err)}`);
															}
														}}
													>
														<Eye size={11} strokeWidth={1.65} aria-hidden="true" />
														查看
													</button>
												)}
											</div>
										))
									)}
								</div>
							)}
						</>
					) : checkpoints.length === 0 ? (
						<div
							style={{
								display: "flex",
								alignItems: "center",
								gap: "8px",
								padding: "8px 2px",
								color: "var(--text-muted)",
							}}
						>
							<Clock size={14} strokeWidth={1.65} aria-hidden="true" style={{ flexShrink: 0 }} />
							<span className="mono-sm">
								文件写入或修改前会自动保存原子快照。
							</span>
						</div>
					) : (
						checkpoints.slice(0, 20).map((chk) => (
							<div
								key={chk.id}
								style={{
									display: "flex",
									justifyContent: "space-between",
									alignItems: "center",
									gap: "6px",
									padding: "5px 2px",
									borderBottom: "1px solid var(--border)",
								}}
							>
								<div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0, flex: 1 }}>
									<Clock
										size={13}
										strokeWidth={1.65}
										aria-hidden="true"
										style={{ color: "var(--text-muted)", flexShrink: 0 }}
									/>
									<div style={{ minWidth: 0, flex: 1 }}>
										<div
											className="mono-sm truncate"
											style={{ color: "var(--text)" }}
											title={chk.file_path}
										>
											{chk.file_path}
										</div>
										<div className="mono-sm">
											{chk.tool_name} | {chk.size_bytes}B
										</div>
									</div>
								</div>
								<button
									type="button"
									className="btn-xs"
									style={ICON_BTN_STYLE}
									onClick={() => handleRollback(chk.id)}
								>
									<RotateCcw size={11} strokeWidth={1.65} aria-hidden="true" />
									回滚
								</button>
							</div>
						))
					)}
				</div>

				<section className="jian-drawer">
					<button
						type="button"
						id="btnToggleMemoryDrawer"
						className="jian-drawer-toggle"
						aria-expanded={memoryDrawerOpen}
						onClick={() => setMemoryDrawerOpen(!memoryDrawerOpen)}
					>
						<span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
							<Brain size={13} strokeWidth={1.65} aria-hidden="true" />
							持久化记忆 ({memoryItems.length})
						</span>
						<span style={{ display: "inline-flex", alignItems: "center" }} aria-hidden="true">
							{memoryDrawerOpen ? (
								<ChevronDown size={13} strokeWidth={1.65} />
							) : (
								<ChevronRight size={13} strokeWidth={1.65} />
							)}
						</span>
					</button>

					{memoryDrawerOpen && (
						<div className="jian-drawer-body">
							<form
								style={{ display: "flex", flexDirection: "column", gap: "6px" }}
								onSubmit={async (e) => {
									e.preventDefault();
									if (!activeWsId || !memContent.trim()) return;
									const res = await api.addMemory(activeWsId, {
										kind: memKind,
										category: memCategory.trim() || "general",
										content: memContent.trim(),
									});
									setMemoryItems((prev) => [res.item, ...prev]);
									setMemContent("");
									showToast(`已保存${res.item.kind === "pinned" ? "置顶规则" : "发现事实"}记忆`);
								}}
							>
								<div style={{ display: "flex", gap: "6px" }}>
									<select
										id="memoryKindSelect"
										className="select-control"
										style={{ width: "92px", flexShrink: 0 }}
										value={memKind}
										onChange={(e) => setMemKind(e.target.value as "pinned" | "fact")}
									>
										<option value="pinned">置顶规则</option>
										<option value="fact">发现事实</option>
									</select>
									<input
										id="memoryCategoryInput"
										className="input-control"
										value={memCategory}
										onChange={(e) => setMemCategory(e.target.value)}
										placeholder="分类"
									/>
								</div>
								<textarea
									id="memoryContentInput"
									className="code-editor"
									style={{ minHeight: "54px" }}
									placeholder="长期生效规则或目标关键事实..."
									value={memContent}
									onChange={(e) => setMemContent(e.target.value)}
								/>
								<button
									type="submit"
									id="btnAddMemory"
									className="btn-primary"
									style={{
										...ICON_BTN_STYLE,
										justifyContent: "center",
										height: "28px",
										padding: "0 10px",
										fontSize: "11.5px",
									}}
									disabled={!memContent.trim()}
								>
									<Save size={12} strokeWidth={1.65} aria-hidden="true" />
									保存记忆
								</button>
							</form>

							{memoryItems.map((m) => (
								<div
									key={m.id}
									style={{
										border: "1px solid var(--border)",
										borderRadius: "var(--radius-sm)",
										background: "var(--bg-surface)",
										padding: "6px",
										display: "flex",
										flexDirection: "column",
										gap: "4px",
									}}
								>
									<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
										<span className={`ui-pill ${m.kind === "pinned" ? "is-warn" : ""}`}>
											{m.kind === "pinned" ? "置顶" : "事实"} | {m.category}
										</span>
										<button
											type="button"
											className="btn-xs"
											aria-label="删除记忆"
											title="删除记忆"
											onClick={async () => {
												await api.deleteMemory(m.id);
												setMemoryItems((prev) => prev.filter((item) => item.id !== m.id));
											}}
										>
											<X size={12} strokeWidth={1.65} aria-hidden="true" />
										</button>
									</div>
									<div className="mono-sm" style={{ color: "var(--text)" }}>
										{m.content}
									</div>
								</div>
							))}
						</div>
					)}
				</section>
			</div>

			<div className="universal-card rw-fold-card">
				<button
					type="button"
					id="btnToggleWorkflowsCard"
					className="rw-fold-toggle"
					aria-expanded={showWorkflowsBody}
					onClick={() => setWfExpanded((v) => !v)}
				>
					<span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
						<Workflow size={13} strokeWidth={1.65} aria-hidden="true" />
						工作流记录
					</span>
					<span className="ui-pill">{workflows.length}</span>
				</button>
				{showWorkflowsBody && (
					<div className="rw-fold-body">
						{workflows.length === 0 ? (
							<span className="mono-sm">编排记录将显示在此处。</span>
						) : (
							workflows.slice(0, 5).map((wf) => (
								<div key={wf.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
									<span className="mono-sm truncate" style={{ color: "var(--text)", flex: 1, minWidth: 0 }} title={wf.name}>{wf.name}</span>
									<span className={`ui-pill ${wf.status === "completed" ? "is-ok" : wf.status === "running" ? "is-warn" : "is-danger"}`}>
										{wf.status}
									</span>
									{wf.status === "running" && (
										<button
											type="button"
											className="btn-danger"
											style={{ ...ICON_BTN_STYLE, height: "24px", padding: "0 8px", fontSize: "11px" }}
											onClick={async () => {
												await api.abortWorkflow(wf.id);
												if (activeWsId) {
													const r = await api.listWorkflows(activeWsId);
													setWorkflows(() => r.runs);
												}
											}}
										>
											<Square size={10} strokeWidth={1.65} aria-hidden="true" />
											中断
										</button>
									)}
								</div>
							))
						)}
					</div>
				)}
			</div>

			<div className="universal-card rw-fold-card">
				<button
					type="button"
					id="btnToggleSubagentsCard"
					className="rw-fold-toggle"
					aria-expanded={showSubagentsBody}
					onClick={() => setSubExpanded((v) => !v)}
				>
					<span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
						<Users size={13} strokeWidth={1.65} aria-hidden="true" />
						子代理与异步任务
					</span>
					<span className="ui-pill">{subagents.length} / {deferredTasks.length}</span>
				</button>
				{showSubagentsBody && (
					<div className="rw-fold-body">
						{subagents.length === 0 && deferredTasks.length === 0 ? (
							<span className="mono-sm">同步或异步子代理任务将显示在此处。</span>
						) : (
							subagents.slice(0, 5).map((run) => (
								<div key={run.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
									<span className="mono-sm truncate" style={{ color: "var(--text)", flex: 1, minWidth: 0 }}>{run.role}</span>
									<span className={`ui-pill ${run.status === "completed" ? "is-ok" : run.status === "running" ? "is-warn" : "is-danger"}`}>
										{run.status}
									</span>
									{run.status === "running" && (
										<button
											type="button"
											className="btn-danger"
											style={{ ...ICON_BTN_STYLE, height: "24px", padding: "0 8px", fontSize: "11px" }}
											onClick={async () => {
												await api.abortSubagent(run.id);
												if (activeSessionId) {
													const r = await api.listSubagents(activeSessionId);
													setSubagents(() => r.runs);
												}
											}}
										>
											<Square size={10} strokeWidth={1.65} aria-hidden="true" />
											中断
										</button>
									)}
								</div>
							))
						)}
					</div>
				)}
			</div>

			<div className="universal-card" style={{ padding: "8px 12px" }}>
				<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
					<span
						className="mono-sm truncate"
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: "10px",
							flex: 1,
							minWidth: 0,
							color: "var(--text-muted)",
						}}
					>
						<span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
							<WandSparkles size={11} strokeWidth={1.65} aria-hidden="true" />
							技能 {skills.length}
						</span>
						<span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
							<Plug size={11} strokeWidth={1.65} aria-hidden="true" />
							MCP {connectedMcp}/{mcpServers.length}
						</span>
					</span>
					<span
						className={`ui-pill ${activeWorkspace?.approval_mode === "auto" ? "is-warn" : "is-accent"}`}
						style={{ display: "inline-flex", alignItems: "center", gap: "4px", flexShrink: 0 }}
					>
						{activeWorkspace?.approval_mode === "auto" ? (
							<Zap size={10} strokeWidth={1.65} aria-hidden="true" />
						) : (
							<ShieldCheck size={10} strokeWidth={1.65} aria-hidden="true" />
						)}
						{activeWorkspace?.approval_mode === "auto" ? "自动放行" : "受控审批"}
					</span>
				</div>
			</div>
		</>
	);
}
