import { useMemo } from "react";
import { ExternalLink, FileCode, FilePenLine, FilePlus, FileSearch, FileText, FolderTree } from "lucide-react";
import { inferLanguageFromPath } from "../../../utils/syntaxHighlight";
import {
	CardShell,
	HeaderMeta,
	HighlightedCodePreview,
	byteLength,
	clipForDisplay,
	formatBytes,
	parseRecord,
	pickNumber,
	pickString,
	type ToolViewProps,
} from "./toolViewShared";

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

	if (oldLines.length * newLines.length > 250000) {
		for (let i = 0; i < Math.min(oldLines.length, 200); i++) {
			entries.push({ kind: "del", text: oldLines[i], oldLine: i + 1 });
		}
		if (oldLines.length > 200) entries.push({ kind: "context", text: `… 省略 ${oldLines.length - 200} 行 …` });
		for (let i = 0; i < Math.min(newLines.length, 200); i++) {
			entries.push({ kind: "add", text: newLines[i], newLine: i + 1 });
		}
		if (newLines.length > 200) entries.push({ kind: "context", text: `… 省略 ${newLines.length - 200} 行 …` });
		return entries;
	}

	const n = oldLines.length;
	const m = newLines.length;
	const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			dp[i][j] = oldLines[i] === newLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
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
				const toneClass = entry.kind === "add" ? " tool-diff-add" : entry.kind === "del" ? " tool-diff-del" : "";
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
			"path", "filePath", "file_path", "relPath", "rel_path",
			"targetPath", "target_file", "file", "relDir", "dir", "directory",
		]) || "";
	const patternValue = pickString(args, ["pattern", "glob", "query", "keyword", "q"]);
	const displayPath = pathValue || patternValue || tool.name;

	const oldText = pickString(args, [
		"oldText", "old_string", "oldString", "old_str", "oldStr",
		"old_content", "oldContent", "previous", "before", "search",
	]);
	const newText = pickString(args, [
		"newText", "new_string", "newString", "new_str", "newStr",
		"new_content", "newContent", "content", "replacement", "replace", "after", "text",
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
	if (sizeSource) lineInfoParts.push(formatBytes(byteLength(sizeSource)));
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
			<span className="tool-card-head-main" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
				<span className="tool-card-title" style={{ flexShrink: 0 }}>{actionLabel}</span>
				<span className="tool-file-pill" title={displayPath} style={{ minWidth: 0 }}>{displayPath}</span>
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

			{showDiff ? <DiffPreview entries={buildLineDiff(oldText, newText)} /> : null}
			{showErrorOutput ? (
				<pre className="tool-file-preview" style={{ whiteSpace: "pre-wrap" }}>{clipForDisplay(resultText)}</pre>
			) : null}
			{showCodePreview ? (
				<HighlightedCodePreview code={codeSource} language={language} />
			) : showPlainOutput ? (
				<pre className="tool-file-preview" style={{ whiteSpace: "pre-wrap" }}>{clipForDisplay(resultText)}</pre>
			) : null}
			{tool.status === "running" ? <div className="tool-card-summary">执行中…</div> : null}
		</CardShell>
	);
}
