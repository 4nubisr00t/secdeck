import type { ScopeConfig } from "./approval-gateway.js";

/**
 * Generate a deterministic POSIX shell script that enforces workspace `scope.json`
 * at the Linux kernel network layer (`iptables` OUTPUT chain) inside a Docker container
 * (inspired by OpenAI Codex CLI's orthogonal sandbox firewall).
 */
export function generateDockerScopeFirewallScript(scope: ScopeConfig): string {
	const allowedIPs = (scope.allowedIPs ?? ["127.0.0.1", "::1"]).filter((ip) => /^[0-9a-fA-F:./]+$/.test(ip));
	const blockedTargets = (scope.blockedTargets ?? []).filter((t) => /^[0-9a-zA-Z.:/_-]+$/.test(t));
	const allowedDomains = (scope.allowedDomains ?? []).filter((d) => /^[a-zA-Z0-9.-]+$/.test(d) && !d.startsWith("*."));
	const strictMode = scope.strictMode !== false;

	const lines: string[] = [
		"#!/bin/sh",
		"set -eu",
		'if ! command -v iptables >/dev/null 2>&1; then echo "iptables not installed in container" >&2; exit 2; fi',
		"# Flush previous SecDeck output chain",
		"iptables -F OUTPUT",
		"iptables -A OUTPUT -o lo -j ACCEPT",
		"iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT",
		"# Allow DNS resolution",
		"iptables -A OUTPUT -p udp --dport 53 -j ACCEPT",
		"iptables -A OUTPUT -p tcp --dport 53 -j ACCEPT",
	];

	for (const blocked of blockedTargets) {
		if (/^\d+\.\d+\.\d+\.\d+(?:\/\d+)?$/.test(blocked)) {
			lines.push(`iptables -A OUTPUT -d ${blocked} -j REJECT`);
		}
	}

	for (const ip of allowedIPs) {
		if (ip.includes(":")) continue; // IPv4 iptables chain
		lines.push(`iptables -A OUTPUT -d ${ip} -j ACCEPT`);
	}

	for (const domain of allowedDomains) {
		lines.push(
			`for ip in $(getent ahostsv4 '${domain}' 2>/dev/null | awk '{print $1}' | sort -u); do iptables -A OUTPUT -d "$ip" -j ACCEPT; done`,
		);
	}

	if (strictMode) {
		lines.push("iptables -P OUTPUT DROP");
	} else {
		lines.push("iptables -P OUTPUT ACCEPT");
	}

	lines.push('echo "SECDECK_DOCKER_FIREWALL_APPLIED"');
	return lines.join("\n") + "\n";
}
