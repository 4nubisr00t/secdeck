import { Eye, Info, SlidersHorizontal, Sparkles, Star } from "lucide-react";
import type { ProviderModelView } from "../../../types";
import { formatTokenCount } from "./provider-helpers";
import type { ProviderModelsController } from "./useProviderModels";

interface Props {
	activeProviderId: string;
	providerModels: ProviderModelView[];
	models: ProviderModelsController;
}

export function ProviderModelList({ activeProviderId, providerModels, models }: Props) {
	const {
		filteredModels,
		pinnedSet,
		editingModelId,
		setEditingModelId,
		editModelName,
		setEditModelName,
		editModelCtx,
		setEditModelCtx,
		editModelMaxOut,
		setEditModelMaxOut,
		editModelReasoning,
		setEditModelReasoning,
		editModelVision,
		setEditModelVision,
		savingModelId,
		togglingModelId,
		handleTogglePin,
		startEditModel,
		handleToggleModel,
		handleSaveModelEdit,
		handleDeleteModel,
	} = models;

	return (
		<div className="pv-model-list">
			{filteredModels.length === 0 ? (
				<div className="pv-model-list-empty">
					<Info size={14} strokeWidth={1.65} aria-hidden="true" />
					<span>
						{providerModels.length === 0
							? "暂无模型，点击「保存并拉取模型」或「添加 Model ID」。"
							: "没有符合筛选条件的模型，可调整搜索词或筛选。"}
					</span>
				</div>
			) : (
				filteredModels.map((m) => {
					const modelKey = `${activeProviderId}/${m.id}`;
					const pinned = pinnedSet.has(modelKey);
					const isEditing = editingModelId === m.id;
					const toggleKey = `${activeProviderId}/${m.id}`;
					return (
						<div key={m.id} className="pv-model-wrap">
							<div
								className={`pv-model-row${
									m.enabled ? " is-enabled" : ""
								}`}
							>
								<div className="pv-model-row-main">
									<div className="pv-model-row-titleline">
										<span
											className="pv-model-row-name"
											title={m.name || m.id}
										>
											{m.name || m.id}
										</span>
										<span className="pv-model-row-badges">
											{m.reasoning && (
												<span className="model-cap-badge is-reasoning">
													<Sparkles
														size={10}
														strokeWidth={1.65}
														aria-hidden="true"
													/>
													推理
												</span>
											)}
											{m.vision && (
												<span className="model-cap-badge is-vision">
													<Eye
														size={10}
														strokeWidth={1.65}
														aria-hidden="true"
													/>
													视觉
												</span>
											)}
											<span
												className="model-cap-badge is-context"
												title="上下文窗口"
											>
												{formatTokenCount(m.contextWindow)}
											</span>
											{m.source === "discovered" && (
												<span className="model-cap-badge is-ok">
													已发现
												</span>
											)}
											{m.source === "default" && (
												<span className="model-cap-badge">
													推荐
												</span>
											)}
										</span>
									</div>
									<span className="pv-model-row-meta">{m.id}</span>
								</div>
								<div className="pv-model-row-actions">
									<button
										type="button"
										className={`pv-star-btn${
											pinned ? " is-starred" : ""
										}`}
										aria-pressed={pinned}
										aria-label={
											pinned
												? `取消置顶 ${m.name || m.id}`
												: `置顶 ${m.name || m.id}`
										}
										title={
											pinned
												? "取消置顶"
												: "置顶到输入框模型选择器"
										}
										onClick={() => handleTogglePin(modelKey)}
									>
										<Star
											size={14}
											strokeWidth={1.65}
											fill={pinned ? "currentColor" : "none"}
											aria-hidden="true"
										/>
									</button>
									<button
										type="button"
										className="btn-icon pv-model-icon-btn"
										title="调整上下文 / 输出上限与能力"
										aria-label={`调整模型 ${m.name || m.id} 参数`}
										aria-expanded={isEditing}
										onClick={() => startEditModel(m)}
									>
										<SlidersHorizontal
											size={14}
											strokeWidth={1.65}
											aria-hidden="true"
										/>
									</button>
									<button
										type="button"
										role="switch"
										aria-checked={m.enabled}
										aria-label={`${
											m.enabled ? "停用" : "启用"
										}模型 ${m.name || m.id}`}
										className={`ui-switch ui-switch-sm${
											m.enabled ? " on" : ""
										}`}
										data-model-toggle={`${activeProviderId}::${m.id}`}
										disabled={togglingModelId === toggleKey}
										onClick={() => {
											void handleToggleModel(m);
										}}
									/>
								</div>
							</div>

							{isEditing && (
								<div className="pv-model-editor">
									<div className="pv-model-editor-grid">
										<label className="form-field">
											<span>显示名称</span>
											<input
												className="input-control"
												value={editModelName}
												onChange={(e) =>
													setEditModelName(e.target.value)
												}
												placeholder="显示名称"
											/>
										</label>
										<label className="form-field">
											<span>上下文窗口（0=默认）</span>
											<input
												type="number"
												min={0}
												className="input-control"
												value={editModelCtx}
												onChange={(e) =>
													setEditModelCtx(e.target.value)
												}
												title="上下文窗口，填 0 跟随服务端动态默认"
											/>
										</label>
										<label className="form-field">
											<span>输出上限（0=默认）</span>
											<input
												type="number"
												min={0}
												className="input-control"
												value={editModelMaxOut}
												onChange={(e) =>
													setEditModelMaxOut(e.target.value)
												}
												title="最大输出 Token，填 0 跟随服务端动态默认"
											/>
										</label>
										<div className="form-field">
											<span>能力标记</span>
											<span
												style={{
													display: "flex",
													alignItems: "center",
													gap: 10,
													minHeight: 32,
												}}
											>
												<label className="pv-model-editor-check">
													<input
														type="checkbox"
														checked={editModelReasoning}
														onChange={(e) =>
															setEditModelReasoning(
																e.target.checked,
															)
														}
													/>
													推理
												</label>
												<label className="pv-model-editor-check">
													<input
														type="checkbox"
														checked={editModelVision}
														onChange={(e) =>
															setEditModelVision(
																e.target.checked,
															)
														}
													/>
													视觉
												</label>
											</span>
										</div>
									</div>
									<div className="mono-sm">
										提示：上下文窗口或最大输出填 0
										表示跟随服务端动态默认。
									</div>
									<div className="pv-model-editor-actions">
										{!m.inCatalog && (
											<button
												type="button"
												className="btn-xs"
												onClick={() => {
													void handleDeleteModel(m);
												}}
											>
												移除自定义模型
											</button>
										)}
										<button
											type="button"
											className="btn-secondary btn-xs"
											onClick={() => setEditingModelId(null)}
										>
											取消
										</button>
										<button
											type="button"
											className="btn-primary btn-xs"
											disabled={savingModelId === m.id}
											onClick={() => {
												void handleSaveModelEdit(m);
											}}
										>
											{savingModelId === m.id
												? "保存中..."
												: "保存参数"}
										</button>
									</div>
								</div>
							)}
						</div>
					);
				})
			)}
		</div>
	);
}
