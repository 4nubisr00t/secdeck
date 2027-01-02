import { useEffect, useState } from "react";
import type { ToolCallItem } from "../../../types";
import { FileToolView } from "./FileDiffToolView";
import { CanvasToolView, GenericToolView, McpToolView } from "./McpAndCanvasToolViews";
import { ShellToolView, extractExitCode } from "./ShellToolView";
import { SubagentToolView } from "./SubagentToolView";
import type { ToolViewKind, ToolViewProps } from "./toolViewShared";

export {
	CanvasToolView,
	FileToolView,
	GenericToolView,
	McpToolView,
	ShellToolView,
	SubagentToolView,
	extractExitCode,
};
export type { ToolViewKind };

export interface AtomicToolCardProps {
	tool: ToolCallItem;
	onPreviewFile?: (filePath: string, isSource: boolean) => void;
	onOpenBrowser?: () => void;
	defaultOpen?: boolean;
}

const FILE_TOOL_NAMES = new Set([
	"read", "write", "edit", "source_read", "source_list", "source_grep", "glob", "grep",
	"ls", "list_dir", "read_file", "write_file", "edit_file", "create_file", "delete_file", "move_file", "rename_file",
]);

const SHELL_TOOL_NAMES = new Set([
	"bash", "exec", "pwsh", "powershell", "shell", "run_command", "execute_command", "run_shell", "terminal",
]);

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
	if (SHELL_TOOL_NAMES.has(lower) || hasToken(["bash", "exec", "pwsh", "powershell", "shell", "cmd", "terminal"])) {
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
