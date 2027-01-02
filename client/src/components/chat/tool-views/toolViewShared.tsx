import {
	useEffect,
	useMemo,
	useRef,
	useState,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
} from "react";
import { Check, ChevronDown, Copy } from "lucide-react";
import { useWorkbenchStore } from "../../../stores/useWorkbenchStore";
import type { ToolCallItem } from "../../../types";
import { highlightCodeHtml } from "../../../utils/syntaxHighlight";

export type ToolViewKind = "file" | "shell" | "canvas" | "subagent" | "mcp" | "generic";

export interface ToolViewProps {
	tool: ToolCallItem;
	open: boolean;
	onToggle: () => void;
	onPreviewFile?: (filePath: string, isSource: boolean) => void;
	onOpenBrowser?: () => void;
}

export interface CardShellProps {
	variant: ToolViewKind;
	open: boolean;
	onToggle: () => void;
	toolName: string;
	dataRole?: string;
	extraClass?: string;
	header: ReactNode;
	children?: ReactNode;
}

export function clipText(value: string, maxLen = 72): string {
	const trimmed = value.replace(/\s+/g, " ").trim();
	if (trimmed.length <= maxLen) return trimmed;
	return `${trimmed.slice(0, maxLen)}…`;
}

export function clipForDisplay(value: string, maxLen = 12000): string {
	if (value.length <= maxLen) return value;
	return `${value.slice(0, maxLen)}\n…（已截断，共 ${value.length} 字符）`;
}

export function formatDuration(ms?: number): string {
	if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

export function formatBytes(size: number): string {
	if (!Number.isFinite(size) || size <= 0) return "0 B";
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function byteLength(text: string): number {
	try {
		return new TextEncoder().encode(text).length;
	} catch {
		return text.length;
	}
}

export function pickString(obj: Record<string, unknown> | null | undefined, keys: string[]): string {
	if (!obj) return "";
	for (const key of keys) {
		const value = obj[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return "";
}

export function pickNumber(obj: Record<string, unknown> | null | undefined, keys: string[]): number | null {
	if (!obj) return null;
	for (const key of keys) {
		const value = obj[key];
		if (typeof value === "number" && Number.isFinite(value)) return value;
		if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim())) {
			const parsed = Number(value);
			if (Number.isFinite(parsed)) return parsed;
		}
	}
	return null;
}

export function parseRecord(text?: string): Record<string, unknown> | null {
	if (!text) return null;
	try {
		const raw: unknown = JSON.parse(text);
		if (raw && typeof raw === "object" && !Array.isArray(raw)) {
			return raw as Record<string, unknown>;
		}
	} catch {
		/* not JSON */
	}
	return null;
}

export function formatJsonText(text?: string): string {
	if (!text || !text.trim()) return "{}";
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		return text;
	}
}

export function statusTone(status: ToolCallItem["status"]): "running" | "ok" | "danger" {
	if (status === "running") return "running";
	if (status === "error") return "danger";
	return "ok";
}

export function statusLabel(status: ToolCallItem["status"]): string {
	if (status === "running") return "运行中";
	if (status === "error") return "失败";
	return "完成";
}

async function writeClipboard(text: string): Promise<boolean> {
	try {
		if (
			typeof navigator !== "undefined" &&
			navigator.clipboard &&
			typeof navigator.clipboard.writeText === "function"
		) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		/* clipboard unavailable */
	}
	return false;
}

export function CopyButton({
	text,
	label = "复制",
	className = "tool-card-action",
}: {
	text: string;
	label?: string;
	className?: string;
}) {
	const showToast = useWorkbenchStore((s) => s.showToast);
	const [copied, setCopied] = useState(false);
	const timerRef = useRef<number | null>(null);

	useEffect(() => {
		return () => {
			if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		};
	}, []);

	async function handleClick(e: ReactMouseEvent<HTMLButtonElement>) {
		e.stopPropagation();
		const ok = await writeClipboard(text);
		if (!ok) {
			showToast("复制失败，请手动选择文本复制");
			return;
		}
		setCopied(true);
		if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		timerRef.current = window.setTimeout(() => {
			setCopied(false);
			timerRef.current = null;
		}, 1400);
	}

	return (
		<button
			type="button"
			className={className}
			data-copied={copied ? "true" : "false"}
			title={label}
			onClick={handleClick}
		>
			{copied ? <Check size={11} strokeWidth={2.1} aria-hidden="true" /> : <Copy size={11} strokeWidth={1.8} aria-hidden="true" />}
			{copied ? "已复制" : label}
		</button>
	);
}

export function HeaderMeta({ status, durationMs }: { status: ToolCallItem["status"]; durationMs?: number }) {
	const duration = formatDuration(durationMs);
	return (
		<>
			<span className={`tool-card-status ${statusTone(status)}`}>{statusLabel(status)}</span>
			{duration ? <span className="tool-card-meta">{duration}</span> : null}
			<ChevronDown className="tool-card-chevron" size={14} strokeWidth={1.9} aria-hidden="true" />
		</>
	);
}

export function CardShell({ variant, open, onToggle, toolName, dataRole, extraClass, header, children }: CardShellProps) {
	return (
		<section
			className={`tool-card tool-card-${variant}${open ? " is-open" : ""}${extraClass ? ` ${extraClass}` : ""}`}
			data-open={open ? "true" : "false"}
			data-tool={toolName}
			data-role={dataRole}
		>
			<button type="button" className="tool-card-header" aria-expanded={open} onClick={onToggle}>
				{header}
			</button>
			{open ? <div className="tool-card-body">{children}</div> : null}
		</section>
	);
}

export function JsonBlock({
	text,
	maxHeight = 260,
	className = "tool-mcp-json",
}: {
	text: string;
	maxHeight?: number;
	className?: string;
}) {
	const highlighted = useMemo(() => highlightCodeHtml(text, "json"), [text]);
	return (
		<pre className={className} style={{ maxHeight }}>
			<code
				className={`hljs language-${highlighted.language}`}
				dangerouslySetInnerHTML={{ __html: highlighted.html }}
			/>
		</pre>
	);
}

export function HighlightedCodePreview({ code, language }: { code: string; language: string }) {
	const highlighted = useMemo(() => highlightCodeHtml(code, language), [code, language]);
	return (
		<pre className="tool-file-preview">
			<code
				className={`hljs language-${highlighted.language}`}
				dangerouslySetInnerHTML={{ __html: highlighted.html }}
			/>
		</pre>
	);
}
