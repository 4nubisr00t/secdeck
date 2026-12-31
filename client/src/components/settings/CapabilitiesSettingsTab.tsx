import { useMemo, useState } from "react";
import {
	BookOpen,
	ChevronDown,
	ChevronRight,
	Folder,
	FolderOpen,
	Globe,
	Layers,
	LayoutGrid,
	Plug,
	RefreshCw,
	Search,
	Server,
	Sparkles,
} from "lucide-react";
import { api } from "../../api";
import { useWorkbenchStore } from "../../stores/useWorkbenchStore";
import type { McpServerState, SkillInfo, ToolpackView } from "../../types";
import { KbSkillsSettingsTab } from "./KbSkillsSettingsTab";
import { McpSettingsTab } from "./McpSettingsTab";

export type CapabilitiesInitialMode = "packs" | "global-mcp" | "global-skills";

interface CapabilitiesSettingsTabProps {
	initialMode?: CapabilitiesInitialMode;
}

function matchPackMcpNames(pack: ToolpackView): Set<string> {
	const names = new Set<string>();
	if (pack.mcpBindSuggestion?.name) names.add(pack.mcpBindSuggestion.name.trim().toLowerCase());
	for (const sug of pack.mcpSuggestions ?? []) {
		if (sug?.name) names.add(sug.name.trim().toLowerCase());
	}
	const cfgBind = pack.config?.bindMcpName;
	if (typeof cfgBind === "string" && cfgBind.trim()) names.add(cfgBind.trim().toLowerCase());
	// Natural pack -> common MCP aliases
	if (pack.id === "re-binary-pack") {
		names.add("ghidra-reva-mcp");
		names.add("re-mcp");
		names.add("idapro");
	} else if (pack.id === "pwn-pack") {
		names.add("pwndbg-mcp");
	}
	return names;
}

function skillMatchesPack(skill: SkillInfo, pack: ToolpackView): boolean {
	const hay = `${skill.name} ${skill.description || ""} ${skill.source || ""} ${skill.sourceLabel || ""} ${skill.bundleId || ""}`.toLowerCase();
	const packKey = pack.id.replace(/-pack$/i, "").toLowerCase();
	if (packKey && hay.includes(packKey)) return true;
	for (const tag of pack.skillTags ?? []) {
		const t = String(tag).trim().toLowerCase();
		if (t.length >= 2 && hay.includes(t)) return true;
	}
	for (const dir of pack.skillDirs ?? []) {
		const seg = String(dir).split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() || "";
		if (seg.length >= 2 && hay.includes(seg)) return true;
	}
	if (pack.id === "re-binary-pack" && /\b(re|reverse|ghidra|ida|binary|elf|pe|decompile)\b/i.test(hay)) return true;
	if (pack.id === "pwn-pack" && /\b(pwn|pwndbg|rop|heap|seccomp|shellcode|gdb|exploit)\b/i.test(hay)) return true;
	if (pack.id === "web-pentest-pack" && /\b(web|http|sqli|xss|ssrf|idor|jwt|api|owasp)\b/i.test(hay)) return true;
	if (pack.id === "code-audit-pack" && /\b(audit|sast|source|code-review|whitebox)\b/i.test(hay)) return true;
	if (pack.id === "crypto-ai-pack" && /\b(crypto|rsa|aes|cipher|lattice|ecc)\b/i.test(hay)) return true;
	return false;
}

