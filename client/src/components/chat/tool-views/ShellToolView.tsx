import { useMemo } from "react";
import { ChevronDown, Terminal } from "lucide-react";
import type { ToolCallItem } from "../../../types";
import {
	CardShell,
	CopyButton,
	clipText,
	formatDuration,
	parseRecord,
	pickString,
	type ToolViewProps,
} from "./toolViewShared";

type ToolWithExitMeta = ToolCallItem & {
	exitCode?: unknown;
	exit_code?: unknown;
};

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
 * are deliberately ignored so a successful curl/API call never turns into a red
 * `exit 200` failure.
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
		for (const line of output.split(/\r?\n/)) {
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
	const exitLabel = exitCode !== null ? `exit ${exitCode}` : tool.status === "error" ? "失败" : "完成";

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
