import { useEffect, useRef } from "react";

export interface DedSecEmptyCanvasProps {
	pointerRef: React.RefObject<{ x: number; y: number; active: boolean }>;
}

interface SonarPing {
	x: number;
	y: number;
	radius: number;
	maxRadius: number;
	alpha: number;
}

interface LightWisp {
	axis: "x" | "y";
	lineIdx: number;
	pos: number;
	speed: number;
	length: number;
}

const GRID_STEP = 48;
const SPOT_RADIUS = 170;

function prefersReducedMotion(): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
	return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isLightTheme(): boolean {
	if (typeof document === "undefined") return false;
	return document.documentElement.dataset.theme === "light";
}

/**
 * Restrained architectural monochrome depth field rendered behind EmptyStage.
 * - Ultra-subtle platinum dot-matrix with a soft pointer spotlight (no loud neon spiderwebs).
 * - Single Leica-crimson focal crosshair snaps to the nearest lattice coordinate under cursor.
 * - Click emits a clean hairline platinum-to-crimson precision acoustic ring.
 */
export function DedSecEmptyCanvas({ pointerRef }: DedSecEmptyCanvasProps) {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const parent = canvas.parentElement;
		if (!parent) return;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;

		let width = 0;
		let height = 0;
		let dpr = 1;
		let rafId = 0;
		let disposed = false;
		const pings: SonarPing[] = [];
		const wisps: LightWisp[] = [];

		const seedWisps = () => {
			wisps.length = 0;
			const cols = Math.max(4, Math.floor(width / GRID_STEP));
			const rows = Math.max(4, Math.floor(height / GRID_STEP));
			for (let i = 0; i < 3; i += 1) {
				const isX = i % 2 === 0;
				wisps.push({
					axis: isX ? "x" : "y",
					lineIdx: 1 + ((i * 4 + 2) % Math.max(2, isX ? rows - 1 : cols - 1)),
					pos: (i * 230) % Math.max(240, isX ? width : height),
					speed: 0.35 + i * 0.14,
					length: 72 + i * 18,
				});
			}
		};

		const resize = () => {
			const rect = parent.getBoundingClientRect();
			width = Math.max(1, Math.floor(rect.width));
			height = Math.max(1, Math.floor(rect.height));
			dpr = Math.min(window.devicePixelRatio || 1, 2);
			canvas.width = Math.floor(width * dpr);
			canvas.height = Math.floor(height * dpr);
			canvas.style.width = `${width}px`;
			canvas.style.height = `${height}px`;
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			seedWisps();
		};

		const onPointerDown = (ev: PointerEvent) => {
			if (isLightTheme() || prefersReducedMotion()) return;
			const target = ev.target;
			if (target instanceof Element && target.closest("button, a, input")) return;
			const rect = canvas.getBoundingClientRect();
			pings.push({
				x: ev.clientX - rect.left,
				y: ev.clientY - rect.top,
				radius: 6,
				maxRadius: 175,
				alpha: 0.45,
			});
			if (pings.length > 4) pings.shift();
		};

		const drawFrame = (staticOnly: boolean) => {
			ctx.clearRect(0, 0, width, height);
			if (isLightTheme()) return;

			const offsetX = Math.floor((width % GRID_STEP) / 2);
			const offsetY = Math.floor((height % GRID_STEP) / 2);
			const ptr = pointerRef.current;
			const px = ptr?.active ? ptr.x : -9999;
			const py = ptr?.active ? ptr.y : -9999;

			// Soft overhead architectural studio light well near pointer
			if (!staticOnly && ptr?.active) {
				const glow = ctx.createRadialGradient(px, py, 0, px, py, SPOT_RADIUS);
				glow.addColorStop(0, "rgba(255, 255, 255, 0.032)");
				glow.addColorStop(0.55, "rgba(255, 46, 76, 0.012)");
				glow.addColorStop(1, "rgba(0, 0, 0, 0)");
				ctx.fillStyle = glow;
				ctx.fillRect(px - SPOT_RADIUS, py - SPOT_RADIUS, SPOT_RADIUS * 2, SPOT_RADIUS * 2);
			}

			let nearestX = -1;
			let nearestY = -1;
			let nearestDist = Infinity;

			// 1. Monochrome architectural micro-lattice (platinum dots + crisp local crosshairs)
			for (let x = offsetX; x < width; x += GRID_STEP) {
				for (let y = offsetY; y < height; y += GRID_STEP) {
					const dist = Math.hypot(x - px, y - py);
					if (dist < nearestDist) {
						nearestDist = dist;
						nearestX = x;
						nearestY = y;
					}
					const hot = !staticOnly && dist < SPOT_RADIUS;
					if (hot) {
						const influence = 1 - dist / SPOT_RADIUS;
						const arm = 2.2 + influence * 2.4;
						ctx.strokeStyle = `rgba(243, 244, 246, ${(0.10 + influence * 0.34).toFixed(3)})`;
						ctx.lineWidth = 0.85;
						ctx.beginPath();
						ctx.moveTo(x - arm, y);
						ctx.lineTo(x + arm, y);
						ctx.moveTo(x, y - arm);
						ctx.lineTo(x, y + arm);
						ctx.stroke();
					} else {
						ctx.fillStyle = "rgba(243, 244, 246, 0.085)";
						ctx.fillRect(x - 0.65, y - 0.65, 1.3, 1.3);
					}
				}
			}

			// 2. Single precision Leica-crimson focal anchor snapping to nearest grid intersection
			if (!staticOnly && ptr?.active && nearestDist < GRID_STEP * 1.4 && nearestX >= 0) {
				ctx.strokeStyle = "rgba(255, 46, 76, 0.72)";
				ctx.lineWidth = 1;
				ctx.beginPath();
				ctx.moveTo(nearestX - 5.5, nearestY);
				ctx.lineTo(nearestX + 5.5, nearestY);
				ctx.moveTo(nearestX, nearestY - 5.5);
				ctx.lineTo(nearestX, nearestY + 5.5);
				ctx.stroke();

				// Delicate hairline connecting snapped node to cursor
				ctx.strokeStyle = "rgba(243, 244, 246, 0.14)";
				ctx.lineWidth = 0.7;
				ctx.beginPath();
				ctx.moveTo(nearestX, nearestY);
				ctx.lineTo(px, py);
				ctx.stroke();

				// Tiny technical coordinate stamp
				const col = Math.round((nearestX - offsetX) / GRID_STEP);
				const row = Math.round((nearestY - offsetY) / GRID_STEP);
				ctx.font = '500 9px "JetBrains Mono", Consolas, monospace';
				ctx.fillStyle = "rgba(243, 244, 246, 0.42)";
				ctx.fillText(
					`${String(col).padStart(2, "0")}:${String(row).padStart(2, "0")}`,
					nearestX + 8,
					nearestY - 6,
				);
			}

			if (staticOnly) return;

			// 3. Quiet platinum hairline light wisps gliding along major axis lines
			for (const w of wisps) {
				w.pos += w.speed;
				const limit = w.axis === "x" ? width + w.length : height + w.length;
				if (w.pos > limit) w.pos = -w.length;
				if (w.axis === "x") {
					const y = offsetY + w.lineIdx * GRID_STEP;
					if (y < height) {
						const grad = ctx.createLinearGradient(w.pos - w.length, y, w.pos, y);
						grad.addColorStop(0, "rgba(243, 244, 246, 0)");
						grad.addColorStop(1, "rgba(243, 244, 246, 0.14)");
						ctx.strokeStyle = grad;
						ctx.lineWidth = 0.9;
						ctx.beginPath();
						ctx.moveTo(w.pos - w.length, y);
						ctx.lineTo(w.pos, y);
						ctx.stroke();
					}
				} else {
					const x = offsetX + w.lineIdx * GRID_STEP;
					if (x < width) {
						const grad = ctx.createLinearGradient(x, w.pos - w.length, x, w.pos);
						grad.addColorStop(0, "rgba(243, 244, 246, 0)");
						grad.addColorStop(1, "rgba(243, 244, 246, 0.12)");
						ctx.strokeStyle = grad;
						ctx.lineWidth = 0.9;
						ctx.beginPath();
						ctx.moveTo(x, w.pos - w.length);
						ctx.lineTo(x, w.pos);
						ctx.stroke();
					}
				}
			}

			// 4. Precision click sonar rings
			for (let i = pings.length - 1; i >= 0; i -= 1) {
				const ping = pings[i];
				ping.radius += 2.8;
				ping.alpha *= 0.945;
				if (ping.radius >= ping.maxRadius || ping.alpha < 0.012) {
					pings.splice(i, 1);
					continue;
				}
				ctx.beginPath();
				ctx.arc(ping.x, ping.y, ping.radius, 0, Math.PI * 2);
				ctx.strokeStyle = `rgba(255, 46, 76, ${(ping.alpha * 0.85).toFixed(3)})`;
				ctx.lineWidth = 1;
				ctx.stroke();
			}
		};

		resize();

		const reduced = prefersReducedMotion();
		if (reduced) {
			drawFrame(true);
		} else {
			const tick = () => {
				if (disposed) return;
				if (!document.hidden) drawFrame(false);
				rafId = window.requestAnimationFrame(tick);
			};
			rafId = window.requestAnimationFrame(tick);
		}

		const ro =
			typeof ResizeObserver !== "undefined"
				? new ResizeObserver(() => {
						resize();
						if (reduced) drawFrame(true);
					})
				: null;
		ro?.observe(parent);
		parent.addEventListener("pointerdown", onPointerDown, { passive: true });

		return () => {
			disposed = true;
			if (rafId) window.cancelAnimationFrame(rafId);
			ro?.disconnect();
			parent.removeEventListener("pointerdown", onPointerDown);
		};
	}, [pointerRef]);

	return <canvas ref={canvasRef} className="dedsec-empty-canvas" aria-hidden="true" />;
}
