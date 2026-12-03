import { renderMarkdownSafe } from "../../utils/markdownSafe";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent } from "react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { PromptImageAttachment, ThinkingLevel } from "../../types";
import { FloatingPanelHost } from "../panels/FloatingPanelHost";
import { BrowserCard } from "./BrowserCard";

interface ChatPageProps {
	onSendPrompt: (text: string, mode?: "steer" | "followUp", images?: PromptImageAttachment[]) => void;
	onAbort: () => void;
	onCompactSession: () => void;
	onNewSession: () => void;
	onSelectModel: (provider: string, modelId: string) => void;
	onSelectThinking: (level: ThinkingLevel) => void;
	onSelectRoleProfile: (profileId: string) => void;
}

interface SlashCommandItem {
	command: string;
	label: string;
	desc: string;
	action: () => void;
}

const DRAFT_STORAGE_PREFIX = "workbench.draft.";



function extractToolSummary(name: string, argsText?: string): { summary: string; filePath?: string; isSource?: boolean; isBrowser?: boolean } {
	let parsed: Record<string, unknown> = {};
	if (argsText) {
		try {
			const raw = JSON.parse(argsText);
			if (raw && typeof raw === "object") parsed = raw as Record<string, unknown>;
		} catch {
			/* fallback to raw string */
		}
	}
	const pathVal = typeof parsed.path === "string"
		? parsed.path
		: typeof parsed.filePath === "string"
			? parsed.filePath
			: typeof parsed.relPath === "string"
				? parsed.relPath
				: undefined;
	const cmdVal = typeof parsed.command === "string" ? parsed.command : undefined;
	const queryVal = typeof parsed.query === "string" ? parsed.query : typeof parsed.pattern === "string" ? parsed.pattern : undefined;
	const urlVal = typeof parsed.url === "string" ? parsed.url : undefined;

	const isSource = name === "source_read";
	const isWorkspaceFile = name === "read" || name === "write" || name === "edit";
	const isBrowser = name.startsWith("browser_");

	const snippet = pathVal || cmdVal || queryVal || urlVal || "";
	const clipped = snippet.length > 64 ? `${snippet.slice(0, 64)}...` : snippet;
	return {
		summary: clipped ? `${name} · ${clipped}` : name,
		filePath: (isSource || isWorkspaceFile) && pathVal ? pathVal : undefined,
		isSource,
		isBrowser,
	};
}

function formatCompactTokens(n: number | null | undefined): string {
	if (n == null || !Number.isFinite(n)) return "-";
	if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
	return String(n);
}

