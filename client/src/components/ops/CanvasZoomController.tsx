import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
	getNodesBounds,
	getViewportForBounds,
	useReactFlow,
	useViewport,
	type Viewport,
} from "@xyflow/react";
import { Map as MapIcon, Maximize2, Minus, Plus } from "lucide-react";

const MIN_ZOOM = 0.28;
const MAX_ZOOM = 1.85;
const HUD_TOP_CLEARANCE = 72;
const DOCK_BOTTOM_CLEARANCE = 60;
const SIDE_PADDING = 18;

function clamp(v: number, lo: number, hi: number): number {
	return Math.max(lo, Math.min(hi, v));
}

function easeOutCubic(t: number): number {
	return 1 - (1 - t) ** 3;
}

function prefersReducedMotion(): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
	return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isInsideNestedScrollable(target: EventTarget | null, boundary: HTMLElement): boolean {
	let el = target instanceof HTMLElement ? target : null;
	while (el && el !== boundary) {
		if (
			el.classList.contains("ops-manage-scroll") ||
			el.classList.contains("canvas-overflow-menu") ||
			el.classList.contains("node-subwin-panel") ||
			el.classList.contains("ledger-drawer") ||
			el.classList.contains("canvas-hud") ||
			el.classList.contains("canvas-zoom-dock")
		) {
			return true;
		}
		el = el.parentElement;
	}
	return false;
}

export interface CanvasLayoutBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface CanvasZoomControllerProps {
	containerRef: React.RefObject<HTMLDivElement | null>;
	workspaceMode: string;
	graphContextKey: string;
	isGraphSynced: boolean;
	flowReady: boolean;
	layoutSeed: number;
	layoutBounds: CanvasLayoutBounds | null;
	nodeCount: number;
	openWindowCount: number;
	canvasWidth: number;
	showSelectionCapsule: boolean;
	showMiniMap: boolean;
	onToggleMiniMap: () => void;
}

