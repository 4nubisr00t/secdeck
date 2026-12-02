import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { getWorkspaceById } from "./db.js";
import {
	listTargetSourceFiles,
	readTargetSourceFile,
	searchTargetSource,
} from "./workspace-manager.js";

export function createTargetSourceTools(workspaceId: string): ToolDefinition[] {
	const sourceList = defineTool({
		name: "source_list",
		label: "列出目标源码目录",
		description: "List files and folders inside the workspace's mounted read-only target source directory.",
		parameters: Type.Object({
			relDir: Type.Optional(Type.String({ description: "Relative subdirectory inside target source root" })),
		}),
		async execute(_id, params) {
			const ws = getWorkspaceById(workspaceId);
			if (!ws || !(ws.target_source_dir || "").trim()) {
				return {
					content: [{ type: "text" as const, text: "当前工作区尚未挂载目标源码目录（可在 设置 -> 工作区 中设置）。" }],
					details: { mounted: false, root: "", count: 0 } as Record<string, unknown>,
				};
			}
			const files = listTargetSourceFiles(ws, params.relDir || "");
			return {
				content: [
					{
						type: "text" as const,
						text: files.length === 0
							? "目录为空。"
							: files.map((f) => `${f.kind === "dir" ? "[目录]" : "[文件]"} ${f.path} (${f.size}B)`).join("\n"),
					},
				],
				details: { mounted: true, root: ws.target_source_dir, count: files.length } as Record<string, unknown>,
			};
		},
	});

	const sourceRead = defineTool({
		name: "source_read",
		label: "读取目标源码文件",
		description: "Read lines from a file inside the mounted read-only target source directory.",
		parameters: Type.Object({
			path: Type.String({ description: "Relative path inside target source root" }),
			startLine: Type.Optional(Type.Number({ description: "Start line (1-based, default 1)" })),
			endLine: Type.Optional(Type.Number({ description: "End line (inclusive, default 220)" })),
		}),
		async execute(_id, params) {
			const ws = getWorkspaceById(workspaceId);
			if (!ws || !(ws.target_source_dir || "").trim()) {
				return {
					content: [{ type: "text" as const, text: "当前工作区尚未挂载目标源码目录。" }],
					details: { ok: false, error: "not_mounted" } as Record<string, unknown>,
				};
			}
			const res = readTargetSourceFile(ws, params.path, params.startLine ?? 1, params.endLine ?? 220);
			return {
				content: [{ type: "text" as const, text: `# ${res.path} (共 ${res.totalLines} 行)\n\n${res.content}` }],
				details: { ok: true, path: res.path, totalLines: res.totalLines } as Record<string, unknown>,
			};
		},
	});

	const sourceGrep = defineTool({
		name: "source_grep",
		label: "搜索目标源码关键词",
		description: "Search for a keyword across text files in the workspace's mounted read-only target source directory.",
		parameters: Type.Object({
			query: Type.String({ description: "Search keyword (case-insensitive substring)" }),
			limit: Type.Optional(Type.Number({ description: "Max matching lines (default 40)" })),
		}),
		async execute(_id, params) {
			const ws = getWorkspaceById(workspaceId);
			if (!ws || !(ws.target_source_dir || "").trim()) {
				return {
					content: [{ type: "text" as const, text: "当前工作区尚未挂载目标源码目录。" }],
					details: { ok: false, error: "not_mounted", count: 0 } as Record<string, unknown>,
				};
			}
			const hits = searchTargetSource(ws, params.query, params.limit ?? 40);
			return {
				content: [
					{
						type: "text" as const,
						text: hits.length === 0
							? `未在目标源码中搜索到 "${params.query}"。`
							: hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join("\n"),
					},
				],
				details: { ok: true, count: hits.length } as Record<string, unknown>,
			};
		},
	});

	return [sourceList, sourceRead, sourceGrep];
}
