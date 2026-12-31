import { useCallback, useEffect, useRef, useState } from "react";

export interface DedSecSigilProps {
	size?: "sm" | "lg";
	interactive?: boolean;
	tiltX?: number;
	tiltY?: number;
	onGlitchPulse?: () => void;
}

/**
 * Authentic Watch Dogs 2 circular Fox / W-D monogram emblem.
 * Exact symmetrical 100x100 geometry matching the official circular mark:
 * - Unbroken enclosing circle (r=44.5)
 * - Continuous 6-vertex unicursal Fox / W-D star polygon (tall sharp twin ears,
 *   lower central crown apex, deep V chin)
 * - Signature horizontal cheek crossbar intersecting both inner diagonals
 */
function WatchDogsFoxPaths({
	strokeWidth = 3.8,
	ringStrokeWidth,
}: {
	strokeWidth?: number;
	ringStrokeWidth?: number;
}) {
	const ringW = ringStrokeWidth ?? strokeWidth * 0.92;
	return (
		<>
			<circle cx="50" cy="50" r="44.5" strokeWidth={ringW} />
			<path
				d="M25.5 67 L24.5 24 L50 81 L75.5 24 L74.5 67 L50 34 Z"
				strokeWidth={strokeWidth}
				strokeLinejoin="miter"
				strokeMiterlimit={7}
			/>
			<path
				d="M30.3 60.5 H69.7"
				strokeWidth={strokeWidth * 0.95}
				strokeLinecap="butt"
			/>
		</>
	);
}

export function DedSecSigil({
	size = "sm",
	interactive = false,
	tiltX = 0,
	tiltY = 0,
	onGlitchPulse,
}: DedSecSigilProps) {
	const [glitching, setGlitching] = useState(false);
	const [pulseKey, setPulseKey] = useState(0);
	const timerRef = useRef<number | null>(null);

	useEffect(() => {
		return () => {
			if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		};
	}, []);

	const triggerGlitch = useCallback(() => {
		if (!interactive) return;
		setGlitching(true);
		setPulseKey((k) => k + 1);
		onGlitchPulse?.();
		if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		timerRef.current = window.setTimeout(() => {
			setGlitching(false);
			timerRef.current = null;
		}, 300);
	}, [interactive, onGlitchPulse]);

	if (size === "sm") {
		return (
			<span className="dedsec-sigil-sm" aria-hidden="true">
				<svg
					viewBox="0 0 100 100"
					width="22"
					height="22"
					fill="none"
					xmlns="http://www.w3.org/2000/svg"
					className="dedsec-sigil-svg"
				>
					{/* 1px crimson editorial print-offset ghost (appears on hover) */}
					<g className="dedsec-ghost-crimson" stroke="var(--signal-crimson, #ff2e4c)">
						<WatchDogsFoxPaths strokeWidth={4.6} ringStrokeWidth={4.2} />
					</g>
					{/* Primary stark ivory-platinum Watch Dogs 2 circular Fox monogram */}
					<g className="dedsec-mask-core" stroke="var(--text, #f3f4f6)">
						<WatchDogsFoxPaths strokeWidth={4.6} ringStrokeWidth={4.2} />
					</g>
				</svg>
			</span>
		);
	}

	const outerStyle = {
		transform: `translate3d(${(tiltX * 4).toFixed(2)}px, ${(tiltY * 4).toFixed(2)}px, 0)`,
	};
	const coreStyle = {
		transform: `translate3d(${(tiltX * -6).toFixed(2)}px, ${(tiltY * -6).toFixed(2)}px, 0)`,
	};

	return (
		<button
			type="button"
			className={`dedsec-sigil-hero${glitching ? " is-glitching" : ""}`}
			onClick={triggerGlitch}
			title="SECDECK // NEXUS FOX（点击触发错版脉冲）"
			aria-label="SecDeck 看门狗几何狐狸徽标，点击触发脉冲"
		>
			{pulseKey > 0 && <span key={pulseKey} className="dedsec-hero-sonar" aria-hidden="true" />}

			<svg
				viewBox="0 0 140 140"
				width="112"
				height="112"
				fill="none"
				xmlns="http://www.w3.org/2000/svg"
				className="dedsec-hero-svg"
				aria-hidden="true"
			>
				{/* Subtle machined optical instrument reticle */}
				<g style={outerStyle} className="dedsec-parallax-layer">
					{/* Hairline outer calibration ring */}
					<circle
						cx="70"
						cy="70"
						r="62"
						stroke="var(--text)"
						strokeOpacity="0.1"
						strokeWidth="0.9"
					/>
					{/* Slow rotating precision degree ticks */}
					<g className="dedsec-ring-cw">
						<circle
							cx="70"
							cy="70"
							r="56"
							stroke="var(--text)"
							strokeOpacity="0.16"
							strokeWidth="0.9"
							strokeDasharray="2 12 18 12"
						/>
						{/* Single orbiting Leica crimson micro-pip */}
						<circle cx="70" cy="14" r="2.2" fill="var(--signal-crimson, #ff2e4c)" />
						<circle cx="70" cy="126" r="1.4" fill="var(--text)" fillOpacity="0.45" />
					</g>
					{/* Four razor-sharp architectural corner register marks */}
					<g stroke="var(--text)" strokeOpacity="0.32" strokeWidth="1">
						<path d="M14 24V14H24" />
						<path d="M116 14H126V24" />
						<path d="M14 116V126H24" />
						<path d="M116 126H126V116" />
					</g>
				</g>

				{/* Center Watch Dogs 2 Circular Fox Monogram with 1px editorial print-offset layers */}
				<g style={coreStyle} className="dedsec-parallax-layer">
					<g transform="translate(20 20)" className="dedsec-hero-ghost-crimson" stroke="var(--signal-crimson, #ff2e4c)">
						<WatchDogsFoxPaths strokeWidth={3.3} ringStrokeWidth={3.0} />
					</g>
					<g transform="translate(20 20)" className="dedsec-hero-ghost-silver" stroke="#94a3b8">
						<WatchDogsFoxPaths strokeWidth={3.3} ringStrokeWidth={3.0} />
					</g>
					<g transform="translate(20 20)" className="dedsec-hero-mask" stroke="var(--text, #f3f4f6)">
						<WatchDogsFoxPaths strokeWidth={3.4} ringStrokeWidth={3.1} />
					</g>
				</g>
			</svg>
		</button>
	);
}
