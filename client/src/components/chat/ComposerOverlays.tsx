import { AtSign, ChevronDown, Command, X } from "lucide-react";
import type { PromptImageAttachment, TodoItem, WorkspaceFileEntry } from "../../types";

export interface SlashCommandItem {
	command: string;
	label: string;
	desc: string;
	action: () => void;
}

export function ComposerTodoBar({
	todos,
	expanded,
	onToggle,
}: {
	todos: TodoItem[];
	expanded: boolean;
	onToggle: () => void;
}) {
	if (todos.length === 0) return null;
	const completedCount = todos.filter((t) => t.status === "completed").length;
	const currentTodo = todos.find((t) => t.status === "in_progress") || todos.find((t) => t.status === "pending");

	return (
		<div className="todo-status-bar" id="todoStatusBar">
			<button type="button" className="todo-status-header" aria-expanded={expanded} onClick={onToggle}>
				<span className="badge ok">
					任务 {completedCount}/{todos.length}
				</span>
				<span className="todo-current-text">
					{currentTodo
						? currentTodo.status === "in_progress"
							? currentTodo.activeForm
							: currentTodo.content
						: "全部步骤已完成"}
				</span>
				<span className="mono-sm" style={{ display: "inline-flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
					{expanded ? "收起" : "详情"}
					<ChevronDown
						size={12}
						strokeWidth={1.9}
						aria-hidden="true"
						style={{ transform: expanded ? "rotate(180deg)" : "none", transition: "transform 120ms ease" }}
					/>
				</span>
			</button>
			{expanded && (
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
	);
}

export function ComposerAttachmentsBar({
	images,
	draftChip,
	onRemoveImage,
	onClearDraft,
}: {
	images: PromptImageAttachment[];
	draftChip: string | null;
	onRemoveImage: (idx: number) => void;
	onClearDraft: () => void;
}) {
	if (images.length === 0 && !draftChip) return null;
	return (
		<div className="composer-attachments" id="imageAttachmentBar">
			{images.map((img, idx) => (
				<div key={`att-${idx}`} className="composer-att-chip">
					<img src={`data:${img.mimeType};base64,${img.data}`} alt={img.name || "图片"} />
					<span className="mono-sm">{img.name || "截图"}</span>
					<button type="button" className="btn-xs" title="移除图片" aria-label="移除图片" onClick={() => onRemoveImage(idx)}>
						<X size={11} strokeWidth={2.1} aria-hidden="true" />
					</button>
				</div>
			))}
			{draftChip && (
				<div className="composer-chip" title="草稿内容已载入输入框，可一键清除">
					<span>{draftChip}</span>
					<button type="button" className="btn-xs" onClick={onClearDraft}>
						<X size={11} strokeWidth={2.1} aria-hidden="true" />
						清除
					</button>
				</div>
			)}
		</div>
	);
}

export function ComposerAutocompleteMenus({
	showSlash,
	showMention,
	slashMatches,
	mentionMatches,
	activeIndex,
	onHoverIndex,
	onRunSlash,
	onApplyMention,
}: {
	showSlash: boolean;
	showMention: boolean;
	slashMatches: SlashCommandItem[];
	mentionMatches: WorkspaceFileEntry[];
	activeIndex: number;
	onHoverIndex: (idx: number) => void;
	onRunSlash: (cmd: SlashCommandItem) => void;
	onApplyMention: (filePath: string) => void;
}) {
	if (showSlash) {
		return (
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
							aria-selected={idx === activeIndex}
							className={`autocomplete-item${idx === activeIndex ? " active" : ""}`}
							onMouseEnter={() => onHoverIndex(idx)}
							onMouseDown={(e) => {
								e.preventDefault();
								onRunSlash(cmd);
							}}
						>
							<span className="autocomplete-item-icon" aria-hidden="true">
								<Command size={12} strokeWidth={1.9} />
							</span>
							<span className="autocomplete-item-title">{cmd.label}</span>
							<span className="autocomplete-item-desc">{cmd.desc}</span>
						</button>
					))
				)}
			</div>
		);
	}
	if (showMention) {
		return (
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
							aria-selected={idx === activeIndex}
							className={`autocomplete-item${idx === activeIndex ? " active" : ""}`}
							onMouseEnter={() => onHoverIndex(idx)}
							onMouseDown={(e) => {
								e.preventDefault();
								onApplyMention(f.path);
							}}
						>
							<span className="autocomplete-item-icon" aria-hidden="true">
								<AtSign size={12} strokeWidth={1.9} />
							</span>
							<span className="autocomplete-item-title">{f.path}</span>
							<span className="autocomplete-item-desc">{f.size} B</span>
						</button>
					))
				)}
			</div>
		);
	}
	return null;
}
