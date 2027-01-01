// Preflight for one-click MCP binding: resolves a recommended preset into the
// concrete command/args/env (or HTTP target) to persist and collects every
// runtime gap as human-readable `pending` messages. Leaf module: it only
// depends on probe-utils/mcp-portable/mcp-presets and never on toolpack-manager.ts.
import { expandPortablePath, resolvePortableCommand, type PortableCommandKind } from "../mcp-portable.js";
import type { McpPresetTemplate } from "../mcp-presets.js";
import {
	checkWslBridge,
	commandBasename,
	hasUnresolvedPlaceholder,
	isWslCommand,
	parseLoopbackTarget,
	probeTcpHostPort,
	serviceLabelForPort,
} from "./probe-utils.js";

export interface McpBindingPreflight {
	pending: string[];
	notes: string[];
	dbCommand: string | null;
	dbArgs: string[];
	expandedEnv: Record<string, string>;
}

/**
 * Resolves a template before anything is written to the database:
 * - stdio: picks the first resolvable candidate (primary then fallbacks), expands
 *   args/env, checks the WSL bridge, runtime deps and leftover placeholders.
 * - http: verifies the loopback port is listening when the port is known.
 *
 * Nothing here throws on a runtime gap; gaps are appended to `pending` so the
 * caller can persist the binding as unverified instead of pretending it connected.
 */
export async function prepareMcpBinding(
	template: McpPresetTemplate,
	runtimeEnv: NodeJS.ProcessEnv = process.env,
): Promise<McpBindingPreflight> {
	const pending: string[] = [];
	const notes: string[] = [];
	const pushPending = (message: string) => {
		if (!pending.includes(message)) pending.push(message);
	};

	let runtimeCommand: string | undefined;
	let runtimeKind: PortableCommandKind = "unresolved";
	let dbCommand: string | null = null;
	let dbArgs: string[] = [];
	let expandedEnv: Record<string, string> = {};

	if (template.transport === "stdio") {
		type Candidate = { command: string; args?: string[]; env?: Record<string, string>; description?: string };
		const candidates: Candidate[] = [];
		if (template.command) candidates.push({ command: template.command, args: template.args, env: template.env });
		for (const fallback of template.fallbacks ?? []) {
			if (fallback.command) {
				candidates.push({
					command: fallback.command,
					args: fallback.args,
					env: fallback.env ?? template.env,
					description: fallback.description,
				});
			}
		}

		let chosen: Candidate | undefined;
		for (let index = 0; index < candidates.length; index += 1) {
			const candidate = candidates[index];
			const resolution = resolvePortableCommand(candidate.command, runtimeEnv);
			if (resolution.kind === "unresolved") continue;
			chosen = candidate;
			runtimeKind = resolution.kind;
			runtimeCommand = resolution.command;
			if (index > 0) {
				notes.push(`主命令 ${template.command} 当前不可用，已回退到 ${candidate.command}`);
			}
			break;
		}

		if (!chosen) {
			const primary = template.command ?? template.name;
			runtimeKind = "unresolved";
			runtimeCommand = expandPortablePath(primary, runtimeEnv);
			chosen = candidates[0];
			if (primary.includes("/") || primary.includes("\\") || primary.startsWith("~")) {
				pushPending(
					`未找到 ${primary} 展开后的可执行文件；请安装 ${template.name} 或在 MCP 设置中手动填写路径`,
				);
			} else {
				pushPending(`未找到运行时 ${primary}，请安装并加入 PATH`);
			}
		}

		const commandTemplate = chosen?.command ?? template.command ?? "";
		dbCommand = expandPortablePath(commandTemplate, runtimeEnv);
		dbArgs = (chosen?.args ?? []).map((arg) => expandPortablePath(arg, runtimeEnv));
		expandedEnv = {};
		for (const [key, value] of Object.entries(chosen?.env ?? {})) {
			expandedEnv[key] = expandPortablePath(value, runtimeEnv);
		}

		if (runtimeKind === "builtin") {
			pushPending(
				`${template.name} 依赖 Handler 内置运行时（${dbCommand}），SecDeck 宿主无法直接启动；请在 Handler 中启用该服务，或改用本地可执行版本后在 MCP 设置中手动绑定`,
			);
		}

		if (runtimeKind === "resolved" && runtimeCommand && isWslCommand(commandTemplate)) {
			const wslPending = await checkWslBridge(runtimeCommand, dbArgs);
			for (const item of wslPending) pushPending(item);
		}

		// Runtime deps: skip the one that is the command itself.
		const ownBase = commandBasename(commandTemplate);
		for (const dep of template.requires ?? []) {
			if (commandBasename(dep) === ownBase) continue;
			const depResolution = resolvePortableCommand(dep, runtimeEnv);
			if (depResolution.kind === "unresolved") {
				pushPending(`未找到运行时 ${dep}，请安装并加入 PATH`);
			}
		}

		// Template placeholders that survived expansion (undefined env vars).
		for (const arg of dbArgs) {
			if (!hasUnresolvedPlaceholder(arg)) continue;
			const placeholder = arg.match(/%[A-Za-z_][A-Za-z0-9_]*%|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/)?.[0] ?? arg;
			const varName = placeholder.replace(/^[%$]\{?/, "").replace(/\}?$/, "").replace(/%$/, "");
			if (varName === "HANDLER_WEAPONS_DIR") {
				pushPending(
					`未设置环境变量 HANDLER_WEAPONS_DIR，无法定位 ${arg}；请设置该环境变量（指向含 mcp_triage_server.py 的目录），或在 MCP 设置中手动填写脚本路径`,
				);
			} else {
				pushPending(`参数 ${arg} 中的占位 ${placeholder} 未解析（环境变量 ${varName} 未设置）；请在 MCP 设置中手动填写`);
			}
		}
		for (const [key, value] of Object.entries(expandedEnv)) {
			if (hasUnresolvedPlaceholder(value)) {
				pushPending(`环境变量 ${key} 的值依赖未设置的占位（当前为 ${value}）；请设置对应环境变量后重新绑定或手动填写`);
			}
		}
	} else {
		const target = parseLoopbackTarget(template.url);
		const port = template.portHint ?? target?.port;
		const host = target?.host ?? "127.0.0.1";
		if (!template.url) {
			pushPending(`${template.name} 模板缺少 url，无法创建 HTTP 绑定`);
		} else if (port) {
			const listening = await probeTcpHostPort(host, port, 800);
			if (!listening) {
				const label = serviceLabelForPort(port, template.serviceName);
				pushPending(`请先启动 ${label} 并启用端口 ${port}（${host}:${port} 当前未监听）`);
			}
		}
	}

	return { pending, notes, dbCommand, dbArgs, expandedEnv };
}
