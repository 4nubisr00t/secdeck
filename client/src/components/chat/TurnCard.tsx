import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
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
		const timer = window.setInterval(tick, 200);
		return () => window.clearInterval(timer);
	}, [isLive]);

	useEffect(() => {
		if (!isLive) return;
		const el = bodyRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [thinking, isLive]);

	const durationText =
		isLive || elapsedMs > 0 ? `${(elapsedMs / 1000).toFixed(1)}s` : `${thinking.length} 字`;

	return (
		<div className={`thinking-accordion${open ? " open" : ""}`} data-open={open ? "true" : "false"}>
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
				<span className="thinking-label">{isLive ? "正在思考..." : "思考过程"}</span>
				<span className="thinking-duration">{durationText}</span>
				<ChevronRight
					className="thinking-chevron"
					size={14}
					strokeWidth={1.9}
					aria-hidden="true"
					style={{ transform: open ? "rotate(90deg)" : "none" }}
				/>
			</button>
			<div ref={bodyRef} className="thinking-accordion-body">
				{thinking}
			</div>
		</div>
	);
}

export function TurnCard({ turn, isFindHit, onResend }: TurnCardProps) {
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

	const markdownHtml = useMemo(() => {
		const raw = turn.text || "";
		if (!raw) return "";
		return enhanceMarkdownCodeBlocks(renderMarkdownSafe(raw));
	}, [turn.text]);

	const tools = turn.tools || [];
	const thinking = turn.thinking || "";
	const isUser = turn.role === "user";
	const isTurnStreaming = Boolean(turn.isStreaming);
	const isThinkingLive = Boolean(isTurnStreaming && thinking.length > 0 && !turn.text);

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
		copyBtn.textContent = "已复制 ✓";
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
}
