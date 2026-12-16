import { Fragment, useState } from "react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { ToolCallItem } from "../../types";

export interface ToolCallTimelineProps {
	tools: ToolCallItem[];
	isTurnStreaming?: boolean;
	onPreviewFile?: (filePath: string, isSource: boolean) => void;
	onOpenBrowser?: () => void;
}

interface ToolMeta {
	summary: string;
	filePath?: string;
	isSource: boolean;
	isBrowser: boolean;
}

const OUTPUT_PREVIEW_LIMIT = 1200;

export function formatDurationMs(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return "";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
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

function clipText(value: string, maxLen = 60): string {
	const trimmed = value.trim();
	if (trimmed.length <= maxLen) return trimmed;
	return `${trimmed.slice(0, maxLen)}…`;
}

function pickString(obj: Record<string, unknown>, keys: string[]): string {
	for (const key of keys) {
		const value = obj[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return "";
}

function extractToolMeta(name: string, argsText?: string): ToolMeta {
	let parsed: Record<string, unknown> = {};
	let rawFallback = "";
	if (argsText) {
		try {
			const raw: unknown = JSON.parse(argsText);
			if (raw && typeof raw === "object" && !Array.isArray(raw)) {
				parsed = raw as Record<string, unknown>;
			} else if (typeof raw === "string") {
				rawFallback = raw;
			}
		} catch {
			rawFallback = argsText;
		}
	}

	const pathVal = pickString(parsed, [
		"path",
		"filePath",
		"file_path",
		"relPath",
		"rel_path",
		"targetPath",
		"target_file",
		"file",
	]);
	const cmdVal = pickString(parsed, ["command", "cmd", "shell", "script"]);
	const urlVal = pickString(parsed, ["url", "uri", "endpoint", "href"]);
	const nodeVal = pickString(parsed, ["nodeId", "node_id", "nodeName", "node_name", "label", "name", "target"]);
	const queryVal = pickString(parsed, ["query", "pattern", "keyword", "q"]);

	let summary = "";
	if (pathVal) {
		summary = clipText(pathVal);
	} else if (cmdVal) {
		summary = clipText(cmdVal.replace(/\s+/g, " "), 60);
	} else if (urlVal) {
		summary = clipText(urlVal);
	} else if (nodeVal) {
		summary = clipText(nodeVal);
	} else if (queryVal) {
		summary = clipText(queryVal);
	} else if (rawFallback) {
		summary = clipText(rawFallback.replace(/\s+/g, " "), 60);
	} else {
		for (const value of Object.values(parsed)) {
			if (typeof value === "string" && value.trim()) {
				summary = clipText(value.trim());
				break;
			}
		}
	}

	const isSource = name === "source_read";
	const isWorkspaceFile = name === "read" || name === "write" || name === "edit";
	const isBrowser = name.startsWith("browser_");

	return {
		summary,
		filePath: (isSource || isWorkspaceFile) && pathVal ? pathVal : undefined,
		isSource,
		isBrowser,
	};
}

function statusKeyOf(status: ToolCallItem["status"]): "running" | "ok" | "error" {
	if (status === "running") return "running";
	if (status === "error") return "error";
	return "ok";
}

function formatStructuredArgs(argsText?: string): string {
	if (!argsText) return "{}";
	try {
		return JSON.stringify(JSON.parse(argsText), null, 2);
	} catch {
		return argsText;
	}
}

interface ToolStepDetailProps {
	tool: ToolCallItem;
	meta: ToolMeta;
	onPreviewFile?: (filePath: string, isSource: boolean) => void;
	onOpenBrowser?: () => void;
}

function ToolStepDetail({ tool, meta, onPreviewFile, onOpenBrowser }: ToolStepDetailProps) {
	const showToast = useWorkbenchStore((s) => s.showToast);
	const [showFullOutput, setShowFullOutput] = useState(false);
	const [copiedKind, setCopiedKind] = useState<"args" | "output" | null>(null);

	const argsText = tool.argsText || "{}";
	const argsPretty = formatStructuredArgs(argsText);
	const output = tool.resultText || "";
	const isLongOutput = output.length > OUTPUT_PREVIEW_LIMIT;
	const displayOutput = output
		? showFullOutput || !isLongOutput
			? output
			: `${output.slice(0, OUTPUT_PREVIEW_LIMIT)}…`
		: tool.status === "running"
			? "(执行中...)"
			: "(无输出)";

	const filePath = meta.filePath || "";
	const canPreviewFile = Boolean(filePath && onPreviewFile);
	const canOpenBrowser = Boolean(meta.isBrowser && onOpenBrowser);

	async function handleCopy(kind: "args" | "output", text: string) {
		const ok = await copyToClipboard(text);
		if (!ok) {
			showToast("复制失败，请手动选择文本复制");
			return;
		}
		setCopiedKind(kind);
		showToast(kind === "args" ? "已复制入参 JSON" : "已复制执行输出");
		window.setTimeout(() => {
			setCopiedKind((current) => (current === kind ? null : current));
		}, 1400);
	}

	return (
		<div className="tool-step-detail">
			{canPreviewFile || canOpenBrowser ? (
				<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
					{canPreviewFile && onPreviewFile && (
						<button
							type="button"
							className="btn-xs"
							onClick={() => onPreviewFile?.(filePath, meta.isSource)}
						>
							预览文件
						</button>
					)}
					{canOpenBrowser && onOpenBrowser && (
						<button type="button" className="btn-xs" onClick={() => onOpenBrowser?.()}>
							打开浏览器
						</button>
					)}
				</div>
			) : null}

			<div className="tool-step-detail-grid">
				<div className="tool-step-detail-section">
					<div
						className="tool-step-detail-label"
						style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
					>
						<span>入参 JSON</span>
						<button
							type="button"
							className="code-block-copy-btn"
							data-copied={copiedKind === "args" ? "true" : "false"}
							onClick={() => handleCopy("args", argsText)}
						>
							{copiedKind === "args" ? "已复制" : "复制"}
						</button>
					</div>
					<pre className="tool-step-detail-code">{argsPretty}</pre>
				</div>

				<div className="tool-step-detail-section">
					<div
						className="tool-step-detail-label"
						style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
					>
						<span>执行输出</span>
						<button
							type="button"
							className="code-block-copy-btn"
							data-copied={copiedKind === "output" ? "true" : "false"}
							onClick={() => handleCopy("output", output || displayOutput)}
						>
							{copiedKind === "output" ? "已复制" : "复制"}
						</button>
					</div>
					<pre className="tool-step-detail-code">{displayOutput}</pre>
					{isLongOutput && (
						<button
							type="button"
							className="code-block-copy-btn"
							style={{ alignSelf: "flex-start" }}
							onClick={() => setShowFullOutput((v) => !v)}
						>
							{showFullOutput ? "收起输出" : "展开完整输出"}
						</button>
					)}
				</div>
			</div>
		</div>
	);
}

export function ToolCallTimeline({
	tools,
	isTurnStreaming,
	onPreviewFile,
	onOpenBrowser,
}: ToolCallTimelineProps) {
	const [manualOpen, setManualOpen] = useState<boolean | null>(null);
	const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});

	if (tools.length === 0) return null;

	const runningTools = tools.filter((t) => t.status === "running");
	const errCount = tools.filter((t) => t.status === "error").length;
	const okCount = tools.filter((t) => t.status === "done").length;
	const runningCount = runningTools.length;
	const hasError = errCount > 0;

	const autoOpen = runningCount > 0 || hasError || Boolean(isTurnStreaming);
	const open = manualOpen ?? autoOpen;

	const totalDuration = tools.reduce(
		(sum, t) => sum + (typeof t.durationMs === "number" && Number.isFinite(t.durationMs) ? t.durationMs : 0),
		0,
	);

	const firstRunning = runningTools[0];
	const runningLabel =
		runningCount > 1 && firstRunning ? `${firstRunning.name} 等 ${runningCount} 项` : firstRunning?.name || "工具";
	const headerTitle =
		runningCount > 0
			? `⚡ 正在执行 ${runningLabel}...`
			: hasError
				? `⚠ 已执行 ${tools.length} 步工具`
				: `✓ 已执行 ${tools.length} 步工具`;

	const statusTone = runningCount > 0 ? "running" : hasError ? "danger" : "ok";
	const statusText = runningCount > 0 ? "运行中" : hasError ? `${errCount} 失败` : "完成";
	const headerDotStatus = runningCount > 0 ? "running" : hasError ? "error" : "ok";

	function toggleStep(stepId: string) {
		setExpandedSteps((prev) => ({ ...prev, [stepId]: !prev[stepId] }));
	}

	return (
		<div className={`tool-timeline${open ? " open" : ""}`} data-open={open ? "true" : "false"}>
			<button
				type="button"
				className="tool-timeline-header"
				aria-expanded={open}
				onClick={() => setManualOpen(!open)}
			>
				<span className={`tool-step-dot is-${headerDotStatus}`} aria-hidden="true" />
				<span className="tool-timeline-title">{headerTitle}</span>
				<span
					className="tool-timeline-meta"
					style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
				>
					<span className="tool-step-dot is-ok" aria-hidden="true" />
					<span>{okCount}</span>
					{errCount > 0 && (
						<>
							<span className="tool-step-dot is-error" aria-hidden="true" />
							<span>{errCount}</span>
						</>
					)}
					{totalDuration > 0 && <span>· {formatDurationMs(totalDuration)}</span>}
					{runningCount > 0 && <span>· {runningCount} 运行中</span>}
				</span>
				<span className={`tool-timeline-status ${statusTone}`}>{statusText}</span>
				<svg
					className="tool-timeline-chevron"
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.9"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d="M6 9l6 6 6-6" />
				</svg>
			</button>

			<div className="tool-timeline-body">
				{tools.map((tool) => {
					const meta = extractToolMeta(tool.name, tool.argsText);
					const stepStatus = statusKeyOf(tool.status);
					const expanded = Boolean(expandedSteps[tool.id]);
					const durationText =
						typeof tool.durationMs === "number" ? formatDurationMs(tool.durationMs) : "";

					return (
						<Fragment key={tool.id}>
							<button
								type="button"
								className={`tool-step-row${expanded ? " open" : ""}`}
								data-status={stepStatus}
								aria-expanded={expanded}
								onClick={() => toggleStep(tool.id)}
							>
								<span className={`tool-step-dot is-${stepStatus}`} aria-hidden="true" />
								<span className="tool-step-name">{tool.name}</span>
								<span className="tool-step-summary" title={meta.summary || undefined}>
									{meta.summary || "—"}
								</span>
								{durationText && <span className="tool-step-duration">{durationText}</span>}
								<svg
									className="tool-step-chevron"
									width="12"
									height="12"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
									strokeLinecap="round"
									strokeLinejoin="round"
									aria-hidden="true"
								>
									<path d="M9 6l6 6-6 6" />
								</svg>
							</button>
							{expanded && (
								<ToolStepDetail
									tool={tool}
									meta={meta}
									onPreviewFile={onPreviewFile}
									onOpenBrowser={onOpenBrowser}
								/>
							)}
						</Fragment>
					);
				})}
			</div>
		</div>
	);
}
