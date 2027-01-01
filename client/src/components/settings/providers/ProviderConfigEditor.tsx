import type { ProviderSummary } from "../../../types";
import {
	CUSTOM_DRAFT_ID,
	EMPTY_MODELS,
	resolveProviderStatus,
} from "./provider-helpers";
import { ProviderAdvancedSettings } from "./ProviderAdvancedSettings";
import { ProviderCredentialForm } from "./ProviderCredentialForm";
import { ProviderModelManager } from "./ProviderModelManager";
import type { ProviderCredentialsController } from "./useProviderCredentials";
import type { ProviderModelsController } from "./useProviderModels";

interface Props {
	activeProvider: ProviderSummary;
	credentials: ProviderCredentialsController;
	models: ProviderModelsController;
}

export function ProviderConfigEditor({ activeProvider, credentials, models }: Props) {
	const activeIsDraft = activeProvider.id === CUSTOM_DRAFT_ID;
	const activeProviderStatus = resolveProviderStatus(activeProvider, credentials.activeProbe);
	const providerModels = activeProvider.models ?? EMPTY_MODELS;
	const enabledModelCount = providerModels.filter((m) => m.enabled).length;

	return (
		<div className="pv-accordion-body" id={`pv-accordion-body-${activeProvider.id}`}>
			{/* Connection credentials */}
			<ProviderCredentialForm
				activeProvider={activeProvider}
				activeProviderStatus={activeProviderStatus}
				activeProbe={credentials.activeProbe}
				activeFetchNote={credentials.activeFetchNote}
				activeIsDraft={activeIsDraft}
				pvKey={credentials.pvKey}
				setPvKey={credentials.setPvKey}
				setKeyEdited={credentials.setKeyEdited}
				revealKey={credentials.revealKey}
				onToggleRevealKey={credentials.handleToggleRevealKey}
				savingPv={credentials.savingPv}
				testingProviderId={credentials.testingProviderId}
				pvBaseUrl={credentials.pvBaseUrl}
				probeMetaParts={credentials.probeMetaParts}
				onSubmit={credentials.handleQuickSetup}
				onTestProvider={credentials.handleTestProvider}
			/>

			{/* Advanced connection settings (collapsed by default) */}
			<ProviderAdvancedSettings
				advancedOpen={credentials.advancedOpen}
				setAdvancedOpen={credentials.setAdvancedOpen}
				pvDisplayName={credentials.pvDisplayName}
				setPvDisplayName={credentials.setPvDisplayName}
				pvBaseUrl={credentials.pvBaseUrl}
				setPvBaseUrl={credentials.setPvBaseUrl}
				pvApi={credentials.pvApi}
				setPvApi={credentials.setPvApi}
				headersText={credentials.headersText}
				setHeadersText={credentials.setHeadersText}
				activeIsDraft={activeIsDraft}
				activeProviderId={activeProvider.id}
			/>

			{/* Model management */}
			<ProviderModelManager
				activeProvider={activeProvider}
				activeIsDraft={activeIsDraft}
				providerModels={providerModels}
				enabledModelCount={enabledModelCount}
				fetchingModels={credentials.fetchingModels}
				onFetchModels={credentials.handleFetchModels}
				models={models}
			/>
		</div>
	);
}
