import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, GitBranch } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import {
	formatTreeQuotaLabel,
	formatTreeQuotaPresetLabel,
	normalizeTreeQuotaPresets,
	readSessionTreeQuota,
	type Session,
} from "../../types";

export interface TreeQuotaPopoverProps {
	session: Session | null;
}

interface QuotaOption {
	key: string;
	id: string;
	label: string;
	maxDepth: number;
	maxConcurrency: number;
	selected: boolean;
}

export function TreeQuotaPopover({ session }: TreeQuotaPopoverProps) {
	const treeQuotaPresets = useWorkbenchStore((s) => s.treeQuotaPresets);
	const updateSessionTreeQuota = useWorkbenchStore((s) => s.updateSessionTreeQuota);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const [open, setOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const rootRef = useRef<HTMLDivElement | null>(null);

	const presets = normalizeTreeQuotaPresets(treeQuotaPresets);
	const quota = readSessionTreeQuota(session);
	const label = formatTreeQuotaLabel(quota.maxDepth, quota.maxConcurrency);

	useEffect(() => {
		setOpen(false);
	}, [session?.id]);

	useEffect(() => {
		if (!open) return;
		const handlePointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (target instanceof Node && rootRef.current && !rootRef.current.contains(target)) {
				setOpen(false);
			}
		};
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				setOpen(false);
			}
		};
		document.addEventListener("pointerdown", handlePointerDown, true);
		document.addEventListener("keydown", handleKeyDown);
		return () => {
			document.removeEventListener("pointerdown", handlePointerDown, true);
			document.removeEventListener("keydown", handleKeyDown);
		};
	}, [open]);

	const options: QuotaOption[] = [
		{
			key: "unlimited",
			id: "treeQuotaOption-unlimited",
			label: "不限 · 自由调度",
			maxDepth: 0,
			maxConcurrency: 0,
			selected: quota.maxDepth === 0 && quota.maxConcurrency === 0,
		},
		...presets.map((preset, index) => ({
			key: preset.id || `preset-${index}`,
			id: `treeQuotaOption-${index}`,
			label: formatTreeQuotaPresetLabel(preset, index),
			maxDepth: preset.maxDepth,
			maxConcurrency: preset.maxConcurrency,
			selected: quota.maxDepth === preset.maxDepth && quota.maxConcurrency === preset.maxConcurrency,
		})),
	];

	async function handleSelect(maxDepth: number, maxConcurrency: number) {
		if (!session || saving) return;
		setOpen(false);
		if (quota.maxDepth === maxDepth && quota.maxConcurrency === maxConcurrency) return;
		setSaving(true);
		try {
			await updateSessionTreeQuota(session.id, maxDepth, maxConcurrency);
			showToast(`子代理树形配额已切换：${formatTreeQuotaLabel(maxDepth, maxConcurrency)}`);
		} catch (err) {
			showToast(`切换树形配额失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setSaving(false);
		}
	}

	return (
		<div
			ref={rootRef}
			style={{ position: "relative", display: "inline-flex", alignItems: "center", flexShrink: 0 }}
		>
			<button
				type="button"
				id="btnTreeQuota"
				className={`glass-select-trigger${open ? " is-open" : ""}`}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls="treeQuotaPopover"
				disabled={!session || saving}
				title={`当前：${label}。点击切换会话树形配额；发首条消息前与运行中均可调整。`}
				onClick={() => setOpen((v) => !v)}
			>
				<GitBranch size={12} strokeWidth={1.8} className="glass-select-icon" aria-hidden="true" />
				<span>{saving ? "树 保存中…" : label}</span>
				<ChevronDown size={12} strokeWidth={1.9} className="glass-select-caret" aria-hidden="true" />
			</button>

			{open && (
				<div
					id="treeQuotaPopover"
					className="glass-select-popover is-top is-align-left"
					role="listbox"
					aria-label="子代理树形配额"
					style={{ width: "310px", maxWidth: "min(310px, calc(100vw - 32px))" }}
				>
					<div className="glass-select-head">
						<span className="glass-select-head-title">子代理树形配额</span>
						<span className="glass-select-head-tag">实时生效</span>
					</div>
					<div className="glass-select-list" role="presentation">
						{options.map((opt) => (
							<button
								key={opt.key}
								type="button"
								id={opt.id}
								role="option"
								aria-selected={opt.selected}
								className={`glass-select-item${opt.selected ? " is-selected" : ""}`}
								disabled={saving}
								onClick={() => void handleSelect(opt.maxDepth, opt.maxConcurrency)}
							>
								<span className="glass-select-item-main">
									<span className="glass-select-item-top">
										<span className="glass-select-item-name">{opt.label}</span>
									</span>
								</span>
								<span className="glass-select-item-check" aria-hidden="true">
									{opt.selected && <Check size={13} strokeWidth={2.1} />}
								</span>
							</button>
						))}
					</div>
					<button
						type="button"
						id="btnTreeQuotaSettingsLink"
						className="model-popover-manage"
						style={{
							width: "100%",
							justifyContent: "space-between",
							marginLeft: 0,
							marginTop: 4,
							padding: "7px 8px 4px",
							borderTop: "1px solid var(--border-subtle)",
							borderRadius: 0,
							fontSize: 11,
						}}
						onClick={() => {
							setOpen(false);
							openSettings("general");
						}}
					>
						<span>自定义三档预设数值</span>
						<span aria-hidden="true">→</span>
					</button>
				</div>
			)}
		</div>
	);
}
