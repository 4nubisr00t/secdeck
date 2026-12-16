import { useEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ModelInfo } from "../../types";

export interface ModelPickerPopoverProps {
	models: ModelInfo[];
	currentProvider: string | null;
	currentModelId: string | null;
	onSelect: (provider: string, modelId: string) => void;
	onManageProviders: () => void;
}

interface ModelGroup {
	provider: string;
	models: ModelInfo[];
}

const EMPTY_PINNED_MODELS: string[] = [];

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

function StarGlyph({ filled }: { filled: boolean }) {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill={filled ? "currentColor" : "none"}
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.3 6.2 20.5l1.1-6.5L2.6 9.4l6.5-.9z" />
		</svg>
	);
}

export function ModelPickerPopover(props: ModelPickerPopoverProps): React.ReactElement {
	const { models, currentProvider, currentModelId, onSelect, onManageProviders } = props;

	// Pinned models live in the global workbench store (parallel W1-A contract).
	const pinnedModels = useWorkbenchStore((s) => {
		const state = s as unknown as { pinnedModels?: string[] };
		return Array.isArray(state.pinnedModels) ? state.pinnedModels : EMPTY_PINNED_MODELS;
	});
	const togglePinnedModel = useWorkbenchStore(
		(s) => (s as unknown as { togglePinnedModel?: (modelKey: string) => void }).togglePinnedModel,
	);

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

	const triggerName = currentModel?.name || currentModelId || "";

	const filteredModels = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return availableModels;
		return availableModels.filter((m) => {
			const name = (m.name || "").toLowerCase();
			return (
				m.id.toLowerCase().includes(q) ||
				name.includes(q) ||
				m.provider.toLowerCase().includes(q)
			);
		});
	}, [availableModels, query]);

	const pinnedSet = useMemo(() => new Set(pinnedModels), [pinnedModels]);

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

	// Reset & focus when opened; close on outside click or Esc.
	useEffect(() => {
		if (!open) return;
		setQuery("");
		const curIdx =
			currentProvider && currentModelId
				? flatItems.findIndex((m) => m.provider === currentProvider && m.id === currentModelId)
				: -1;
		setActiveIndex(curIdx >= 0 ? curIdx : 0);
		searchInputRef.current?.focus();
		const handleDocMouseDown = (ev: MouseEvent) => {
			if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
				setOpen(false);
			}
		};
		const handleDocKeyDown = (ev: KeyboardEvent) => {
			if (ev.key === "Escape") {
				setOpen(false);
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
		setActiveIndex(0);
	}, [query]);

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

	function chooseModel(m: ModelInfo) {
		onSelect(m.provider, m.id);
		setOpen(false);
		setQuery("");
		triggerRef.current?.focus();
	}

	function handleTogglePin(key: string) {
		if (typeof togglePinnedModel === "function") {
			togglePinnedModel(key);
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
		} else if (ev.key === "Enter") {
			ev.preventDefault();
			const target = flatItems[activeIndex];
			if (target) chooseModel(target);
		} else if (ev.key === "Escape") {
			ev.preventDefault();
			setOpen(false);
			triggerRef.current?.focus();
		}
	}

	function renderModelItem(m: ModelInfo) {
		const key = modelKey(m);
		const idx = indexByKey.get(key) ?? -1;
		const pinned = pinnedSet.has(key);
		const isSelected = currentProvider === m.provider && currentModelId === m.id;
		const isActive = idx >= 0 && idx === activeIndex;
		const contextLabel = formatContextTokens(m.contextWindow);
		return (
			<div
				key={key}
				data-model-index={idx}
				role="option"
				aria-selected={isActive}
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
					aria-label={pinned ? `取消置顶 ${m.name || m.id}` : `置顶 ${m.name || m.id}`}
					title={pinned ? "取消置顶" : "置顶模型"}
					onClick={(ev) => {
						ev.stopPropagation();
						handleTogglePin(key);
					}}
				>
					<StarGlyph filled={pinned} />
				</button>
				<span className="model-popover-item-main">
					<span className="model-popover-item-name">{m.name || m.id}</span>
					<span className="model-popover-item-provider">
						{m.provider} · {m.id}
					</span>
				</span>
				<span className="model-popover-item-badges">
					{m.reasoning && <span className="model-cap-badge is-reasoning">推理</span>}
					{hasVision(m) && <span className="model-cap-badge is-vision">视觉</span>}
					{contextLabel && <span className="model-cap-badge is-context">{contextLabel}</span>}
				</span>
				{isSelected && (
					<span
						style={{
							display: "inline-flex",
							alignItems: "center",
							color: "var(--accent)",
							flexShrink: 0,
						}}
						aria-label="当前模型"
						title="当前模型"
					>
						<svg
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2.2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M20 6L9 17l-5-5" />
						</svg>
					</span>
				)}
			</div>
		);
	}

	const noAvailableModels = availableModels.length === 0;

	return (
		<div
			ref={containerRef}
			style={{ position: "relative", display: "inline-flex", minWidth: 0 }}
		>
			<button
				ref={triggerRef}
				type="button"
				className="model-trigger-btn"
				aria-haspopup="listbox"
				aria-expanded={open}
				title={
					noAvailableModels
						? "尚未配置可用模型，点击前往配置"
						: `${currentModel?.name || triggerName || "选择模型"}${
								currentProvider ? `（${currentProvider}）` : ""
							}`
				}
				onClick={() => setOpen((v) => !v)}
			>
				{noAvailableModels ? (
					<>
						<span
							aria-hidden="true"
							style={{
								width: "7px",
								height: "7px",
								borderRadius: "50%",
								background: "var(--amber)",
								flexShrink: 0,
							}}
						/>
						<span className="model-trigger-name" style={{ color: "var(--amber)" }}>
							未配置模型
						</span>
					</>
				) : (
					<>
						<span
							aria-hidden="true"
							style={{
								width: "7px",
								height: "7px",
								borderRadius: "50%",
								background: "var(--green)",
								boxShadow: "0 0 0 3px rgba(var(--green-rgb), 0.14)",
								flexShrink: 0,
							}}
						/>
						<span className="model-trigger-name">
							{currentModel?.name || triggerName || "选择模型"}
						</span>
					</>
				)}
				<svg
					className="model-trigger-caret"
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.8"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d="M8 9l4-4 4 4" />
					<path d="M8 15l4 4 4-4" />
				</svg>
			</button>

			{open && (
				<div
					className="model-popover"
					role="listbox"
					aria-label="选择模型"
					onKeyDown={handlePopoverKeyDown}
				>
					<div className="model-popover-search">
						<svg
							className="model-popover-search-icon"
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.8"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<circle cx="11" cy="11" r="7" />
							<path d="M21 21l-4.35-4.35" />
						</svg>
						<input
							ref={searchInputRef}
							type="search"
							className="model-popover-input"
							value={query}
							onChange={(ev) => setQuery(ev.target.value)}
							placeholder="搜索模型名 / ID / 供应商..."
							aria-label="搜索模型"
							autoComplete="off"
							spellCheck={false}
						/>
					</div>

					<div className="model-popover-list" ref={listRef}>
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
											<span>{group.provider}</span>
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
								setOpen(false);
								setQuery("");
								onManageProviders();
							}}
						>
							⚙ 管理模型与供应商 →
						</button>
					</div>
				</div>
			)}
		</div>
	);
}
