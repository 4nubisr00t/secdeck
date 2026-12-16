import { Check, CircleX, Eye, Gauge, Lock, Shield, ShieldCheck, Zap } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ApprovalMode, Workspace } from "../../types";

interface SecuritySettingsTabProps {
	activeWorkspace: Workspace | null;
	onToggleMode: (mode: ApprovalMode) => void;
}

const GUARDRAILS: Array<{ title: string; desc: string; icon: LucideIcon }> = [
	{
		title: "作用域边界拦截",
		desc: "scope.json 网段 / 域名严格拦截，越界目标请求直接阻断。",
		icon: Shield,
	},
	{
		title: "文件写入硬边界",
		desc: "write / edit 严格限制在工作区与只读源码边界内，绝不修改目标源码。",
		icon: Lock,
	},
	{
		title: "破坏性命令阻断",
		desc: "高危破坏性命令与 win32-bash-guard 强制阻断。",
		icon: CircleX,
	},
	{
		title: "工具预算与熔断",
		desc: "单轮工具预算与连续报错熔断，避免失控循环与资源耗尽。",
		icon: Gauge,
	},
	{
		title: "协议级 XSS 过滤",
		desc: "Markdown 协议级 XSS 过滤，阻断模型输出中的危险脚本注入。",
		icon: ShieldCheck,
	},
	{
		title: "自动敏感信息脱敏",
		desc: "log-redactor + pii-guard + secret-fingerprint 自动脱敏凭据与隐私。",
		icon: Eye,
	},
];

function SectionIcon({ icon: Icon }: { icon: LucideIcon }) {
	return (
		<span className="settings-section-icon">
			<Icon size={14} strokeWidth={1.65} aria-hidden="true" />
		</span>
	);
}

export function SecuritySettingsTab({ activeWorkspace, onToggleMode }: SecuritySettingsTabProps) {
	const currentMode: ApprovalMode = activeWorkspace?.approval_mode || "supervised";
	const isAuto = currentMode === "auto";

	const modeOptions: Array<{
		id: ApprovalMode;
		title: string;
		subtitle: string;
		desc: string;
		badge: string;
		points: string[];
		icon: LucideIcon;
	}> = [
		{
			id: "supervised",
			title: "受控审批",
			subtitle: "supervised · 推荐默认",
			desc: "高危操作逐条确认，支持单次允许或会话级放行。",
			badge: "推荐",
			points: ["单次允许 / 本会话放行同类", "越界与高危请求立即阻断", "所有决策写入审计记录"],
			icon: ShieldCheck,
		},
		{
			id: "auto",
			title: "全自动放行",
			subtitle: "auto · 作用域内自动执行",
			desc: "仅限 scope 范围内自动执行；破坏性命令与只读边界仍拦截。",
			badge: "高效",
			points: ["作用域内目标自动执行", "破坏性命令强制阻断", "只读源码与工作区边界硬保护"],
			icon: Zap,
		},
	];

	return (
		<>
			<section className="settings-section-card" id="securityApprovalCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={ShieldCheck} />
						<span>审批策略与执行护栏</span>
					</div>
					<div className="settings-section-actions">
						<span className={`badge ${isAuto ? "ok" : "warn"}`}>
							{isAuto ? "全自动放行 auto" : "受控审批 supervised"}
						</span>
					</div>
				</div>
				<div className="settings-section-desc">
					选择当前工作区的审批策略；无论采用哪种模式，安全护栏都会强制生效。
				</div>

				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
						gap: "12px",
					}}
				>
					{modeOptions.map((opt) => {
						const active = currentMode === opt.id;
						const ModeIcon = opt.icon;
						return (
							<button
								key={opt.id}
								type="button"
								id={`btnApproval${opt.id === "supervised" ? "Supervised" : "Auto"}`}
								aria-pressed={active}
								data-approval-mode={opt.id}
								disabled={!activeWorkspace}
								className="settings-section-card"
								style={{
									textAlign: "left",
									padding: "14px",
									gap: "10px",
									cursor: "pointer",
									borderColor: active ? "var(--accent)" : undefined,
									background: active ? "var(--accent-soft)" : undefined,
									boxShadow: active ? "0 0 0 1px var(--accent)" : undefined,
								}}
								onClick={() => {
									if (!active && activeWorkspace) onToggleMode(opt.id);
								}}
							>
								<div
									style={{
										display: "flex",
										alignItems: "flex-start",
										justifyContent: "space-between",
										gap: "8px",
									}}
								>
									<div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
										<span className="settings-section-icon">
											<ModeIcon size={14} strokeWidth={1.65} aria-hidden="true" />
										</span>
										<div style={{ minWidth: 0 }}>
											<div className="settings-row-title">{opt.title}</div>
											<div className="mono-sm">{opt.subtitle}</div>
										</div>
									</div>
									<span
										className={`badge ${active ? "ok" : ""}`}
										style={{ display: "inline-flex", alignItems: "center", gap: "4px", flexShrink: 0 }}
									>
										{active && <Check size={11} strokeWidth={1.65} aria-hidden="true" />}
										{active ? "当前策略" : opt.badge}
									</span>
								</div>

								<div className="settings-row-desc">{opt.desc}</div>

								<div
									style={{
										display: "flex",
										flexDirection: "column",
										gap: "4px",
										paddingTop: "8px",
										borderTop: "1px solid var(--border)",
									}}
								>
									{opt.points.map((point) => (
										<span
											key={point}
											className="mono-sm"
											style={{
												display: "inline-flex",
												alignItems: "center",
												gap: "5px",
												color: "var(--text-secondary)",
											}}
										>
											<Check
												size={11}
												strokeWidth={1.65}
												aria-hidden="true"
												style={{ color: "var(--green)", flexShrink: 0 }}
											/>
											{point}
										</span>
									))}
								</div>
							</button>
						);
					})}
				</div>

				<div className="settings-section-desc">
					{activeWorkspace
						? `即时作用于「${activeWorkspace.name}」；自动放行仅建议用于受信任的授权任务。`
						: "请先选择工作区，再调整该工作区的审批策略。"}
				</div>
			</section>

			<section className="settings-section-card" id="securityGuardrailsCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon icon={Lock} />
						<span>安全边界与强制护栏</span>
					</div>
					<span className="badge ok">强制启用 · 不可关闭</span>
				</div>
				<div className="settings-section-desc">
					所有审批模式下强制生效，覆盖作用域、文件、命令、上下文与敏感信息保护。
				</div>

				<div className="settings-section-body">
					{GUARDRAILS.map((item) => {
						const GuardIcon = item.icon;
						return (
							<div key={item.title} className="settings-row">
								<div className="settings-row-main">
									<span
										className="settings-row-title"
										style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
									>
										<GuardIcon
											size={13}
											strokeWidth={1.65}
											aria-hidden="true"
											style={{ color: "var(--accent)", flexShrink: 0 }}
										/>
										{item.title}
									</span>
									<span className="settings-row-desc">{item.desc}</span>
								</div>
								<span className="kb-row-status ok">
									<span className="status-dot ok" aria-hidden="true" />
									已启用
								</span>
							</div>
						);
					})}
				</div>
			</section>
		</>
	);
}
