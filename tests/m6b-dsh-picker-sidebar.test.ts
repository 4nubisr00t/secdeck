// Milestone 6B: DSH model picker, sidebar fold/pin/archive, provider alignment guards.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "secdeck-m6b-test-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const arsenalDir = path.join(tmpRoot, "arsenal");
for (const d of [dataDir, piDir, path.join(arsenalDir, "skills"), path.join(arsenalDir, "kb"), path.join(arsenalDir, "packs")]) {
	fs.mkdirSync(d, { recursive: true });
}
process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = arsenalDir;
process.env.HOST = "127.0.0.1";
process.env.PORT = "0";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const picker = await import("../client/src/components/chat/modelPickerUtils.ts");
const catalogMod = await import("../server/provider-catalog.ts");
const dbMod = await import("../server/db.ts");
const wsMod = await import("../server/workspace-manager.ts");
const indexMod = await import("../server/index.ts");
const { app, runtime } = indexMod;

after(async () => {
	await runtime.shutdown().catch(() => {});
	try {
		dbMod.closeDatabase();
	} catch {
		// already closed
	}
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	} catch {
		// best effort cleanup
	}
});

async function req(method: string, urlPath: string, body?: unknown) {
	const res = await app.request(urlPath, {
		method,
		headers: { host: "127.0.0.1:4100", "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	try {
		return { status: res.status, json: JSON.parse(text) };
	} catch {
		return { status: res.status, json: text };
	}
}

function model(provider: string, id: string, name: string, reasoning = false) {
	return { provider, id, name, reasoning, input: ["text"], contextWindow: 128000, hasAuth: true };
}

test("m6b-A: DSH model picker pure helpers — DeepSeek first, >4 search rule, ordered subsequence & prefix ranking, effort levels", () => {
	const models = [
		model("opencode-go", "z1", "Zeta One"),
		model("deepseek", "deepseek-chat", "DeepSeek Chat"),
		model("custom-relay", "r1", "Relay Model"),
		model("deepseek", "deepseek-reasoner", "DeepSeek Reasoner", true),
		model("deepseek-responses", "deepseek-v4-pro", "DeepSeek V4 Pro", true),
	];
	const names = new Map<string, string>([
		["deepseek", "DeepSeek"],
		["deepseek-responses", "DeepSeek (Responses)"],
		["opencode-go", "OpenCode Go"],
	]);
	const groups = picker.buildModelGroups(models, names, "");
	assert.deepEqual(groups.map((g: any) => g.provider), ["deepseek", "deepseek-responses", "opencode-go", "custom-relay"]);
	assert.equal(groups[0].label, "DeepSeek");
	assert.deepEqual(groups[0].models.map((m: any) => m.id), ["deepseek-chat", "deepseek-reasoner"]);
	assert.equal(picker.providerSortRank("deepseek"), 0);
	assert.equal(picker.providerSortRank("deepseek-responses"), 1);
	assert.equal(picker.providerSortRank("openai"), 2);

	assert.equal(picker.shouldShowModelSearch(4), false);
	assert.equal(picker.shouldShowModelSearch(5), true);
	assert.equal(picker.isOrderedSubsequence("dsk", "DeepSeek Chat"), true);
	assert.equal(picker.isOrderedSubsequence(" DSK ", "DeepSeek Chat"), true);
	assert.equal(picker.isOrderedSubsequence("kds", "DeepSeek Chat"), false);
	assert.equal(picker.isOrderedSubsequence("xyz", "DeepSeek Chat"), false);
	assert.equal(picker.isOrderedSubsequence("", "anything"), true);

	const ranked = picker.rankModelsForSearch(
		[model("x", "1", "Alpha DeepSeek"), model("x", "2", "DeepSeek Chat"), model("x", "3", "DeepSeek Pro")],
		"deep",
	);
	assert.deepEqual(ranked.map((m: any) => m.id), ["2", "3", "1"], "prefix matches must precede non-prefix matches; ties keep catalog order");
	const hidden = picker.buildModelGroups(models, names, "zzzz-nomatch");
	assert.deepEqual(hidden, [], "empty groups must be hidden after search");
	const searched = picker.buildModelGroups(models, names, "reason");
	assert.equal(searched.length, 1);
	assert.equal(searched[0].provider, "deepseek");
	assert.deepEqual(searched[0].models.map((m: any) => m.id), ["deepseek-reasoner"]);

	assert.deepEqual(
		picker.THINKING_EFFORT_OPTIONS.map((o: any) => o.label),
		["关闭思考 (off)", "轻量推理 (low)", "均衡深度 (medium)", "深度推理 (high)"],
	);
	assert.equal(picker.normalizeEffortLevel("minimal"), "low");
	assert.equal(picker.normalizeEffortLevel("off"), "off");
	assert.equal(picker.normalizeEffortLevel("high"), "high");
	assert.equal(picker.normalizeEffortLevel(null), "medium");
	assert.equal(picker.effortOption("medium").short, "中");

	const pickerSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "chat", "ModelPickerPopover.tsx"), "utf8");
	const composerSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "chat", "ComposerBox.tsx"), "utf8");
	assert.equal(fs.existsSync(path.join(REPO_ROOT, "client", "src", "components", "chat", "ThinkingEffortPopover.tsx")), false);
	assert.equal(pickerSrc.includes("<style"), false, "inline style block must be moved to chat.css");
	assert.equal(pickerSrc.includes("Star"), false, "no star pinning noise in DSH model list");
	assert.equal(pickerSrc.includes("Sparkles"), false);
	assert.equal(pickerSrc.includes("model-cap-badge"), false);
	assert.ok(pickerSrc.includes('id="btnModelPickerTrigger"'));
	assert.ok(pickerSrc.includes('id="modelPickerPopover"'));
	assert.ok(pickerSrc.includes('pane === "effort"'));
	assert.ok(pickerSrc.includes('pane === "model"'));
	assert.ok(pickerSrc.includes("scrollIntoView"));
	assert.ok(composerSrc.includes('command: "/model"'));
	assert.ok(composerSrc.includes("切换本会话使用的模型"));
	assert.ok(composerSrc.includes('modelPickerRef.current?.open("model")'));
	const css = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "styles", "chat.css"), "utf8");
	assert.ok(css.includes(".model-picker-group-label") && css.includes("position: sticky"));
	assert.ok(css.includes(".model-picker-option") && css.includes("font-weight: 400"));
	assert.equal(css.includes(".thinking-popover"), false, "dead thinking popover CSS must be purged");
	assert.equal(css.includes(".model-popover-star"), false, "dead star CSS must be purged");
	assert.equal(css.includes(".model-cap-badge"), false, "dead capability badge CSS must be purged");
});

