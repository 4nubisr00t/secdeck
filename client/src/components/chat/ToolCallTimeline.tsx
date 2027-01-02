import { useState } from "react";
import {
	ChevronDown,
	ChevronsDownUp,
	CircleCheck,
	CircleX,
	ListTree,
	LoaderCircle,
	TriangleExclamationPoint,
} from "lucide-react";
import type { ToolCallItem } from "../../types";
import { AtomicToolCard } from "./tool-views/AtomicToolCard";

export interface ToolCallTimelineProps {
	tools: ToolCallItem[];
	isTurnStreaming?: boolean;
	/** Keep even completed error timelines calmly collapsed by default (used in subagent history view). */
	defaultCollapsed?: boolean;
	onPreviewFile?: (filePath: string, isSource: boolean) => void;
	onOpenBrowser?: () => void;
}

export function formatDurationMs(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return "";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

export function ToolCallTimeline({
	tools,
	isTurnStreaming,
	defaultCollapsed,
	onPreviewFile,
	onOpenBrowser,
}: ToolCallTimelineProps) {
	void isTurnStreaming;
	const [manualOpen, setManualOpen] = useState<boolean | null>(null);
	const [expandAllCards, setExpandAllCards] = useState(false);

	if (tools.length === 0) return null;

	const runningTools = tools.filter((t) => t.status === "running");
	const errCount = tools.filter((t) => t.status === "error").length;
	const okCount = tools.filter((t) => t.status === "done").length;
	const runningCount = runningTools.length;
	const hasError = errCount > 0;

	// Keep completed tool blocks calmly collapsed to a 1-line summary bar; auto-open only while
	// tools are actively running (or if an error occurred in live main chat).
	const autoOpen = defaultCollapsed ? runningCount > 0 : runningCount > 0 || hasError;
	const open = manualOpen ?? autoOpen;

	const totalDuration = tools.reduce(
		(sum, t) => sum + (typeof t.durationMs === "number" && Number.isFinite(t.durationMs) ? t.durationMs : 0),
		0,
	);

	const firstRunning = runningTools[0];
	const runningLabel =
		runningCount > 1 && firstRunning ? `${firstRunning.name} 等 ${runningCount} 项` : firstRunning?.name || "工具";
	const uniqueToolNames = Array.from(
		new Set(tools.map((t) => t.name.replace(/^mcp__[^_]+__/, ""))),
	).slice(0, 3);
	const compactToolList =
		!open && uniqueToolNames.length > 0 ? ` · ${uniqueToolNames.join(", ")}${tools.length > 3 ? "…" : ""}` : "";
	const headerTitle =
		runningCount > 0
			? `正在执行 ${runningLabel}…`
			: `已执行 ${tools.length} 步工具${compactToolList}`;

	const statusTone = runningCount > 0 ? "running" : hasError ? "danger" : "ok";
	const statusText = runningCount > 0 ? "运行中" : hasError ? `${errCount} 失败` : "完成";
	const headerColor = runningCount > 0 ? "var(--accent)" : hasError ? "var(--danger)" : "var(--green)";

	function handleToggleTimeline() {
		setManualOpen(!open);
	}

	function handleToggleExpandAll() {
		const next = !expandAllCards;
		setExpandAllCards(next);
		// "展开详情" should reveal everything in ONE click, even when the
		// outer timeline is currently collapsed.
		if (next && !open) setManualOpen(true);
	}

	return (
		<div className={`tool-timeline${open ? " open" : ""}`} data-open={open ? "true" : "false"}>
			<div className="tool-timeline-header" onClick={handleToggleTimeline}>
				<button
					type="button"
					className="tool-timeline-toggle"
					data-testid="tool-timeline-toggle"
					aria-expanded={open}
					onClick={(e) => {
						e.stopPropagation();
						handleToggleTimeline();
					}}
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						flex: "1 1 auto",
						minWidth: 0,
						padding: 0,
						border: "none",
						background: "transparent",
						color: "inherit",
						fontFamily: "inherit",
						fontSize: "inherit",
						fontWeight: "inherit",
						lineHeight: "inherit",
						textAlign: "left",
						cursor: "pointer",
					}}
				>
					<span
						className="tool-timeline-title"
						style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
					>
						{runningCount > 0 ? (
							<LoaderCircle size={13} strokeWidth={1.9} style={{ color: headerColor }} aria-hidden="true" />
						) : hasError ? (
							<TriangleExclamationPoint
								size={13}
								strokeWidth={1.9}
								style={{ color: headerColor }}
								aria-hidden="true"
							/>
						) : (
							<CircleCheck size={13} strokeWidth={1.9} style={{ color: headerColor }} aria-hidden="true" />
						)}
						<span>{headerTitle}</span>
					</span>
					<span
						className="tool-timeline-meta"
						style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
					>
						<CircleCheck size={11} strokeWidth={2} style={{ color: "var(--green)" }} aria-hidden="true" />
						<span>{okCount}</span>
						{errCount > 0 && (
							<>
								<CircleX size={11} strokeWidth={2} style={{ color: "var(--danger)" }} aria-hidden="true" />
								<span>{errCount}</span>
							</>
						)}
						{totalDuration > 0 && <span>· {formatDurationMs(totalDuration)}</span>}
						{runningCount > 0 && <span>· {runningCount} 运行中</span>}
					</span>
					<span className={`tool-timeline-status ${statusTone}`}>{statusText}</span>
					<ChevronDown
						className="tool-timeline-chevron"
						size={14}
						strokeWidth={1.9}
						aria-hidden="true"
					/>
				</button>

				<div
					className="timeline-quick-actions"
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 4,
						flexShrink: 0,
					}}
					onClick={(e) => e.stopPropagation()}
				>
					<button
						type="button"
						className="btn-xs timeline-quick-action-btn"
						data-testid="tool-timeline-expand-all"
						aria-pressed={expandAllCards}
						title={
							expandAllCards
								? "收起全部工具卡详情"
								: "一键展开全部工具卡（文件 diff / Shell 输出 / MCP JSON）"
						}
						onClick={(e) => {
							e.stopPropagation();
							handleToggleExpandAll();
						}}
					>
						{expandAllCards ? (
							<ChevronsDownUp size={12} strokeWidth={1.9} aria-hidden="true" />
						) : (
							<ListTree size={12} strokeWidth={1.9} aria-hidden="true" />
						)}
						{expandAllCards ? "收起全部" : "展开详情"}
					</button>
				</div>
			</div>

			<div className="tool-timeline-collapse" aria-hidden={!open}>
				<div className="tool-timeline-body">
					{tools.map((tool) => (
						<AtomicToolCard
							key={tool.id}
							tool={tool}
							onPreviewFile={onPreviewFile}
							onOpenBrowser={onOpenBrowser}
							defaultOpen={expandAllCards || tool.status === "error" || tool.status === "running"}
						/>
					))}
				</div>
			</div>
		</div>
	);
}
