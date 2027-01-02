export interface DedSecSigilProps {
	size?: "sm" | "lg";
	/** Optional explicit width/height override for celestial orb centers. */
	pixelSize?: number;
}

/**
 * Authentic Watch Dogs 2 circular Fox / W-D monogram emblem.
 * Preserves the exact symmetrical 100x100 geometry:
 * - Enclosing ring (r=43.5)
 * - Continuous 6-vertex Fox / W-D polygon
 * - Cheek crossbar tinted with V6 signature carmine (velvet carmine / cinnabar)
 */
function WatchDogsFoxPaths({
	strokeWidth = 4.2,
	ringStrokeWidth,
	barColor = "var(--accent-carmine, #d97580)",
}: {
	strokeWidth?: number;
	ringStrokeWidth?: number;
	barColor?: string;
}) {
	const ringW = ringStrokeWidth ?? strokeWidth * 0.88;
	return (
		<>
			<circle cx="50" cy="50" r="43.5" stroke="var(--text)" strokeWidth={ringW} />
			<path
				d="M25.5 67 L24.5 24 L50 81 L75.5 24 L74.5 67 L50 34 Z"
				stroke="var(--text)"
				strokeWidth={strokeWidth}
				strokeLinejoin="miter"
				strokeMiterlimit={7}
			/>
			<path
				d="M30.3 60.5 H69.7"
				stroke={barColor}
				strokeWidth={strokeWidth * 0.96}
				strokeLinecap="butt"
			/>
		</>
	);
}

export function DedSecSigil({ size = "sm", pixelSize }: DedSecSigilProps) {
	if (size === "sm") {
		const dim = pixelSize ?? 21;
		return (
			<span className="dedsec-sigil-sm" aria-hidden="true">
				<svg
					viewBox="0 0 100 100"
					width={dim}
					height={dim}
					fill="none"
					xmlns="http://www.w3.org/2000/svg"
					className="dedsec-sigil-svg"
				>
					<WatchDogsFoxPaths strokeWidth={4.8} ringStrokeWidth={4.4} />
				</svg>
			</span>
		);
	}

	const dim = pixelSize ?? 42;
	return (
		<div className="dedsec-sigil-hero-wrap" aria-hidden="true">
			<span className="dedsec-sigil-halo" />
			<div className="dedsec-sigil-badge">
				<svg
					viewBox="0 0 100 100"
					width={dim}
					height={dim}
					fill="none"
					xmlns="http://www.w3.org/2000/svg"
				>
					<WatchDogsFoxPaths strokeWidth={4.0} ringStrokeWidth={3.4} />
				</svg>
			</div>
		</div>
	);
}
