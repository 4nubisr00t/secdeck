import { createElement, memo, useEffect, useState } from "react";

export interface LivePulseSnapshot {
	taskSnippet: string;
	toolName?: string;
	toolBrief?: string;
	latestText?: string;
	turns: number;
	startedAt: number;
}

export function parseLivePulse(raw: unknown): LivePulseSnapshot | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	const taskSnippet = typeof r.taskSnippet === "string" ? r.taskSnippet : "";
	const turns = typeof r.turns === "number" && Number.isFinite(r.turns) ? r.turns : 0;
	const startedAt = typeof r.startedAt === "number" && Number.isFinite(r.startedAt) ? r.startedAt : 0;
	return {
		taskSnippet,
		...(typeof r.toolName === "string" && r.toolName ? { toolName: r.toolName } : {}),
		...(typeof r.toolBrief === "string" && r.toolBrief ? { toolBrief: r.toolBrief } : {}),
		...(typeof r.latestText === "string" && r.latestText ? { latestText: r.latestText } : {}),
		turns,
		startedAt,
	};
}

export function shortenCompact(value: unknown, max: number): string {
	const compact = String(value ?? "").replace(/\s+/g, " ").trim();
	if (compact.length <= max) return compact;
	return `${compact.slice(0, Math.max(0, max - 1))}…`;
}

export function formatElapsed(startedAt: number, now: number): string {
	if (!startedAt || startedAt <= 0) return "";
	const totalSec = Math.max(0, Math.floor((now - startedAt) / 1000));
	if (totalSec < 60) return `${totalSec}s`;
	const min = Math.floor(totalSec / 60);
	const sec = totalSec % 60;
	return `${min}m${sec < 10 ? "0" : ""}${sec}s`;
}

/** 1-second ticker — only runs while `active` is true, cleaned up on unmount / idle. */
export function useLiveNow(active: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [active]);
	return now;
}

/** Isolated leaf timer so ticking seconds never re-render parent Agent / Scope cards. */
export const ElapsedText = memo(function ElapsedText({
	startedAt,
	active,
	prefix = "",
	suffix = "",
	className = "",
}: {
	startedAt: number;
	active: boolean;
	prefix?: string;
	suffix?: string;
	className?: string;
}) {
	const now = useLiveNow(active && startedAt > 0);
	if (!startedAt || startedAt <= 0) return null;
	const text = formatElapsed(startedAt, now);
	if (!text) return null;
	return createElement("span", { className }, `${prefix}${text}${suffix}`);
});
