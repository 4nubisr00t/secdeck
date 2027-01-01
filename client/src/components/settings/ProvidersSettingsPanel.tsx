import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import type { ModelInfo, ProviderSummary } from "../../types";
import { AddProviderCard } from "./providers/AddProviderCard";
import { ProviderEditorCard } from "./providers/ProviderEditorCard";

interface Props {
	providers: ProviderSummary[];
	setProvidersAndModels: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	showToast: (msg: string) => void;
	onDirtyChange?: (dirty: boolean) => void;
}

function isConfigured(p: ProviderSummary): boolean {
	return Boolean(p.configured ?? p.isConfigured);
}

function isDeclared(p: ProviderSummary): boolean {
	return Boolean(p.declared ?? p.isCustom);
}

export function ProvidersSettingsPanel({ providers, setProvidersAndModels, showToast, onDirtyChange }: Props) {
	const configured = useMemo(() => {
		const rank = (p: ProviderSummary) => (p.id === "deepseek" ? 0 : isDeclared(p) ? 1 : 2);
		return providers.filter(isConfigured).sort((a, b) => rank(a) - rank(b));
	}, [providers]);

	const [editingId, setEditingId] = useState<string | null>(null);
	const [adding, setAdding] = useState<boolean>(() => configured.length === 0);
	const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
	const [deletingId, setDeletingId] = useState<string | null>(null);
	const [editorDirty, setEditorDirty] = useState(false);
	const [addDirty, setAddDirty] = useState(false);

	useEffect(() => {
		onDirtyChange?.(Boolean(editingId && editorDirty) || (adding && addDirty));
	}, [editingId, editorDirty, adding, addDirty, onDirtyChange]);

	function openEditor(id: string) {
		setAdding(false);
		setAddDirty(false);
		setDeleteConfirmId(null);
		setEditorDirty(false);
		setEditingId(id);
	}

	function closeEditor() {
		setEditingId(null);
		setEditorDirty(false);
	}

	function toggleAdd() {
		if (adding) {
			setAdding(false);
			setAddDirty(false);
			return;
		}
		setEditingId(null);
		setEditorDirty(false);
		setDeleteConfirmId(null);
		setAddDirty(false);
		setAdding(true);
	}

	function handleEditorSaved(nextProviders: ProviderSummary[], nextModels: ModelInfo[]) {
		setProvidersAndModels(nextProviders, nextModels);
		closeEditor();
	}

	function handleAddCreated(nextProviders: ProviderSummary[], nextModels: ModelInfo[]) {
		setProvidersAndModels(nextProviders, nextModels);
		setAdding(false);
		setAddDirty(false);
	}

	async function confirmDelete(id: string) {
		if (deletingId) return;
		setDeletingId(id);
		try {
			const res = await api.deleteProvider(id);
			setProvidersAndModels(res.providers, res.models);
			if (editingId === id) closeEditor();
			setDeleteConfirmId(null);
			showToast("已删除模型提供商");
		} catch (err) {
			showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setDeletingId(null);
		}
	}

	return (
		<div className="dsh-provider-panel" id="dshProviderPanel">
			{configured.length === 0 && (
				<div className="dsh-empty-guide">还没有配置任何模型提供商。添加一个第三方提供商或自定义中转站，即可开始使用。</div>
			)}
			<div className="dsh-provider-list">
				{configured.map((p) => (
					<article key={p.id} className={`dsh-provider-item${editingId === p.id ? " is-editing" : ""}`} data-provider-id={p.id}>
						<div className="dsh-provider-row">
							<div className="dsh-provider-main">
								<span
									className={`dsh-key-dot ${p.hasKey ? "is-ok" : "is-missing"}`}
									title={p.hasKey ? "API 密钥已配置" : "缺少 API 密钥"}
									aria-label={p.hasKey ? "API 密钥已配置" : "缺少 API 密钥"}
								/>
								<span className="dsh-provider-name" title={p.id}>{p.displayName}</span>
								<span className="dsh-provider-count">{p.models.length} 个模型</span>
							</div>
							<div className="dsh-provider-actions">
								<button type="button" className="btn-xs dsh-edit-btn" disabled={deletingId === p.id} onClick={() => openEditor(p.id)}>编辑</button>
								<button type="button" className="btn-xs dsh-delete-btn" disabled={deletingId === p.id} onClick={() => setDeleteConfirmId(deleteConfirmId === p.id ? null : p.id)}>删除</button>
							</div>
						</div>
						{deleteConfirmId === p.id && (
							<div className="dsh-confirm-delete" role="alertdialog" aria-label={`确认删除 ${p.displayName}`}>
								<span className="dsh-confirm-text">确认删除「{p.displayName}」？该提供商的配置与全部模型将一并移除。</span>
								<div className="dsh-confirm-actions">
									<button type="button" className="btn-xs" disabled={deletingId === p.id} onClick={() => setDeleteConfirmId(null)}>取消</button>
									<button type="button" className="btn-danger btn-xs dsh-confirm-delete-btn" disabled={deletingId === p.id} onClick={() => void confirmDelete(p.id)}>
										{deletingId === p.id ? "删除中…" : "确认删除"}
									</button>
								</div>
							</div>
						)}
						{editingId === p.id && (
							<ProviderEditorCard
								key={p.id}
								provider={p}
								onCancel={closeEditor}
								onSaved={handleEditorSaved}
								onRefresh={setProvidersAndModels}
								onDirtyChange={setEditorDirty}
								showToast={showToast}
							/>
						)}
					</article>
				))}
			</div>
			<div className="dsh-add-entry">
				<button type="button" id="btnAddModelProvider" className={`btn-secondary btn-xs dsh-add-btn${adding ? " is-active" : ""}`} aria-expanded={adding} disabled={Boolean(deletingId)} onClick={toggleAdd}>
					+ 添加模型提供商
				</button>
			</div>
			{adding && (
				<AddProviderCard
					providers={providers}
					onCancel={() => {
						setAdding(false);
						setAddDirty(false);
					}}
					onCreated={handleAddCreated}
					onDirtyChange={setAddDirty}
					showToast={showToast}
				/>
			)}
		</div>
	);
}
