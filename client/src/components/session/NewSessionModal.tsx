import { useEffect, useState, type FormEvent } from "react";
import { Boxes, Check, FolderKanban } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ExecBackendType } from "../../types";

export function NewSessionModal() {
	const open = useWorkbenchStore((s) => s.newSessionModalOpen);
	const closeModal = useWorkbenchStore((s) => s.closeNewSessionModal);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);

	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const setSessions = useWorkbenchStore((s) => s.setSessions);
	const setToolpacks = useWorkbenchStore((s) => s.setToolpacks);
	const selectSession = useWorkbenchStore((s) => s.selectSession);
	const loadWorkspaceResources = useWorkbenchStore((s) => s.loadWorkspaceResources);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [wsMode, setWsMode] = useState<"existing" | "new-folder">("existing");
	const [pickedWsId, setPickedWsId] = useState<string>("");
	const [newWsName, setNewWsName] = useState("");
	const [newWsRootDir, setNewWsRootDir] = useState("");
	const [newWsExecBackend, setNewWsExecBackend] = useState<ExecBackendType>("host");
	const [selectedPackIds, setSelectedPackIds] = useState<string[]>([]);
	const [sessionTitle, setSessionTitle] = useState("");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!open) return;
		setWsMode("existing");
		setPickedWsId(activeWsId || workspaces[0]?.id || "");
		setSelectedPackIds(toolpacks.filter((p) => p.enabled).map((p) => p.id));
		setSessionTitle("");
		setNewWsName("");
		setNewWsRootDir("");
		setNewWsExecBackend("host");
	}, [open, activeWsId, workspaces, toolpacks]);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				closeModal();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, closeModal]);

	if (!open) return null;

	const pickedWorkspace = workspaces.find((w) => w.id === pickedWsId) || workspaces[0] || null;

	function togglePack(packId: string) {
		setSelectedPackIds((prev) =>
			prev.includes(packId) ? prev.filter((id) => id !== packId) : [...prev, packId],
		);
	}

	async function applySelectedPacks(workspaceId: string) {
		const selectedSet = new Set(selectedPackIds);
		let latestPacks = toolpacks;
		for (const pack of toolpacks) {
			const shouldEnable = selectedSet.has(pack.id);
			if (wsMode === "existing" && workspaceId === activeWsId && pack.enabled === shouldEnable) {
				continue;
			}
			if (wsMode === "new-folder" && !shouldEnable) continue;
			try {
				const r = await api.updateToolpack(workspaceId, pack.id, { enabled: shouldEnable });
				latestPacks = r.toolpacks;
			} catch {
				/* ignore unavailable pack */
			}
		}
		return latestPacks;
	}

	async function handleSubmit(e: FormEvent) {
		e.preventDefault();
		if (wsMode === "new-folder" && !newWsName.trim()) {
			showToast("请输入新工作区名称");
			return;
		}
		setBusy(true);
		try {
			if (wsMode === "new-folder") {
				const wsRes = await api.createWorkspace({
					name: newWsName.trim(),
					root_dir: newWsRootDir.trim() || undefined,
					exec_backend: newWsExecBackend,
					role_profile: "general",
				});
				await applySelectedPacks(wsRes.workspace.id);
				const targetSession = sessionTitle.trim()
					? (await api.renameSession(wsRes.initialSession.id, sessionTitle.trim())).session
					: wsRes.initialSession;

				setWorkspaces((prev) => [...prev, wsRes.workspace]);
				useWorkbenchStore.setState({ activeWsId: wsRes.workspace.id, activeSessionId: targetSession.id });
				await loadWorkspaceResources(wsRes.workspace.id);
				selectSession(targetSession.id);
				closeModal();
				showToast(`已创建战场「${wsRes.workspace.name}」，挂载 ${selectedPackIds.length} 个能力包`);
				return;
			}

			if (!pickedWorkspace) return;
			const updatedPacks = await applySelectedPacks(pickedWorkspace.id);
			const res = await api.createSession(pickedWorkspace.id, {
				title: sessionTitle.trim() || undefined,
				roleProfile: "general",
				enableRecommendedToolpacks: false,
			});

			if (pickedWorkspace.id === activeWsId) {
				setSessions((prev) => [res.session, ...prev]);
				setToolpacks(updatedPacks);
				selectSession(res.session.id);
			} else {
				useWorkbenchStore.setState({ activeWsId: pickedWorkspace.id, activeSessionId: res.session.id });
				await loadWorkspaceResources(pickedWorkspace.id);
				selectSession(res.session.id);
			}
			closeModal();
			showToast(`已在「${pickedWorkspace.name}」启动新会话（已挂载 ${selectedPackIds.length} 个能力包）`);
		} catch (err) {
			showToast(`创建失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusy(false);
		}
	}

	return (
		<div
			className="modal-backdrop"
			id="newSessionModalBackdrop"
			onClick={(e) => {
				if (e.target === e.currentTarget) closeModal();
			}}
		>
			<form
				className="modal-card guide-modal"
				id="newSessionModal"
				role="dialog"
				aria-modal="true"
				aria-label="新建会话与战场装配台"
				onSubmit={handleSubmit}
			>
				<div className="modal-header">
					<div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
						<h3 style={{ margin: 0 }}>新建会话 · 战场与能力栈装配</h3>
						<span className="badge ok">Session 仅存记忆 · 能力包自由叠加</span>
					</div>
					<button type="button" id="btnCloseNewSessionModal" className="btn-xs" onClick={closeModal}>
						取消 (Esc)
					</button>
				</div>

				<div className="guide-modal-body">
					<section style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
						<div className="onboarding-section-title">
							<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
								<FolderKanban size={13} strokeWidth={1.7} aria-hidden="true" />
								1. 归属战场（工作区 = 目标目录 + scope.json 边界 + 沙箱后端）
							</span>
							<div style={{ display: "flex", gap: "6px" }}>
								<button
									type="button"
									id="btnLauncherExistingWs"
									className={`btn-xs${wsMode === "existing" ? " active" : ""}`}
									onClick={() => setWsMode("existing")}
								>
									使用已有工作区
								</button>
								<button
									type="button"
									id="btnLauncherNewFolderWs"
									className={`btn-xs${wsMode === "new-folder" ? " active" : ""}`}
									onClick={() => setWsMode("new-folder")}
								>
									+ 绑定本地文件夹新建
								</button>
							</div>
						</div>

						{wsMode === "existing" ? (
							<div className="inspector-card" style={{ gap: "6px" }}>
								<select
									id="launcherWorkspaceSelect"
									className="select-control"
									value={pickedWorkspace?.id || ""}
									onChange={(e) => setPickedWsId(e.target.value)}
								>
									{workspaces.map((ws) => (
										<option key={ws.id} value={ws.id}>
											{ws.name} ({ws.slug})
										</option>
									))}
								</select>
								{pickedWorkspace && (
									<div className="mono-sm" style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
										<span>目录：{pickedWorkspace.root_dir}</span>
										<span>执行：{pickedWorkspace.exec_backend || "host"}</span>
										<span>源码：{pickedWorkspace.target_source_dir ? "已挂载只读目录" : "未挂载"}</span>
									</div>
								)}
							</div>
						) : (
							<div className="inspector-card" style={{ gap: "8px" }}>
								<div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
									<label className="form-field" style={{ flex: 1, minWidth: "180px" }}>
										<span>新工作区名称</span>
										<input
											id="launcherWsName"
											className="input-control"
											value={newWsName}
											onChange={(e) => setNewWsName(e.target.value)}
											placeholder="例如：Target-Shop-Audit"
										/>
									</label>
									<label className="form-field" style={{ width: "170px" }}>
										<span>执行后端</span>
										<select
											id="launcherWsExecBackend"
											className="select-control"
											value={newWsExecBackend}
											onChange={(e) => setNewWsExecBackend(e.target.value as ExecBackendType)}
										>
											<option value="host">宿主机 (Host)</option>
											<option value="wsl">WSL2 Linux</option>
											<option value="docker">Docker 容器</option>
										</select>
									</label>
								</div>
								<label className="form-field">
									<span>绑定本地文件夹路径（可选，运行元数据自动收敛至 .secdeck/）</span>
									<input
										id="launcherWsRootDir"
										className="input-control"
										value={newWsRootDir}
										onChange={(e) => setNewWsRootDir(e.target.value)}
										placeholder="例如：/path/to/your-project（绝不覆盖目录内原有文件）"
									/>
								</label>
							</div>
						)}
					</section>

					<section style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
						<div className="onboarding-section-title">
							<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
								<Boxes size={13} strokeWidth={1.7} aria-hidden="true" />
								2. 多选叠加垂直能力包（支持跨领域混装，如 Web + 逆向 + Pwn）
							</span>
							<button
								type="button"
								className="btn-xs"
								onClick={() => {
									closeModal();
									openSettings("assistants");
								}}
							>
								管理能力包与 MCP
							</button>
						</div>

						<div className="pack-select-grid">
							{toolpacks.map((pack) => {
								const armed = selectedPackIds.includes(pack.id);
								return (
									<button
										key={pack.id}
										type="button"
										id={`launcherPack-${pack.id}`}
										className="pack-select-card"
										aria-pressed={armed}
										onClick={() => togglePack(pack.id)}
									>
										<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
											<span style={{ fontWeight: 600, fontSize: 12.5 }}>{pack.name}</span>
											<span className={`badge ${armed ? "ok" : ""}`}>
												{armed ? (
													<span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
														<Check size={11} strokeWidth={2.2} aria-hidden="true" />
														已选
													</span>
												) : pack.ready ? (
													"就绪"
												) : (
													"可选"
												)}
											</span>
										</div>
										<span className="settings-row-desc">{pack.description}</span>
									</button>
								);
							})}
						</div>
					</section>

					<section className="inspector-card" style={{ gap: "8px" }}>
						<div className="mono-sm" style={{ color: "var(--text-secondary)" }}>
							主会话统一使用「主控编排」核心（保持系统提示词静态可缓存，直连工具精简至 15 个以内）；需要深挖、只读审计或异构证伪时，主控将按 <code className="mono-sm">explore / worker / verify</code> 正交模式自动派发隔离分支。
						</div>
						<label className="form-field">
							<span>会话标题（可选，留空将根据首条指令自动命名）</span>
							<input
								id="launcherSessionTitle"
								className="input-control"
								value={sessionTitle}
								onChange={(e) => setSessionTitle(e.target.value)}
								placeholder="例如：首轮攻击面测绘与入口分析"
							/>
						</label>
					</section>

					<div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
						<button type="button" className="btn-secondary" onClick={closeModal}>
							取消
						</button>
						<button type="submit" id="btnConfirmNewSession" className="btn-primary" disabled={busy}>
							{busy ? "装配中..." : `启动新会话（已挂 ${selectedPackIds.length} 包）`}
						</button>
					</div>
				</div>
			</form>
		</div>
	);
}
