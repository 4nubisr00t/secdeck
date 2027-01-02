import { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, RefreshCw, Search, Trash, WandSparkles, X } from "lucide-react";
import { api } from "../../../api";
import { useWorkbenchStore } from "../../../stores/useWorkbenchStore";
import type { SkillBundle } from "../../../types";

export function SkillBundlesSection() {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const skills = useWorkbenchStore((s) => s.skills);
	const skillBundles = useWorkbenchStore((s) => s.skillBundles);
	const skillSources = useWorkbenchStore((s) => s.skillSources);
	const setSkillBundlePayload = useWorkbenchStore((s) => s.setSkillBundlePayload);
	const refreshSkills = useWorkbenchStore((s) => s.refreshSkills);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [skillQuery, setSkillQuery] = useState("");
	const [expandedBundles, setExpandedBundles] = useState<Record<string, boolean>>({ "sec-arsenal": true });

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

	return (
		<section className="settings-section-card" id="kbSkillsCard">
			<div className="settings-section-head">
				<div className="settings-section-title">
					<span className="settings-section-icon"><WandSparkles size={14} strokeWidth={1.65} aria-hidden="true" /></span>
					<span>工作区技能源与技能开关</span>
				</div>
				<div className="settings-section-actions">
					<span className={`badge ${enabledSkillsCount > 0 ? "ok" : ""}`}>已启用 {enabledSkillsCount} / {skills.length}</span>
					<button type="button" id="btnRefreshSkills" className="btn-xs" onClick={async () => { try { await refreshSkills(); showToast("技能列表已刷新"); } catch (err) { showToast(`刷新技能失败：${err instanceof Error ? err.message : String(err)}`); } }}>
						<RefreshCw size={12} strokeWidth={1.65} aria-hidden="true" />刷新技能
					</button>
				</div>
			</div>
			<div className="settings-section-desc">按能力包分组管理技能来源，支持搜索与单项 / 整包启停；SEC Arsenal 技能源自动索引。</div>

			<div className="flex flex-wrap items-center gap-2">
				<div className="relative min-w-[200px] flex-1">
					<Search size={13} strokeWidth={1.65} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-muted" />
					<input id="kbSkillsSearchInput" type="search" className="input-control w-full pl-7" value={skillQuery} onChange={(e) => setSkillQuery(e.target.value)} placeholder="搜索技能名称、说明、来源或分组包..." />
				</div>
				<span className="mono-sm">显示 {filteredSkills.length} / {skills.length} 项</span>
			</div>

			{skillBundles.length === 0 ? (
				<div className="settings-section-desc">当前工作区尚未索引到技能包，可点击「刷新技能」重新扫描本地技能源。</div>
			) : (
				<div className="flex flex-col gap-2">
					{skillBundles.map((bundle) => {
						const items = skillsByBundle.get(bundle.id) || [];
						if (skillQuery.trim() && items.length === 0) return null;
						const isExpanded = Boolean(skillQuery.trim()) || Boolean(expandedBundles[bundle.id]);
						const allEnabled = bundle.totalCount > 0 && bundle.enabledCount === bundle.totalCount;
						const bundleSource = skillSources.find((src) => src.bundle_id === bundle.id);
						const removableSource = skillSources.find((src) => src.bundle_id === bundle.id && src.is_builtin === 0);
						return (
							<div key={bundle.id} id={`skillBundle-${bundle.id}`} className="bundle-card">
								<div className="bundle-header">
									<button type="button" className="bundle-expand-btn" aria-expanded={isExpanded} onClick={() => setExpandedBundles((prev) => ({ ...prev, [bundle.id]: !prev[bundle.id] }))}>
										<span className="bundle-chevron" aria-hidden="true">
											{isExpanded ? <ChevronDown size={12} strokeWidth={1.65} /> : <ChevronRight size={12} strokeWidth={1.65} />}
										</span>
										<span className="bundle-title">{bundle.name}</span>
										<span className={`badge ${bundle.enabledCount > 0 ? "ok" : ""}`}>{bundle.enabledCount}/{bundle.totalCount}</span>
										<span className={`badge${bundle.id === "sec-arsenal" ? " info" : ""}`}>
											{bundle.id === "sec-arsenal" ? "外部 sec-arsenal" : bundle.isBuiltin ? "内置" : "自定义"}
										</span>
									</button>
									<div className="flex flex-wrap items-center gap-1">
										<button type="button" id={`btnBundleToggle-${bundle.id}`} className={`btn-xs toggle-pill${bundle.enabledCount > 0 ? " on" : ""}`} disabled={!activeWsId} onClick={() => void handleToggleBundle(bundle, !allEnabled)}>
											{allEnabled ? <X size={11} strokeWidth={1.65} aria-hidden="true" /> : <Check size={11} strokeWidth={1.65} aria-hidden="true" />}
											{allEnabled ? "全关闭" : bundle.enabledCount > 0 ? "全启用" : "启用"}
										</button>
										{removableSource && (
											<button type="button" className="btn-xs text-carmine" title="移除此自定义导入的技能来源" onClick={() => void handleDeleteSkillSource(removableSource.id)}>
												<Trash size={11} strokeWidth={1.65} aria-hidden="true" />删除来源
											</button>
										)}
									</div>
								</div>
								{bundleSource && (
									<div className="mono-sm truncate px-2.5 pb-2" title={bundleSource.root_path}>
										{bundleSource.root_path} · {bundleSource.mode === "copy" ? "复制导入" : "引用原路径"}
									</div>
								)}
								{isExpanded && (
									<div className="bundle-skills-list">
										{items.length === 0 ? (
											<span className="mono-sm p-2">没有匹配的技能</span>
										) : (
											items.slice(0, 160).map((skill) => (
												<label key={skill.filePath} className="bundle-skill-row">
													<input type="checkbox" data-skill-toggle={skill.name} checked={skill.enabled !== false} onChange={(e) => void handleToggleSkill(skill.name, e.target.checked)} />
													<span className="bundle-skill-meta">
														<span className="flex justify-between gap-1.5">
															<strong className="text-[12px]">{skill.name}</strong>
															<span className="mono-sm">{skill.source || skill.sourceLabel || bundle.name}</span>
														</span>
														{skill.description && <span className="mono-sm block opacity-80">{skill.description.slice(0, 160)}</span>}
													</span>
												</label>
											))
										)}
									</div>
								)}
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}
