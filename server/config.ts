import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Resolve project root both when running via tsx (server/) and compiled (dist/server/)
export const ROOT_DIR = path.basename(path.resolve(__dirname, "..")) === "dist"
	? path.resolve(__dirname, "..", "..")
	: path.resolve(__dirname, "..");

function loadDotEnv(envPath: string): void {
	if (!fs.existsSync(envPath)) return;
	try {
		const raw = fs.readFileSync(envPath, "utf8");
		for (const line of raw.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;
			const eqIdx = trimmed.indexOf("=");
			if (eqIdx <= 0) continue;
			const key = trimmed.slice(0, eqIdx).trim();
			let val = trimmed.slice(eqIdx + 1).trim();
			if ((val.startsWith("\"") && val.endsWith("\"")) || (val.startsWith("'") && val.endsWith("'"))) {
				val = val.slice(1, -1);
			}
			if (key && process.env[key] === undefined) {
				process.env[key] = val;
			}
		}
	} catch (err) {
		console.warn("[config] ignored malformed .env content", err instanceof Error ? err.message : String(err));
	}
}

loadDotEnv(path.join(ROOT_DIR, ".env"));

export const PROJECT_ROOT = ROOT_DIR;

// Asset library (skills / kb / declarative toolpacks).
// Resolution order: SEC_ARSENAL_DIR env -> in-repo `sec-arsenal/` -> sibling `../sec-arsenal`.
// Even when the directory does not exist yet we keep the resolved path so runtime
// scanners can decide gracefully without throwing.
const bundledArsenalDir = path.join(PROJECT_ROOT, "sec-arsenal");
const siblingArsenalDir = path.resolve(PROJECT_ROOT, "..", "sec-arsenal");
const defaultArsenalDir = fs.existsSync(bundledArsenalDir) ? bundledArsenalDir : siblingArsenalDir;
export const SEC_ARSENAL_DIR = path.resolve((process.env.SEC_ARSENAL_DIR || "").trim() || defaultArsenalDir);

export interface ArsenalPaths {
	root: string;
	skillsDir: string;
	kbDir: string;
	packsDir: string;
	inventoryDir: string;
}

export function getArsenalPaths(): ArsenalPaths {
	return {
		root: SEC_ARSENAL_DIR,
		skillsDir: path.join(SEC_ARSENAL_DIR, "skills"),
		kbDir: path.join(SEC_ARSENAL_DIR, "kb"),
		packsDir: path.join(SEC_ARSENAL_DIR, "packs"),
		inventoryDir: path.join(SEC_ARSENAL_DIR, "inventory"),
	};
}

export const DATA_DIR = path.resolve(process.env.WORKBENCH_DATA_DIR || path.join(ROOT_DIR, "data"));
export const WORKSPACES_DIR = path.join(DATA_DIR, "workspaces");
export const DB_PATH = path.join(DATA_DIR, "workbench.db");

export const PI_AGENT_DIR = path.resolve(process.env.PI_CODING_AGENT_DIR || path.join(DATA_DIR, "pi-agent"));
export const IDAPRO_MCP_PATH = (process.env.IDAPRO_MCP_PATH || "").trim();

const candidateSkillDirs = [
	process.env.PI_PENTEST_SKILLS_DIR,
	...(process.env.WORKBENCH_EXTRA_SKILLS_DIRS || "")
		.split(new RegExp(`[${path.delimiter === ";" ? ";" : ":"},]`))
		.map((s) => s.trim()),
]
	.filter((p): p is string => Boolean(p))
	.map((p) => path.resolve(p));

export const EXTRA_SKILLS_DIRS = Array.from(new Set(candidateSkillDirs)).filter((dir) => fs.existsSync(dir));

export interface LocalKbPreset {
	name: string;
	rootPath: string;
	kind: string;
}

export interface LocalSkillSeed {
	bundleId: string;
	name: string;
	rootPath: string;
	defaultEnabled: boolean;
}

export interface LocalPresetsConfig {
	kbPresets: LocalKbPreset[];
	skillSeeds: LocalSkillSeed[];
}

export function loadLocalPresets(): LocalPresetsConfig {
	const file = path.resolve(process.env.WORKBENCH_LOCAL_PRESETS_FILE || path.join(DATA_DIR, "local-presets.json"));
	if (!fs.existsSync(file)) {
		return { kbPresets: [], skillSeeds: [] };
	}
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<LocalPresetsConfig>;
		return {
			kbPresets: Array.isArray(parsed.kbPresets) ? parsed.kbPresets : [],
			skillSeeds: Array.isArray(parsed.skillSeeds) ? parsed.skillSeeds : [],
		};
	} catch {
		return { kbPresets: [], skillSeeds: [] };
	}
}

export const HOST = process.env.HOST || "127.0.0.1";
export const PORT = Number(process.env.PORT) || 4100;
export const CLIENT_DIST_DIR = path.join(ROOT_DIR, "dist", "client");
