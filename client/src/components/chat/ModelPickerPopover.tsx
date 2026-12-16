import { useEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";
import {
	ArrowRight,
	Brain,
	Check,
	ChevronsUpDown,
	Eye,
	Search,
	Settings2,
	Sparkles,
	Star,
} from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ModelInfo, ThinkingLevel } from "../../types";

export interface ModelPickerPopoverProps {
	models: ModelInfo[];
	currentProvider: string | null;
	currentModelId: string | null;
	onSelect: (provider: string, modelId: string) => void;
	onManageProviders: () => void;
	thinkingLevel?: ThinkingLevel;
	onSelectThinking?: (level: ThinkingLevel) => void;
}

interface ModelGroup {
	provider: string;
	models: ModelInfo[];
}

type ThinkingSegmentValue = "off" | "low" | "medium" | "high";

const THINKING_SEGMENTS: Array<{
	value: ThinkingSegmentValue;
	label: string;
	hint: string;
}> = [
	{ value: "off", label: "关", hint: "关闭深度思考" },
	{ value: "low", label: "低", hint: "轻量推理，响应更快" },
	{ value: "medium", label: "中", hint: "平衡推理深度与速度" },
	{ value: "high", label: "高", hint: "深度推理，适合复杂任务" },
];

const PROVIDER_LABELS: Record<string, string> = {
	"opencode-go": "OpenCode Go",
	deepseek: "DeepSeek",
	"deepseek-responses": "DeepSeek (Responses)",
	anthropic: "Anthropic",
	openai: "OpenAI",
	gemini: "Google Gemini",
	google: "Google Gemini",
	openrouter: "OpenRouter",
	ollama: "Ollama 本地",
};

const POPOVER_STYLES = `
.model-picker-root {
  position: relative;
  display: inline-flex;
  min-width: 0;
}
.model-picker-root .model-trigger-name {
  min-width: 0;
}
.model-picker-root .model-trigger-provider {
  flex-shrink: 0;
  max-width: 86px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-picker-root .model-popover-item {
  position: relative;
}
.model-picker-root .model-popover-item.active:not(.is-selected) {
  background: var(--bg-active);
  border-color: var(--border);
  color: var(--text);
}
.model-picker-root .model-popover-item.is-selected {
  background: var(--accent-soft);
  border-color: rgba(var(--accent-rgb), 0.3);
}
.model-picker-root .model-popover-item.is-selected:hover,
.model-picker-root .model-popover-item.is-selected.active {
  background: var(--accent-soft);
  border-color: rgba(var(--accent-rgb), 0.44);
}
.model-picker-root .model-popover-item.is-selected .model-popover-item-name {
  color: var(--accent);
  font-weight: 600;
}
.model-picker-root .model-popover-item.is-selected .model-popover-item-provider {
  color: var(--text-secondary);
}
.model-picker-root .model-popover-item-badges .model-cap-badge {
  gap: 3px;
}
.model-picker-root .model-popover-item-badges .model-cap-badge svg {
  flex-shrink: 0;
}
.model-picker-root .model-popover-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--accent-light);
  color: var(--accent);
  flex-shrink: 0;
  box-shadow: inset 0 0 0 1px rgba(var(--accent-rgb), 0.24);
}
.model-picker-root .model-popover-thinking {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--overlay-1);
  flex-shrink: 0;
}
.model-picker-root .model-popover-thinking-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  white-space: nowrap;
}
.model-picker-root .model-popover-thinking-label svg {
  color: var(--violet);
  flex-shrink: 0;
}
.model-picker-root .model-popover-thinking-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--bg);
}
.model-picker-root .model-popover-thinking-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 22px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out);
}
.model-picker-root .model-popover-thinking-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.model-picker-root .model-popover-thinking-btn.is-active {
  background: var(--accent-soft);
  border-color: rgba(var(--accent-rgb), 0.36);
  color: var(--accent);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(var(--accent-rgb), 0.14);
}
.model-picker-root .model-popover-thinking-btn:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
.model-picker-root .model-popover-manage {
  gap: 4px;
}
@media (prefers-reduced-motion: reduce) {
  .model-picker-root .model-popover-thinking-btn {
    transition: none !important;
  }
}
`;

function modelKey(m: { provider: string; id: string }): string {
	return `${m.provider}/${m.id}`;
}

