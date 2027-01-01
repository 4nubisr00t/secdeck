import {
	Boxes,
	ChevronUp,
	Gauge,
	LoaderCircle,
	Settings2,
	Trash,
} from "lucide-react";
import type { ProviderSummary } from "../../../types";
import {
	CUSTOM_DRAFT_ID,
	conciseErrorMessage,
	providerBrandTone,
	providerStatusText,
	resolveProviderStatus,
} from "./provider-helpers";
import { ProviderBrandGlyph } from "./ProviderBrandGlyph";
import { ProviderConfigEditor } from "./ProviderConfigEditor";
import type { ProviderCatalogController } from "./useProviderCatalog";
import type { ProviderCredentialsController } from "./useProviderCredentials";
import type { ProviderModelsController } from "./useProviderModels";

interface Props {
	provider: ProviderSummary;
	isExpanded: boolean;
	activeProvider: ProviderSummary | null;
	catalog: ProviderCatalogController;
	credentials: ProviderCredentialsController;
	models: ProviderModelsController;
}

export function ProviderAccordionRow({
	provider: p,
	isExpanded,
	activeProvider,
	catalog,
	credentials,
	models,
}: Props) {
	const { confirmDeleteProviderId, setConfirmDeleteProviderId, handleToggleExpand } = catalog;
	const {
		pvDisplayName,
		probeByProvider,
		testingProviderId,
		deletingProviderId,
		handleTestProvider,
		handleDeleteProvider,
	} = credentials;

	const isDraftCard = p.id === CUSTOM_DRAFT_ID;
	const enabledCount = p.models.filter((m) => m.enabled).length;
	const title = isDraftCard
		? pvDisplayName.trim() || "自定义兼容端点"
		: p.displayName;
	const status = resolveProviderStatus(p, probeByProvider[p.id]);
	const probeBusy = testingProviderId === p.id;
	const deleteBusy = deletingProviderId === p.id;
	const confirmingDelete = confirmDeleteProviderId === p.id;
	const canDelete = isDraftCard || Boolean(p.isCustom || p.isConfigured || p.hasKey);

	return (
		<div
			id={`pv-accordion-${p.id}`}
			className={`pv-accordion-row${isExpanded ? " is-expanded" : ""}`}
			data-provider-id={p.id === CUSTOM_DRAFT_ID ? undefined : p.id}
		>
			<div className="pv-accordion-row-head">
				<div className="pv-accordion-row-left">
					<span
						className="pv-brand-icon"
						style={{ color: providerBrandTone(p.id) }}
						aria-hidden="true"
					>
						<ProviderBrandGlyph providerId={p.id} size={17} />
					</span>
					<div className="pv-accordion-row-info">
						<div className="pv-accordion-row-titleline">
							<span className="pv-accordion-row-name" title={title}>
								{title}
							</span>
							<span
								className={`pv-status-badge is-${status.kind}`}
								title={status.title}
								data-provider-status={status.kind}
							>
								{providerStatusText(status)}
							</span>
							{status.kind === "failed" && (
								<button
									type="button"
									id={`pvRowRetry-${p.id}`}
									className="btn-xs pv-status-retry"
									disabled={testingProviderId !== null}
									title={status.title}
									onClick={() => {
										void handleTestProvider(p);
									}}
								>
									重试测速
								</button>
							)}
						</div>
						<div className="pv-accordion-row-sub">
							<span className="pv-enabled-label">
								<Boxes size={11} strokeWidth={1.65} aria-hidden="true" />
								已启用 {enabledCount} 个模型
							</span>
							{status.kind === "failed" && status.detail && (
								<span className="pv-status-reason" title={status.title}>
									{conciseErrorMessage(status.detail)}
								</span>
							)}
							{!isDraftCard && (
								<span
									className="pv-provider-id"
									title={`供应商 ID：${p.id}`}
								>
									{p.id}
								</span>
							)}
						</div>
					</div>
				</div>

				<div className="pv-accordion-row-actions">
					<button
						type="button"
						id={`pvRowTest-${p.id}`}
						className="btn-xs"
						disabled={testingProviderId !== null}
						title="测试当前连接并返回延迟"
						onClick={() => {
							void handleTestProvider(p);
						}}
					>
						{probeBusy ? (
							<LoaderCircle
								className="pv-spin"
								size={12}
								strokeWidth={1.65}
								aria-hidden="true"
							/>
						) : (
							<Gauge size={12} strokeWidth={1.65} aria-hidden="true" />
						)}
						<span>测速</span>
					</button>
					<button
						type="button"
						id={`pvRowConfig-${p.id}`}
						className={`btn-xs${isExpanded ? " active" : ""}`}
						aria-expanded={isExpanded}
						aria-controls={`pv-accordion-body-${p.id}`}
						onClick={() => handleToggleExpand(p.id)}
					>
						{isExpanded ? (
							<ChevronUp size={12} strokeWidth={1.65} aria-hidden="true" />
						) : (
							<Settings2 size={12} strokeWidth={1.65} aria-hidden="true" />
						)}
						<span>{isExpanded ? "收起" : "配置"}</span>
					</button>
					{canDelete && (
						<button
							type="button"
							id={`pvRowDelete-${p.id}`}
							className="btn-xs pv-row-delete"
							title={
								isDraftCard
									? "取消添加自定义提供商"
									: p.isCustom
										? "删除自定义供应商（需二次确认）"
										: "清除该供应商配置（需二次确认）"
							}
							aria-expanded={isDraftCard ? undefined : confirmingDelete}
							onClick={() => {
								if (isDraftCard) {
									void handleDeleteProvider(p);
									return;
								}
								setConfirmDeleteProviderId((prev) =>
									prev === p.id ? null : p.id,
								);
							}}
						>
							<Trash size={12} strokeWidth={1.65} aria-hidden="true" />
							<span>{isDraftCard ? "取消" : "删除"}</span>
						</button>
					)}
				</div>
			</div>

			{confirmingDelete && !isDraftCard && (
				<div
					className="pv-confirm-delete-row"
					id={`pvConfirmDelete-${p.id}`}
					role="alertdialog"
					aria-label={`确认删除 ${p.displayName}`}
				>
					<span className="pv-confirm-delete-text">
						确认删除 {p.displayName}？将清除本机保存的 API Key
						与模型配置。
					</span>
					<div className="pv-confirm-delete-actions">
						<button
							type="button"
							id={`pvConfirmDeleteBtn-${p.id}`}
							className="btn-danger btn-xs"
							disabled={deleteBusy}
							onClick={() => {
								void handleDeleteProvider(p);
							}}
						>
							{deleteBusy ? "删除中..." : "确认删除"}
						</button>
						<button
							type="button"
							id={`pvCancelDeleteBtn-${p.id}`}
							className="btn-xs"
							disabled={deleteBusy}
							onClick={() => setConfirmDeleteProviderId(null)}
						>
							取消
						</button>
					</div>
				</div>
			)}

			{isExpanded && activeProvider && activeProvider.id === p.id && (
				<ProviderConfigEditor
					activeProvider={activeProvider}
					credentials={credentials}
					models={models}
				/>
			)}
		</div>
	);
}
