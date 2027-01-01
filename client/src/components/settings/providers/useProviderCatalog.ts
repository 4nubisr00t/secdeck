import { useEffect, useMemo, useState } from "react";
import type { ProviderSummary } from "../../../types";
import {
	CUSTOM_DRAFT_ID,
	isProviderConfigured,
	makeDraftCustomProvider,
} from "./provider-helpers";

export function useProviderCatalog(providers: ProviderSummary[]) {
	const [expandedProviderId, setExpandedProviderId] = useState<string | null>(null);
	const [pendingProviderId, setPendingProviderId] = useState<string | null>(null);
	const [pendingCustom, setPendingCustom] = useState(false);
	const [confirmDeleteProviderId, setConfirmDeleteProviderId] = useState<string | null>(null);
	const [scrollTarget, setScrollTarget] = useState<{ id: string; nonce: number } | null>(null);

	const draftCustomProvider = useMemo<ProviderSummary | null>(
		() => (pendingCustom ? makeDraftCustomProvider() : null),
		[pendingCustom],
	);

	const visibleProviders = useMemo(() => {
		const ordered = providers.filter((p) =>
			Boolean(
				isProviderConfigured(p) ||
					(p.id === pendingProviderId && !pendingCustom),
			),
		);
		return draftCustomProvider ? [draftCustomProvider, ...ordered] : ordered;
	}, [providers, pendingProviderId, pendingCustom, draftCustomProvider]);

	const activeProvider = useMemo<ProviderSummary | null>(() => {
		if (!expandedProviderId) return null;
		if (expandedProviderId === CUSTOM_DRAFT_ID) {
			return pendingCustom ? draftCustomProvider : null;
		}
		return providers.find((p) => p.id === expandedProviderId) || null;
	}, [expandedProviderId, providers, pendingCustom, draftCustomProvider]);

	// Scroll the freshly selected provider card into view.
	useEffect(() => {
		if (!scrollTarget) return;
		const timer = window.setTimeout(() => {
			const el = document.getElementById(`pv-accordion-${scrollTarget.id}`);
			if (el && typeof el.scrollIntoView === "function") {
				el.scrollIntoView({ block: "nearest", behavior: "smooth" });
			}
		}, 0);
		return () => window.clearTimeout(timer);
	}, [scrollTarget]);

	function handleToggleExpand(providerId: string) {
		setConfirmDeleteProviderId(null);
		setExpandedProviderId((prev) => (prev === providerId ? null : providerId));
	}

	return {
		expandedProviderId,
		setExpandedProviderId,
		pendingProviderId,
		setPendingProviderId,
		pendingCustom,
		setPendingCustom,
		confirmDeleteProviderId,
		setConfirmDeleteProviderId,
		scrollTarget,
		setScrollTarget,
		draftCustomProvider,
		visibleProviders,
		activeProvider,
		handleToggleExpand,
	};
}

export type ProviderCatalogController = ReturnType<typeof useProviderCatalog>;
