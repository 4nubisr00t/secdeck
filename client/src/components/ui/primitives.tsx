import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";

export type UiTone = "neutral" | "gold" | "carmine" | "celadon" | "starlight";

function cx(...parts: Array<string | false | null | undefined>): string {
	return parts.filter(Boolean).join(" ");
}

const TONE_BADGE: Record<UiTone, string> = {
	neutral: "border-hairline bg-elevated/60 text-ink-2",
	gold: "border-[var(--accent-gold-ring)] bg-gold-soft text-gold",
	carmine: "border-[var(--accent-carmine-ring)] bg-carmine-soft text-carmine",
	celadon: "border-[var(--accent-celadon-ring)] bg-celadon-soft text-celadon",
	starlight: "border-[var(--accent-starlight-ring)] bg-starlight-soft text-starlight",
};

export interface UiButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: "ghost" | "subtle" | "primary" | "danger";
	size?: "xs" | "sm" | "md";
}

export function UiButton({
	variant = "subtle",
	size = "sm",
	className,
	type = "button",
	...rest
}: UiButtonProps) {
	const sizeCls =
		size === "xs"
			? "h-[24px] px-2 text-[11px] rounded-[6px] gap-1"
			: size === "md"
				? "h-[32px] px-3.5 text-[12.5px] rounded-[8px] gap-1.5"
				: "h-[28px] px-2.5 text-[12px] rounded-[7px] gap-1.5";
	const varCls =
		variant === "primary"
			? "border border-[var(--accent-gold-ring)] bg-gold-soft text-gold font-semibold hover:bg-gold hover:text-[var(--text-inverse)]"
			: variant === "danger"
				? "border border-[var(--accent-carmine-ring)] bg-carmine-soft text-carmine hover:bg-carmine hover:text-[var(--text-inverse)]"
				: variant === "ghost"
					? "border border-transparent bg-transparent text-ink-2 hover:bg-[var(--bg-hover)] hover:text-ink"
					: "border border-hairline bg-[var(--overlay-1)] text-ink-2 hover:border-hairline-strong hover:bg-[var(--bg-hover)] hover:text-ink";
	return (
		<button
			type={type}
			className={cx(
				"inline-flex items-center justify-center whitespace-nowrap font-medium transition-colors duration-150 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer",
				sizeCls,
				varCls,
				className,
			)}
			{...rest}
		/>
	);
}

export function UiBadge({
	tone = "neutral",
	mono = false,
	className,
	children,
}: {
	tone?: UiTone;
	mono?: boolean;
	className?: string;
	children: ReactNode;
}) {
	return (
		<span
			className={cx(
				"inline-flex items-center gap-1 rounded-[5px] border px-1.5 py-[1px] text-[10.5px] font-semibold leading-[1.4]",
				mono && "font-mono tabular-nums",
				TONE_BADGE[tone],
				className,
			)}
		>
			{children}
		</span>
	);
}

export interface UiCardProps extends HTMLAttributes<HTMLDivElement> {
	glint?: "none" | "gold" | "celadon" | "carmine";
	padded?: boolean;
}

export function UiCard({ glint = "none", padded = true, className, children, ...rest }: UiCardProps) {
	const glintStyle =
		glint === "gold"
			? "var(--glint-gold)"
			: glint === "celadon"
				? "var(--glint-celadon)"
				: glint === "carmine"
					? "var(--glint-carmine)"
					: undefined;
	return (
		<div
			className={cx(
				"relative rounded-[11px] border border-hairline bg-[image:var(--card-grad)] shadow-[var(--shadow-sm)]",
				glint !== "none" && "border-hairline-strong",
				padded && "p-3.5",
				className,
			)}
			{...rest}
		>
			{glintStyle ? (
				<span
					aria-hidden="true"
					className="pointer-events-none absolute -top-px left-4 right-4 h-px"
					style={{ background: glintStyle }}
				/>
			) : null}
			{children}
		</div>
	);
}

export function UiSectionHead({
	icon,
	title,
	subtitle,
	actions,
	className,
}: {
	icon?: ReactNode;
	title: string;
	subtitle?: string;
	actions?: ReactNode;
	className?: string;
}) {
	return (
		<div className={cx("flex items-center justify-between gap-3", className)}>
			<div className="min-w-0">
				<div className="flex items-center gap-2 text-[13.5px] font-semibold tracking-[-0.01em] text-ink">
					{icon ? <span className="inline-flex shrink-0 text-gold">{icon}</span> : null}
					<span className="truncate">{title}</span>
				</div>
				{subtitle ? <p className="mt-0.5 text-[11.5px] text-ink-muted">{subtitle}</p> : null}
			</div>
			{actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
		</div>
	);
}

export function UiSegmented<T extends string>({
	value,
	options,
	onChange,
	className,
	ariaLabel,
}: {
	value: T;
	options: Array<{ value: T; label: ReactNode; title?: string }>;
	onChange: (next: T) => void;
	className?: string;
	ariaLabel?: string;
}) {
	return (
		<div
			role="group"
			aria-label={ariaLabel}
			className={cx(
				"inline-flex items-center gap-0.5 rounded-[8px] border border-hairline-subtle bg-[var(--overlay-1)] p-0.5",
				className,
			)}
		>
			{options.map((opt) => {
				const active = opt.value === value;
				return (
					<button
						key={opt.value}
						type="button"
						title={opt.title}
						aria-pressed={active}
						onClick={() => onChange(opt.value)}
						className={cx(
							"inline-flex h-[24px] items-center justify-center gap-1 rounded-[6px] px-2.5 text-[11.5px] transition-colors cursor-pointer whitespace-nowrap",
							active
								? "bg-elevated text-ink font-semibold border border-hairline-strong shadow-[var(--shadow-sm)]"
								: "text-ink-muted hover:text-ink border border-transparent",
						)}
					>
						{opt.label}
					</button>
				);
			})}
		</div>
	);
}

export function UiEmptyState({
	icon,
	title,
	description,
	action,
	className,
}: {
	icon?: ReactNode;
	title: string;
	description?: string;
	action?: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cx(
				"flex flex-col items-center justify-center gap-2 rounded-[11px] border border-dashed border-hairline bg-[var(--overlay-1)] px-5 py-8 text-center",
				className,
			)}
		>
			{icon ? <div className="text-ink-muted opacity-70">{icon}</div> : null}
			<div className="text-[13px] font-semibold text-ink">{title}</div>
			{description ? <p className="max-w-[360px] text-[12px] text-ink-muted">{description}</p> : null}
			{action ? <div className="mt-1">{action}</div> : null}
		</div>
	);
}
