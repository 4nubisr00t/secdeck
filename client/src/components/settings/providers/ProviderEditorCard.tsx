import { useEffect, useState } from "react";
import { api } from "../../../api";
import type { ModelInfo, ProviderSummary } from "../../../types";
import { ModelListEditor, modelsFromProvider, toModelSaveInputs, validateModelDrafts, type ModelDraft } from "./ModelListEditor";

export const API_PROTOCOL_OPTIONS = [
	{ value: "openai-completions", label: "OpenAI Chat Completions" },
	{ value: "openai-responses", label: "OpenAI Responses" },
	{ value: "anthropic-messages", label: "Anthropic Messages" },
] as const;

/** DeepSeek 官方双协议端点：OpenAI Chat Completions 与 Anthropic Messages。 */
export const DEEPSEEK_API_PROTOCOL_OPTIONS = [
	{ value: "openai-completions", label: "OpenAI Chat Completions" },
	{ value: "anthropic-messages", label: "Anthropic Messages" },
] as const;

export function baseUrlPlaceholder(api: string, providerId?: string): string {
	if (providerId === "deepseek" || providerId === "deepseek-responses") {
		return api === "anthropic-messages" ? "https://api.deepseek.com/anthropic" : "https://api.deepseek.com";
	}
	return api === "anthropic-messages" ? "https://gateway.example" : "https://gateway.example/v1";
}

