import {
	forwardRef,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
	type ChangeEvent,
	type ClipboardEvent,
	type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { PromptImageAttachment, RoleProfileDef, ThinkingLevel } from "../../types";
import { ModelPickerPopover } from "./ModelPickerPopover";

export interface ComposerBoxProps {
	onSendPrompt: (text: string, mode?: "steer" | "followUp", images?: PromptImageAttachment[]) => void;
	onAbort: () => void;
	onCompactSession: () => void;
	onNewSession: () => void;
	onSelectModel: (provider: string, modelId: string) => void;
	onSelectThinking: (level: ThinkingLevel) => void;
	onSelectRoleProfile: (profileId: string) => void;
}

export interface ComposerBoxHandle {
	setDraft: (text: string) => void;
	focus: () => void;
}

interface SlashCommandItem {
	command: string;
	label: string;
	desc: string;
	action: () => void;
}

const DRAFT_STORAGE_PREFIX = "workbench.draft.";
const MAX_IMAGE_ATTACHMENTS = 4;

const THINKING_OPTIONS: Array<{ value: ThinkingLevel; label: string }> = [
	{ value: "off", label: "思考：关" },
	{ value: "minimal", label: "思考：极简" },
	{ value: "low", label: "思考：低" },
	{ value: "medium", label: "思考：中" },
	{ value: "high", label: "思考：高" },
];

const FALLBACK_ROLE_PROFILE: RoleProfileDef = {
	id: "general",
	name: "通用指挥官",
	shortLabel: "通用指挥",
	description: "",
	defaultTier: "inherit",
	recommendedToolpacks: [],
	activeSkillCount: 0,
};

function formatCompactTokens(n: number | null | undefined): string {
	if (n == null || !Number.isFinite(n)) return "-";
	if (n >= 1_000_000) {
		const m = n / 1_000_000;
		return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
	}
	if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
	return String(Math.round(n));
}

export const ComposerBox = forwardRef<ComposerBoxHandle, ComposerBoxProps>(function ComposerBox(
	{
		onSendPrompt,
		onAbort,
		onCompactSession,
		onNewSession,
		onSelectModel,
		onSelectThinking,
		onSelectRoleProfile,
	},
	ref,
) {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
	const workspaces = useWorkbenchStore((s) => s.workspaces);
	const sessions = useWorkbenchStore((s) => s.sessions);
	const models = useWorkbenchStore((s) => s.models);
	const currentModel = useWorkbenchStore((s) => s.currentModel);
	const thinkingLevel = useWorkbenchStore((s) => s.thinkingLevel);
	const roleProfiles = useWorkbenchStore((s) => s.roleProfiles);
	const currentRoleProfile = useWorkbenchStore((s) => s.currentRoleProfile);
	const isStreaming = useWorkbenchStore((s) => s.isStreaming);
	const files = useWorkbenchStore((s) => s.files);
	const contextUsage = useWorkbenchStore((s) => s.contextUsage);
	const sessionStats = useWorkbenchStore((s) => s.sessionStats);
	const pendingComposerDraft = useWorkbenchStore((s) => s.pendingComposerDraft);
	const streamRetryNotice = useWorkbenchStore((s) => s.streamRetryNotice);
	const subagents = useWorkbenchStore((s) => s.subagents);
	const subagentProgress = useWorkbenchStore((s) => s.subagentProgress);
	const todos = useWorkbenchStore((s) => s.todos);
	const workspaceExecStatus = useWorkbenchStore((s) => s.workspaceExecStatus);
	const consumeComposerDraft = useWorkbenchStore((s) => s.consumeComposerDraft);
	const showToast = useWorkbenchStore((s) => s.showToast);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);
	const openOps = useWorkbenchStore((s) => s.openOps);
	const openPreview = useWorkbenchStore((s) => s.openPreview);
	const openGuide = useWorkbenchStore((s) => s.openGuide);

	const workspace = workspaces.find((w) => w.id === activeWsId) || null;
	const session = sessions.find((s) => s.id === activeSessionId) || null;

	const [input, setInput] = useState("");
	const [images, setImages] = useState<PromptImageAttachment[]>([]);
	const [autoDismissed, setAutoDismissed] = useState(false);
	const [menuIndex, setMenuIndex] = useState(0);
	const [draftChip, setDraftChip] = useState<string | null>(null);
	const [todoExpanded, setTodoExpanded] = useState(false);

	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const skipPersistRef = useRef(false);

	// Restore per-session draft when switching sessions.
	useEffect(() => {
		skipPersistRef.current = true;
		setImages([]);
		setAutoDismissed(false);
		setMenuIndex(0);
		if (!activeSessionId) {
			setInput("");
			setDraftChip(null);
			return;
		}
		try {
			const saved = window.localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`) || "";
			setInput(saved);
			setDraftChip(saved ? "已恢复草稿" : null);
		} catch {
			setInput("");
			setDraftChip(null);
		}
	}, [activeSessionId]);

	// Persist draft cleanly; skip the first commit right after a session switch restore.
	useEffect(() => {
		if (!activeSessionId) return;
		if (skipPersistRef.current) {
			skipPersistRef.current = false;
			return;
		}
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
		if (!draft) return;
		setInput(draft);
		setDraftChip("已载入草稿");
		setAutoDismissed(false);
		setMenuIndex(0);
		window.setTimeout(() => textareaRef.current?.focus(), 20);
	}, [pendingComposerDraft, consumeComposerDraft]);

	// Auto-grow textarea (capped by CSS max-height 180px).
	useEffect(() => {
		const el = textareaRef.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`;
	}, [input]);

	useEffect(() => {
		setMenuIndex(0);
	}, [input]);

	useImperativeHandle(
		ref,
		() => ({
			setDraft(text: string) {
				setInput(text);
				setDraftChip(null);
				setAutoDismissed(false);
				setMenuIndex(0);
				window.setTimeout(() => textareaRef.current?.focus(), 20);
			},
			focus() {
				textareaRef.current?.focus();
			},
		}),
		[],
	);

	const slashCommands: SlashCommandItem[] = [
		{ command: "/compact", label: "/compact", desc: "压缩当前会话上下文窗口", action: onCompactSession },
		{ command: "/new", label: "/new", desc: "在当前工作区新建对话会话", action: onNewSession },
		{
			command: "/toolpacks",
			label: "/toolpacks",
			desc: "打开模块化能力包中心 (Toolpacks)",
			action: () => togglePanel("toolpacks"),
		},
		{
			command: "/skills",
			label: "/skills",
			desc: "打开技能包 (Skills) 管理浮层",
			action: () => togglePanel("skills"),
		},
		{
			command: "/mcp",
			label: "/mcp",
			desc: "打开 MCP 服务运行时面板",
			action: () => togglePanel("mcp"),
		},
		{
			command: "/kb",
			label: "/kb",
			desc: "打开工作区知识库检索面板",
			action: () => togglePanel("kb"),
		},
		{ command: "/ops", label: "/ops", desc: "打开独立作战图谱面板", action: () => openOps() },
		{
			command: "/browser",
			label: "/browser",
			desc: "在预览窗格打开内置浏览器",
			action: () => openPreview("browser"),
		},
		{
			command: "/terminal",
			label: "/terminal",
			desc: "在预览窗格打开 PTY 终端",
			action: () => openPreview("terminal"),
		},
		{
			command: "/review",
			label: "/review",
			desc: "拉起独立只读 verifier 逐条复核当前发现与代码行号，剔除误报",
			action: () => {
				setInput(
					"请委派只读 verifier 子代理对当前工作区 OpsGraph 中的全部疑似漏洞（hypothesis / verified_poc）与关键源码行号进行独立复核，剔除误报并更新 ops_finding_upsert 状态。",
				);
				setDraftChip(null);
				setAutoDismissed(false);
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
				setDraftChip(null);
				setAutoDismissed(false);
				setTimeout(() => textareaRef.current?.focus(), 20);
			},
		},
		{ command: "/help", label: "/help", desc: "打开 SecDeck 新手指南与概念速查", action: openGuide },
	];

	const slashQuery =
		!autoDismissed && input.startsWith("/") && !input.includes("\n") && !input.includes(" ")
			? input.toLowerCase()
			: null;
	const slashMatches = slashQuery === null ? [] : slashCommands.filter((c) => c.command.startsWith(slashQuery));

	const mentionQuery = useMemo(() => {
		if (autoDismissed || slashQuery !== null) return null;
		const match = input.match(/(?:^|\s)@([^\s@]*)$/);
		return match ? match[1].toLowerCase() : null;
	}, [input, autoDismissed, slashQuery]);

	const mentionMatches = useMemo(() => {
		if (mentionQuery === null) return [];
		const fileList = files.filter((f) => f.kind === "file");
		if (!mentionQuery) return fileList.slice(0, 8);
		return fileList
			.filter(
				(f) =>
					f.path.toLowerCase().includes(mentionQuery) || f.name.toLowerCase().includes(mentionQuery),
			)
			.slice(0, 8);
	}, [files, mentionQuery]);

	const showSlashPopover = slashQuery !== null;
	const showMentionPopover = mentionQuery !== null;
	const activeMatchCount = showSlashPopover ? slashMatches.length : mentionMatches.length;
	const safeMenuIndex = activeMatchCount > 0 ? Math.min(menuIndex, activeMatchCount - 1) : 0;

	function handleInputChange(value: string) {
		setInput(value);
		setAutoDismissed(false);
		setDraftChip(null);
	}

	function clearDraft() {
		setInput("");
		setDraftChip(null);
		setAutoDismissed(false);
		setMenuIndex(0);
		if (activeSessionId) {
			try {
				window.localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${activeSessionId}`);
			} catch {
				/* ignore */
			}
		}
		textareaRef.current?.focus();
	}

	function runSlashCommand(cmd: SlashCommandItem) {
		setInput("");
		setDraftChip(null);
		setAutoDismissed(false);
		setMenuIndex(0);
		cmd.action();
	}

	function applyFileMention(filePath: string) {
		const next = input.replace(/(^|\s)@([^\s@]*)$/, (_match: string, prefix: string) => {
			return `${prefix}@${filePath} `;
		});
		setInput(next);
		setDraftChip(null);
		setAutoDismissed(false);
		setMenuIndex(0);
		setTimeout(() => textareaRef.current?.focus(), 0);
	}

	function handleSubmit() {
		if (!session) return;
		const trimmed = input.trim();
		if (!trimmed && images.length === 0) return;

		const exactCmd = slashCommands.find((c) => c.command === trimmed);
		if (exactCmd && images.length === 0) {
			runSlashCommand(exactCmd);
			return;
		}

		onSendPrompt(trimmed || "[图片输入]", isStreaming ? "steer" : undefined, images);
		setInput("");
		setImages([]);
		setDraftChip(null);
		setAutoDismissed(false);
		setMenuIndex(0);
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
				...prev.slice(0, MAX_IMAGE_ATTACHMENTS - 1),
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

	function handleTextareaKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
		if (e.nativeEvent.isComposing) return;

		if (showSlashPopover) {
			if (e.key === "ArrowDown") {
				e.preventDefault();
				if (slashMatches.length > 0) {
					setMenuIndex((i) => (Math.min(i, slashMatches.length - 1) + 1) % slashMatches.length);
				}
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				if (slashMatches.length > 0) {
					setMenuIndex(
						(i) => (Math.min(i, slashMatches.length - 1) - 1 + slashMatches.length) % slashMatches.length,
					);
				}
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setAutoDismissed(true);
				return;
			}
			if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && slashMatches.length > 0) {
				e.preventDefault();
				const picked = slashMatches[safeMenuIndex] || slashMatches[0];
				if (picked) runSlashCommand(picked);
				return;
			}
		}

		if (showMentionPopover) {
			if (e.key === "ArrowDown") {
				e.preventDefault();
				if (mentionMatches.length > 0) {
					setMenuIndex((i) => (Math.min(i, mentionMatches.length - 1) + 1) % mentionMatches.length);
				}
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				if (mentionMatches.length > 0) {
					setMenuIndex(
						(i) =>
							(Math.min(i, mentionMatches.length - 1) - 1 + mentionMatches.length) %
							mentionMatches.length,
					);
				}
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setAutoDismissed(true);
				return;
			}
			if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && mentionMatches.length > 0) {
				e.preventDefault();
				const picked = mentionMatches[safeMenuIndex] || mentionMatches[0];
				if (picked) applyFileMention(picked.path);
				return;
			}
		}

		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			handleSubmit();
		}
	}

	const contextTokens = contextUsage?.tokens ?? contextUsage?.estimatedTokens ?? null;
	const contextWindowValue = contextUsage?.contextWindow ?? null;
	const contextWindowSize = contextWindowValue ?? 0;
	const fallbackPct = contextUsage
		? contextWindowSize > 0
			? (contextUsage.estimatedTokens / contextWindowSize) * 100
			: (contextUsage.ratio ?? 0) * 100
		: 0;
	const rawPct = contextUsage?.percent ?? fallbackPct;
	const clampedPct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, Math.round(rawPct))) : 0;
	const ctxLevelClass = clampedPct >= 85 ? " danger" : clampedPct >= 70 ? " warn" : "";
	const usageTooltip = [
		`上下文窗口：${
			contextTokens != null ? contextTokens.toLocaleString() : "-"
		} / ${
			contextWindowValue != null ? contextWindowValue.toLocaleString() : "-"
		} tokens (${clampedPct}% · ${formatCompactTokens(contextTokens)} / ${formatCompactTokens(
			contextWindowValue,
		)})`,
		sessionStats?.tokens
			? `累计输入 ${formatCompactTokens(sessionStats.tokens.input)} / 输出 ${formatCompactTokens(sessionStats.tokens.output)}`
			: null,
		"点击手动压缩上下文",
	]
		.filter(Boolean)
		.join(" | ");

	const completedTodoCount = todos.filter((t) => t.status === "completed").length;
	const currentTodo = todos.find((t) => t.status === "in_progress") || todos.find((t) => t.status === "pending");
	const runningSubagents = subagents.filter((r) => r.status === "running");
	const subagentSummary = runningSubagents
		.map((r) => {
			const prog = subagentProgress[r.id];
			return prog?.toolName ? `${r.role} (${prog.toolName})` : r.role;
		})
		.join(" · ");

	const roleOptions = roleProfiles.length > 0 ? roleProfiles : [FALLBACK_ROLE_PROFILE];
	const roleSelectValue = roleOptions.some((r) => r.id === currentRoleProfile)
		? currentRoleProfile
		: roleOptions[0].id;
	const currentRole = roleOptions.find((r) => r.id === roleSelectValue) || roleOptions[0];
	const roleTitle = `切换当前会话的统一助手预设 · ${currentRole.name}${
		currentRole.activeSkillCount != null ? `（约 ${currentRole.activeSkillCount} 项技能）` : ""
	}${currentRole.description ? ` · ${currentRole.description}` : ""}`;

	const execBackendLabel =
		workspace?.exec_backend === "wsl" ? "WSL" : workspace?.exec_backend === "docker" ? "Docker" : "Host";
	const execTone = workspaceExecStatus && !workspaceExecStatus.ready ? " warn" : " ok";
	const placeholder = !session
		? "请先选择或新建会话..."
		: isStreaming
			? "飞行中插话纠偏 Steer：输入纠偏说明，Enter 发送（Shift+Enter 换行）..."
			: "给智能体发消息，支持 @文件、/ 快捷指令，Ctrl+V 粘贴截图（Enter 发送，Shift+Enter 换行）...";

	return (
		<div className="composer-dock">
			{runningSubagents.length > 0 && (
				<div
					className="todo-status-bar"
					id="liveSubagentStrip"
					role="button"
					tabIndex={0}
					style={{ cursor: "pointer" }}
					onClick={() => togglePanel("workflows")}
					onKeyDown={(e) => {
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault();
							togglePanel("workflows");
						}
					}}
				>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 8,
							padding: "7px 10px",
						}}
					>
						<span
							className="mono-sm"
							style={{
								display: "flex",
								alignItems: "center",
								gap: 6,
								overflow: "hidden",
								textOverflow: "ellipsis",
								whiteSpace: "nowrap",
							}}
						>
							<span className="badge warn">协同中</span>
							<span>{subagentSummary}</span>
						</span>
						<span className="mono-sm" style={{ flexShrink: 0, opacity: 0.75 }}>
							查看详情 ▸
						</span>
					</div>
				</div>
			)}

			{todos.length > 0 && (
				<div className="todo-status-bar" id="todoStatusBar">
					<button
						type="button"
						className="todo-status-header"
						aria-expanded={todoExpanded}
						onClick={() => setTodoExpanded((v) => !v)}
					>
						<span className="badge ok">
							任务 {completedTodoCount}/{todos.length}
						</span>
						<span className="todo-current-text">
							{currentTodo
								? currentTodo.status === "in_progress"
									? currentTodo.activeForm
									: currentTodo.content
								: "全部步骤已完成"}
						</span>
						<span className="mono-sm">{todoExpanded ? "收起" : "详情"}</span>
					</button>
					{todoExpanded && (
						<div className="todo-status-list">
							{todos.map((td, idx) => (
								<div key={`${td.content}-${idx}`} className="todo-status-row">
									<span
										className={`badge ${
											td.status === "completed" ? "ok" : td.status === "in_progress" ? "warn" : ""
										}`}
									>
										{td.status === "completed"
											? "已完成"
											: td.status === "in_progress"
												? "进行中"
												: "待办"}
									</span>
									<span>{td.status === "in_progress" ? td.activeForm : td.content}</span>
								</div>
							))}
						</div>
					)}
				</div>
			)}

			<div className="composer-box" style={{ position: "relative" }}>
				{streamRetryNotice && (
					<div className="stream-status-bar is-reconnecting" role="status">
						<span className="stream-status-spinner" aria-hidden="true" />
						<span className="stream-status-text" title={streamRetryNotice.reason}>
							网络波动，正在自动重连重试 ({streamRetryNotice.attempt}/{streamRetryNotice.maxAttempts})
							{streamRetryNotice.reason ? ` · ${streamRetryNotice.reason}` : ""}
						</span>
						{streamRetryNotice.delayMs > 0 && (
							<span className="stream-status-retry">{streamRetryNotice.delayMs}ms 后重试</span>
						)}
					</div>
				)}

				{(images.length > 0 || draftChip) && (
					<div className="composer-attachments" id="imageAttachmentBar">
						{images.map((img, idx) => (
							<div key={`att-${idx}`} className="composer-att-chip">
								<img src={`data:${img.mimeType};base64,${img.data}`} alt={img.name || "图片"} />
								<span className="mono-sm">{img.name || "截图"}</span>
								<button
									type="button"
									className="btn-xs"
									title="移除图片"
									aria-label="移除图片"
									onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
								>
									×
								</button>
							</div>
						))}
						{draftChip && (
							<div className="composer-chip" title="草稿内容已载入输入框，可一键清除">
								<span>{draftChip}</span>
								<button type="button" className="btn-xs" onClick={clearDraft}>
									清除
								</button>
							</div>
						)}
					</div>
				)}

				{showSlashPopover && (
					<div className="autocomplete-popover" id="slashCommandMenu" role="listbox" aria-label="快捷命令">
						<div className="autocomplete-group-label">快捷命令</div>
						{slashMatches.length === 0 ? (
							<div className="autocomplete-empty">未找到匹配的快捷命令</div>
						) : (
							slashMatches.map((cmd, idx) => (
								<button
									key={cmd.command}
									type="button"
									role="option"
									aria-selected={idx === safeMenuIndex}
									className={`autocomplete-item${idx === safeMenuIndex ? " active" : ""}`}
									onMouseEnter={() => setMenuIndex(idx)}
									onMouseDown={(e) => {
										e.preventDefault();
										runSlashCommand(cmd);
									}}
								>
									<span className="autocomplete-item-icon" aria-hidden="true">
										/
									</span>
									<span className="autocomplete-item-title">{cmd.label}</span>
									<span className="autocomplete-item-desc">{cmd.desc}</span>
								</button>
							))
						)}
					</div>
				)}

				{showMentionPopover && (
					<div className="autocomplete-popover" id="fileMentionMenu" role="listbox" aria-label="工作区文件">
						<div className="autocomplete-group-label">工作区文件</div>
						{mentionMatches.length === 0 ? (
							<div className="autocomplete-empty">未找到匹配的工作区文件</div>
						) : (
							mentionMatches.map((f, idx) => (
								<button
									key={f.path}
									type="button"
									role="option"
									aria-selected={idx === safeMenuIndex}
									className={`autocomplete-item${idx === safeMenuIndex ? " active" : ""}`}
									onMouseEnter={() => setMenuIndex(idx)}
									onMouseDown={(e) => {
										e.preventDefault();
										applyFileMention(f.path);
									}}
								>
									<span className="autocomplete-item-icon" aria-hidden="true">
										@
									</span>
									<span className="autocomplete-item-title">{f.path}</span>
									<span className="autocomplete-item-desc">{f.size} B</span>
								</button>
							))
						)}
					</div>
				)}

				<textarea
					ref={textareaRef}
					id="promptInput"
					className="composer-input"
					value={input}
					disabled={!session}
					placeholder={placeholder}
					aria-label="消息输入"
					onChange={(e) => handleInputChange(e.target.value)}
					onPaste={handlePaste}
					onKeyDown={handleTextareaKeyDown}
				/>

				<div className="composer-toolbar">
					<div className="composer-toolbar-left">
						<ModelPickerPopover
							models={models}
							currentProvider={currentModel?.provider ?? null}
							currentModelId={currentModel?.id ?? null}
							onSelect={onSelectModel}
							onManageProviders={() => openSettings("providers")}
						/>

						<select
							id="roleProfileSelect"
							className="role-pill"
							style={{ maxWidth: 150 }}
							value={roleSelectValue}
							disabled={!session || isStreaming}
							title={roleTitle}
							aria-label="助手角色预设"
							onChange={(e) => onSelectRoleProfile(e.target.value)}
						>
							{roleOptions.map((rp) => (
								<option key={rp.id} value={rp.id} title={rp.description}>
									{rp.shortLabel}
								</option>
							))}
						</select>

						<select
							id="thinkingSelect"
							className="thinking-toggle"
							style={{ maxWidth: 128 }}
							value={thinkingLevel}
							disabled={isStreaming}
							title="切换思考深度"
							aria-label="思考深度"
							onChange={(e) => onSelectThinking(e.target.value as ThinkingLevel)}
						>
							{THINKING_OPTIONS.map((opt) => (
								<option key={opt.value} value={opt.value}>
									{opt.label}
								</option>
							))}
						</select>

						<button
							type="button"
							id="btnExecBackendBadge"
							className={`env-badge${execTone}`}
							disabled={!workspace}
							title={workspaceExecStatus?.summary || "配置工作区命令执行后端（Host / WSL / Docker）"}
							onClick={() => openSettings("workspace")}
						>
							{execBackendLabel}
						</button>
					</div>

					<div className="composer-toolbar-right">
						<button
							type="button"
							id="btnAttachImage"
							className="composer-attach-btn"
							title="添加截图或图片（支持 Ctrl+V 粘贴）"
							aria-label="添加截图或图片"
							disabled={!session}
							onClick={() => fileInputRef.current?.click()}
						>
							<svg
								width="15"
								height="15"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.8"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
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
							id="btnContextCompact"
							className={`ctx-meter${ctxLevelClass}`}
							style={{
								border: "none",
								background: "transparent",
								padding: 0,
								minWidth: 120,
								maxWidth: 176,
								textAlign: "left",
								cursor: session ? "pointer" : "default",
							}}
							disabled={!session}
							title={usageTooltip}
							aria-label={usageTooltip}
							onClick={onCompactSession}
						>
							<span className="ctx-meter-head">
								<span>上下文</span>
								<span>{clampedPct}%</span>
							</span>
							<span className="ctx-meter-track" style={{ display: "block" }}>
								<span
									className="ctx-meter-fill"
									style={{ display: "block", width: `${clampedPct}%` }}
								/>
							</span>
						</button>

						{isStreaming && (
							<button
								type="button"
								id="btnAbortGeneration"
								className="composer-stop-btn"
								title="停止生成"
								aria-label="停止生成"
								onClick={onAbort}
							>
								<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
									<rect x="1" y="1" width="8" height="8" rx="1.5" fill="currentColor" />
								</svg>
							</button>
						)}

						<button
							type="button"
							id="btnSendPrompt"
							className="composer-send-btn"
							disabled={!session || (!input.trim() && images.length === 0)}
							title={
								isStreaming
									? "飞行中插话纠偏 Steer（Enter 发送，Shift+Enter 换行）"
									: "发送（Enter 发送，Shift+Enter 换行）"
							}
							onClick={handleSubmit}
						>
							<svg
								width="13"
								height="13"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="M5 12h14" />
								<path d="M13 6l6 6-6 6" />
							</svg>
							{isStreaming ? "Steer 插话" : "发送"}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
});
