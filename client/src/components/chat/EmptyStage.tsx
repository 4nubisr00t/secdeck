import type { ModelInfo } from "../../types";

export interface EmptyStageProps {
	workspaceName: string;
	models: ModelInfo[];
	onOpenProviders: () => void;
	onPickStarter: (prompt: string) => void;
}

interface StarterPrompt {
	id: string;
	label: string;
	prompt: string;
}

const STARTER_PROMPTS: StarterPrompt[] = [
	{
		id: "scope",
		label: "梳理工作区与授权范围",
		prompt: "请先调用 ops_scope_get 确认当前授权范围，并概览当前工作区的目录结构与关键入口。",
	},
	{
		id: "source-audit",
		label: "审计源码中的高危风险点",
		prompt:
			"请基于当前挂载的只读源码，优先排查命令执行、SQL 注入、SSRF 与鉴权绕过等高危风险点，并给出精确的文件路径与行号。",
	},
	{
		id: "web-surface",
		label: "分析目标 Web 入口与认证面",
		prompt: "请对当前授权范围内的 Web 目标进行入口与认证面梳理，记录关键资产与可疑切入点，并同步到作战图谱。",
	},
	{
		id: "plan",
		label: "拆解当前任务为可执行步骤",
		prompt: "请把当前目标拆解为清晰的执行步骤，先列出需要确认的范围与信息，再逐步推进并记录关键结论。",
	},
];

export function EmptyStage({ workspaceName, models, onOpenProviders, onPickStarter }: EmptyStageProps) {
	const noReadyModel = models.every((m) => !m.hasAuth);

	return (
		<div className="empty-stage">
			<div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
				<h2 className="empty-stage-title">{workspaceName}</h2>
				<p className="empty-stage-sub">随时提问、分析代码或拆解复杂任务</p>
			</div>

			{noReadyModel && (
				<div className="setup-banner" role="status">
					<span className="setup-banner-icon" aria-hidden="true">
						<svg
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.9"
							strokeLinecap="round"
							strokeLinejoin="round"
						>
							<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
							<line x1="12" y1="9" x2="12" y2="13" />
							<line x1="12" y1="17" x2="12.01" y2="17" />
						</svg>
					</span>
					<span>尚未配置可用模型</span>
					<button type="button" className="setup-banner-link" onClick={onOpenProviders}>
						去配置供应商 →
					</button>
				</div>
			)}

			<div
				className="starter-list"
				style={{
					flexDirection: "row",
					flexWrap: "wrap",
					justifyContent: "center",
					maxWidth: "100%",
				}}
			>
				{STARTER_PROMPTS.map((starter) => (
					<button
						key={starter.id}
						type="button"
						className="starter-chip"
						style={{ width: "auto" }}
						onClick={() => onPickStarter(starter.prompt)}
					>
						<span>{starter.label}</span>
						<span className="starter-chip-arrow" aria-hidden="true">
							→
						</span>
					</button>
				))}
			</div>
		</div>
	);
}
