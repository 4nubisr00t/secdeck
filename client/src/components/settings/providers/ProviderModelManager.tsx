import {
	Info,
	Layers,
	LoaderCircle,
	Plus,
	RefreshCw,
	Search,
} from "lucide-react";
import type { ProviderModelView, ProviderSummary } from "../../../types";
import type { ModelFilterMode } from "./provider-helpers";
import { ProviderModelList } from "./ProviderModelList";
import type { ProviderModelsController } from "./useProviderModels";

interface Props {
	activeProvider: ProviderSummary;
	activeIsDraft: boolean;
	providerModels: ProviderModelView[];
	enabledModelCount: number;
	fetchingModels: boolean;
	onFetchModels: () => void | Promise<void>;
	models: ProviderModelsController;
}

export function ProviderModelManager({
	activeProvider,
	activeIsDraft,
	providerModels,
	enabledModelCount,
	fetchingModels,
	onFetchModels,
	models,
}: Props) {
	const {
		modelSearch,
		setModelSearch,
		modelFilter,
		setModelFilter,
		manualAddOpen,
		setManualAddOpen,
		newModelId,
		setNewModelId,
		newModelName,
		setNewModelName,
		newModelCtx,
		setNewModelCtx,
		newModelMaxOut,
		setNewModelMaxOut,
		newModelReasoning,
		setNewModelReasoning,
		newModelVision,
		setNewModelVision,
		addingModel,
		handleAddManualModel,
	} = models;

	return (
		<div className="pv-models-section" id="providerModelsCard">
			<div className="pv-models-head">
				<div style={{ minWidth: 0, flex: 1 }}>
					<div className="pv-models-title">
						<Layers size={14} strokeWidth={1.65} aria-hidden="true" />
						<span>模型管理</span>
						<span className="badge ok">
							已启用 {enabledModelCount} /{" "}
							{providerModels.length}
						</span>
					</div>
					<div className="pv-models-sub">
						星标模型会置顶在输入框的模型选择器中；上下文与输出上限填
						0 表示跟随服务端默认。
					</div>
				</div>
				{!activeIsDraft && (
					<button
						type="button"
						id="btnFetchProviderModels"
						className="btn-xs"
						disabled={fetchingModels}
						title="从远端重新拉取模型列表"
						onClick={() => {
							void onFetchModels();
						}}
					>
						{fetchingModels ? (
							<LoaderCircle
								className="pv-spin"
								size={12}
								strokeWidth={1.65}
								aria-hidden="true"
							/>
						) : (
							<RefreshCw
								size={12}
								strokeWidth={1.65}
								aria-hidden="true"
							/>
						)}
						<span>{fetchingModels ? "刷新中..." : "刷新模型"}</span>
					</button>
				)}
			</div>

			{activeIsDraft ? (
				<div className="pv-model-list-empty">
					<Info size={14} strokeWidth={1.65} aria-hidden="true" />
					<span>
						保存并拉取模型后，这里会列出可用模型并自动启用推荐模型。
					</span>
				</div>
			) : (
				<>
					<div className="pv-filter-row">
						<div className="pv-model-search">
							<Search
								className="pv-model-search-icon"
								size={13}
								strokeWidth={1.65}
								aria-hidden="true"
							/>
							<input
								id="providerModelSearch"
								type="search"
								className="input-control"
								value={modelSearch}
								onChange={(e) => setModelSearch(e.target.value)}
								placeholder="搜索模型 ID 或名称..."
								aria-label="搜索模型"
							/>
						</div>
						<div
							className="pv-filter-tabs"
							role="group"
							aria-label="筛选模型"
						>
							{(
								[
									["all", "全部"],
									["enabled", "已启用"],
									["reasoning", "推理"],
									["vision", "视觉"],
								] as Array<[ModelFilterMode, string]>
							).map(([mode, label]) => (
								<button
									key={mode}
									type="button"
									className="btn-xs"
									aria-pressed={modelFilter === mode}
									onClick={() => setModelFilter(mode)}
								>
									{label}
								</button>
							))}
						</div>
						<button
							type="button"
							id="btnToggleManualModel"
							className="btn-xs"
							aria-expanded={manualAddOpen}
							onClick={() => setManualAddOpen((v) => !v)}
						>
							<Plus size={12} strokeWidth={1.65} aria-hidden="true" />
							<span>{manualAddOpen ? "收起" : "添加 Model ID"}</span>
						</button>
					</div>

					{manualAddOpen && (
						<form
							className="pv-model-editor"
							onSubmit={handleAddManualModel}
						>
							<div className="pv-model-editor-grid">
								<input
									id="newModelIdInput"
									className="input-control"
									value={newModelId}
									onChange={(e) => setNewModelId(e.target.value)}
									placeholder="模型 ID（如 deepseek-chat）"
								/>
								<input
									id="newModelNameInput"
									className="input-control"
									value={newModelName}
									onChange={(e) => setNewModelName(e.target.value)}
									placeholder="显示名称（可选）"
								/>
								<input
									id="newModelCtxInput"
									className="input-control"
									type="number"
									min={0}
									value={newModelCtx}
									onChange={(e) => setNewModelCtx(e.target.value)}
									placeholder="上下文（0=自动）"
									title="上下文窗口，填 0 跟随服务端动态默认"
								/>
								<input
									id="newModelMaxOutInput"
									className="input-control"
									type="number"
									min={0}
									value={newModelMaxOut}
									onChange={(e) => setNewModelMaxOut(e.target.value)}
									placeholder="输出（0=自动）"
									title="最大输出 Token，填 0 跟随服务端动态默认"
								/>
							</div>
							<div className="pv-model-editor-foot">
								<label className="pv-model-editor-check">
									<input
										type="checkbox"
										checked={newModelReasoning}
										onChange={(e) =>
											setNewModelReasoning(e.target.checked)
										}
									/>
									支持推理
								</label>
								<label className="pv-model-editor-check">
									<input
										type="checkbox"
										checked={newModelVision}
										onChange={(e) =>
											setNewModelVision(e.target.checked)
										}
									/>
									支持视觉
								</label>
								<button
									type="submit"
									id="btnConfirmManualModel"
									className="btn-primary btn-xs"
									disabled={addingModel}
								>
									{addingModel ? "添加中..." : "添加并启用"}
								</button>
							</div>
							<div className="mono-sm">
								上下文窗口与最大输出填 0
								表示跟随服务端动态默认。
							</div>
						</form>
					)}

					<ProviderModelList
						activeProviderId={activeProvider.id}
						providerModels={providerModels}
						models={models}
					/>
				</>
			)}
		</div>
	);
}
