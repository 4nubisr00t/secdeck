import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const layoutMod = await import("../client/src/components/ops/ops-layout.ts");

function readRel(rel: string): string {
	return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

function countLines(rel: string): number {
	const lines = readRel(rel).split(/\r?\n/);
	if (lines[lines.length - 1] === "") lines.pop();
	return lines.length;
}

function walkCssFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkCssFiles(full));
		else if (entry.name.endsWith(".css")) out.push(full);
	}
	return out;
}

test("m7b1 guard 1: zombie visual files removed & CanvasAtmosphereBackdrop is strictly static", () => {
	for (const rel of [
		"client/src/components/ops/OpsCanvasBackdrop.tsx",
		"client/src/components/dedsec/DedSecEmptyCanvas.tsx",
		"client/src/components/dedsec/CyberGlitchText.tsx",
	]) {
		assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), false, `${rel} must be deleted`);
	}
	const backdrop = readRel("client/src/components/ops/CanvasAtmosphereBackdrop.tsx");
	assert.ok(backdrop.includes("memo("), "CanvasAtmosphereBackdrop must be wrapped in memo");
	for (const banned of ["useViewport", "useViewportStore", "useWorkbenchStore", "backdrop-filter", "useEffect"]) {
		assert.equal(backdrop.includes(banned), false, `CanvasAtmosphereBackdrop must not contain ${banned}`);
	}
});

