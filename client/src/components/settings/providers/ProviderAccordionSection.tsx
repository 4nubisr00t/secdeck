import { Layers, Plug } from "lucide-react";
import { ProviderAccordionRow } from "./ProviderAccordionRow";
import type { ProviderCatalogController } from "./useProviderCatalog";
import type { ProviderCredentialsController } from "./useProviderCredentials";
import type { ProviderModelsController } from "./useProviderModels";

interface Props {
	catalog: ProviderCatalogController;
	credentials: ProviderCredentialsController;
	models: ProviderModelsController;
}

export function ProviderAccordionSection({ catalog, credentials, models }: Props) {
	const { visibleProviders, expandedProviderId, activeProvider } = catalog;
	return (
		<section aria-label="已配置提供商">
			<div className="pv-section-head">
				<div>
					<div className="pv-section-title">
						<Layers size={14} strokeWidth={1.65} aria-hidden="true" />
						<span>已配置提供商</span>
						<span className="pv-section-count">{visibleProviders.length}</span>
					</div>
					<div className="pv-section-sub">
						点击「配置」展开连接与模型管理，一次仅展开一张卡片。
					</div>
				</div>
			</div>

			{visibleProviders.length === 0 ? (
				<div className="pv-empty-card">
					<span className="pv-empty-icon" aria-hidden="true">
						<Plug size={16} strokeWidth={1.65} />
					</span>
					<div>
						<div className="pv-empty-title">还没有配置任何提供商</div>
						<div className="pv-empty-desc">
							从下方精选入口选择一家，粘贴 API Key 即可一键完成连接、测速与模型拉取。
						</div>
					</div>
				</div>
			) : (
				<div className="pv-accordion-list">
					{visibleProviders.map((p) => (
						<ProviderAccordionRow
							key={p.id}
							provider={p}
							isExpanded={expandedProviderId === p.id}
							activeProvider={activeProvider}
							catalog={catalog}
							credentials={credentials}
							models={models}
						/>
					))}
				</div>
			)}
		</section>
	);
}
