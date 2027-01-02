import { useMemo, useState } from "react";
import { ExternalLink, LocateFixed, Network, Plug, Wrench } from "lucide-react";
import { useWorkbenchStore } from "../../../stores/useWorkbenchStore";
import type { ToolCallItem } from "../../../types";
import {
	CardShell,
	CopyButton,
	HeaderMeta,
	JsonBlock,
	clipForDisplay,
	clipText,
	formatJsonText,
	parseRecord,
	pickString,
	type ToolViewProps,
} from "./toolViewShared";

const MCP_SERVICE_TOKENS = new Set(["mcp", "ghidra", "ida", "x64dbg", "pwndbg", "jadx", "kali"]);
const NODE_TYPE_LABELS: Record<string, string> = {
	scope: "范围", asset: "资产", intent: "意图", step: "步骤",
	finding: "发现", report: "报告", group: "分组", analysis: "分析",
};
const KNOWN_NODE_TYPES = new Set(Object.keys(NODE_TYPE_LABELS));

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

function findCanvasNodeId(args: Record<string, unknown> | null, result: Record<string, unknown> | null, resultText: string): string {
	const keys = ["nodeId", "node_id", "groupId", "group_id", "branchNodeId", "branch_node_id", "anchorNodeId", "anchor_node_id", "id"];
	const fromArgs = readIdFromRecord(args, keys);
	if (fromArgs) return fromArgs;
	const fromResult = readIdFromRecord(result, keys);
	if (fromResult) return fromResult;
	if (resultText) {
		const m = /"(?:nodeId|node_id|groupId|group_id|branchNodeId|branch_node_id|id)"\s*:\s*"([^"]+)"/.exec(resultText);
		if (m) return m[1];
	}
	return "";
}

function inferCanvasNodeType(toolName: string, args: Record<string, unknown> | null, result: Record<string, unknown> | null): string {
	const explicit = pickString(args, ["node_type", "nodeType", "kind"]) || pickString(result, ["node_type", "nodeType"]);
	if (explicit && KNOWN_NODE_TYPES.has(explicit.toLowerCase())) return explicit.toLowerCase();
	const lower = toolName.toLowerCase();
	for (const kind of KNOWN_NODE_TYPES) {
		if (lower.includes(kind)) return kind;
	}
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

	const nodeId = useMemo(() => findCanvasNodeId(args, resultRecord, tool.resultText || ""), [args, resultRecord, tool.resultText]);
	const nodeLabel =
		pickString(args, ["label", "semantic_name", "semanticName", "original_name", "originalName", "title", "nodeLabel", "name"]) ||
		pickString(resultRecord, ["label", "semantic_name", "semanticName", "title", "name"]);
	const nodeType = inferCanvasNodeType(tool.name, args, resultRecord);
	const argsPretty = formatJsonText(tool.argsText);
	const output = tool.resultText || "";
	const hasArgs = Boolean(tool.argsText && tool.argsText.trim() && argsPretty !== "{}");

	function handleLocate() {
		if (!nodeId) return;
		if (workspaceMode === "chat") setWorkspaceMode("split");
		setSelectedOpsNodeId(nodeId);
		openNodeWindow(nodeId);
		showToast(`已定位画布节点：${nodeLabel || nodeId}`);
	}

	const header = (
		<>
			<span className="tool-card-icon"><Network size={12} strokeWidth={1.8} aria-hidden="true" /></span>
			<span className="tool-card-head-main">
				<span className="tool-card-title">{tool.name}</span>
				<span className="tool-card-summary" title={nodeLabel || nodeId}>{nodeLabel || nodeId || tool.name}</span>
			</span>
			<HeaderMeta status={tool.status} durationMs={tool.durationMs} />
		</>
	);

	return (
		<CardShell variant="canvas" open={open} onToggle={onToggle} toolName={tool.name} header={header}>
			<div className="tool-canvas-node">
				<span className={`tool-canvas-dot${nodeType ? ` is-${nodeType}` : ""}`} data-node-type={nodeType || undefined} />
				<span className="tool-canvas-name" title={nodeLabel || nodeId || tool.name}>{nodeLabel || nodeId || tool.name}</span>
				<span className="tool-canvas-meta">
					{nodeType ? NODE_TYPE_LABELS[nodeType] || nodeType : "节点"}
					{nodeId ? ` · ${nodeId}` : ""}
				</span>
				{nodeId ? (
					<button type="button" className="tool-card-action tool-canvas-locate-btn" title="切换到画布分栏并打开该节点窗口" onClick={handleLocate}>
						<LocateFixed size={11} strokeWidth={1.8} aria-hidden="true" />
						定位画布节点 ↗
					</button>
				) : null}
			</div>
			{hasArgs ? <JsonBlock text={argsPretty} /> : null}
			{output ? (resultRecord ? <JsonBlock text={formatJsonText(output)} /> : <pre className="tool-mcp-json">{clipForDisplay(output, 3000)}</pre>) : null}
		</CardShell>
	);
}