test("m6b-C: DeepSeek preset first + ModelListEditor stable _uid / reasoning + archive API round-trip + settings runtime nav cleanup", async () => {
	assert.equal(catalogMod.PROVIDER_PRESETS[0].id, "deepseek");
	const presetIds = catalogMod.PROVIDER_PRESETS.map((p: any) => p.id);
	assert.equal(presetIds.filter((id: string) => id === "deepseek").length, 1);
	assert.ok(presetIds.includes("deepseek-responses"), "legacy deepseek-responses preset stays resolvable for existing configs");
	const deepseek = catalogMod.findPreset("deepseek");
	assert.equal(deepseek?.api, "openai-completions");
	assert.ok(deepseek?.baseUrl.startsWith("https://api.deepseek.com"));

	const editorMod = await import("../client/src/components/settings/providers/ModelListEditor.tsx");
	const providerSample = {
		id: "relay",
		displayName: "Relay",
		baseUrl: "https://relay.example/v1",
		api: "openai-completions",
		hasKey: true,
		configured: true,
		declared: true,
		modelsOverridden: true,
		isConfigured: true,
		isCustom: true,
		discoveredAt: null,
		probeStatus: null,
		models: [
			{ id: "m-one", name: "Model One", reasoning: true, vision: false, contextWindow: 128000, maxTokens: 8192 },
			{ id: "m-two", name: "Model Two", reasoning: false, vision: true, contextWindow: 64000, maxTokens: 4096 },
		],
	};
	const drafts = editorMod.modelsFromProvider(providerSample as any);
	assert.equal(drafts.length, 2);
	assert.ok(drafts[0]._uid && drafts[1]._uid && drafts[0]._uid !== drafts[1]._uid, "each draft row gets a stable unique client _uid");
	const ensured = editorMod.ensureModelUids(drafts);
	assert.equal(ensured[0]._uid, drafts[0]._uid, "existing _uid stays stable");
	const noUid = editorMod.modelsFromProvider(providerSample as any).map(({ _uid: _drop, ...rest }: any) => rest);
	const repaired = editorMod.ensureModelUids(noUid as any);
	assert.ok(repaired.every((m: any) => typeof m._uid === "string" && m._uid.length > 0));
	const saveInputs = editorMod.toModelSaveInputs(drafts as any);
	assert.equal(saveInputs.some((row: any) => "_uid" in row), false, "client _uid must never be persisted");
	assert.equal(saveInputs[0].reasoning, true);
	assert.equal(saveInputs[1].reasoning, false);
	const editorSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "settings", "providers", "ModelListEditor.tsx"), "utf8");
	assert.ok(editorSrc.includes("key={m._uid}"), "ModelListEditor rows must key by stable _uid");
	assert.equal(editorSrc.includes("key={`${index}-${m.modelId}`}"), false, "old index+modelId key caused focus loss");
	assert.ok(editorSrc.includes("深度推理 (reasoning)"));

	const settingsSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "settings", "SettingsModalShell.tsx"), "utf8");
	assert.ok(settingsSrc.includes('label: "运行与调度"'));
	assert.equal(settingsSrc.includes("供应商与模型"), false);
	assert.equal(settingsSrc.includes("并发调度与评测"), false);
	assert.equal(settingsSrc.includes("providersSubTab"), false);
	const addSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "settings", "providers", "AddProviderCard.tsx"), "utf8");
	assert.ok(addSrc.includes("availablePresetChoices"));
	assert.ok(addSrc.includes('p.id !== "deepseek-responses"'));
	const editorCardSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "settings", "providers", "ProviderEditorCard.tsx"), "utf8");
	assert.ok(editorCardSrc.includes("DEEPSEEK_API_PROTOCOL_OPTIONS"));
	assert.ok(editorCardSrc.includes("https://api.deepseek.com/anthropic"));

	const wsRoot = path.join(tmpRoot, "m6b-api-ws");
	fs.mkdirSync(wsRoot, { recursive: true });
	const ws = wsMod.createWorkspace({ name: "m6b-api", rootDir: wsRoot });
	const active = dbMod.insertSession({ workspace_id: ws.id, title: "active-session", session_file: path.join(tmpRoot, "active.jsonl") });
	const archived = dbMod.insertSession({ workspace_id: ws.id, title: "archived-session", session_file: path.join(tmpRoot, "archived.jsonl") });
	const patchArchived = await req("PATCH", `/api/sessions/${archived.id}`, { archived: true });
	assert.equal(patchArchived.status, 200);
	assert.equal(Number(patchArchived.json.session.archived), 1);
	const defaultList = await req("GET", `/api/workspaces/${ws.id}/sessions`);
	assert.equal(defaultList.status, 200);
	assert.deepEqual(defaultList.json.sessions.map((s: any) => s.id), [active.id]);
	const allList = await req("GET", `/api/workspaces/${ws.id}/sessions?includeArchived=1`);
	assert.deepEqual(new Set(allList.json.sessions.map((s: any) => s.id)), new Set([active.id, archived.id]));
	const allListTrue = await req("GET", `/api/workspaces/${ws.id}/sessions?includeArchived=true`);
	assert.deepEqual(new Set(allListTrue.json.sessions.map((s: any) => s.id)), new Set([active.id, archived.id]));
	const restore = await req("PATCH", `/api/sessions/${archived.id}`, { archived: false });
	assert.equal(restore.status, 200);
	assert.equal(Number(restore.json.session.archived), 0);
	const afterRestore = await req("GET", `/api/workspaces/${ws.id}/sessions`);
	assert.equal(afterRestore.json.sessions.some((s: any) => s.id === archived.id), true, "unarchive must restore visibility losslessly");
});

