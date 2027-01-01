import { useMemo, useState } from "react";
import {
	BadgeCheck,
	Check,
	ChevronDown,
	ChevronRight,
	Plus,
} from "lucide-react";
import type { ProviderSummary } from "../../../types";
import {
	CUSTOM_DRAFT_ID,
	FEATURED_ADD_CARDS,
	isProviderConfigured,
	providerBrandTone,
} from "./provider-helpers";
import { ProviderBrandGlyph } from "./ProviderBrandGlyph";

interface Props {
	providers: ProviderSummary[];
	pendingCustom: boolean;
	expandedProviderId: string | null;
	onPickProvider: (providerId: string) => void;
}

export function ProviderCatalogGrid({
	providers,
	pendingCustom,
	expandedProviderId,
	onPickProvider,
}: Props) {
	const [showMorePresets, setShowMorePresets] = useState(false);

	const otherCodingPlans = useMemo(
		() => providers.filter((p) => p.group === "coding-plan" && p.id !== "opencode-go"),
		[providers],
	);

	return (
		<section className="pv-add-section" aria-label="添加提供商">
			<div className="pv-section-head">
				<div>
					<div className="pv-section-title">
						<Plus size={14} strokeWidth={1.65} aria-hidden="true" />
						<span>添加提供商</span>
					</div>
					<div className="pv-section-sub">
						精选常用模型服务，点击卡片立即在上方展开配置。
					</div>
				</div>
			</div>

			<div className="pv-add-grid">
				{FEATURED_ADD_CARDS.map((card) => {
					const isCustomCard = card.id === CUSTOM_DRAFT_ID;
					const preset = isCustomCard
						? null
						: providers.find((p) => p.id === card.id) || null;
					const configured = preset ? isProviderConfigured(preset) : false;
					const isActive = isCustomCard
						? pendingCustom && expandedProviderId === CUSTOM_DRAFT_ID
						: expandedProviderId === card.id;
					return (
						<button
							key={card.id}
							type="button"
							id={`pvAddCard-${card.id}`}
							className={`pv-add-card${configured ? " is-configured" : ""}${
								isActive ? " is-active" : ""
							}`}
							aria-label={
								isCustomCard
									? "添加 自定义 OpenAI/Anthropic 兼容提供商"
									: `添加或配置 ${card.name}`
							}
							title={
								isCustomCard
									? "自定义 OpenAI/Anthropic 兼容端点"
									: `${card.name} · ${card.desc}`
							}
							onClick={() => onPickProvider(card.id)}
						>
							<span
								className="pv-add-card-icon"
								style={{ color: providerBrandTone(card.id) }}
								aria-hidden="true"
							>
								<ProviderBrandGlyph providerId={card.id} size={16} />
							</span>
							<span className="pv-add-card-body">
								<span className="pv-add-card-name">{card.name}</span>
								<span className="pv-add-card-desc">{card.desc}</span>
							</span>
							{configured && (
								<span className="pv-add-card-mark" title="已配置">
									<Check
										size={14}
										strokeWidth={1.9}
										aria-hidden="true"
									/>
								</span>
							)}
						</button>
					);
				})}
			</div>

			<div className="pv-more-presets">
				<button
					type="button"
					className="pv-more-toggle"
					aria-expanded={showMorePresets}
					onClick={() => setShowMorePresets((v) => !v)}
				>
					{showMorePresets ? (
						<ChevronDown size={13} strokeWidth={1.65} aria-hidden="true" />
					) : (
						<ChevronRight size={13} strokeWidth={1.65} aria-hidden="true" />
					)}
					<span>
						查看其他内置 Coding Plan 预设（百炼 / 智谱 / Kimi / 火山 /
						MiniMax 等）
					</span>
				</button>
				{showMorePresets && (
					<div className="pv-more-grid">
						{otherCodingPlans.length === 0 ? (
							<span className="mono-sm">暂无其他内置 Coding Plan 预设</span>
						) : (
							otherCodingPlans.map((p) => {
								const configured = isProviderConfigured(p);
								return (
									<button
										key={p.id}
										type="button"
										className={`pv-more-chip${
											configured ? " is-configured" : ""
										}`}
										title={p.hint || p.displayName}
										onClick={() => onPickProvider(p.id)}
									>
										<span
											style={{
												color: providerBrandTone(p.id),
												display: "inline-flex",
											}}
											aria-hidden="true"
										>
											<ProviderBrandGlyph
												providerId={p.id}
												size={13}
											/>
										</span>
										<span>{p.displayName}</span>
										{configured && (
											<BadgeCheck
												size={12}
												strokeWidth={1.65}
												color="var(--green)"
												aria-hidden="true"
											/>
										)}
									</button>
								);
							})
						)}
					</div>
				)}
			</div>
		</section>
	);
}
