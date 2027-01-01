import { useEffect, useMemo, useState } from "react";
import { api } from "../../../api";
import type { ProviderModelSaveInput, ProviderSummary } from "../../../types";
export interface ModelDraft {
	_uid?: string; // 仅客户端稳定行 key，不落库（toModelSaveInputs 显式剔除）
	modelId: string;
	displayName?: string;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
	vision?: boolean;
	enabled?: boolean;
}
export interface ProbeTarget { id?: string; baseUrl?: string; api?: string; apiKey?: string; headers?: Record<string, string>; }
interface Candidate { id: string; name: string; contextWindow?: number; maxTokens?: number; reasoning?: boolean; vision?: boolean; }
let modelUidSeq = 0;
export function newModelUid(): string {
	return `mdl-${++modelUidSeq}`;
}
/** 容错补齐缺失 _uid 的草稿行（不修改传入对象；已有 _uid 保持原引用）。 */
export function ensureModelUids(models: ModelDraft[]): Array<ModelDraft & { _uid: string }> {
	return models.map((m) => (m._uid ? (m as ModelDraft & { _uid: string }) : { ...m, _uid: newModelUid() }));
}
interface Props {
	models: ModelDraft[];
	onChange: (models: ModelDraft[]) => void;
	probe: ProbeTarget;
	isPreset?: boolean;
	onReset?: () => void | Promise<void>;
	disabled?: boolean;
	onBusyChange?: (busy: boolean) => void;
}
export function modelsFromProvider(provider: ProviderSummary | undefined): ModelDraft[] {
	if (!provider) return [];
	return provider.models.map((m) => ({
		_uid: newModelUid(),
		modelId: m.id,
		displayName: m.name && m.name !== m.id ? m.name : "",
		contextWindow: m.contextWindow,
		maxTokens: m.maxTokens,
		reasoning: Boolean(m.reasoning),
		vision: Boolean(m.vision),
		enabled: true,
	}));
}
export function toModelSaveInputs(models: ModelDraft[]): ProviderModelSaveInput[] {
	// 显式字段映射：客户端 `_uid` 不会进入保存载荷。
	return models.map((m) => ({
		modelId: m.modelId.trim(),
		displayName: m.displayName?.trim() || undefined,
		contextWindow: m.contextWindow,
		maxTokens: m.maxTokens,
		reasoning: Boolean(m.reasoning),
		vision: Boolean(m.vision),
		enabled: true,
	}));
}
export function validateModelDrafts(models: ModelDraft[]): string | undefined {
	const seen = new Set<string>();
	for (const m of models) {
		const id = m.modelId.trim();
		if (!id) return "模型 ID 不能为空";
		if (seen.has(id)) return `模型 ID 重复：${id}`;
		seen.add(id);
		if (m.contextWindow !== undefined && (!Number.isInteger(m.contextWindow) || m.contextWindow <= 0)) {
			return `上下文窗口必须为正整数（模型 ${id}）`;
		}
		if (m.maxTokens !== undefined && (!Number.isInteger(m.maxTokens) || m.maxTokens <= 0)) {
			return `最大输出 Token 必须为正整数（模型 ${id}）`;
		}
	}
	return undefined;
}
export function ModelListEditor({ models, onChange, probe, isPreset, onReset, disabled, onBusyChange }: Props) {
	const [candidates, setCandidates] = useState<Candidate[] | null>(null);
	const [search, setSearch] = useState("");
	const [selected, setSelected] = useState<Set<string>>(() => new Set());
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		onBusyChange?.(loading);
	}, [loading, onBusyChange]);
	const rows = useMemo(() => ensureModelUids(models), [models]);
	useEffect(() => {
		if (rows.some((r, i) => r !== models[i])) onChange(rows);
	}, [rows, models, onChange]);
	const addedIds = useMemo(() => new Set(rows.map((m) => m.modelId.trim()).filter(Boolean)), [rows]);
	const visible = useMemo(() => {
		const q = search.trim().toLowerCase();
		if (!candidates) return [];
		if (!q) return candidates;
		return candidates.filter((c) => c.id.toLowerCase().includes(q) || c.name.toLowerCase().includes(q));
	}, [candidates, search]);
	const locked = Boolean(disabled || loading);
	function patchAt(index: number, patch: Partial<ModelDraft>) {
		onChange(rows.map((m, i) => (i === index ? { ...m, ...patch } : m)));
	}
	async function handleFetch() {
		if (locked) return;
		setLoading(true);
		setError(null);
		try {
			const res = await api.fetchProviderModels({
				id: probe.id?.trim() || undefined,
				baseUrl: probe.baseUrl?.trim() || undefined,
				api: probe.api,
				apiKey: probe.apiKey?.trim() || undefined,
				headers: probe.headers,
			});
			if (!res.ok) {
				setCandidates(null);
				setError(res.error || "获取可用模型失败，请检查端点与密钥");
				return;
			}
			const list: Candidate[] = (res.models || [])
				.filter((m) => m && typeof m.id === "string" && m.id.trim())
				.map((m) => ({
					id: m.id.trim(),
					name: (m.name || m.id).trim() || m.id,
					contextWindow: m.contextWindow,
					maxTokens: m.maxTokens,
					reasoning: Boolean(m.reasoning),
					vision: Boolean(m.vision),
				}));
			if (list.length === 0) {
				setCandidates(null);
				setError("端点未返回任何可用模型，可继续手动添加");
				return;
			}
			setCandidates(list);
			setSelected(new Set());
			setSearch("");
		} catch (err) {
			setCandidates(null);
			setError(`获取可用模型失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setLoading(false);
		}
	}
	function selectAllVisible() {
		setSelected((prev) => {
			const next = new Set(prev);
			for (const c of visible) if (!addedIds.has(c.id)) next.add(c.id);
			return next;
		});
	}
	function addSelected() {
		if (!candidates) return;
		const next = [...rows];
		for (const c of candidates) {
			if (!selected.has(c.id) || addedIds.has(c.id)) continue;
			next.push({
				_uid: newModelUid(),
				modelId: c.id,
				displayName: c.name && c.name !== c.id ? c.name : "",
				contextWindow: c.contextWindow,
				maxTokens: c.maxTokens,
				reasoning: Boolean(c.reasoning),
				vision: Boolean(c.vision),
				enabled: true,
			});
		}
		onChange(next);
		setCandidates(null);
		setSelected(new Set());
		setSearch("");
		setError(null);
	}
	return (
		<div className="dsh-models-editor" id="dshModelsEditor">
			<div className="dsh-models-head">
				<span className="dsh-models-title">模型列表</span>
				<span className="dsh-models-count">{rows.length} 个模型</span>
			</div>
			{rows.length === 0 ? (
				<div className="dsh-models-empty">尚未添加模型。可点击「获取可用模型」勾选，或手动添加。</div>
			) : (
				<div className="dsh-models-list">
					{rows.map((m, index) => (
						<div className="dsh-model-row" key={m._uid} data-model-id={m.modelId}>
							<div className="dsh-model-grid">
								<label className="dsh-model-field">
									<span>模型 ID</span>
									<input className="input-control dsh-mono" data-model-field="modelId" value={m.modelId} placeholder="例如 deepseek-chat" disabled={locked} onChange={(e) => patchAt(index, { modelId: e.target.value })} />
								</label>
								<label className="dsh-model-field">
									<span>显示名（可选）</span>
									<input className="input-control" value={m.displayName ?? ""} placeholder="默认同模型 ID" disabled={locked} onChange={(e) => patchAt(index, { displayName: e.target.value })} />
								</label>
								<label className="dsh-model-field">
									<span>上下文窗口</span>
									<input type="number" min={1} step={1} className="input-control tabular-nums" value={m.contextWindow ?? ""} placeholder="自动" disabled={locked} onChange={(e) => patchAt(index, { contextWindow: e.target.value === "" ? undefined : Number(e.target.value) })} />
								</label>
								<label className="dsh-model-field">
									<span>最大输出 Token</span>
									<input type="number" min={1} step={1} className="input-control tabular-nums" value={m.maxTokens ?? ""} placeholder="自动" disabled={locked} onChange={(e) => patchAt(index, { maxTokens: e.target.value === "" ? undefined : Number(e.target.value) })} />
								</label>
							</div>
							<div className="dsh-model-foot">
								<span className="dsh-model-inputs">
									<span className="dsh-model-inputs-label">输入类型</span>
									<label className="dsh-check"><input type="checkbox" checked disabled readOnly /><span>文本</span></label>
									<label className="dsh-check"><input type="checkbox" checked={Boolean(m.vision)} disabled={locked} onChange={(e) => patchAt(index, { vision: e.target.checked })} /><span>图片</span></label>
									<label className="dsh-check dsh-model-reasoning"><input type="checkbox" data-model-reasoning={m._uid} checked={Boolean(m.reasoning)} disabled={locked} onChange={(e) => patchAt(index, { reasoning: e.target.checked })} /><span>深度推理 (reasoning)</span></label>
								</span>
								<button type="button" className="btn-xs dsh-model-remove" disabled={locked} onClick={() => onChange(rows.filter((_, i) => i !== index))}>删除</button>
							</div>
						</div>
					))}
				</div>
			)}
			<div className="dsh-models-actions">
				<button type="button" className="btn-xs" disabled={locked} onClick={() => onChange([...rows, { _uid: newModelUid(), modelId: "", displayName: "", vision: false, reasoning: false, enabled: true }])}>+ 手动添加模型</button>
				<button type="button" className="btn-xs dsh-fetch-btn" disabled={locked} onClick={() => void handleFetch()}>{loading ? "获取中…" : "获取可用模型"}</button>
				{isPreset && onReset && (
					<button type="button" className="btn-xs" disabled={locked} onClick={() => void onReset()}>恢复默认模型</button>
				)}
				{error && <span className="dsh-inline-error" role="alert">{error}</span>}
			</div>
			{candidates && (
				<div className="dsh-model-picker" role="region" aria-label="可用模型候选">
					<div className="dsh-picker-top">
						<input type="search" className="input-control dsh-picker-search" placeholder="搜索模型 ID 或名称…" aria-label="搜索可用模型" value={search} onChange={(e) => setSearch(e.target.value)} />
						<button type="button" className="btn-xs" onClick={selectAllVisible}>全选可见</button>
						<button type="button" className="btn-xs" onClick={() => setSelected(new Set())}>取消全选</button>
						<button type="button" className="btn-primary btn-xs" disabled={selected.size === 0} onClick={addSelected}>添加所选 ({selected.size})</button>
					</div>
					<div className="dsh-picker-list">
						{visible.length === 0 ? (
							<div className="dsh-picker-empty">没有匹配的模型</div>
						) : (
							visible.map((c) => {
								const already = addedIds.has(c.id);
								return (
									<label key={c.id} className={`dsh-picker-row${already ? " is-added" : ""}`} title={c.name || c.id}>
										<input
											type="checkbox"
											checked={selected.has(c.id) || already}
											disabled={already}
											onChange={(e) =>
												setSelected((prev) => {
													const next = new Set(prev);
													if (e.target.checked) next.add(c.id);
													else next.delete(c.id);
													return next;
												})
											}
										/>
										<span className="dsh-picker-id">{c.id}</span>
										{already && <span className="dsh-picker-badge">已添加</span>}
									</label>
								);
							})
						)}
					</div>
				</div>
			)}
		</div>
	);
}
