import { useEffect } from "react";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";

export function QuickStartGuideModal() {
	const guideOpen = useWorkbenchStore((s) => s.guideOpen);
	const closeGuide = useWorkbenchStore((s) => s.closeGuide);
	const openSettings = useWorkbenchStore((s) => s.openSettings);
	const openOps = useWorkbenchStore((s) => s.openOps);
	const togglePanel = useWorkbenchStore((s) => s.togglePanel);

	useEffect(() => {
		if (!guideOpen) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				closeGuide();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [guideOpen, closeGuide]);

	if (!guideOpen) return null;

	return (
		<div
			className="modal-backdrop"
			id="quickStartGuideBackdrop"
			onClick={(e) => {
				if (e.target === e.currentTarget) closeGuide();
			}}
		>
			<div className="modal-card guide-modal" id="quickStartGuideModal" role="dialog" aria-modal="true" aria-label="SecDeck 上手指南">
				<div className="modal-header">
					<div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
						<h3 style={{ margin: 0 }}>SecDeck 上手指南与核心概念</h3>
						<span className="badge ok">v0.2</span>
					</div>
					<button type="button" id="btnCloseGuideModal" className="btn-xs" onClick={closeGuide}>
						关闭 (Esc)
					</button>
				</div>

				<div className="guide-modal-body">
					<section style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
						<div className="onboarding-section-title">
							<span>一、四步跑通一次安全评估</span>
						</div>
						<div className="guide-grid">
							<div className="guide-concept-card">
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
									<strong>1. 配置模型供应商与分层路由</strong>
									<button
										type="button"
										className="btn-xs"
										onClick={() => {
											closeGuide();
											openSettings("providers");
										}}
									>
										打开配置
									</button>
								</div>
								<p>填入至少一个大模型 API 密钥并勾选启用模型；可选配 reasoning（复杂审计）与 fast（验证/报告）分层模型。</p>
							</div>

							<div className="guide-concept-card">
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
									<strong>2. 划定授权目标边界 (scope.json)</strong>
									<button
										type="button"
										className="btn-xs"
										onClick={() => {
											closeGuide();
											openOps("manage");
										}}
									>
										打开范围
									</button>
								</div>
								<p>在作战图谱设定允许域名/IP 与禁止列表，所有网络命令与 http_inspect 请求均受 scope.json 强制校验。</p>
							</div>

							<div className="guide-concept-card">
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
									<strong>3. 选择执行后端与按需工具</strong>
									<button
										type="button"
										className="btn-xs"
										onClick={() => {
											closeGuide();
											openSettings("workspace");
										}}
									>
										设置环境
									</button>
								</div>
								<p>工作区可切换 宿主机 / WSL2 (Kali) / Docker 容器，按需挂载只读源码目录，并在侧栏打开所需能力包与 MCP。</p>
							</div>

							<div className="guide-concept-card">
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
									<strong>4. 选定执行角色并跟踪作战图谱</strong>
									<button
										type="button"
										className="btn-xs"
										onClick={() => {
											closeGuide();
											openOps("all");
										}}
									>
										查看图谱
									</button>
								</div>
								<p>在底部输入栏选择角色（通用/Web/白盒/小程序/移动/验证）下发任务，Agent 会同步更新资产、切入点、漏洞与阶段报告节点。</p>
							</div>
						</div>
					</section>

					<section style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
						<div className="onboarding-section-title">
							<span>二、核心概念辨析（分别用来做什么）</span>
						</div>
						<div className="guide-grid">
							<div className="guide-concept-card">
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
									<strong>能力包 (Toolpacks) — 模块化硬能力</strong>
									<button
										type="button"
										className="btn-xs"
										onClick={() => {
											closeGuide();
											togglePanel("toolpacks");
										}}
									>
										打开能力包
									</button>
								</div>
								<p>面向具体领域的一组真实工具函数 + 本机环境/端口探测（如编解码 codec_*、http_inspect、WMPF 端点、adb/jadx/IDA 探测）。</p>
							</div>

							<div className="guide-concept-card">
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
									<strong>技能包 (Skills) — 领域方法论文档</strong>
									<button
										type="button"
										className="btn-xs"
										onClick={() => {
											closeGuide();
											togglePanel("skills");
										}}
									>
										管理技能
									</button>
								</div>
								<p>按工作区按需启停的领域知识与作业剧本（如 Kali 渗透、CVE 检查清单），教 Agent 怎么打，建议只开当前任务相关分组。</p>
							</div>

							<div className="guide-concept-card">
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
									<strong>MCP 服务 — 外部进程工具扩展</strong>
									<button
										type="button"
										className="btn-xs"
										onClick={() => {
											closeGuide();
											togglePanel("mcp");
										}}
									>
										管理 MCP
									</button>
								</div>
								<p>连接外部 stdio 或 HTTP MCP 服务（如 WMPF 小程序工作台、IDA Pro MCP），并可细粒度禁用单个高噪音工具节省上下文。</p>
							</div>

							<div className="guide-concept-card">
								<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
									<strong>执行角色 (Role Profiles) — 会话视角与路由</strong>
								</div>
								<p>为当前会话或子代理叠加专精行为约束与模型分层路由（例如白盒审计强制只读追踪行号，验证角色侧重最小化 PoC 复核）。</p>
							</div>
						</div>
					</section>

					<section style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
						<div className="onboarding-section-title">
							<span>三、常用快捷指令与热键</span>
						</div>
						<div className="guide-shortcut-list">
							<div className="guide-shortcut-item">
								<code>/ops</code>
								<span>切换独立作战图谱面板</span>
							</div>
							<div className="guide-shortcut-item">
								<code>/toolpacks</code>
								<span>打开模块化能力包中心</span>
							</div>
							<div className="guide-shortcut-item">
								<code>/skills · /mcp · /kb</code>
								<span>快速打开技能 / MCP / 知识库</span>
							</div>
							<div className="guide-shortcut-item">
								<code>/terminal · /browser</code>
								<span>打开嵌入式 PTY 终端 / 浏览器</span>
							</div>
							<div className="guide-shortcut-item">
								<code>@文件名</code>
								<span>在输入框引用工作区文件</span>
							</div>
							<div className="guide-shortcut-item">
								<code>Ctrl+V · Ctrl+F</code>
								<span>粘贴截图发送 / 会内输出检索</span>
							</div>
						</div>
					</section>
				</div>
			</div>
		</div>
	);
}
