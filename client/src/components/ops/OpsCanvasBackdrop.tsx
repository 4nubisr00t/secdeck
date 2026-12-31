import { useViewport } from "@xyflow/react";
import { useMemo } from "react";

export interface OpsCanvasBackdropProps {
	canvasWidth: number;
}

/**
 * Multi-layer architectural depth backdrop rendered INSIDE <ReactFlow> so it syncs
 * live with viewport pan & zoom at real parallax depth:
 * - Layer A: 0.35× parallax ctOS / Palantir tactical topography (concentric range arcs,
 *   45° structural sector lines, calibrated azimuth ticks, subtle zone indices).
 * - Layer B: Live CAD / Oscilloscope graduated coordinate rulers along top & left edges
 *   that glide and rescale in lockstep as the operator pans or zooms.
 */
export function OpsCanvasBackdrop({ canvasWidth }: OpsCanvasBackdropProps) {
	const viewport = useViewport();

	// 0.35× subtle parallax offset so the deep architectural layer floats physically behind nodes
	const px = Math.round((viewport.x * 0.22) % 240);
	const py = Math.round((viewport.y * 0.22) % 240);
	const pScale = 0.88 + Math.min(0.28, Math.max(-0.18, (viewport.zoom - 0.8) * 0.24));

	// Compute clean world-space step for live CAD rulers based on current zoom
	const { topTicks, leftTicks } = useMemo(() => {
		const z = Math.max(0.25, viewport.zoom);
		// Pick a crisp step (120 / 240 / 480 world px) so ticks stay ~75–150px apart on screen
		const worldStep = z < 0.45 ? 480 : z < 0.85 ? 240 : 120;
		const screenStep = worldStep * z;
		const spanW = Math.max(canvasWidth || 1280, 900);
		const spanH = 960;

		const startWorldX = Math.floor(-viewport.x / z / worldStep) * worldStep;
		const tTicks: Array<{ pos: number; label: string }> = [];
		for (let wx = startWorldX; ; wx += worldStep) {
			const sx = wx * z + viewport.x;
			if (sx > spanW + 40) break;
			if (sx >= 32) {
				tTicks.push({ pos: Math.round(sx), label: `${wx >= 0 ? "+" : ""}${wx}` });
			}
			if (tTicks.length > 24 || screenStep < 32) break;
		}

		const startWorldY = Math.floor(-viewport.y / z / worldStep) * worldStep;
		const lTicks: Array<{ pos: number; label: string }> = [];
		for (let wy = startWorldY; ; wy += worldStep) {
			const sy = wy * z + viewport.y;
			if (sy > spanH + 40) break;
			if (sy >= 36) {
				lTicks.push({ pos: Math.round(sy), label: `${wy >= 0 ? "+" : ""}${wy}` });
			}
			if (lTicks.length > 20 || screenStep < 32) break;
		}

		return { topTicks: tTicks, leftTicks: lTicks };
	}, [viewport.x, viewport.y, viewport.zoom, canvasWidth]);

	return (
		<div className="ops-backdrop-root" aria-hidden="true">
			{/* Layer A: Parallax architectural topography & calibrated radar arcs */}
			<svg
				className="ops-backdrop-topo"
				viewBox="0 0 1440 900"
				preserveAspectRatio="xMidYMid slice"
				style={{
					transform: `translate3d(${px}px, ${py}px, 0) scale(${pScale.toFixed(3)})`,
				}}
			>
				<defs>
					<radialGradient id="opsTopoVignette" cx="50%" cy="46%" r="58%">
						<stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
						<stop offset="72%" stopColor="#ffffff" stopOpacity="0.48" />
						<stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
					</radialGradient>
					<mask id="opsTopoFade">
						<rect width="1440" height="900" fill="url(#opsTopoVignette)" />
					</mask>
				</defs>

				<g mask="url(#opsTopoFade)" fill="none">
					{/* Concentric architectural azimuth rings */}
					<circle cx="720" cy="445" r="190" stroke="currentColor" strokeOpacity="0.11" strokeWidth="1" />
					<circle
						cx="720"
						cy="445"
						r="330"
						stroke="currentColor"
						strokeOpacity="0.10"
						strokeWidth="1"
						strokeDasharray="4 10 24 10"
					/>
					<circle cx="720" cy="445" r="490" stroke="currentColor" strokeOpacity="0.08" strokeWidth="1" />
					<circle
						cx="720"
						cy="445"
						r="670"
						stroke="currentColor"
						strokeOpacity="0.06"
						strokeWidth="1"
						strokeDasharray="2 14"
					/>

					{/* Calibrated crosshair datum axes + 45° tactical sector beams */}
					<line x1="720" y1="0" x2="720" y2="900" stroke="currentColor" strokeOpacity="0.075" strokeWidth="1" />
					<line x1="0" y1="445" x2="1440" y2="445" stroke="currentColor" strokeOpacity="0.075" strokeWidth="1" />
					<line
						x1="220"
						y1="-55"
						x2="1220"
						y2="945"
						stroke="currentColor"
						strokeOpacity="0.05"
						strokeWidth="1"
						strokeDasharray="6 12"
					/>
					<line
						x1="1220"
						y1="-55"
						x2="220"
						y2="945"
						stroke="currentColor"
						strokeOpacity="0.05"
						strokeWidth="1"
						strokeDasharray="6 12"
					/>

					{/* Geometric ctOS architectural contour polygons */}
					<polygon
						points="720,165 962,305 962,585 720,725 478,585 478,305"
						stroke="currentColor"
						strokeOpacity="0.09"
						strokeWidth="1"
					/>
					<path
						d="M110 210 H290 L340 260 H478 M1330 210 H1150 L1100 260 H962 M110 680 H290 L340 630 H478 M1330 680 H1150 L1100 630 H962"
						stroke="currentColor"
						strokeOpacity="0.08"
						strokeWidth="1"
					/>

					{/* Cardinal Leica crimson micro-anchors at the 330px ring intersections */}
					<g stroke="var(--signal-crimson, #ff2e4c)" strokeOpacity="0.55" strokeWidth="1.2">
						<path d="M715 115 H725 M720 110 V120" />
						<path d="M715 775 H725 M720 770 V780" />
						<path d="M385 445 H395 M390 440 V450" />
						<path d="M1045 445 H1055 M1050 440 V450" />
					</g>

					{/* Subtle architectural sector coordinates */}
					<g
						fill="currentColor"
						fillOpacity="0.20"
						fontFamily='"JetBrains Mono", Consolas, monospace'
						fontSize="9.5"
						letterSpacing="1.6"
					>
						<text x="136" y="198">SEC-01 // RECONNAISSANCE</text>
						<text x="1084" y="198">SEC-02 // EXPLOITATION</text>
						<text x="136" y="704">DATUM // 000.0° AZ</text>
						<text x="1084" y="704">GRID // 120PX MAJOR</text>
					</g>
				</g>
			</svg>

			{/* Layer B: Live CAD Coordinate Rulers synced to ReactFlow pan & zoom */}
			<div className="ops-ruler-top">
				{topTicks.map((t) => (
					<span key={`tx-${t.label}`} className="ops-ruler-tick-x" style={{ left: t.pos }}>
						<i>{t.label}</i>
					</span>
				))}
			</div>
			<div className="ops-ruler-left">
				{leftTicks.map((t) => (
					<span key={`ty-${t.label}`} className="ops-ruler-tick-y" style={{ top: t.pos }}>
						<i>{t.label}</i>
					</span>
				))}
			</div>
		</div>
	);
}
