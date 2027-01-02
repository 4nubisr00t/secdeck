// Milestone 7A-2 acceptance guards: 74 gold-template KB docs (18 new), bilingual kb_search/kb_show
// recall for all 18, <kb_catalog> 9-directory pointers, butian-report-submit onboarding + syntax
// checks, desensitization/license/dual-repo parity, and red-line regressions (50 skills).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import * as yaml from "js-yaml";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLED_ARSENAL = path.join(REPO_ROOT, "sec-arsenal");
const KB_ROOT = path.join(BUNDLED_ARSENAL, "kb");

// ── Isolate every persisted artifact BEFORE importing server modules ──
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "m7a2-kb-gold-"));
const dataDir = path.join(tmpRoot, "data");
const piDir = path.join(tmpRoot, "pi-agent");
const wsRoot = path.join(tmpRoot, "ws");
const emptyEntriesDir = path.join(tmpRoot, "empty-entries");
for (const d of [dataDir, piDir, wsRoot, emptyEntriesDir]) fs.mkdirSync(d, { recursive: true });

process.env.WORKBENCH_DATA_DIR = dataDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.SEC_ARSENAL_DIR = BUNDLED_ARSENAL;
process.env.WORKBENCH_LOCAL_PRESETS_FILE = path.join(tmpRoot, "no-local-presets.json");
delete process.env.SEC_ARSENAL_KB_DIR;
delete process.env.SEC_ARSENAL_KB_ENTRIES_DIR;
delete process.env.WORKBENCH_KB_ENTRIES_DIR;

const dbMod = await import("../server/db.ts");
const kbMod = await import("../server/kb-manager.ts");
const turnCtxMod = await import("../server/runtime/turn-context.ts");

after(() => {
	try {
		dbMod.closeDatabase();
	} catch (err) {
		console.warn("[m7a2-test] db close skipped", err instanceof Error ? err.message : String(err));
	}
	try {
		fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	} catch (err) {
		console.warn("[m7a2-test] tmp cleanup skipped", err instanceof Error ? err.message : String(err));
	}
});

// ── helpers ──

function walkFiles(root: string): string[] {
	const out: string[] = [];
	if (!fs.existsSync(root)) return out;
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		const full = path.join(root, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(full));
		else if (entry.isFile()) out.push(full);
	}
	return out;
}

function countLines(file: string): number {
	const text = fs.readFileSync(file, "utf8");
	const lines = text.split(/\r?\n/);
	if (lines[lines.length - 1] === "") lines.pop();
	return lines.length;
}

