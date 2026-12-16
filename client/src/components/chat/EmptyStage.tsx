import {
	ArrowRight,
	BookOpen,
	Crosshair,
	ListChecks,
	Radar,
	ScanSearch,
	ShieldCheck,
	TriangleExclamationPoint,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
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
	desc: string;
	prompt: string;
	icon: LucideIcon;
	toneClass?: string;
}

const STARTER_PROMPTS: StarterPrompt[] = [
	{
		id: "scope",
		label: "梳理授权范围",
		desc: "确认工作区边界与目录入口",
		prompt: "请先调用 ops_scope_get 确认当前授权范围，并概览当前工作区的目录结构与关键入口。",
		icon: Radar,
	},
	{
		id: "source-audit",
		label: "审计源码风险",
		desc: "定位命令执行、SQLi 与鉴权绕过",
		prompt:
			"请基于当前挂载的只读源码，优先排查命令执行、SQL 注入、SSRF 与鉴权绕过等高危风险点，并给出精确的文件路径与行号。",
		icon: ScanSearch,
		toneClass: "is-amber",
	},
	{
		id: "web-surface",
		label: "分析 Web 攻击面",
		desc: "梳理入口与认证面并同步图谱",
		prompt: "请对当前授权范围内的 Web 目标进行入口与认证面梳理，记录关键资产与可疑切入点，并同步到作战图谱。",
		icon: Crosshair,
		toneClass: "is-cyan",
	},
	{
		id: "plan",
		label: "拆解执行步骤",
		desc: "把目标拆成可验证的推进计划",
		prompt: "请把当前目标拆解为清晰的执行步骤，先列出需要确认的范围与信息，再逐步推进并记录关键结论。",
		icon: ListChecks,
		toneClass: "is-green",
	},
];

export function EmptyStage({ workspaceName, models, onOpenProviders, onPickStarter }: EmptyStageProps) {
	const openGuide = useWorkbenchStore((s) => s.openGuide);
	const noReadyModel = models.every((m) => !m.hasAuth);

	return (
		<div className="empty-stage">
			<div className="empty-stage-mark" aria-hidden="true">
				<ShieldCheck size={22} strokeWidth={1.7} />
			</div>

			<h2 className="empty-stage-title">{workspaceName}</h2>
			<p className="empty-stage-sub">定位、验证、沉淀 —— 让每一次安全研究都有迹可循</p>

			{noReadyModel && (
				<div className="setup-banner" role="status">
					<span className="setup-banner-icon" aria-hidden="true">
						<TriangleExclamationPoint size={14} strokeWidth={1.9} />
					</span>
					<span>尚未配置可用模型</span>
					<button type="button" className="setup-banner-link" onClick={onOpenProviders}>
						去配置供应商 →
					</button>
					<span aria-hidden="true">·</span>
					<button
						type="button"
						className="setup-banner-link"
						data-testid="empty-stage-banner-guide"
						onClick={openGuide}
					>
						查看上手指南
					</button>
				</div>
			)}

			<div className="starter-grid">
				{STARTER_PROMPTS.map((starter) => {
					const Icon = starter.icon;
					return (
						<button
							key={starter.id}
							type="button"
							className={`starter-card${starter.toneClass ? ` ${starter.toneClass}` : ""}`}
							title={starter.prompt}
							onClick={() => onPickStarter(starter.prompt)}
						>
							<span className="starter-card-icon" aria-hidden="true">
								<Icon size={14} strokeWidth={1.8} />
							</span>
							<span className="starter-card-body">
								<span className="starter-card-title">{starter.label}</span>
								<span className="starter-card-desc">{starter.desc}</span>
							</span>
							<ArrowRight
								className="starter-card-arrow"
								size={14}
								strokeWidth={1.8}
								aria-hidden="true"
							/>
						</button>
					);
				})}
			</div>

			<div
				className="empty-stage-guide-bar"
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					flexWrap: "wrap",
					gap: 8,
					marginTop: 4,
				}}
			>
				<span className="mono-sm" style={{ color: "var(--text-muted)" }}>
					第一次使用 SecDeck？
				</span>
				<button
					type="button"
					className="btn-secondary btn-sm"
					data-testid="empty-stage-open-guide"
					onClick={openGuide}
				>
					<BookOpen size={13} strokeWidth={1.8} aria-hidden="true" />
					查看上手指南
				</button>
			</div>
		</div>
	);
}
