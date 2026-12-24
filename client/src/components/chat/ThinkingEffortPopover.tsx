import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { ThinkingLevel } from "../../types";

export type ThinkingSegmentValue = "off" | "low" | "medium" | "high";

export interface ThinkingOptionDef {
	value: ThinkingSegmentValue;
	shortLabel: string;
	title: string;
	tag: string;
	bars: number;
	desc: string;
}

export const THINKING_OPTIONS: ThinkingOptionDef[] = [
	{
		value: "off",
		shortLabel: "关",
		title: "关闭思考",
		tag: "OFF",
		bars: 0,
		desc: "直接输出结果，最低响应延迟",
	},
	{
		value: "low",
		shortLabel: "轻",
		title: "轻量推理",
		tag: "LOW",
		bars: 1,
		desc: "常规命令执行、快速检索与初筛",
	},
	{
		value: "medium",
		shortLabel: "中",
		title: "均衡深度",
		tag: "MED",
		bars: 3,
		desc: "默认攻防分析、源码追踪与验证",
	},
	{
		value: "high",
		shortLabel: "深",
		title: "深度推理",
		tag: "HIGH",
		bars: 4,
		desc: "复杂漏洞链、逆向还原与 PoC 构造",
	},
];

export function normalizeThinkingLevel(level: ThinkingLevel | undefined): ThinkingSegmentValue {
	if (level === "off" || level === "low" || level === "medium" || level === "high") {
		return level;
	}
	if (level === "minimal") return "low";
	return "medium";
}

export function ThinkingSignalBars({
	level,
	bars,
}: {
	level: ThinkingSegmentValue;
	bars: number;
}) {
	return (
		<span className={`thinking-bars is-${level}`} aria-hidden="true">
			{[1, 2, 3, 4].map((idx) => (
				<span
					key={idx}
					className={`thinking-bar bar-${idx}${idx <= bars ? " is-lit" : ""}`}
				/>
			))}
		</span>
	);
}

export interface ThinkingEffortPopoverProps {
	value: ThinkingLevel | undefined;
	supported: boolean;
	onChange: (level: ThinkingLevel) => void;
}

export function ThinkingEffortPopover({
	value,
	supported,
	onChange,
}: ThinkingEffortPopoverProps) {
	const [open, setOpen] = useState(false);
	const [focusIdx, setFocusIdx] = useState(2);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);

	const activeValue = normalizeThinkingLevel(value);
	const activeIdx = Math.max(
		0,
		THINKING_OPTIONS.findIndex((o) => o.value === activeValue),
	);
	const current = THINKING_OPTIONS[activeIdx] || THINKING_OPTIONS[2];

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
				setFocusIdx((i) => (i + 1) % THINKING_OPTIONS.length);
			} else if (ev.key === "ArrowUp") {
				ev.preventDefault();
				setFocusIdx((i) => (i - 1 + THINKING_OPTIONS.length) % THINKING_OPTIONS.length);
			} else if (ev.key === "Enter") {
				ev.preventDefault();
				const picked = THINKING_OPTIONS[focusIdx];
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
	}, [open, focusIdx, onChange]);

	if (!supported) {
		return (
			<span
				className="thinking-trigger-pill is-disabled"
				title="当前模型不支持思考深度调节"
				aria-label="当前模型不支持思考深度调节"
			>
				<ThinkingSignalBars level="off" bars={0} />
				<span>无推理档位</span>
			</span>
		);
	}

	function handleToggle() {
		if (!open) setFocusIdx(activeIdx);
		setOpen((v) => !v);
	}

	function handleSelect(val: ThinkingSegmentValue) {
		onChange(val);
		setOpen(false);
		triggerRef.current?.focus();
	}

	return (
		<div ref={rootRef} className="thinking-popover-root">
			<button
				ref={triggerRef}
				type="button"
				id="btnThinkingEffortTrigger"
				className={`thinking-trigger-pill is-${current.value}${open ? " is-open" : ""}`}
				data-thinking-level={current.value}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-label={`思考深度：${current.title}，点击展开选择`}
				title={`思考深度：${current.title}（${current.desc}）`}
				onClick={handleToggle}
			>
				<ThinkingSignalBars level={current.value} bars={current.bars} />
				<span className="thinking-trigger-label">思考 · {current.shortLabel}</span>
				<ChevronDown
					size={12}
					strokeWidth={1.8}
					className="thinking-trigger-caret"
					aria-hidden="true"
				/>
			</button>

			{open && (
				<div
					id="thinkingEffortPopover"
					className="thinking-popover"
					role="listbox"
					aria-label="选择推理思考深度"
				>
					<div className="thinking-popover-head">
						<span className="thinking-popover-title">推理思考深度</span>
						<span className={`thinking-level-tag is-${current.value}`}>
							{current.tag}
						</span>
					</div>

					<div className="thinking-popover-options">
						{THINKING_OPTIONS.map((opt, idx) => {
							const isSelected = opt.value === current.value;
							const isFocused = idx === focusIdx;
							return (
								<button
									key={opt.value}
									type="button"
									role="option"
									id={`thinkingOpt-${opt.value}`}
									aria-selected={isSelected}
									className={`thinking-option-card is-${opt.value}${
										isSelected ? " is-selected" : ""
									}${isFocused ? " is-focused" : ""}`}
									onMouseEnter={() => setFocusIdx(idx)}
									onClick={() => handleSelect(opt.value)}
								>
									<span className="thinking-option-meter">
										<ThinkingSignalBars level={opt.value} bars={opt.bars} />
									</span>
									<span className="thinking-option-main">
										<span className="thinking-option-top">
											<span className="thinking-option-name">{opt.title}</span>
											<span className="thinking-option-tag">{opt.tag}</span>
										</span>
										<span className="thinking-option-desc">{opt.desc}</span>
									</span>
									<span className="thinking-option-check" aria-hidden="true">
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
