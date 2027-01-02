import {
	Activity, BookOpen, Boxes, Brain, CircleQuestionMark, Columns2, Download, Eye, FileText,
	FolderKanban, FolderTree, Globe, LayoutGrid, MessageSquare, MessagesSquare, Minimize2, Moon,
	PanelBottom, PanelsTopLeft, Plug, Plus, Server, Settings2, ShieldCheck, Sparkles, Sun,
	UserRound, Workflow, Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
	ModelInfo, OpsGraphSnapshot, OpsNodeType, RoleProfileDef, Session, WorkspaceMode,
} from "../../types";
import type { SettingsTab } from "../../stores/slices/types";

export type CommandGroupId = "view" | "session" | "model" | "role" | "node" | "settings";

export interface CommandItem {
	id: string;
	group: CommandGroupId;
	title: string;
	icon: LucideIcon;
	desc?: string;
	keywords?: string;
	meta?: string;
	kbd?: string[];
	run: () => void;
}

export interface GroupedCommand {
	id: CommandGroupId;
	label: string;
	items: Array<{ command: CommandItem; index: number }>;
}

export const GROUP_ORDER: CommandGroupId[] = ["view", "session", "model", "role", "node", "settings"];

export const GROUP_LABEL: Record<CommandGroupId, string> = {
	view: "视图与界面",
	session: "会话操作",
	model: "模型切换",
	role: "专精角色切换",
	node: "画布节点直达",
	settings: "设置直达",
};

export const GROUP_ICON: Record<CommandGroupId, LucideIcon> = {
	view: LayoutGrid,
	session: MessagesSquare,
	model: Sparkles,
	role: UserRound,
	node: Workflow,
	settings: Settings2,
};

const NODE_TYPE_LABEL: Record<OpsNodeType, string> = {
	scope: "范围", asset: "资产", intent: "切入点", step: "步骤", finding: "发现",
	report: "报告", group: "分组", analysis: "分析", leader: "领域指挥", agent: "代理节点",
};

const NODE_TYPE_ICON: Record<OpsNodeType, LucideIcon> = {
	scope: ShieldCheck, asset: Server, intent: Zap, step: Workflow, finding: Eye,
	report: FileText, group: FolderTree, analysis: Brain, leader: Sparkles, agent: Sparkles,
};

const MAX_RECENT_SESSIONS = 30;
const MAX_QUICK_NODES = 25;

