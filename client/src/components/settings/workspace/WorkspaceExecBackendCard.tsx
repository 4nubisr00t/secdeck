import { useEffect, useState } from "react";
import { Boxes, Cpu, FlaskConical, Monitor, Play, RefreshCw, Save, Square, Terminal, Trash } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api } from "../../../api";
import { useWorkbenchStore } from "../../../stores/useWorkbenchStore";
import type { ExecBackendType, Workspace } from "../../../types";

export function WorkspaceExecBackendCard({ activeWorkspace }: { activeWorkspace: Workspace | null }) {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const execEnv = useWorkbenchStore((s) => s.execEnv);
	const workspaceExecStatus = useWorkbenchStore((s) => s.workspaceExecStatus);
	const setWorkspaces = useWorkbenchStore((s) => s.setWorkspaces);
	const setExecEnv = useWorkbenchStore((s) => s.setExecEnv);
	const setWorkspaceExecStatus = useWorkbenchStore((s) => s.setWorkspaceExecStatus);
	const refreshExecutionState = useWorkbenchStore((s) => s.refreshExecutionState);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [execBackend, setExecBackend] = useState<ExecBackendType>("host");
	const [execWslDistro, setExecWslDistro] = useState("kali-linux");
	const [execWslWorkdir, setExecWslWorkdir] = useState("");
	const [execDockerContainer, setExecDockerContainer] = useState("");
	const [execDockerImage, setExecDockerImage] = useState("kalilinux/kali-rolling");
	const [execDockerWorkdir, setExecDockerWorkdir] = useState("/workspace");
	const [execDockerNetwork, setExecDockerNetwork] = useState<"bridge" | "host" | "none">("bridge");
	const [execMountWorkspace, setExecMountWorkspace] = useState(true);
	const [execMountSourceRo, setExecMountSourceRo] = useState(true);
	const [execBusy, setExecBusy] = useState(false);
	const [execTestResult, setExecTestResult] = useState<{ ok: boolean; exitCode: number | null; output: string; durationMs: number } | null>(null);

	useEffect(() => {
		if (!workspaceExecStatus) return;
		setExecBackend(workspaceExecStatus.backend || "host");
		setExecWslDistro(workspaceExecStatus.config.wslDistro || "kali-linux");
		setExecWslWorkdir(workspaceExecStatus.config.wslWorkdir || "");
		setExecDockerContainer(workspaceExecStatus.config.dockerContainer || "");
		setExecDockerImage(workspaceExecStatus.config.dockerImage || "kalilinux/kali-rolling");
		setExecDockerWorkdir(workspaceExecStatus.config.dockerWorkdir || "/workspace");
		setExecDockerNetwork(workspaceExecStatus.config.dockerNetwork || "bridge");
		setExecMountWorkspace(workspaceExecStatus.config.mountWorkspace !== false);
		setExecMountSourceRo(workspaceExecStatus.config.mountTargetSourceRo !== false);
		setExecTestResult(null);
	}, [workspaceExecStatus, activeWsId]);

	useEffect(() => {
		if (!execEnv || (execEnv.platform === "win32" && !execEnv.wslAvailable)) {
			void refreshExecutionState();
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [activeWsId]);

	const execConfig = {
		wslDistro: execWslDistro,
		wslWorkdir: execWslWorkdir,
		dockerContainer: execDockerContainer,
		dockerImage: execDockerImage,
		dockerWorkdir: execDockerWorkdir,
		dockerNetwork: execDockerNetwork,
		mountWorkspace: execMountWorkspace,
		mountTargetSourceRo: execMountSourceRo,
	};

	async function handleRefreshExecEnv() {
		setExecBusy(true);
		try {
			await refreshExecutionState();
			showToast("已刷新本地 WSL2 / Docker 环境状态");
		} finally {
			setExecBusy(false);
		}
	}

	async function handleContainerAction(action: "start" | "stop" | "remove") {
		if (!activeWorkspace) return;
		setExecBusy(true);
		try {
			if (action === "start") {
				await api.updateWorkspaceExecution(activeWorkspace.id, { backend: execBackend, config: execConfig });
			}
			const res = await api.manageWorkspaceContainer(activeWorkspace.id, action);
			setExecEnv(res.env);
			setWorkspaceExecStatus(res.status);
			showToast(res.message);
		} catch (err) {
			showToast(`容器操作失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setExecBusy(false);
		}
	}

	async function handleTestExecBackend() {
		if (!activeWorkspace) return;
		setExecBusy(true);
		try {
			const saved = await api.updateWorkspaceExecution(activeWorkspace.id, { backend: execBackend, config: execConfig });
			setWorkspaces((prev) => prev.map((w) => (w.id === activeWorkspace.id ? saved.workspace : w)));
			setWorkspaceExecStatus(saved.status);
			const testRes = await api.testWorkspaceExecution(activeWorkspace.id);
			setExecTestResult(testRes.result);
			showToast(testRes.result.ok ? `连通性测试通过 (${testRes.result.durationMs}ms)` : "连通性测试未通过");
		} catch (err) {
			showToast(`测试失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setExecBusy(false);
		}
	}

	async function handleSaveExecBackend() {
		if (!activeWorkspace) return;
		setExecBusy(true);
		try {
			const res = await api.updateWorkspaceExecution(activeWorkspace.id, { backend: execBackend, config: execConfig });
			setWorkspaces((prev) => prev.map((w) => (w.id === activeWorkspace.id ? res.workspace : w)));
			setWorkspaceExecStatus(res.status);
			showToast(`执行后端已保存：${res.status.summary}`);
		} catch (err) {
			showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setExecBusy(false);
		}
	}

	const wslStatus = execEnv?.wslAvailable ? `可用 (${execEnv.wslDistros.join(", ") || "kali-linux"})` : "不可用";
	const dockerStatus = execEnv?.dockerAvailable
		? `${execEnv.dockerVersion}${execEnv.dockerContainers.length > 0 ? ` · ${execEnv.dockerContainers.length} 个容器` : ""}`
		: "未检测到";

	const backendCards: Array<{ id: ExecBackendType; label: string; icon: LucideIcon; hint: string; status: string; available: boolean }> = [
		{ id: "host", label: "Host 宿主机", icon: Monitor, hint: "本机 PowerShell / Shell 直接执行", status: execEnv?.platform ? `本机环境 · ${execEnv.platform}` : "本机环境可用", available: true },
		{ id: "wsl", label: "WSL2 Linux", icon: Terminal, hint: `发行版 ${execEnv?.wslDistros[0] || "kali-linux"}`, status: wslStatus, available: Boolean(execEnv?.wslAvailable) },
		{ id: "docker", label: "Docker 容器", icon: Boxes, hint: "持久化隔离沙箱 · 可托管启停", status: dockerStatus, available: Boolean(execEnv?.dockerAvailable) },
	];

	return (
		<section className="settings-section-card" id="workspaceExecBackendCard">
			<div className="settings-section-head">
				<div className="settings-section-title">
					<span className="settings-section-icon"><Cpu size={14} strokeWidth={1.65} aria-hidden="true" /></span>
					<span>执行后端 (Execution Backend)</span>
				</div>
				<div className="settings-section-actions">
					<span className={`badge ${workspaceExecStatus?.ready ? "ok" : "warn"}`}>{workspaceExecStatus?.summary || "未探测"}</span>
					<button type="button" id="btnRefreshExecEnv" className="btn-xs" disabled={execBusy} onClick={() => void handleRefreshExecEnv()}>
						<RefreshCw size={12} strokeWidth={1.65} aria-hidden="true" />重新探测
					</button>
				</div>
			</div>

			<div className="settings-section-body">
				<div className="settings-section-desc">选择命令路由目标；探针实时反馈 WSL2 与 Docker 就绪状态。</div>

				<div id="wsExecBackendSelect" role="radiogroup" aria-label="命令路由目标" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-2.5">
					{backendCards.map((card) => {
						const selected = execBackend === card.id;
						const BackendIcon = card.icon;
						return (
							<button
								key={card.id}
								type="button"
								role="radio"
								aria-checked={selected}
								data-exec-backend={card.id}
								disabled={execBusy || !activeWorkspace}
								className="settings-section-card cursor-pointer gap-1.5 p-3 text-left"
								style={{
									borderColor: selected ? "var(--accent-gold)" : undefined,
									background: selected ? "var(--accent-soft)" : undefined,
								}}
								onClick={() => setExecBackend(card.id)}
							>
								<div className="flex items-center justify-between gap-2">
									<strong className="inline-flex min-w-0 items-center gap-1.5 text-[12.5px]">
										<BackendIcon size={14} strokeWidth={1.65} aria-hidden="true" className="shrink-0 text-gold" />
										<span className="truncate">{card.label}</span>
									</strong>
									<span className={`status-dot ${card.available ? "ok" : "warn"}`} />
								</div>
								<div className="mono-sm">{card.hint}</div>
								<div className="mono-sm" style={{ color: card.available ? "var(--green)" : "var(--amber)" }}>{card.status}</div>
							</button>
						);
					})}
				</div>

				{execBackend === "wsl" && (
					<div className="flex flex-wrap gap-2.5">
						<label className="form-field min-w-[180px] flex-1">
							<span>WSL2 发行版</span>
							<select id="execWslDistroSelect" className="select-control" value={execWslDistro} onChange={(e) => setExecWslDistro(e.target.value)}>
								{Array.from(new Set([execWslDistro, ...(execEnv?.wslDistros || ["kali-linux"])])).map((d) => (
									<option key={d} value={d}>{d}</option>
								))}
							</select>
						</label>
						<label className="form-field min-w-[220px] flex-[2]">
							<span>Linux 工作目录（留空则自动映射当前工作区）</span>
							<input id="execWslWorkdirInput" className="input-control" value={execWslWorkdir} onChange={(e) => setExecWslWorkdir(e.target.value)} placeholder="可选，例如 ~/pentest-workspace" />
						</label>
					</div>
				)}

				{execBackend === "docker" && (
					<div className="flex flex-col gap-2.5">
						<div className="flex flex-wrap gap-2.5">
							<label className="form-field min-w-[170px] flex-1">
								<span>容器名称</span>
								<input id="execDockerContainerInput" className="input-control" value={execDockerContainer} onChange={(e) => setExecDockerContainer(e.target.value)} placeholder="secdeck-default-lab" />
							</label>
							<label className="form-field min-w-[170px] flex-1">
								<span>绑定已有容器（可选）</span>
								<select
									id="execDockerExistingSelect"
									className="select-control"
									value=""
									onChange={(e) => {
										const picked = execEnv?.dockerContainers.find((c) => c.name === e.target.value);
										if (!picked) return;
										setExecDockerContainer(picked.name);
										setExecDockerImage(picked.image);
									}}
								>
									<option value="">从本机容器列表填入...</option>
									{(execEnv?.dockerContainers || []).map((c) => (
										<option key={c.name} value={c.name}>{c.name} ({c.state} / {c.image})</option>
									))}
								</select>
							</label>
							<label className="form-field min-w-[170px] flex-1">
								<span>镜像名称</span>
								<input id="execDockerImageInput" className="input-control" value={execDockerImage} onChange={(e) => setExecDockerImage(e.target.value)} placeholder="kalilinux/kali-rolling" />
							</label>
						</div>

						<div className="flex flex-wrap items-end gap-2.5">
							<label className="form-field min-w-[160px] flex-1">
								<span>容器内工作目录</span>
								<input id="execDockerWorkdirInput" className="input-control" value={execDockerWorkdir} onChange={(e) => setExecDockerWorkdir(e.target.value)} placeholder="/workspace" />
							</label>
							<label className="form-field w-[140px]">
								<span>网络模式</span>
								<select id="execDockerNetworkSelect" className="select-control" value={execDockerNetwork} onChange={(e) => setExecDockerNetwork(e.target.value as "bridge" | "host" | "none")}>
									<option value="bridge">bridge (默认)</option>
									<option value="host">host</option>
									<option value="none">none (断网隔离)</option>
								</select>
							</label>
							<label className="mono-sm flex items-center gap-1 pb-1.5">
								<input type="checkbox" checked={execMountWorkspace} onChange={(e) => setExecMountWorkspace(e.target.checked)} />
								挂载工作区目录
							</label>
							<label className="mono-sm flex items-center gap-1 pb-1.5">
								<input type="checkbox" checked={execMountSourceRo} onChange={(e) => setExecMountSourceRo(e.target.checked)} />
								只读挂载源码至 /target-src
							</label>
						</div>

						<div className="flex flex-wrap items-center gap-2">
							<button type="button" id="btnDockerStart" className="btn-secondary" disabled={execBusy || !activeWorkspace || !execEnv?.dockerAvailable} onClick={() => void handleContainerAction("start")}>
								<Play size={13} strokeWidth={1.65} aria-hidden="true" />启动 / 创建容器
							</button>
							<button type="button" id="btnDockerStop" className="btn-xs" disabled={execBusy || !activeWorkspace || workspaceExecStatus?.containerState !== "running"} onClick={() => void handleContainerAction("stop")}>
								<Square size={11} strokeWidth={1.65} aria-hidden="true" />停止容器
							</button>
							<button type="button" id="btnDockerRemove" className="btn-xs text-carmine" disabled={execBusy || !activeWorkspace || workspaceExecStatus?.containerState === "missing" || !workspaceExecStatus?.containerManaged} title="出于安全保护，仅允许销毁由 SecDeck 创建并托管的容器" onClick={() => void handleContainerAction("remove")}>
								<Trash size={12} strokeWidth={1.65} aria-hidden="true" />删除托管容器
							</button>
							{workspaceExecStatus?.containerState && (
								<span className="mono-sm ml-auto">
									容器状态：{workspaceExecStatus.containerState}{workspaceExecStatus.containerManaged ? " · 托管" : " · 非托管"}
								</span>
							)}
						</div>
					</div>
				)}

				<div className="flex flex-wrap justify-end gap-2 border-t border-border pt-2">
					<button type="button" id="btnTestExecBackend" className="btn-secondary" disabled={execBusy || !activeWorkspace} onClick={() => void handleTestExecBackend()}>
						<FlaskConical size={13} strokeWidth={1.65} aria-hidden="true" />测试连通性
					</button>
					<button type="button" id="btnSaveExecBackend" className="btn-primary" disabled={execBusy || !activeWorkspace} onClick={() => void handleSaveExecBackend()}>
						<Save size={13} strokeWidth={1.65} aria-hidden="true" />{execBusy ? "处理中..." : "保存执行后端"}
					</button>
				</div>

				{execTestResult && (
					<pre id="execTestResultPre" className="kb-preview-pre mt-1 max-h-[140px]">
						{`[${execTestResult.ok ? "OK" : "FAIL"} | ${execTestResult.durationMs}ms | exit=${execTestResult.exitCode}]\n${execTestResult.output}`}
					</pre>
				)}
			</div>
		</section>
	);
}
