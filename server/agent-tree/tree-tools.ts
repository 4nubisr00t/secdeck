import { type ToolDefinition, defineTool } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { getOpsNodeById, getSubagentRunById, listSubagentRunsBySession } from "../db.js";
import {
	type SubagentRunnerDeps,
	getSubagentRunTranscript,
	launchNodeBranchSubagent,
	sendMessageToAgent,
} from "./node-launcher.js";
import {
	getActiveNode,
	getNodeRuntimeStats,
	interruptRegisteredAgent,
	listActiveNodes,
	setChildToolFactory,
} from "./node-registry.js";

function resolveTargetRunId(target: string): string | null {
	if (getSubagentRunById(target)) return target;
	const node = getOpsNodeById(target);
	if (node?.subagent_run_id) return node.subagent_run_id;
	const active = listActiveNodes().find((a) => a.nodeId === target || a.runId === target);
	return active?.runId ?? null;
}

function canonicalMode(mode: string): "spawn" | "fork" {
	return mode === "fork" ? "fork" : "spawn";
}

function renderHandleText(label: string, result: Awaited<ReturnType<typeof launchNodeBranchSubagent>>): string {
	if (!result.ok) return `[${label}] failed: ${result.error}`;
	if (result.status === "running") {
		return `Started background subagent ${result.runId} (label=${label}, mode=${canonicalMode(result.spawnMode)}, branch=${result.branchNodeId || "-"}, scope=${result.scopeId || "-"}, working_dir=${result.workingDir || "-"}).`;
	}
	return `[subagent ${result.runId} | ${label} | ${result.status}]\n${result.summary || result.error}`;
}