export function CapabilitiesSettingsTab({ initialMode = "packs" }: CapabilitiesSettingsTabProps) {
	const activeWsId = useWorkbenchStore((s) => s.activeWsId);
	const toolpacks = useWorkbenchStore((s) => s.toolpacks);
	const mcpServers = useWorkbenchStore((s) => s.mcpServers);
	const skills = useWorkbenchStore((s) => s.skills);
	const setToolpacks = useWorkbenchStore((s) => s.setToolpacks);
	const setMcpServers = useWorkbenchStore((s) => s.setMcpServers);
	const refreshToolpacks = useWorkbenchStore((s) => s.refreshToolpacks);
	const refreshSkills = useWorkbenchStore((s) => s.refreshSkills);
	const showToast = useWorkbenchStore((s) => s.showToast);

	const [layoutMode, setLayoutMode] = useState<"packs" | "global">(
		initialMode === "packs" ? "packs" : "global",
	);
	const [globalSubTab, setGlobalSubTab] = useState<"mcp" | "skills">(
		initialMode === "global-skills" ? "skills" : "mcp",
	);
	const [query, setQuery] = useState("");
	const [expandedPacks, setExpandedPacks] = useState<Record<string, boolean>>({});
	const [busyKey, setBusyKey] = useState<string | null>(null);

	const qLower = query.trim().toLowerCase();

	// Group MCPs & Skills under each Pack folder + compute standalone leftovers
	const packGroups = useMemo(() => {
		const claimedMcpIds = new Set<string>();
		const claimedSkillNames = new Set<string>();

		const groups = toolpacks.map((pack) => {
			const expectedNames = matchPackMcpNames(pack);
			const boundMcps: McpServerState[] = [];
			for (const srv of mcpServers) {
				const srvName = srv.server.name.trim().toLowerCase();
				if (expectedNames.has(srvName)) {
					boundMcps.push(srv);
					claimedMcpIds.add(srv.server.id);
				}
			}
			const boundNamesLower = new Set(boundMcps.map((s) => s.server.name.trim().toLowerCase()));
			const unboundSuggestions = (pack.mcpSuggestions ?? (pack.mcpBindSuggestion ? [pack.mcpBindSuggestion] : [])).filter(
				(s) => !boundNamesLower.has(s.name.trim().toLowerCase()),
			);

			const packSkills = skills.filter((sk) => skillMatchesPack(sk, pack));
			for (const sk of packSkills) claimedSkillNames.add(sk.name);

			const totalItems = boundMcps.length + packSkills.length;
			const enabledItems =
				boundMcps.filter((m) => m.server.enabled === 1).length +
				packSkills.filter((sk) => sk.enabled !== false).length;

			const state: "all" | "partial" | "none" =
				totalItems === 0
					? pack.enabled
						? "all"
						: "none"
					: enabledItems === 0 && !pack.enabled
						? "none"
						: pack.enabled && enabledItems === totalItems
							? "all"
							: "partial";

			return {
				pack,
				boundMcps,
				unboundSuggestions,
				packSkills,
				totalItems,
				enabledItems,
				state,
			};
		});

		const standaloneMcps = mcpServers.filter((s) => !claimedMcpIds.has(s.server.id));
		const standaloneSkills = skills.filter((sk) => !claimedSkillNames.has(sk.name));

		return { groups, standaloneMcps, standaloneSkills };
	}, [toolpacks, mcpServers, skills]);

	async function handleToggleWholePack(group: (typeof packGroups.groups)[number], nextEnabled: boolean) {
		if (!activeWsId || busyKey) return;
		setBusyKey(`pack:${group.pack.id}`);
		try {
			const tpRes = await api.updateToolpack(activeWsId, group.pack.id, { enabled: nextEnabled });
			if (Array.isArray(tpRes.toolpacks)) setToolpacks(tpRes.toolpacks);

			// Cascade enable/disable to bound MCPs and matched Skills in parallel
			const mcpJobs = group.boundMcps
				.filter((m) => (m.server.enabled === 1) !== nextEnabled)
				.map((m) => api.toggleMcpServer(m.server.id, nextEnabled).catch(() => null));
			const skillJobs = group.packSkills
				.filter((sk) => (sk.enabled !== false) !== nextEnabled)
				.map((sk) => api.toggleSkill(activeWsId, sk.name, nextEnabled).catch(() => null));
			await Promise.all([...mcpJobs, ...skillJobs]);

			const [mcpList] = await Promise.all([
				api.listMcpServers(activeWsId),
				refreshSkills(),
			]);
			setMcpServers(() => mcpList.servers);
			showToast(
				nextEnabled
					? `已激活「${group.pack.name}」（同步启用名下 MCP 与 Skills）`
					: `已停用「${group.pack.name}」`,
			);
		} catch (err) {
			showToast(`切换能力包失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function handleToggleMcp(srv: McpServerState) {
		if (!activeWsId || busyKey) return;
		const next = srv.server.enabled !== 1;
		setBusyKey(`mcp:${srv.server.id}`);
		try {
			const res = await api.toggleMcpServer(srv.server.id, next);
			setMcpServers((prev) => prev.map((x) => (x.server.id === srv.server.id ? res.server : x)));
			showToast(`${srv.server.name} 已${next ? "启用" : "停用"}`);
		} catch (err) {
			showToast(`切换 MCP 失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function handleToggleMcpGlobal(srv: McpServerState) {
		if (busyKey) return;
		const next = srv.server.is_global !== 1;
		setBusyKey(`global:${srv.server.id}`);
		try {
			const res = await api.setMcpGlobal(srv.server.id, next);
			setMcpServers((prev) => prev.map((x) => (x.server.id === srv.server.id ? res.server : x)));
			showToast(next ? `${srv.server.name} 已设为全局共享（所有文件夹可用）` : `${srv.server.name} 已改为仅当前文件夹`);
		} catch (err) {
			showToast(`切换全局状态失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function handleProbeMcp(srv: McpServerState) {
		if (busyKey) return;
		setBusyKey(`probe:${srv.server.id}`);
		try {
			const res = await api.probeMcpServer(srv.server.id);
			setMcpServers((prev) => prev.map((x) => (x.server.id === srv.server.id ? res.server : x)));
			showToast(
				res.server.probeStatus === "connected"
					? `${srv.server.name} 已连通（${res.server.toolCount} 工具）`
					: `${srv.server.name} 探活状态：${res.server.probeStatus}`,
			);
		} catch (err) {
			showToast(`探活失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function handleBindRecommendedMcp(packId: string, serverName: string) {
		if (!activeWsId || busyKey) return;
		setBusyKey(`bind:${packId}:${serverName}`);
		try {
			const res = await api.bindToolpackMcp(packId, { workspaceId: activeWsId, serverName });
			setToolpacks(res.toolpacks);
			setMcpServers(() => res.servers);
			showToast(`已绑定推荐 MCP：${serverName}`);
		} catch (err) {
			showToast(`绑定 MCP 失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function handleToggleSkill(skill: SkillInfo) {
		if (!activeWsId || busyKey) return;
		const next = skill.enabled === false;
		setBusyKey(`skill:${skill.name}`);
		try {
			await api.toggleSkill(activeWsId, skill.name, next);
			await refreshSkills();
		} catch (err) {
			showToast(`切换技能失败：${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusyKey(null);
		}
	}

	async function handleRefreshAll() {
		if (!activeWsId) return;
		await Promise.all([
			refreshToolpacks(),
			refreshSkills(),
			api.listMcpServers(activeWsId).then((r) => setMcpServers(() => r.servers)),
		]);
		showToast("已刷新能力中心状态");
	}

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
			{/* Top dual-layout bar: Pack Folder Tree <-> Global Flat Pick */}
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 10,
					flexWrap: "wrap",
					paddingBottom: 10,
					borderBottom: "1px solid var(--border)",
				}}
			>
				<div className="canvas-scope-seg" role="tablist" aria-label="能力中心视图模式">
					<button
						type="button"
						role="tab"
						aria-selected={layoutMode === "packs"}
						className={`canvas-scope-btn${layoutMode === "packs" ? " is-active" : ""}`}
						style={{ display: "inline-flex", alignItems: "center", gap: 5, height: 28, padding: "0 10px" }}
						onClick={() => setLayoutMode("packs")}
					>
						<Layers size={13} strokeWidth={1.75} aria-hidden="true" />
						<span>按能力包（文件夹树）</span>
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={layoutMode === "global"}
						className={`canvas-scope-btn${layoutMode === "global" ? " is-active" : ""}`}
						style={{ display: "inline-flex", alignItems: "center", gap: 5, height: 28, padding: "0 10px" }}
						onClick={() => setLayoutMode("global")}
					>
						<LayoutGrid size={13} strokeWidth={1.75} aria-hidden="true" />
						<span>全局平铺（自由挑选）</span>
					</button>
				</div>

				<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
					{layoutMode === "packs" ? (
						<div style={{ position: "relative" }}>
							<Search
								size={12}
								strokeWidth={1.8}
								aria-hidden="true"
								style={{
									position: "absolute",
									left: 8,
									top: "50%",
									transform: "translateY(-50%)",
									color: "var(--text-muted)",
									pointerEvents: "none",
								}}
							/>
							<input
								type="search"
								className="input-control"
								style={{ height: 28, width: 210, paddingLeft: 26, fontSize: 12 }}
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								placeholder="筛选能力包 / MCP / Skill…"
							/>
						</div>
					) : (
						<div className="canvas-scope-seg" role="tablist" aria-label="全局平铺分类">
							<button
								type="button"
								role="tab"
								aria-selected={globalSubTab === "mcp"}
								className={`canvas-scope-btn${globalSubTab === "mcp" ? " is-active" : ""}`}
								style={{ display: "inline-flex", alignItems: "center", gap: 4, height: 26, padding: "0 9px" }}
								onClick={() => setGlobalSubTab("mcp")}
							>
								<Server size={12} strokeWidth={1.75} aria-hidden="true" />
								<span>全部 MCP（{mcpServers.length}）</span>
							</button>
							<button
								type="button"
								role="tab"
								aria-selected={globalSubTab === "skills"}
								className={`canvas-scope-btn${globalSubTab === "skills" ? " is-active" : ""}`}
								style={{ display: "inline-flex", alignItems: "center", gap: 4, height: 26, padding: "0 9px" }}
								onClick={() => setGlobalSubTab("skills")}
							>
								<BookOpen size={12} strokeWidth={1.75} aria-hidden="true" />
								<span>全部 Skills & 知识库（{skills.length}）</span>
							</button>
						</div>
					)}
					<button type="button" className="btn-xs" title="刷新能力状态" onClick={() => void handleRefreshAll()}>
						<RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />
					</button>
				</div>
			</div>

			{/* Mode A: Pack Folder Tree */}
			{layoutMode === "packs" ? (
				<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
					<div className="mono-sm" style={{ color: "var(--text-muted)" }}>
						每个能力包像一个文件夹：点击右侧总开关一键启停名下全部 MCP 与 Skills；点开文件夹可逐项微调，或切到上方「全局平铺」自由挑选。
					</div>

					{packGroups.groups.map((group) => {
						const { pack, boundMcps, unboundSuggestions, packSkills, totalItems, enabledItems, state } = group;
						const matchesPack =
							!qLower ||
							pack.name.toLowerCase().includes(qLower) ||
							pack.id.toLowerCase().includes(qLower) ||
							pack.description.toLowerCase().includes(qLower) ||
							boundMcps.some((m) => m.server.name.toLowerCase().includes(qLower)) ||
							packSkills.some((sk) => sk.name.toLowerCase().includes(qLower));
						if (!matchesPack) return null;

						const isExpanded = qLower ? true : Boolean(expandedPacks[pack.id]);
						const FolderIcon = isExpanded ? FolderOpen : Folder;
						const stateLabel =
							state === "all"
								? "已全部启用"
								: state === "partial"
									? `部分启用 ${enabledItems}/${totalItems}`
									: "未启用";

						return (
							<div key={pack.id} className="inspector-card" style={{ padding: 0, overflow: "hidden", gap: 0 }}>
								{/* Folder header row */}
								<div
									style={{
										display: "flex",
										alignItems: "center",
										gap: 8,
										padding: "10px 12px",
										cursor: "pointer",
										background: pack.enabled ? "rgba(var(--accent-rgb), 0.05)" : "transparent",
									}}
									onClick={() => setExpandedPacks((prev) => ({ ...prev, [pack.id]: !isExpanded }))}
								>
									<span style={{ color: "var(--text-muted)", display: "inline-flex" }}>
										{isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
									</span>
									<FolderIcon
										size={15}
										strokeWidth={1.7}
										style={{ color: pack.enabled ? "var(--accent)" : "var(--text-muted)", flexShrink: 0 }}
									/>
									<div style={{ flex: 1, minWidth: 0 }}>
										<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
											<strong style={{ fontSize: 13 }}>{pack.name}</strong>
											<span className="mono-sm" style={{ color: "var(--text-muted)" }}>{pack.id}</span>
											<span className={`badge${state === "all" ? " ok" : state === "partial" ? " warn" : ""}`}>
												{stateLabel}
											</span>
										</div>
										<div className="mono-sm" style={{ marginTop: 2, color: "var(--text-muted)" }}>
											{pack.description}
										</div>
									</div>

									<div
										style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}
										onClick={(e) => e.stopPropagation()}
									>
										<span className="mono-sm" style={{ color: "var(--text-muted)" }}>
											MCP {boundMcps.length} · Skill {packSkills.length}
										</span>
										<button
											type="button"
											className={pack.enabled ? "btn-primary btn-xs" : "btn-xs"}
											disabled={busyKey === `pack:${pack.id}`}
											onClick={() => void handleToggleWholePack(group, !pack.enabled)}
										>
											{busyKey === `pack:${pack.id}`
												? "切换中…"
												: pack.enabled
													? "已激活"
													: "激活整包"}
										</button>
									</div>
								</div>

								{/* Expanded children: MCPs + Skills */}
								{isExpanded && (
									<div
										style={{
											borderTop: "1px solid var(--border)",
											padding: "10px 14px 12px 28px",
											display: "flex",
											flexDirection: "column",
											gap: 10,
											background: "var(--bg)",
										}}
									>
										{/* Sub-group 1: MCP Servers */}
										<div>
											<div
												className="mono-sm"
												style={{
													display: "flex",
													alignItems: "center",
													gap: 5,
													fontWeight: 600,
													marginBottom: 6,
													color: "var(--text-secondary)",
												}}
											>
												<Server size={12} strokeWidth={1.8} />
												<span>MCP 服务（{boundMcps.length} 已绑 / {unboundSuggestions.length} 推荐）</span>
											</div>
											{boundMcps.length === 0 && unboundSuggestions.length === 0 ? (
												<div className="mono-sm" style={{ color: "var(--text-muted)" }}>
													该能力包仅含内置工具与技能，无关联 MCP。
												</div>
											) : (
												<div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
													{boundMcps.map((srv) => {
														const enabled = srv.server.enabled === 1;
														const isGlobal = srv.server.is_global === 1;
														return (
															<div
																key={srv.server.id}
																style={{
																	display: "flex",
																	alignItems: "center",
																	justifyContent: "space-between",
																	gap: 8,
																	padding: "6px 8px",
																	borderRadius: "var(--radius-sm)",
																	border: "1px solid var(--border)",
																	background: "var(--bg-surface)",
																}}
															>
																<label style={{ display: "inline-flex", alignItems: "center", gap: 7, cursor: "pointer", minWidth: 0 }}>
																	<input
																		type="checkbox"
																		checked={enabled}
																		disabled={busyKey === `mcp:${srv.server.id}`}
																		onChange={() => void handleToggleMcp(srv)}
																	/>
																	<span
																		className={`status-dot${srv.probeStatus === "connected" ? " ok" : srv.probeStatus === "error" ? " danger" : ""}`}
																	/>
																	<span style={{ fontSize: 12.5, fontWeight: 550 }}>{srv.server.name}</span>
																	<span className="badge">{srv.server.transport}</span>
																	<span className={`badge${srv.probeStatus === "connected" ? " ok" : ""}`}>
																		{srv.probeStatus === "connected" ? `${srv.toolCount} 工具` : srv.probeStatus}
																	</span>
																</label>
																<div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
																	<button
																		type="button"
																		className={`btn-xs${isGlobal ? " active" : ""}`}
																		title="开启后所有新建/已有文件夹工作区默认共享此 MCP"
																		disabled={busyKey === `global:${srv.server.id}`}
																		onClick={() => void handleToggleMcpGlobal(srv)}
																	>
																		<Globe size={11} strokeWidth={1.7} />
																		<span>{isGlobal ? "全局共享" : "仅本文件夹"}</span>
																	</button>
																	<button
																		type="button"
																		className="btn-xs"
																		disabled={busyKey === `probe:${srv.server.id}`}
																		onClick={() => void handleProbeMcp(srv)}
																	>
																		探活
																	</button>
																</div>
															</div>
														);
													})}
													{unboundSuggestions.map((sug) => (
														<div
															key={sug.name}
															style={{
																display: "flex",
																alignItems: "center",
																justifyContent: "space-between",
																gap: 8,
																padding: "6px 8px",
																borderRadius: "var(--radius-sm)",
																border: "1px dashed var(--border)",
															}}
														>
															<span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
																<Plug size={12} style={{ color: "var(--text-muted)" }} />
																<span>{sug.name}</span>
																<span className="badge">{sug.transport}</span>
																<span className="mono-sm" style={{ color: "var(--text-muted)" }}>推荐未绑定</span>
															</span>
															<button
																type="button"
																className="btn-xs"
																disabled={busyKey === `bind:${pack.id}:${sug.name}`}
																onClick={() => void handleBindRecommendedMcp(pack.id, sug.name)}
															>
																一键绑定
															</button>
														</div>
													))}
												</div>
											)}
										</div>

										{/* Sub-group 2: Skills */}
										<div>
											<div
												className="mono-sm"
												style={{
													display: "flex",
													alignItems: "center",
													gap: 5,
													fontWeight: 600,
													marginBottom: 6,
													color: "var(--text-secondary)",
												}}
											>
												<Sparkles size={12} strokeWidth={1.8} />
												<span>Skills 技能（{packSkills.filter((s) => s.enabled !== false).length} / {packSkills.length} 启用）</span>
											</div>
											{packSkills.length === 0 ? (
												<div className="mono-sm" style={{ color: "var(--text-muted)" }}>
													暂无归属此能力包的独立技能，可切「全局平铺」按需勾选全部技能。
												</div>
											) : (
												<div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))", gap: 6 }}>
													{packSkills.map((sk) => {
														const enabled = sk.enabled !== false;
														return (
															<label
																key={sk.name}
																style={{
																	display: "flex",
																	alignItems: "flex-start",
																	gap: 7,
																	padding: "6px 8px",
																	borderRadius: "var(--radius-sm)",
																	border: "1px solid var(--border)",
																	background: "var(--bg-surface)",
																	cursor: "pointer",
																}}
															>
																<input
																	type="checkbox"
																	checked={enabled}
																	style={{ marginTop: 2 }}
																	disabled={busyKey === `skill:${sk.name}`}
																	onChange={() => void handleToggleSkill(sk)}
																/>
																<div style={{ minWidth: 0 }}>
																	<div style={{ fontSize: 12, fontWeight: 550, wordBreak: "break-word" }}>{sk.name}</div>
																	{sk.description ? (
																		<div
																			className="mono-sm"
																			style={{
																				color: "var(--text-muted)",
																				overflow: "hidden",
																				display: "-webkit-box",
																				WebkitLineClamp: 2,
																				WebkitBoxOrient: "vertical",
																			}}
																		>
																			{sk.description}
																		</div>
																	) : null}
																</div>
															</label>
														);
													})}
												</div>
											)}
										</div>
									</div>
								)}
							</div>
						);
					})}

					{/* Standalone / Custom Capabilities folder (e.g. ctf2-760n3, custom skills) */}
					<div className="inspector-card" style={{ padding: 0, overflow: "hidden", gap: 0 }}>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								gap: 8,
								padding: "10px 12px",
								cursor: "pointer",
							}}
							onClick={() => setExpandedPacks((prev) => ({ ...prev, __standalone: !prev.__standalone }))}
						>
							<span style={{ color: "var(--text-muted)", display: "inline-flex" }}>
								{expandedPacks.__standalone || qLower ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
							</span>
							{expandedPacks.__standalone || qLower ? (
								<FolderOpen size={15} strokeWidth={1.7} style={{ color: "var(--cyan)" }} />
							) : (
								<Folder size={15} strokeWidth={1.7} style={{ color: "var(--cyan)" }} />
							)}
							<div style={{ flex: 1, minWidth: 0 }}>
								<strong style={{ fontSize: 13 }}>独立 / 自定义能力</strong>
								<div className="mono-sm" style={{ color: "var(--text-muted)" }}>
									自定义 MCP（如外部题库/平台）及通用独立技能
								</div>
							</div>
							<span className="mono-sm" style={{ color: "var(--text-muted)" }}>
								MCP {packGroups.standaloneMcps.length} · Skill {packGroups.standaloneSkills.length}
							</span>
							<button
								type="button"
								className="btn-xs"
								onClick={(e) => {
									e.stopPropagation();
									setLayoutMode("global");
									setGlobalSubTab("mcp");
								}}
							>
								+ 新增 MCP
							</button>
						</div>

						{(expandedPacks.__standalone || Boolean(qLower)) && (
							<div
								style={{
									borderTop: "1px solid var(--border)",
									padding: "10px 14px 12px 28px",
									display: "flex",
									flexDirection: "column",
									gap: 8,
									background: "var(--bg)",
								}}
							>
								{packGroups.standaloneMcps.map((srv) => {
									const enabled = srv.server.enabled === 1;
									const isGlobal = srv.server.is_global === 1;
									return (
										<div
											key={srv.server.id}
											style={{
												display: "flex",
												alignItems: "center",
												justifyContent: "space-between",
												gap: 8,
												padding: "6px 8px",
												borderRadius: "var(--radius-sm)",
												border: "1px solid var(--border)",
												background: "var(--bg-surface)",
											}}
										>
											<label style={{ display: "inline-flex", alignItems: "center", gap: 7, cursor: "pointer" }}>
												<input
													type="checkbox"
													checked={enabled}
													disabled={busyKey === `mcp:${srv.server.id}`}
													onChange={() => void handleToggleMcp(srv)}
												/>
												<span
													className={`status-dot${srv.probeStatus === "connected" ? " ok" : srv.probeStatus === "error" ? " danger" : ""}`}
												/>
												<span style={{ fontSize: 12.5, fontWeight: 550 }}>{srv.server.name}</span>
												<span className="badge">{srv.server.transport}</span>
												<span className={`badge${srv.probeStatus === "connected" ? " ok" : ""}`}>
													{srv.probeStatus === "connected" ? `${srv.toolCount} 工具` : srv.probeStatus}
												</span>
												{srv.oauth?.authorized && <span className="badge ok">OAuth 已授权</span>}
											</label>
											<div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
												<button
													type="button"
													className={`btn-xs${isGlobal ? " active" : ""}`}
													disabled={busyKey === `global:${srv.server.id}`}
													onClick={() => void handleToggleMcpGlobal(srv)}
												>
													<Globe size={11} strokeWidth={1.7} />
													<span>{isGlobal ? "全局共享" : "仅本文件夹"}</span>
												</button>
												<button
													type="button"
													className="btn-xs"
													disabled={busyKey === `probe:${srv.server.id}`}
													onClick={() => void handleProbeMcp(srv)}
												>
													探活
												</button>
											</div>
										</div>
									);
								})}
								{packGroups.standaloneSkills.length > 0 && (
									<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingTop: 4 }}>
										<span className="mono-sm" style={{ color: "var(--text-muted)" }}>
											其余 {packGroups.standaloneSkills.length} 项通用技能可在「全局平铺」按分类批量开关。
										</span>
										<button
											type="button"
											className="btn-xs"
											onClick={() => {
												setLayoutMode("global");
												setGlobalSubTab("skills");
											}}
										>
											去全局挑选 →
										</button>
									</div>
								)}
							</div>
						)}
					</div>
				</div>
			) : globalSubTab === "mcp" ? (
				<McpSettingsTab />
			) : (
				<KbSkillsSettingsTab />
			)}
		</div>
	);
}
