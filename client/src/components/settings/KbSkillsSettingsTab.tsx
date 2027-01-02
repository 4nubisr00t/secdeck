import { useMemo, useState, type FormEvent } from "react";
import { Check, FolderCog, FolderOpen, Library, ListChecks, Plus, Trash, X } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { KbPreset, KbSource } from "../../types";
import { SkillBundlesSection } from "./kb/SkillBundlesSection";

export function KbSkillsSettingsTab() {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const kbSources = useWorkbenchStore((s) => s.kbSources);
	const kbPresets = useWorkbenchStore((s) => s.kbPresets);
	const setKbSources = useWorkbenchStore((s) => s.setKbSources);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [kbName, setKbName] = useState("");
	const [kbPath, setKbPath] = useState("");
	const [kbKind, setKbKind] = useState("markdown");
	const [kbBusy, setKbBusy] = useState(false);

	const arsenalKb = useMemo(
		() => kbSources.find((s) => s.id === "kb_sec_arsenal" || s.kind === "arsenal" || s.name === "SEC Arsenal KB") || null,
		[kbSources],
	);
	const mountedKbSources = useMemo(() => kbSources.filter((s) => s.id !== arsenalKb?.id), [kbSources, arsenalKb?.id]);
	const enabledKbCount = kbSources.filter((k) => k.enabled === 1).length;

	async function handleMountPreset(preset: KbPreset) {
		if (!activeWsId) return;
		try {
			const res = await api.mountKbSource(activeWsId, { name: preset.name, rootPath: preset.rootPath, kind: preset.kind, enabled: true });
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
			const res = await api.mountKbSource(activeWsId, { name: kbName.trim(), rootPath: kbPath.trim(), kind: kbKind, enabled: true });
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

	return (
		<>
			<section className="settings-section-card" id="kbSourcesCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<span className="settings-section-icon"><Library size={14} strokeWidth={1.65} aria-hidden="true" /></span>
						<span>知识库源管理</span>
					</div>
					<div className="settings-section-actions">
						<span className={`badge ${enabledKbCount > 0 ? "ok" : ""}`}>已启用 {enabledKbCount} / {kbSources.length}</span>
					</div>
				</div>
				<div className="settings-section-desc">知识库以只读方式挂载供 Agent 检索；SEC Arsenal 会自动作为只读来源参与检索。</div>

				<div className="settings-section-body">
					{arsenalKb ? (
						<div id="secArsenalKbCard" className="kb-row items-center" style={{ borderColor: "var(--border-strong)", background: "var(--accent-soft)" }}>
							<span className="status-dot ok" aria-hidden="true" />
							<div className="kb-row-main">
								<div className="kb-row-head">
									<span className="kb-row-name">SEC Arsenal KB</span>
									<span className="badge ok">自动挂载 · 只读</span>
									<span className="badge">{arsenalKb.file_count} 篇文档</span>
								</div>
								<div className="kb-row-desc">外部安全知识库，自动参与检索与读取，不会覆盖用户挂载。</div>
								<div className="kb-row-path">{arsenalKb.root_path}</div>
							</div>
							<div className="kb-row-actions">
								<span className="kb-row-status ok"><span className="status-dot ok" aria-hidden="true" />已启用只读</span>
							</div>
						</div>
					) : (
						<div className="settings-section-desc">未检测到外部 SEC Arsenal KB；同级存在 sec-arsenal/kb 时将自动只读挂载。</div>
					)}

					<div className="flex flex-col gap-2 border-t border-border pt-2.5">
						<div className="flex items-center justify-between gap-2">
							<span className="settings-section-title text-[12px]">
								<FolderOpen size={13} strokeWidth={1.65} aria-hidden="true" className="text-gold" />本地预设一键挂载
							</span>
							<span className="mono-sm">{kbPresets.length} 个预设</span>
						</div>
						<div className="flex flex-wrap gap-1.5">
							{kbPresets.length === 0 ? (
								<span className="mono-sm">未检测到本地知识库预设</span>
							) : (
								kbPresets.map((preset, idx) => {
									const mounted = kbSources.some((s) => s.root_path.toLowerCase() === preset.rootPath.toLowerCase());
									return (
										<button key={preset.rootPath} type="button" id={`btnMountKbPreset-${idx}`} className="btn-secondary btn-xs max-w-full" title={`${preset.kind} · ${preset.rootPath}`} disabled={!preset.exists || !activeWsId || mounted} onClick={() => void handleMountPreset(preset)}>
											{mounted ? <Check size={11} strokeWidth={1.65} aria-hidden="true" /> : preset.exists ? <Plus size={11} strokeWidth={1.65} aria-hidden="true" /> : <X size={11} strokeWidth={1.65} aria-hidden="true" />}
											<span className="truncate">{mounted ? `${preset.name}（已挂载）` : preset.exists ? `挂载 ${preset.name}` : `${preset.name}（路径不存在）`}</span>
										</button>
									);
								})
							)}
						</div>
					</div>

					<form id="kbMountForm" onSubmit={handleMountKb} className="flex flex-col gap-2 border-t border-border pt-2.5">
						<div className="settings-section-title text-[12px]">
							<FolderCog size={13} strokeWidth={1.65} aria-hidden="true" className="text-gold" />挂载自定义知识库目录（只读）
						</div>
						<div className="flex flex-wrap gap-2">
							<input id="kbNameInput" className="input-control min-w-[160px] flex-1" value={kbName} onChange={(e) => setKbName(e.target.value)} placeholder="显示名称" />
							<select id="kbKindSelect" className="select-control w-[130px]" value={kbKind} onChange={(e) => setKbKind(e.target.value)}>
								<option value="markdown">markdown</option>
								<option value="ctf">ctf</option>
								<option value="pwn">pwn</option>
							</select>
						</div>
						<div className="flex flex-wrap gap-2">
							<input id="kbPathInput" className="input-control min-w-[220px] flex-1" value={kbPath} onChange={(e) => setKbPath(e.target.value)} placeholder="本地目录（如 /path/to/security-kb）" />
							<button type="submit" id="btnMountKb" className="btn-primary" disabled={kbBusy || !activeWsId || !kbName.trim() || !kbPath.trim()}>
								<Plus size={13} strokeWidth={1.65} aria-hidden="true" />{kbBusy ? "挂载中..." : "挂载"}
							</button>
						</div>
					</form>

					<div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
						<div className="flex items-center justify-between gap-2">
							<span className="settings-section-title text-[12px]">
								<ListChecks size={13} strokeWidth={1.65} aria-hidden="true" className="text-gold" />已挂载来源 ({mountedKbSources.length})
							</span>
							<span className="mono-sm">共 {kbSources.reduce((n, k) => n + k.file_count, 0)} 篇文档</span>
						</div>
						{mountedKbSources.length === 0 ? (
							<span className="mono-sm">暂无其他手动或预设挂载的知识库来源</span>
						) : (
							mountedKbSources.map((kb) => (
								<div key={kb.id} id={`kbRow-${kb.id}`} className="kb-row items-center">
									<span className={`status-dot${kb.enabled === 1 ? " ok" : ""}`} aria-hidden="true" />
									<div className="kb-row-main">
										<div className="kb-row-head">
											<span className="kb-row-name">{kb.name}</span>
											<span className="badge">{kb.kind}</span>
											<span className={`badge ${kb.enabled === 1 ? "ok" : ""}`}>{kb.enabled === 1 ? "已启用" : "已停用"} · {kb.file_count} 篇文档</span>
										</div>
										<div className="kb-row-path">{kb.root_path}</div>
									</div>
									<div className="kb-row-actions">
										<button type="button" role="switch" aria-checked={kb.enabled === 1} aria-label={`${kb.enabled === 1 ? "停用" : "启用"}知识库 ${kb.name}`} id={`btnToggleKb-${kb.id}`} className="ui-switch ui-switch-sm" onClick={() => void handleToggleKb(kb)} />
										<button type="button" className="btn-xs text-carmine" onClick={() => void handleDeleteKb(kb)}>
											<Trash size={12} strokeWidth={1.65} aria-hidden="true" />卸载
										</button>
									</div>
								</div>
							))
						)}
					</div>
				</div>
			</section>

			<SkillBundlesSection />
		</>
	);
}