test("m6b-B: sidebar 5-row fold projection + pin sort + 3-state archive filter + truthful row statuses", async () => {
	const groupMod = await import("../client/src/components/app/SidebarWorkspaceGroup.tsx");
	const rowMod = await import("../client/src/components/app/SidebarSessionRow.tsx");
	const make = (n: number, extra: Record<string, unknown> = {}) => ({
		id: `s${n}`,
		workspaceId: "ws-a",
		title: `Session ${n}`,
		updatedAt: 10_000 - n * 100,
		archived: false,
		...extra,
	});
	const eightIdle = Array.from({ length: 8 }, (_, i) => make(i + 1));
	const folded = groupMod.projectSidebarSessions(eightIdle, { pinnedIds: [], activeSessionId: null, statusById: {}, expandedCount: 0 });
	assert.equal(folded.visible.length, 5, "eight idle sessions fold to five");
	assert.equal(folded.remainingCount, 3);
	assert.equal(folded.toggleLabel, "展开其余 (剩余 3 条)");
	assert.equal(folded.canCollapse, false);
	const expanded = groupMod.projectSidebarSessions(eightIdle, { pinnedIds: [], activeSessionId: null, statusById: {}, expandedCount: 5 });
	assert.equal(expanded.visible.length, 8, "expanding by +5 reveals all remaining rows");
	assert.equal(expanded.remainingCount, 0);
	assert.equal(expanded.toggleLabel, "收起");
	assert.equal(expanded.canCollapse, true);
	const collapsedAgain = groupMod.projectSidebarSessions(eightIdle, { pinnedIds: [], activeSessionId: null, statusById: {}, expandedCount: 0 });
	assert.equal(collapsedAgain.visible.length, 5, "closing/reopening or collapse restores 5-row fold");

	const pinnedSort = groupMod.sortSidebarSessions(
		[
			{ id: "n1", updatedAt: 900 },
			{ id: "p-old", updatedAt: 10 },
			{ id: "n2", updatedAt: 800 },
			{ id: "p-new", updatedAt: 20 },
			{ id: "arch", updatedAt: 9999, archived: true },
		],
		["p-old", "p-new", "arch"],
	);
	assert.deepEqual(pinnedSort.map((s: any) => s.id), ["p-new", "p-old", "arch", "n1", "n2"], "pinned section first (updated DESC), archived ignores pin, normal section follows");

	const withLive = [...eightIdle, make(9, { id: "running1" })];
	const liveProjection = groupMod.projectSidebarSessions(withLive, {
		pinnedIds: [],
		activeSessionId: "s1",
		statusById: { running1: { activeSubagents: 1, streaming: false } },
		expandedCount: 0,
	});
	assert.equal(liveProjection.visible.length, 7, "5 idle quota + selected + running are visible");
	assert.equal(liveProjection.remainingCount, 2, "selected and running sessions do not consume the 5 idle quota");
	assert.ok(liveProjection.visible.some((s: any) => s.id === "s1"));
	assert.ok(liveProjection.visible.some((s: any) => s.id === "running1"));

	const pinProjection = groupMod.projectSidebarSessions(eightIdle, {
		pinnedIds: ["s8"],
		activeSessionId: null,
		statusById: {},
		expandedCount: 0,
	});
	assert.equal(pinProjection.pinnedCount, 1);
	assert.equal(pinProjection.visible[0].id, "s8", "pinned row sorts first");
	assert.equal(pinProjection.remainingCount, 2, "pinned row does not consume the five idle quota");

	const mixed = [{ id: "a", archived: true }, { id: "b", archived: false }, { id: "c", archived: 1 }, { id: "d" }];
	assert.deepEqual(groupMod.filterSessionsByArchived(mixed, "default").map((s: any) => s.id), ["b", "d"]);
	assert.deepEqual(groupMod.filterSessionsByArchived(mixed, "show").map((s: any) => s.id), ["a", "b", "c", "d"]);
	assert.deepEqual(groupMod.filterSessionsByArchived(mixed, "only").map((s: any) => s.id), ["a", "c"]);
	assert.equal(groupMod.parseArchivedFilter("bogus"), "default");
	assert.equal(groupMod.nextArchivedFilter("default"), "show");
	assert.equal(groupMod.nextArchivedFilter("show"), "only");
	assert.equal(groupMod.nextArchivedFilter("only"), "default");

	assert.equal(rowMod.countActiveSubagents([{ status: "running" }, { status: "waiting_children" }, { status: "completed" }]), 2);
	assert.equal(rowMod.resolveSessionRowStatus({ isActive: true, isStreaming: true, archived: false, live: null }), "running");
	assert.equal(rowMod.resolveSessionRowStatus({ isActive: true, isStreaming: true, archived: false, live: { pendingApprovals: 1 } }), "approval");
	assert.equal(rowMod.resolveSessionRowStatus({ isActive: false, isStreaming: false, archived: false, live: { unreadDone: true } }), "unread");
	assert.equal(rowMod.resolveSessionRowStatus({ isActive: true, isStreaming: false, archived: false, live: { unreadDone: true } }), "idle", "opening a session clears unread state");
	assert.equal(rowMod.resolveSessionRowStatus({ isActive: false, isStreaming: false, archived: true, live: { activeSubagents: 2, unreadDone: true } }), "idle", "archived rows draw no status dot");
	assert.equal(rowMod.resolveSessionRowStatus({ isActive: false, isStreaming: false, archived: false, live: null }), "idle", "plain idle rows draw no dot");

	const rowSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "app", "SidebarSessionRow.tsx"), "utf8");
	const groupSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "app", "SidebarWorkspaceGroup.tsx"), "utf8");
	const sidebarSrc = fs.readFileSync(path.join(REPO_ROOT, "client", "src", "components", "app", "ChatSidebar.tsx"), "utf8");
	assert.ok(rowSrc.includes("session-status-dot") && rowSrc.includes('status !== "idle"'));
	assert.ok(rowSrc.includes("session-dropdown") && rowSrc.includes("归档") && rowSrc.includes("取消归档") && rowSrc.includes("置顶") && rowSrc.includes("取消置顶"));
	assert.ok(groupSrc.includes("展开其余 (剩余 ${remainingCount} 条)") && groupSrc.includes('"收起"'));
	assert.ok(groupSrc.includes("localStorage"), "sidebar storage helpers must persist to localStorage");
	assert.ok(sidebarSrc.includes("readSidebarStorage") && sidebarSrc.includes("writeSidebarStorage") && sidebarSrc.includes("SIDEBAR_STORAGE_KEYS"), "ChatSidebar must wire persisted expand/pin/filter state");
	assert.ok(sidebarSrc.includes("includeArchived"), "archived filters must fetch includeArchived sessions");
	assert.ok(sidebarSrc.includes("撤销"), "archive action must toast with undo");
	assert.ok(sidebarSrc.includes("#btnSidebarFilter") || sidebarSrc.includes("btnSidebarFilter"));
	assert.ok(sidebarSrc.includes("暂无已归档会话"));
});