function parseMcpToolName(name: string): { service: string; tool: string } {
	const trimmed = (name || "").trim();
	if (/^mcp__/i.test(trimmed)) {
		const parts = trimmed.split("__");
		return { service: parts[1] || "mcp", tool: parts.slice(2).join("__") || trimmed };
	}
	const tokens = trimmed.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
	const service = tokens.find((token) => MCP_SERVICE_TOKENS.has(token)) || "mcp";
	return { service, tool: trimmed.replace(new RegExp(`^${service}[_:.-]+`, "i"), "") || trimmed };
}

export function McpToolView({ tool, open, onToggle }: ToolViewProps) {
	const { service, tool: toolShortName } = useMemo(() => parseMcpToolName(tool.name), [tool.name]);
	const argsPretty = useMemo(() => formatJsonText(tool.argsText), [tool.argsText]);
	const resultRecord = useMemo(() => parseRecord(tool.resultText), [tool.resultText]);
	const resultPretty = useMemo(() => (resultRecord ? JSON.stringify(resultRecord, null, 2) : ""), [resultRecord]);
	const output = tool.resultText || "";
	const scalarEntries = useMemo(() => {
		if (!resultRecord) return [] as Array<[string, string]>;
		return Object.entries(resultRecord)
			.filter(([, value]) => typeof value === "string" || typeof value === "number" || typeof value === "boolean")
			.slice(0, 6)
			.map(([key, value]) => [key, clipText(String(value), 160)] as [string, string]);
	}, [resultRecord]);

	const header = (
		<>
			<span className="tool-card-icon"><Plug size={12} strokeWidth={1.8} aria-hidden="true" /></span>
			<span className="tool-mcp-badge tool-mcp-service" title={`MCP 服务：${service}`}>{service}</span>
			<span className="tool-card-head-main">
				<span className="tool-mcp-tool tool-mcp-name" title={toolShortName}>{toolShortName}</span>
				<span className="tool-card-summary" title={tool.name}>{tool.name}</span>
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
						<CopyButton text={resultPretty || output} label="复制输出" className="tool-card-action" />
					</div>
					{resultPretty ? <JsonBlock text={resultPretty} /> : <pre className="tool-mcp-json">{clipForDisplay(output, 4000)}</pre>}
				</div>
			) : null}
		</CardShell>
	);
}

function summaryFromArgs(tool: ToolCallItem, args: Record<string, unknown> | null): string {
	const value = pickString(args, [
		"path", "filePath", "file_path", "command", "cmd", "url", "uri", "query",
		"pattern", "nodeId", "node_id", "label", "name", "target", "prompt",
	]);
	if (value) return clipText(value, 72);
	if (args) {
		for (const candidate of Object.values(args)) {
			if (typeof candidate === "string" && candidate.trim()) return clipText(candidate, 72);
		}
	}
	return tool.argsText && !args ? clipText(tool.argsText, 72) : tool.name;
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
	const displayOutput = output && (showFullOutput || !isLongOutput) ? output : output ? `${output.slice(0, outputLimit)}…` : "";

	const header = (
		<>
			<span className="tool-card-icon"><Wrench size={12} strokeWidth={1.8} aria-hidden="true" /></span>
			<span className="tool-card-head-main">
				<span className="tool-card-title">{tool.name}</span>
				<span className="tool-card-summary" title={summary}>{summary}</span>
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
						<button type="button" className="tool-card-action" title="打开内置浏览器预览" onClick={onOpenBrowser}>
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
								<button type="button" className="tool-card-action" style={{ marginTop: 6 }} onClick={() => setShowFullOutput((v) => !v)}>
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
