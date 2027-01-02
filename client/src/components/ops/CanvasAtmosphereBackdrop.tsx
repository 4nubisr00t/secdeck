import { memo } from "react";

function mulberry32(seed: number): () => number {
	let s = seed;
	return () => {
		s += 0x6d2b79f5;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function gaussian(rand: () => number): number {
	let u = 0;
	let v = 0;
	while (u === 0) u = rand();
	while (v === 0) v = rand();
	return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

let cachedMilkyWayDataUrl: string | null = null;

function getMilkyWayDataUrl(): string {
	if (cachedMilkyWayDataUrl !== null) return cachedMilkyWayDataUrl;
	if (typeof document === "undefined") return "";
	const W = 1280;
	const H = 840;
	const canvas = document.createElement("canvas");
	canvas.width = W;
	canvas.height = H;
	const ctx = canvas.getContext("2d");
	if (!ctx) return "";

	// Deep celestial obsidian-navy sky base
	ctx.fillStyle = "#04060d";
	ctx.fillRect(0, 0, W, H);

	const rand = mulberry32(20270102);

	// Diagonal Milky Way nebula ribbon (-34°)
	ctx.save();
	ctx.translate(W * 0.5, H * 0.5);
	ctx.rotate((-34 * Math.PI) / 180);

	const drawNebula = (cx: number, cy: number, rx: number, ry: number, stops: Array<[number, string]>) => {
		ctx.save();
		ctx.translate(cx, cy);
		ctx.scale(1, ry / rx);
		const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
		for (const [offset, color] of stops) grad.addColorStop(offset, color);
		ctx.fillStyle = grad;
		ctx.beginPath();
		ctx.arc(0, 0, rx, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
	};

	drawNebula(0, 0, 860, 260, [
		[0, "rgba(116, 146, 214, 0.16)"],
		[0.52, "rgba(44, 58, 108, 0.06)"],
		[1, "rgba(4, 6, 13, 0)"],
	]);
	drawNebula(20, -6, 680, 140, [
		[0, "rgba(218, 230, 255, 0.22)"],
		[0.36, "rgba(142, 166, 224, 0.11)"],
		[0.72, "rgba(62, 78, 130, 0.035)"],
		[1, "rgba(4, 6, 13, 0)"],
	]);
	drawNebula(-130, 14, 380, 105, [
		[0, "rgba(244, 214, 166, 0.18)"],
		[0.45, "rgba(196, 148, 116, 0.075)"],
		[1, "rgba(4, 6, 13, 0)"],
	]);
	drawNebula(210, -24, 310, 86, [
		[0, "rgba(196, 216, 255, 0.18)"],
		[0.5, "rgba(96, 128, 200, 0.06)"],
		[1, "rgba(4, 6, 13, 0)"],
	]);
	// Subtle dark interstellar dust rift along galactic equator
	drawNebula(-10, 10, 520, 28, [
		[0, "rgba(2, 4, 10, 0.62)"],
		[0.62, "rgba(4, 6, 13, 0.20)"],
		[1, "rgba(4, 6, 13, 0)"],
	]);
	ctx.restore();

	// Star palette (moonlit silver, ice blue, warm champagne)
	const colors = [
		[255, 255, 255],
		[226, 236, 255],
		[206, 224, 255],
		[255, 245, 226],
		[246, 222, 180],
		[194, 212, 255],
	];

	const drawStar = (x: number, y: number, r: number, alpha: number, rgb: number[], glow: boolean) => {
		if (glow) {
			const gr = r * 5.2;
			const g = ctx.createRadialGradient(x, y, 0, x, y, gr);
			g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(alpha * 0.62).toFixed(2)})`);
			g.addColorStop(0.28, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(alpha * 0.18).toFixed(2)})`);
			g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
			ctx.fillStyle = g;
			ctx.beginPath();
			ctx.arc(x, y, gr, 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(2)})`;
		ctx.beginPath();
		ctx.arc(x, y, r, 0, Math.PI * 2);
		ctx.fill();
	};

	// 1,100 dense Milky Way band stars & shimmering fine stardust
	const angle = (-34 * Math.PI) / 180;
	const cosA = Math.cos(angle);
	const sinA = Math.sin(angle);
	for (let i = 0; i < 1100; i += 1) {
		const along = (rand() - 0.5) * 1680;
		const isDust = i < 650;
		const across = gaussian(rand) * (isDust ? 78 : 155);
		const x = W * 0.5 + along * cosA - across * sinA;
		const y = H * 0.5 + along * sinA + across * cosA;
		if (x < 0 || x > W || y < 0 || y > H) continue;
		const dist = Math.abs(across) / 150;
		const p = rand();
		const r = isDust
			? p > 0.94 ? 0.85 : 0.35 + rand() * 0.38
			: p > 0.965 ? 1.4 + rand() * 0.45 : p > 0.82 ? 0.88 + rand() * 0.32 : 0.45 + rand() * 0.35;
		const alpha = Math.min(0.98, Math.max(0.14, (0.24 + rand() * 0.7) * (1.14 - dist * 0.3)));
		const rgb = colors[Math.floor(rand() * colors.length)];
		drawStar(x, y, r, alpha, rgb, !isDust && r > 1.25);
	}

	// 260 deep-sky field stars across the entire frame
	for (let i = 0; i < 260; i += 1) {
		const x = rand() * W;
		const y = rand() * H;
		const r = rand() > 0.9 ? 1.15 : 0.42 + rand() * 0.42;
		const alpha = 0.16 + rand() * 0.5;
		const rgb = colors[Math.floor(rand() * colors.length)];
		drawStar(x, y, r, alpha, rgb, r > 1.05);
	}

	// Soft edge vignette so cards pop crisply
	const vig = ctx.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.32, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
	vig.addColorStop(0, "rgba(4,6,13,0)");
	vig.addColorStop(1, "rgba(2,3,8,0.72)");
	ctx.fillStyle = vig;
	ctx.fillRect(0, 0, W, H);

	cachedMilkyWayDataUrl = canvas.toDataURL("image/png");
	return cachedMilkyWayDataUrl;
}

/**
 * Pure static 60fps canvas atmosphere:
 * - Dark mode: single GPU-cached bitmap of a 1,360-star diagonal Milky Way with soft radial starlight cores.
 * - Light mode: zero-filter sunlit Xuan rice paper rendered with pure layered CSS gradients.
 * Zero props, zero subscriptions, renders strictly once (zero pan/zoom overhead).
 */
export const CanvasAtmosphereBackdrop = memo(
	function CanvasAtmosphereBackdrop() {
		const milkyWaySrc = getMilkyWayDataUrl();
		return (
			<div className="canvas-atmosphere-root" aria-hidden="true">
				{milkyWaySrc && (
					<img
						className="canvas-backdrop-layer canvas-backdrop-milkyway"
						src={milkyWaySrc}
						alt=""
						decoding="async"
						draggable={false}
					/>
				)}
				<div className="canvas-backdrop-layer canvas-backdrop-xuan" />
			</div>
		);
	},
	() => true,
);
