import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { LucideIcon } from "lucide-react";

export interface SelectPopoverOption {
	value: string;
	label: string;
	shortLabel?: string;
	tag?: string;
	desc?: string;
	icon?: LucideIcon;
}

export interface SelectPopoverProps {
	id?: string;
	value: string;
	options: SelectPopoverOption[];
	onChange: (value: string) => void;
	headerTitle?: string;
	placement?: "top" | "bottom";
	align?: "left" | "right";
	disabled?: boolean;
	triggerClassName?: string;
	popoverWidth?: number;
	ariaLabel?: string;
	title?: string;
	triggerIcon?: LucideIcon;
}

export function SelectPopover({
	id,
	value,
	options,
	onChange,
	headerTitle,
	placement = "top",
	align = "left",
	disabled = false,
	triggerClassName = "",
	popoverWidth = 256,
	ariaLabel,
	title,
	triggerIcon: TriggerIcon,
}: SelectPopoverProps) {
	const [open, setOpen] = useState(false);
	const [focusIdx, setFocusIdx] = useState(0);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);

	const activeIdx = Math.max(
		0,
		options.findIndex((o) => o.value === value),
	);
	const current = options[activeIdx] ?? options[0];

	useEffect(() => {
		if (!open) return;
		const onMouseDown = (ev: MouseEvent) => {
			if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
				setOpen(false);
			}
		};
		const onKeyDown = (ev: KeyboardEvent) => {
			if (ev.key === "Escape") {
				ev.preventDefault();
				setOpen(false);
				triggerRef.current?.focus();
			} else if (ev.key === "ArrowDown") {
				ev.preventDefault();
				if (options.length > 0) setFocusIdx((i) => (i + 1) % options.length);
			} else if (ev.key === "ArrowUp") {
				ev.preventDefault();
				if (options.length > 0) setFocusIdx((i) => (i - 1 + options.length) % options.length);
			} else if (ev.key === "Enter") {
				ev.preventDefault();
				const picked = options[focusIdx];
				if (picked) {
					onChange(picked.value);
					setOpen(false);
					triggerRef.current?.focus();
				}
			}
		};
		document.addEventListener("mousedown", onMouseDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onMouseDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open, focusIdx, options, onChange]);

	const CurrentIcon = current?.icon || TriggerIcon;

	return (
		<div ref={rootRef} className="glass-select-root">
			<button
				ref={triggerRef}
				type="button"
				id={id}
				className={`glass-select-trigger${open ? " is-open" : ""}${
					triggerClassName ? ` ${triggerClassName}` : ""
				}`}
				disabled={disabled}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-label={ariaLabel || current?.label}
				title={title || current?.desc || current?.label}
				onClick={() => {
					if (disabled) return;
					if (!open) setFocusIdx(activeIdx);
					setOpen((v) => !v);
				}}
			>
				{CurrentIcon && (
					<CurrentIcon
						size={12.5}
						strokeWidth={1.75}
						className="glass-select-icon"
						aria-hidden="true"
					/>
				)}
				<span className="glass-select-label">
					{current?.shortLabel || current?.label || value}
				</span>
				<ChevronDown
					size={12}
					strokeWidth={1.8}
					className="glass-select-caret"
					aria-hidden="true"
				/>
			</button>

			{open && (
				<div
					id={id ? `${id}Popover` : undefined}
					className={`glass-select-popover is-${placement} is-align-${align}`}
					style={{ width: popoverWidth }}
					role="listbox"
					aria-label={ariaLabel || headerTitle || "选项列表"}
				>
					{headerTitle && (
						<div className="glass-select-head">
							<span className="glass-select-head-title">{headerTitle}</span>
							{current?.tag && <span className="glass-select-head-tag">{current.tag}</span>}
						</div>
					)}
					<div className="glass-select-list">
						{options.map((opt, idx) => {
							const isSelected = opt.value === value;
							const isFocused = idx === focusIdx;
							const OptIcon = opt.icon;
							return (
								<button
									key={opt.value}
									type="button"
									role="option"
									id={id ? `${id}-opt-${opt.value}` : undefined}
									aria-selected={isSelected}
									className={`glass-select-item${isSelected ? " is-selected" : ""}${
										isFocused ? " is-focused" : ""
									}`}
									onMouseEnter={() => setFocusIdx(idx)}
									onClick={() => {
										onChange(opt.value);
										setOpen(false);
										triggerRef.current?.focus();
									}}
								>
									{OptIcon && (
										<span className="glass-select-item-icon" aria-hidden="true">
											<OptIcon size={13} strokeWidth={1.75} />
										</span>
									)}
									<span className="glass-select-item-main">
										<span className="glass-select-item-top">
											<span className="glass-select-item-name">{opt.label}</span>
											{opt.tag && <span className="glass-select-item-tag">{opt.tag}</span>}
										</span>
										{opt.desc && <span className="glass-select-item-desc">{opt.desc}</span>}
									</span>
									<span className="glass-select-item-check" aria-hidden="true">
										{isSelected ? <Check size={13} strokeWidth={2.4} /> : null}
									</span>
								</button>
							);
						})}
					</div>
				</div>
			)}
		</div>
	);
}