export function validateKeyClient(raw: string): string | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(trimmed)) return "API 密钥格式无效：请直接粘贴密钥本身，不要包含 NAME= 前缀";
	if (/^["'`]|["'`]$/.test(trimmed)) return "API 密钥格式无效：请去掉首尾的引号";
	if (!/^[\x21-\x7E]+$/.test(trimmed)) return "API 密钥格式无效：只能包含可打印 ASCII 字符（不能含空格、换行或中文）";
	return undefined;
}

export function isValidHttpUrlClient(raw: string): boolean {
	try {
		const parsed = new URL(raw.trim());
		return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
	} catch {
		return false;
	}
}

/** 模型草稿指纹：忽略仅客户端的 _uid，避免挂载即误判为已修改。 */
function modelsFingerprint(models: ModelDraft[]): string {
	return JSON.stringify(models, (key, value) => (key === "_uid" ? undefined : value));
}

interface Props {
	provider: ProviderSummary;
	onCancel: () => void;
	onSaved: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	onRefresh: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	onDirtyChange?: (dirty: boolean) => void;
	showToast?: (msg: string) => void;
}

export function ProviderEditorCard({ provider, onCancel, onSaved, onRefresh, onDirtyChange, showToast }: Props) {
	const [apiKey, setApiKey] = useState("");
	const [showAdvanced, setShowAdvanced] = useState(false);
	const [displayName, setDisplayName] = useState(provider.displayName);
	const [apiProtocol, setApiProtocol] = useState(provider.api);
	const [baseUrl, setBaseUrl] = useState(provider.baseUrl);
	const [models, setModels] = useState<ModelDraft[]>(() => modelsFromProvider(provider));
	const [initialModels] = useState(() => modelsFingerprint(models));
	const [saving, setSaving] = useState(false);
	const [resetting, setResetting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const dirty =
		Boolean(apiKey.trim()) ||
		displayName !== provider.displayName ||
		apiProtocol !== provider.api ||
		baseUrl !== provider.baseUrl ||
		modelsFingerprint(models) !== initialModels;
	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);

	const busy = saving || resetting;
	const protocolOptions = provider.declared
		? API_PROTOCOL_OPTIONS
		: provider.id === "deepseek"
			? DEEPSEEK_API_PROTOCOL_OPTIONS
			: null;

	async function handleSave() {
		if (busy) return;
		setError(null);
		const keyError = validateKeyClient(apiKey);
		if (keyError) return setError(keyError);
		if (!baseUrl.trim() || !isValidHttpUrlClient(baseUrl)) {
			return setError("端点地址 (Base URL) 必须是合法的 http:// 或 https:// URL");
		}
		if (provider.declared && models.length < 1) return setError("自定义提供商至少需要保留 1 个模型");
		const modelError = validateModelDrafts(models);
		if (modelError) return setError(modelError);
		setSaving(true);
		try {
			const res = await api.upsertProvider(provider.id, {
				displayName: displayName.trim() || provider.displayName,
				baseUrl: baseUrl.trim(),
				api: apiProtocol,
				apiKey: apiKey.trim() || undefined,
				isCustom: provider.declared,
				models: toModelSaveInputs(models),
			});
			onDirtyChange?.(false);
			onSaved(res.providers, res.models);
			showToast?.(`已保存 ${displayName.trim() || provider.displayName}`);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	async function handleResetModels() {
		if (busy) return;
		setResetting(true);
		setError(null);
		try {
			const res = await api.upsertProvider(provider.id, {
				displayName: displayName.trim() || provider.displayName,
				baseUrl: baseUrl.trim() || provider.baseUrl,
				api: apiProtocol,
				resetModels: true,
			});
			onRefresh(res.providers, res.models);
			const updated = res.providers.find((p) => p.id === provider.id);
			setModels(modelsFromProvider(updated));
			showToast?.("已恢复默认模型");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setResetting(false);
		}
	}

	return (
		<section className="dsh-editor-card" data-provider-id={provider.id} aria-label={`编辑 ${provider.displayName}`}>
			<header className="dsh-editor-head">
				<h3 className="dsh-editor-title">{provider.displayName}</h3>
				<span className="dsh-route-id" title="Route ID 固定不可修改">Route ID: <code>{provider.id}</code> · 固定不可改</span>
			</header>
			<label className="dsh-field">
				<span className="dsh-field-label">API 密钥</span>
				<input
					id={`dshApiKey-${provider.id}`}
					type="password"
					autoComplete="new-password"
					className="input-control"
					value={apiKey}
					placeholder={provider.hasKey ? "已配置密钥，留空保持不变" : "输入 API 密钥"}
					disabled={busy}
					onChange={(e) => setApiKey(e.target.value)}
				/>
			</label>
			{error && <div className="dsh-form-error" role="alert">{error}</div>}
			<div className="dsh-editor-actions">
				<button type="button" className="btn-xs" disabled={busy} onClick={onCancel}>取消</button>
				<button type="button" className="btn-primary btn-xs dsh-save-btn" disabled={busy} onClick={() => void handleSave()}>
					{saving ? "保存中…" : "保存"}
				</button>
			</div>
			<button type="button" className="dsh-advanced-toggle" aria-expanded={showAdvanced} onClick={() => setShowAdvanced((v) => !v)}>
				{showAdvanced ? "▾" : "▸"} 自定义设置
			</button>
			{showAdvanced && (
				<div className="dsh-advanced-body">
					{(provider.declared || protocolOptions) && (
						<div className="dsh-form-grid">
							{provider.declared && (
								<label className="dsh-field">
									<span className="dsh-field-label">显示名称</span>
									<input className="input-control" value={displayName} disabled={busy} onChange={(e) => setDisplayName(e.target.value)} />
								</label>
							)}
							{protocolOptions && (
								<label className="dsh-field">
									<span className="dsh-field-label">API 协议</span>
									<select id={`dshProviderApi-${provider.id}`} className="select-control" value={apiProtocol} disabled={busy} onChange={(e) => setApiProtocol(e.target.value)}>
										{protocolOptions.map((opt) => (
											<option key={opt.value} value={opt.value}>{opt.label}</option>
										))}
									</select>
								</label>
							)}
						</div>
					)}
					<label className="dsh-field">
						<span className="dsh-field-label">端点地址 (Base URL)</span>
						<input id={`dshProviderBaseUrl-${provider.id}`} className="input-control dsh-mono" value={baseUrl} placeholder={baseUrlPlaceholder(apiProtocol, provider.id)} disabled={busy} onChange={(e) => setBaseUrl(e.target.value)} />
					</label>
					<ModelListEditor
						models={models}
						onChange={setModels}
						probe={{ id: provider.id, baseUrl, api: apiProtocol, apiKey: apiKey.trim() || undefined }}
						isPreset={!provider.declared}
						onReset={provider.declared ? undefined : handleResetModels}
						disabled={busy}
					/>
				</div>
			)}
		</section>
	);
}
