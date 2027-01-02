import { memo, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { Check, ChevronRight, Copy, RotateCcw, Sparkles } from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ChatTurnItem, PromptImageAttachment } from "../../types";
import { renderMarkdownSafe } from "../../utils/markdownSafe";
import { enhanceMarkdownCodeBlocks } from "../../utils/syntaxHighlight";
import { ToolCallTimeline, formatDurationMs } from "./ToolCallTimeline";

export interface TurnCardProps {
	turn: ChatTurnItem;
	isFindHit?: boolean;
	defaultCollapsedTools?: boolean;
	onResend?: (text: string, images?: PromptImageAttachment[]) => void;
}

async function copyToClipboard(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		/* clipboard unavailable */
	}
	return false;
}

interface ThinkingAccordionProps {
	thinking: string;
	isLive: boolean;
}

function ThinkingAccordion({ thinking, isLive }: ThinkingAccordionProps) {
	const [manualOpen, setManualOpen] = useState<boolean | null>(null);
	const [elapsedMs, setElapsedMs] = useState(0);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const open = manualOpen ?? isLive;

	useEffect(() => {
		if (!isLive) return;
		const startedAt = Date.now();
		const tick = () => setElapsedMs(Date.now() - startedAt);
		tick();
		const timer = window.setInterval(tick, 250);
		return () => window.clearInterval(timer);
	}, [isLive]);

	useEffect(() => {
		if (!isLive) return;
		const el = bodyRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [thinking, isLive]);

	const charCount = thinking.length;
	const snippet = useMemo(() => {
		if (open || !thinking) return "";
		const clean = thinking.replace(/\s+/g, " ").trim();
		return clean.length > 72 ? `${clean.slice(0, 72)}…` : clean;
	}, [open, thinking]);

	const durationText = isLive
		? `${charCount.toLocaleString()} 字 · ${(elapsedMs / 1000).toFixed(1)}s`
		: elapsedMs > 0
			? `${charCount.toLocaleString()} 字 · ${(elapsedMs / 1000).toFixed(1)}s`
			: `${charCount.toLocaleString()} 字`;

	return (
		<div
			className={`thinking-accordion${open ? " open" : ""}${isLive ? " is-live" : ""}`}
			data-open={open ? "true" : "false"}
		>
			<button
				type="button"
				className="thinking-accordion-header"
				aria-expanded={open}
				onClick={() => setManualOpen(!open)}
			>
				<Sparkles
					size={13}
					strokeWidth={1.75}
					aria-hidden="true"
					style={{
						flexShrink: 0,
						color: isLive ? "var(--accent)" : "var(--text-muted)",
						animation: isLive ? "thinking-breathe 1.6s ease-in-out infinite" : undefined,
					}}
				/>
				<span className="thinking-label">{isLive ? "深度思考中…" : "思考过程"}</span>
				{snippet && <span className="thinking-preview">{snippet}</span>}
				<span className="thinking-duration">{durationText}</span>
				<ChevronRight
					className="thinking-chevron"
					size={14}
					strokeWidth={1.9}
					aria-hidden="true"
					style={{ transform: open ? "rotate(90deg)" : "none" }}
				/>
			</button>
			<div className="thinking-accordion-collapse" aria-hidden={!open}>
				<div ref={bodyRef} className="thinking-accordion-body">
					{thinking}
				</div>
			</div>
		</div>
	);
}

export const TurnCard = memo(function TurnCard({ turn, isFindHit, defaultCollapsedTools, onResend }: TurnCardProps) {
	const showToast = useWorkbenchStore((s) => s.showToast);
	const isStreaming = useWorkbenchStore((s) => s.isStreaming);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const currentModel = useWorkbenchStore((s) => s.currentModel);
	const setSelectedFile = useWorkbenchStore((s) => s.setSelectedFile);
	const openPreview = useWorkbenchStore((s) => s.openPreview);

	const [streamElapsedMs, setStreamElapsedMs] = useState(0);
	const streamStartRef = useRef<number | null>(null);
	const [copied, setCopied] = useState(false);
	const copyTimerRef = useRef<number | null>(null);

	useEffect(() => {
		if (!turn.isStreaming) return;
		if (streamStartRef.current === null) streamStartRef.current = Date.now();
		const startedAt = streamStartRef.current;
		const tick = () => setStreamElapsedMs(Date.now() - startedAt);
		tick();
		const timer = window.setInterval(tick, 250);
		return () => window.clearInterval(timer);
	}, [turn.isStreaming]);

	useEffect(() => {
		return () => {
			if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
		};
	}, []);

	// Throttle expensive Markdown + code highlight re-parsing to ~80ms while actively streaming
	// so rapid token deltas across long sessions stay 60fps smooth, flushing immediately on stream end.
	const [throttledText, setThrottledText] = useState(turn.text || "");
	const throttleTimerRef = useRef<number | null>(null);
	useEffect(() => {
		const raw = turn.text || "";
		if (!turn.isStreaming) {
			if (throttleTimerRef.current !== null) {
				window.clearTimeout(throttleTimerRef.current);
				throttleTimerRef.current = null;
			}
			setThrottledText(raw);
			return;
		}
		if (throttleTimerRef.current === null) {
			throttleTimerRef.current = window.setTimeout(() => {
				throttleTimerRef.current = null;
				setThrottledText(turn.text || "");
			}, 80);
		}
	}, [turn.text, turn.isStreaming]);

	useEffect(() => {
		return () => {
			if (throttleTimerRef.current !== null) window.clearTimeout(throttleTimerRef.current);
		};
	}, []);

	const markdownHtml = useMemo(() => {
		const raw = turn.isStreaming ? throttledText : turn.text || "";
		if (!raw) return "";
		return enhanceMarkdownCodeBlocks(renderMarkdownSafe(raw));
	}, [turn.isStreaming, throttledText, turn.text]);

	const tools = turn.tools || [];
	const thinking = turn.thinking || "";
	const isUser = turn.role === "user";
	const isTurnStreaming = Boolean(turn.isStreaming);
	const runningTools = tools.filter((t) => t.status === "running");
	const isThinkingLive = Boolean(isTurnStreaming && thinking.length > 0 && !turn.text && tools.length === 0);

	const livePulseText = useMemo(() => {
		if (!isTurnStreaming) return "";
		const sec = streamElapsedMs > 0 ? `${(streamElapsedMs / 1000).toFixed(1)}s` : "0.0s";
		if (runningTools.length > 0) {
			const names = runningTools.map((t) => t.name).slice(0, 2).join(", ");
			return `正在执行 ${names}${runningTools.length > 2 ? ` 等 ${runningTools.length} 项` : ""} · ${sec}`;
		}
		if (isThinkingLive) {
			return `深度思考中 · 已生成 ${thinking.length.toLocaleString()} 字 · ${sec}`;
		}
		if (turn.text) {
			return `正在输出回复 · ${sec}`;
		}
		return `等待模型响应首字… · ${sec}`;
	}, [isTurnStreaming, streamElapsedMs, runningTools, isThinkingLive, thinking.length, turn.text]);

	const toolTotalMs = tools.reduce(
		(sum, t) => sum + (typeof t.durationMs === "number" && Number.isFinite(t.durationMs) ? t.durationMs : 0),
		0,
	);

	const metaParts: string[] = [];
	if (!isUser) {
		if (isTurnStreaming) metaParts.push("生成中");
		if (streamElapsedMs > 0) {
			metaParts.push(`耗时 ${formatDurationMs(streamElapsedMs)}`);
		} else if (!isTurnStreaming && toolTotalMs > 0) {
			metaParts.push(`工具耗时 ${formatDurationMs(toolTotalMs)}`);
		}
		if (currentModel) {
			metaParts.push(`${currentModel.provider}/${currentModel.id}`);
		}
	}

	async function handleMarkdownClick(e: ReactMouseEvent<HTMLDivElement>) {
		const target = e.target;
		if (!(target instanceof Element)) return;
		const copyBtn = target.closest("[data-code-copy]");
		if (!(copyBtn instanceof HTMLButtonElement)) return;
		const block = copyBtn.closest(".code-block");
		const codeEl = block?.querySelector("pre code");
		const codeText = codeEl?.textContent ?? "";
		if (!codeText) return;

		const ok = await copyToClipboard(codeText);
		if (!ok) {
			showToast("复制代码失败");
			return;
		}
		copyBtn.dataset.copied = "true";
		copyBtn.textContent = "已复制";
		showToast("已复制代码块");
		window.setTimeout(() => {
			if (!copyBtn.isConnected) return;
			delete copyBtn.dataset.copied;
			copyBtn.textContent = "复制";
		}, 1400);
	}

	async function handleCopyMarkdown() {
		if (!turn.text) return;
		const ok = await copyToClipboard(turn.text);
		showToast(ok ? "已复制全文 Markdown" : "复制失败，请手动选择文本复制");
		if (!ok) return;
		setCopied(true);
		if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
		copyTimerRef.current = window.setTimeout(() => {
			setCopied(false);
			copyTimerRef.current = null;
		}, 1500);
	}

	async function handlePreviewToolFile(filePath: string, isSource: boolean) {
		if (!activeWsId) return;
		try {
			if (isSource) {
				const res = await api.readTargetSourceFile(activeWsId, filePath, 1, 400);
				setSelectedFile(res.path, res.content, true);
			} else {
				const res = await api.readWorkspaceFile(activeWsId, filePath);
				setSelectedFile(res.path, res.content, false);
			}
			openPreview("editor");
		} catch (err) {
			showToast(`无法预览文件：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	if (isUser) {
		return (
			<div
				id={`turn-${turn.id}`}
				className={`turn-card turn-user${isFindHit ? " find-match" : ""}`}
				data-role="user"
			>
				{turn.images && turn.images.length > 0 && (
					<div className="turn-image-strip">
						{turn.images.map((img, idx) => (
							<img
								key={`${turn.id}-img-${idx}`}
								src={`data:${img.mimeType};base64,${img.data}`}
								alt={img.name || "附件图片"}
								title={img.name || "附件图片"}
								className="turn-attached-image"
								loading="lazy"
							/>
						))}
					</div>
				)}

				{markdownHtml && (
					<div
						className="markdown-body"
						onClick={handleMarkdownClick}
						dangerouslySetInnerHTML={{ __html: markdownHtml }}
					/>
				)}

				<div className="turn-actions">
					{turn.text && (
						<button type="button" className="btn-xs" title="复制消息" onClick={handleCopyMarkdown}>
							{copied ? (
								<Check size={12} strokeWidth={2.1} aria-hidden="true" />
							) : (
								<Copy size={12} strokeWidth={1.8} aria-hidden="true" />
							)}
							{copied ? "已复制" : "复制"}
						</button>
					)}
					{turn.text && !isStreaming && onResend && (
						<button
							type="button"
							className="btn-xs"
							title="重新发送这条消息"
							onClick={() => onResend(turn.text, turn.images)}
						>
							<RotateCcw size={12} strokeWidth={1.8} aria-hidden="true" />
							重发
						</button>
					)}
				</div>
			</div>
		);
	}

	return (
		<div
			id={`turn-${turn.id}`}
			className={`turn-card turn-assistant${isFindHit ? " find-match" : ""}`}
			data-role="assistant"
		>
			{thinking.length > 0 && <ThinkingAccordion thinking={thinking} isLive={isThinkingLive} />}

			{tools.length > 0 && (
				<ToolCallTimeline
					tools={tools}
					isTurnStreaming={isTurnStreaming}
					defaultCollapsed={defaultCollapsedTools}
					onPreviewFile={handlePreviewToolFile}
					onOpenBrowser={() => openPreview("browser")}
				/>
			)}

			{markdownHtml && (
				<div
					className="markdown-body"
					onClick={handleMarkdownClick}
					dangerouslySetInnerHTML={{ __html: markdownHtml }}
				/>
			)}

			{livePulseText && (
				<div className="turn-live-pulse" role="status" aria-live="polite">
					<span className="turn-live-pulse-dot" aria-hidden="true" />
					<span>{livePulseText}</span>
				</div>
			)}

			{(turn.text || metaParts.length > 0) && (
				<div className="turn-actions">
					{turn.text && (
						<button
							type="button"
							className="btn-xs"
							title="复制全文 Markdown"
							onClick={handleCopyMarkdown}
						>
							{copied ? (
								<Check size={12} strokeWidth={2.1} aria-hidden="true" />
							) : (
								<Copy size={12} strokeWidth={1.8} aria-hidden="true" />
							)}
							{copied ? "已复制" : "复制 Markdown"}
						</button>
					)}
					{metaParts.length > 0 && (
						<span className="mono-sm">{metaParts.join(" · ")}</span>
					)}
				</div>
			)}
		</div>
	);
});