test("m7b1 guard 2: 60fps canvas component invariants (memo, zero dead viewport subs, zero emojis, zero SMIL)", () => {
	for (const rel of [
		"client/src/components/ops/AgentCircleNode.tsx",
		"client/src/components/ops/ScopeFolderNode.tsx",
		"client/src/components/ops/OpsNodeCard.tsx",
		"client/src/components/ops/GlowEdge.tsx",
	]) {
		const src = readRel(rel);
		assert.ok(/memo\(/.test(src), `${rel} must be wrapped in memo()`);
	}

	const glowEdge = readRel("client/src/components/ops/GlowEdge.tsx");
	const opsCard = readRel("client/src/components/ops/OpsNodeCard.tsx");
	for (const banned of ["useViewportStore", "animateMotion", "drop-shadow", "--spot-x", "backdropFilter"]) {
		assert.equal(glowEdge.includes(banned), false, `GlowEdge must not contain ${banned}`);
		assert.equal(opsCard.includes(banned), false, `OpsNodeCard must not contain ${banned}`);
	}

	const agentNode = readRel("client/src/components/ops/AgentCircleNode.tsx");
	const scopeNode = readRel("client/src/components/ops/ScopeFolderNode.tsx");
	for (const [name, src] of [["AgentCircleNode", agentNode], ["ScopeFolderNode", scopeNode]] as const) {
		assert.equal(src.includes("useLiveNow("), false, `${name} must use <ElapsedText /> leaf timer, not useLiveNow()`);
		for (const emoji of ["🔄", "⏳", "✅", "⚠️", "🔧", "✖"]) {
			assert.equal(src.includes(emoji), false, `${name} must not contain raw emoji ${emoji}`);
		}
	}

	const panel = readRel("client/src/components/ops/OpsGraphPanel.tsx");
	assert.ok(panel.includes("onlyRenderVisibleElements"), "OpsGraphPanel must enable onlyRenderVisibleElements");
	assert.equal(panel.includes("--canvas-mx"), false, "OpsGraphPanel must not write --canvas-mx on mousemove");
	assert.equal(panel.includes("OpsCanvasBackdrop"), false, "OpsGraphPanel must not reference OpsCanvasBackdrop");

	const zoomCtrl = readRel("client/src/components/ops/CanvasZoomController.tsx");
	assert.equal(zoomCtrl.includes("canvas-telemetry-hud"), false, "CanvasZoomController must drop cyber telemetry HUD");
	assert.equal(/\buseViewport\s*\(/.test(zoomCtrl), false, "CanvasZoomController must not subscribe to full useViewport()");
});

test("m7b1 guard 3: computeTopologySignature ignores live text/pulse updates & detects topology changes", () => {
	const baseNodes = [
		{ id: "r", node_type: "agent", label: "Root", status: "running", summary: "init", scope_id: "s0", meta_json: '{"depth":0}' },
		{ id: "f1", node_type: "finding", label: "Vuln", status: "hypothesis", summary: "s1", scope_id: "s0" },
	] as any;
	const baseEdges = [{ id: "e1", source_id: "r", target_id: "f1", relation: "discovers" }] as any;
	const sig0 = layoutMod.computeTopologySignature(baseNodes, baseEdges, "TB", 0);

	// Updating summary, status, label, livePulse must keep exact same topology signature (0 Dagre recomputes)
	const updatedNodes = [
		{ ...baseNodes[0], status: "waiting_children", summary: "changed summary", label: "New Root", meta_json: '{"depth":0,"livePulse":{"turns":9,"latestText":"bash"}}' },
		{ ...baseNodes[1], status: "confirmed", summary: "confirmed details" },
	];
	assert.equal(layoutMod.computeTopologySignature(updatedNodes, baseEdges, "TB", 0), sig0);

	// Rankdir / layoutSeed / added node / added edge must invalidate signature
	assert.notEqual(layoutMod.computeTopologySignature(baseNodes, baseEdges, "LR", 0), sig0);
	assert.notEqual(layoutMod.computeTopologySignature(baseNodes, baseEdges, "TB", 1), sig0);
	assert.notEqual(
		layoutMod.computeTopologySignature([...baseNodes, { id: "rep1", node_type: "report", label: "R", status: "completed", scope_id: "s0" }], baseEdges, "TB", 0),
		sig0,
	);
	assert.notEqual(
		layoutMod.computeTopologySignature(baseNodes, [...baseEdges, { id: "e2", source_id: "f1", target_id: "r", relation: "reports" }], "TB", 0),
		sig0,
	);
});

test("m7b1 guard 4: 4-shape constellation layout produces zero overlaps in TB and LR", () => {
	const nodes = [
		{ id: "root", node_type: "agent", label: "Root", status: "running", scope_id: "s_root", meta_json: '{"branch":true,"depth":0,"role":"root"}' },
		{ id: "s_web", node_type: "scope", label: "WEB 战区", status: "running", parent_scope_id: "s_root", scope_id: "s_root" },
		{ id: "s_src", node_type: "scope", label: "白盒战区", status: "waiting_children", parent_scope_id: "s_root", scope_id: "s_root" },
		{ id: "a_1", node_type: "agent", label: "web-authz", status: "running", scope_id: "s_web", meta_json: '{"branch":true,"depth":1,"role":"web"}' },
		{ id: "a_2", node_type: "agent", label: "js-miner", status: "completed", scope_id: "s_web", meta_json: '{"branch":true,"depth":1,"role":"js"}' },
		{ id: "a_3", node_type: "agent", label: "audit-lead", status: "waiting_children", scope_id: "s_src", meta_json: '{"branch":true,"depth":1,"role":"audit"}' },
		{ id: "f_1", node_type: "finding", label: "BOLA 越权", status: "confirmed", scope_id: "s_web" },
		{ id: "f_2", node_type: "asset", label: "export-config", status: "confirmed", scope_id: "s_web" },
		{ id: "rep_1", node_type: "report", label: "阶段审计报告", status: "completed", scope_id: "s_src" },
	] as any;
	const edges = [
		{ id: "e1", source_id: "root", target_id: "s_web", relation: "opens_scope" },
		{ id: "e2", source_id: "root", target_id: "s_src", relation: "opens_scope" },
		{ id: "e3", source_id: "s_web", target_id: "a_1", relation: "contains" },
		{ id: "e4", source_id: "s_web", target_id: "a_2", relation: "contains" },
		{ id: "e5", source_id: "s_src", target_id: "a_3", relation: "contains" },
		{ id: "e6", source_id: "a_1", target_id: "f_1", relation: "proves" },
		{ id: "e7", source_id: "a_2", target_id: "f_2", relation: "discovers" },
		{ id: "e8", source_id: "a_3", target_id: "rep_1", relation: "summarizes" },
	] as any;

	for (const rankdir of ["TB", "LR"] as const) {
		const layout = layoutMod.computeFlowLayout(nodes, edges, rankdir);
		const boxes = nodes.map((n: any) => {
			const pos = layout.positions.get(n.id)!;
			const size = layoutMod.resolveNodeBoxSize(n);
			return { id: n.id, x: pos.x, y: pos.y, w: size.width, h: size.height, kind: size.kind };
		});
		for (let i = 0; i < boxes.length; i += 1) {
			for (let j = i + 1; j < boxes.length; j += 1) {
				const a = boxes[i];
				const b = boxes[j];
				const overlaps = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
				assert.equal(overlaps, false, `${rankdir}: ${a.id} overlaps ${b.id}`);
			}
		}
		const root = boxes.find((b: any) => b.id === "root")!;
		const web = boxes.find((b: any) => b.id === "s_web")!;
		if (rankdir === "TB") assert.ok(root.y < web.y, "TB: root must sit above scope folder");
		else assert.ok(root.x < web.x, "LR: root must sit left of scope folder");
		assert.equal(root.kind, "agentCircle");
		assert.equal(web.kind, "scopeFolder");
		assert.equal(boxes.find((b: any) => b.id === "rep_1")!.kind, "opsCard");
	}
});

test("m7b1 guard 5: canvas.css slimmed (<=520 lines, 0 blur/backdrop-filter) & total CSS <= 12000", () => {
	const canvasLines = countLines("client/src/styles/canvas.css");
	assert.ok(canvasLines <= 520, `canvas.css has ${canvasLines} lines, must be <= 520`);
	const canvasCss = readRel("client/src/styles/canvas.css");
	assert.equal(canvasCss.includes("backdrop-filter"), false, "canvas.css must have zero backdrop-filter");
	assert.equal(/filter:\s*(blur|drop-shadow)/.test(canvasCss), false, "canvas.css must have zero blur/drop-shadow filter");

	const cssTotal = walkCssFiles(path.join(REPO_ROOT, "client", "src", "styles")).reduce((sum, file) => {
		const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
		if (lines[lines.length - 1] === "") lines.pop();
		return sum + lines.length;
	}, 0);
	assert.ok(cssTotal <= 12000, `Total CSS LOC ${cssTotal} must stay <= 12000`);
});

test("m7b1 guard 6: code splitting keeps initial entry JS <= 650 KB with >4 chunks", () => {
	const assetsDir = path.join(REPO_ROOT, "dist", "client", "assets");
	if (!fs.existsSync(assetsDir)) return;
	const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
	assert.ok(jsFiles.length > 4, `Expected >4 split JS chunks, got ${jsFiles.length}: ${jsFiles.join(", ")}`);
	const entryJs = jsFiles.find((f) => /^index-.*\.js$/.test(f));
	assert.ok(entryJs, `Entry index-*.js must exist in ${assetsDir}`);
	const sizeKb = fs.statSync(path.join(assetsDir, entryJs!)).size / 1024;
	assert.ok(sizeKb <= 650, `Entry JS ${entryJs} is ${sizeKb.toFixed(1)} KB, must be <= 650 KB`);
});

test("m7b1 guard 7: Fox monogram preserved & protected redlines untouched", () => {
	const sigil = readRel("client/src/components/dedsec/DedSecSigil.tsx");
	assert.ok(sigil.includes("M25.5 67 L24.5 24 L50 81 L75.5 24 L74.5 67 L50 34 Z"), "Watch Dogs Fox SVG path must be preserved");
	const baseCss = readRel("client/src/styles/base.css");
	assert.ok(baseCss.includes("@supports (-moz-appearance: none)"), "base.css Firefox scrollbar block must remain intact");
	assert.ok(baseCss.includes("scrollbar-width: thin"), "base.css scrollbar-width: thin must remain intact");

	try {
		const diff = execFileSync(
			"git",
			["diff", "--name-only", "--", "client/src/components/ops/OpsCanvasFocusContext.ts", "client/src/components/settings/CapabilitiesSettingsTab.tsx"],
			{ cwd: REPO_ROOT, encoding: "utf8" },
		);
		assert.equal(diff.trim(), "", "Protected files must have zero git diff");
	} catch (err: any) {
		if (err && (err.code === "ENOENT" || err.status === 128)) return;
		throw err;
	}
});
