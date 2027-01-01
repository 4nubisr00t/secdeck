import type {
	ModelInfo,
	ModelTierRouting,
	ProviderSummary,
} from "../../types";
import { ModelRoutingSection } from "./providers/ModelRoutingSection";
import { ProviderAccordionSection } from "./providers/ProviderAccordionSection";
import { ProviderCatalogGrid } from "./providers/ProviderCatalogGrid";
import { CUSTOM_DRAFT_ID, isProviderConfigured } from "./providers/provider-helpers";
import { useProviderCatalog } from "./providers/useProviderCatalog";
import { useProviderCredentials } from "./providers/useProviderCredentials";
import { useProviderModels } from "./providers/useProviderModels";

interface Props {
	providers: ProviderSummary[];
	models: ModelInfo[];
	modelRouting: ModelTierRouting;
	setProvidersAndModels: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	setModelRouting: (routing: ModelTierRouting) => void;
	showToast: (msg: string) => void;
	onDirtyChange?: (dirty: boolean) => void;
}

export function ProvidersSettingsPanel({
	providers,
	models,
	modelRouting,
	setProvidersAndModels,
	setModelRouting,
	showToast,
	onDirtyChange,
}: Props) {
	const catalog = useProviderCatalog(providers);
	const modelManager = useProviderModels({
		activeProvider: catalog.activeProvider,
		setProvidersAndModels,
		showToast,
	});
	const credentials = useProviderCredentials({
		providers,
		models,
		activeProvider: catalog.activeProvider,
		expandedProviderId: catalog.expandedProviderId,
		setProvidersAndModels,
		showToast,
		onDirtyChange,
		resetModelEditing: modelManager.resetForProviderSwitch,
		setPendingCustom: catalog.setPendingCustom,
		setPendingProviderId: catalog.setPendingProviderId,
		setExpandedProviderId: catalog.setExpandedProviderId,
		setScrollTarget: catalog.setScrollTarget,
		setConfirmDeleteProviderId: catalog.setConfirmDeleteProviderId,
	});

	// ── Provider selection / accordion ─────────────────────────────────────
	function handlePickProvider(providerId: string) {
		catalog.setConfirmDeleteProviderId(null);
		if (providerId === CUSTOM_DRAFT_ID) {
			catalog.setPendingProviderId(null);
			catalog.setPendingCustom(true);
			catalog.setExpandedProviderId(CUSTOM_DRAFT_ID);
			credentials.clearProviderProbeState(CUSTOM_DRAFT_ID);
			catalog.setScrollTarget({ id: CUSTOM_DRAFT_ID, nonce: Date.now() });
			return;
		}
		const target = providers.find((p) => p.id === providerId);
		if (!target) {
			showToast("未找到该提供商预设");
			return;
		}
		catalog.setPendingCustom(false);
		catalog.setPendingProviderId(providerId);
		catalog.setExpandedProviderId(providerId);
		if (!isProviderConfigured(target)) {
			credentials.clearProviderProbeState(providerId);
		}
		catalog.setScrollTarget({ id: providerId, nonce: Date.now() });
	}

	return (
		<div className="secdeck-provider-panel">
			<ModelRoutingSection
				providers={providers}
				models={models}
				modelRouting={modelRouting}
				setModelRouting={setModelRouting}
				showToast={showToast}
			/>
			<ProviderAccordionSection
				catalog={catalog}
				credentials={credentials}
				models={modelManager}
			/>
			<ProviderCatalogGrid
				providers={providers}
				pendingCustom={catalog.pendingCustom}
				expandedProviderId={catalog.expandedProviderId}
				onPickProvider={handlePickProvider}
			/>
		</div>
	);
}
