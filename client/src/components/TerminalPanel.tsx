import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { Workspace } from "../types";

interface TerminalPanelProps {
	workspace: Workspace | null;
}

export function TerminalPanel({ workspace }: TerminalPanelProps) {
	const [profile, setProfile] = useState<"pwsh" | "kali" | "docker">("pwsh");
	const [connected, setConnected] = useState(false);

	useEffect(() => {
		if (connected || !workspace) return;
		if (workspace.exec_backend === "wsl") setProfile("kali");
		else if (workspace.exec_backend === "docker") setProfile("docker");
		else setProfile("pwsh");
	}, [workspace?.id, workspace?.exec_backend, connected]);
	const [sessionKey, setSessionKey] = useState(0);
	const hostRef = useRef<HTMLDivElement | null>(null);
	const wsRef = useRef<WebSocket | null>(null);
	const termRef = useRef<Terminal | null>(null);

	useEffect(() => {
		if (!workspace || sessionKey === 0 || !hostRef.current) return;

		const term = new Terminal({
			cursorBlink: true,
			fontSize: 12,
			fontFamily: 'Consolas, "Cascadia Code", monospace',
			theme: {
				background: "#090b0f",
				foreground: "#e4e8f0",
				cursor: "#3b82f6",
			},
		});
		const fit = new FitAddon();
		term.loadAddon(fit);
		term.open(hostRef.current);
		fit.fit();
		termRef.current = term;

		const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
		const url = `${proto}//${window.location.host}/ws/terminal?workspaceId=${encodeURIComponent(workspace.id)}&profile=${profile}&cols=${term.cols}&rows=${term.rows}`;
		const socket = new WebSocket(url);
		wsRef.current = socket;

		socket.onopen = () => {
			setConnected(true);
			term.focus();
		};
		socket.onclose = () => {
			setConnected(false);
		};
		socket.onmessage = (ev) => {
			try {
				const msg = JSON.parse(String(ev.data)) as { type?: string; data?: string; message?: string; code?: number };
				if (msg.type === "data" && typeof msg.data === "string") {
					term.write(msg.data);
				} else if (msg.type === "exit") {
					term.writeln(`\r\n[process exited: ${msg.code ?? 0}]`);
				} else if (msg.type === "error") {
					term.writeln(`\r\n[error: ${msg.message}]`);
				}
			} catch {
				/* ignore */
			}
		};

		const dataSub = term.onData((data) => {
			if (socket.readyState === WebSocket.OPEN) {
				socket.send(JSON.stringify({ type: "input", data }));
			}
		});

		const onResize = () => {
			try {
				fit.fit();
				if (socket.readyState === WebSocket.OPEN) {
					socket.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
				}
			} catch {
				/* ignore */
			}
		};
		window.addEventListener("resize", onResize);

		return () => {
			window.removeEventListener("resize", onResize);
			dataSub.dispose();
			socket.close();
			term.dispose();
			wsRef.current = null;
			termRef.current = null;
			setConnected(false);
		};
	}, [workspace, profile, sessionKey]);

	if (!workspace) {
		return <div className="inspector-card"><span className="mono-sm">请先选择工作区。</span></div>;
	}

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: "8px", height: "100%" }}>
			<div className="inspector-card" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
				<div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
					<select
						id="terminalProfileSelect"
						className="topbar-select"
						value={profile}
						disabled={connected}
						onChange={(e) => setProfile(e.target.value as "pwsh" | "kali" | "docker")}
					>
						<option value="pwsh">Windows PowerShell</option>
						<option value="kali">WSL2 kali-linux</option>
						<option value="docker">Docker 容器终端</option>
					</select>
					<span className={`badge ${connected ? "ok" : ""}`}>{connected ? "已连接" : "未连接"}</span>
				</div>
				<div style={{ display: "flex", gap: "6px" }}>
					{!connected ? (
						<button
							type="button"
							id="btnTerminalConnect"
							className="btn-primary"
							onClick={() => setSessionKey((k) => k + 1)}
						>
							连接终端
						</button>
					) : (
						<button
							type="button"
							id="btnTerminalDisconnect"
							className="btn-danger"
							onClick={() => setSessionKey(0)}
						>
							断开连接
						</button>
					)}
				</div>
			</div>

			<div ref={hostRef} id="terminalHost" className="terminal-host" />
		</div>
	);
}
