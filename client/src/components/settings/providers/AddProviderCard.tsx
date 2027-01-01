import { useEffect, useState } from "react";
import { api } from "../../../api";
import type { ModelInfo, ProviderSummary } from "../../../types";
import { ModelListEditor, modelsFromProvider, toModelSaveInputs, validateModelDrafts, type ModelDraft } from "./ModelListEditor";
import { API_PROTOCOL_OPTIONS, baseUrlPlaceholder, isValidHttpUrlClient, validateKeyClient } from "./ProviderEditorCard";

interface Props {
	providers: ProviderSummary[];
	onCancel: () => void;
	onCreated: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	onDirtyChange?: (dirty: boolean) => void;
	showToast?: (msg: string) => void;
}

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

/** 新增下拉可用预设：DeepSeek 恒排第一；未配置的 deepseek-responses 隐藏，其余保持相对顺序。 */
export function availablePresetChoices(providers: ProviderSummary[]): ProviderSummary[] {
	return providers
		.filter((p) => !p.configured && !p.declared && p.id !== "deepseek-responses")
		.sort((a, b) => Number(b.id === "deepseek") - Number(a.id === "deepseek"));
}

export function AddProviderCard({ providers, onCancel, onCreated, onDirtyChange, showToast }: Props) {
	const availablePresets = availablePresetChoices(providers);
	const firstPreset = availablePresets[0];
	const [mode, setMode] = useState<"preset" | "custom">(firstPreset ? "preset" : "custom");
	// Preset draft
	const [presetId, setPresetId] = useState(firstPreset?.id || "");
	const [presetDisplayName, setPresetDisplayName] = useState(firstPreset?.displayName || "");
	const [presetApi, setPresetApi] = useState(firstPreset?.api || "openai-completions");
	const [presetBaseUrl, setPresetBaseUrl] = useState(firstPreset?.baseUrl || "");
	const [presetApiKey, setPresetApiKey] = useState("");
	const [presetModels, setPresetModels] = useState<ModelDraft[]>(() => modelsFromProvider(firstPreset));
	const [presetAdvanced, setPresetAdvanced] = useState(false);
	const [presetBusy, setPresetBusy] = useState(false);
	const [presetTouched, setPresetTouched] = useState(false);
	// Custom draft
	const [customId, setCustomId] = useState("");
	const [customDisplayName, setCustomDisplayName] = useState("");
	const [customApi, setCustomApi] = useState("openai-completions");
	const [customBaseUrl, setCustomBaseUrl] = useState("");
	const [customApiKey, setCustomApiKey] = useState("");
	const [customModels, setCustomModels] = useState<ModelDraft[]>([]);
	const [customBusy, setCustomBusy] = useState(false);
	const [customTouched, setCustomTouched] = useState(false);
	// Shared
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const busy = presetBusy || customBusy || saving;
	const dirty = presetTouched || customTouched;
	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);

	const trimmedCustomId = customId.trim();
	const idFormatError = trimmedCustomId && !ID_RE.test(trimmedCustomId) ? "只能包含小写字母、数字和连字符（-），且以字母或数字开头" : "";
	const idDupError = trimmedCustomId && providers.some((p) => p.id === trimmedCustomId) ? `Provider ID「${trimmedCustomId}」已存在，请换一个` : "";
	const urlError = customBaseUrl.trim() && !isValidHttpUrlClient(customBaseUrl) ? "请输入合法的 http:// 或 https:// 端点地址" : "";

	function pickPreset(id: string) {
		setPresetId(id);
		setPresetTouched(true);
		setError(null);
		const p = providers.find((x) => x.id === id);
		if (!p) return;
		setPresetDisplayName(p.displayName);
		setPresetApi(p.api);
		setPresetBaseUrl(p.baseUrl);
		setPresetModels(modelsFromProvider(p));
	}

	function resetPresetModels() {
		const p = providers.find((x) => x.id === presetId);
		if (p) setPresetModels(modelsFromProvider(p));
	}

	async function handleCreatePreset() {
		if (busy) return;
		setError(null);
		const p = providers.find((x) => x.id === presetId);
		if (!p) return setError("请选择要添加的模型提供商");
		const keyErr = validateKeyClient(presetApiKey);
		if (keyErr) return setError(keyErr);
		if (!presetBaseUrl.trim() || !isValidHttpUrlClient(presetBaseUrl)) return setError("端点地址 (Base URL) 必须是合法的 http:// 或 https:// URL");
		const modelErr = validateModelDrafts(presetModels);
		if (modelErr) return setError(modelErr);
		setSaving(true);
		try {
			const res = await api.upsertProvider(presetId, {
				displayName: presetDisplayName.trim() || p.displayName,
				baseUrl: presetBaseUrl.trim(),
				api: presetApi,
				apiKey: presetApiKey.trim() || undefined,
				isCustom: false,
				models: toModelSaveInputs(presetModels),
			});
			onDirtyChange?.(false);
			onCreated(res.providers, res.models);
			showToast?.(`已添加 ${presetDisplayName.trim() || p.displayName}`);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	async function handleCreateCustom() {
		if (busy) return;
		setError(null);
		const id = trimmedCustomId;
		if (!id) return setError("请填写 Provider ID");
		if (!ID_RE.test(id)) return setError("Provider ID 只能包含小写字母、数字和连字符（-），且以字母或数字开头");
		if (providers.some((p) => p.id === id)) return setError(`Provider ID「${id}」已存在，请换一个`);
		if (!customBaseUrl.trim() || !isValidHttpUrlClient(customBaseUrl)) return setError("端点地址 (Base URL) 必须是合法的 http:// 或 https:// URL");
		const keyErr = validateKeyClient(customApiKey);
		if (keyErr) return setError(keyErr);
		if (customModels.length < 1) return setError("自定义提供商至少需要保留 1 个模型（可点「获取可用模型」勾选，或手动添加）");
		const modelErr = validateModelDrafts(customModels);
		if (modelErr) return setError(modelErr);
		setSaving(true);
		try {
			const res = await api.upsertProvider(id, {
				displayName: customDisplayName.trim() || id,
				baseUrl: customBaseUrl.trim(),
				api: customApi,
				apiKey: customApiKey.trim() || undefined,
				isCustom: true,
				models: toModelSaveInputs(customModels),
			});
			onDirtyChange?.(false);
			onCreated(res.providers, res.models);
			showToast?.(`已添加 ${customDisplayName.trim() || id}`);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	return (
		<section className="dsh-add-card" aria-label="添加模型提供商">
			<header className="dsh-add-head">
				<div className="dsh-add-tabs" role="tablist" aria-label="添加方式">
					<button type="button" role="tab" aria-selected={mode === "preset"} disabled={busy} className={`dsh-add-tab${mode === "preset" ? " is-active" : ""}`} onClick={() => setMode("preset")}>第三方模型提供商</button>
					<button type="button" role="tab" aria-selected={mode === "custom"} disabled={busy} className={`dsh-add-tab${mode === "custom" ? " is-active" : ""}`} onClick={() => setMode("custom")}>自定义模型 API</button>
				</div>
			</header>
			<p className="dsh-add-hint">{mode === "preset" ? "从内置预设快速添加，自动填充官方端点与协议" : "适用于中转站、自部署网关或其他兼容 OpenAI / Anthropic 协议的接口"}</p>

			<div className="dsh-add-panel" hidden={mode !== "preset"} aria-hidden={mode !== "preset"}>
				{availablePresets.length === 0 ? (
					<div className="dsh-models-empty">所有内置预设均已配置，可切换到「自定义模型 API」新增中转站。</div>
				) : (
					<>
						<label className="dsh-field">
							<span className="dsh-field-label">内置预设</span>
							<select id="dshAddPresetSelect" className="select-control" value={presetId} disabled={busy} onChange={(e) => pickPreset(e.target.value)}>
								{availablePresets.map((p) => (
									<option key={p.id} value={p.id}>{p.displayName}（{p.id}）</option>
								))}
							</select>
						</label>
						<label className="dsh-field">
							<span className="dsh-field-label">API 密钥</span>
							<input id="dshPresetApiKey" type="password" autoComplete="new-password" className="input-control" value={presetApiKey} placeholder="输入 API 密钥（本地服务可留空）" disabled={busy} onChange={(e) => { setPresetApiKey(e.target.value); setPresetTouched(true); }} />
						</label>
						<button type="button" className="dsh-advanced-toggle" aria-expanded={presetAdvanced} onClick={() => setPresetAdvanced((v) => !v)}>{presetAdvanced ? "▾" : "▸"} 自定义设置</button>
						{presetAdvanced && (
							<div className="dsh-advanced-body">
								<label className="dsh-field">
									<span className="dsh-field-label">端点地址 (Base URL)</span>
									<input id="dshPresetBaseUrl" className="input-control dsh-mono" value={presetBaseUrl} placeholder={baseUrlPlaceholder(presetApi, presetId)} disabled={busy} onChange={(e) => { setPresetBaseUrl(e.target.value); setPresetTouched(true); }} />
								</label>
								<ModelListEditor models={presetModels} onChange={(next) => { setPresetModels(next); setPresetTouched(true); }} probe={{ id: presetId, baseUrl: presetBaseUrl, api: presetApi, apiKey: presetApiKey.trim() || undefined }} isPreset onReset={resetPresetModels} disabled={busy} onBusyChange={setPresetBusy} />
							</div>
						)}
					</>
				)}
			</div>

			<div className="dsh-add-panel" hidden={mode !== "custom"} aria-hidden={mode !== "custom"}>
				<div className="dsh-form-grid">
					<label className="dsh-field">
						<span className="dsh-field-label">Provider ID <em>必填</em></span>
						<input id="dshCustomId" className="input-control dsh-mono" value={customId} placeholder="例如 my-relay" disabled={busy} aria-invalid={Boolean(idFormatError || idDupError)} onChange={(e) => { setCustomId(e.target.value); setCustomTouched(true); setError(null); }} />
						{idFormatError && <span className="dsh-field-error">{idFormatError}</span>}
						{!idFormatError && idDupError && <span className="dsh-field-error">{idDupError}</span>}
					</label>
					<label className="dsh-field">
						<span className="dsh-field-label">显示名称 <em>可选</em></span>
						<input id="dshCustomDisplayName" className="input-control" value={customDisplayName} placeholder="例如 我的中转站" disabled={busy} onChange={(e) => { setCustomDisplayName(e.target.value); setCustomTouched(true); }} />
					</label>
					<label className="dsh-field">
						<span className="dsh-field-label">API 协议</span>
						<select id="dshCustomApi" className="select-control" value={customApi} disabled={busy} onChange={(e) => { setCustomApi(e.target.value); setCustomTouched(true); }}>
							{API_PROTOCOL_OPTIONS.map((opt) => (
								<option key={opt.value} value={opt.value}>{opt.label}</option>
							))}
						</select>
					</label>
					<label className="dsh-field">
						<span className="dsh-field-label">端点地址 (Base URL) <em>必填</em></span>
						<input id="dshCustomBaseUrl" className="input-control dsh-mono" value={customBaseUrl} placeholder={baseUrlPlaceholder(customApi)} disabled={busy} aria-invalid={Boolean(urlError)} onChange={(e) => { setCustomBaseUrl(e.target.value); setCustomTouched(true); setError(null); }} />
						{urlError && <span className="dsh-field-error">{urlError}</span>}
					</label>
				</div>
				<label className="dsh-field">
					<span className="dsh-field-label">API 密钥 <em>选填</em></span>
					<input id="dshCustomApiKey" type="password" autoComplete="new-password" className="input-control" value={customApiKey} placeholder="选填，留空兼容本地无鉴权服务" disabled={busy} onChange={(e) => { setCustomApiKey(e.target.value); setCustomTouched(true); }} />
				</label>
				<ModelListEditor models={customModels} onChange={(next) => { setCustomModels(next); setCustomTouched(true); }} probe={{ id: trimmedCustomId || undefined, baseUrl: customBaseUrl, api: customApi, apiKey: customApiKey.trim() || undefined }} disabled={busy} onBusyChange={setCustomBusy} />
				<p className="dsh-add-note">可在创建前直接点「获取可用模型」搜索勾选，至少保留 1 个模型后点「创建」一步落库。</p>
			</div>

			{error && <div className="dsh-form-error" role="alert">{error}</div>}
			<div className="dsh-add-actions">
				<button type="button" className="btn-xs" disabled={busy} onClick={onCancel}>取消</button>
				{mode === "preset" ? (
					<button type="button" className="btn-primary btn-xs dsh-create-btn" disabled={busy || availablePresets.length === 0} onClick={() => void handleCreatePreset()}>{saving ? "添加中…" : "添加"}</button>
				) : (
					<button type="button" className="btn-primary btn-xs dsh-create-btn" disabled={busy} onClick={() => void handleCreateCustom()}>{saving ? "创建中…" : "创建"}</button>
				)}
			</div>
		</section>
	);
}
