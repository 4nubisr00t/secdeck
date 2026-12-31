import {
	useEffect,
	useMemo,
	useRef,
	useState,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
} from "react";
import {
	Bot,
	Check,
	ChevronDown,
	Copy,
	ExternalLink,
	FileCode,
	FilePenLine,
	FilePlus,
	FileSearch,
	FileText,
	FolderTree,
	LocateFixed,
	Network,
	PanelRightOpen,
	Plug,
	Terminal,
	Wrench,
} from "lucide-react";
import { useWorkbenchStore } from "../../../stores/useWorkbenchStore";
import type { ToolCallItem } from "../../../types";
import { highlightCodeHtml, inferLanguageFromPath } from "../../../utils/syntaxHighlight";

export type ToolViewKind = "file" | "shell" | "canvas" | "subagent" | "mcp" | "generic";

export interface AtomicToolCardProps {
	tool: ToolCallItem;
	onPreviewFile?: (filePath: string, isSource: boolean) => void;
	onOpenBrowser?: () => void;
	defaultOpen?: boolean;
}

interface ToolViewProps {
	tool: ToolCallItem;
	open: boolean;
	onToggle: () => void;
	onPreviewFile?: (filePath: string, isSource: boolean) => void;
	onOpenBrowser?: () => void;
}

interface CardShellProps {
	variant: ToolViewKind;
	open: boolean;
	onToggle: () => void;
	toolName: string;
	dataRole?: string;
	extraClass?: string;
	header: ReactNode;
	children?: ReactNode;
}

const FILE_TOOL_NAMES = new Set([
	"read",
	"write",
	"edit",
	"source_read",
	"source_list",
	"source_grep",
	"glob",
	"grep",
	"ls",
	"list_dir",
	"read_file",
	"write_file",
	"edit_file",
	"create_file",
	"delete_file",
	"move_file",
	"rename_file",
]);

const SHELL_TOOL_NAMES = new Set([
	"bash",
	"exec",
	"pwsh",
	"powershell",
	"shell",
	"run_command",
	"execute_command",
	"run_shell",
	"terminal",
]);

const MCP_SERVICE_TOKENS = new Set(["mcp", "ghidra", "ida", "x64dbg", "pwndbg", "jadx", "kali"]);

const CANVAS_TOOL_LABELS: Record<string, string> = {
	ops_scope_get: "读取授权范围",
	ops_asset_upsert: "录入资产节点",
	ops_intent_manage: "管理测试意图",
	ops_step_log: "记录执行步骤",
	ops_finding_upsert: "登记漏洞发现",
	ops_phase_report: "生成阶段报告",
	ops_phase_advance: "推进作战阶段",
	canvas_upsert_node: "写入画布节点",
	canvas_group_nodes: "聚合画布分组",
	canvas_record_capability: "沉淀能力账本",
	canvas_update_frontier: "更新覆盖前沿",
};

const SUBAGENT_TOOL_LABELS: Record<string, string> = {
	subagent_spawn: "派生子代理",
	subagent_fork: "分叉子代理",
	send_message: "发消息给子代理",
	interrupt_agent: "中止子代理当前轮次",
	list_agents: "子代理树",
	peek_agent: "查看子代理轨迹",
};

const FILE_ACTION_LABELS: Record<string, string> = {
	read: "读取文件",
	write: "写入文件",
	edit: "编辑文件",
	source_read: "读取目标源码",
	source_list: "列出目标源码",
	source_grep: "搜索目标源码",
	glob: "匹配工作区文件",
	grep: "搜索文件内容",
};

const NODE_TYPE_LABELS: Record<string, string> = {
	scope: "范围",
	asset: "资产",
	intent: "意图",
	step: "步骤",
	finding: "发现",
	report: "报告",
	group: "分组",
	analysis: "分析",
};

const KNOWN_NODE_TYPES = new Set(["scope", "asset", "intent", "step", "finding", "report", "group", "analysis"]);

function clipText(value: string, maxLen = 72): string {
	const trimmed = value.replace(/\s+/g, " ").trim();
	if (trimmed.length <= maxLen) return trimmed;
	return `${trimmed.slice(0, maxLen)}…`;
}

function clipForDisplay(value: string, maxLen = 12000): string {
	if (value.length <= maxLen) return value;
	return `${value.slice(0, maxLen)}\n…（已截断，共 ${value.length} 字符）`;
}

