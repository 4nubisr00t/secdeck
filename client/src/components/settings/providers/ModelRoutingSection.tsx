import { useEffect, useMemo, useState } from "react";
import { Brain, Route, Zap } from "lucide-react";
import { api } from "../../../api";
import type {
	ModelInfo,
	ModelTierRouting,
	ProviderSummary,
} from "../../../types";
import { formatRouteCapability } from "./provider-helpers";

interface Props {
	providers: ProviderSummary[];
	models: ModelInfo[];
	modelRouting: ModelTierRouting;
	setModelRouting: (routing: ModelTierRouting) => void;
	showToast: (msg: string) => void;
}

export function ModelRoutingSection({
	providers,
	models,
	modelRouting,
	setModelRouting,
	showToast,
}: Props) {
	// ── Top compact routing strip (auto-save) ──────────────────────────────
	const [routingReasoning, setRoutingReasoning] = useState(modelRouting.reasoningModel || "");
	const [routingFast, setRoutingFast] = useState(modelRouting.fastModel || "");
	const [routingBusy, setRoutingBusy] = useState(false);
	const [routingNote, setRoutingNote] = useState("自动保存");

	useEffect(() => {
		setRoutingReasoning(modelRouting.reasoningModel || "");
		setRoutingFast(modelRouting.fastModel || "");
	}, [modelRouting.reasoningModel, modelRouting.fastModel]);

	const authenticatedModels = useMemo(
		() => models.filter((m) => m.hasAuth === true),
		[models],
	);

	const reasoningRouteModels = useMemo(
		() => authenticatedModels.filter((m) => m.reasoning === true),
		[authenticatedModels],
	);

	const routingReasoningCurrent = useMemo(
		() => models.find((m) => `${m.provider}::${m.id}` === routingReasoning) || null,
		[models, routingReasoning],
	);
	const routingFastCurrent = useMemo(
		() => models.find((m) => `${m.provider}::${m.id}` === routingFast) || null,
		[models, routingFast],
	);

	const reasoningRouteInOptions = reasoningRouteModels.some(
		(m) => `${m.provider}::${m.id}` === routingReasoning,
	);
	const showLegacyReasoningOption = Boolean(routingReasoning && !reasoningRouteInOptions);
	const reasoningRouteInvalid = Boolean(routingReasoning && !reasoningRouteInOptions);
	const legacyReasoningName = routingReasoningCurrent
		? `${routingReasoningCurrent.name || routingReasoningCurrent.id}（${routingReasoningCurrent.provider}）`
		: routingReasoning;
	const legacyReasoningOptionLabel =
		routingReasoningCurrent && routingReasoningCurrent.reasoning !== true
			? `[当前·不支持推理] ${routingReasoningCurrent.name || routingReasoningCurrent.id}（${routingReasoningCurrent.provider}）`
			: `[当前·不可用] ${legacyReasoningName}`;

	function providerDisplayLabel(providerId: string): string {
		const hit = providers.find((p) => p.id === providerId);
		return hit?.displayName || providerId;
	}

	function modelRouteLabel(model: ModelInfo | null, value: string): string {
		if (!value) return "跟随当前会话默认";
		if (!model) return value;
		return `${model.name || model.id}（${providerDisplayLabel(model.provider)}）`;
	}

	function modelRouteSubtitle(model: ModelInfo | null, value: string): string {
		if (!value) return "未指定，跟随当前会话默认模型";
		if (!model) return "当前保存值不在可用模型列表中，请重新选择";
		return `${providerDisplayLabel(model.provider)} · ${formatRouteCapability(model)}`;
	}

	// ── Routing auto-save ──────────────────────────────────────────────────
	async function handleRoutingChange(kind: "reasoning" | "fast", value: string) {
		if (routingBusy) return;
		const prevReasoning = routingReasoning;
		const prevFast = routingFast;
		const nextReasoning = kind === "reasoning" ? value : prevReasoning;
		const nextFast = kind === "fast" ? value : prevFast;
		if (kind === "reasoning") setRoutingReasoning(value);
		else setRoutingFast(value);

		const picked = authenticatedModels.find((m) => `${m.provider}::${m.id}` === value);
		const pickedLabel = value
			? picked
				? `${picked.name || picked.id}（${providerDisplayLabel(picked.provider)}）`
				: value
			: "跟随当前会话默认";

		setRoutingBusy(true);
		setRoutingNote("保存中...");
		try {
			const res = await api.saveModelRouting({
				...modelRouting,
				reasoningModel: nextReasoning,
				fastModel: nextFast,
			});
			setModelRouting(res.modelRouting);
			setRoutingNote("已自动保存");
			showToast(
				`${kind === "reasoning" ? "深度推理模型" : "快速轻量模型"}已切换：${pickedLabel}`,
			);
		} catch (err) {
			setRoutingReasoning(prevReasoning);
			setRoutingFast(prevFast);
			setRoutingNote("保存失败");
			showToast(`保存路由失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setRoutingBusy(false);
		}
	}

	return (
		<>
			{/* ── Compact routing strip (auto-save) ─────────────────────────── */}
			<div className="pv-section-head">
				<div className="pv-section-title">
					<Route size={14} strokeWidth={1.65} aria-hidden="true" />
					<span>智能模型路由</span>
				</div>
				<span className="pv-routing-note" role="status" aria-live="polite">
					{routingBusy ? "保存中..." : routingNote}
				</span>
			</div>

			<section
				className="pv-routing-strip"
				id="modelTierRoutingCard"
				aria-label="智能模型路由"
			>
				<label className="pv-routing-field">
					<span className="pv-routing-label">
						<Brain size={12} strokeWidth={1.65} aria-hidden="true" />
						深度推理模型
					</span>
					<select
						id="routingReasoningSelect"
						className="pv-routing-select"
						value={routingReasoning}
						disabled={routingBusy}
						aria-label="深度推理模型"
						title={modelRouteLabel(routingReasoningCurrent, routingReasoning)}
						onChange={(e) => {
							void handleRoutingChange("reasoning", e.target.value);
						}}
					>
						<option value="">跟随当前会话默认</option>
						{showLegacyReasoningOption && (
							<option value={routingReasoning}>
								{legacyReasoningOptionLabel}
							</option>
						)}
						{reasoningRouteModels.map((m) => (
							<option
								key={`r::${m.provider}::${m.id}`}
								value={`${m.provider}::${m.id}`}
							>
								{m.name || m.id}
							</option>
						))}
					</select>
					<span
						className="pv-routing-sub"
						title={modelRouteLabel(routingReasoningCurrent, routingReasoning)}
					>
						{modelRouteSubtitle(routingReasoningCurrent, routingReasoning)}
					</span>
					{reasoningRouteInvalid && (
						<span
							className="pv-routing-warning"
							role="alert"
							style={{ color: "var(--amber)" }}
						>
							当前深度推理路由指向
							{routingReasoningCurrent &&
							routingReasoningCurrent.reasoning !== true
								? "不支持推理"
								: "不可用"}
							的模型，请改选支持推理的模型。
						</span>
					)}
				</label>

				<label className="pv-routing-field">
					<span className="pv-routing-label">
						<Zap size={12} strokeWidth={1.65} aria-hidden="true" />
						快速轻量模型
					</span>
					<select
						id="routingFastSelect"
						className="pv-routing-select"
						value={routingFast}
						disabled={routingBusy}
						aria-label="快速轻量模型"
						title={modelRouteLabel(routingFastCurrent, routingFast)}
						onChange={(e) => {
							void handleRoutingChange("fast", e.target.value);
						}}
					>
						<option value="">跟随当前会话默认</option>
						{routingFast &&
							!authenticatedModels.some(
								(m) => `${m.provider}::${m.id}` === routingFast,
							) && (
								<option value={routingFast}>
									{`[当前·不可用] ${routingFast}`}
								</option>
							)}
						{authenticatedModels.map((m) => (
							<option
								key={`f::${m.provider}::${m.id}`}
								value={`${m.provider}::${m.id}`}
							>
								{m.name || m.id}
							</option>
						))}
					</select>
					<span
						className="pv-routing-sub"
						title={modelRouteLabel(routingFastCurrent, routingFast)}
					>
						{modelRouteSubtitle(routingFastCurrent, routingFast)}
					</span>
				</label>
			</section>
		</>
	);
}
