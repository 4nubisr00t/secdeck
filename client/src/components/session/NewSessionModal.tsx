import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ExecBackendType } from "../../types";

export function NewSessionModal() {
	const open = useWorkbenchStore((s) => s.newSessionModalOpen);
	const closeModal = useWorkbenchStore((s) => s.closeNewSessionModal);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const roleProfiles = useWorkbenchStore((s) => s.roleProfiles);
	const currentRoleProfile = useWorkbenchStore((s) => s.currentRoleProfile);
	const modelRouting = useWorkbenchStore((s) => s.modelRouting);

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
	const [selectedRoleId, setSelectedRoleId] = useState("general");
	const [enableToolpacks, setEnableToolpacks] = useState(true);
	const [sessionTitle, setSessionTitle] = useState("");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!open) return;
		setWsMode("existing");
		setPickedWsId(activeWsId || workspaces[0]?.id || "");
		setSelectedRoleId(currentRoleProfile || "general");
		setEnableToolpacks(true);
		setSessionTitle("");
		setNewWsName("");
		setNewWsRootDir("");
		setNewWsExecBackend("host");
	}, [open, activeWsId, currentRoleProfile, workspaces]);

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

	const selectedRole =
		roleProfiles.find((r) => r.id === selectedRoleId) || roleProfiles[0] || null;
	const pickedWorkspace =
		workspaces.find((w) => w.id === pickedWsId) || workspaces[0] || null;

	const tierText =
		selectedRole?.defaultTier === "reasoning"
			? modelRouting.reasoningModel
				? `推理模型 (${modelRouting.reasoningModel})`
				: "推理分层 (沿用工作区默认)"
			: selectedRole?.defaultTier === "fast"
				? modelRouting.fastModel
					? `快速模型 (${modelRouting.fastModel})`
					: "快速分层 (沿用工作区默认)"
				: "继承当前会话默认模型";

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
					role_profile: selectedRoleId,
				});
				if (enableToolpacks && selectedRole && selectedRole.recommendedToolpacks.length > 0) {
					for (const packId of selectedRole.recommendedToolpacks) {
						await api.updateToolpack(wsRes.workspace.id, packId, { enabled: true }).catch(() => {});
					}
				}
				const targetSession =
					sessionTitle.trim()
						? (await api.renameSession(wsRes.initialSession.id, sessionTitle.trim())).session
						: wsRes.initialSession;

				setWorkspaces((prev) => [...prev, wsRes.workspace]);
				useWorkbenchStore.setState({ activeWsId: wsRes.workspace.id, activeSessionId: targetSession.id });
				await loadWorkspaceResources(wsRes.workspace.id);
				selectSession(targetSession.id);
				closeModal();
				showToast(`已绑定工作区「${wsRes.workspace.name}」并由「${selectedRole?.name || selectedRoleId}」启动会话`);
				return;
			}

			if (!pickedWorkspace) return;
			const res = await api.createSession(pickedWorkspace.id, {
				title: sessionTitle.trim() || undefined,
				roleProfile: selectedRoleId,
				enableRecommendedToolpacks: enableToolpacks,
			});

			if (pickedWorkspace.id === activeWsId) {
				setSessions((prev) => [res.session, ...prev]);
				if (res.toolpacks) setToolpacks(res.toolpacks);
				selectSession(res.session.id);
			} else {
				useWorkbenchStore.setState({ activeWsId: pickedWorkspace.id, activeSessionId: res.session.id });
				await loadWorkspaceResources(pickedWorkspace.id);
				selectSession(res.session.id);
			}
			closeModal();
			showToast(`已由「${selectedRole?.name || selectedRoleId}」在「${pickedWorkspace.name}」启动会话`);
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
				aria-label="新建会话与开局装配台"
				onSubmit={handleSubmit}
			>
				<div className="modal-header">
					<div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
						<h3 style={{ margin: 0 }}>开局装配台：选工作区与助手</h3>
						<span className="badge">Session 仅存记忆，助手决定能力与技能</span>
					</div>
					<button type="button" id="btnCloseNewSessionModal" className="btn-xs" onClick={closeModal}>
						取消 (Esc)
					</button>
				</div>

				<div className="guide-modal-body">
					<section style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
						<div className="onboarding-section-title">
							<span>1. 归属战场（工作区 = 目标文件夹 + scope.json 边界）</span>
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
									<span>绑定本地文件夹路径（可选，留空则在 data/workspaces 下自动创建；运行文件收敛至 .secdeck/）</span>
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
							<span>2. 指定开场助手（与 spawn_subagent 子代理共享同一套预设）</span>
							<button
								type="button"
								className="btn-xs"
								onClick={() => {
									closeModal();
									openSettings("assistants");
								}}
							>
								自定义助手与技能
							</button>
						</div>

						<div className="guide-grid">
							{roleProfiles.map((rp) => {
								const active = rp.id === selectedRoleId;
								const skillCount = rp.activeSkillCount ?? 0;
								return (
									<button
										key={rp.id}
										type="button"
										id={`launcherRole-${rp.id}`}
										className="mission-card"
										style={
											active
												? {
														borderColor: "var(--accent)",
														background: "var(--accent-light)",
													}
												: undefined
										}
										onClick={() => setSelectedRoleId(rp.id)}
									>
										<div className="mission-card-top">
											<span>{rp.name}</span>
											<span className={`badge ${active ? "ok" : ""}`}>
												{skillCount} 项技能
											</span>
										</div>
										<div className="mission-card-desc">{rp.description}</div>
										<div className="mono-sm" style={{ marginTop: "2px" }}>
											推荐能力包：{rp.recommendedToolpacks.join(", ") || "无"}
										</div>
									</button>
								);
							})}
						</div>
					</section>

					{selectedRole && (
						<section className="inspector-card" style={{ gap: "8px" }}>
							<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
								<span className="mono-sm">
									将装配 <strong>{selectedRole.activeSkillCount ?? 0}</strong> 项专属技能（不再全量灌入全部技能），模型策略：{tierText}
								</span>
								<label className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "5px" }}>
									<input
										id="launcherEnableToolpacks"
										type="checkbox"
										checked={enableToolpacks}
										onChange={(e) => setEnableToolpacks(e.target.checked)}
									/>
									自动开启推荐能力包 ({selectedRole.recommendedToolpacks.join(", ") || "无"})
								</label>
							</div>
							<label className="form-field">
								<span>会话备注标题（可选，留空按首条指令自动命名）</span>
								<input
									id="launcherSessionTitle"
									className="input-control"
									value={sessionTitle}
									onChange={(e) => setSessionTitle(e.target.value)}
									placeholder={`例如：${selectedRole.shortLabel} - 首轮摸底`}
								/>
							</label>
						</section>
					)}

					<div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
						<button type="button" className="btn-secondary" onClick={closeModal}>
							取消
						</button>
						<button type="submit" id="btnConfirmNewSession" className="btn-primary" disabled={busy}>
							{busy ? "装配中..." : "启动新会话"}
						</button>
					</div>
				</div>
			</form>
		</div>
	);
}
