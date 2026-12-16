import type { ApprovalMode, Workspace } from "../../types";

interface SecuritySettingsTabProps {
	activeWorkspace: Workspace | null;
	onToggleMode: (mode: ApprovalMode) => void;
}

const GUARDRAILS: Array<{ title: string; desc: string }> = [
	{ title: "作用域边界拦截", desc: "scope.json 网段 / 域名严格拦截，越界目标请求直接阻断。" },
	{ title: "文件写入硬边界", desc: "write / edit 严格限制在工作区与只读源码边界内，绝不修改目标源码。" },
	{ title: "破坏性命令阻断", desc: "高危破坏性命令与 win32-bash-guard 强制阻断。" },
	{ title: "工具预算与熔断", desc: "单轮工具预算与连续报错熔断，避免失控循环与资源耗尽。" },
	{ title: "协议级 XSS 过滤", desc: "Markdown 协议级 XSS 过滤，阻断模型输出中的危险脚本注入。" },
	{ title: "自动敏感信息脱敏", desc: "log-redactor + pii-guard + secret-fingerprint 自动脱敏凭据与隐私。" },
];

function SectionIcon({ path }: { path: string }) {
	return (
		<span className="settings-section-icon">
			<svg
				width="14"
				height="14"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.7"
				strokeLinecap="round"
				strokeLinejoin="round"
				dangerouslySetInnerHTML={{ __html: path }}
			/>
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
		iconPath: string;
	}> = [
		{
			id: "supervised",
			title: "受控审批",
			subtitle: "supervised · 推荐默认",
			desc: "高危命令、文件写入与外部请求逐条确认；支持单次允许或本会话放行同类操作。",
			badge: "推荐",
			points: ["单次允许 / 本会话放行同类", "越界与高危请求立即阻断", "所有决策写入审计记录"],
			iconPath:
				'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>',
		},
		{
			id: "auto",
			title: "全自动放行",
			subtitle: "auto · 作用域内自动执行",
			desc: "仅在 scope.json 允许范围内自动执行；破坏性命令与只读源码边界仍强制拦截。",
			badge: "高效",
			points: ["作用域内目标自动执行", "破坏性命令强制阻断", "只读源码与工作区边界硬保护"],
			iconPath: '<path d="M13 2L4 14h7l-1 8 10-13h-7l0-7z"/>',
		},
	];

	return (
		<>
			<section className="settings-section-card" id="securityApprovalCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon path='<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>' />
						<span>审批策略与执行护栏</span>
					</div>
					<div className="settings-section-actions">
						<span className={`badge ${isAuto ? "ok" : "warn"}`}>
							{isAuto ? "全自动放行 auto" : "受控审批 supervised"}
						</span>
					</div>
				</div>
				<div className="settings-section-desc">
					选择当前工作区的工具执行审批策略。无论选择哪种模式，安全边界护栏始终强制生效，不会随审批模式关闭。
				</div>

				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
						gap: "12px",
					}}
				>
					{modeOptions.map((opt) => {
						const active = currentMode === opt.id;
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
											<svg
												width="14"
												height="14"
												viewBox="0 0 24 24"
												fill="none"
												stroke="currentColor"
												strokeWidth="1.7"
												strokeLinecap="round"
												strokeLinejoin="round"
												dangerouslySetInnerHTML={{ __html: opt.iconPath }}
											/>
										</span>
										<div style={{ minWidth: 0 }}>
											<div className="settings-row-title">{opt.title}</div>
											<div className="mono-sm">{opt.subtitle}</div>
										</div>
									</div>
									<span className={`badge ${active ? "ok" : ""}`}>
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
											style={{ color: "var(--text-secondary)" }}
										>
											· {point}
										</span>
									))}
								</div>
							</button>
						);
					})}
				</div>

				<div className="settings-section-desc">
					{activeWorkspace
						? `切换即时作用于当前工作区「${activeWorkspace.name}」；建议仅在受信任且范围明确的授权任务中使用自动放行。`
						: "请先选择工作区，再调整该工作区的审批策略。"}
				</div>
			</section>

			<section className="settings-section-card" id="securityGuardrailsCard">
				<div className="settings-section-head">
					<div className="settings-section-title">
						<SectionIcon path='<rect x="3" y="11" width="18" height="10" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>' />
						<span>安全边界与强制护栏</span>
					</div>
					<span className="badge ok">强制启用 · 不可关闭</span>
				</div>
				<div className="settings-section-desc">
					以下护栏在所有审批模式下强制生效，为授权测试提供 scope、文件、命令、上下文与敏感信息多层保护。
				</div>

				<div className="settings-section-body">
					{GUARDRAILS.map((item) => (
						<div key={item.title} className="settings-row">
							<div className="settings-row-main">
								<span className="settings-row-title">{item.title}</span>
								<span className="settings-row-desc">{item.desc}</span>
							</div>
							<span className="kb-row-status ok">
								<span className="status-dot ok" aria-hidden="true" />
								已启用
							</span>
						</div>
					))}
				</div>
			</section>
		</>
	);
}
