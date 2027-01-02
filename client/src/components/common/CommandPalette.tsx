import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";
import { CornerDownLeft, Search, X } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import {
	GROUP_ICON,
	GROUP_LABEL,
	GROUP_ORDER,
	buildCommandCatalog,
	scoreCommand,
	type CommandItem,
	type GroupedCommand,
} from "./commandPaletteCatalog";

export interface CommandPaletteProps {
	onNewSession: () => void;
	onCompactSession: () => void;
	onSelectModel: (provider: string, modelId: string) => void;
	onSelectRoleProfile: (profileId: string) => void;
	onExportSession: () => void;
}

export function CommandPalette(props: CommandPaletteProps): React.ReactElement | null {
	const { onNewSession, onCompactSession, onSelectModel, onSelectRoleProfile, onExportSession } = props;

	const commandPaletteOpen = useWorkbenchStore((s) => s.commandPaletteOpen);
	const setCommandPaletteOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const theme = useWorkbenchStore((s) => s.theme);
	const setTheme = useWorkbenchStore((s) => s.setTheme);
	const previewOpen = useWorkbenchStore((s) => s.previewOpen);
	const togglePreview = useWorkbenchStore((s) => s.togglePreview);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const selectSession = useWorkbenchStore((s) => s.selectSession);
	const models = useWorkbenchStore((s) => s.models);
	const roleProfiles = useWorkbenchStore((s) => s.roleProfiles);
	const currentRoleProfile = useWorkbenchStore((s) => s.currentRoleProfile);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const previousFocusRef = useRef<HTMLElement | null>(null);

	const trimmedQuery = query.trim();
	const hasQuery = trimmedQuery.length > 0;

	const allCommands = useMemo<CommandItem[]>(
		() =>
			buildCommandCatalog({
				hasQuery,
				workspaceMode,
				theme,
				previewOpen,
				sessions,
				activeSessionId,
				models,
				roleProfiles,
				currentRoleProfile,
				opsGraph,
				setWorkspaceMode,
				setTheme,
				togglePreview,
				togglePanel,
				selectSession,
				openNodeWindow,
				openSettings,
				openGuide,
				showToast,
				onNewSession,
				onCompactSession,
				onExportSession,
				onSelectModel,
				onSelectRoleProfile,
			}),
		[
			hasQuery, workspaceMode, theme, previewOpen, sessions, activeSessionId, models, roleProfiles,
			currentRoleProfile, opsGraph, setWorkspaceMode, setTheme, togglePreview, togglePanel, selectSession,
			openNodeWindow, openSettings, openGuide, showToast, onNewSession, onCompactSession, onExportSession,
			onSelectModel, onSelectRoleProfile,
		],
	);

	const filteredCommands = useMemo(() => {
		if (!trimmedQuery) return allCommands;
		const scored: Array<{ command: CommandItem; score: number }> = [];
		for (const command of allCommands) {
			const score = scoreCommand(trimmedQuery, command);
			if (score > 0) scored.push({ command, score });
		}
		scored.sort((a, b) => b.score - a.score);
		return scored.map((entry) => entry.command);
	}, [allCommands, trimmedQuery]);

	const groupedCommands = useMemo<GroupedCommand[]>(() => {
		let cursor = 0;
		const groups: GroupedCommand[] = [];
		for (const groupId of GROUP_ORDER) {
			const items = filteredCommands
				.filter((command) => command.group === groupId)
				.map((command) => ({ command, index: cursor++ }));
			if (items.length > 0) groups.push({ id: groupId, label: GROUP_LABEL[groupId], items });
		}
		return groups;
	}, [filteredCommands]);

	const flatCommands = useMemo(
		() => groupedCommands.flatMap((group) => group.items.map((entry) => entry.command)),
		[groupedCommands],
	);

	const closePalette = useCallback(() => {
		setCommandPaletteOpen(false);
		setQuery("");
		setActiveIndex(0);
		const previous = previousFocusRef.current;
		previousFocusRef.current = null;
		if (previous && typeof previous.focus === "function" && previous.isConnected) previous.focus();
	}, [setCommandPaletteOpen]);

	const executeCommand = useCallback(
		(command: CommandItem) => {
			command.run();
			closePalette();
		},
		[closePalette],
	);

	useEffect(() => {
		if (!commandPaletteOpen) return;
		previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		setQuery("");
		setActiveIndex(0);
		inputRef.current?.focus();
	}, [commandPaletteOpen]);

	useEffect(() => {
		if (commandPaletteOpen) return;
		const previous = previousFocusRef.current;
		if (!previous) return;
		previousFocusRef.current = null;
		if (previous.isConnected && typeof previous.focus === "function") previous.focus();
	}, [commandPaletteOpen]);

	useEffect(() => {
		if (flatCommands.length === 0) {
			if (activeIndex !== 0) setActiveIndex(0);
			return;
		}
		if (activeIndex >= flatCommands.length) setActiveIndex(flatCommands.length - 1);
	}, [activeIndex, flatCommands.length]);

	useEffect(() => {
		if (!commandPaletteOpen) return;
		const node = itemRefs.current[activeIndex];
		if (node && typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" });
	}, [activeIndex, commandPaletteOpen, groupedCommands]);

	useEffect(() => {
		if (!commandPaletteOpen) return;
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.isComposing || event.keyCode === 229) return;
			if (event.key === "Escape") { event.preventDefault(); closePalette(); return; }
			if (event.key === "Tab") { event.preventDefault(); return; }
			if (flatCommands.length === 0) {
				if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter") event.preventDefault();
				return;
			}
			if (event.key === "ArrowDown") {
				event.preventDefault();
				setActiveIndex((prev) => (prev + 1) % flatCommands.length);
			} else if (event.key === "ArrowUp") {
				event.preventDefault();
				setActiveIndex((prev) => (prev - 1 + flatCommands.length) % flatCommands.length);
			} else if (event.key === "Enter") {
				event.preventDefault();
				const command = flatCommands[activeIndex];
				if (command) executeCommand(command);
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [commandPaletteOpen, flatCommands, activeIndex, closePalette, executeCommand]);

	if (!commandPaletteOpen) return null;

	return (
		<div className="cmdk-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closePalette(); }}>
			<div className="cmdk-modal" role="dialog" aria-modal="true" aria-label="命令面板">
				<div className="cmdk-input-wrap">
					<span className="cmdk-input-icon" aria-hidden="true"><Search size={17} strokeWidth={1.65} /></span>
					<input
						ref={inputRef}
						className="cmdk-input"
						type="text"
						value={query}
						onChange={(e) => { setQuery(e.target.value); setActiveIndex(0); }}
						placeholder="搜索命令、会话、模型、角色、节点或设置…"
						role="combobox"
						aria-expanded="true"
						aria-controls="cmdk-list"
						aria-autocomplete="list"
						aria-activedescendant={flatCommands.length > 0 ? `cmdk-item-${activeIndex}` : undefined}
						aria-label="搜索命令"
						autoComplete="off"
						spellCheck={false}
					/>
					{query.length > 0 && (
						<button
							type="button"
							className="cmdk-clear-btn inline-flex items-center justify-center w-[22px] h-[22px] shrink-0 rounded border border-border bg-bg-elevated text-fg-muted cursor-pointer"
							aria-label="清空搜索"
							title="清空搜索"
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => { setQuery(""); setActiveIndex(0); inputRef.current?.focus(); }}
						>
							<X size={12} strokeWidth={1.65} />
						</button>
					)}
					<span className="cmdk-kbd-group" aria-hidden="true"><span className="cmdk-kbd">Esc</span></span>
				</div>

				<div className="cmdk-list" id="cmdk-list" role="listbox" aria-label="命令列表">
					{groupedCommands.length === 0 ? (
						<div className="cmdk-empty">
							<span className="inline-flex items-center justify-center w-9 h-9 mb-2.5 rounded-lg bg-bg-elevated text-fg-muted" aria-hidden="true">
								<Search size={17} strokeWidth={1.65} />
							</span>
							<div className="text-fg text-[13px] font-semibold mb-1">没有找到匹配 “{trimmedQuery}” 的命令</div>
							<div>试试搜索“主题”“模型”“会话”或节点名称</div>
						</div>
					) : (
						groupedCommands.map((group) => {
							const GroupIcon = GROUP_ICON[group.id];
							return (
								<div className="cmdk-group" key={group.id} role="group" aria-label={group.label}>
									<div className="cmdk-group-label flex items-center gap-1.5">
										<GroupIcon size={11} strokeWidth={1.65} aria-hidden="true" />
										<span>{group.label}</span>
									</div>
									{group.items.map(({ command, index }) => {
										const isActive = index === activeIndex;
										const ItemIcon = command.icon;
										return (
											<button
												key={command.id}
												id={`cmdk-item-${index}`}
												ref={(el) => { itemRefs.current[index] = el; }}
												type="button"
												role="option"
												aria-selected={isActive}
												className={`cmdk-item${isActive ? " active" : ""}`}
												onMouseMove={() => { if (activeIndex !== index) setActiveIndex(index); }}
												onMouseDown={(e) => e.preventDefault()}
												onClick={() => executeCommand(command)}
												tabIndex={-1}
											>
												<span className="cmdk-item-icon" aria-hidden="true"><ItemIcon size={13} strokeWidth={1.65} /></span>
												<span className="cmdk-item-body">
													<span className="cmdk-item-title">{command.title}</span>
													{command.desc && <span className="cmdk-item-desc">{command.desc}</span>}
												</span>
												{command.meta && <span className="cmdk-item-meta">{command.meta}</span>}
												{command.kbd && command.kbd.length > 0 && (
													<span className="cmdk-kbd-group" aria-hidden="true">
														{command.kbd.map((key) => <span key={key} className="cmdk-kbd">{key}</span>)}
													</span>
												)}
											</button>
										);
									})}
								</div>
							);
						})
					)}
				</div>

				<div className="cmdk-footer">
					<span className="inline-flex items-center gap-2 flex-wrap">
						<span className="cmdk-kbd-group"><span className="cmdk-kbd">↑</span><span className="cmdk-kbd">↓</span></span>
						<span>导航</span>
						<span className="cmdk-kbd inline-flex items-center gap-0.5"><CornerDownLeft size={10} strokeWidth={1.65} aria-hidden="true" />Enter</span>
						<span>执行</span>
						<span className="cmdk-kbd">Esc</span>
						<span>关闭</span>
					</span>
					<span>{flatCommands.length === 0 ? "无匹配结果" : trimmedQuery ? `${flatCommands.length} 项匹配` : `${flatCommands.length} 项命令`}</span>
				</div>
			</div>
		</div>
	);
}