export function CanvasZoomController({
	containerRef,
	workspaceMode,
	graphContextKey,
	isGraphSynced,
	flowReady,
	layoutSeed,
	layoutBounds,
	nodeCount,
	openWindowCount,
	canvasWidth,
	showSelectionCapsule,
	showMiniMap,
	onToggleMiniMap,
}: CanvasZoomControllerProps) {
	const { getNodes, getViewport, setViewport } = useReactFlow();
	const viewport = useViewport();

	const tweenRafRef = useRef<number>(0);
	const springRafRef = useRef<number>(0);
	const springCurrentRef = useRef<Viewport | null>(null);
	const springTargetRef = useRef<Viewport | null>(null);
	const springLastTsRef = useRef<number>(0);

	// Per-context (workspace + session/scope + viewMode) viewport memory for flicker-free switching.
	const viewportMemoryRef = useRef<Map<string, Viewport>>(new Map());
	const framedContextRef = useRef<string | null>(null);
	const userInteractedRef = useRef<boolean>(false);
	const prevLayoutRef = useRef({
		contextKey: graphContextKey,
		layoutSeed,
		workspaceMode,
		openWindowCount,
		canvasWidth,
		nodeCount,
	});

	const cancelAllAnimations = useCallback(() => {
		if (tweenRafRef.current) {
			cancelAnimationFrame(tweenRafRef.current);
			tweenRafRef.current = 0;
		}
		if (springRafRef.current) {
			cancelAnimationFrame(springRafRef.current);
			springRafRef.current = 0;
		}
		springCurrentRef.current = null;
		springTargetRef.current = null;
	}, []);

	const animateToViewport = useCallback(
		(target: Viewport, durationMs = 280) => {
			cancelAllAnimations();
			const clampedTarget: Viewport = {
				x: target.x,
				y: target.y,
				zoom: clamp(target.zoom, MIN_ZOOM, MAX_ZOOM),
			};
			if (durationMs <= 0 || prefersReducedMotion()) {
				setViewport(clampedTarget, { duration: 0 });
				return;
			}
			const start = getViewport();
			const startTs = performance.now();
			const tick = (now: number) => {
				const rawT = clamp((now - startTs) / durationMs, 0, 1);
				const e = easeOutCubic(rawT);
				setViewport(
					{
						x: start.x + (clampedTarget.x - start.x) * e,
						y: start.y + (clampedTarget.y - start.y) * e,
						zoom: start.zoom + (clampedTarget.zoom - start.zoom) * e,
					},
					{ duration: 0 },
				);
				if (rawT < 1) {
					tweenRafRef.current = requestAnimationFrame(tick);
				} else {
					tweenRafRef.current = 0;
				}
			};
			tweenRafRef.current = requestAnimationFrame(tick);
		},
		[cancelAllAnimations, getViewport, setViewport],
	);

	const computeSmartFitViewport = useCallback(
		(preferMeasured = true): Viewport | null => {
			const container = containerRef.current;
			if (!container) return null;
			const rect = container.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return null;

			let bounds: CanvasLayoutBounds | null = null;
			if (preferMeasured) {
				const nodes = getNodes();
				if (nodes.length > 0 && nodes.length === nodeCount) {
					const measured = getNodesBounds(nodes);
					if (measured.width > 0 && measured.height > 0) {
						bounds = measured;
					}
				}
			}
			if (!bounds) {
				bounds = layoutBounds;
			}
			if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;

			const usableWidth = Math.max(160, rect.width - SIDE_PADDING * 2);
			const usableHeight = Math.max(160, rect.height - HUD_TOP_CLEARANCE - DOCK_BOTTOM_CLEARANCE);

			const fitted = getViewportForBounds(bounds, usableWidth, usableHeight, MIN_ZOOM, 1.0, 0.04);
			const targetZoom = clamp(fitted.zoom, MIN_ZOOM, 1.0);
			const scaledW = bounds.width * targetZoom;
			const scaledH = bounds.height * targetZoom;

			const x = SIDE_PADDING + (usableWidth - scaledW) / 2 - bounds.x * targetZoom;
			const y = HUD_TOP_CLEARANCE + Math.max(0, (usableHeight - scaledH) / 2) - bounds.y * targetZoom;
			return { x, y, zoom: targetZoom };
		},
		[containerRef, getNodes, layoutBounds, nodeCount],
	);

	const handleSmoothFit = useCallback(
		(durationMs = 260) => {
			const target = computeSmartFitViewport(true);
			if (target) animateToViewport(target, durationMs);
		},
		[animateToViewport, computeSmartFitViewport],
	);

	const handleZoomStep = useCallback(
		(factor: number, durationMs = 260) => {
			const container = containerRef.current;
			const cur = springTargetRef.current ?? getViewport();
			const nextZoom = clamp(cur.zoom * factor, MIN_ZOOM, MAX_ZOOM);
			if (!container) {
				animateToViewport({ x: cur.x, y: cur.y, zoom: nextZoom }, durationMs);
				return;
			}
			const rect = container.getBoundingClientRect();
			const cx = rect.width / 2;
			const cy = rect.height / 2;
			const worldX = (cx - cur.x) / cur.zoom;
			const worldY = (cy - cur.y) / cur.zoom;
			animateToViewport(
				{
					x: cx - worldX * nextZoom,
					y: cy - worldY * nextZoom,
					zoom: nextZoom,
				},
				durationMs,
			);
		},
		[animateToViewport, containerRef, getViewport],
	);

	const handleResetZoom100 = useCallback(() => {
		const container = containerRef.current;
		const cur = getViewport();
		if (!container) {
			animateToViewport({ x: cur.x, y: cur.y, zoom: 1 }, 280);
			return;
		}
		const rect = container.getBoundingClientRect();
		const cx = rect.width / 2;
		const cy = rect.height / 2;
		const worldX = (cx - cur.x) / cur.zoom;
		const worldY = (cy - cur.y) / cur.zoom;
		animateToViewport({ x: cx - worldX, y: cy - worldY, zoom: 1 }, 280);
	}, [animateToViewport, containerRef, getViewport]);

	// Persist current viewport for the active context once it has been framed.
	useEffect(() => {
		if (!isGraphSynced || nodeCount === 0) return;
		if (framedContextRef.current !== graphContextKey) return;
		viewportMemoryRef.current.set(graphContextKey, {
			x: viewport.x,
			y: viewport.y,
			zoom: viewport.zoom,
		});
	}, [viewport, graphContextKey, isGraphSynced, nodeCount]);

	// Instant, pre-paint viewport restore or smart-fit when switching sessions/workspaces/views.
	// Eliminates the (0,0) jump, 110ms pause, and 300ms drift animation across the screen.
	useLayoutEffect(() => {
		if (workspaceMode === "chat" || !flowReady) return;
		if (!isGraphSynced) {
			cancelAllAnimations();
			return;
		}
		if (framedContextRef.current === graphContextKey) return;

		cancelAllAnimations();
		if (nodeCount === 0) {
			framedContextRef.current = graphContextKey;
			userInteractedRef.current = false;
			return;
		}

		const saved = viewportMemoryRef.current.get(graphContextKey);
		if (saved) {
			setViewport(saved, { duration: 0 });
			framedContextRef.current = graphContextKey;
			userInteractedRef.current = false;
			return;
		}

		const fitted = computeSmartFitViewport(false);
		if (!fitted) return;
		setViewport(fitted, { duration: 0 });
		viewportMemoryRef.current.set(graphContextKey, fitted);
		framedContextRef.current = graphContextKey;
		userInteractedRef.current = false;
	}, [
		graphContextKey,
		isGraphSynced,
		workspaceMode,
		flowReady,
		nodeCount,
		canvasWidth,
		cancelAllAnimations,
		computeSmartFitViewport,
		setViewport,
	]);

	// Smoothly re-frame ONLY for deliberate layout changes within the SAME session context
	// (auto-layout button, drawer toggle, split/canvas switch, panel resize, or initial node arrival).
	useEffect(() => {
		const prev = prevLayoutRef.current;
		const sameContext = prev.contextKey === graphContextKey;
		const layoutSeedChanged = prev.layoutSeed !== layoutSeed;
		const modeChanged = prev.workspaceMode !== workspaceMode;
		const windowsChanged = prev.openWindowCount !== openWindowCount;
		const widthChanged =
			prev.canvasWidth !== canvasWidth && prev.canvasWidth > 0 && canvasWidth > 0;
		const nodesGrewFromEmpty = prev.nodeCount === 0 && nodeCount > 0;
		const nodesChanged = prev.nodeCount !== nodeCount;

		prevLayoutRef.current = {
			contextKey: graphContextKey,
			layoutSeed,
			workspaceMode,
			openWindowCount,
			canvasWidth,
			nodeCount,
		};

		if (!sameContext || !isGraphSynced || workspaceMode === "chat" || nodeCount === 0) return;

		if (layoutSeedChanged) {
			viewportMemoryRef.current.delete(graphContextKey);
			userInteractedRef.current = false;
			const raf = requestAnimationFrame(() => handleSmoothFit(260));
			return () => cancelAnimationFrame(raf);
		}

		if (nodesGrewFromEmpty) {
			userInteractedRef.current = false;
			const raf = requestAnimationFrame(() => handleSmoothFit(220));
			return () => cancelAnimationFrame(raf);
		}

		const shouldRefit =
			modeChanged ||
			windowsChanged ||
			widthChanged ||
			(nodesChanged && !userInteractedRef.current);

		if (!shouldRefit) return;

		const delay = widthChanged && !windowsChanged && !modeChanged ? 70 : 16;
		const timer = window.setTimeout(() => {
			handleSmoothFit(220);
		}, delay);
		return () => window.clearTimeout(timer);
	}, [
		graphContextKey,
		isGraphSynced,
		layoutSeed,
		workspaceMode,
		openWindowCount,
		canvasWidth,
		nodeCount,
		handleSmoothFit,
	]);

	// 60fps pointer-anchored damped-spring wheel zoom on the canvas container.
	useEffect(() => {
		const el = containerRef.current;
		if (!el) return;

		const runSpring = (now: number) => {
			const current = springCurrentRef.current;
			const target = springTargetRef.current;
			if (!current || !target) {
				springRafRef.current = 0;
				return;
			}
			const dt = clamp((now - springLastTsRef.current) / 1000, 0.004, 0.05);
			springLastTsRef.current = now;
			const alpha = prefersReducedMotion() ? 1 : 1 - Math.exp(-15 * dt);

			current.zoom += (target.zoom - current.zoom) * alpha;
			current.x += (target.x - current.x) * alpha;
			current.y += (target.y - current.y) * alpha;

			const done =
				Math.abs(target.zoom - current.zoom) < 0.0006 &&
				Math.abs(target.x - current.x) < 0.3 &&
				Math.abs(target.y - current.y) < 0.3;

			if (done) {
				setViewport(target, { duration: 0 });
				springCurrentRef.current = null;
				springTargetRef.current = null;
				springRafRef.current = 0;
				return;
			}

			setViewport({ x: current.x, y: current.y, zoom: current.zoom }, { duration: 0 });
			springRafRef.current = requestAnimationFrame(runSpring);
		};

		const onWheel = (ev: WheelEvent) => {
			if (isInsideNestedScrollable(ev.target, el)) return;
			ev.preventDefault();
			userInteractedRef.current = true;

			if (tweenRafRef.current) {
				cancelAnimationFrame(tweenRafRef.current);
				tweenRafRef.current = 0;
			}

			const rect = el.getBoundingClientRect();
			const mx = ev.clientX - rect.left;
			const my = ev.clientY - rect.top;

			if (!springCurrentRef.current || !springTargetRef.current) {
				const live = getViewport();
				springCurrentRef.current = { ...live };
				springTargetRef.current = { ...live };
			}

			const target = springTargetRef.current;
			let dy = ev.deltaY;
			if (ev.deltaMode === 1) dy *= 28;
			else if (ev.deltaMode === 2) dy *= 320;
			dy = clamp(dy, -220, 220);

			const sensitivity = ev.ctrlKey ? 0.008 : 0.0022;
			const nextZoom = clamp(target.zoom * Math.exp(-dy * sensitivity), MIN_ZOOM, MAX_ZOOM);

			const worldX = (mx - target.x) / target.zoom;
			const worldY = (my - target.y) / target.zoom;
			target.zoom = nextZoom;
			target.x = mx - worldX * nextZoom;
			target.y = my - worldY * nextZoom;

			if (!springRafRef.current) {
				springLastTsRef.current = performance.now();
				springRafRef.current = requestAnimationFrame(runSpring);
			}
		};

		const onPointerDown = (ev: PointerEvent) => {
			cancelAllAnimations();
			if (!isInsideNestedScrollable(ev.target, el)) {
				userInteractedRef.current = true;
			}
		};

		el.addEventListener("wheel", onWheel, { passive: false });
		el.addEventListener("pointerdown", onPointerDown, { passive: true });
		return () => {
			el.removeEventListener("wheel", onWheel);
			el.removeEventListener("pointerdown", onPointerDown);
			cancelAllAnimations();
		};
	}, [containerRef, getViewport, setViewport, cancelAllAnimations]);

	const zoomPercent = Math.round(viewport.zoom * 100);
	const coordX = Math.round(viewport.x);
	const coordY = Math.round(viewport.y);
	const coordXStr = `${coordX >= 0 ? "+" : ""}${coordX}`;
	const coordYStr = `${coordY >= 0 ? "+" : ""}${coordY}`;

	return (
		<>
			<div
				id="opsCanvasZoomDock"
				className="canvas-zoom-dock nodrag nopan"
				role="toolbar"
				aria-label="画布缩放控制"
				style={showSelectionCapsule ? { bottom: 72 } : undefined}
			>
				<button
					type="button"
					id="btnCanvasZoomOut"
					className="canvas-zoom-btn"
					title="平滑缩小"
					aria-label="平滑缩小"
					onClick={() => handleZoomStep(0.78)}
				>
					<Minus size={13} strokeWidth={1.9} aria-hidden="true" />
				</button>

				<button
					type="button"
					id="btnCanvasZoomReset"
					className="canvas-zoom-pct tabular-nums"
					title="当前缩放比例（点击平滑重置为 100%）"
					aria-label={`当前缩放 ${zoomPercent}%，点击重置为 100%`}
					onClick={handleResetZoom100}
				>
					{zoomPercent}%
				</button>

				<button
					type="button"
					id="btnCanvasZoomIn"
					className="canvas-zoom-btn"
					title="平滑放大"
					aria-label="平滑放大"
					onClick={() => handleZoomStep(1.28)}
				>
					<Plus size={13} strokeWidth={1.9} aria-hidden="true" />
				</button>

				<span className="canvas-zoom-sep" aria-hidden="true" />

				<button
					type="button"
					id="btnCanvasFitView"
					className="canvas-zoom-btn"
					title="平滑自适应全图"
					aria-label="平滑自适应全图"
					onClick={() => {
						userInteractedRef.current = false;
						handleSmoothFit(260);
					}}
				>
					<Maximize2 size={12.5} strokeWidth={1.85} aria-hidden="true" />
				</button>

				<button
					type="button"
					id="btnCanvasToggleMiniMap"
					className={`canvas-zoom-btn${showMiniMap ? " is-active" : ""}`}
					title={showMiniMap ? "隐藏缩略图" : "显示缩略图"}
					aria-label={showMiniMap ? "隐藏缩略图" : "显示缩略图"}
					aria-pressed={showMiniMap}
					onClick={onToggleMiniMap}
				>
					<MapIcon size={12.5} strokeWidth={1.85} aria-hidden="true" />
				</button>
			</div>

			<div className="canvas-telemetry-hud tabular-nums" aria-hidden="true">
				<span className="canvas-telemetry-dot" />
				<span>X {coordXStr}</span>
				<span>Y {coordYStr}</span>
				<span>{viewport.zoom.toFixed(2)}×</span>
				<span>// {nodeCount} NODES</span>
			</div>
		</>
	);
}