function sha256(file: string): string {
	return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function parseFrontmatter(text: string): Record<string, any> {
	const match = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
	assert.ok(match, "document must start with a YAML frontmatter block");
	const parsed = yaml.load(match![1]) as Record<string, any> | null;
	assert.ok(parsed && typeof parsed === "object", "frontmatter must parse to an object");
	return parsed!;
}

interface NewDoc {
	rel: string;
	query: string;
}

const NEW_DOCS: NewDoc[] = [
	{
		rel: "01-Web/cve-2023-2026-web-frameworks-matrix.md",
		query: "Next.js Spring Tomcat Confluence GitLab Grafana MinIO n8n GeoServer Laravel Ivanti PAN-OS Fortinet Citrix CVE 版本矩阵",
	},
	{
		rel: "01-Web/exposed-panels-and-default-endpoints-index.md",
		query: "exposed-panels Spring Actuator Swagger Druid Nacos XXL-JOB MinIO Prometheus Grafana Kibana Jenkins ArgoCD Harbor phpMyAdmin 未授权",
	},
	{
		rel: "01-Web/waf-and-401-403-normalization-matrix.md",
		query: "Nginx Apache Tomcat Spring IIS Express 路径规范化 401 403 method override X-Original-URL path-as-is",
	},
	{
		rel: "01-Web/api-graphql-websocket-bola-checklist.md",
		query: "GraphQL Introspection Alias Batching Relay WebSocket CSWSH BOLA Mass Assignment 双账号",
	},
	{
		rel: "01-Web/business-logic-race-and-state-machine.md",
		query: "business logic race condition Last-Byte Sync HTTP2 single packet READ COMMITTED REPEATABLE READ 幂等键 状态机",
	},
	{
		rel: "01-Web/spa-webpack-sourcemap-and-miniprogram-api.md",
		query: "Webpack __webpack_require__.u Vite __vitePreload Next.js __NEXT_DATA__ SourceMap Workbox 小程序 wx.request",
	},
	{
		rel: "01-Web/framework-security-defaults-matrix.md",
		query: "Django Flask FastAPI Express Next.js Spring Boot Go Laravel Rails CSRF CORS Cookie 模板自动转义 ORM",
	},
	{
		rel: "01-Web/cross-component-semantic-confusion.md",
		query: "语义混淆 URL 解析 WHATWG RFC3986 JSON 重复键 Unicode NFC NFD 多租户 缓存键 隔离",
	},
	{
		rel: "01-Web/file-upload-and-path-traversal-matrix.md",
		query: "文件上传 解析差异 php-fpm ZipSlip 符号链接 路径遍历 encoding ImageMagick SVG PDF",
	},
	{
		rel: "01-Web/nosql-ldap-xpath-and-el-injection.md",
		query: "MongoDB Mongoose $ne LDAP XPath SpEL OGNL JSP EL MVEL JEXL 表达式引擎",
	},
	{
		rel: "04-Crypto/rsa-and-number-theory-attack-matrix.md",
		query: "RSA Wiener Boneh-Durfee Hastad Coppersmith Franklin-Reiter Bleichenbacher Pollard Fermat gmpy2",
	},
	{
		rel: "04-Crypto/block-stream-hash-and-prng-matrix.md",
		query: "ECB CBC Padding Oracle CTR GCM nonce reuse length extension MT19937 LCG ECDSA k 复用",
	},
	{
		rel: "05-Misc/file-magic-archive-and-media-stego.md",
		query: "文件魔数 PNG JPEG ZIP bkcrack Base64 Morse 零宽字符 隐写 stego exif",
	},
	{
		rel: "06-Forensics/pcap-volatility3-and-timeline-cheatsheet.md",
		query: "tshark pcap TLS SSLKEYLOGFILE JA3 Volatility3 memory forensics Event ID 4624 4688 persistence",
	},
	{
		rel: "07-Mobile/wechat-miniprogram-wxapkg-audit.md",
		query: "wxapkg 微信小程序 AppID AppSecret uni-app Taro 云函数 抓包 ssl pinning",
	},
	{
		rel: "08-Cloud/cloud-imds-oss-s3-and-iam-matrix.md",
		query: "IMDSv2 169.254.169.254 STS GetCallerIdentity AKIA LTAI OSS COS S3 bucket policy 云元数据",
	},
	{
		rel: "08-Cloud/kubernetes-rbac-and-container-escape.md",
		query: "Kubernetes kubelet 6443 10250 10255 2379 2375 RBAC ServiceAccount Token pods/exec privileged hostPath container escape",
	},
	{
		rel: "11-AI/llm-agent-mcp-and-rag-security-matrix.md",
		query: "提示词注入 MCP RAG 多租户 vector tool-call 参数注入 OAuth SSRF API key 模型网关",
	},
];

const EXPECTED_CATEGORY_COUNTS: Record<string, number> = {
	"01-Web": 20,
	"02-Pwn": 24,
	"03-Reverse": 16,
	"04-Crypto": 2,
	"05-Misc": 1,
	"06-Forensics": 1,
	"07-Mobile": 7,
	"08-Cloud": 2,
	"11-AI": 1,
};

const ALLOWED_SOURCE_PREFIXES = [
	"nuclei-templates/",
	"cloudflare-security-audit/",
	"strix/",
	"hack-skills/",
	"PayloadsAllTheThings/",
	"OWASP ",
];

// ═══════════════════════════════════════════════════════════════════════════
// Guard 1: full 74-doc gold gate (counts, shells removed, line floors, frontmatter, 3 sections)
// ═══════════════════════════════════════════════════════════════════════════

test("Guard 1: sec-arsenal/kb has 74 gold docs (9 non-empty categories), 0 shells, and all 18 new docs pass frontmatter + 3-section gates", () => {
	const mdFiles = walkFiles(KB_ROOT).filter((file) => {
		if (!file.endsWith(".md")) return false;
		const rel = path.relative(KB_ROOT, file).replace(/\\/g, "/");
		return !rel.startsWith("entries/");
	});
	const byCat: Record<string, number> = {};
	for (const file of mdFiles) {
		const rel = path.relative(KB_ROOT, file).replace(/\\/g, "/");
		const cat = rel.split("/")[0];
		byCat[cat] = (byCat[cat] ?? 0) + 1;
	}
	assert.equal(mdFiles.length, 74, `expected 74 KB markdown docs, got ${mdFiles.length}`);
	assert.deepEqual(Object.fromEntries(Object.entries(byCat).sort()), Object.fromEntries(Object.entries(EXPECTED_CATEGORY_COUNTS).sort()));

	assert.equal(fs.existsSync(path.join(KB_ROOT, "04-Crypto", "rsa-common-modulus.md")), false, "old 11-line crypto shell must stay deleted");
	assert.equal(fs.existsSync(path.join(KB_ROOT, "11-AI", "llm-prompt-injection.md")), false, "old 11-line AI shell must stay deleted");

	let minLines = Number.POSITIVE_INFINITY;
	for (const file of mdFiles) {
		const lines = countLines(file);
		minLines = Math.min(minLines, lines);
		assert.ok(lines >= 95, `${path.relative(KB_ROOT, file)} must be >= 95 lines, got ${lines}`);
	}
	assert.ok(minLines >= 95, `KB minimum line count must be >= 95, got ${minLines}`);

	for (const doc of NEW_DOCS) {
		const file = path.join(KB_ROOT, doc.rel.split("/").join(path.sep));
		assert.equal(fs.existsSync(file), true, `new KB doc missing: ${doc.rel}`);
		const text = fs.readFileSync(file, "utf8");
		const lines = countLines(file);
		assert.ok(lines >= 120 && lines <= 230, `${doc.rel} must be 120~230 lines, got ${lines}`);
		const fm = parseFrontmatter(text);
		const id = path.basename(doc.rel, ".md");
		const category = doc.rel.split("/")[0];
		assert.equal(fm.id, id, `${doc.rel}: frontmatter id must equal filename`);
		assert.equal(typeof fm.title, "string", `${doc.rel}: title required`);
		assert.ok(String(fm.title).trim().length > 0);
		assert.equal(fm.category, category, `${doc.rel}: category must equal parent directory`);
		assert.equal(typeof fm.subcategory, "string", `${doc.rel}: subcategory required`);
		assert.ok(["matrix", "reference", "checklist", "payload"].includes(String(fm.granularity)), `${doc.rel}: invalid granularity`);
		assert.equal(typeof fm.summary, "string", `${doc.rel}: summary required`);
		assert.ok(String(fm.summary).trim().length > 0);
		assert.ok(Array.isArray(fm.prerequisites) && fm.prerequisites.length > 0, `${doc.rel}: prerequisites must be a non-empty array`);
		assert.ok(fm.prerequisites.every((p: unknown) => typeof p === "string" && p.trim().length > 0));
		assert.ok(["high", "medium"].includes(String(fm.reliability)), `${doc.rel}: invalid reliability`);
		assert.ok(Array.isArray(fm.tags) && fm.tags.length >= 6, `${doc.rel}: tags must have >= 6 items, got ${fm.tags?.length}`);
		assert.ok(Array.isArray(fm.sources) && fm.sources.length > 0, `${doc.rel}: sources must be a non-empty array`);
		assert.ok(fm.sources.every((s: unknown) => typeof s === "string" && s.trim().length > 0));
		assert.equal(fm.sources.some((s: string) => /^[A-Za-z]:[\\/]/.test(s)), false, `${doc.rel}: sources must never use absolute drive paths`);

		const mainHeads = text.split(/\r?\n/).filter((line) => line.startsWith("## "));
		assert.ok(mainHeads.some((h) => h.includes("精确特征")), `${doc.rel}: missing 精确特征 section`);
		assert.ok(mainHeads.some((h) => h.includes("核心原理")), `${doc.rel}: missing 核心原理 section`);
		assert.ok(mainHeads.some((h) => h.includes("命令") || h.includes("片段")), `${doc.rel}: missing 命令/片段 section`);
	}
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard 2: real KbManager bilingual kb_search + kb_show for all 18 new docs
// ═══════════════════════════════════════════════════════════════════════════

test("Guard 2: 18/18 bilingual kb_search puts the target new KB doc in the top 3 and kb_show returns its full body", () => {
	const ws = dbMod.insertWorkspace({
		id: "ws_m7a2_kb_gold",
		name: "m7a2 kb gold",
		slug: "m7a2-kb-gold",
		description: "throw-away workspace for m7a2 kb search recall",
		root_dir: wsRoot,
		target_source_dir: "",
		approval_mode: "auto",
		exec_backend: "host",
		exec_config_json: "{}",
	});
	const kb = new kbMod.KbManager({ arsenalKbDir: KB_ROOT, entriesDir: emptyEntriesDir });

	const misses: string[] = [];
	let hitsCount = 0;
	for (const doc of NEW_DOCS) {
		const targetId = `md:${doc.rel}`;
		const hits = kb.searchKnowledgeBase(ws.id, doc.query, { limit: 5 }) as any[];
		const rank = hits.findIndex((h) => h.id === targetId);
		assert.ok(hits.length > 0, `${doc.rel}: kb_search returned no hits`);
		if (rank < 0 || rank >= 3) {
			misses.push(`${doc.rel} -> rank=${rank} top=${hits.slice(0, 5).map((h) => h.id).join(",")}`);
			continue;
		}
		assert.ok(hits[rank].score > 0, `${doc.rel}: hit score must be > 0`);
		const shown = kb.showKnowledgeEntry(ws.id, targetId) as any;
		assert.equal(shown.id, targetId);
		assert.ok(typeof shown.detail === "string" && shown.detail.length > 2000, `${doc.rel}: kb_show body too short`);
		assert.ok(shown.detail.includes("## 精确特征"), `${doc.rel}: kb_show body missing the gold-template sections`);
		assert.equal(shown.kind, "markdown");
		hitsCount += 1;
	}
	assert.deepEqual(misses, [], `bilingual kb_search misses:\n${misses.join("\n")}`);
	assert.equal(hitsCount, 18, "all 18 docs must be recalled via kb_search + kb_show");
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard 3: <kb_catalog> lists all 9 non-empty category pointers with hints
// ═══════════════════════════════════════════════════════════════════════════

test("Guard 3: buildStaticKbCatalog emits all 9 non-empty KB dirs with Chinese hints, entries, and no empty dirs", () => {
	const catalog = turnCtxMod.buildStaticKbCatalog();
	assert.ok(catalog.startsWith("<kb_catalog>\n") && catalog.endsWith("\n</kb_catalog>"), "must be wrapped in <kb_catalog>");
	for (const [dir, count] of Object.entries(EXPECTED_CATEGORY_COUNTS)) {
		const re = new RegExp(`^- ${dir}（${count} 个文档）: .+$`, "m");
		assert.match(catalog, re, `catalog must list ${dir} with ${count} docs and a hint`);
	}
	assert.ok(catalog.includes("- entries（2 条 kb*.json）: "), "catalog must count entries/kb*.json");
	for (const emptyDir of ["09-Web3", "10-Hardware", "12-AWD-AWDP", "13-OSINT", "离线检索", "legacy-skills"]) {
		assert.equal(catalog.includes(`- ${emptyDir}`), false, `empty/skipped dir ${emptyDir} must not be listed`);
	}
	for (const hint of [
		"- 05-Misc（1 个文档）: 文件魔数、归档剥离与媒体隐写速查",
		"- 06-Forensics（1 个文档）: PCAP 流量、Volatility 3 内存与日志时间线速查",
		"- 08-Cloud（2 个文档）: 云元数据 IMDS、对象存储与 K8s RBAC 速查",
	]) {
		assert.ok(catalog.includes(hint), `catalog must include the new hint: ${hint}`);
	}
	const bulletLines = catalog.split(/\r?\n/).filter((l) => l.startsWith("- "));
	assert.equal(bulletLines.length, 10, "9 category lines + 1 entries line");
	for (const line of bulletLines) {
		assert.match(line, /: .+$/, `every catalog pointer must carry a Chinese hint: ${line}`);
	}
	assert.ok(catalog.includes("kb_search(query)") && catalog.includes("kb_show(id)") && catalog.includes("严禁遍历整库"));
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard 4: butian-report-submit migration, split section, py_compile + node --check, no pycache
// ═══════════════════════════════════════════════════════════════════════════

test("Guard 4: butian-report-submit ships 5 files, carries the domain split, compiles cleanly, and leaves zero __pycache__", () => {
	const skillDir = path.join(BUNDLED_ARSENAL, "skills", "recon-report", "butian-report-submit");
	const expectedFiles = [
		"SKILL.md",
		"scripts/build_detail_html.py",
		"scripts/butian_console.js",
		"scripts/cors_image_server.py",
		"templates/report-template.md",
	];
	for (const rel of expectedFiles) {
		assert.equal(fs.existsSync(path.join(skillDir, rel)), true, `missing migrated skill file: ${rel}`);
		assert.ok(fs.statSync(path.join(skillDir, rel)).size > 500, `${rel} must be a real file, not an empty placeholder`);
	}
	const skillMd = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
	assert.match(skillMd, /^---\s*\r?\n[\s\S]*?\bname:\s*butian-report-submit\b/m, "SKILL.md frontmatter must declare name: butian-report-submit");
	assert.ok(skillMd.includes("## 领域自然分裂点"), "SKILL.md must end with the ## 领域自然分裂点 section");
	assert.ok(skillMd.includes("vuln-report-evidence"), "split section must name the vuln-report-evidence boundary");
	assert.ok(skillMd.includes("默认只填表") || skillMd.includes("只填表、不点提交"), "split section must state fill-only default");
	assert.ok(skillMd.includes("<BaseDir>/scripts/cors_image_server.py"));
	assert.ok(skillMd.includes("<BaseDir>/scripts/build_detail_html.py"));
	assert.ok(skillMd.includes("<work_dir>/screenshots"), "screenshot directory must use the <work_dir> placeholder");

	// py_compile on temp copies so the repo tree stays free of `__pycache__`.
	const compileDir = path.join(tmpRoot, "butian-pyc");
	fs.mkdirSync(compileDir, { recursive: true });
	for (const rel of ["scripts/build_detail_html.py", "scripts/cors_image_server.py"]) {
		const copy = path.join(compileDir, path.basename(rel));
		fs.copyFileSync(path.join(skillDir, rel), copy);
		const res = spawnSync("python", ["-m", "py_compile", copy], { encoding: "utf8" });
		assert.equal(res.status, 0, `py_compile failed for ${rel}: ${res.stderr || res.stdout}`);
	}
	const jsCheck = spawnSync("node", ["--check", path.join(skillDir, "scripts", "butian_console.js")], { encoding: "utf8" });
	assert.equal(jsCheck.status, 0, `node --check failed for butian_console.js: ${jsCheck.stderr || jsCheck.stdout}`);

	const pycache = walkFiles(BUNDLED_ARSENAL).filter((f) => /__pycache__|\.pyc$/i.test(f));
	assert.deepEqual(pycache, [], `repo must have zero __pycache__/pyc artifacts: ${pycache.slice(0, 10).join(", ")}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard 5: desensitization + source-license boundary + dual-repo byte parity
// ═══════════════════════════════════════════════════════════════════════════

test("Guard 5: zero sensitive strings across prompts/skills/kb, sources stay on MIT/Apache refs, sibling sec-arsenal matches byte-for-byte", () => {
	const forbidden = [
		"LLZY2",
		"G:\\pantest",
		"G:/pantest",
		"D:\\MyMarkdown",
		"D:\\Workspace",
		".dsh",
		"5sim.net",
		"smvip",
		"gzlunbao",
	];
	// Copyleft tokens are assembled at runtime so this test file itself never trips repo-wide scans.
	const licenseBanned = [String.fromCharCode(115, 104, 97, 110, 110, 111, 110), ["a", "g", "p", "l"].join("")];
	const leaks: string[] = [];
	let scanned = 0;
	for (const sub of ["prompts", "skills", "kb"]) {
		for (const file of walkFiles(path.join(BUNDLED_ARSENAL, sub))) {
			scanned += 1;
			const lower = fs.readFileSync(file, "utf8").toLowerCase();
			for (const needle of [...forbidden, ...licenseBanned]) {
				if (lower.includes(needle.toLowerCase())) {
					leaks.push(`${path.relative(BUNDLED_ARSENAL, file)} -> ${needle}`);
				}
			}
		}
	}
	assert.deepEqual(leaks, [], `sensitive/license leaks found:\n${leaks.slice(0, 30).join("\n")}`);
	assert.ok(scanned > 150, `scan must cover the real arsenal tree, scanned ${scanned} files`);

	for (const doc of NEW_DOCS) {
		const fm = parseFrontmatter(fs.readFileSync(path.join(KB_ROOT, doc.rel.split("/").join(path.sep)), "utf8"));
		for (const src of fm.sources as string[]) {
			assert.ok(
				ALLOWED_SOURCE_PREFIXES.some((prefix) => src.startsWith(prefix)),
				`${doc.rel}: source must reference an allowed MIT/Apache/OWASP-doc collection, got ${src}`,
			);
		}
	}

	const sibling = path.resolve(BUNDLED_ARSENAL, "..", "..", "sec-arsenal");
	if (!fs.existsSync(sibling)) return;
	for (const sub of ["prompts", "skills", "kb"]) {
		const aRoot = path.join(BUNDLED_ARSENAL, sub);
		const bRoot = path.join(sibling, sub);
		const aRel = walkFiles(aRoot).map((f) => path.relative(aRoot, f).replace(/\\/g, "/")).sort();
		const bRel = walkFiles(bRoot).map((f) => path.relative(bRoot, f).replace(/\\/g, "/")).sort();
		assert.deepEqual(bRel, aRel, `sibling ${sub}/ file list must equal bundled ${sub}/`);
		for (const rel of aRel) {
			const ha = sha256(path.join(aRoot, rel.split("/").join(path.sep)));
			const hb = sha256(path.join(bRoot, rel.split("/").join(path.sep)));
			assert.equal(hb, ha, `sibling ${sub}/${rel} must be byte-identical to bundled copy`);
		}
	}
});

// ═══════════════════════════════════════════════════════════════════════════
// Guard 6: red-line regression — updated 50-skill m3/m7a tests + m4_5 anti-spaghetti
// ═══════════════════════════════════════════════════════════════════════════

test("Guard 6: m7a (50 skills), m3-default (50 skills), and m4_5 anti-spaghetti (7 guards) all pass", () => {
	const m7aSrc = fs.readFileSync(path.join(REPO_ROOT, "tests", "m7a-arsenal-evolution.test.ts"), "utf8");
	assert.ok(m7aSrc.includes('<skill_catalog count="50">'), "m7a guard must assert the 50-skill catalog");
	assert.ok(m7aSrc.includes('"butian-report-submit"'), "m7a guard must account for butian-report-submit");
	const m3Src = fs.readFileSync(path.join(REPO_ROOT, "tests", "m3-default-arsenal.test.ts"), "utf8");
	assert.ok(m3Src.includes("bundle.totalCount, 50"), "m3-default guard must assert 50 skills");
	assert.ok(m3Src.includes('"recon-report": 4'), "m3-default guard must assert recon-report: 4");

	const childRoot = path.join(tmpRoot, "redline-child");
	const childData = path.join(childRoot, "data");
	const childPi = path.join(childRoot, "pi-agent");
	fs.mkdirSync(childData, { recursive: true });
	fs.mkdirSync(childPi, { recursive: true });
	const childEnv: Record<string, string | undefined> = {
		...process.env,
		WORKBENCH_DATA_DIR: childData,
		PI_CODING_AGENT_DIR: childPi,
	};
	for (const key of Object.keys(childEnv)) {
		if (key.startsWith("NODE_TEST")) delete childEnv[key];
	}
	const cases: Array<[string, RegExp]> = [
		["tests/m4_5-anti-spaghetti.test.ts", /guard 7:/],
		["tests/m3-default-arsenal.test.ts", /pass 1|tests 1|# pass/],
		["tests/m7a-arsenal-evolution.test.ts", /pass|tests/],
	];
	for (const [rel, marker] of cases) {
		const res = spawnSync(process.execPath, ["--import", "tsx/esm", "--test", path.join(REPO_ROOT, rel)], {
			cwd: REPO_ROOT,
			encoding: "utf8",
			env: childEnv as NodeJS.ProcessEnv,
			timeout: 300_000,
		});
		const output = `${res.stdout || ""}\n${res.stderr || ""}`;
		assert.equal(res.status, 0, `${rel} must pass:\n${output.slice(-4000)}`);
		assert.match(output, marker, `${rel} output must contain expected marker`);
		if (rel.endsWith("m4_5-anti-spaghetti.test.ts")) {
			assert.equal(/✖/.test(output), false, `anti-spaghetti reported a failing guard:\n${output.slice(-3000)}`);
		}
	}
});