function formatDuration(ms?: number): string {
	if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

function formatBytes(size: number): string {
	if (!Number.isFinite(size) || size <= 0) return "0 B";
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function byteLength(text: string): number {
	try {
		return new TextEncoder().encode(text).length;
	} catch {
		return text.length;
	}
}

function pickString(obj: Record<string, unknown> | null | undefined, keys: string[]): string {
	if (!obj) return "";
	for (const key of keys) {
		const value = obj[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return "";
}

function pickNumber(obj: Record<string, unknown> | null | undefined, keys: string[]): number | null {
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

function parseRecord(text?: string): Record<string, unknown> | null {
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

function formatJsonText(text?: string): string {
	if (!text || !text.trim()) return "{}";
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		return text;
	}
}

function statusTone(status: ToolCallItem["status"]): "running" | "ok" | "danger" {
	if (status === "running") return "running";
	if (status === "error") return "danger";
	return "ok";
}

function statusLabel(status: ToolCallItem["status"]): string {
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

function CopyButton({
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

function HeaderMeta({ status, durationMs }: { status: ToolCallItem["status"]; durationMs?: number }) {
	const duration = formatDuration(durationMs);
	return (
		<>
			<span className={`tool-card-status ${statusTone(status)}`}>{statusLabel(status)}</span>
			{duration ? <span className="tool-card-meta">{duration}</span> : null}
			<ChevronDown className="tool-card-chevron" size={14} strokeWidth={1.9} aria-hidden="true" />
		</>
	);
}

function CardShell({ variant, open, onToggle, toolName, dataRole, extraClass, header, children }: CardShellProps) {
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

function JsonBlock({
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

function HighlightedCodePreview({ code, language }: { code: string; language: string }) {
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

/* ── File view ───────────────────────────────────────────────────────────── */

interface DiffEntry {
	kind: "context" | "add" | "del" | "hunk";
	text: string;
	oldLine?: number;
	newLine?: number;
}

function buildLineDiff(oldText: string, newText: string): DiffEntry[] {
	const oldLines = oldText.split("\n");
	const newLines = newText.split("\n");
	const entries: DiffEntry[] = [{ kind: "hunk", text: `@@ -1,${oldLines.length} +1,${newLines.length} @@` }];

	// Guard against pathological O(n*m) memory usage on enormous edits.
	if (oldLines.length * newLines.length > 250000) {
		for (let i = 0; i < Math.min(oldLines.length, 200); i++) {
			entries.push({ kind: "del", text: oldLines[i], oldLine: i + 1 });
		}
		if (oldLines.length > 200) {
			entries.push({ kind: "context", text: `… 省略 ${oldLines.length - 200} 行 …` });
		}
		for (let i = 0; i < Math.min(newLines.length, 200); i++) {
			entries.push({ kind: "add", text: newLines[i], newLine: i + 1 });
		}
		if (newLines.length > 200) {
			entries.push({ kind: "context", text: `… 省略 ${newLines.length - 200} 行 …` });
		}
		return entries;
	}

	const n = oldLines.length;
	const m = newLines.length;
	const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			dp[i][j] =
				oldLines[i] === newLines[j]
					? dp[i + 1][j + 1] + 1
					: Math.max(dp[i + 1][j], dp[i][j + 1]);
		}
	}

	const diff: DiffEntry[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (oldLines[i] === newLines[j]) {
			diff.push({ kind: "context", text: oldLines[i], oldLine: i + 1, newLine: j + 1 });
			i++;
			j++;
		} else if (dp[i + 1][j] >= dp[i][j + 1]) {
			diff.push({ kind: "del", text: oldLines[i], oldLine: i + 1 });
			i++;
		} else {
			diff.push({ kind: "add", text: newLines[j], newLine: j + 1 });
			j++;
		}
	}
	while (i < n) {
		diff.push({ kind: "del", text: oldLines[i], oldLine: i + 1 });
		i++;
	}
	while (j < m) {
		diff.push({ kind: "add", text: newLines[j], newLine: j + 1 });
		j++;
	}

	if (diff.length > 400) {
		return [...entries, ...diff.slice(0, 400), { kind: "context", text: `… 省略 ${diff.length - 400} 行变更 …` }];
	}
	return [...entries, ...diff];
}

function DiffPreview({ entries }: { entries: DiffEntry[] }) {
	return (
		<div className="tool-diff">
			{entries.map((entry, idx) => {
				if (entry.kind === "hunk") {
					return (
						<div key={idx} className="tool-diff-line tool-diff-hunk">
							<span className="tool-diff-code">{entry.text}</span>
						</div>
					);
				}
				const toneClass =
					entry.kind === "add" ? " tool-diff-add" : entry.kind === "del" ? " tool-diff-del" : "";
				const marker = entry.kind === "add" ? "+" : entry.kind === "del" ? "-" : " ";
				return (
					<div key={idx} className={`tool-diff-line${toneClass}`}>
						<span className="tool-diff-ln">
							{marker}
							{entry.oldLine ?? entry.newLine ?? ""}
						</span>
						<span className="tool-diff-code">{entry.text || " "}</span>
					</div>
				);
			})}
		</div>
	);
}

function stripSourceReadHeader(text: string): string {
	const match = /^# [^\n]*\(共 \d+ 行\)\r?\n\r?\n/.exec(text);
	return match ? text.slice(match[0].length) : text;
}

export function FileToolView({ tool, open, onToggle, onPreviewFile }: ToolViewProps) {
	const args = useMemo(() => parseRecord(tool.argsText), [tool.argsText]);
	const name = tool.name.toLowerCase();
	const isSourceTool = name.startsWith("source_");
	const isEditTool = name === "edit" || /(?:^|_)(?:edit|patch|replace)(?:_|$)/.test(name);
	const isWriteTool = name === "write" || /(?:^|_)(?:write|create)(?:_|$)/.test(name);
	const isReadTool = name === "read" || name === "source_read" || /(?:^|_)read(?:_|$)/.test(name);
	const isSearchTool = name === "source_grep" || name === "source_list" || name === "glob" || name === "grep";

	const actionLabel = FILE_ACTION_LABELS[name] || tool.name;
	const pathValue =
		pickString(args, [
			"path",
			"filePath",
			"file_path",
			"relPath",
			"rel_path",
			"targetPath",
			"target_file",
			"file",
			"relDir",
			"dir",
			"directory",
		]) || "";
	const patternValue = pickString(args, ["pattern", "glob", "query", "keyword", "q"]);
	const displayPath = pathValue || patternValue || tool.name;

	const oldText = pickString(args, [
		"oldText",
		"old_string",
		"oldString",
		"old_str",
		"oldStr",
		"old_content",
		"oldContent",
		"previous",
		"before",
		"search",
	]);
	const newText = pickString(args, [
		"newText",
		"new_string",
		"newString",
		"new_str",
		"newStr",
		"new_content",
		"newContent",
		"content",
		"replacement",
		"replace",
		"after",
		"text",
	]);
	const showDiff = Boolean(oldText || newText) && (isEditTool || Boolean(oldText));

	const resultText = tool.resultText || "";
	let codeSource = "";
	if (isReadTool) {
		codeSource = name === "source_read" ? stripSourceReadHeader(resultText) : resultText;
	} else if (isWriteTool && !showDiff) {
		codeSource = newText;
	}

	const lineInfoParts: string[] = [];
	const totalLinesMatch = /\(共 (\d+) 行\)/.exec(resultText);
	const startLine = pickNumber(args, ["startLine", "start_line", "offset", "start"]);
	const endLine = pickNumber(args, ["endLine", "end_line", "end"]);
	const limitLines = pickNumber(args, ["limit", "maxLines"]);
	if (totalLinesMatch) {
		lineInfoParts.push(`${totalLinesMatch[1]} 行`);
	} else if (startLine != null && endLine != null) {
		lineInfoParts.push(`L${startLine}–${endLine}`);
	} else if (startLine != null && limitLines != null) {
		lineInfoParts.push(`L${startLine}–${startLine + limitLines - 1}`);
	} else if (limitLines != null) {
		lineInfoParts.push(`前 ${limitLines} 行`);
	} else if (codeSource.trim()) {
		lineInfoParts.push(`${codeSource.split("\n").length} 行`);
	}
	const sizeSource = codeSource || resultText;
	if (sizeSource) {
		lineInfoParts.push(formatBytes(byteLength(sizeSource)));
	}
	const lineInfo = lineInfoParts.join(" · ");

	const canPreview = Boolean(onPreviewFile && pathValue && (isReadTool || isEditTool || isWriteTool));
	const language = inferLanguageFromPath(pathValue);
	const showCodePreview = !showDiff && tool.status !== "error" && codeSource.trim().length > 0;
	const showErrorOutput = tool.status === "error" && resultText.trim().length > 0;
	const showPlainOutput = !showDiff && !showCodePreview && !showErrorOutput && resultText.trim().length > 0;

	const actionIcon = isEditTool ? (
		<FilePenLine size={12} strokeWidth={1.8} aria-hidden="true" />
	) : isWriteTool ? (
		<FilePlus size={12} strokeWidth={1.8} aria-hidden="true" />
	) : isSearchTool ? (
		name === "source_list" || name === "glob" ? (
			<FolderTree size={12} strokeWidth={1.8} aria-hidden="true" />
		) : (
			<FileSearch size={12} strokeWidth={1.8} aria-hidden="true" />
		)
	) : isReadTool ? (
		<FileCode size={12} strokeWidth={1.8} aria-hidden="true" />
	) : (
		<FileText size={12} strokeWidth={1.8} aria-hidden="true" />
	);

	const header = (
		<>
			<span className="tool-card-icon">{actionIcon}</span>
			<span
				className="tool-card-head-main"
				style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
			>
				<span className="tool-card-title" style={{ flexShrink: 0 }}>
					{actionLabel}
				</span>
				<span className="tool-file-pill" title={displayPath} style={{ minWidth: 0 }}>
					{displayPath}
				</span>
				{lineInfo ? (
					<span className="tool-line-no" title={lineInfo} style={{ flexShrink: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
						{lineInfo}
					</span>
				) : null}
			</span>
			<HeaderMeta status={tool.status} durationMs={tool.durationMs} />
		</>
	);

	return (
		<CardShell variant="file" open={open} onToggle={onToggle} toolName={tool.name} header={header}>
			{lineInfo || canPreview ? (
				<div className="tool-file-head">
					{lineInfo ? <span className="tool-line-no">{lineInfo}</span> : null}
					{canPreview ? (
						<button
							type="button"
							className="tool-card-action tool-file-preview-btn"
							title="在预览抽屉打开该文件"
							onClick={() => onPreviewFile?.(pathValue, isSourceTool)}
						>
							<ExternalLink size={11} strokeWidth={1.8} aria-hidden="true" />
							在预览抽屉打开
						</button>
					) : null}
				</div>
			) : null}

			{showDiff ? (
				<DiffPreview entries={buildLineDiff(oldText, newText)} />
			) : null}

			{showErrorOutput ? (
				<pre className="tool-file-preview" style={{ whiteSpace: "pre-wrap" }}>
					{clipForDisplay(resultText)}
				</pre>
			) : null}

			{showCodePreview ? (
				<HighlightedCodePreview code={codeSource} language={language} />
			) : showPlainOutput ? (
				<pre className="tool-file-preview" style={{ whiteSpace: "pre-wrap" }}>
					{clipForDisplay(resultText)}
				</pre>
			) : null}

			{tool.status === "running" ? (
				<div className="tool-card-summary">执行中…</div>
			) : null}
		</CardShell>
	);
}

/* ── Shell view ──────────────────────────────────────────────────────────── */

type ToolWithExitMeta = ToolCallItem & {
	exitCode?: unknown;
	exit_code?: unknown;
};

type ToolWithProgressMeta = ToolCallItem & {
	progress?: unknown;
	progressPct?: unknown;
	progress_pct?: unknown;
	percent?: unknown;
	completion?: unknown;
};

const SUBAGENT_PROGRESS_KEYS = ["progress", "progressPct", "progress_pct", "percent", "completion"];

function readFiniteExitCode(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value)) {
		return value;
	}
	return null;
}

/**
 * Extract an explicit process exit code, if and only if we actually know it.
 *
 * Trusted sources:
 *   1. structured numeric `tool.exitCode` / parsed `args.exitCode`
 *   2. line-anchored exit lines such as `Exit code: 0`, `exit status: 1`,
 *      `process exited with code 2` or `[exit 3]`
 *
 * Arbitrary `status` fields in JSON/HTTP payloads (e.g. `{"status": 200}`)
 * are deliberately ignored: they describe the remote service, not the local
 * shell process, and must never turn a successful curl/API call into a red
 * `exit 200` failure. Returns null when the exit code is unknown so callers
 * can display an honest 完成/失败 label instead of guessing `exit 0`.
 */
export function extractExitCode(
	tool: ToolCallItem,
	outputOverride?: string,
	argsOverride?: Record<string, unknown> | null,
): number | null {
	if (tool.status === "running") return null;

	const meta = tool as ToolWithExitMeta;
	const structuredToolExit = readFiniteExitCode(meta.exitCode);
	if (structuredToolExit !== null) return structuredToolExit;
	const structuredToolExitSnake = readFiniteExitCode(meta.exit_code);
	if (structuredToolExitSnake !== null) return structuredToolExitSnake;

	const args = argsOverride ?? parseRecord(tool.argsText);
	if (args) {
		const argExit = readFiniteExitCode(args.exitCode);
		if (argExit !== null) return argExit;
		const argExitSnake = readFiniteExitCode(args.exit_code);
		if (argExitSnake !== null) return argExitSnake;
	}

	const output = outputOverride ?? tool.resultText ?? "";
	if (output) {
		const exitLinePattern =
			/^\s*(?:\[\s*)?(?:exit(?:\s*code|\s*status)?|process\s+exited\s+with\s+code)\s*[:=]\s*(-?\d+)\s*(?:\])?\s*$/i;
		for (const rawLine of output.split(/\r?\n/)) {
			const line = rawLine;
			// Skip JSON payload lines (e.g. `{"status": 200}` / `"status": 404`).
			if (line.includes('"{') || line.includes('"status"')) continue;
			const match = exitLinePattern.exec(line);
			if (!match) continue;
			const parsed = Number(match[1]);
			if (Number.isFinite(parsed) && Number.isInteger(parsed)) return parsed;
		}
	}

	return null;
}

export function ShellToolView({ tool, open, onToggle }: ToolViewProps) {
	const args = useMemo(() => parseRecord(tool.argsText), [tool.argsText]);
	const command =
		pickString(args, ["command", "cmd", "shell", "script"]) ||
		(tool.argsText && !args ? tool.argsText.trim() : "") ||
		tool.name;
	const firstLine = clipText(command.split(/\r?\n/)[0] || tool.name, 72);
	const output = tool.resultText || "";
	const exitCode = useMemo(() => extractExitCode(tool), [tool]);
	const isOk = tool.status !== "error" && (exitCode === null || exitCode === 0);
	const duration = formatDuration(tool.durationMs);
	const prompt = /pwsh|powershell/i.test(tool.name) ? "PS> " : "$ ";
	const combined = output ? `${command}\n${output}` : command;
	const exitLabel =
		exitCode !== null ? `exit ${exitCode}` : tool.status === "error" ? "失败" : "完成";

	const header = (
		<>
			<span className="tool-card-icon">
				<Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
			</span>
			<span className="tool-card-head-main">
				<span className="tool-card-title">终端命令</span>
				<span className="tool-card-summary" title={command}>
					{firstLine}
				</span>
			</span>
			{tool.status === "running" ? (
				<span className="tool-card-status running">运行中</span>
			) : (
				<span className={isOk ? "tool-exit-ok" : "tool-exit-err"}>{exitLabel}</span>
			)}
			{duration ? <span className="tool-card-meta">{duration}</span> : null}
			<ChevronDown className="tool-card-chevron" size={14} strokeWidth={1.9} aria-hidden="true" />
		</>
	);

	return (
		<CardShell variant="shell" open={open} onToggle={onToggle} toolName={tool.name} header={header}>
			<div className="tool-shell-head">
				<span className="tool-card-summary" title={command}>
					{prompt}
					{firstLine}
				</span>
				<CopyButton text={combined} label="复制命令与输出" />
			</div>
			<pre className="tool-shell-pre">
				<span className="tool-shell-prompt">{prompt}</span>
				<span>{command}</span>
				{output ? (
					<>
						{"\n"}
						<span className="tool-shell-output">{output}</span>
					</>
				) : null}
			</pre>
		</CardShell>
	);
}

/* ── Canvas / Ops view ───────────────────────────────────────────────────── */

function readIdFromRecord(record: Record<string, unknown> | null, keys: string[]): string {
	if (!record) return "";
	const direct = pickString(record, keys);
	if (direct) return direct;
	for (const key of ["parent_ids", "node_ids", "ids", "group_ids", "child_ids"]) {
		const value = record[key];
		if (Array.isArray(value)) {
			for (const item of value) {
				if (typeof item === "string" && item.trim()) return item.trim();
			}
		}
	}
	return "";
}

function findCanvasNodeId(
	args: Record<string, unknown> | null,
	result: Record<string, unknown> | null,
	resultText: string,
): string {
	const keys = [
		"nodeId",
		"node_id",
		"groupId",
		"group_id",
		"branchNodeId",
		"branch_node_id",
		"anchorNodeId",
		"anchor_node_id",
		"id",
	];
	const fromArgs = readIdFromRecord(args, keys);
	if (fromArgs) return fromArgs;
	const fromResult = readIdFromRecord(result, keys);
	if (fromResult) return fromResult;
	if (resultText) {
		const jsonMatch =
			/"(?:nodeId|node_id|groupId|group_id|branchNodeId|branch_node_id|id)"\s*:\s*"([^"]+)"/.exec(
				resultText,
			);
		if (jsonMatch) return jsonMatch[1];
	}
	return "";
}

function inferCanvasNodeType(
	toolName: string,
	args: Record<string, unknown> | null,
	result: Record<string, unknown> | null,
): string {
	const explicit =
		pickString(args, ["node_type", "nodeType", "kind"]) ||
		pickString(result, ["node_type", "nodeType"]);
	if (explicit && KNOWN_NODE_TYPES.has(explicit.toLowerCase())) return explicit.toLowerCase();
	const lower = toolName.toLowerCase();
	if (lower.includes("scope")) return "scope";
	if (lower.includes("asset")) return "asset";
	if (lower.includes("intent")) return "intent";
	if (lower.includes("finding")) return "finding";
	if (lower.includes("report")) return "report";
	if (lower.includes("step")) return "step";
	if (lower.includes("group")) return "group";
	return "";
}

export function CanvasToolView({ tool, open, onToggle }: ToolViewProps) {
	const args = useMemo(() => parseRecord(tool.argsText), [tool.argsText]);
	const resultRecord = useMemo(() => parseRecord(tool.resultText), [tool.resultText]);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const setSelectedOpsNodeId = useWorkbenchStore((s) => s.setSelectedOpsNodeId);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const nodeId = useMemo(
		() => findCanvasNodeId(args, resultRecord, tool.resultText || ""),
		[args, resultRecord, tool.resultText],
	);
	const nodeLabel =
		pickString(args, [
			"label",
			"semantic_name",
			"semanticName",
			"original_name",
			"originalName",
			"title",
			"nodeLabel",
			"name",
		]) ||
		pickString(resultRecord, ["label", "semantic_name", "semanticName", "title", "name"]);
	const nodeType = inferCanvasNodeType(tool.name, args, resultRecord);
	const opLabel = CANVAS_TOOL_LABELS[tool.name] || tool.name;
	const argsPretty = formatJsonText(tool.argsText);
	const output = tool.resultText || "";
	const hasArgs = Boolean(tool.argsText && tool.argsText.trim() && argsPretty !== "{}");
	const resultIsJson = Boolean(resultRecord);

	function handleLocate() {
		if (!nodeId) return;
		if (workspaceMode === "chat") setWorkspaceMode("split");
		setSelectedOpsNodeId(nodeId);
		openNodeWindow(nodeId);
		showToast(`已定位画布节点：${nodeLabel || nodeId}`);
	}

	const header = (
		<>
			<span className="tool-card-icon">
				<Network size={12} strokeWidth={1.8} aria-hidden="true" />
			</span>
			<span className="tool-card-head-main">
				<span className="tool-card-title">{opLabel}</span>
				<span className="tool-card-summary" title={nodeLabel || nodeId}>
					{nodeLabel || nodeId || tool.name}
				</span>
			</span>
			<HeaderMeta status={tool.status} durationMs={tool.durationMs} />
		</>
	);

	return (
		<CardShell variant="canvas" open={open} onToggle={onToggle} toolName={tool.name} header={header}>
			<div className="tool-canvas-node">
				<span
					className={`tool-canvas-dot${nodeType ? ` is-${nodeType}` : ""}`}
					data-node-type={nodeType || undefined}
				/>
				<span className="tool-canvas-name" title={nodeLabel || nodeId || tool.name}>
					{nodeLabel || nodeId || tool.name}
				</span>
				<span className="tool-canvas-meta">
					{nodeType ? NODE_TYPE_LABELS[nodeType] || nodeType : "节点"}
					{nodeId ? ` · ${nodeId}` : ""}
				</span>
				{nodeId ? (
					<button
						type="button"
						className="tool-card-action tool-canvas-locate-btn"
						title="切换到画布分栏并打开该节点窗口"
						onClick={handleLocate}
					>
						<LocateFixed size={11} strokeWidth={1.8} aria-hidden="true" />
						定位画布节点 ↗
					</button>
				) : null}
			</div>

			{hasArgs ? <JsonBlock text={argsPretty} /> : null}
			{output ? (
				resultIsJson ? (
					<JsonBlock text={formatJsonText(output)} />
				) : (
					<pre className="tool-mcp-json">{clipForDisplay(output, 3000)}</pre>
				)
			) : null}
		</CardShell>
	);
}

/* ── Subagent view ───────────────────────────────────────────────────────── */

interface SubagentRoleInfo {
	toneClass: string;
	dataRole?: string;
}

function resolveSubagentRole(args: Record<string, unknown> | null): SubagentRoleInfo {
	const role = pickString(args, ["role", "roleProfile", "role_profile", "name"]);
	const profile = pickString(args, ["roleProfile", "role_profile"]);
	const probe = `${role} ${profile}`.toLowerCase();
	if (/(verifier|verify|review|复核|审查)/.test(probe)) {
		return { toneClass: "is-verifier", dataRole: "verifier" };
	}
	if (/(exploit|pwn|attack|利用)/.test(probe)) {
		return { toneClass: "is-exploit", dataRole: "pwn-exploit" };
	}
	if (/(recon|scan|enum|osint|fingerprint|侦察)/.test(probe)) {
		return { toneClass: "is-recon", dataRole: "recon" };
	}
	return { toneClass: "" };
}

function findSubagentIds(
	args: Record<string, unknown> | null,
	result: Record<string, unknown> | null,
	resultText: string,
): { branchNodeId: string; runId: string } {
	const branchNodeId =
		pickString(args, ["branchNodeId", "branch_node_id"]) ||
		pickString(result, ["branchNodeId", "branch_node_id"]);
	const runId =
		pickString(args, ["runId", "run_id"]) || pickString(result, ["runId", "run_id"]);

	let branchFromText = "";
	let runFromText = "";
	if (resultText) {
		const branchMatch =
			/(?:branchNodeId|branch_node_id|branch)\s*["'\s:=]+([A-Za-z0-9_:.-]+)/i.exec(resultText);
		if (branchMatch) branchFromText = branchMatch[1];
		const runMatch =
			/(?:runId|run_id)\s*["'\s:=]+([A-Za-z0-9_:.-]+)/i.exec(resultText);
		if (runMatch) runFromText = runMatch[1];
		if (!runFromText) {
			const bracketMatch = /\[subagent\s+([^\s|\]]+)/i.exec(resultText);
			if (bracketMatch) runFromText = bracketMatch[1];
		}
		if (!runFromText) {
			const startedMatch = /Started background subagent\s+([^\s(|]+)/i.exec(resultText);
			if (startedMatch) runFromText = startedMatch[1];
		}
	}
	return {
		branchNodeId: branchNodeId || branchFromText,
		runId: runId || runFromText,
	};
}

function normalizeProgressValue(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) {
		if (value < 0) return null;
		const pct = value <= 1 ? value * 100 : value <= 100 ? value : null;
		if (pct === null) return null;
		return Math.max(0, Math.min(100, Math.round(pct)));
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) return null;
		const isPercent = trimmed.endsWith("%");
		const numeric = Number(isPercent ? trimmed.slice(0, -1).trim() : trimmed);
		if (!Number.isFinite(numeric) || numeric < 0) return null;
		const pct = isPercent ? numeric : numeric <= 1 ? numeric * 100 : numeric;
		if (pct > 100) return null;
		return Math.max(0, Math.min(100, Math.round(pct)));
	}
	return null;
}

function pickSubagentProgress(args: Record<string, unknown> | null, tool: ToolCallItem): number | null {
	if (args) {
		for (const key of SUBAGENT_PROGRESS_KEYS) {
			const pct = normalizeProgressValue(args[key]);
			if (pct !== null) return pct;
		}
	}
	const meta = tool as ToolWithProgressMeta;
	for (const key of SUBAGENT_PROGRESS_KEYS) {
		const pct = normalizeProgressValue(meta[key as keyof ToolWithProgressMeta]);
		if (pct !== null) return pct;
	}
	return null;
}

export function SubagentToolView({ tool, open, onToggle }: ToolViewProps) {
	const args = useMemo(() => parseRecord(tool.argsText), [tool.argsText]);
	const resultRecord = useMemo(() => parseRecord(tool.resultText), [tool.resultText]);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const setActiveSubagentRunId = useWorkbenchStore((s) => s.setActiveSubagentRunId);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const roleInfo = useMemo(() => resolveSubagentRole(args), [args]);
	const roleRaw =
		pickString(args, ["roleProfile", "role_profile"]) ||
		pickString(args, ["role", "name"]) ||
		"subagent";
	const task =
		pickString(args, ["task", "prompt", "instruction", "message"]) ||
		pickString(args, ["branchTitle", "branch_title"]) ||
		tool.resultText ||
		tool.name;
	const actionLabel = SUBAGENT_TOOL_LABELS[tool.name] || tool.name;
	const ids = useMemo(
		() => findSubagentIds(args, resultRecord, tool.resultText || ""),
		[args, resultRecord, tool.resultText],
	);
	const targetNodeId = ids.branchNodeId;
	const targetRunId = ids.runId;
	const output = tool.resultText || "";
	const progressPct = useMemo(() => pickSubagentProgress(args, tool), [args, tool]);
	const [liveElapsedMs, setLiveElapsedMs] = useState<number>(() => {
		if (tool.status !== "running") return 0;
		const startedAt =
			typeof tool.startedAt === "number" && Number.isFinite(tool.startedAt)
				? tool.startedAt
				: Date.now();
		return Math.max(0, Date.now() - startedAt);
	});

	useEffect(() => {
		if (tool.status !== "running") return;
		const startedAt =
			typeof tool.startedAt === "number" && Number.isFinite(tool.startedAt)
				? tool.startedAt
				: Date.now();
		const tick = () => setLiveElapsedMs(Math.max(0, Date.now() - startedAt));
		tick();
		const timer = window.setInterval(tick, 250);
		return () => window.clearInterval(timer);
	}, [tool.status, tool.startedAt]);

	const liveDuration = formatDuration(
		tool.status === "running" ? liveElapsedMs : tool.durationMs,
	);

	function handleOpenBranch() {
		if (!targetNodeId) return;
		if (workspaceMode === "chat") setWorkspaceMode("split");
		openNodeWindow(targetNodeId);
		showToast(`已打开分支研究：${targetNodeId}`);
	}

	const header = (
		<>
			<span className="tool-card-icon">
				<Bot size={12} strokeWidth={1.8} aria-hidden="true" />
			</span>
			<span className="tool-card-head-main">
				<span className="tool-card-title">{actionLabel}</span>
				<span className="tool-card-summary" title={task}>
					{clipText(task, 64) || tool.name}
				</span>
			</span>
			<span className="tool-role-pill" title={`子代理角色：${roleRaw}`}>
				{roleRaw}
			</span>
			{tool.status === "running" ? (
				<span className="tool-progress-pulse" aria-hidden="true" title="子代理运行中" />
			) : null}
			<HeaderMeta
				status={tool.status}
				durationMs={tool.status === "running" ? liveElapsedMs : tool.durationMs}
			/>
		</>
	);

	return (
		<CardShell
			variant="subagent"
			open={open}
			onToggle={onToggle}
			toolName={tool.name}
			dataRole={roleInfo.dataRole}
			extraClass={roleInfo.toneClass}
			header={header}
		>
			<div className="tool-subagent-meta">
				<span className="tool-role-badge">角色 · {roleRaw}</span>
				{ids.runId ? <span>run {ids.runId}</span> : null}
				{ids.branchNodeId ? <span>branch {ids.branchNodeId}</span> : null}
				{tool.status === "running" ? <span>执行中</span> : null}
			</div>

			<div className="tool-subagent-meta" style={{ alignItems: "flex-start", whiteSpace: "pre-wrap" }}>
				<span>{clipForDisplay(task === tool.name ? "未提供任务说明" : task, 2400)}</span>
			</div>

			{tool.status === "running" ? (
				<div className="tool-subagent-progress-block">
					{progressPct !== null ? (
						<div
							className="subagent-progress-bar"
							role="progressbar"
							aria-label="子代理运行进度"
							aria-valuemin={0}
							aria-valuemax={100}
							aria-valuenow={progressPct}
						>
							<span
								className="subagent-progress-fill"
								style={{ width: `${progressPct}%` }}
							/>
						</div>
					) : (
						<div
							className="subagent-progress-bar is-indeterminate"
							role="progressbar"
							aria-label="子代理执行中（进度不确定）"
						>
							<span className="subagent-progress-indeterminate" />
						</div>
					)}
					<div className="tool-subagent-meta">
						<span className="tool-progress-pulse" aria-hidden="true" />
						<span>执行中</span>
						{progressPct !== null ? <span>{progressPct}%</span> : null}
						{liveDuration ? <span>{liveDuration}</span> : null}
					</div>
				</div>
			) : null}

			{targetRunId || targetNodeId ? (
				<div style={{ display: "flex", justifyContent: "flex-end", gap: 6, flexWrap: "wrap" }}>
					{targetRunId ? (
						<button
							type="button"
							className="tool-card-action tool-subagent-open-btn"
							title="打开该子代理的独立对话与工具执行窗口"
							onClick={() => setActiveSubagentRunId(targetRunId)}
						>
							<PanelRightOpen size={11} strokeWidth={1.8} aria-hidden="true" />
							查看子代理窗口 →
						</button>
					) : null}
					{targetNodeId ? (
						<button
							type="button"
							className="tool-card-action tool-subagent-open-btn"
							title="在画布分栏打开该子代理的分支研究节点"
							onClick={handleOpenBranch}
						>
							<PanelRightOpen size={11} strokeWidth={1.8} aria-hidden="true" />
							画布节点 ↗
						</button>
					) : null}
				</div>
			) : null}

			{output && tool.name !== "subagent_spawn" && tool.name !== "subagent_fork" ? (
				<pre className="tool-mcp-json" style={{ whiteSpace: "pre-wrap" }}>
					{clipForDisplay(output, 3000)}
				</pre>
			) : null}
		</CardShell>
	);
}

/* ── MCP view ────────────────────────────────────────────────────────────── */

function parseMcpToolName(name: string): { service: string; tool: string } {
	const trimmed = (name || "").trim();
	if (/^mcp__/i.test(trimmed)) {
		const parts = trimmed.split("__");
		const service = parts[1] || "mcp";
		const tool = parts.slice(2).join("__") || trimmed;
		return { service, tool };
	}
	const tokens = trimmed.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
	const service = tokens.find((token) => MCP_SERVICE_TOKENS.has(token)) || "mcp";
	const stripped = trimmed.replace(new RegExp(`^${service}[_:.-]+`, "i"), "");
	return { service, tool: stripped || trimmed };
}

export function McpToolView({ tool, open, onToggle }: ToolViewProps) {
	const { service, tool: toolShortName } = useMemo(() => parseMcpToolName(tool.name), [tool.name]);
	const argsPretty = useMemo(() => formatJsonText(tool.argsText), [tool.argsText]);
	const resultRecord = useMemo(() => parseRecord(tool.resultText), [tool.resultText]);
	const resultPretty = useMemo(
		() => (resultRecord ? JSON.stringify(resultRecord, null, 2) : ""),
		[resultRecord],
	);
	const output = tool.resultText || "";
	const scalarEntries = useMemo(() => {
		if (!resultRecord) return [] as Array<[string, string]>;
		return Object.entries(resultRecord)
			.filter(
				([, value]) =>
					typeof value === "string" || typeof value === "number" || typeof value === "boolean",
			)
			.slice(0, 6)
			.map(([key, value]) => [key, clipText(String(value), 160)] as [string, string]);
	}, [resultRecord]);

	const header = (
		<>
			<span className="tool-card-icon">
				<Plug size={12} strokeWidth={1.8} aria-hidden="true" />
			</span>
			<span className="tool-mcp-badge tool-mcp-service" title={`MCP 服务：${service}`}>
				{service}
			</span>
			<span className="tool-card-head-main">
				<span className="tool-mcp-tool tool-mcp-name" title={toolShortName}>
					{toolShortName}
				</span>
				<span className="tool-card-summary" title={tool.name}>
					{tool.name}
				</span>
			</span>
			<HeaderMeta status={tool.status} durationMs={tool.durationMs} />
		</>
	);

	return (
		<CardShell variant="mcp" open={open} onToggle={onToggle} toolName={tool.name} header={header}>
			<div className="tool-mcp-result">
				<div className="tool-file-head">
					<span className="tool-step-detail-label">入参</span>
					<CopyButton text={argsPretty} label="复制入参" className="tool-card-action" />
				</div>
				<JsonBlock text={argsPretty} />
			</div>

			{scalarEntries.length > 0 ? (
				<div className="tool-mcp-result">
					<div className="tool-mcp-result-grid">
						{scalarEntries.map(([key, value]) => (
							<div key={key} className="tool-mcp-row">
								<span className="tool-mcp-key">{key}</span>
								<span className="tool-mcp-value">{value}</span>
							</div>
						))}
					</div>
				</div>
			) : null}

			{tool.status === "running" && !output ? (
				<div className="tool-card-summary">MCP 工具执行中…</div>
			) : output ? (
				<div className="tool-mcp-result">
					<div className="tool-file-head">
						<span className="tool-step-detail-label">结构化输出</span>
						<CopyButton
							text={resultPretty || output}
							label="复制输出"
							className="tool-card-action"
						/>
					</div>
					{resultPretty ? (
						<JsonBlock text={resultPretty} />
					) : (
						<pre className="tool-mcp-json">{clipForDisplay(output, 4000)}</pre>
					)}
				</div>
			) : null}
		</CardShell>
	);
}

/* ── Generic fallback view ───────────────────────────────────────────────── */

function summaryFromArgs(tool: ToolCallItem, args: Record<string, unknown> | null): string {
	const value =
		pickString(args, [
			"path",
			"filePath",
			"file_path",
			"command",
			"cmd",
			"url",
			"uri",
			"query",
			"pattern",
			"nodeId",
			"node_id",
			"label",
			"name",
			"target",
			"prompt",
		]) || "";
	if (value) return clipText(value, 72);
	if (args) {
		for (const candidate of Object.values(args)) {
			if (typeof candidate === "string" && candidate.trim()) {
				return clipText(candidate, 72);
			}
		}
	}
	if (tool.argsText && !args) return clipText(tool.argsText, 72);
	return tool.name;
}

export function GenericToolView({ tool, open, onToggle, onOpenBrowser }: ToolViewProps) {
	const args = useMemo(() => parseRecord(tool.argsText), [tool.argsText]);
	const argsPretty = useMemo(() => formatJsonText(tool.argsText), [tool.argsText]);
	const summary = useMemo(() => summaryFromArgs(tool, args), [tool, args]);
	const output = tool.resultText || "";
	const isBrowserTool = tool.name.toLowerCase().startsWith("browser_");
	const [showFullOutput, setShowFullOutput] = useState(false);
	const outputLimit = 1600;
	const isLongOutput = output.length > outputLimit;
	const displayOutput =
		output && (showFullOutput || !isLongOutput) ? output : output ? `${output.slice(0, outputLimit)}…` : "";

	const header = (
		<>
			<span className="tool-card-icon">
				<Wrench size={12} strokeWidth={1.8} aria-hidden="true" />
			</span>
			<span className="tool-card-head-main">
				<span className="tool-card-title">{tool.name}</span>
				<span className="tool-card-summary" title={summary}>
					{summary}
				</span>
			</span>
			<HeaderMeta status={tool.status} durationMs={tool.durationMs} />
		</>
	);

	return (
		<CardShell variant="generic" open={open} onToggle={onToggle} toolName={tool.name} header={header}>
			<div className="tool-file-head">
				<span className="tool-step-detail-label">入参 JSON</span>
				<div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginLeft: "auto" }}>
					{isBrowserTool && onOpenBrowser ? (
						<button
							type="button"
							className="tool-card-action"
							title="打开内置浏览器预览"
							onClick={onOpenBrowser}
						>
							<ExternalLink size={11} strokeWidth={1.8} aria-hidden="true" />
							打开浏览器
						</button>
					) : null}
					<CopyButton text={argsPretty} label="复制入参" />
				</div>
			</div>
			<JsonBlock text={argsPretty} />

			{output || tool.status === "running" ? (
				<>
					<div className="tool-file-head">
						<span className="tool-step-detail-label">执行输出</span>
						{output ? <CopyButton text={output} label="复制输出" /> : null}
					</div>
					{output ? (
						<pre className="tool-mcp-json" style={{ whiteSpace: "pre-wrap" }}>
							{displayOutput}
							{isLongOutput ? (
								<button
									type="button"
									className="tool-card-action"
									style={{ marginTop: 6 }}
									onClick={() => setShowFullOutput((v) => !v)}
								>
									{showFullOutput ? "收起输出" : "展开完整输出"}
								</button>
							) : null}
						</pre>
					) : (
						<div className="tool-card-summary">执行中…</div>
					)}
				</>
			) : null}
		</CardShell>
	);
}

/* ── Router ──────────────────────────────────────────────────────────────── */

export function classifyToolView(name: string): ToolViewKind {
	const lower = (name || "").toLowerCase();
	const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
	const hasToken = (list: string[]) => list.some((token) => tokens.includes(token));

	if (lower.startsWith("mcp__") || hasToken(["mcp", "ghidra", "ida", "x64dbg", "pwndbg", "jadx", "kali"])) {
		return "mcp";
	}
	if (
		lower === "subagent_spawn" ||
		lower === "subagent_fork" ||
		lower === "send_message" ||
		lower === "interrupt_agent" ||
		lower === "list_agents" ||
		lower === "peek_agent" ||
		hasToken(["subagent"])
	) {
		return "subagent";
	}
	if (lower.startsWith("canvas_") || lower.startsWith("ops_")) return "canvas";
	if (lower.startsWith("browser_")) return "generic";
	if (
		SHELL_TOOL_NAMES.has(lower) ||
		hasToken(["bash", "exec", "pwsh", "powershell", "shell", "cmd", "terminal"])
	) {
		return "shell";
	}
	if (
		FILE_TOOL_NAMES.has(lower) ||
		lower.startsWith("source_") ||
		lower.startsWith("file_") ||
		hasToken(["read", "write", "edit", "glob", "grep"])
	) {
		return "file";
	}
	return "generic";
}

export function AtomicToolCard({
	tool,
	onPreviewFile,
	onOpenBrowser,
	defaultOpen = false,
}: AtomicToolCardProps) {
	const [open, setOpen] = useState(defaultOpen);

	// Sync external expand/collapse requests (e.g. timeline "展开详情" / "收起全部")
	// while still letting users toggle an individual card afterwards.
	useEffect(() => {
		setOpen(defaultOpen);
	}, [defaultOpen]);

	const kind = classifyToolView(tool.name);
	const viewProps: ToolViewProps = {
		tool,
		open,
		onToggle: () => setOpen((value) => !value),
		onPreviewFile,
		onOpenBrowser,
	};

	switch (kind) {
		case "file":
			return <FileToolView {...viewProps} />;
		case "shell":
			return <ShellToolView {...viewProps} />;
		case "canvas":
			return <CanvasToolView {...viewProps} />;
		case "subagent":
			return <SubagentToolView {...viewProps} />;
		case "mcp":
			return <McpToolView {...viewProps} />;
		case "generic":
		default:
			return <GenericToolView {...viewProps} />;
	}
}

export default AtomicToolCard;
