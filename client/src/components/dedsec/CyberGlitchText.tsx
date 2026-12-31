import { useCallback, useEffect, useRef, useState } from "react";

export interface CyberGlitchTextProps {
	text: string;
	className?: string;
	triggerKey?: string | number;
	scrambleOnHover?: boolean;
	scrambleOnMount?: boolean;
}

const CIPHER_CHARS = "01X#/_%<>[]=";

function prefersReducedMotion(): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
	return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * DedSec kinetic cipher-decoder text: runs a rapid (~230ms) left-to-right hex/symbol
 * decode sweep on mount/session switch or hover, paired with subtle CSS RGB hover split.
 */
export function CyberGlitchText({
	text,
	className = "",
	triggerKey,
	scrambleOnHover = true,
	scrambleOnMount = true,
}: CyberGlitchTextProps) {
	const [display, setDisplay] = useState(text);
	const rafRef = useRef<number>(0);

	const runDecode = useCallback((target: string) => {
		if (!target || prefersReducedMotion()) {
			setDisplay(target);
			return;
		}
		if (rafRef.current) cancelAnimationFrame(rafRef.current);
		const startTs = performance.now();
		const durationMs = Math.min(280, Math.max(150, target.length * 16));

		const step = (now: number) => {
			const progress = Math.min(1, (now - startTs) / durationMs);
			const settledCount = Math.floor(progress * target.length);
			let out = "";
			for (let i = 0; i < target.length; i += 1) {
				const ch = target[i];
				if (i < settledCount || ch === " " || ch === "/" || ch === "-") {
					out += ch;
				} else {
					const seed = Math.floor(now / 28 + i * 7) % CIPHER_CHARS.length;
					out += CIPHER_CHARS[seed];
				}
			}
			setDisplay(out);
			if (progress < 1) {
				rafRef.current = requestAnimationFrame(step);
			} else {
				rafRef.current = 0;
				setDisplay(target);
			}
		};
		rafRef.current = requestAnimationFrame(step);
	}, []);

	useEffect(() => {
		if (scrambleOnMount) {
			runDecode(text);
		} else {
			setDisplay(text);
		}
		return () => {
			if (rafRef.current) cancelAnimationFrame(rafRef.current);
		};
	}, [text, triggerKey, scrambleOnMount, runDecode]);

	return (
		<span
			className={`dedsec-glitch-text ${className}`.trim()}
			data-text={text}
			onMouseEnter={scrambleOnHover ? () => runDecode(text) : undefined}
		>
			{display}
		</span>
	);
}
