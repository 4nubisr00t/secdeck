import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
	Boxes,
	Check,
	CircleExclamationPoint,
	FolderTree,
	LoaderCircle,
	Plug,
	PlugZap,
	Plus,
	RefreshCw,
	Save,
	UserRound,
	Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { RoleSkillMode, ToolpackMcpSuggestion, ToolpackView } from "../../types";

function SectionIcon({ icon: Icon }: { icon: LucideIcon }) {
	return (
		<span className="settings-section-icon">
			<Icon size={14} strokeWidth={1.65} aria-hidden="true" />
		</span>
	);
}

const ICON_BTN_STYLE: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	gap: "5px",
};

export function PacksRolesSettingsTab({
	onDirtyChange,
}: {
	onDirtyChange?: (dirty: boolean) => void;
}) {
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

	const [subTab, setSubTab] = useState<"packs" | "roles">("packs");
	const [packBusyId, setPackBusyId] = useState<string | null>(null);
	const [bindingId, setBindingId] = useState<string | null>(null);
	const [packPendingMcp, setPackPendingMcp] = useState<Record<string, string[]>>({});

	const [selectedRoleEditId, setSelectedRoleEditId] = useState("general");
	const [roleSkillMode, setRoleSkillMode] = useState<RoleSkillMode>("curated");
	const [roleCustomSkills, setRoleCustomSkills] = useState<string[]>([]);
	const [rolePromptAddon, setRolePromptAddon] = useState("");
	const [roleSkillSearch, setRoleSkillSearch] = useState("");
	const [roleEditBusy, setRoleEditBusy] = useState(false);
	const [syncedRoleId, setSyncedRoleId] = useState<string | null>(null);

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
		if (!activeRoleEdit) {
			setSyncedRoleId(null);
			return;
		}
		setRoleSkillMode(activeRoleEdit.skillMode || "curated");
		setRoleCustomSkills(activeRoleEdit.customSkills || activeRoleEdit.activeSkills || []);
		setRolePromptAddon(activeRoleEdit.promptAddon || "");
		setSyncedRoleId(activeRoleEdit.id);
	}, [activeRoleEdit?.id, activeRoleEdit?.skillMode, activeRoleEdit?.promptAddon]);

	const roleDraftDirty = useMemo(() => {
		if (!activeRoleEdit || syncedRoleId !== activeRoleEdit.id) return false;
		const baselineMode = activeRoleEdit.skillMode || "curated";
		const baselineCustom = activeRoleEdit.customSkills || activeRoleEdit.activeSkills || [];
		const sameSkills =
			roleCustomSkills.length === baselineCustom.length &&
			[...roleCustomSkills].sort().join("\u0000") ===
				[...baselineCustom].sort().join("\u0000");
		return (
			roleSkillMode !== baselineMode ||
			!sameSkills ||
			rolePromptAddon !== (activeRoleEdit.promptAddon || "")
		);
	}, [activeRoleEdit, syncedRoleId, roleSkillMode, roleCustomSkills, rolePromptAddon]);

	useEffect(() => {
		onDirtyChange?.(roleDraftDirty);
	}, [roleDraftDirty, onDirtyChange]);

	useEffect(() => {
		return () => {
			onDirtyChange?.(false);
		};
	}, [onDirtyChange]);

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

	/** 一键绑定该能力包的推荐 MCP（幂等：已存在时后端返回 created=false）。 */
	async function handleBindRecommendedMcp(pack: ToolpackView) {
		if (!activeWsId) return;
		setBindingId(pack.id);
		try {
			const res = await api.bindToolpackMcp(pack.id, { workspaceId: activeWsId });
			setToolpacks(res.toolpacks);
			setMcpServers(() => res.servers);
			setPackPendingMcp((prev) => ({ ...prev, [pack.id]: res.binding.pending }));
			const createdSuffix = res.binding.created ? "" : "（已存在）";
			const pendingSuffix =
				res.binding.pending.length > 0
					? `；待补 ${res.binding.pending.length} 项：${res.binding.pending.join("；")}`
					: "";
			showToast(`已绑定 ${res.binding.name}${createdSuffix}${pendingSuffix}`);
		} catch (err) {
			showToast(`一键绑定 MCP 失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBindingId(null);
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
			<div
				className="packs-roles-subtabs"
				role="tablist"
				aria-label="能力包与角色预设视图"
			>
				<button
					type="button"
					role="tab"
					id="subtabToolpacks"
					aria-selected={subTab === "packs"}
					className={`packs-roles-subtab${subTab === "packs" ? " active" : ""}`}
					onClick={() => setSubTab("packs")}
				>
					<Boxes size={13} strokeWidth={1.65} aria-hidden="true" />
					<span>可叠加能力包 ({toolpacks.length})</span>
				</button>
				<button
					type="button"
					role="tab"
					id="subtabRoleProfiles"
					aria-selected={subTab === "roles"}
					className={`packs-roles-subtab${subTab === "roles" ? " active" : ""}`}
					onClick={() => setSubTab("roles")}
				>
					<Users size={13} strokeWidth={1.65} aria-hidden="true" />
					<span>正交执行原型 ({roleProfiles.length})</span>
				</button>
			</div>

			{subTab === "packs" && (
				<section className="settings-section-card" id="toolpacksSection">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={Boxes} />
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
							style={ICON_BTN_STYLE}
							onClick={() => void refreshToolpacks()}
						>
							<RefreshCw size={12} strokeWidth={1.65} aria-hidden="true" />
							重新探测
						</button>
					</div>
				</div>

				<div className="settings-section-desc">
					统一管理内置与外部 sec-arsenal 能力包；开关按工作区保存，探针实时反馈工具链就绪状态。
				</div>

				<div
					className="packs-roles-summary"
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						gap: "8px",
						flexWrap: "wrap",
					}}
				>
					<span className="mono-sm">
						能力包 {toolpacks.length} 个 · 已启用 {enabledPackCount} 个
					</span>
					<button
						type="button"
						id="btnJumpToRoles"
						className="btn-xs"
						style={ICON_BTN_STYLE}
						onClick={() => setSubTab("roles")}
					>
						<Users size={12} strokeWidth={1.65} aria-hidden="true" />
						<span>管理 {roleProfiles.length} 个角色预设 →</span>
					</button>
				</div>

				{toolpacks.length === 0 ? (
					<div className="settings-section-desc">
						暂未发现能力包。请确认工作区已加载，或点击「重新探测」刷新本地注册表。
					</div>
				) : (
					<div
						className="pack-grid"
						style={{
							gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 280px), 1fr))",
							gap: "12px",
						}}
					>
						{toolpacks.map((pack) => {
							const isExternal = pack.source === "external";
							const suggestions =
								pack.mcpSuggestions && pack.mcpSuggestions.length > 0
									? pack.mcpSuggestions
									: pack.mcpBindSuggestion
										? [pack.mcpBindSuggestion]
										: [];
							const totalProbes = pack.probes.length;
							const readyProbes = pack.probes.filter((p) => p.available).length;
							const partialReady = totalProbes > 0 && readyProbes < totalProbes;
							const failedProbes = pack.probes.filter((p) => !p.available);
							const probeTitle = partialReady
								? `未就绪探针：${failedProbes
										.map((p) => `${p.label}（${p.detail}）`)
										.join("；")}\n${pack.statusText}`
								: pack.probes
										.map(
											(p) =>
												`${p.label}：${p.detail}（${
													p.available ? "可用" : "未就绪"
												}）`,
										)
										.join("\n") || pack.statusText;
							const statusLabel = partialReady
								? `部分就绪 ${readyProbes}/${totalProbes}`
								: pack.enabled
									? pack.statusText || (isExternal ? "已启用" : "全部就绪")
									: "已停用";
							const statusOk = !partialReady && pack.ready && pack.enabled;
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
												<Boxes size={15} strokeWidth={1.65} aria-hidden="true" />
											</span>
											<div style={{ minWidth: 0, flex: 1 }}>
												<div className="pack-card-title" style={{ wordBreak: "break-word" }}>
													{pack.name}
												</div>
												<div className="pack-card-id" style={{ wordBreak: "break-all" }}>
													{pack.id}
												</div>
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
										<span className={`status-dot ${statusOk ? "ok" : "warn"}`} />
										<span style={{ color: statusOk ? "var(--green)" : "var(--amber)" }}>
											{statusLabel}
										</span>
										{!partialReady && totalProbes > 0 && (
											<span>
												· 探针 {readyProbes}/{totalProbes}
											</span>
										)}
										{pack.tools.length > 0 && <span>· {pack.tools.length} 工具</span>}
									</div>

									<div className="pack-card-footer">
										{suggestions.length > 0 && (
											<>
												<button
													type="button"
													id={`btnBindRecommendedMcp-${pack.id}`}
													className="btn-primary"
													style={{
														display: "inline-flex",
														alignItems: "center",
														justifyContent: "center",
														gap: "5px",
													}}
													disabled={bindingId === pack.id || !activeWsId}
													title="按推荐清单创建该能力包所需的 MCP 服务（幂等）"
													onClick={() => void handleBindRecommendedMcp(pack)}
												>
													{bindingId === pack.id ? (
														<LoaderCircle
															size={12}
															strokeWidth={1.65}
															aria-hidden="true"
															className="mcp-spin"
														/>
													) : (
														<PlugZap
															size={12}
															strokeWidth={1.65}
															aria-hidden="true"
														/>
													)}
													{bindingId === pack.id
														? "绑定中…"
														: "一键绑定推荐 MCP"}
												</button>
												{(packPendingMcp[pack.id] || []).length > 0 && (
													<div
														className="pack-mcp-pending"
														title={(packPendingMcp[pack.id] || []).join("；")}
													>
														<CircleExclamationPoint
															size={11}
															strokeWidth={1.75}
															aria-hidden="true"
															style={{ flexShrink: 0 }}
														/>
														<span className="pack-mcp-pending-text">
															待补 {(packPendingMcp[pack.id] || []).length} 项：
															{(packPendingMcp[pack.id] || []).join("；")}
														</span>
													</div>
												)}
											</>
										)}
										<span
											className="mono-sm"
											style={{
												display: "inline-flex",
												alignItems: "center",
												gap: "5px",
												minWidth: 0,
												color: "var(--text-muted)",
											}}
											title={pack.packPath || pack.category}
										>
											<FolderTree
												size={11}
												strokeWidth={1.65}
												aria-hidden="true"
												style={{ flexShrink: 0 }}
											/>
											<span
												style={{
													minWidth: 0,
													overflow: "hidden",
													textOverflow: "ellipsis",
													whiteSpace: "nowrap",
												}}
											>
												{pack.packPath || pack.category}
											</span>
										</span>
										<div
											style={{
												display: "flex",
												gap: "6px",
												flexWrap: "wrap",
												alignItems: "center",
												justifyContent: "flex-start",
												minWidth: 0,
											}}
										>
											{suggestions.length === 0 ? (
												<span
													className="mono-sm"
													style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
												>
													<Plug size={11} strokeWidth={1.65} aria-hidden="true" />
													无需 MCP 绑定
												</span>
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
														style={{
															display: "inline-flex",
															alignItems: "center",
															gap: "4px",
															maxWidth: "100%",
														}}
														disabled={busy || !activeWsId || suggestion.alreadyBound}
														title={`${suggestion.name} · ${suggestion.transport}`}
														onClick={() => void handleBindMcp(pack, suggestion)}
													>
														{suggestion.alreadyBound ? (
															<Check size={11} strokeWidth={1.65} aria-hidden="true" />
														) : (
															<Plus size={11} strokeWidth={1.65} aria-hidden="true" />
														)}
														{suggestion.alreadyBound
															? `已绑定 ${suggestion.name}`
															: `绑定 ${suggestion.name}`}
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
			)}

			{subTab === "roles" && (
				<section className="settings-section-card" id="roleProfilesSection">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={Users} />
						<span>正交执行原型</span>
					</div>
					<div className="settings-section-actions">
						<span className="badge">共 {roleProfiles.length} 个执行原型</span>
						{currentRoleProfile && (
							<span className="badge ok">当前会话 {currentRoleProfile}</span>
						)}
					</div>
				</div>
				<div className="settings-section-desc">
					采用 4 种正交执行原型（general / explore / worker / verify）解耦执行模式与领域武器库，避免系统提示词膨胀破坏 KV Cache；领域能力请通过「能力包」自由叠加。
				</div>

				{roleProfiles.length === 0 || !activeRoleEdit ? (
					<div className="settings-section-desc">
						尚未加载执行原型。请切换或刷新工作区后重试。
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
								<span className="pv-rail-title">执行原型 ({roleProfiles.length})</span>
								<span className="mono-sm">4 种正交模式</span>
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
											<span
												className="pv-item-left"
												style={{ display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0 }}
											>
												<UserRound
													size={13}
													strokeWidth={1.65}
													aria-hidden="true"
													style={{
														flexShrink: 0,
														color: isActive ? "var(--accent)" : "var(--text-muted)",
													}}
												/>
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
											<Boxes
												size={11}
												strokeWidth={1.65}
												aria-hidden="true"
												style={{ verticalAlign: "-1px", marginRight: "4px" }}
											/>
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
										<span>自定义 Prompt Addon（覆盖默认系统提示词）</span>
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
											保存后即时生效于主会话与新建子代理。
										</span>
										<button
											type="button"
											id="btnSaveRoleProfile"
											className="btn-primary"
											style={ICON_BTN_STYLE}
											disabled={roleEditBusy}
											onClick={() => void handleSaveRoleProfile()}
										>
											<Save size={13} strokeWidth={1.65} aria-hidden="true" />
											{roleEditBusy ? "保存中..." : "保存原型配置"}
										</button>
									</div>
								</div>
							</div>
						</div>
					</div>
				)}
				</section>
			)}
		</div>
	);
}
