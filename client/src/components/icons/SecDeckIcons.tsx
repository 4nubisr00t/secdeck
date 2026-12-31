import type { SVGProps } from "react";

export interface TacticalIconProps extends Omit<SVGProps<SVGSVGElement>, "width" | "height"> {
	size?: number;
	strokeWidth?: number;
}

function baseProps(size: number, strokeWidth: number, rest: Omit<TacticalIconProps, "size" | "strokeWidth">) {
	return {
		width: size,
		height: size,
		viewBox: "0 0 24 24",
		fill: "none",
		stroke: "currentColor",
		strokeWidth,
		strokeLinecap: "square" as const,
		strokeLinejoin: "miter" as const,
		...rest,
	};
}

/* ── Layout Mode Icons (Titlebar & Sidebar Rail) ─────────────────────────── */

export function IconModeChat({ size = 15, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M4 5H17L20 8V16H9L5 19.5V16H4V5Z" />
			<path d="M8 10.5H13.5" />
			<rect x="15.2" y="9.6" width="1.6" height="1.8" fill="currentColor" stroke="none" />
		</svg>
	);
}

export function IconModeSplit({ size = 15, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M3.5 5H18L20.5 7.5V19H3.5V5Z" />
			<path d="M11.5 5V19" />
			<path d="M6.5 9.5H8.5M6.5 13H8.5" strokeOpacity="0.65" />
			<rect x="14.5" y="10.5" width="3" height="3" fill="currentColor" stroke="none" opacity="0.85" />
		</svg>
	);
}

export function IconModeCanvas({ size = 15, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M7.5 12H11.5M14.5 9.5L16.8 7.5M14.5 14.5L16.8 16.5" />
			<rect x="3" y="9.5" width="4.5" height="5" />
			<polygon points="13,9 15.5,12 13,15 10.5,12" />
			<rect x="17" y="4.5" width="4" height="4" />
			<rect x="17" y="15.5" width="4" height="4" fill="currentColor" fillOpacity="0.22" />
		</svg>
	);
}

export function IconModeBrowser({ size = 15, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<rect x="3.2" y="4.5" width="17.6" height="15" rx="1.4" />
			<path d="M3.2 8.5H20.8" />
			<circle cx="12" cy="13.8" r="3.1" />
			<path d="M8.9 13.8H15.1M12 10.7C13.4 12.1 13.4 15.5 12 16.9M12 10.7C10.6 12.1 10.6 15.5 12 16.9" strokeOpacity="0.75" />
			<circle cx="5.9" cy="6.5" r="0.55" fill="currentColor" stroke="none" />
			<circle cx="7.8" cy="6.5" r="0.55" fill="currentColor" stroke="none" />
		</svg>
	);
}

/* ── Execution Mode Icons (Composer Solo / Swarm) ────────────────────────── */

export function IconSolo({ size = 13, strokeWidth = 1.65, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<polygon points="12,3.5 20.5,12 12,20.5 3.5,12" />
			<path d="M12 2V6M12 18V22M2 12H6M18 12H22" />
			<rect x="10.8" y="10.8" width="2.4" height="2.4" fill="currentColor" stroke="none" />
		</svg>
	);
}

export function IconSwarm({ size = 13, strokeWidth = 1.65, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<rect x="4" y="4" width="5.5" height="5.5" />
			<rect x="14.5" y="4" width="5.5" height="5.5" />
			<rect x="4" y="14.5" width="5.5" height="5.5" />
			<rect x="14.5" y="14.5" width="5.5" height="5.5" fill="currentColor" fillOpacity="0.25" />
			<path d="M9.5 6.75H14.5M6.75 9.5V14.5M17.25 9.5V14.5M9.5 17.25H14.5" strokeOpacity="0.7" />
		</svg>
	);
}

/* ── Shell / Titlebar / Sidebar Icons ────────────────────────────────────── */

export function IconArsenal({ size = 14, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M4 4H10V10H4V4Z" />
			<path d="M14 4H18L20 6V10H14V4Z" fill="currentColor" fillOpacity="0.18" />
			<path d="M4 14H10V20H4V14Z" />
			<path d="M14 14H20V20H14V14Z" />
			<rect x="16.2" y="6.2" width="1.6" height="1.6" fill="currentColor" stroke="none" />
		</svg>
	);
}

export function IconCommand({ size = 14, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M4 5.5H18L20 7.5V18.5H6L4 16.5V5.5Z" />
			<path d="M8.5 9.5L11.5 12L8.5 14.5" />
			<path d="M13 14.5H16" />
		</svg>
	);
}

export function IconDrawer({ size = 15, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M3.5 5H20.5V19H3.5V5Z" />
			<path d="M14.5 5V19" />
			<path d="M17 9.5H18M17 12.5H18" />
		</svg>
	);
}

