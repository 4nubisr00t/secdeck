import { CircleCheck, CircleExclamationPoint, CircleX } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { McpDiagnosticCheck, McpErrorCategory, McpServerState } from "../../../types";

const ERROR_CATEGORY_LABELS: Record<McpErrorCategory, string> = {
	spawn_failed: "启动失败",
	protocol_error: "协议错误",
	timeout: "超时",
	auth_failed: "鉴权失败",
	network_error: "网络不可达",
	process_exited: "进程退出",
	invalid_config: "配置无效",
	unknown: "未知错误",
};

const DIAGNOSTIC_STEP_LABELS: Record<string, string> = {
	command_path: "命令/路径存在性",
	wsl_bridge: "WSL 桥接",
	host_port: "宿主机监听端口",
	runtime_deps: "运行时依赖",
	protocol_handshake: "协议握手与 stdout 检查",
	port_hint: "端口提示",
};

export interface ProbeBadgeView {
	tone: "" | "ok" | "warn" | "danger";
	label: string;
}

export function probeBadgeView(st: McpServerState): ProbeBadgeView {
	const enabled = st.server.enabled === 1;
	const suffix = enabled ? "" : "（已停用）";
	switch (st.probeStatus) {
		case "connected":
			return { tone: "ok", label: `已连通 · ${st.latencyMs ?? "-"}ms · ${st.toolCount ?? 0} 工具${suffix}` };
		case "degraded":
			return { tone: "warn", label: `部分可用${suffix}` };
		case "error":
			return { tone: "danger", label: `连接失败${suffix}` };
		default:
			return { tone: "", label: `待验证${suffix}` };
	}
}

export function errorCategoryLabel(category: McpErrorCategory | undefined): string {
	return category ? (ERROR_CATEGORY_LABELS[category] ?? ERROR_CATEGORY_LABELS.unknown) : ERROR_CATEGORY_LABELS.unknown;
}

export function diagnosticStepLabel(step: string): string {
	return DIAGNOSTIC_STEP_LABELS[step] ?? step;
}

export function formatCheckedAt(iso: string): string {
	const ts = Date.parse(iso);
	return Number.isFinite(ts) ? new Date(ts).toLocaleTimeString() : iso;
}

export interface ToolEntry {
	name: string;
	description?: string;
	summary?: string;
}

function summarizeInputSchema(schema?: Record<string, unknown>): string | undefined {
	if (!schema) return undefined;
	const required = Array.isArray(schema.required)
		? schema.required.filter((x): x is string => typeof x === "string" && x.length > 0)
		: [];
	return required.length > 0 ? `必填: ${required.join(", ")}` : "无必填参数";
}

export function buildToolEntries(st: McpServerState): ToolEntry[] {
	const discovered = st.discoveredTools ?? [];
	const discoveredByName = new Map(discovered.map((d) => [d.name, d]));
	const out: ToolEntry[] = [];
	const seen = new Set<string>();
	for (const tool of st.tools ?? []) {
		if (seen.has(tool.name)) continue;
		seen.add(tool.name);
		const preview = discoveredByName.get(tool.name);
		out.push({
			name: tool.name,
			description: tool.description ?? preview?.description,
			summary: preview?.inputSchemaSummary ?? summarizeInputSchema(tool.inputSchema),
		});
	}
	for (const preview of discovered) {
		if (seen.has(preview.name)) continue;
		seen.add(preview.name);
		out.push({ name: preview.name, description: preview.description, summary: preview.inputSchemaSummary });
	}
	return out;
}

export const DIAGNOSTIC_STATUS_ICONS: Record<McpDiagnosticCheck["status"], LucideIcon> = {
	pass: CircleCheck,
	warn: CircleExclamationPoint,
	fail: CircleX,
};
