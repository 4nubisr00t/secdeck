import { useMemo, useState, type CSSProperties, type FormEvent } from "react";
import {
	Check,
	ChevronDown,
	ChevronRight,
	FolderCog,
	FolderOpen,
	Library,
	ListChecks,
	Plus,
	RefreshCw,
	Search,
	Trash,
	WandSparkles,
	X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { KbPreset, KbSource, SkillBundle } from "../../types";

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

const SUBTITLE_STYLE: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	gap: "6px",
	fontSize: "12px",
};

export function KbSkillsSettingsTab() {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const kbSources = useWorkbenchStore((s) => s.kbSources);
	const kbPresets = useWorkbenchStore((s) => s.kbPresets);
	const skills = useWorkbenchStore((s) => s.skills);
	const skillBundles = useWorkbenchStore((s) => s.skillBundles);
	const skillSources = useWorkbenchStore((s) => s.skillSources);

	const setKbSources = useWorkbenchStore((s) => s.setKbSources);
	const setSkillBundlePayload = useWorkbenchStore((s) => s.setSkillBundlePayload);
	const refreshSkills = useWorkbenchStore((s) => s.refreshSkills);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [kbName, setKbName] = useState("");
	const [kbPath, setKbPath] = useState("");
	const [kbKind, setKbKind] = useState("markdown");
	const [kbBusy, setKbBusy] = useState(false);
	const [skillQuery, setSkillQuery] = useState("");
	const [expandedBundles, setExpandedBundles] = useState<Record<string, boolean>>({
		"sec-arsenal": true,
	});

	const arsenalKb = useMemo(
		() =>
			kbSources.find(
				(s) => s.id === "kb_sec_arsenal" || s.kind === "arsenal" || s.name === "SEC Arsenal KB",
			) || null,
		[kbSources],
	);
	const mountedKbSources = useMemo(
		() => kbSources.filter((s) => s.id !== arsenalKb?.id),
		[kbSources, arsenalKb?.id],
	);
	const enabledKbCount = kbSources.filter((k) => k.enabled === 1).length;
	const enabledSkillsCount = skills.filter((s) => s.enabled !== false).length;

	const filteredSkills = useMemo(() => {
		const q = skillQuery.trim().toLowerCase();
		if (!q) return skills;
		return skills.filter(
			(s) =>
				s.name.toLowerCase().includes(q) ||
				s.description.toLowerCase().includes(q) ||
				(s.sourceLabel || s.source || "").toLowerCase().includes(q) ||
				(s.bundleId || "").toLowerCase().includes(q),
		);
	}, [skills, skillQuery]);

	const skillsByBundle = useMemo(() => {
		const map = new Map<string, typeof filteredSkills>();
		for (const skill of filteredSkills) {
			const bid = skill.bundleId || "default";
			const arr = map.get(bid) || [];
			arr.push(skill);
			map.set(bid, arr);
		}
		return map;
	}, [filteredSkills]);

	async function handleMountPreset(preset: KbPreset) {
		if (!activeWsId) return;
		try {
			const res = await api.mountKbSource(activeWsId, {
				name: preset.name,
				rootPath: preset.rootPath,
				kind: preset.kind,
				enabled: true,
			});
			setKbSources((prev) => [...prev, res.source]);
			showToast(`已挂载知识库：${preset.name}`);
		} catch (err) {
			showToast(`挂载失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleMountKb(e: FormEvent) {
		e.preventDefault();
		if (!activeWsId || !kbName.trim() || !kbPath.trim()) return;
		setKbBusy(true);
		try {
			const res = await api.mountKbSource(activeWsId, {
				name: kbName.trim(),
				rootPath: kbPath.trim(),
				kind: kbKind,
				enabled: true,
			});
			setKbSources((prev) => [...prev, res.source]);
			setKbName("");
			setKbPath("");
			showToast(`已挂载知识库：${res.source.name}`);
		} catch (err) {
			showToast(`挂载失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setKbBusy(false);
		}
	}

	async function handleToggleKb(kb: KbSource) {
		try {
			const res = await api.toggleKbSource(kb.id, kb.enabled !== 1);
			setKbSources((prev) => prev.map((x) => (x.id === kb.id ? res.source : x)));
			showToast(`知识库 ${kb.name}：${res.source.enabled === 1 ? "已启用" : "已停用"}`);
		} catch (err) {
			showToast(`切换知识库失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleDeleteKb(kb: KbSource) {
		try {
			await api.deleteKbSource(kb.id);
			setKbSources((prev) => prev.filter((x) => x.id !== kb.id));
			showToast(`已卸载知识库：${kb.name}`);
		} catch (err) {
			showToast(`卸载失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleToggleBundle(bundle: SkillBundle, enabled: boolean) {
		if (!activeWsId) return;
		try {
			const res = await api.toggleSkillBundle(activeWsId, bundle.id, enabled);
			setSkillBundlePayload(res);
			showToast(`${bundle.name}：${enabled ? "已全部启用" : "已全部停用"}`);
		} catch (err) {
			showToast(`切换技能包失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleToggleSkill(skillName: string, enabled: boolean) {
		if (!activeWsId) return;
		try {
			const res = await api.toggleSkill(activeWsId, skillName, enabled);
			setSkillBundlePayload(res);
		} catch (err) {
			showToast(`切换技能失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleDeleteSkillSource(sourceId: string) {
		try {
			await api.deleteSkillSource(sourceId);
			await refreshSkills();
			showToast("已移除自定义导入的技能来源");
		} catch (err) {
			showToast(`移除技能源失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleRefreshSkills() {
		try {
			await refreshSkills();
			showToast("技能列表已刷新");
		} catch (err) {
			showToast(`刷新技能失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	return (
		<>
			<section className="settings-section-card" id="kbSourcesCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={Library} />
						<span>知识库源管理</span>
					</div>
					<div className="settings-section-actions">
						<span className={`badge ${enabledKbCount > 0 ? "ok" : ""}`}>
							已启用 {enabledKbCount} / {kbSources.length}
						</span>
					</div>
				</div>
				<div className="settings-section-desc">
					知识库以只读方式挂载供 Agent 检索；SEC Arsenal 会自动作为只读来源参与检索。
				</div>

				<div className="settings-section-body">
					{arsenalKb ? (
						<div
							id="secArsenalKbCard"
							className="kb-row"
							style={{
								alignItems: "center",
								borderColor: "rgba(var(--accent-rgb), 0.32)",
								background: "var(--accent-soft)",
							}}
						>
							<span className="status-dot ok" aria-hidden="true" />
							<div className="kb-row-main">
								<div className="kb-row-head">
									<span className="kb-row-name">SEC Arsenal KB</span>
									<span className="badge ok">自动挂载 · 只读</span>
									<span className="badge">{arsenalKb.file_count} 篇文档</span>
								</div>
								<div className="kb-row-desc">
									外部安全知识库，自动参与检索与读取，不会覆盖用户挂载。
								</div>
								<div className="kb-row-path">{arsenalKb.root_path}</div>
							</div>
							<div className="kb-row-actions">
								<span className="kb-row-status ok">
									<span className="status-dot ok" aria-hidden="true" />
									已启用只读
								</span>
							</div>
						</div>
					) : (
						<div className="settings-section-desc">
							未检测到外部 SEC Arsenal KB；同级存在 sec-arsenal/kb 时将自动只读挂载。
						</div>
					)}

					<div
						style={{
							display: "flex",
							flexDirection: "column",
							gap: "8px",
							paddingTop: "10px",
							borderTop: "1px solid var(--border)",
						}}
					>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: "8px",
							}}
						>
							<span className="settings-section-title" style={SUBTITLE_STYLE}>
								<FolderOpen
									size={13}
									strokeWidth={1.65}
									aria-hidden="true"
									style={{ color: "var(--accent)" }}
								/>
								本地预设一键挂载
							</span>
							<span className="mono-sm">{kbPresets.length} 个预设</span>
						</div>
						<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
							{kbPresets.length === 0 ? (
								<span className="mono-sm">未检测到本地知识库预设</span>
							) : (
								kbPresets.map((preset, idx) => {
									const mounted = kbSources.some(
										(s) => s.root_path.toLowerCase() === preset.rootPath.toLowerCase(),
									);
									return (
										<button
											key={preset.rootPath}
											type="button"
											id={`btnMountKbPreset-${idx}`}
											className="btn-secondary btn-xs"
											style={{ ...ICON_BTN_STYLE, maxWidth: "100%" }}
											title={`${preset.kind} · ${preset.rootPath}`}
											disabled={!preset.exists || !activeWsId || mounted}
											onClick={() => void handleMountPreset(preset)}
										>
											{mounted ? (
												<Check size={11} strokeWidth={1.65} aria-hidden="true" />
											) : preset.exists ? (
												<Plus size={11} strokeWidth={1.65} aria-hidden="true" />
											) : (
												<X size={11} strokeWidth={1.65} aria-hidden="true" />
											)}
											<span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
												{mounted
													? `${preset.name}（已挂载）`
													: preset.exists
														? `挂载 ${preset.name}`
														: `${preset.name}（路径不存在）`}
											</span>
										</button>
									);
								})
							)}
						</div>
					</div>

					<form
						id="kbMountForm"
						onSubmit={handleMountKb}
						style={{
							display: "flex",
							flexDirection: "column",
							gap: "8px",
							paddingTop: "10px",
							borderTop: "1px solid var(--border)",
						}}
					>
						<div className="settings-section-title" style={SUBTITLE_STYLE}>
							<FolderCog
								size={13}
								strokeWidth={1.65}
								aria-hidden="true"
								style={{ color: "var(--accent)" }}
							/>
							挂载自定义知识库目录（只读）
						</div>
						<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
							<input
								id="kbNameInput"
								className="input-control"
								style={{ flex: 1, minWidth: "160px" }}
								value={kbName}
								onChange={(e) => setKbName(e.target.value)}
								placeholder="显示名称"
							/>
							<select
								id="kbKindSelect"
								className="select-control"
								style={{ width: "130px" }}
								value={kbKind}
								onChange={(e) => setKbKind(e.target.value)}
							>
								<option value="markdown">markdown</option>
								<option value="ctf">ctf</option>
								<option value="pwn">pwn</option>
							</select>
						</div>
						<div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
							<input
								id="kbPathInput"
								className="input-control"
								style={{ flex: 1, minWidth: "220px" }}
								value={kbPath}
								onChange={(e) => setKbPath(e.target.value)}
								placeholder="本地目录（如 /path/to/security-kb）"
							/>
							<button
								type="submit"
								id="btnMountKb"
								className="btn-primary"
								style={ICON_BTN_STYLE}
								disabled={
									kbBusy || !activeWsId || !kbName.trim() || !kbPath.trim()
								}
							>
								<Plus size={13} strokeWidth={1.65} aria-hidden="true" />
								{kbBusy ? "挂载中..." : "挂载"}
							</button>
						</div>
					</form>

					<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: "8px",
								paddingTop: "10px",
								borderTop: "1px solid var(--border)",
							}}
						>
							<span className="settings-section-title" style={SUBTITLE_STYLE}>
								<ListChecks
									size={13}
									strokeWidth={1.65}
									aria-hidden="true"
									style={{ color: "var(--accent)" }}
								/>
								已挂载来源 ({mountedKbSources.length})
							</span>
							<span className="mono-sm">共 {kbSources.reduce((n, k) => n + k.file_count, 0)} 篇文档</span>
						</div>
						{mountedKbSources.length === 0 ? (
							<span className="mono-sm">暂无其他手动或预设挂载的知识库来源</span>
						) : (
							mountedKbSources.map((kb) => (
								<div
									key={kb.id}
									id={`kbRow-${kb.id}`}
									className="kb-row"
									style={{ alignItems: "center" }}
								>
									<span
										className={`status-dot${kb.enabled === 1 ? " ok" : ""}`}
										aria-hidden="true"
									/>
									<div className="kb-row-main">
										<div className="kb-row-head">
											<span className="kb-row-name">{kb.name}</span>
											<span className="badge">{kb.kind}</span>
											<span className={`badge ${kb.enabled === 1 ? "ok" : ""}`}>
												{kb.enabled === 1 ? "已启用" : "已停用"} · {kb.file_count} 篇文档
											</span>
										</div>
										<div className="kb-row-path">{kb.root_path}</div>
									</div>
									<div className="kb-row-actions">
										<button
											type="button"
											role="switch"
											aria-checked={kb.enabled === 1}
											aria-label={`${kb.enabled === 1 ? "停用" : "启用"}知识库 ${kb.name}`}
											id={`btnToggleKb-${kb.id}`}
											className="ui-switch ui-switch-sm"
											onClick={() => void handleToggleKb(kb)}
										/>
										<button
											type="button"
											className="btn-xs"
											style={{ ...ICON_BTN_STYLE, color: "var(--danger)" }}
											onClick={() => void handleDeleteKb(kb)}
										>
											<Trash size={12} strokeWidth={1.65} aria-hidden="true" />
											卸载
										</button>
									</div>
								</div>
							))
						)}
					</div>
				</div>
			</section>

			<section className="settings-section-card" id="kbSkillsCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={WandSparkles} />
						<span>工作区技能源与技能开关</span>
					</div>
					<div className="settings-section-actions">
						<span className={`badge ${enabledSkillsCount > 0 ? "ok" : ""}`}>
							已启用 {enabledSkillsCount} / {skills.length}
						</span>
						<button
							type="button"
							id="btnRefreshSkills"
							className="btn-xs"
							style={ICON_BTN_STYLE}
							onClick={() => void handleRefreshSkills()}
						>
							<RefreshCw size={12} strokeWidth={1.65} aria-hidden="true" />
							刷新技能
						</button>
					</div>
				</div>
				<div className="settings-section-desc">
					按能力包分组管理技能来源，支持搜索与单项 / 整包启停；SEC Arsenal 技能源自动索引。
				</div>

				<div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
					<div style={{ position: "relative", flex: 1, minWidth: "200px" }}>
						<Search
							size={13}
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
							id="kbSkillsSearchInput"
							type="search"
							className="input-control"
							style={{ width: "100%", paddingLeft: "27px" }}
							value={skillQuery}
							onChange={(e) => setSkillQuery(e.target.value)}
							placeholder="搜索技能名称、说明、来源或分组包..."
						/>
					</div>
					<span className="mono-sm">
						显示 {filteredSkills.length} / {skills.length} 项
					</span>
				</div>

				{skillBundles.length === 0 ? (
					<div className="settings-section-desc">
						当前工作区尚未索引到技能包，可点击「刷新技能」重新扫描本地技能源。
					</div>
				) : (
					<div
						style={{
							display: "flex",
							flexDirection: "column",
							gap: "8px",
						}}
					>
						{skillBundles.map((bundle) => {
							const items = skillsByBundle.get(bundle.id) || [];
							if (skillQuery.trim() && items.length === 0) return null;
							const isExpanded =
								Boolean(skillQuery.trim()) || Boolean(expandedBundles[bundle.id]);
							const allEnabled =
								bundle.totalCount > 0 && bundle.enabledCount === bundle.totalCount;
							const bundleSource = skillSources.find((src) => src.bundle_id === bundle.id);
							const removableSource = skillSources.find(
								(src) => src.bundle_id === bundle.id && src.is_builtin === 0,
							);
							return (
								<div
									key={bundle.id}
									id={`skillBundle-${bundle.id}`}
									className="bundle-card"
								>
									<div className="bundle-header">
										<button
											type="button"
											className="bundle-expand-btn"
											aria-expanded={isExpanded}
											onClick={() =>
												setExpandedBundles((prev) => ({
													...prev,
													[bundle.id]: !prev[bundle.id],
												}))
											}
										>
											<span className="bundle-chevron" aria-hidden="true">
												{isExpanded ? (
													<ChevronDown size={12} strokeWidth={1.65} />
												) : (
													<ChevronRight size={12} strokeWidth={1.65} />
												)}
											</span>
											<span className="bundle-title">{bundle.name}</span>
											<span className={`badge ${bundle.enabledCount > 0 ? "ok" : ""}`}>
												{bundle.enabledCount}/{bundle.totalCount}
											</span>
											<span
												className={`badge${
													bundle.id === "sec-arsenal" ? " info" : ""
												}`}
											>
												{bundle.id === "sec-arsenal"
													? "外部 sec-arsenal"
													: bundle.isBuiltin
														? "内置"
														: "自定义"}
											</span>
										</button>
										<div
											style={{
												display: "flex",
												gap: "4px",
												alignItems: "center",
												flexWrap: "wrap",
											}}
										>
											<button
												type="button"
												id={`btnBundleToggle-${bundle.id}`}
												className={`btn-xs toggle-pill${
													bundle.enabledCount > 0 ? " on" : ""
												}`}
												style={ICON_BTN_STYLE}
												disabled={!activeWsId}
												onClick={() =>
													void handleToggleBundle(bundle, !allEnabled)
												}
											>
												{allEnabled ? (
													<X size={11} strokeWidth={1.65} aria-hidden="true" />
												) : (
													<Check size={11} strokeWidth={1.65} aria-hidden="true" />
												)}
												{allEnabled
													? "全关闭"
													: bundle.enabledCount > 0
														? "全启用"
														: "启用"}
											</button>
											{removableSource && (
												<button
													type="button"
													className="btn-xs"
													style={{ ...ICON_BTN_STYLE, color: "var(--danger)" }}
													title="移除此自定义导入的技能来源"
													onClick={() =>
														void handleDeleteSkillSource(removableSource.id)
													}
												>
													<Trash size={11} strokeWidth={1.65} aria-hidden="true" />
													删除来源
												</button>
											)}
										</div>
									</div>
									{bundleSource && (
										<div
											className="mono-sm"
											title={bundleSource.root_path}
											style={{
												padding: "0 10px 8px",
												overflow: "hidden",
												textOverflow: "ellipsis",
												whiteSpace: "nowrap",
											}}
										>
											{bundleSource.root_path} ·{" "}
											{bundleSource.mode === "copy" ? "复制导入" : "引用原路径"}
										</div>
									)}
									{isExpanded && (
										<div className="bundle-skills-list">
											{items.length === 0 ? (
												<span className="mono-sm" style={{ padding: "8px" }}>
													没有匹配的技能
												</span>
											) : (
												items.slice(0, 160).map((skill) => {
													const isEnabled = skill.enabled !== false;
													return (
														<label
															key={skill.filePath}
															className="bundle-skill-row"
														>
															<input
																type="checkbox"
																data-skill-toggle={skill.name}
																checked={isEnabled}
																onChange={(e) =>
																	void handleToggleSkill(
																		skill.name,
																		e.target.checked,
																	)
																}
															/>
															<span className="bundle-skill-meta">
																<span
																	style={{
																		display: "flex",
																		justifyContent: "space-between",
																		gap: "6px",
																	}}
																>
																	<strong style={{ fontSize: "12px" }}>
																		{skill.name}
																	</strong>
																	<span className="mono-sm">
																		{skill.source ||
																			skill.sourceLabel ||
																			bundle.name}
																	</span>
																</span>
																{skill.description && (
																	<span
																		className="mono-sm"
																		style={{
																			color: "var(--text-light)",
																			display: "block",
																		}}
																	>
																		{skill.description.slice(0, 160)}
																	</span>
																)}
															</span>
														</label>
													);
												})
											)}
										</div>
									)}
								</div>
							);
						})}
					</div>
				)}
			</section>
		</>
	);
}
