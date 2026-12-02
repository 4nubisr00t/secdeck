import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
	content: string;
	activeForm: string;
	status: TodoStatus;
}

const VALID_STATUSES = new Set<string>(["pending", "in_progress", "completed"]);

function normalizeTodoItem(raw: unknown): TodoItem | null {
	if (!raw || typeof raw !== "object") return null;
	const item = raw as Record<string, unknown>;
	if (typeof item.content === "string" && typeof item.activeForm === "string" && VALID_STATUSES.has(String(item.status))) {
		return {
			content: item.content,
			activeForm: item.activeForm,
			status: item.status as TodoStatus,
		};
	}
	if (typeof item.text === "string" && typeof item.done === "boolean") {
		return {
			content: item.text,
			activeForm: item.text,
			status: item.done ? "completed" : "pending",
		};
	}
	return null;
}

export function extractLatestTodosFromMessages(messages: unknown[]): TodoItem[] {
	if (!Array.isArray(messages)) return [];
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i] as Record<string, unknown> | null;
		if (!msg || typeof msg !== "object") continue;
		if (msg.role === "toolResult" && (msg.toolName === "todo_write" || msg.toolName === "TodoWrite")) {
			const details = msg.details as Record<string, unknown> | undefined;
			if (details && Array.isArray(details.todos)) {
				return details.todos
					.map(normalizeTodoItem)
					.filter((x): x is TodoItem => x !== null);
			}
		}
	}
	return [];
}

export function createTodoTool(emit: (event: unknown) => void): ToolDefinition {
	return defineTool({
		name: "todo_write",
		label: "任务清单 (TodoWrite)",
		description:
			"Manage the session todo list for multi-step penetration test / audit workflows. Each call replaces the entire list.",
		parameters: Type.Object({
			todos: Type.Array(
				Type.Object({
					content: Type.String({ description: "Static description of the step" }),
					activeForm: Type.String({ description: "Active progress text shown while in_progress" }),
					status: Type.Union([
						Type.Literal("pending"),
						Type.Literal("in_progress"),
						Type.Literal("completed"),
					]),
				}),
				{ description: "Full replacement todo list" },
			),
		}),
		async execute(_toolCallId, params) {
			const normalized = (Array.isArray(params.todos) ? params.todos : [])
				.map(normalizeTodoItem)
				.filter((x): x is TodoItem => x !== null);
			let completed = 0;
			let inProgress = 0;
			let pending = 0;
			for (const item of normalized) {
				if (item.status === "completed") completed++;
				else if (item.status === "in_progress") inProgress++;
				else pending++;
			}

			emit({ type: "todo_updated", todos: normalized });

			const summary =
				normalized.length === 0
					? "已清空任务清单。"
					: `已更新任务清单：共 ${normalized.length} 项（已完成 ${completed} / 进行中 ${inProgress} / 待办 ${pending}）。`;

			return {
				content: [{ type: "text" as const, text: summary }],
				details: { todos: normalized },
			};
		},
	});
}
