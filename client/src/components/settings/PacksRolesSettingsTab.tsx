import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { RoleSkillMode, ToolpackMcpSuggestion, ToolpackView } from "../../types";

function SectionIcon({ path }: { path: string }) {
	return (
		<span className="settings-section-icon">
			<svg
				width="14"
				height="14"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.7"
				strokeLinecap="round"
				strokeLinejoin="round"
				dangerouslySetInnerHTML={{ __html: path }}
			/>
		</span>
	);
}

export function PacksRolesSettingsTab() {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);
	const roleProfiles = useWorkbenchStore((s) => s.roleProfiles);
	const skills = useWorkbenchStore((s) => s.skills);
	const currentRoleProfile = useWorkbenchStore((s) => s.currentRoleProfile);

	const setToolpacks = useWorkbenchStore((s) => s.setToolpacks);
	const setMcpServers = useWorkbenchStore((s) => s.setMcpServers);
	const setRoleProfiles = useWorkbenchStore((s) => s.setRoleProfiles);
	const refreshToolpacks = useWorkbenchStore((s) => s.refreshToolpacks);
	const refreshRoleProfiles = useWorkbenchStore((s) => s.refreshRoleProfiles);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [packBusyId, setPackBusyId] = useState<string | null>(null);

	const [selectedRoleEditId, setSelectedRoleEditId] = useState("general");
	const [roleSkillMode, setRoleSkillMode] = useState<RoleSkillMode>("curated");
	const [roleCustomSkills, setRoleCustomSkills] = useState<string[]>([]);
	const [rolePromptAddon, setRolePromptAddon] = useState("");
	const [roleSkillSearch, setRoleSkillSearch] = useState("");
	const [roleEditBusy, setRoleEditBusy] = useState(false);

	useEffect(() => {
		if (!activeWsId) return;
		void refreshToolpacks();
		void refreshRoleProfiles(activeWsId);
	}, [activeWsId, refreshToolpacks, refreshRoleProfiles]);

	const activeRoleEdit = useMemo(() => {
		if (roleProfiles.length === 0) return null;
		return roleProfiles.find((r) => r.id === selectedRoleEditId) || roleProfiles[0];
	}, [roleProfiles, selectedRoleEditId]);

	useEffect(() => {
		if (!activeRoleEdit) return;
		setRoleSkillMode(activeRoleEdit.skillMode || "curated");
		setRoleCustomSkills(activeRoleEdit.customSkills || activeRoleEdit.activeSkills || []);
		setRolePromptAddon(activeRoleEdit.promptAddon || "");
	}, [activeRoleEdit?.id, activeRoleEdit?.skillMode, activeRoleEdit?.promptAddon]);

	const activeRoleIndex = activeRoleEdit
		? roleProfiles.findIndex((r) => r.id === activeRoleEdit.id)
		: -1;

	const filteredCustomSkills = useMemo(() => {
		const q = roleSkillSearch.trim().toLowerCase();
		return skills.filter(
			(s) =>
				!q ||
				s.name.toLowerCase().includes(q) ||
				s.description.toLowerCase().includes(q) ||
				(s.sourceLabel || s.source || "").toLowerCase().includes(q),
		);
	}, [skills, roleSkillSearch]);

	const enabledPackCount = toolpacks.filter((p) => p.enabled).length;

	async function handleTogglePack(pack: ToolpackView) {
		if (!activeWsId) return;
		setPackBusyId(pack.id);
		try {
			const res = await api.updateToolpack(activeWsId, pack.id, { enabled: !pack.enabled });
			setToolpacks(res.toolpacks);
			showToast(`${pack.name}：${res.toolpack.enabled ? "已启用" : "已停用"}`);
		} catch (err) {
			showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setPackBusyId(null);
		}
	}

	async function handleBindMcp(pack: ToolpackView, suggestion: ToolpackMcpSuggestion) {
		if (!activeWsId) return;
		setPackBusyId(pack.id);
		try {
			await api.addMcpServer(activeWsId, {
				name: suggestion.name,
				transport: suggestion.transport,
				url: suggestion.url,
				command: suggestion.command,
				args: suggestion.args,
				headers: suggestion.headers,
			});
			const [mcpRes] = await Promise.all([
				api.listMcpServers(activeWsId),
				refreshToolpacks(),
			]);
			setMcpServers(() => mcpRes.servers);
			showToast(`已将 ${suggestion.name} 接入工作区 MCP`);
		} catch (err) {
			showToast(`接入 MCP 失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setPackBusyId(null);
		}
	}

	async function handleSaveRoleProfile() {
		if (!activeRoleEdit) return;
		setRoleEditBusy(true);
		try {
			const res = await api.updateRoleProfile(activeRoleEdit.id, {
				skillMode: roleSkillMode,
				customSkills: roleCustomSkills,
				promptAddon: rolePromptAddon,
				workspaceId: activeWsId || undefined,
			});
			setRoleProfiles(res.profiles);
			showToast(`已保存角色「${activeRoleEdit.name}」装配配置`);
		} catch (err) {
			showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setRoleEditBusy(false);
		}
	}

	return (
		<div id="assistantsSettingsPanel" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
			<section className="settings-section-card" id="toolpacksSection">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon path='<path d="M12 2l9 5-9 5-9-5 9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 17l9 5 9-5"/>' />
						<span>垂直能力包装配</span>
					</div>
					<div className="settings-section-actions">
						<span className="badge ok">
							已启用 {enabledPackCount} / {toolpacks.length}
						</span>
						<button
							type="button"
							id="btnRefreshToolpacks"
							className="btn-xs"
							onClick={() => void refreshToolpacks()}
						>
							重新探测
						</button>
					</div>
				</div>

				<div className="settings-section-desc">
					统一管理内置能力包与外部 G:\pantest\sec-arsenal 能力包（re-binary-pack、pwn-pack、web-pentest-pack、mobile-mini-pack、crypto-ai-pack、codec-pack
					等）。开关按当前工作区持久化，环境探针实时反馈工具链就绪状态。
				</div>

				{toolpacks.length === 0 ? (
					<div className="settings-section-desc">
						暂未发现能力包。请确认工作区已加载，或点击「重新探测」刷新本地能力包注册表。
					</div>
				) : (
					<div className="pack-grid">
						{toolpacks.map((pack) => {
							const isExternal = pack.source === "external";
							const suggestions =
								pack.mcpSuggestions && pack.mcpSuggestions.length > 0
									? pack.mcpSuggestions
									: pack.mcpBindSuggestion
										? [pack.mcpBindSuggestion]
										: [];
							const probeReady = pack.probes.filter((p) => p.available).length;
							const probeTitle = pack.probes
								.map((p) => `${p.label}：${p.detail}（${p.available ? "可用" : "未就绪"}）`)
								.join("\n");
							const busy = packBusyId === pack.id;
							return (
								<article
									key={pack.id}
									id={`toolpackCard-${pack.id}`}
									className={`pack-card${pack.enabled ? " is-enabled" : ""}`}
								>
									<div className="pack-card-head">
										<div
											style={{
												display: "flex",
												gap: "8px",
												minWidth: 0,
												alignItems: "flex-start",
											}}
										>
											<span className="pack-card-icon">
												<svg
													width="15"
													height="15"
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													strokeWidth="1.7"
													strokeLinecap="round"
													strokeLinejoin="round"
													aria-hidden="true"
												>
													<path d="M12 2l9 5-9 5-9-5 9-5z" />
													<path d="M3 12l9 5 9-5" />
													<path d="M3 17l9 5 9-5" />
												</svg>
											</span>
											<div style={{ minWidth: 0 }}>
												<div className="pack-card-title">{pack.name}</div>
												<div className="pack-card-id">{pack.id}</div>
											</div>
										</div>
										<button
											type="button"
											role="switch"
											aria-checked={pack.enabled}
											aria-label={`${pack.enabled ? "停用" : "启用"}能力包 ${pack.name}`}
											id={`btnToggleToolpack-${pack.id}`}
											className="ui-switch ui-switch-sm"
											disabled={busy || !activeWsId}
											onClick={() => void handleTogglePack(pack)}
										/>
									</div>

									<div className="pack-card-meta" style={{ gap: "5px" }}>
										<span className={`badge${isExternal ? " info" : ""}`}>
											{isExternal ? "外部 sec-arsenal" : "内置"}
										</span>
										{pack.roleProfileId && (
											<span className="badge">角色 {pack.roleProfileId}</span>
										)}
									</div>

									<div
										className="pack-card-desc"
										title={pack.description}
										style={{
											display: "-webkit-box",
											WebkitLineClamp: 2,
											WebkitBoxOrient: "vertical",
											overflow: "hidden",
										}}
									>
										{pack.description}
									</div>

									<div
										className="pack-card-meta"
										title={probeTitle || pack.statusText}
									>
										<span className={`status-dot ${pack.ready ? "ok" : "warn"}`} />
										<span style={{ color: pack.ready ? "var(--green)" : "var(--amber)" }}>
											{pack.statusText}
										</span>
										<span>· 探针 {probeReady}/{pack.probes.length}</span>
										{pack.tools.length > 0 && <span>· {pack.tools.length} 工具</span>}
									</div>

									<div className="pack-card-footer">
										<span
											className="mono-sm"
											style={{
												minWidth: 0,
												overflow: "hidden",
												textOverflow: "ellipsis",
												whiteSpace: "nowrap",
											}}
											title={pack.packPath || pack.category}
										>
											{pack.packPath || pack.category}
										</span>
										<div
											style={{
												display: "flex",
												gap: "6px",
												flexWrap: "wrap",
												justifyContent: "flex-start",
											}}
										>
											{suggestions.length === 0 ? (
												<span className="mono-sm">无需 MCP 绑定</span>
											) : (
												suggestions.map((suggestion, idx) => (
													<button
														key={`${suggestion.name}-${idx}`}
														type="button"
														id={
															idx === 0
																? `btnBindToolpackMcp-${pack.id}`
																: `btnBindToolpackMcp-${pack.id}-${idx}`
														}
														className="btn-secondary btn-xs"
														disabled={busy || !activeWsId || suggestion.alreadyBound}
														title={`${suggestion.name} · ${suggestion.transport}`}
														onClick={() => void handleBindMcp(pack, suggestion)}
													>
														{suggestion.alreadyBound
															? `已绑定 ${suggestion.name}`
															: `+ 绑定 ${suggestion.name}`}
													</button>
												))
											)}
										</div>
									</div>
								</article>
							);
						})}
					</div>
				)}
			</section>

			<section className="settings-section-card" id="roleProfilesSection">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon path='<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>' />
						<span>专精角色预设</span>
					</div>
					<div className="settings-section-actions">
						<span className="badge">共 {roleProfiles.length} 个角色</span>
						{currentRoleProfile && (
							<span className="badge ok">当前会话 {currentRoleProfile}</span>
						)}
					</div>
				</div>
				<div className="settings-section-desc">
					主会话与 spawn_subagent 子代理共用同一套角色预设，覆盖 general / web-audit / whitebox /
					miniprogram / mobile-re / binary-re（逆向专家）/ pwn-exploit（利用专家）/ verifier 等 8
					大专精角色。技能装配支持 curated / custom / workspace / none 四种策略，并可为每个角色定制
					Prompt Addon。
				</div>

				{roleProfiles.length === 0 || !activeRoleEdit ? (
					<div className="settings-section-desc">
						尚未加载角色预设。请切换或刷新工作区后重试。
					</div>
				) : (
					<div className="providers-split" id="roleProfilesSplit">
						<div
							className="pv-list"
							style={{ maxHeight: "520px", gap: "4px" }}
						>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									justifyContent: "space-between",
									gap: "8px",
									padding: "2px 6px 6px",
								}}
							>
								<span className="pv-rail-title">角色预设 ({roleProfiles.length})</span>
								<span className="mono-sm">8 大专精方向</span>
							</div>
							<div
								style={{
									display: "flex",
									flexDirection: "column",
									gap: "2px",
									minHeight: 0,
									overflowY: "auto",
									paddingRight: "2px",
								}}
							>
								{roleProfiles.map((rp) => {
									const isActive = activeRoleEdit.id === rp.id;
									return (
										<button
											key={rp.id}
											type="button"
											id={`btnSelectRoleEdit-${rp.id}`}
											className={`pv-item${isActive ? " active" : ""}`}
											title={rp.description}
											onClick={() => setSelectedRoleEditId(rp.id)}
										>
											<span className="pv-item-left">
												<span className="pv-item-name">{rp.name}</span>
											</span>
											<span className="badge">{rp.activeSkillCount ?? 0}</span>
										</button>
									);
								})}
							</div>
						</div>

						<div className="pv-detail">
							<div className="pv-card" id="roleEditorCard">
								<div className="pv-card-head">
									<span className="pv-card-index">
										{String(activeRoleIndex + 1).padStart(2, "0")}
									</span>
									<div style={{ minWidth: 0, flex: 1 }}>
										<div className="pv-card-title">
											{activeRoleEdit.name}{" "}
											<span className="mono-sm">({activeRoleEdit.id})</span>
										</div>
										<div className="pv-card-desc">{activeRoleEdit.description}</div>
									</div>
									<span className="badge ok">
										激活 {activeRoleEdit.activeSkillCount ?? 0} 项技能
									</span>
								</div>

								<div className="pv-card-body">
									<div
										style={{
											display: "flex",
											gap: "6px",
											flexWrap: "wrap",
											alignItems: "center",
										}}
									>
										<span className="badge">模型分层 {activeRoleEdit.defaultTier}</span>
										<span className="badge">
											推荐能力包{" "}
											{activeRoleEdit.recommendedToolpacks.join(", ") || "无"}
										</span>
										<span className="badge">技能 {activeRoleEdit.activeSkillCount ?? 0}</span>
									</div>

									<label className="form-field">
										<span>技能装配策略</span>
										<select
											id="roleSkillModeSelect"
											className="select-control"
											value={roleSkillMode}
											onChange={(e) => setRoleSkillMode(e.target.value as RoleSkillMode)}
										>
											<option value="curated">按助手领域自动精简装配（推荐）</option>
											<option value="custom">自定义勾选专属技能集</option>
											<option value="workspace">跟随当前工作区全部启用技能</option>
											<option value="none">零技能模式（仅保留提示词与工具）</option>
										</select>
									</label>

									<div
										style={{
											display: "flex",
											gap: "4px",
											flexWrap: "wrap",
											alignItems: "center",
										}}
									>
										<span className="mono-sm">本次注入技能：</span>
										{(activeRoleEdit.activeSkills || []).length === 0 ? (
											<span className="mono-sm">无</span>
										) : (
											(activeRoleEdit.activeSkills || []).map((name) => (
												<code key={name} className="badge">
													{name}
												</code>
											))
										)}
									</div>

									{roleSkillMode === "custom" && (
										<div
											style={{
												display: "flex",
												flexDirection: "column",
												gap: "6px",
												borderTop: "1px solid var(--border)",
												paddingTop: "10px",
											}}
										>
											<input
												id="roleCustomSkillSearch"
												className="input-control"
												value={roleSkillSearch}
												onChange={(e) => setRoleSkillSearch(e.target.value)}
												placeholder="筛选技能名称、说明或来源以加入当前角色..."
											/>
											<div className="bundle-skills-list" style={{ maxHeight: "180px" }}>
												{filteredCustomSkills.slice(0, 80).map((s) => {
													const checked = roleCustomSkills.includes(s.name);
													return (
														<label key={s.name} className="bundle-skill-row">
															<input
																type="checkbox"
																checked={checked}
																onChange={(e) => {
																	const on = e.target.checked;
																	setRoleCustomSkills((prev) =>
																		on
																			? checked
																				? prev
																				: [...prev, s.name]
																			: prev.filter((n) => n !== s.name),
																	);
																}}
															/>
															<span className="bundle-skill-meta">
																<strong style={{ fontSize: "12px" }}>{s.name}</strong>
																<div className="mono-sm">
																	{s.description}
																	{s.source || s.sourceLabel
																		? ` · ${s.sourceLabel || s.source}`
																		: ""}
																</div>
															</span>
														</label>
													);
												})}
												{filteredCustomSkills.length === 0 && (
													<span className="mono-sm" style={{ padding: "8px" }}>
														没有匹配的技能
													</span>
												)}
											</div>
											<span className="mono-sm">
												已选择 {roleCustomSkills.length} 项自定义技能
											</span>
										</div>
									)}

									<label className="form-field">
										<span>自定义 Prompt Addon（覆盖默认角色系统提示词）</span>
										<textarea
											id="rolePromptAddonInput"
											className="input-control"
											rows={6}
											value={rolePromptAddon}
											onChange={(e) => setRolePromptAddon(e.target.value)}
										/>
									</label>

									<div
										style={{
											display: "flex",
											gap: "10px",
											justifyContent: "space-between",
											alignItems: "center",
											flexWrap: "wrap",
										}}
									>
										<span className="mono-sm">
											保存后即时作用于主会话与后续 spawn_subagent 子代理。
										</span>
										<button
											type="button"
											id="btnSaveRoleProfile"
											className="btn-primary"
											disabled={roleEditBusy}
											onClick={() => void handleSaveRoleProfile()}
										>
											{roleEditBusy ? "保存中..." : "保存角色配置"}
										</button>
									</div>
								</div>
							</div>
						</div>
					</div>
				)}
			</section>
		</div>
	);
}
