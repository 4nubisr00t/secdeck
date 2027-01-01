import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Check, ChevronDown, ChevronRight, X } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ModelInfo, ThinkingLevel } from "../../types";
import {
	THINKING_EFFORT_OPTIONS,
	buildModelGroups,
	effortOption,
	flattenGroups,
	modelKey,
	normalizeEffortLevel,
	shouldShowModelSearch,
	type ModelPickerGroup,
} from "./modelPickerUtils";

export type ModelPickerPane = "root" | "model" | "effort";
export interface ModelPickerHandle {
	open: (pane?: ModelPickerPane) => void;
	close: () => void;
}
export interface ModelPickerPopoverProps {
	models: ModelInfo[];
	currentProvider: string | null;
	currentModelId: string | null;
	onSelect: (provider: string, modelId: string) => void;
	onManageProviders: () => void;
	thinkingLevel?: ThinkingLevel;
	onSelectThinking?: (level: ThinkingLevel) => void;
}

export const ModelPickerPopover = forwardRef<ModelPickerHandle, ModelPickerPopoverProps>(function ModelPickerPopover(
	{ models, currentProvider, currentModelId, onSelect, onManageProviders, thinkingLevel, onSelectThinking },
	ref,
) {
	const providers = useWorkbenchStore((s) => s.providers);
	const providerNameMap = useMemo(() => {
		const map = new Map<string, string>();
		for (const provider of providers) if (provider.id && provider.displayName) map.set(provider.id, provider.displayName);
		return map;
	}, [providers]);
	const availableModels = useMemo(() => models.filter((m) => m.hasAuth === true), [models]);
	const currentModel = useMemo(
		() =>
			(currentProvider &&
				currentModelId &&
				(models.find((m) => m.provider === currentProvider && m.id === currentModelId) ||
					availableModels.find((m) => m.provider === currentProvider && m.id === currentModelId))) ||
			null,
		[models, availableModels, currentProvider, currentModelId],
	);
	const hasSelection = Boolean(currentProvider && currentModelId);
	const canEffort = currentModel?.reasoning === true && typeof onSelectThinking === "function";
	const activeEffort = normalizeEffortLevel(thinkingLevel);
	const effortIndex = Math.max(0, THINKING_EFFORT_OPTIONS.findIndex((item) => item.value === activeEffort));
	const showSearch = shouldShowModelSearch(availableModels.length);
	const triggerName = currentModel ? currentModel.name || currentModel.id : hasSelection ? `${currentProvider}/${currentModelId}` : "请选择模型";
	const allGroups = useMemo(() => buildModelGroups(availableModels, providerNameMap, ""), [availableModels, providerNameMap]);
	const allFlat = useMemo(() => flattenGroups(allGroups), [allGroups]);
	const selectedIndex = useMemo(() => allFlat.findIndex((m) => m.provider === currentProvider && m.id === currentModelId), [allFlat, currentProvider, currentModelId]);

	const [open, setOpen] = useState(false);
	const [pane, setPane] = useState<ModelPickerPane>("root");
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [activeEffortIndex, setActiveEffortIndex] = useState(effortIndex);
	const containerRef = useRef<HTMLDivElement | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const searchRef = useRef<HTMLInputElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const highlightSourceRef = useRef<"keyboard" | "mouse" | "open">("open");
	const returnFocusRef = useRef<"model" | "effort">("model");

	const groups = useMemo(() => buildModelGroups(availableModels, providerNameMap, query), [availableModels, providerNameMap, query]);
	const flatModels = useMemo(() => flattenGroups(groups), [groups]);
	const indexByKey = useMemo(() => new Map(flatModels.map((m, idx) => [modelKey(m), idx])), [flatModels]);

	function closePopover(restoreFocus: boolean) {
		setOpen(false);
		setQuery("");
		if (restoreFocus) triggerRef.current?.focus();
	}
	function focusIn(selector: string) {
		window.setTimeout(() => containerRef.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }), 0);
	}
	function scrollActiveIntoView() {
		const list = listRef.current;
		if (!list) return;
		list.querySelector<HTMLElement>(`.model-picker-option[data-model-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
	}
	function enterPane(target: ModelPickerPane) {
		setQuery("");
		highlightSourceRef.current = "open";
		setPane(target);
		if (target === "model") setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
		if (target === "effort") setActiveEffortIndex(effortIndex);
	}
	function openPane(next?: ModelPickerPane) {
		enterPane(next ?? (hasSelection ? "root" : "model"));
		setOpen(true);
	}
	useImperativeHandle(ref, () => ({ open: (next) => openPane(next), close: () => closePopover(true) }));

	useEffect(() => {
		if (!open) return;
		const onOutside = (ev: MouseEvent) => {
			if (containerRef.current && !containerRef.current.contains(ev.target as Node)) closePopover(false);
		};
		document.addEventListener("mousedown", onOutside);
		return () => document.removeEventListener("mousedown", onOutside);
	}, [open]);
	useEffect(() => {
		if (open) setActiveIndex((idx) => (flatModels.length === 0 ? 0 : Math.min(Math.max(idx, 0), flatModels.length - 1)));
	}, [open, flatModels.length]);
	useEffect(() => {
		if (open && pane === "model" && highlightSourceRef.current !== "mouse") scrollActiveIntoView();
	}, [open, pane, activeIndex, query, showSearch]);
	useEffect(() => {
		if (!open) return;
		if (pane === "model") {
			if (showSearch) searchRef.current?.focus();
			else focusIn(".model-picker-option.is-active");
		} else if (pane === "effort") focusIn(`[data-effort-index="${effortIndex}"]`);
		else triggerRef.current?.focus();
	}, [open, pane, showSearch, effortIndex]);

	function returnToRoot() {
		setQuery("");
		highlightSourceRef.current = "open";
		setPane("root");
		focusIn(`[data-root-row="${returnFocusRef.current}"]`);
	}
	function chooseModel(model: ModelInfo) {
		onSelect(model.provider, model.id);
		closePopover(true);
	}
	function chooseEffort(level: (typeof THINKING_EFFORT_OPTIONS)[number]["value"]) {
		onSelectThinking?.(level);
		closePopover(true);
	}
	function handleManage() {
		closePopover(false);
		onManageProviders();
	}
	function handleKeyDown(ev: ReactKeyboardEvent<HTMLDivElement>) {
		if (!open) return;
		const key = ev.key;
		const back = key === "Escape" || (key === "Tab" && ev.shiftKey);
		if (pane === "root") {
			if (key === "ArrowDown" || key === "ArrowUp") {
				ev.preventDefault();
				const rows = [...(containerRef.current?.querySelectorAll<HTMLElement>("[data-root-row]") ?? [])];
				if (!rows.length) return;
				const current = rows.indexOf(document.activeElement as HTMLElement);
				rows[key === "ArrowDown" ? (current + 1) % rows.length : (current - 1 + rows.length) % rows.length]?.focus();
			} else if (back) {
				ev.preventDefault();
				closePopover(true);
			}
			return;
		}
		if (pane === "effort") {
			if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
				ev.preventDefault();
				const len = THINKING_EFFORT_OPTIONS.length;
				const next = key === "Home" ? 0 : key === "End" ? len - 1 : key === "ArrowDown" ? (activeEffortIndex + 1) % len : (activeEffortIndex - 1 + len) % len;
				setActiveEffortIndex(next);
				focusIn(`[data-effort-index="${next}"]`);
			} else if (key === "Enter" || (key === "Tab" && !ev.shiftKey)) {
				ev.preventDefault();
				const option = THINKING_EFFORT_OPTIONS[activeEffortIndex];
				if (option) chooseEffort(option.value);
			} else if (back) {
				ev.preventDefault();
				returnToRoot();
			}
			return;
		}
		if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
			ev.preventDefault();
			if (!flatModels.length) return;
			highlightSourceRef.current = "keyboard";
			setActiveIndex((idx) => (key === "Home" ? 0 : key === "End" ? flatModels.length - 1 : key === "ArrowDown" ? (idx + 1) % flatModels.length : (idx - 1 + flatModels.length) % flatModels.length));
		} else if (key === "Enter" || (key === "Tab" && !ev.shiftKey)) {
			ev.preventDefault();
			const chosen = flatModels[activeIndex];
			if (chosen) chooseModel(chosen);
		} else if (back) {
			ev.preventDefault();
			returnToRoot();
		}
	}

	const modelRows = (group: ModelPickerGroup) =>
		group.models.map((model) => {
			const key = modelKey(model);
			const idx = indexByKey.get(key) ?? 0;
			const selected = currentProvider === model.provider && currentModelId === model.id;
			const activate = () => {
				if (activeIndex === idx) return;
				highlightSourceRef.current = "mouse";
				setActiveIndex(idx);
			};
			return (
				<button
					key={key}
					id={`model-option-${idx}`}
					type="button"
					role="option"
					aria-selected={selected}
					title={`${model.provider}/${model.id}`}
					data-model-index={idx}
					data-model-key={key}
					className={`model-picker-option${idx === activeIndex ? " is-active" : ""}${selected ? " is-selected" : ""}`}
					onMouseMove={activate}
					onMouseEnter={activate}
					onClick={() => chooseModel(model)}
				>
					<span className="model-picker-option-name">{model.name || model.id}</span>
					{selected && <Check className="model-picker-check" size={14} strokeWidth={2} aria-hidden="true" />}
				</button>
			);
		});

	return (
		<div ref={containerRef} className="model-picker-root" onKeyDown={handleKeyDown}>
			<button
				ref={triggerRef}
				id="btnModelPickerTrigger"
				type="button"
				className="model-trigger-btn"
				aria-haspopup="menu"
				aria-expanded={open}
				title={`${triggerName}${currentModel ? `（${currentModel.provider}/${currentModel.id}）` : ""}`}
				onClick={() => (open ? closePopover(true) : openPane(hasSelection ? "root" : "model"))}
			>
				<span className="model-trigger-name">{triggerName}</span>
				{currentModel?.reasoning === true && <span className="model-trigger-effort">{effortOption(activeEffort).short}</span>}
				<ChevronDown className="model-trigger-caret" size={12} strokeWidth={1.8} aria-hidden="true" />
			</button>
			{open && (
				<div
					id="modelPickerPopover"
					className="model-picker-popover"
					data-pane={pane}
					role={pane === "model" ? "listbox" : "menu"}
					aria-label={pane === "model" ? "模型列表" : pane === "effort" ? "推理等级" : "模型菜单"}
				>
					{pane === "root" && (
						<div className="model-picker-pane">
							<button type="button" className="model-picker-root-row" data-root-row="model" onClick={() => { returnFocusRef.current = "model"; enterPane("model"); }}>
								<span>模型</span><span className="model-picker-root-value">{triggerName}</span><ChevronRight size={14} strokeWidth={1.7} aria-hidden="true" />
							</button>
							{canEffort && (
								<button type="button" className="model-picker-root-row" data-root-row="effort" onClick={() => { returnFocusRef.current = "effort"; enterPane("effort"); }}>
									<span>推理等级</span><span className="model-picker-root-value">{effortOption(activeEffort).label}</span><ChevronRight size={14} strokeWidth={1.7} aria-hidden="true" />
								</button>
							)}
							<div className="model-picker-sep" />
							<button type="button" className="model-picker-root-row is-manage" data-root-row="manage" id="modelRootManage" onClick={handleManage}>
								管理模型提供商…
							</button>
						</div>
					)}
					{pane === "effort" && (
						<div className="model-picker-pane">
							<button type="button" className="model-picker-back" onClick={returnToRoot}>‹ 推理等级</button>
							{THINKING_EFFORT_OPTIONS.map((option, idx) => {
								const selected = activeEffort === option.value;
								return (
									<button
										key={option.value}
										id={`effort-option-${option.value}`}
										type="button"
										role="menuitemradio"
										aria-checked={selected}
										data-effort-index={idx}
										data-effort-value={option.value}
										className={`model-picker-option model-picker-effort-option${idx === activeEffortIndex ? " is-active" : ""}${selected ? " is-selected" : ""}`}
										onMouseMove={() => { highlightSourceRef.current = "mouse"; setActiveEffortIndex(idx); }}
										onClick={() => chooseEffort(option.value)}
									>
										<span className="model-picker-option-name">{option.label}</span>
										{selected && <Check className="model-picker-check" size={14} strokeWidth={2} aria-hidden="true" />}
									</button>
								);
							})}
						</div>
					)}
					{pane === "model" && (
						<div className="model-picker-pane">
							{showSearch && (
								<div className="model-picker-search">
									<input
										ref={searchRef}
										id="modelPickerSearch"
										type="search"
										value={query}
										placeholder="搜索模型"
										aria-label="搜索模型"
										autoComplete="off"
										spellCheck={false}
										onChange={(ev) => {
											highlightSourceRef.current = "keyboard";
											setQuery(ev.target.value);
											setActiveIndex(0);
										}}
									/>
									{query && (
										<button
											type="button"
											id="modelPickerSearchClear"
											className="model-picker-search-clear"
											aria-label="清空搜索"
											onClick={() => {
												highlightSourceRef.current = "keyboard";
												setQuery("");
												setActiveIndex(0);
												searchRef.current?.focus();
											}}
										>
											<X size={12} strokeWidth={1.9} aria-hidden="true" />
										</button>
									)}
								</div>
							)}
							<div ref={listRef} id="modelPickerList" className="model-picker-list" role="presentation">
								{groups.length === 0 ? (
									<div className="model-picker-empty">{availableModels.length === 0 ? "暂无可用模型，请先在模型提供商中配置。" : "未找到匹配的模型"}</div>
								) : (
									groups.map((group) => (
										<div key={group.provider} className="model-picker-group">
											<div className="model-picker-group-label">{group.label}</div>
											{modelRows(group)}
										</div>
									))
								)}
							</div>
							{availableModels.length === 0 && (
								<div className="model-picker-footer">
									<button type="button" className="model-popover-manage" onClick={handleManage}>管理模型提供商…</button>
								</div>
							)}
						</div>
					)}
				</div>
			)}
		</div>
	);
});