export function IconSettingsHex({ size = 15, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<polygon points="12,3 19.8,7.5 19.8,16.5 12,21 4.2,16.5 4.2,7.5" />
			<polygon points="12,8.5 15.2,10.3 15.2,13.7 12,15.5 8.8,13.7 8.8,10.3" />
		</svg>
	);
}

export function IconGuideBook({ size = 15, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M5 4H16.5L19 6.5V20H5V4Z" />
			<path d="M9 9.5H15M9 13H13.5" />
			<rect x="9" y="15.8" width="2" height="1.5" fill="currentColor" stroke="none" />
		</svg>
	);
}

export function IconFolderClosed({ size = 14, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M3.5 6H9.5L11.5 8H20.5V18.5H3.5V6Z" />
		</svg>
	);
}

export function IconFolderOpen({ size = 14, strokeWidth = 1.6, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M3.5 6H9.5L11.5 8H19.5V11" />
			<path d="M3.5 18.5V6M3.5 18.5H18.5L21 11.5H6L3.5 18.5Z" fill="currentColor" fillOpacity="0.1" />
		</svg>
	);
}

export function IconSendVector({ size = 13, strokeWidth = 1.75, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M4 12H18.5M13.5 6.5L19.5 12L13.5 17.5" />
		</svg>
	);
}

/* ── OpsGraph HUD Icons ──────────────────────────────────────────────────── */

export function IconAutoLayout({ size = 13, strokeWidth = 1.65, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<rect x="3.5" y="4" width="6.5" height="6.5" />
			<rect x="14" y="4" width="6.5" height="6.5" />
			<rect x="3.5" y="13.5" width="6.5" height="6.5" />
			<path d="M14 13.5H20.5V20H14V13.5Z" fill="currentColor" fillOpacity="0.18" />
		</svg>
	);
}

/* ── 8 Bespoke OpsGraph Node Archetype Icons ─────────────────────────────── */

export function IconNodeScope({ size = 13, strokeWidth = 1.65, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M4 8V4H8M16 4H20V8M4 16V20H8M16 20H20V16" />
			<polygon points="12,8.2 15.8,12 12,15.8 8.2,12" />
		</svg>
	);
}

export function IconNodeAsset({ size = 13, strokeWidth = 1.65, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5" />
			<path d="M4 7.5L12 12L20 7.5M12 12V21" strokeOpacity="0.65" />
			<rect x="11" y="6.8" width="2" height="2" fill="currentColor" stroke="none" />
		</svg>
	);
}

export function IconNodeAnalysis({ size = 13, strokeWidth = 1.65, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<rect x="6" y="6" width="12" height="12" />
			<path d="M9 3V6M15 3V6M9 18V21M15 18V21M3 9H6M3 15H6M18 9H21M18 15H21" strokeOpacity="0.7" />
			<path d="M9.5 12H11L12 10L13.2 14L14.5 12H15" />
		</svg>
	);
}

export function IconNodeFinding({ size = 13, strokeWidth = 1.7, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<polygon points="12,3 21,12 12,21 3,12" fill="currentColor" fillOpacity="0.14" />
			<path d="M12 8.2V12.8" />
			<rect x="11" y="15" width="2" height="2" fill="currentColor" stroke="none" />
		</svg>
	);
}

export function IconNodeIntent({ size = 13, strokeWidth = 1.65, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<circle cx="12" cy="12" r="7.5" strokeDasharray="3.5 2.5" />
			<path d="M12 4.5V8M12 16V19.5M4.5 12H8M16 12H19.5" />
			<rect x="10.9" y="10.9" width="2.2" height="2.2" fill="currentColor" stroke="none" />
		</svg>
	);
}

export function IconNodeStep({ size = 13, strokeWidth = 1.7, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M6 7.5L11.5 12L6 16.5" />
			<path d="M13 16.5H18.5" />
		</svg>
	);
}

export function IconNodeReport({ size = 13, strokeWidth = 1.65, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M5 4H15L19 8V20H5V4Z" />
			<path d="M14.5 4V8.5H19" />
			<path d="M8.5 13L11 15.5L15.5 10.5" />
		</svg>
	);
}

export function IconNodeGroup({ size = 13, strokeWidth = 1.65, ...rest }: TacticalIconProps) {
	return (
		<svg {...baseProps(size, strokeWidth, rest)}>
			<path d="M4 8.5L12 4L20 8.5L12 13L4 8.5Z" />
			<path d="M4 13L12 17.5L20 13" strokeOpacity="0.72" />
			<path d="M4 16.8L12 21L20 16.8" strokeOpacity="0.42" />
		</svg>
	);
}
