import { useMemo, useState } from "react";
import type * as React from "react";
import { api } from "../../../api";
import { useWorkbenchStore } from "../../../stores/useWorkbenchStore";
import type {
	ModelInfo,
	ProviderModelView,
	ProviderSummary,
} from "../../../types";
import { EMPTY_MODELS } from "./provider-helpers";
import type { ModelFilterMode } from "./provider-helpers";

interface UseProviderModelsArgs {
	activeProvider: ProviderSummary | null;
	setProvidersAndModels: (providers: ProviderSummary[], models: ModelInfo[]) => void;
	showToast: (msg: string) => void;
}

export function useProviderModels({
	activeProvider,
	setProvidersAndModels,
	showToast,
}: UseProviderModelsArgs) {
	// Pinned models live in the global workbench store (parallel W1-A contract).
	const pinnedModels = useWorkbenchStore((s) => s.pinnedModels);
	const togglePinnedModel = useWorkbenchStore((s) => s.togglePinnedModel);

	const pinnedSet = useMemo(
		() => new Set(Array.isArray(pinnedModels) ? pinnedModels : []),
		[pinnedModels],
	);

	const providerModels = activeProvider?.models ?? EMPTY_MODELS;

	// ── Models list filtering & editing ────────────────────────────────────
	const [modelSearch, setModelSearch] = useState("");
	const [modelFilter, setModelFilter] = useState<ModelFilterMode>("all");
	const [manualAddOpen, setManualAddOpen] = useState(false);
	const [newModelId, setNewModelId] = useState("");
	const [newModelName, setNewModelName] = useState("");
	const [newModelCtx, setNewModelCtx] = useState("0");
	const [newModelMaxOut, setNewModelMaxOut] = useState("0");
	const [newModelReasoning, setNewModelReasoning] = useState(false);
	const [newModelVision, setNewModelVision] = useState(false);
	const [addingModel, setAddingModel] = useState(false);

	const [editingModelId, setEditingModelId] = useState<string | null>(null);
	const [editModelName, setEditModelName] = useState("");
	const [editModelCtx, setEditModelCtx] = useState("0");
	const [editModelMaxOut, setEditModelMaxOut] = useState("0");
	const [editModelReasoning, setEditModelReasoning] = useState(false);
	const [editModelVision, setEditModelVision] = useState(false);
	const [savingModelId, setSavingModelId] = useState<string | null>(null);
	const [togglingModelId, setTogglingModelId] = useState<string | null>(null);

	const filteredModels = useMemo(() => {
		const q = modelSearch.trim().toLowerCase();
		return providerModels.filter((m) => {
			if (modelFilter === "enabled" && !m.enabled) return false;
			if (modelFilter === "reasoning" && !m.reasoning) return false;
			if (modelFilter === "vision" && !m.vision) return false;
			if (q && !m.id.toLowerCase().includes(q) && !m.name.toLowerCase().includes(q)) return false;
			return true;
		});
	}, [providerModels, modelSearch, modelFilter]);

	function resetForProviderSwitch() {
		setEditingModelId(null);
		setManualAddOpen(false);
		setModelSearch("");
		setModelFilter("all");
	}

	// ── Model actions ──────────────────────────────────────────────────────
	async function handleToggleModel(m: ProviderModelView) {
		if (!activeProvider || togglingModelId) return;
		const providerId = activeProvider.id;
		const toggleKey = `${providerId}/${m.id}`;
		setTogglingModelId(toggleKey);
		try {
			const res = await api.toggleModel(providerId, m.id, !m.enabled);
			setProvidersAndModels(res.providers, res.models);
		} catch (err) {
			showToast(err instanceof Error ? err.message : "切换模型失败");
		} finally {
			setTogglingModelId(null);
		}
	}

	function startEditModel(m: ProviderModelView) {
		if (editingModelId === m.id) {
			setEditingModelId(null);
			return;
		}
		setEditingModelId(m.id);
		setEditModelName(m.name || m.id);
		setEditModelCtx(String(m.contextWindow ?? 0));
		setEditModelMaxOut(String(m.maxTokens ?? 0));
		setEditModelReasoning(Boolean(m.reasoning));
		setEditModelVision(Boolean(m.vision));
	}

	async function handleSaveModelEdit(m: ProviderModelView) {
		if (!activeProvider) return;
		const parsedCtx = Math.floor(Number(editModelCtx));
		const parsedMax = Math.floor(Number(editModelMaxOut));
		const contextWindow = Number.isFinite(parsedCtx) ? Math.max(0, parsedCtx) : 0;
		const maxTokens = Number.isFinite(parsedMax) ? Math.max(0, parsedMax) : 0;
		setSavingModelId(m.id);
		try {
			const res = await api.updateProviderModel(activeProvider.id, m.id, {
				displayName: editModelName.trim() || m.id,
				contextWindow,
				maxTokens,
				reasoning: editModelReasoning,
				vision: editModelVision,
			});
			setProvidersAndModels(res.providers, res.models);
			setEditingModelId(null);
			showToast(`已更新模型参数：${m.id}`);
		} catch (err) {
			showToast(`保存模型参数失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSavingModelId(null);
		}
	}

	async function handleDeleteModel(m: ProviderModelView) {
		if (!activeProvider) return;
		try {
			const res = await api.deleteProviderModel(activeProvider.id, m.id);
			setProvidersAndModels(res.providers, res.models);
			setEditingModelId(null);
			showToast(`已移除模型：${m.id}`);
		} catch (err) {
			showToast(`移除模型失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleAddManualModel(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (!activeProvider || addingModel) return;
		const id = newModelId.trim();
		if (!id) {
			showToast("请填写模型 ID");
			return;
		}
		const parsedCtx = Math.floor(Number(newModelCtx));
		const parsedMax = Math.floor(Number(newModelMaxOut));
		setAddingModel(true);
		try {
			const res = await api.addProviderModel(activeProvider.id, {
				modelId: id,
				displayName: newModelName.trim() || id,
				contextWindow: Number.isFinite(parsedCtx) ? Math.max(0, parsedCtx) : 0,
				maxTokens: Number.isFinite(parsedMax) ? Math.max(0, parsedMax) : 0,
				reasoning: newModelReasoning,
				vision: newModelVision,
				enabled: true,
			});
			setProvidersAndModels(res.providers, res.models);
			setNewModelId("");
			setNewModelName("");
			setNewModelCtx("0");
			setNewModelMaxOut("0");
			setNewModelReasoning(false);
			setNewModelVision(false);
			setManualAddOpen(false);
			showToast("已添加并启用模型");
		} catch (err) {
			showToast(`添加模型失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setAddingModel(false);
		}
	}

	function handleTogglePin(modelKey: string) {
		if (typeof togglePinnedModel === "function") {
			togglePinnedModel(modelKey);
		} else {
			showToast("置顶功能暂不可用");
		}
	}

	return {
		pinnedSet,
		providerModels,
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
		filteredModels,
		resetForProviderSwitch,
		handleToggleModel,
		startEditModel,
		handleSaveModelEdit,
		handleDeleteModel,
		handleAddManualModel,
		handleTogglePin,
	};
}

export type ProviderModelsController = ReturnType<typeof useProviderModels>;