function formatContextTokens(n: number): string {
	if (!n || n <= 0) return "";
	if (n >= 1_000_000) {
		const m = n / 1_000_000;
		return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
	}
	return `${Math.round(n / 1000)}k`;
}

function hasVision(m: ModelInfo): boolean {
	return Array.isArray(m.input) && m.input.includes("image");
}

function providerLabel(providerId: string): string {
	return PROVIDER_LABELS[providerId] || providerId;
}

function normalizeThinkingSegment(level: ThinkingLevel | undefined): ThinkingSegmentValue | null {
	if (level === "off" || level === "low" || level === "medium" || level === "high") {
		return level;
	}
	if (level === "minimal") return "low";
	return null;
}

function buildFlatItems(all: ModelInfo[], pinnedSet: Set<string>): ModelInfo[] {
	const pinned: ModelInfo[] = [];
	const groups = new Map<string, ModelInfo[]>();
	for (const m of all) {
		if (pinnedSet.has(modelKey(m))) {
			pinned.push(m);
			continue;
		}
		const list = groups.get(m.provider);
		if (list) list.push(m);
		else groups.set(m.provider, [m]);
	}
	const out: ModelInfo[] = [...pinned];
	for (const list of groups.values()) out.push(...list);
	return out;
}

export function ModelPickerPopover(props: ModelPickerPopoverProps): React.ReactElement {
	const {
		models,
		currentProvider,
		currentModelId,
		onSelect,
		onManageProviders,
		thinkingLevel,
		onSelectThinking,
	} = props;

	// Pinned models live in the global workbench store (parallel W1-A contract).
	const pinnedModels = useWorkbenchStore((s) => s.pinnedModels);
	const togglePinnedModel = useWorkbenchStore((s) => s.togglePinnedModel);

	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);

	const containerRef = useRef<HTMLDivElement | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);

	const availableModels = useMemo(() => models.filter((m) => m.hasAuth === true), [models]);

	const currentModel = useMemo(() => {
		if (!currentProvider || !currentModelId) return null;
		return (
			models.find((m) => m.provider === currentProvider && m.id === currentModelId) ||
			availableModels.find((m) => m.provider === currentProvider && m.id === currentModelId) ||
			null
		);
	}, [models, availableModels, currentProvider, currentModelId]);

	const hasSelection = Boolean(currentProvider && currentModelId);
	const noAvailableModels = availableModels.length === 0;

	const triggerLabel = currentModel
		? currentModel.name || currentModel.id
		: hasSelection
			? "选择模型"
			: noAvailableModels
				? "未配置模型"
				: "选择模型";

	const triggerTitle = currentModel
		? `${currentModel.name || currentModel.id}（${providerLabel(currentModel.provider)}）`
		: noAvailableModels
			? "尚未配置可用模型，点击前往配置"
			: hasSelection
				? `当前模型不可用（${currentProvider}/${currentModelId}），点击重新选择`
				: "选择模型";

	const filteredModels = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return availableModels;
		return availableModels.filter((m) => {
			const name = (m.name || "").toLowerCase();
			return (
				m.id.toLowerCase().includes(q) ||
				name.includes(q) ||
				m.provider.toLowerCase().includes(q) ||
				providerLabel(m.provider).toLowerCase().includes(q)
			);
		});
	}, [availableModels, query]);

	const pinnedSet = useMemo(
		() => new Set(Array.isArray(pinnedModels) ? pinnedModels : []),
		[pinnedModels],
	);

	const pinnedList = useMemo(
		() => filteredModels.filter((m) => pinnedSet.has(modelKey(m))),
		[filteredModels, pinnedSet],
	);

	const providerGroups = useMemo<ModelGroup[]>(() => {
		const map = new Map<string, ModelInfo[]>();
		for (const m of filteredModels) {
			if (pinnedSet.has(modelKey(m))) continue;
			const list = map.get(m.provider);
			if (list) list.push(m);
			else map.set(m.provider, [m]);
		}
		return Array.from(map.entries()).map(([provider, list]) => ({ provider, models: list }));
	}, [filteredModels, pinnedSet]);

	const flatItems = useMemo(() => {
		const out: ModelInfo[] = [...pinnedList];
		for (const group of providerGroups) out.push(...group.models);
		return out;
	}, [pinnedList, providerGroups]);

	const indexByKey = useMemo(() => {
		const map = new Map<string, number>();
		flatItems.forEach((m, idx) => map.set(modelKey(m), idx));
		return map;
	}, [flatItems]);

	const hasThinkingControl = typeof onSelectThinking === "function";
	const showThinkingBar = Boolean(
		thinkingLevel !== undefined &&
			hasThinkingControl &&
			currentModel?.reasoning === true,
	);
	const activeThinking = normalizeThinkingSegment(thinkingLevel);
	const activeThinkingSegment =
		THINKING_SEGMENTS.find((seg) => seg.value === activeThinking) ?? THINKING_SEGMENTS[2];

	function handleCycleThinking() {
		if (typeof onSelectThinking !== "function") return;
		const currentIdx = THINKING_SEGMENTS.findIndex(
			(seg) => seg.value === (activeThinking ?? "medium"),
		);
		const nextSeg = THINKING_SEGMENTS[(currentIdx + 1) % THINKING_SEGMENTS.length];
		if (nextSeg) onSelectThinking(nextSeg.value);
	}

	// Focus search + outside click / Esc listeners while open.
	useEffect(() => {
		if (!open) return;
		searchInputRef.current?.focus();
		const handleDocMouseDown = (ev: MouseEvent) => {
			if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
				setOpen(false);
				setQuery("");
			}
		};
		const handleDocKeyDown = (ev: KeyboardEvent) => {
			if (ev.key === "Escape") {
				setOpen(false);
				setQuery("");
				triggerRef.current?.focus();
			}
		};
		document.addEventListener("mousedown", handleDocMouseDown);
		document.addEventListener("keydown", handleDocKeyDown);
		return () => {
			document.removeEventListener("mousedown", handleDocMouseDown);
			document.removeEventListener("keydown", handleDocKeyDown);
		};
	}, [open]);

	useEffect(() => {
		setActiveIndex((idx) => {
			if (flatItems.length === 0) return 0;
			return Math.min(Math.max(idx, 0), flatItems.length - 1);
		});
	}, [flatItems.length]);

	// Keep the keyboard-active item visible.
	useEffect(() => {
		if (!open) return;
		const listEl = listRef.current;
		if (!listEl) return;
		const activeEl = listEl.querySelector<HTMLElement>(`[data-model-index="${activeIndex}"]`);
		if (activeEl && typeof activeEl.scrollIntoView === "function") {
			activeEl.scrollIntoView({ block: "nearest" });
		}
	}, [open, activeIndex]);

	function handleTriggerClick() {
		if (open) {
			setOpen(false);
			setQuery("");
			return;
		}
		// Compute the exact flat order for an empty query so the highlight
		// lands on the model that is actually selected — never a stale row.
		const baseItems = buildFlatItems(availableModels, pinnedSet);
		const selectedIdx =
			currentProvider && currentModelId
				? baseItems.findIndex(
						(m) => m.provider === currentProvider && m.id === currentModelId,
					)
				: -1;
		setQuery("");
		setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
		setOpen(true);
	}

	function handleQueryChange(value: string) {
		setQuery(value);
		setActiveIndex(0);
	}

	function closePopover(restoreFocus: boolean) {
		setOpen(false);
		setQuery("");
		if (restoreFocus) triggerRef.current?.focus();
	}

	function chooseModel(m: ModelInfo) {
		onSelect(m.provider, m.id);
		closePopover(true);
	}

	function handleTogglePin(key: string) {
		if (typeof togglePinnedModel !== "function") return;
		const activeModel = flatItems[activeIndex];
		togglePinnedModel(key);
		// Keep the keyboard cursor on the same model after the list reorders.
		if (activeModel) {
			const nextPinnedSet = new Set(pinnedSet);
			if (nextPinnedSet.has(key)) nextPinnedSet.delete(key);
			else nextPinnedSet.add(key);
			const nextItems = buildFlatItems(filteredModels, nextPinnedSet);
			const nextIdx = nextItems.findIndex(
				(m) => modelKey(m) === modelKey(activeModel),
			);
			if (nextIdx >= 0) setActiveIndex(nextIdx);
		}
	}

	function handlePopoverKeyDown(ev: React.KeyboardEvent<HTMLDivElement>) {
		if (ev.key === "ArrowDown") {
			ev.preventDefault();
			if (flatItems.length === 0) return;
			setActiveIndex((idx) => (idx + 1) % flatItems.length);
		} else if (ev.key === "ArrowUp") {
			ev.preventDefault();
			if (flatItems.length === 0) return;
			setActiveIndex((idx) => (idx - 1 + flatItems.length) % flatItems.length);
		} else if (ev.key === "Home") {
			if (flatItems.length === 0) return;
			ev.preventDefault();
			setActiveIndex(0);
		} else if (ev.key === "End") {
			if (flatItems.length === 0) return;
			ev.preventDefault();
			setActiveIndex(flatItems.length - 1);
		} else if (ev.key === "Enter") {
			const target = ev.target as HTMLElement | null;
			if (target && target !== searchInputRef.current && target.closest("button")) {
				// Let focused child buttons (thinking segment, star, manage) activate.
				return;
			}
			ev.preventDefault();
			const chosen = flatItems[activeIndex];
			if (chosen) chooseModel(chosen);
		} else if (ev.key === "Escape") {
			ev.preventDefault();
			closePopover(true);
		}
	}

	function renderModelItem(m: ModelInfo) {
		const key = modelKey(m);
		const idx = indexByKey.get(key) ?? -1;
		const pinned = pinnedSet.has(key);
		const isSelected = currentProvider === m.provider && currentModelId === m.id;
		const isActive = idx >= 0 && idx === activeIndex;
		const contextLabel = formatContextTokens(m.contextWindow);
		const displayName = m.name || m.id;
		return (
			<div
				key={key}
				id={`model-option-${idx}`}
				data-model-index={idx}
				data-active={isActive ? "true" : undefined}
				role="option"
				aria-selected={isSelected}
				className={`model-popover-item${isActive ? " active" : ""}${
					isSelected ? " is-selected" : ""
				}`}
				onMouseEnter={() => {
					if (idx >= 0) setActiveIndex(idx);
				}}
				onClick={() => chooseModel(m)}
			>
				<button
					type="button"
					className={`model-popover-star${pinned ? " is-starred" : ""}`}
					aria-pressed={pinned}
					aria-label={pinned ? `取消置顶 ${displayName}` : `置顶 ${displayName}`}
					title={pinned ? "取消置顶" : "置顶到模型选择器"}
					onClick={(ev) => {
						ev.stopPropagation();
						handleTogglePin(key);
					}}
				>
					<Star
						size={14}
						strokeWidth={1.65}
						fill={pinned ? "currentColor" : "none"}
						aria-hidden="true"
					/>
				</button>
				<span className="model-popover-item-main">
					<span className="model-popover-item-name">{displayName}</span>
					<span className="model-popover-item-provider">
						{providerLabel(m.provider)} · {m.id}
					</span>
				</span>
				<span className="model-popover-item-badges">
					{m.reasoning && (
						<span className="model-cap-badge is-reasoning" title="支持深度推理">
							<Sparkles size={10} strokeWidth={1.65} aria-hidden="true" />
							推理
						</span>
					)}
					{hasVision(m) && (
						<span className="model-cap-badge is-vision" title="支持图片视觉">
							<Eye size={10} strokeWidth={1.65} aria-hidden="true" />
							视觉
						</span>
					)}
					{contextLabel && (
						<span className="model-cap-badge is-context" title="上下文窗口">
							{contextLabel}
						</span>
					)}
				</span>
				{isSelected && (
					<span
						className="model-popover-check"
						aria-label="当前生效模型"
						title="当前生效模型"
					>
						<Check size={13} strokeWidth={2.2} aria-hidden="true" />
					</span>
				)}
			</div>
		);
	}

	return (
		<div ref={containerRef} className="model-picker-root">
			<style>{POPOVER_STYLES}</style>
			<div className="model-picker-trigger-group">
				<button
					ref={triggerRef}
					type="button"
					className="model-trigger-btn"
					aria-haspopup="listbox"
					aria-expanded={open}
					title={triggerTitle}
					onClick={handleTriggerClick}
				>
					<span
						aria-hidden="true"
						style={{
							width: "7px",
							height: "7px",
							borderRadius: "50%",
							background: currentModel ? "var(--green)" : "var(--amber)",
							boxShadow: currentModel
								? "0 0 0 3px rgba(var(--green-rgb), 0.14)"
								: "0 0 0 3px rgba(var(--amber-rgb), 0.14)",
							flexShrink: 0,
						}}
					/>
					<span
						className="model-trigger-name"
						style={currentModel ? undefined : { color: "var(--amber)" }}
					>
						{triggerLabel}
					</span>
					{currentModel && (
						<span className="model-trigger-provider">
							{providerLabel(currentModel.provider)}
						</span>
					)}
					<ChevronsUpDown
						className="model-trigger-caret"
						size={13}
						strokeWidth={1.65}
						aria-hidden="true"
					/>
				</button>

				{hasThinkingControl && currentModel?.reasoning === true && (
					<button
						type="button"
						className="model-effort-inline"
						data-thinking-level={activeThinking ?? "medium"}
						title="点击切换推理强度"
						aria-label={`推理强度：${activeThinkingSegment.label}，点击切换`}
						onClick={handleCycleThinking}
					>
						<Brain size={12} strokeWidth={1.65} aria-hidden="true" />
						<span>思考: {activeThinkingSegment.label}</span>
					</button>
				)}
				{hasThinkingControl && currentModel && currentModel.reasoning !== true && (
					<span
						className="model-effort-inline is-disabled"
						title="当前模型不支持扩展思考强度调节"
						aria-label="当前模型不支持扩展思考强度调节"
					>
						无推理档位
					</span>
				)}
			</div>

			{open && (
				<div
					className="model-popover"
					role="listbox"
					aria-label="选择模型"
					onKeyDown={handlePopoverKeyDown}
				>
					<div className="model-popover-search">
						<Search
							className="model-popover-search-icon"
							size={14}
							strokeWidth={1.65}
							aria-hidden="true"
						/>
						<input
							ref={searchInputRef}
							type="search"
							className="model-popover-input"
							value={query}
							onChange={(ev) => handleQueryChange(ev.target.value)}
							placeholder="搜索模型名 / ID / 供应商..."
							aria-label="搜索模型"
							autoComplete="off"
							spellCheck={false}
						/>
					</div>

					{showThinkingBar && (
						<div
							className="model-popover-thinking"
							role="group"
							aria-label="思考强度"
						>
							<span className="model-popover-thinking-label">
								<Brain size={13} strokeWidth={1.65} aria-hidden="true" />
								<span>思考强度</span>
							</span>
							<div className="model-popover-thinking-seg">
								{THINKING_SEGMENTS.map((seg) => {
									const active = activeThinking === seg.value;
									return (
										<button
											key={seg.value}
											type="button"
											className={`model-popover-thinking-btn${
												active ? " is-active" : ""
											}`}
											aria-pressed={active}
											title={seg.hint}
											onClick={() => onSelectThinking?.(seg.value)}
										>
											{seg.label}
										</button>
									);
								})}
							</div>
						</div>
					)}

					<div
						className="model-popover-list"
						ref={listRef}
						style={{ scrollPaddingBlock: "12px", paddingBottom: "12px" }}
					>
						{flatItems.length === 0 ? (
							<div className="model-popover-empty">
								{noAvailableModels
									? "暂无已认证可用的模型，请先在供应商设置中配置 API Key。"
									: "未找到匹配的模型"}
							</div>
						) : (
							<>
								{pinnedList.length > 0 && (
									<div className="model-popover-group">
										<div className="model-popover-group-label">
											<span>★ 已置顶</span>
											<span>{pinnedList.length}</span>
										</div>
										{pinnedList.map(renderModelItem)}
									</div>
								)}
								{providerGroups.map((group) => (
									<div key={group.provider} className="model-popover-group">
										<div className="model-popover-group-label">
											<span>{providerLabel(group.provider)}</span>
											<span>{group.models.length}</span>
										</div>
										{group.models.map(renderModelItem)}
									</div>
								))}
							</>
						)}
					</div>

					<div className="model-popover-footer">
						<span>{availableModels.length} 个可用模型</span>
						<button
							type="button"
							className="model-popover-manage"
							onClick={() => {
								closePopover(false);
								onManageProviders();
							}}
						>
							<Settings2 size={12} strokeWidth={1.65} aria-hidden="true" />
							<span>管理提供商与密钥</span>
							<ArrowRight size={12} strokeWidth={1.65} aria-hidden="true" />
						</button>
					</div>
				</div>
			)}
		</div>
	);
}