function normalizeText(value: string): string {
	return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function scoreToken(token: string, haystack: string): number {
	if (!token) return 0;
	const directIndex = haystack.indexOf(token);
	if (directIndex >= 0) return 1000 - Math.min(directIndex, 200) + (directIndex === 0 ? 120 : 0);
	let cursor = 0;
	let streak = 0;
	let score = 0;
	let firstHit = -1;
	for (let i = 0; i < token.length; i += 1) {
		const hit = haystack.indexOf(token[i], cursor);
		if (hit < 0) return 0;
		if (firstHit < 0) firstHit = hit;
		if (hit === cursor && i > 0) {
			streak += 1;
			score += 20 + streak * 5;
		} else {
			streak = 0;
			score += 8;
		}
		cursor = hit + 1;
	}
	score += Math.max(0, 48 - firstHit);
	return Math.max(1, Math.floor(score / 2));
}

export function scoreCommand(query: string, command: CommandItem): number {
	const tokens = normalizeText(query).split(" ").filter(Boolean);
	if (tokens.length === 0) return 1;
	const title = normalizeText(command.title);
	const desc = normalizeText(command.desc ?? "");
	const keywords = normalizeText(command.keywords ?? "");
	const group = normalizeText(GROUP_LABEL[command.group]);
	const full = `${title} ${desc} ${keywords} ${group}`;
	let total = 0;
	for (const token of tokens) {
		const fullScore = scoreToken(token, full);
		if (fullScore <= 0) return 0;
		total += Math.max(fullScore, scoreToken(token, title) * 3, scoreToken(token, keywords) * 2, scoreToken(token, desc));
	}
	return total;
}

function formatContextWindow(value: number): string {
	if (!Number.isFinite(value) || value <= 0) return "";
	if (value >= 1_000_000) {
		const millions = value / 1_000_000;
		return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
	}
	if (value >= 1000) return `${Math.round(value / 1000)}k`;
	return `${value}`;
}

function formatRelativeTime(timestamp: number): string {
	if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
	const diff = Date.now() - timestamp;
	if (diff >= 0 && diff < 60_000) return "刚刚";
	if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
	if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
	const date = new Date(timestamp);
	return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export interface CommandCatalogDeps {
	hasQuery: boolean;
	workspaceMode: WorkspaceMode;
	theme: "dark" | "light";
	previewOpen: boolean;
	sessions: Session[];
	activeSessionId: string | null;
	models: ModelInfo[];
	roleProfiles: RoleProfileDef[];
	currentRoleProfile: string | null;
	opsGraph: OpsGraphSnapshot | null;
	setWorkspaceMode: (m: WorkspaceMode) => void;
	setTheme: (t: "dark" | "light") => void;
	togglePreview: () => void;
	togglePanel: (p: "workflows" | "activity") => void;
	selectSession: (id: string) => void;
	openNodeWindow: (id: string) => void;
	openSettings: (tab?: SettingsTab) => void;
	openGuide: () => void;
	showToast: (msg: string) => void;
	onNewSession: () => void;
	onCompactSession: () => void;
	onExportSession: () => void;
	onSelectModel: (provider: string, modelId: string) => void;
	onSelectRoleProfile: (profileId: string) => void;
}

export function buildCommandCatalog(d: CommandCatalogDeps): CommandItem[] {
	const list: CommandItem[] = [
		{ id: "view:mode-chat", group: "view", title: "切换到对话模式", icon: MessageSquare, desc: "仅保留对话主列，专注问答与工具时间轴", keywords: "chat mode view conversation 对话 模式 视图 专注 主列 切换", kbd: ["Ctrl", "1"], meta: d.workspaceMode === "chat" ? "当前" : undefined, run: () => d.setWorkspaceMode("chat") },
		{ id: "view:mode-split", group: "view", title: "切换到分屏模式", icon: Columns2, desc: "对话与作战图谱左右并排，边聊边看画布", keywords: "split mode view 分屏 模式 视图 并排 画布 切换", kbd: ["Ctrl", "2"], meta: d.workspaceMode === "split" ? "当前" : undefined, run: () => d.setWorkspaceMode("split") },
		{ id: "view:mode-canvas", group: "view", title: "切换到满屏画布", icon: PanelsTopLeft, desc: "全屏展示作战图谱与节点悬浮窗口", keywords: "canvas mode view fullscreen 满屏 画布 图谱 模式 视图 切换", kbd: ["Ctrl", "3"], meta: d.workspaceMode === "canvas" ? "当前" : undefined, run: () => d.setWorkspaceMode("canvas") },
		{ id: "view:mode-browser", group: "view", title: "切换到人机共用浏览器", icon: Globe, desc: "全屏呈现 FoxProfile 共享视口，支持人工接管与多标签", keywords: "browser mode view foxprofile shared live 浏览器 模式 视图 人机 共用 接管 标签 切换", kbd: ["Ctrl", "4"], meta: d.workspaceMode === "browser" ? "当前" : undefined, run: () => d.setWorkspaceMode("browser") },
		{ id: "view:theme", group: "view", title: d.theme === "dark" ? "切换为浅色主题" : "切换为暗色主题", icon: d.theme === "dark" ? Sun : Moon, desc: d.theme === "dark" ? "当前为暗色主题，立即切换为明亮界面" : "当前为浅色主题，立即切换为暗色界面", keywords: "theme appearance dark light 主题 外观 暗色 浅色 夜间 日间 配色 切换", meta: d.theme === "dark" ? "当前：暗色" : "当前：浅色", run: () => d.setTheme(d.theme === "dark" ? "light" : "dark") },
		{ id: "view:preview-drawer", group: "view", title: d.previewOpen ? "收起终端与预览抽屉" : "打开终端与预览抽屉", icon: PanelBottom, desc: d.previewOpen ? "隐藏浏览器、终端与编辑器预览面板" : "展开浏览器、终端与编辑器预览面板", keywords: "preview drawer browser terminal editor 预览 终端 抽屉 浏览器 编辑器 面板 打开 收起", run: d.togglePreview },
		{ id: "view:panel-workflows", group: "view", title: "打开/收起子代理与后台任务面板", icon: Workflow, desc: "查看子代理运行、后台任务与延迟回调", keywords: "subagent panel background task 子代理 面板 后台 任务", run: () => d.togglePanel("workflows") },
		{ id: "view:panel-activity", group: "view", title: "打开/收起活动日志面板", icon: Activity, desc: "查看工具调用审计轨迹与最近活动", keywords: "activity audit log panel 活动 审计 日志 轨迹 面板", run: () => d.togglePanel("activity") },
		{ id: "session:new", group: "session", title: "新建会话", icon: Plus, desc: "创建新会话并装配工作区、角色与模型", keywords: "new session create 新建 创建 会话 开工 chat", run: d.onNewSession },
		{ id: "session:compact", group: "session", title: "压缩当前会话上下文", icon: Minimize2, desc: "执行上下文压缩，释放当前会话的窗口空间", keywords: "compact context 压缩 上下文 摘要 清理 token 当前 会话", run: d.onCompactSession },
		{ id: "session:export", group: "session", title: "导出对话日志（MD / PDF / JSON / JSONL）", icon: Download, desc: "导出完整主会话与子代理对话日志，方便提交比赛材料", keywords: "export markdown md pdf html json jsonl 导出 保存 下载 会话 报告 日志 比赛 材料", run: d.onExportSession },
	];

	const sortedSessions = [...d.sessions].sort((a, b) => b.updated_at - a.updated_at);
	for (const session of d.hasQuery ? sortedSessions : sortedSessions.slice(0, MAX_RECENT_SESSIONS)) {
		const title = session.title?.trim() || "未命名会话";
		const descParts = [[session.provider, session.model].filter(Boolean).join(" · "), session.role_profile ? `角色 ${session.role_profile}` : ""].filter(Boolean);
		list.push({
			id: `session:${session.id}`,
			group: "session",
			title,
			icon: MessageSquare,
			desc: descParts.length > 0 ? descParts.join(" · ") : "工作区历史会话",
			keywords: `${session.id} ${title} ${session.provider ?? ""} ${session.model ?? ""} ${session.role_profile ?? ""} session 会话 历史 切换`,
			meta: session.id === d.activeSessionId ? "当前" : formatRelativeTime(session.updated_at),
			run: () => { d.selectSession(session.id); d.showToast(`已切换会话：${title}`); },
		});
	}

	const authModels = d.models.filter((m) => m.hasAuth).slice().sort((a, b) => a.provider.localeCompare(b.provider) || (a.name || a.id).localeCompare(b.name || b.id));
	for (const model of authModels) {
		const displayName = model.name?.trim() || model.id;
		const metaParts = [formatContextWindow(model.contextWindow), model.reasoning ? "推理" : ""].filter(Boolean);
		list.push({
			id: `model:${model.provider}:${model.id}`,
			group: "model",
			title: displayName,
			icon: Sparkles,
			desc: `${model.provider} · ${model.id}`,
			keywords: `${model.provider} ${model.id} ${displayName} model 模型 切换 供应商 推理`,
			meta: metaParts.join(" · "),
			run: () => { d.onSelectModel(model.provider, model.id); d.showToast(`已切换模型：${displayName}`); },
		});
	}

	for (const profile of d.roleProfiles) {
		const displayName = profile.name?.trim() || profile.id;
		list.push({
			id: `role:${profile.id}`,
			group: "role",
			title: displayName,
			icon: UserRound,
			desc: profile.description?.trim() || `${profile.shortLabel || "专精"}角色预设`,
			keywords: `${profile.id} ${displayName} ${profile.shortLabel ?? ""} role profile 角色 专精 切换 预设`,
			meta: d.currentRoleProfile === profile.id ? "当前" : profile.shortLabel || "",
			run: () => { d.onSelectRoleProfile(profile.id); d.showToast(`已切换专精角色：${displayName}`); },
		});
	}

	const allNodes = d.opsGraph?.nodes ?? [];
	for (const node of d.hasQuery ? allNodes : allNodes.slice(0, MAX_QUICK_NODES)) {
		const typeLabel = NODE_TYPE_LABEL[node.node_type] || node.node_type;
		const summary = node.summary?.trim() || "";
		const title = node.label?.trim() || summary || `${typeLabel}节点`;
		list.push({
			id: `node:${node.id}`,
			group: "node",
			title,
			icon: NODE_TYPE_ICON[node.node_type] || FolderTree,
			desc: summary && summary !== title ? summary : node.subtype ? `${typeLabel} · ${node.subtype}` : `${typeLabel}画布节点`,
			keywords: `${node.id} ${node.label ?? ""} ${node.subtype ?? ""} ${summary} ${node.node_type} ${typeLabel} ${node.status ?? ""} node 节点 画布 直达 打开`,
			meta: typeLabel,
			run: () => {
				if (d.workspaceMode === "chat") d.setWorkspaceMode("split");
				d.openNodeWindow(node.id);
				d.showToast(`已打开节点：${title}`);
			},
		});
	}

	const settingsEntries: Array<[string, string, LucideIcon, string, string, () => void]> = [
		["settings:providers", "模型与供应商配置", Plug, "配置 API 密钥、供应商接入与可用模型列表", "model provider api key 模型 供应商 配置 密钥 接入 llm 设置", () => d.openSettings("providers")],
		["settings:workspace", "工作区与执行后端", FolderKanban, "工作区目录、宿主机 / WSL2 / Docker 执行后端", "workspace execution backend wsl docker 工作区 执行 后端 容器 宿主机 环境 设置", () => d.openSettings("workspace")],
		["settings:assistants", "能力包与角色预设", Boxes, "专精角色、能力包、技能路由与模型分层", "assistants toolpacks role preset bundle 能力包 角色 预设 技能 助手 设置", () => d.openSettings("assistants")],
		["settings:mcp", "MCP 服务", Server, "配置与连接 MCP 服务器，管理工具白名单", "mcp server stdio http 服务 工具 配置 设置", () => d.openSettings("mcp")],
		["settings:kb", "知识库与技能", BookOpen, "挂载本地知识库并管理索引来源", "kb knowledge base skill 知识库 技能 文档 索引 挂载 设置", () => d.openSettings("kb")],
		["settings:security", "安全与审批策略", ShieldCheck, "审批模式、沙箱脱敏与执行安全护栏", "security approval sandbox 安全 审批 策略 沙箱 脱敏 护栏 设置", () => d.openSettings("security")],
		["settings:general", "外观与通用设置", Settings2, "界面主题、布局偏好、快捷键与版本信息", "general appearance theme layout 外观 通用 主题 布局 界面 偏好 快捷键 设置", () => d.openSettings("general")],
		["settings:browser", "内置浏览器配置", Globe, "配置内置 Chromium 浏览器、会话隔离与启动参数", "browser chromium playwright 内置 浏览器 配置 会话 设置", () => d.openSettings("browser")],
		["settings:guide", "打开上手指南", CircleQuestionMark, "查看 SecDeck 四步上手流程、核心概念与快捷键", "guide help onboarding 上手 指南 帮助 新手 教程 概念", d.openGuide],
	];
	for (const [id, title, icon, desc, keywords, run] of settingsEntries) {
		list.push({ id, group: "settings", title, icon, desc, keywords, run });
	}
	return list;
}
