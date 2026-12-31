import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";
import {
	Activity,
	BookOpen,
	Boxes,
	Brain,
	CircleQuestionMark,
	Columns2,
	CornerDownLeft,
	Download,
	Eye,
	FileText,
	FolderKanban,
	FolderTree,
	Globe,
	LayoutGrid,
	MessageSquare,
	MessagesSquare,
	Minimize2,
	Moon,
	PanelBottom,
	PanelsTopLeft,
	Plug,
	Plus,
	Search,
	Server,
	Settings2,
	ShieldCheck,
	Sparkles,
	Sun,
	UserRound,
	Workflow,
	X,
	Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { OpsNodeType } from "../../types";

export interface CommandPaletteProps {
	onNewSession: () => void;
	onCompactSession: () => void;
	onSelectModel: (provider: string, modelId: string) => void;
	onSelectRoleProfile: (profileId: string) => void;
	onExportSession: () => void;
}

type CommandGroupId = "view" | "session" | "model" | "role" | "node" | "settings";

interface CommandItem {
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

interface GroupedCommand {
	id: CommandGroupId;
	label: string;
	items: Array<{ command: CommandItem; index: number }>;
}

const GROUP_ORDER: CommandGroupId[] = ["view", "session", "model", "role", "node", "settings"];

const GROUP_LABEL: Record<CommandGroupId, string> = {
	view: "视图与界面",
	session: "会话操作",
	model: "模型切换",
	role: "专精角色切换",
	node: "画布节点直达",
	settings: "设置直达",
};

const NODE_TYPE_LABEL: Record<OpsNodeType, string> = {
	scope: "范围",
	asset: "资产",
	intent: "切入点",
	step: "步骤",
	finding: "发现",
	report: "报告",
	group: "分组",
	analysis: "分析",
	leader: "领域指挥",
};

const GROUP_ICON: Record<CommandGroupId, LucideIcon> = {
	view: LayoutGrid,
	session: MessagesSquare,
	model: Sparkles,
	role: UserRound,
	node: Workflow,
	settings: Settings2,
};

const NODE_TYPE_ICON: Record<OpsNodeType, LucideIcon> = {
	scope: ShieldCheck,
	asset: Server,
	intent: Zap,
	step: Workflow,
	finding: Eye,
	report: FileText,
	group: FolderTree,
	analysis: Brain,
	leader: Sparkles,
};

const MAX_RECENT_SESSIONS = 30;
const MAX_QUICK_NODES = 25;

function normalizeText(value: string): string {
	return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * 对单个关键词打分：优先连续子串命中，其次按顺序的子序列模糊命中
 * （用于英文缩写与不相邻的中文关键词，例如“暗色主题”匹配“暗色 浅色 主题”）。
 */
function scoreToken(token: string, haystack: string): number {
	if (!token) return 0;
	const directIndex = haystack.indexOf(token);
	if (directIndex >= 0) {
		return 1000 - Math.min(directIndex, 200) + (directIndex === 0 ? 120 : 0);
	}
	let cursor = 0;
	let streak = 0;
	let score = 0;
	let firstHit = -1;
	for (let i = 0; i < token.length; i += 1) {
		const ch = token[i];
		const hit = haystack.indexOf(ch, cursor);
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

function scoreCommand(query: string, command: CommandItem): number {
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
		total += Math.max(
			fullScore,
			scoreToken(token, title) * 3,
			scoreToken(token, keywords) * 2,
			scoreToken(token, desc),
		);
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
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${month}-${day}`;
}

export function CommandPalette(props: CommandPaletteProps): React.ReactElement | null {
	const { onNewSession, onCompactSession, onSelectModel, onSelectRoleProfile, onExportSession } = props;

	const commandPaletteOpen = useWorkbenchStore((s) => s.commandPaletteOpen);
	const setCommandPaletteOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen);
	const workspaceMode = useWorkbenchStore((s) => s.workspaceMode);
	const setWorkspaceMode = useWorkbenchStore((s) => s.setWorkspaceMode);
	const theme = useWorkbenchStore((s) => s.theme);
	const setTheme = useWorkbenchStore((s) => s.setTheme);
	const ledgerDrawerOpen = useWorkbenchStore((s) => s.ledgerDrawerOpen);
	const setLedgerDrawerOpen = useWorkbenchStore((s) => s.setLedgerDrawerOpen);
	const previewOpen = useWorkbenchStore((s) => s.previewOpen);
	const togglePreview = useWorkbenchStore((s) => s.togglePreview);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const selectSession = useWorkbenchStore((s) => s.selectSession);
	const models = useWorkbenchStore((s) => s.models);
	const roleProfiles = useWorkbenchStore((s) => s.roleProfiles);
	const currentRoleProfile = useWorkbenchStore((s) => s.currentRoleProfile);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const openNodeWindow = useWorkbenchStore((s) => s.openNodeWindow);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const previousFocusRef = useRef<HTMLElement | null>(null);

	const trimmedQuery = query.trim();
	const hasQuery = trimmedQuery.length > 0;

	const allCommands = useMemo<CommandItem[]>(() => {
		const list: CommandItem[] = [];

		// ── 视图与界面 ────────────────────────────────────────────────────────
		list.push(
			{
				id: "view:mode-chat",
				group: "view",
				title: "切换到对话模式",
				icon: MessageSquare,
				desc: "仅保留对话主列，专注问答与工具时间轴",
				keywords: "chat mode view conversation 对话 模式 视图 专注 主列 切换",
				kbd: ["Ctrl", "1"],
				meta: workspaceMode === "chat" ? "当前" : undefined,
				run: () => setWorkspaceMode("chat"),
			},
			{
				id: "view:mode-split",
				group: "view",
				title: "切换到分屏模式",
				icon: Columns2,
				desc: "对话与作战图谱左右并排，边聊边看画布",
				keywords: "split mode view 分屏 模式 视图 并排 画布 切换",
				kbd: ["Ctrl", "2"],
				meta: workspaceMode === "split" ? "当前" : undefined,
				run: () => setWorkspaceMode("split"),
			},
			{
				id: "view:mode-canvas",
				group: "view",
				title: "切换到满屏画布",
				icon: PanelsTopLeft,
				desc: "全屏展示作战图谱与节点悬浮窗口",
				keywords: "canvas mode view fullscreen 满屏 画布 图谱 模式 视图 切换",
				kbd: ["Ctrl", "3"],
				meta: workspaceMode === "canvas" ? "当前" : undefined,
				run: () => setWorkspaceMode("canvas"),
			},
			{
				id: "view:theme",
				group: "view",
				title: theme === "dark" ? "切换为浅色主题" : "切换为暗色主题",
				icon: theme === "dark" ? Sun : Moon,
				desc: theme === "dark" ? "当前为暗色主题，立即切换为明亮界面" : "当前为浅色主题，立即切换为暗色界面",
				keywords: "theme appearance dark light 主题 外观 暗色 浅色 夜间 日间 配色 切换",
				meta: theme === "dark" ? "当前：暗色" : "当前：浅色",
				run: () => setTheme(theme === "dark" ? "light" : "dark"),
			},
			{
				id: "view:preview-drawer",
				group: "view",
				title: previewOpen ? "收起终端与预览抽屉" : "打开终端与预览抽屉",
				icon: PanelBottom,
				desc: previewOpen ? "隐藏浏览器、终端与编辑器预览面板" : "展开浏览器、终端与编辑器预览面板",
				keywords: "preview drawer browser terminal editor 预览 终端 抽屉 浏览器 编辑器 面板 打开 收起",
				run: togglePreview,
			},
			{
				id: "view:ledger-drawer",
				group: "view",
				title: ledgerDrawerOpen ? "收起全局能力账本与前沿抽屉" : "打开全局能力账本与前沿抽屉",
				icon: BookOpen,
				desc: ledgerDrawerOpen ? "关闭能力凭据与覆盖前沿视图" : "查看能力凭据、覆盖前沿与未测攻击面",
				keywords: "ledger capability frontier 能力 账本 前沿 覆盖 抽屉 凭据 打开 收起",
				run: () => setLedgerDrawerOpen(!ledgerDrawerOpen),
			},
			{
				id: "view:panel-workflows",
				group: "view",
				title: "打开/收起工作流面板",
				icon: Workflow,
				desc: "查看后台工作流、子代理与延迟任务",
				keywords: "workflow panel subagent 工作流 面板 后台 任务 子代理",
				run: () => togglePanel("workflows"),
			},
			{
				id: "view:panel-activity",
				group: "view",
				title: "打开/收起活动日志面板",
				icon: Activity,
				desc: "查看工具调用审计轨迹与最近活动",
				keywords: "activity audit log panel 活动 审计 日志 轨迹 面板",
				run: () => togglePanel("activity"),
			},
		);

		// ── 会话操作 ──────────────────────────────────────────────────────────
		list.push(
			{
				id: "session:new",
				group: "session",
				title: "新建会话",
				icon: Plus,
				desc: "创建新会话并装配工作区、角色与模型",
				keywords: "new session create 新建 创建 会话 开工 chat",
				run: onNewSession,
			},
			{
				id: "session:compact",
				group: "session",
				title: "压缩当前会话上下文",
				icon: Minimize2,
				desc: "执行上下文压缩，释放当前会话的窗口空间",
				keywords: "compact context 压缩 上下文 摘要 清理 token 当前 会话",
				run: onCompactSession,
			},
			{
				id: "session:export",
				group: "session",
				title: "导出对话日志（MD / PDF / JSON / JSONL）",
				icon: Download,
				desc: "导出完整主会话与子代理对话日志，方便提交比赛材料",
				keywords: "export markdown md pdf html json jsonl 导出 保存 下载 会话 报告 日志 比赛 材料",
				run: onExportSession,
			},
		);
		const sortedSessions = [...sessions].sort((a, b) => b.updated_at - a.updated_at);
		const sessionPool = hasQuery ? sortedSessions : sortedSessions.slice(0, MAX_RECENT_SESSIONS);
		for (const session of sessionPool) {
			const title = session.title?.trim() || "未命名会话";
			const isActive = session.id === activeSessionId;
			const descParts: string[] = [];
			const modelLabel = [session.provider, session.model].filter(Boolean).join(" · ");
			if (modelLabel) descParts.push(modelLabel);
			if (session.role_profile) descParts.push(`角色 ${session.role_profile}`);
			list.push({
				id: `session:${session.id}`,
				group: "session",
				title,
				icon: MessageSquare,
				desc: descParts.length > 0 ? descParts.join(" · ") : "工作区历史会话",
				keywords: `${session.id} ${title} ${session.provider ?? ""} ${session.model ?? ""} ${session.role_profile ?? ""} session 会话 历史 切换`,
				meta: isActive ? "当前" : formatRelativeTime(session.updated_at),
				run: () => {
					selectSession(session.id);
					showToast(`已切换会话：${title}`);
				},
			});
		}

		// ── 模型切换 ──────────────────────────────────────────────────────────
		const authModels = models
			.filter((model) => model.hasAuth)
			.slice()
			.sort(
				(a, b) =>
					a.provider.localeCompare(b.provider) ||
					(a.name || a.id).localeCompare(b.name || b.id),
			);
		for (const model of authModels) {
			const displayName = model.name?.trim() || model.id;
			const contextLabel = formatContextWindow(model.contextWindow);
			const metaParts: string[] = [];
			if (contextLabel) metaParts.push(contextLabel);
			if (model.reasoning) metaParts.push("推理");
			list.push({
				id: `model:${model.provider}:${model.id}`,
				group: "model",
				title: displayName,
				icon: Sparkles,
				desc: `${model.provider} · ${model.id}`,
				keywords: `${model.provider} ${model.id} ${displayName} model 模型 切换 供应商 推理`,
				meta: metaParts.join(" · "),
				run: () => {
					onSelectModel(model.provider, model.id);
					showToast(`已切换模型：${displayName}`);
				},
			});
		}

		// ── 专精角色切换 ──────────────────────────────────────────────────────
		for (const profile of roleProfiles) {
			const displayName = profile.name?.trim() || profile.id;
			list.push({
				id: `role:${profile.id}`,
				group: "role",
				title: displayName,
				icon: UserRound,
				desc: profile.description?.trim() || `${profile.shortLabel || "专精"}角色预设`,
				keywords: `${profile.id} ${displayName} ${profile.shortLabel ?? ""} role profile 角色 专精 切换 预设`,
				meta: currentRoleProfile === profile.id ? "当前" : profile.shortLabel || "",
				run: () => {
					onSelectRoleProfile(profile.id);
					showToast(`已切换专精角色：${displayName}`);
				},
			});
		}

		// ── 画布节点直达 ──────────────────────────────────────────────────────
		const allNodes = opsGraph?.nodes ?? [];
		const nodePool = hasQuery ? allNodes : allNodes.slice(0, MAX_QUICK_NODES);
		for (const node of nodePool) {
			const typeLabel = NODE_TYPE_LABEL[node.node_type] || node.node_type;
			const summary = node.summary?.trim() || "";
			const title = node.label?.trim() || summary || `${typeLabel}节点`;
			const desc =
				summary && summary !== title
					? summary
					: node.subtype
						? `${typeLabel} · ${node.subtype}`
						: `${typeLabel}画布节点`;
			list.push({
				id: `node:${node.id}`,
				group: "node",
				title,
				icon: NODE_TYPE_ICON[node.node_type] || FolderTree,
				desc,
				keywords: `${node.id} ${node.label ?? ""} ${node.subtype ?? ""} ${summary} ${node.node_type} ${typeLabel} ${node.status ?? ""} node 节点 画布 直达 打开`,
				meta: typeLabel,
				run: () => {
					if (workspaceMode === "chat") setWorkspaceMode("split");
					openNodeWindow(node.id);
					showToast(`已打开节点：${title}`);
				},
			});
		}

		// ── 设置直达 ──────────────────────────────────────────────────────────
		list.push(
			{
				id: "settings:providers",
				group: "settings",
				title: "模型与供应商配置",
				icon: Plug,
				desc: "配置 API 密钥、供应商接入与可用模型列表",
				keywords: "model provider api key 模型 供应商 配置 密钥 接入 llm 设置",
				run: () => openSettings("providers"),
			},
			{
				id: "settings:workspace",
				group: "settings",
				title: "工作区与执行后端",
				icon: FolderKanban,
				desc: "工作区目录、宿主机 / WSL2 / Docker 执行后端",
				keywords: "workspace execution backend wsl docker 工作区 执行 后端 容器 宿主机 环境 设置",
				run: () => openSettings("workspace"),
			},
			{
				id: "settings:assistants",
				group: "settings",
				title: "能力包与角色预设",
				icon: Boxes,
				desc: "专精角色、能力包、技能路由与模型分层",
				keywords: "assistants toolpacks role preset bundle 能力包 角色 预设 技能 助手 设置",
				run: () => openSettings("assistants"),
			},
			{
				id: "settings:mcp",
				group: "settings",
				title: "MCP 服务",
				icon: Server,
				desc: "配置与连接 MCP 服务器，管理工具白名单",
				keywords: "mcp server stdio http 服务 工具 配置 设置",
				run: () => openSettings("mcp"),
			},
			{
				id: "settings:kb",
				group: "settings",
				title: "知识库与技能",
				icon: BookOpen,
				desc: "挂载本地知识库并管理索引来源",
				keywords: "kb knowledge base skill 知识库 技能 文档 索引 挂载 设置",
				run: () => openSettings("kb"),
			},
			{
				id: "settings:security",
				group: "settings",
				title: "安全与审批策略",
				icon: ShieldCheck,
				desc: "审批模式、沙箱脱敏与执行安全护栏",
				keywords: "security approval sandbox 安全 审批 策略 沙箱 脱敏 护栏 设置",
				run: () => openSettings("security"),
			},
			{
				id: "settings:general",
				group: "settings",
				title: "外观与通用设置",
				icon: Settings2,
				desc: "界面主题、布局偏好、快捷键与版本信息",
				keywords: "general appearance theme layout 外观 通用 主题 布局 界面 偏好 快捷键 设置",
				run: () => openSettings("general"),
			},
			{
				id: "settings:browser",
				group: "settings",
				title: "内置浏览器配置",
				icon: Globe,
				desc: "配置内置 Chromium 浏览器、会话隔离与启动参数",
				keywords: "browser chromium playwright 内置 浏览器 配置 会话 设置",
				run: () => openSettings("browser"),
			},
			{
				id: "settings:guide",
				group: "settings",
				title: "打开上手指南",
				icon: CircleQuestionMark,
				desc: "查看 SecDeck 四步上手流程、核心概念与快捷键",
				keywords: "guide help onboarding 上手 指南 帮助 新手 教程 概念",
				run: openGuide,
			},
		);

		return list;
	}, [
		workspaceMode,
		setWorkspaceMode,
		theme,
		setTheme,
		previewOpen,
		togglePreview,
		ledgerDrawerOpen,
		setLedgerDrawerOpen,
		togglePanel,
		hasQuery,
		sessions,
		activeSessionId,
		selectSession,
		models,
		roleProfiles,
		currentRoleProfile,
		opsGraph,
		openNodeWindow,
		openSettings,
		openGuide,
		showToast,
		onNewSession,
		onCompactSession,
		onExportSession,
		onSelectModel,
		onSelectRoleProfile,
	]);

	const filteredCommands = useMemo(() => {
		if (!trimmedQuery) return allCommands;
		const scored: Array<{ command: CommandItem; score: number }> = [];
		for (const command of allCommands) {
			const score = scoreCommand(trimmedQuery, command);
			if (score > 0) scored.push({ command, score });
		}
		scored.sort((a, b) => b.score - a.score);
		return scored.map((entry) => entry.command);
	}, [allCommands, trimmedQuery]);

	const groupedCommands = useMemo<GroupedCommand[]>(() => {
		let cursor = 0;
		const groups: GroupedCommand[] = [];
		for (const groupId of GROUP_ORDER) {
			const items = filteredCommands
				.filter((command) => command.group === groupId)
				.map((command) => ({ command, index: cursor++ }));
			if (items.length > 0) {
				groups.push({ id: groupId, label: GROUP_LABEL[groupId], items });
			}
		}
		return groups;
	}, [filteredCommands]);

	const flatCommands = useMemo(
		() => groupedCommands.flatMap((group) => group.items.map((entry) => entry.command)),
		[groupedCommands],
	);

	const closePalette = useCallback(() => {
		setCommandPaletteOpen(false);
		setQuery("");
		setActiveIndex(0);
		const previous = previousFocusRef.current;
		previousFocusRef.current = null;
		if (previous && typeof previous.focus === "function" && previous.isConnected) {
			previous.focus();
		}
	}, [setCommandPaletteOpen]);

	const executeCommand = useCallback(
		(command: CommandItem) => {
			command.run();
			closePalette();
		},
		[closePalette],
	);

	// 打开时重置检索、记录来源焦点并自动聚焦输入框
	useEffect(() => {
		if (!commandPaletteOpen) return;
		previousFocusRef.current =
			document.activeElement instanceof HTMLElement ? document.activeElement : null;
		setQuery("");
		setActiveIndex(0);
		inputRef.current?.focus();
	}, [commandPaletteOpen]);

	// 通过全局快捷键直接关闭时也恢复来源焦点（closePalette 已处理的面板关闭会清空 ref）。
	useEffect(() => {
		if (commandPaletteOpen) return;
		const previous = previousFocusRef.current;
		if (!previous) return;
		previousFocusRef.current = null;
		if (previous.isConnected && typeof previous.focus === "function") {
			previous.focus();
		}
	}, [commandPaletteOpen]);

	// 列表长度变化时保证高亮索引不越界
	useEffect(() => {
		if (flatCommands.length === 0) {
			if (activeIndex !== 0) setActiveIndex(0);
			return;
		}
		if (activeIndex >= flatCommands.length) {
			setActiveIndex(flatCommands.length - 1);
		}
	}, [activeIndex, flatCommands.length]);

	// 键盘移动高亮项时保持其滚动可见
	useEffect(() => {
		if (!commandPaletteOpen) return;
		const node = itemRefs.current[activeIndex];
		if (node && typeof node.scrollIntoView === "function") {
			node.scrollIntoView({ block: "nearest" });
		}
	}, [activeIndex, commandPaletteOpen, groupedCommands]);

	// 全局键盘导航：↑/↓ 循环、Enter 执行、Esc 关闭、Tab 保持在搜索框内
	useEffect(() => {
		if (!commandPaletteOpen) return;
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.isComposing || event.keyCode === 229) return;
			if (event.key === "Escape") {
				event.preventDefault();
				closePalette();
				return;
			}
			if (event.key === "Tab") {
				event.preventDefault();
				return;
			}
			if (flatCommands.length === 0) {
				if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter") {
					event.preventDefault();
				}
				return;
			}
			if (event.key === "ArrowDown") {
				event.preventDefault();
				setActiveIndex((prev) => (prev + 1) % flatCommands.length);
			} else if (event.key === "ArrowUp") {
				event.preventDefault();
				setActiveIndex((prev) => (prev - 1 + flatCommands.length) % flatCommands.length);
			} else if (event.key === "Enter") {
				event.preventDefault();
				const command = flatCommands[activeIndex];
				if (command) executeCommand(command);
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [commandPaletteOpen, flatCommands, activeIndex, closePalette, executeCommand]);

	if (!commandPaletteOpen) return null;

	return (
		<div
			className="cmdk-backdrop"
			onClick={(event) => {
				if (event.target === event.currentTarget) closePalette();
			}}
		>
			<div className="cmdk-modal" role="dialog" aria-modal="true" aria-label="命令面板">
				<div className="cmdk-input-wrap">
					<span className="cmdk-input-icon" aria-hidden="true">
						<Search size={17} strokeWidth={1.65} />
					</span>
					<input
						ref={inputRef}
						className="cmdk-input"
						type="text"
						value={query}
						onChange={(event) => {
							setQuery(event.target.value);
							setActiveIndex(0);
						}}
						placeholder="搜索命令、会话、模型、角色、节点或设置…"
						role="combobox"
						aria-expanded="true"
						aria-controls="cmdk-list"
						aria-autocomplete="list"
						aria-activedescendant={flatCommands.length > 0 ? `cmdk-item-${activeIndex}` : undefined}
						aria-label="搜索命令"
						autoComplete="off"
						spellCheck={false}
					/>
					{query.length > 0 && (
						<button
							type="button"
							className="cmdk-clear-btn"
							aria-label="清空搜索"
							title="清空搜索"
							onMouseDown={(event) => event.preventDefault()}
							onClick={() => {
								setQuery("");
								setActiveIndex(0);
								inputRef.current?.focus();
							}}
							style={{
								display: "inline-flex",
								alignItems: "center",
								justifyContent: "center",
								width: "22px",
								height: "22px",
								padding: 0,
								flexShrink: 0,
								border: "1px solid var(--border)",
								borderRadius: "var(--radius-xs)",
								background: "var(--overlay-1)",
								color: "var(--text-muted)",
								cursor: "pointer",
							}}
						>
							<X size={12} strokeWidth={1.65} />
						</button>
					)}
					<span className="cmdk-kbd-group" aria-hidden="true">
						<span className="cmdk-kbd">Esc</span>
					</span>
				</div>

				<div className="cmdk-list" id="cmdk-list" role="listbox" aria-label="命令列表">
					{groupedCommands.length === 0 ? (
						<div className="cmdk-empty">
							<span
								aria-hidden="true"
								style={{
									display: "inline-flex",
									alignItems: "center",
									justifyContent: "center",
									width: "38px",
									height: "38px",
									marginBottom: "10px",
									borderRadius: "var(--radius-md)",
									background: "var(--overlay-2)",
									color: "var(--text-muted)",
								}}
							>
								<Search size={17} strokeWidth={1.65} />
							</span>
							<div style={{ color: "var(--text)", fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
								没有找到匹配 “{trimmedQuery}” 的命令
							</div>
							<div>试试搜索“主题”“模型”“会话”或节点名称</div>
						</div>
					) : (
						groupedCommands.map((group) => {
							const GroupIcon = GROUP_ICON[group.id];
							return (
								<div className="cmdk-group" key={group.id} role="group" aria-label={group.label}>
									<div
										className="cmdk-group-label"
										style={{ display: "flex", alignItems: "center", gap: "6px" }}
									>
										<GroupIcon size={11} strokeWidth={1.65} aria-hidden="true" />
										<span>{group.label}</span>
									</div>
									{group.items.map(({ command, index }) => {
										const isActive = index === activeIndex;
										const ItemIcon = command.icon;
										return (
											<button
												key={command.id}
												id={`cmdk-item-${index}`}
												ref={(element) => {
													itemRefs.current[index] = element;
												}}
												type="button"
												role="option"
												aria-selected={isActive}
												className={`cmdk-item${isActive ? " active" : ""}`}
												onMouseMove={() => {
													if (activeIndex !== index) setActiveIndex(index);
												}}
												onMouseDown={(event) => {
													event.preventDefault();
												}}
												onClick={() => executeCommand(command)}
												tabIndex={-1}
											>
												<span className="cmdk-item-icon" aria-hidden="true">
													<ItemIcon size={13} strokeWidth={1.65} />
												</span>
												<span className="cmdk-item-body">
													<span className="cmdk-item-title">{command.title}</span>
													{command.desc && <span className="cmdk-item-desc">{command.desc}</span>}
												</span>
												{command.meta && <span className="cmdk-item-meta">{command.meta}</span>}
												{command.kbd && command.kbd.length > 0 && (
													<span className="cmdk-kbd-group" aria-hidden="true">
														{command.kbd.map((key) => (
															<span key={key} className="cmdk-kbd">
																{key}
															</span>
														))}
													</span>
												)}
											</button>
										);
									})}
								</div>
							);
						})
					)}
				</div>

				<div className="cmdk-footer">
					<span style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
						<span className="cmdk-kbd-group">
							<span className="cmdk-kbd">↑</span>
							<span className="cmdk-kbd">↓</span>
						</span>
						<span>导航</span>
						<span className="cmdk-kbd" style={{ display: "inline-flex", alignItems: "center", gap: "3px" }}>
							<CornerDownLeft size={10} strokeWidth={1.65} aria-hidden="true" />
							Enter
						</span>
						<span>执行</span>
						<span className="cmdk-kbd">Esc</span>
						<span>关闭</span>
					</span>
					<span>
						{flatCommands.length === 0
							? "无匹配结果"
							: trimmedQuery
								? `${flatCommands.length} 项匹配`
								: `${flatCommands.length} 项命令`}
					</span>
				</div>
			</div>
		</div>
	);
}