export function createSubagentTools(deps: SubagentRunnerDeps): ToolDefinition[] {
	const spawnTool = defineTool({
		name: "subagent_spawn",
		label: "Spawn Subagent",
		description:
			"派生独立上下文的并行子节点（默认后台）。适用于独立新目标、可并行子任务或高噪探索；board_scope='new' 开辟子作战室（Root 默认 new，depth>=1 默认 inherit），'inherit' 共享当前 Scope；越深可显式 new 继续开子房间；返回 agent_id/runId 供 send_message、peek_agent、interrupt_agent 使用。",
		parameters: Type.Object({
				label: Type.String({ description: "Short role/task label (e.g. clue-recon, exploit-a)." }),
				task: Type.String({ description: "Self-contained task prompt and exact deliverable expected." }),
				skill: Type.Optional(Type.String({ description: "Optional single primary Skill name pulled from SkillRegistry." })),
				skills: Type.Optional(
					Type.Array(Type.String(), {
						description: "可选：为该子节点绑定 1~3 个正交主战 Skill（硬上限 3，避免上下文稀释）；与单值 skill 参数兼容。",
					}),
				),
				model_tier: Type.Optional(Type.String({ description: "Optional model tier: strong | fast." })),
			provider: Type.Optional(Type.String({ description: "Optional provider override." })),
			model: Type.Optional(Type.String({ description: "Optional model id override." })),
			run_in_background: Type.Optional(
				Type.Boolean({ description: "Default true: launch in parallel and return handle immediately. false = wait synchronously." }),
			),
			board_scope: Type.Optional(
				Type.String({ description: "new（开辟子房间，独立 Scope）| inherit（共享当前 Scope）。Root 默认 new，子节点默认 inherit。" }),
			),
			scope_title: Type.Optional(Type.String({ description: "board_scope='new' 时子房间的标题（默认沿用 label）。" })),
			child_max_concurrency: Type.Optional(
				Type.Number({ description: "可选：给本次新开的子树设置并发上限（1..16）；沿子树继承 Math.min，且不可突破会话总上限。会话不限时也可传 1 将单容器战区强制串行。" }),
			),
			anchor_fact_id: Type.Optional(
				Type.String({ description: "可选：显式指定锚点 Fact ID（须属于当前父 Scope）；不传则自动取父节点最新 Fact，没有则诚实锚在父圆圈，绝不伪造空方框。" }),
			),
		}),
		async execute(_toolCallId, params, signal) {
			const result = await launchNodeBranchSubagent(deps, {
				label: params.label,
				role: params.label,
				task: params.task,
				skill: params.skill,
				skills: params.skills,
				model_tier: params.model_tier,
				provider: params.provider,
				model: params.model,
				spawnMode: "spawn",
				run_in_background: params.run_in_background !== false,
				async: params.run_in_background !== false,
				boardScope: params.board_scope,
				scope_title: params.scope_title,
				child_max_concurrency: params.child_max_concurrency,
				anchorFactId: params.anchor_fact_id ?? null,
				signal,
			});
			return {
				content: [{ type: "text" as const, text: renderHandleText(params.label, result) }],
				details: {
					ok: result.ok,
					runId: result.runId,
					agentId: result.runId,
					branchNodeId: result.branchNodeId,
					workingDir: result.workingDir ?? null,
					mode: canonicalMode(result.spawnMode),
					status: result.status,
					error: result.error,
				},
				...(result.ok ? {} : { isError: true }),
			};
		},
	}) as unknown as ToolDefinition;

	const forkTool = defineTool({
		name: "subagent_fork",
		label: "Fork Subagent",
		description:
			"从当前节点（Root 或运行中子代理）的 SessionManager 提取已完成且配平的 turn/end 前缀，派生继承上下文的分叉节点。同目标平行假设固定 board_scope='inherit'（共享父 Scope 因果图）；默认继承父模型以复用 KV Cache；可显式 model_tier='strong' 或 provider+model 升模/换模型。",
		parameters: Type.Object({
				label: Type.String({ description: "Short fork label (e.g. hypothesis-b)." }),
				direction: Type.String({ description: "The new branch direction/hypothesis to explore from the inherited prefix." }),
				skill: Type.Optional(Type.String({ description: "Optional single primary Skill name." })),
				skills: Type.Optional(
					Type.Array(Type.String(), {
						description: "可选：为该子节点绑定 1~3 个正交主战 Skill（硬上限 3，避免上下文稀释）；与单值 skill 参数兼容。",
					}),
				),
				model_tier: Type.Optional(Type.String({ description: "Optional model tier: strong | fast." })),
			provider: Type.Optional(Type.String({ description: "Optional provider override." })),
			model: Type.Optional(Type.String({ description: "Optional model id override." })),
			run_in_background: Type.Optional(Type.Boolean({ description: "Default true; false waits synchronously." })),
			anchor_fact_id: Type.Optional(
				Type.String({ description: "可选：显式指定锚点 Fact ID（须属于当前父 Scope）；不传则自动取父节点最新 Fact，没有则诚实锚在父圆圈。" }),
			),
		}),
		async execute(_toolCallId, params, signal) {
			const result = await launchNodeBranchSubagent(deps, {
				label: params.label,
				role: params.label,
				direction: params.direction,
				fork: true,
				spawnMode: "fork",
				skill: params.skill,
				skills: params.skills,
				model_tier: params.model_tier,
				provider: params.provider,
				model: params.model,
				run_in_background: params.run_in_background !== false,
				async: params.run_in_background !== false,
				anchorFactId: params.anchor_fact_id ?? null,
				signal,
			});
			return {
				content: [{ type: "text" as const, text: renderHandleText(params.label, result) }],
				details: {
					ok: result.ok,
					runId: result.runId,
					agentId: result.runId,
					branchNodeId: result.branchNodeId,
					workingDir: result.workingDir ?? null,
					mode: "fork",
					forkedFromRunId: result.forkedFromRunId ?? null,
					forkPrefixLen: result.forkPrefixLen ?? 0,
					provider: result.provider ?? null,
					model: result.model ?? null,
					status: result.status,
					error: result.error,
				},
				...(result.ok ? {} : { isError: true }),
			};
		},
	}) as unknown as ToolDefinition;

	const sendTool = defineTool({
		name: "send_message",
		label: "Send Message",
		description:
			"向直接子节点或直接父节点发送消息：运行中目标走 steer，已停稳/结束目标恢复其持久化 Pi 会话冷唤醒续跑（不重做已完成工作）。只返回接受状态，不等待回复。",
		parameters: Type.Object({
			agent_id: Type.String({ description: "Target runId/agentId, or parent id shown in your subagent envelope." }),
			message: Type.String({ description: "Concrete message/instruction; prefix [HELP] when reporting a blocker." }),
		}),
		async execute(_id, params): Promise<any> {
			const res = await sendMessageToAgent(deps, {
				agent_id: params.agent_id,
				message: params.message,
				from_run_id: deps.parentRunId ?? null,
			});
			if (!res.ok) {
				return {
					content: [{ type: "text" as const, text: `Message not delivered: ${res.error || "unknown target"}` }],
					details: { ok: false, error: res.error || "unknown target" },
					isError: true,
				};
			}
			return {
				content: [
					{
						type: "text" as const,
						text: `message delivered to agent ${params.agent_id} (${res.mode || "accepted"}${res.runId ? `, run=${res.runId}` : ""})`,
					},
				],
				details: { ...res, ok: true },
			};
		},
	}) as unknown as ToolDefinition;

	const interruptTool = defineTool({
		name: "interrupt_agent",
		label: "Interrupt Agent Turn",
		description:
			"仅中止目标当前轮次并保留其历史、邮箱和仍在运行的后代；目标之后可由 send_message 冷唤醒续跑。",
		parameters: Type.Object({
			agent_id: Type.String({ description: "Target runId/agentId or bound canvas node id." }),
		}),
		async execute(_id, params): Promise<any> {
			const res = await interruptRegisteredAgent(params.agent_id);
			if (!res.ok) {
				return {
					content: [{ type: "text" as const, text: `Agent not found: ${params.agent_id}` }],
					details: { ok: false, runId: null },
					isError: true,
				};
			}
			return {
				content: [{ type: "text" as const, text: `interrupt requested for agent ${res.runId || params.agent_id}` }],
				details: { ok: true, runId: res.runId, nodeId: res.nodeId, wasLive: res.wasLive },
			};
		},
	}) as unknown as ToolDefinition;

	const listTool = defineTool({
		name: "list_agents",
		label: "List Agents",
		description: "按稳定前序树列出调用方下方的子代理：[running|inactive]、mode、parent、depth、turns，并标记 ← you。",
		parameters: Type.Object({
			scope: Type.Optional(Type.String({ description: "children (default) | descendants" })),
		}),
		async execute(_id, params): Promise<any> {
			const scope = params.scope === "descendants" ? "descendants" : "children";
			const callerRunId = deps.parentRunId ?? null;
			const runs = listSubagentRunsBySession(deps.parentSessionId).sort((a, b) => a.started_at - b.started_at);
			const childrenByParent = new Map<string, typeof runs>();
			for (const r of runs) {
				const key = r.parent_run_id ?? "__root__";
				const arr = childrenByParent.get(key) ?? [];
				arr.push(r);
				childrenByParent.set(key, arr);
			}
			const lines: string[] = [];
			const callerStats = callerRunId ? getNodeRuntimeStats(callerRunId) : undefined;
			const callerRow = callerRunId ? getSubagentRunById(callerRunId) : undefined;
			if (callerRow) {
				const live = Boolean(getActiveNode(callerRow.id));
				lines.push(
					`${callerRow.id} [${live ? "running" : "inactive"}] — ${callerRow.role} mode=${canonicalMode(callerRow.spawn_mode)} parent=${callerRow.parent_run_id ?? "root"} depth=${callerRow.depth || 1} turns=${callerStats?.turns ?? 0} ← you`,
				);
			} else {
				lines.push(
					`root:${deps.parentSessionId} [running] — root mode=spawn parent=- depth=0 turns=0 ← you`,
				);
			}
			let visibleCount = 0;
			const walk = (parentKey: string, depthOffset: number) => {
				for (const run of childrenByParent.get(parentKey) ?? []) {
					const live = Boolean(getActiveNode(run.id));
					const stats = getNodeRuntimeStats(run.id);
					lines.push(
						`${"  ".repeat(depthOffset)}${run.id} [${live ? "running" : "inactive"}] — ${run.role} mode=${canonicalMode(run.spawn_mode)} parent=${run.parent_run_id ?? "root"} depth=${run.depth || 1} turns=${stats?.turns ?? 0}`,
					);
					visibleCount += 1;
					if (scope === "descendants") walk(run.id, depthOffset + 1);
				}
			};
			walk(callerRunId ?? "__root__", 1);
			return {
				content: [{ type: "text" as const, text: lines.join("\n") }],
				details: { scope, count: visibleCount, lines },
			};
		},
	}) as unknown as ToolDefinition;

	const peekTool = defineTool({
		name: "peek_agent",
		label: "Peek Agent Trace",
		description:
			"从节点持久化/活跃轨迹抽取最近 N 步压缩摘要：工具名、短参数、短结果、错误与 Token 消耗，不吐完整大日志。",
		parameters: Type.Object({
			agent_id: Type.String({ description: "Target agent/run id." }),
			last_n: Type.Optional(Type.Number({ description: "Recent steps to inspect (default 15, max 50)." })),
		}),
		async execute(_id, params): Promise<any> {
			const runId = resolveTargetRunId(params.agent_id);
			if (!runId) {
				return {
					content: [{ type: "text" as const, text: `Agent not found: ${params.agent_id}` }],
					details: { ok: false },
					isError: true,
				};
			}
			const transcript = getSubagentRunTranscript(runId);
			const stats = getNodeRuntimeStats(runId);
			const n = Math.min(50, Math.max(1, Math.floor(params.last_n ?? 15)));
			const recent = transcript.messages.slice(-n);
			const lines: string[] = [
				`peek ${runId} status=${getActiveNode(runId) ? "running" : "inactive"} turns=${stats?.turns ?? 0} tools=${stats?.toolCalls ?? 0} usage=in:${stats?.usage.inputTokens ?? 0}/out:${stats?.usage.outputTokens ?? 0}/cacheRead:${stats?.usage.cacheReadTokens ?? 0}`,
			];
			let step = Math.max(0, transcript.messages.length - recent.length);
			for (const m of recent) {
				step += 1;
				const content = String(m.content || "").replace(/\s+/g, " ").trim();
				if (m.toolCalls?.length) {
					for (const tc of m.toolCalls) {
						lines.push(`step ${step} CALL ${tc.name}: ${tc.argsText.replace(/\s+/g, " ").slice(0, 120)}`);
					}
				}
				if (content) {
					const role = m.role === "toolResult" ? `RESULT ${m.toolName || "tool"}${m.isError ? " ERROR" : ""}` : m.role.toUpperCase();
					lines.push(`step ${step} ${role}: ${content.slice(0, 180)}`);
				}
				if (step >= transcript.messages.length) break;
			}
			return {
				content: [{ type: "text" as const, text: lines.join("\n") }],
				details: { ok: true, runId, steps: recent.length, usage: stats?.usage ?? null },
			};
		},
	}) as unknown as ToolDefinition;

	return [spawnTool, forkTool, sendTool, interruptTool, listTool, peekTool];
}

// Register the child-tool builder in the neutral registry without importing it from node-launcher (zero cycle).
setChildToolFactory((deps: unknown) => createSubagentTools(deps as SubagentRunnerDeps));