export function ChatPage({
	onSendPrompt,
	onAbort,
	onCompactSession,
	onNewSession,
	onSelectModel,
	onSelectThinking,
	onSelectRoleProfile,
}: ChatPageProps) {
	const [input, setInput] = useState("");
	const [images, setImages] = useState<PromptImageAttachment[]>([]);
	const [openBoxes, setOpenBoxes] = useState<Record<string, boolean>>({});
	const [todoExpanded, setTodoExpanded] = useState(false);
	const [showAdvancedComposer, setShowAdvancedComposer] = useState(false);
	const [checklistOpenOverride, setChecklistOpenOverride] = useState<boolean | null>(null);

	// Find bar state
	const [findOpen, setFindOpen] = useState(false);
	const [findQuery, setFindQuery] = useState("");
	const [findCursor, setFindCursor] = useState(0);

	// Popover selection index
	const [menuIndex, setMenuIndex] = useState(0);

	const listRef = useRef<HTMLDivElement | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const findInputRef = useRef<HTMLInputElement | null>(null);

	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const models = useWorkbenchStore((s) => s.models);
	const currentModel = useWorkbenchStore((s) => s.currentModel);
	const thinkingLevel = useWorkbenchStore((s) => s.thinkingLevel);
	const roleProfiles = useWorkbenchStore((s) => s.roleProfiles);
	const currentRoleProfile = useWorkbenchStore((s) => s.currentRoleProfile);
	const isStreaming = useWorkbenchStore((s) => s.isStreaming);
	const turns = useWorkbenchStore((s) => s.turns);
	const todos = useWorkbenchStore((s) => s.todos);
	const contextUsage = useWorkbenchStore((s) => s.contextUsage);
	const sessionStats = useWorkbenchStore((s) => s.sessionStats);
	const files = useWorkbenchStore((s) => s.files);
	const pendingApprovals = useWorkbenchStore((s) => s.pendingApprovals);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const subagentProgress = useWorkbenchStore((s) => s.subagentProgress);
	const previewOpen = useWorkbenchStore((s) => s.previewOpen);
	const previewTab = useWorkbenchStore((s) => s.previewTab);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const setSelectedFile = useWorkbenchStore((s) => s.setSelectedFile);
	const openOps = useWorkbenchStore((s) => s.openOps);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const openNewSessionModal = useWorkbenchStore((s) => s.openNewSessionModal);
	const openFolderPicker = useWorkbenchStore((s) => s.openFolderPicker);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const pendingComposerDraft = useWorkbenchStore((s) => s.pendingComposerDraft);
	const consumeComposerDraft = useWorkbenchStore((s) => s.consumeComposerDraft);
	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);
	const opsGraph = useWorkbenchStore((s) => s.opsGraph);
	const workspaceExecStatus = useWorkbenchStore((s) => s.workspaceExecStatus);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const workspace = workspaces.find((w) => w.id === activeWsId) || null;
	const session = sessions.find((s) => s.id === activeSessionId) || null;

	// Restore draft when switching session
	useEffect(() => {
		if (!activeSessionId) {
			setInput("");
			setImages([]);
			return;
		}
		try {
			const saved = window.localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`);
			setInput(saved || "");
		} catch {
			setInput("");
		}
		setImages([]);
	}, [activeSessionId]);

	// Persist draft cleanly
	useEffect(() => {
		if (!activeSessionId) return;
		try {
			if (input) {
				window.localStorage.setItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`, input);
			} else {
				window.localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`);
			}
		} catch {
			/* ignore storage quota errors */
		}
	}, [activeSessionId, input]);

	useEffect(() => {
		if (!pendingComposerDraft) return;
		const draft = consumeComposerDraft();
		if (draft) {
			setInput(draft);
			setTimeout(() => textareaRef.current?.focus(), 20);
		}
	}, [pendingComposerDraft, consumeComposerDraft]);

	// Scroll to bottom on new messages (unless actively stepping through search matches)
	useEffect(() => {
		if (listRef.current && !findOpen) {
			listRef.current.scrollTop = listRef.current.scrollHeight;
		}
	}, [turns, pendingApprovals, findOpen]);

	// Ctrl+F shortcut to open in-chat find bar
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
				e.preventDefault();
				setFindOpen(true);
				setTimeout(() => findInputRef.current?.focus(), 20);
			} else if (e.key === "Escape" && findOpen) {
				setFindOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [findOpen]);

	const matchedTurnIds = useMemo(() => {
		const q = findQuery.trim().toLowerCase();
		if (!q) return [] as string[];
		const hits: string[] = [];
		for (const turn of turns) {
			const haystack = [
				turn.text,
				turn.thinking || "",
				...(turn.tools || []).map((t) => `${t.name} ${t.argsText} ${t.resultText}`),
			]
				.join("\n")
				.toLowerCase();
			if (haystack.includes(q)) hits.push(turn.id);
		}
		return hits;
	}, [turns, findQuery]);

	useEffect(() => {
		if (matchedTurnIds.length === 0) {
			setFindCursor(0);
			return;
		}
		const idx = Math.min(findCursor, matchedTurnIds.length - 1);
		if (idx !== findCursor) setFindCursor(idx);
		const targetId = matchedTurnIds[idx];
		const el = document.getElementById(`turn-${targetId}`);
		el?.scrollIntoView({ block: "center", behavior: "smooth" });
	}, [matchedTurnIds, findCursor]);

	const slashCommands = useMemo<SlashCommandItem[]>(
		() => [
			{ command: "/compact", label: "/compact", desc: "压缩当前会话上下文窗口", action: onCompactSession },
			{ command: "/new", label: "/new", desc: "在当前工作区新建对话会话", action: onNewSession },
			{ command: "/toolpacks", label: "/toolpacks", desc: "打开模块化能力包中心 (Toolpacks)", action: () => togglePanel("toolpacks") },
			{ command: "/skills", label: "/skills", desc: "打开技能包 (Skills) 管理浮层", action: () => togglePanel("skills") },
			{ command: "/mcp", label: "/mcp", desc: "打开 MCP 服务运行时面板", action: () => togglePanel("mcp") },
			{ command: "/kb", label: "/kb", desc: "打开工作区知识库检索面板", action: () => togglePanel("kb") },
			{ command: "/ops", label: "/ops", desc: "打开独立作战图谱面板", action: () => openOps() },
			{ command: "/browser", label: "/browser", desc: "在预览窗格打开内置浏览器", action: () => openPreview("browser") },
			{ command: "/terminal", label: "/terminal", desc: "在预览窗格打开 PTY 终端", action: () => openPreview("terminal") },
			{
				command: "/review",
				label: "/review",
				desc: "拉起独立只读 verifier 逐条复核当前发现与代码行号，剔除误报",
				action: () => {
					setInput(
						"请委派只读 verifier 子代理对当前工作区 OpsGraph 中的全部疑似漏洞（hypothesis / verified_poc）与关键源码行号进行独立复核，剔除误报并更新 ops_finding_upsert 状态。",
					);
					setTimeout(() => textareaRef.current?.focus(), 20);
				},
			},
			{
				command: "/init",
				label: "/init",
				desc: "自动扫描当前绑定文件夹技术栈并生成定制版 AGENTS.md 审计规范",
				action: () => {
					setInput(
						"请先只读探测当前工作区目录结构、主要编程语言/框架与构建配置，然后生成或更新当前工作区的 AGENTS.md，沉淀针对本项目的安全审计重点、禁区与工具使用约定。",
					);
					setTimeout(() => textareaRef.current?.focus(), 20);
				},
			},
			{ command: "/help", label: "/help", desc: "打开 SecDeck 新手指南与概念速查", action: openGuide },
		],
		[onCompactSession, onNewSession, togglePanel, openOps, openPreview, openGuide],
	);

	const activeSlashMatches = useMemo(() => {
		if (!input.startsWith("/") || input.includes("\n") || input.includes(" ")) return [];
		const q = input.toLowerCase();
		return slashCommands.filter((c) => c.command.startsWith(q));
	}, [input, slashCommands]);

	const activeMentionQuery = useMemo(() => {
		if (activeSlashMatches.length > 0) return null;
		const match = input.match(/(?:^|\s)@([^\s@]*)$/);
		return match ? match[1].toLowerCase() : null;
	}, [input, activeSlashMatches.length]);

	const mentionMatches = useMemo(() => {
		if (activeMentionQuery === null) return [];
		const fileList = files.filter((f) => f.kind === "file");
		if (!activeMentionQuery) return fileList.slice(0, 8);
		return fileList
			.filter((f) => f.path.toLowerCase().includes(activeMentionQuery) || f.name.toLowerCase().includes(activeMentionQuery))
			.slice(0, 8);
	}, [files, activeMentionQuery]);

	useEffect(() => {
		setMenuIndex(0);
	}, [activeSlashMatches.length, mentionMatches.length]);

	const groupedModels = useMemo(() => {
		const pool = [...models];
		if (
			currentModel &&
			!pool.some((m) => m.provider === currentModel.provider && m.id === currentModel.id)
		) {
			pool.unshift({
				provider: currentModel.provider,
				id: currentModel.id,
				name: currentModel.name || currentModel.id,
				reasoning: false,
				input: ["text"],
				contextWindow: 128000,
				hasAuth: true,
			});
		}
		const groups: Record<string, typeof pool> = {};
		for (const m of pool) {
			(groups[m.provider] = groups[m.provider] || []).push(m);
		}
		return Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
	}, [models, currentModel]);

	const activeModelValue = currentModel ? `${currentModel.provider}::${currentModel.id}` : "";

	async function handleToggleApprovalMode() {
		if (!workspace) return;
		const nextMode = workspace.approval_mode === "supervised" ? "auto" : "supervised";
		try {
			const res = await api.updateWorkspace(workspace.id, { approval_mode: nextMode });
			setWorkspaces((prev) => prev.map((w) => (w.id === workspace.id ? res.workspace : w)));
			showToast(`已切换审批模式：${nextMode === "supervised" ? "受控审批" : "自动放行"}`);
		} catch (err) {
			showToast(`切换审批模式失败：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async function handleOpenToolFilePreview(filePath: string, isSource: boolean) {
		if (!activeWsId) return;
		try {
			if (isSource) {
				const res = await api.readTargetSourceFile(activeWsId, filePath, 1, 400);
				setSelectedFile(res.path, res.content, true);
			} else {
				const res = await api.readWorkspaceFile(activeWsId, filePath);
				setSelectedFile(res.path, res.content, false);
			}
			openPreview("editor");
		} catch (err) {
			showToast(`无法预览文件：${err instanceof Error ? err.message : String(err)}`);
		}
	}

	function toggleBox(key: string) {
		setOpenBoxes((prev) => ({ ...prev, [key]: !prev[key] }));
	}

	function applyFileMention(filePath: string) {
		const next = input.replace(/(^|\s)@([^\s@]*)$/, `$1@${filePath} `);
		setInput(next);
		setTimeout(() => textareaRef.current?.focus(), 0);
	}

	function runSlashCommand(cmd: SlashCommandItem) {
		setInput("");
		cmd.action();
	}

	function handleSubmit() {
		const trimmed = input.trim();
		if (!trimmed && images.length === 0) return;

		// Single-token exact slash command execution
		const exactCmd = slashCommands.find((c) => c.command === trimmed);
		if (exactCmd && images.length === 0) {
			runSlashCommand(exactCmd);
			return;
		}

		onSendPrompt(trimmed || "[图片输入]", isStreaming ? "steer" : undefined, images);
		setInput("");
		setImages([]);
		if (activeSessionId) {
			try {
				window.localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`);
			} catch {
				/* ignore */
			}
		}
	}

	function readImageFile(file: File) {
		const reader = new FileReader();
		reader.onload = () => {
			const res = String(reader.result || "");
			const commaIdx = res.indexOf(",");
			const base64 = commaIdx >= 0 ? res.slice(commaIdx + 1) : res;
			if (!base64) return;
			setImages((prev) => [
				...prev.slice(0, 3),
				{
					type: "image",
					data: base64,
					mimeType: file.type || "image/png",
					name: file.name || "pasted-image.png",
				},
			]);
		};
		reader.readAsDataURL(file);
	}

	function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
		const items = Array.from(e.clipboardData?.items || []);
		const imageItem = items.find((item) => item.type.startsWith("image/"));
		if (!imageItem) return;
		const file = imageItem.getAsFile();
		if (!file) return;
		e.preventDefault();
		readImageFile(file);
		showToast("已附加剪贴板图片");
	}

	function handleImageUpload(e: ChangeEvent<HTMLInputElement>) {
		const file = e.target.files?.[0];
		e.target.value = "";
		if (!file) return;
		readImageFile(file);
	}

	// Context Ring visual metrics
	const rawPct = contextUsage?.percent ?? 0;
	const clampedPct = Math.max(0, Math.min(100, Math.round(rawPct)));
	const radius = 8;
	const circumference = 2 * Math.PI * radius;
	const dashOffset = circumference - (clampedPct / 100) * circumference;
	const ringLevel = clampedPct >= 85 ? "danger" : clampedPct >= 70 ? "warn" : "ok";
	const usageTooltip = [
		`上下文窗口：${formatCompactTokens(contextUsage?.tokens)} / ${formatCompactTokens(contextUsage?.contextWindow)} (${clampedPct}%)`,
		sessionStats?.tokens
			? `累计输入 ${formatCompactTokens(sessionStats.tokens.input)} / 输出 ${formatCompactTokens(sessionStats.tokens.output)}`
			: null,
		"点击手动压缩上下文",
	]
		.filter(Boolean)
		.join(" | ");

	// Todo progress metrics
	const completedTodoCount = todos.filter((t) => t.status === "completed").length;
	const currentTodo = todos.find((t) => t.status === "in_progress") || todos.find((t) => t.status === "pending");

	const roleLabels: Record<"user" | "assistant", string> = {
		user: "用户",
		assistant: "助手",
	};

	const approvalText = workspace?.approval_mode === "auto" ? "自动放行" : "受控审批";

	return (
		<main className="main-content">
			<FloatingPanelHost />
			<BrowserCard />

			{findOpen && (
				<div className="chat-find-bar" id="chatFindBar">
					<input
						ref={findInputRef}
						id="chatFindInput"
						className="input-control"
						style={{ width: "220px" }}
						value={findQuery}
						onChange={(e) => {
							setFindQuery(e.target.value);
							setFindCursor(0);
						}}
						placeholder="在当前会话中搜索消息或工具输出..."
					/>
					<span className="mono-sm">
						{matchedTurnIds.length === 0 ? "0 / 0" : `${findCursor + 1} / ${matchedTurnIds.length}`}
					</span>
					<button
						type="button"
						className="btn-xs"
						disabled={matchedTurnIds.length === 0}
						onClick={() =>
							setFindCursor((prev) => (prev - 1 + matchedTurnIds.length) % matchedTurnIds.length)
						}
					>
						上一条
					</button>
					<button
						type="button"
						className="btn-xs"
						disabled={matchedTurnIds.length === 0}
						onClick={() => setFindCursor((prev) => (prev + 1) % matchedTurnIds.length)}
					>
						下一条
					</button>
					<button type="button" id="btnCloseChatFind" className="btn-xs" onClick={() => setFindOpen(false)}>
						关闭
					</button>
				</div>
			)}

			<div className="chat-area" ref={listRef}>
				<div className="chat-column">
					{turns.length === 0 ? (
						<div className="onboarding-wrap" id="onboardingDashboard">
							<div className="onboarding-hero">
								<div style={{ minWidth: 0, flex: 1 }}>
									<h2 className="onboarding-hero-title">
										工作区就绪：{workspace?.name || "默认靶场"}
									</h2>
									<p className="onboarding-hero-sub">
										Workspace 决定本地目录与 scope.json 边界，助手决定提示词/专属技能/模型分层，Session 仅承载本次记忆。
									</p>
								</div>
								<div style={{ display: "flex", gap: "6px", flexShrink: 0, flexWrap: "wrap" }}>
									<button
										type="button"
										id="btnEmptyOpenFolder"
										className="btn-primary"
										onClick={openFolderPicker}
									>
										+ 打开本地文件夹
									</button>
									<button
										type="button"
										id="btnEmptyNewSession"
										className="btn-secondary"
										onClick={openNewSessionModal}
									>
										开局装配台
									</button>
									<button
										type="button"
										id="btnEmptyOpenGuide"
										className="btn-secondary"
										onClick={openGuide}
									>
										新手上手指南
									</button>
								</div>
							</div>

							{(() => {
								const hasReadyModel = models.some((m) => m.hasAuth);
								const isEnvReady = hasReadyModel && workspaceExecStatus?.ready !== false;
								const showChecklist = checklistOpenOverride !== null ? checklistOpenOverride : !isEnvReady;
								return (
									<div className="onboarding-section-title" style={{ cursor: "pointer" }} onClick={() => setChecklistOpenOverride(!showChecklist)}>
										<span>
											{isEnvReady
												? `[就绪] 环境已就绪（${models.filter((m) => m.hasAuth).length} 可用模型 · 能力包 ${toolpacks.filter((t) => t.enabled).length}/${toolpacks.length}）`
												: "第一步：开局就绪检查（有待配置项）"}
										</span>
										<button type="button" className="btn-xs">
											{showChecklist ? "收起检查" : "展开检查"}
										</button>
									</div>
								);
							})()}
							{(checklistOpenOverride !== null ? checklistOpenOverride : !(models.some((m) => m.hasAuth) && workspaceExecStatus?.ready !== false)) && (
							<div className="onboarding-checklist" id="onboardingChecklist">
								<div className="onboarding-step">
									<div className="onboarding-step-meta">
										<div className="onboarding-step-head">
											<span>1. 模型与分层路由</span>
											<span className={`badge ${models.some((m) => m.hasAuth) ? "ok" : "warn"}`}>
												{models.some((m) => m.hasAuth)
													? `已就绪 (${models.filter((m) => m.hasAuth).length})`
													: "待配置"}
											</span>
										</div>
										<div className="onboarding-step-desc">
											至少配置一个 API Key，可选配 reasoning / fast 分层模型
										</div>
									</div>
									<button type="button" className="btn-xs" onClick={() => openSettings("providers")}>
										去配置
									</button>
								</div>

								<div className="onboarding-step">
									<div className="onboarding-step-meta">
										<div className="onboarding-step-head">
											<span>2. 目标范围 (scope.json)</span>
											<span className={`badge ${opsGraph?.scope ? "ok" : ""}`}>
												域名 {opsGraph?.scope.allowedDomains.length ?? 0} / 网段 {opsGraph?.scope.allowedIPs.length ?? 0}
											</span>
										</div>
										<div className="onboarding-step-desc">
											所有网络命令与 http_inspect 严格校验授权边界
										</div>
									</div>
									<button type="button" className="btn-xs" onClick={() => openOps("manage")}>
										设范围
									</button>
								</div>

								<div className="onboarding-step">
									<div className="onboarding-step-meta">
										<div className="onboarding-step-head">
											<span>3. 命令执行后端</span>
											<span className={`badge ${workspaceExecStatus?.ready !== false ? "ok" : "warn"}`}>
												{workspace?.exec_backend === "wsl"
													? "WSL2"
													: workspace?.exec_backend === "docker"
														? "Docker"
														: "宿主机"}
											</span>
										</div>
										<div className="onboarding-step-desc">
											{workspaceExecStatus?.summary || "支持宿主机 PowerShell、WSL2 Kali 与 Docker 容器"}
										</div>
									</div>
									<button type="button" className="btn-xs" onClick={() => openSettings("workspace")}>
										切环境
									</button>
								</div>

								<div className="onboarding-step">
									<div className="onboarding-step-meta">
										<div className="onboarding-step-head">
											<span>4. 能力包与助手技能</span>
											<span className="badge ok">
												能力包 {toolpacks.filter((t) => t.enabled).length}/{toolpacks.length}
											</span>
										</div>
										<div className="onboarding-step-desc">
											{workspace?.target_source_dir
												? `已挂载只读源码，当前助手约 ${roleProfiles.find((r) => r.id === currentRoleProfile)?.activeSkillCount ?? 0} 项精简技能`
												: `按助手精简装配技能；可在设置中微调 6 类专精助手`}
										</div>
									</div>
									<button type="button" className="btn-xs" onClick={() => togglePanel("toolpacks")}>
										开能力包
									</button>
								</div>
							</div>

							)}

							<div className="onboarding-section-title">
								<span>第二步：选定助手模板快速开跑（自动切助手并填入可编辑起手指令）</span>
							</div>
							<div className="onboarding-missions" id="onboardingMissions">
								{[
									{
										id: "web-audit",
										title: "Web 靶场测绘与评估",
										badge: "Web 评估助手",
										desc: "资产梳理、认证鉴权测试与作用域内 HTTP 精细探测。",
										prompt: "请先调用 ops_scope_get 确认当前授权范围，对种子目标进行接口与认证面测绘，将资产、可疑切入点与阶段总结实时写入作战图谱。",
									},
									{
										id: "whitebox",
										title: "白盒源码安全审计",
										badge: "白盒审计助手",
										desc: "基于只读源码检索高危 Sink 点与越权逻辑，绑定精确行号。",
										prompt: "请使用 source_list 与 source_grep 梳理已挂载目标源码的路由入口、鉴权中间件与高危数据流（如命令执行/SQL/SSRF/反序列化），并将发现写入 Ops Graph。",
									},
									{
										id: "miniprogram",
										title: "微信小程序解包与逆向",
										badge: "小程序分析助手",
										desc: "结合 WMPF 工作台与编解码工具审计分包 JS、加签逻辑与隐藏接口。",
										prompt: "请检查当前是否已接入 WMPF MCP 或已挂载小程序解包源码，定位全局配置与关键加签算法，使用 codec_* 解码密文与凭证，并将提取的 API 写入资产图谱。",
									},
									{
										id: "mobile-re",
										title: "移动 APK / 二进制逆向",
										badge: "移动逆向助手",
										desc: "盘点 adb/jadx/apktool/IDA 环境并开展静态组件或 Native 函数分析。",
										prompt: "请先调用 mobile_env_check 核对本机 adb / jadx / apktool 与 IDA MCP 可用状态，再结合工作区目标制定静态解包与核心算法分析步骤。",
									},
								].map((m) => (
									<button
										key={m.id}
										type="button"
										id={`btnMission-${m.id}`}
										className="mission-card"
										onClick={() => {
											if (session && currentRoleProfile !== m.id) {
												onSelectRoleProfile(m.id);
											}
											setInput(m.prompt);
											setTimeout(() => textareaRef.current?.focus(), 20);
										}}
									>
										<div className="mission-card-top">
											<span>{m.title}</span>
											<span className="badge ok">{m.badge}</span>
										</div>
										<div className="mission-card-desc">{m.desc}</div>
									</button>
								))}
							</div>

							<div className="onboarding-zones" id="onboardingZones">
								<div className="onboarding-zone-pill">
									<strong>左侧栏：</strong>工作区切换、`+` 开局装配台、能力包/技能/MCP/知识库
								</div>
								<div className="onboarding-zone-pill">
									<strong>中间主区：</strong>主会话 + 助手切换 + `/help` `/ops` `@文件` 快捷调用
								</div>
								<div className="onboarding-zone-pill">
									<strong>右上角切换：</strong>独立作战图谱 / 浏览器与终端预览 / 右侧文件监控
								</div>
							</div>
						</div>
					) : (
						turns.map((turn) => {
							const isFindHit =
								matchedTurnIds.length > 0 && matchedTurnIds[findCursor] === turn.id;
							return (
								<div
									key={turn.id}
									id={`turn-${turn.id}`}
									className={`turn-card ${turn.role}${isFindHit ? " find-match" : ""}`}
								>
									<div className="turn-role">
										<span>{roleLabels[turn.role]}</span>
										<div className="turn-actions">
											{turn.isStreaming && <span className="badge warn">生成中</span>}
											{turn.text && (
												<button
													type="button"
													className="btn-xs"
													onClick={() => {
														navigator.clipboard?.writeText(turn.text).catch(() => {});
														showToast("已复制到剪贴板");
													}}
												>
													复制
												</button>
											)}
											{turn.role === "user" && turn.text && !isStreaming && (
												<button
													type="button"
													className="btn-xs"
													onClick={() => onSendPrompt(turn.text, undefined, turn.images)}
												>
													重发
												</button>
											)}
										</div>
									</div>

									{turn.images && turn.images.length > 0 && (
										<div className="turn-image-strip">
											{turn.images.map((img, idx) => (
												<img
													key={`${turn.id}-img-${idx}`}
													src={`data:${img.mimeType};base64,${img.data}`}
													alt={img.name || "附件图片"}
													className="turn-attached-image"
												/>
											))}
										</div>
									)}

									{turn.thinking && (
										<div className="thinking-box">
											<div className="box-summary" onClick={() => toggleBox(`${turn.id}-think`)}>
												<span>思考过程（{turn.thinking.length} 字）</span>
												<span>{openBoxes[`${turn.id}-think`] ? "收起" : "展开"}</span>
											</div>
											{openBoxes[`${turn.id}-think`] && <div className="box-body">{turn.thinking}</div>}
										</div>
									)}

									{turn.tools && turn.tools.length > 0 && (
										<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
											{turn.tools.map((tool) => {
												const boxKey = `${turn.id}-${tool.id}`;
												const statusBadgeClass =
													tool.status === "error" ? "danger" : tool.status === "running" ? "warn" : "ok";
												const statusLabel =
													tool.status === "error" ? "失败" : tool.status === "running" ? "执行中" : "完成";
												const meta = extractToolSummary(tool.name, tool.argsText);
												return (
													<div key={tool.id} className="tool-box">
														<div className="box-summary" onClick={() => toggleBox(boxKey)}>
															<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
																{meta.summary}
															</span>
															<span style={{ display: "flex", gap: "6px", alignItems: "center", flexShrink: 0 }}>
																{meta.filePath && (
																	<button
																		type="button"
																		className="btn-xs"
																		onClick={(e) => {
																			e.stopPropagation();
																			handleOpenToolFilePreview(meta.filePath!, Boolean(meta.isSource));
																		}}
																	>
																		预览文件
																	</button>
																)}
																{meta.isBrowser && (
																	<button
																		type="button"
																		className="btn-xs"
																		onClick={(e) => {
																			e.stopPropagation();
																			openPreview("browser");
																		}}
																	>
																		打开浏览器
																	</button>
																)}
																{tool.durationMs != null && <span>{(tool.durationMs / 1000).toFixed(2)}s</span>}
																<span className={`badge ${statusBadgeClass}`}>{statusLabel}</span>
															</span>
														</div>
														{openBoxes[boxKey] && (
															<div className="box-body">
																{`[参数]\n${tool.argsText || "{}"}\n\n[输出]\n${tool.resultText || "(执行中...)"}`}
															</div>
														)}
													</div>
												);
											})}
										</div>
									)}

									{turn.text && (
										<div
											className="markdown-body"
											dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(turn.text) }}
										/>
									)}
								</div>
							);
						})
					)}

					{pendingApprovals.map((apr) => (
						<div key={apr.approvalId} className="approval-card">
							<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
								<strong style={{ fontSize: "12.5px" }}>
									需要确认执行：{apr.toolName} {apr.subagentRunId ? `（子代理 ${apr.subagentRunId}）` : ""}
								</strong>
								<span className="badge warn">受控审批</span>
							</div>
							<pre className="box-body" style={{ margin: 0 }}>{apr.argsPreview}</pre>
							<div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", flexWrap: "wrap" }}>
								<button
									type="button"
									className="btn-danger"
									onClick={() =>
										api.resolveApproval(apr.approvalId, false).catch((err) =>
											showToast(`审批操作失败：${err instanceof Error ? err.message : String(err)}`),
										)
									}
								>
									拒绝
								</button>
								<button
									type="button"
									className="btn-xs"
									title={`本会话内后续 ${apr.toolName} 调用免弹窗放行（仍强制校验 scope.json 边界）`}
									onClick={() =>
										api.resolveApproval(apr.approvalId, true, true)
											.then(() => showToast(`本会话已放行同类工具：${apr.toolName}`))
											.catch((err) =>
												showToast(`审批操作失败：${err instanceof Error ? err.message : String(err)}`),
											)
									}
								>
									本会话放行同类
								</button>
								<button
									type="button"
									className="btn-primary"
									onClick={() =>
										api.resolveApproval(apr.approvalId, true).catch((err) =>
											showToast(`审批操作失败：${err instanceof Error ? err.message : String(err)}`),
										)
									}
								>
									允许执行
								</button>
							</div>
						</div>
					))}
				</div>
			</div>

			<div className="input-area">
				{subagents.some((r) => r.status === "running") && (
					<div
						className="todo-status-bar"
						id="liveSubagentStrip"
						style={{ cursor: "pointer", padding: "6px 10px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}
						onClick={() => togglePanel("workflows")}
					>
						<span className="mono-sm" style={{ display: "flex", alignItems: "center", gap: "6px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
							<span className="badge warn">协同中</span>
							{subagents
								.filter((r) => r.status === "running")
								.map((r) => {
									const prog = subagentProgress[r.id];
									return prog?.toolName ? `${r.role} (${prog.toolName})` : r.role;
								})
								.join(" · ")}
						</span>
						<span className="mono-sm" style={{ flexShrink: 0, opacity: 0.75 }}>查看详情 ▸</span>
					</div>
				)}
				{todos.length > 0 && (
					<div className="todo-status-bar" id="todoStatusBar">
						<button
							type="button"
							className="todo-status-header"
							onClick={() => setTodoExpanded((v) => !v)}
						>
							<span className="badge ok">任务 {completedTodoCount}/{todos.length}</span>
							<span className="todo-current-text">
								{currentTodo ? (currentTodo.status === "in_progress" ? currentTodo.activeForm : currentTodo.content) : "全部步骤已完成"}
							</span>
							<span className="mono-sm">{todoExpanded ? "收起" : "详情"}</span>
						</button>
						{todoExpanded && (
							<div className="todo-status-list">
								{todos.map((td, idx) => (
									<div key={`${td.content}-${idx}`} className="todo-status-row">
										<span className={`badge ${td.status === "completed" ? "ok" : td.status === "in_progress" ? "warn" : ""}`}>
											{td.status === "completed" ? "已完成" : td.status === "in_progress" ? "进行中" : "待办"}
										</span>
										<span>{td.status === "in_progress" ? td.activeForm : td.content}</span>
									</div>
								))}
							</div>
						)}
					</div>
				)}

				<div className="composer-surface" style={{ position: "relative" }}>
					{activeSlashMatches.length > 0 && (
						<div className="composer-popover-menu" id="slashCommandMenu">
							{activeSlashMatches.map((cmd, idx) => (
								<button
									key={cmd.command}
									type="button"
									className={`composer-popover-item${idx === menuIndex ? " active" : ""}`}
									onMouseDown={(e) => {
										e.preventDefault();
										runSlashCommand(cmd);
									}}
								>
									<strong>{cmd.label}</strong>
									<span className="mono-sm">{cmd.desc}</span>
								</button>
							))}
						</div>
					)}

					{mentionMatches.length > 0 && (
						<div className="composer-popover-menu" id="fileMentionMenu">
							{mentionMatches.map((f, idx) => (
								<button
									key={f.path}
									type="button"
									className={`composer-popover-item${idx === menuIndex ? " active" : ""}`}
									onMouseDown={(e) => {
										e.preventDefault();
										applyFileMention(f.path);
									}}
								>
									<strong>@{f.path}</strong>
									<span className="mono-sm">{f.size} B</span>
								</button>
							))}
						</div>
					)}

					{images.length > 0 && (
						<div className="composer-attachments" id="imageAttachmentBar">
							{images.map((img, idx) => (
								<div key={`att-${idx}`} className="composer-att-chip">
									<img src={`data:${img.mimeType};base64,${img.data}`} alt={img.name || "图片"} />
									<span className="mono-sm">{img.name || "截图"}</span>
									<button
										type="button"
										className="btn-xs"
										onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
									>
										x
									</button>
								</div>
							))}
						</div>
					)}

					<textarea
						ref={textareaRef}
						id="promptInput"
						className="composer-input"
						placeholder={
							isStreaming
								? "引导运行中的智能体..."
								: "输入指令发送给智能体（支持 @文件、/快捷命令、Ctrl+V 粘贴截图）..."
						}
						value={input}
						disabled={!session}
						onChange={(e) => setInput(e.target.value)}
						onPaste={handlePaste}
						onKeyDown={(e) => {
							if (activeSlashMatches.length > 0) {
								if (e.key === "ArrowDown") {
									e.preventDefault();
									setMenuIndex((i) => (i + 1) % activeSlashMatches.length);
									return;
								}
								if (e.key === "ArrowUp") {
									e.preventDefault();
									setMenuIndex((i) => (i - 1 + activeSlashMatches.length) % activeSlashMatches.length);
									return;
								}
								if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
									e.preventDefault();
									runSlashCommand(activeSlashMatches[menuIndex] || activeSlashMatches[0]);
									return;
								}
							}

							if (mentionMatches.length > 0) {
								if (e.key === "ArrowDown") {
									e.preventDefault();
									setMenuIndex((i) => (i + 1) % mentionMatches.length);
									return;
								}
								if (e.key === "ArrowUp") {
									e.preventDefault();
									setMenuIndex((i) => (i - 1 + mentionMatches.length) % mentionMatches.length);
									return;
								}
								if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
									e.preventDefault();
									const picked = mentionMatches[menuIndex] || mentionMatches[0];
									if (picked) applyFileMention(picked.path);
									return;
								}
							}

							if (e.key === "Enter" && !e.shiftKey) {
								e.preventDefault();
								handleSubmit();
							}
						}}
					/>
					<div className="composer-toolbar">
						<div className="composer-left-controls">
							<select
								id="modelSelect"
								className="topbar-select"
								value={activeModelValue}
								disabled={isStreaming}
								onChange={(e) => {
									const val = e.target.value;
									if (!val.includes("::")) return;
									const [provider, ...rest] = val.split("::");
									onSelectModel(provider, rest.join("::"));
								}}
							>
								<option value="">{models.length === 0 ? "请在设置中勾选启用模型..." : "选择模型..."}</option>
								{groupedModels.map(([provider, items]) => (
									<optgroup key={provider} label={provider}>
										{items.map((m) => (
											<option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
												{m.provider} / {m.name} {m.hasAuth ? "" : "(未配密钥)"}
											</option>
										))}
									</optgroup>
								))}
							</select>

							<select
								id="roleProfileSelect"
								className="topbar-select"
								value={currentRoleProfile}
								disabled={!session || isStreaming}
								title={`切换当前会话的统一助手预设（当前约 ${roleProfiles.find((r) => r.id === currentRoleProfile)?.activeSkillCount ?? 0} 项技能）`}
								onChange={(e) => onSelectRoleProfile(e.target.value)}
							>
								{(roleProfiles.length > 0
									? roleProfiles
									: [{ id: "general", name: "通用指挥官", shortLabel: "通用指挥", description: "", defaultTier: "inherit", recommendedToolpacks: [] }]
								).map((rp) => (
									<option key={rp.id} value={rp.id} title={rp.description}>
										{rp.shortLabel}
									</option>
								))}
							</select>

							<button
								type="button"
								id="btnToggleComposerAdvanced"
								className={`btn-xs${showAdvancedComposer ? " active" : ""}`}
								title="展开/收起思考深度、审批模式与执行后端选项"
								onClick={() => setShowAdvancedComposer((v) => !v)}
							>
								{showAdvancedComposer
									? "收起参数"
									: `${thinkingLevel} · ${approvalText} · ${workspace?.exec_backend === "wsl" ? "WSL2" : workspace?.exec_backend === "docker" ? "Docker" : "宿主机"} ▾`}
							</button>

							{showAdvancedComposer && (
								<>
									<select
										id="thinkingSelect"
										className="topbar-select"
										value={thinkingLevel}
										disabled={isStreaming}
										onChange={(e) => onSelectThinking(e.target.value as ThinkingLevel)}
									>
										<option value="off">思考：关闭</option>
										<option value="minimal">思考：极简</option>
										<option value="low">思考：低</option>
										<option value="medium">思考：中</option>
										<option value="high">思考：高</option>
									</select>

									{workspace && (
										<>
											<button
												type="button"
												id="btnApprovalMode"
												className={`pill-toggle ${workspace.approval_mode}`}
												title="切换工作区工具执行审批模式（受控审批 / 自动放行）"
												onClick={handleToggleApprovalMode}
											>
												<span>模式：{approvalText}</span>
											</button>
											<button
												type="button"
												id="btnExecBackendBadge"
												className="btn-xs"
												title={workspaceExecStatus?.summary || "配置工作区命令执行后端（宿主机 / WSL2 / Docker）"}
												onClick={() => openSettings("workspace")}
											>
												{workspace.exec_backend === "wsl"
													? "执行：WSL2"
													: workspace.exec_backend === "docker"
														? "执行：Docker"
														: "执行：宿主机"}
											</button>
										</>
									)}
								</>
							)}
						</div>

						<div className="composer-right-controls">
							<button
								type="button"
								id="btnContextCompact"
								className={`context-ring-btn ${ringLevel}`}
								title={usageTooltip}
								disabled={!session}
								onClick={onCompactSession}
							>
								<svg width="18" height="18" viewBox="0 0 22 22">
									<circle className="ring-bg" cx="11" cy="11" r={radius} strokeWidth="2.5" fill="none" />
									<circle
										className="ring-fg"
										cx="11"
										cy="11"
										r={radius}
										strokeWidth="2.5"
										fill="none"
										strokeDasharray={circumference}
										strokeDashoffset={dashOffset}
										transform="rotate(-90 11 11)"
									/>
								</svg>
								<span>{clampedPct}%</span>
							</button>

							<button
								type="button"
								id="btnChatFind"
								className={`composer-icon-btn${findOpen ? " active" : ""}`}
								title="会内搜索 (Ctrl+F)"
								onClick={() => {
									setFindOpen((v) => !v);
									setTimeout(() => findInputRef.current?.focus(), 20);
								}}
							>
								<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
									<circle cx="11" cy="11" r="8" />
									<line x1="21" y1="21" x2="16.65" y2="16.65" />
								</svg>
							</button>

							<button
								type="button"
								id="btnAttachImage"
								className="composer-icon-btn"
								title="添加截图或图片"
								disabled={!session}
								onClick={() => fileInputRef.current?.click()}
							>
								<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
									<rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
									<circle cx="8.5" cy="8.5" r="1.5" />
									<polyline points="21 15 16 10 5 21" />
								</svg>
							</button>
							<input
								ref={fileInputRef}
								id="imageFileInput"
								type="file"
								accept="image/*"
								style={{ display: "none" }}
								onChange={handleImageUpload}
							/>

							<button
								type="button"
								id="btnQuickBrowser"
								className={`composer-icon-btn${previewOpen && previewTab === "browser" ? " active" : ""}`}
								title="在右侧预览打开内置浏览器"
								onClick={() => openPreview("browser")}
							>
								<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
									<circle cx="12" cy="12" r="10" />
									<line x1="2" y1="12" x2="22" y2="12" />
									<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
								</svg>
							</button>

							<button
								type="button"
								id="btnQuickTerminal"
								className={`composer-icon-btn${previewOpen && previewTab === "terminal" ? " active" : ""}`}
								title="在右侧预览打开 PTY 终端"
								onClick={() => openPreview("terminal")}
							>
								<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
									<polyline points="4 17 10 11 4 5" />
									<line x1="12" y1="19" x2="20" y2="19" />
								</svg>
							</button>

							{isStreaming && (
								<button type="button" className="btn-danger" onClick={onAbort}>
									中断
								</button>
							)}
							<button
								type="button"
								id="btnSendPrompt"
								className="btn-primary"
								disabled={!session || (!input.trim() && images.length === 0)}
								onClick={handleSubmit}
							>
								{isStreaming ? "插话" : "发送"}
							</button>
						</div>
					</div>
				</div>
			</div>
		</main>
	);
}
