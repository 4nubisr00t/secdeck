import * as fs from "node:fs";
import * as path from "node:path";
import { CheckpointStore } from "../hanako/lib/checkpoint-store.js";
import { atomicWriteSync } from "../hanako/shared/safe-fs.js";
import {
	type CheckpointRow,
	type WorkspaceRow,
	getCheckpointById,
	getWorkspaceById,
	insertAuditLog,
	insertCheckpointRow,
} from "./db.js";
import { resolveSafeWorkspacePath } from "./workspace-manager.js";

const MAX_CHECKPOINT_KB = 512;

function getWorkspaceStore(ws: WorkspaceRow): CheckpointStore {
	return new CheckpointStore(path.join(ws.root_dir, ".checkpoints"));
}

export async function captureCheckpoint(opts: {
	workspace: WorkspaceRow;
	sessionId: string | null;
	toolName: string;
	targetPath: string;
}): Promise<CheckpointRow | null> {
	if (!opts.targetPath) return null;

	const root = path.resolve(opts.workspace.root_dir);
	const resolved = path.isAbsolute(opts.targetPath)
		? path.resolve(opts.targetPath)
		: path.resolve(root, opts.targetPath);

	if (resolved !== root && !resolved.startsWith(root + path.sep)) {
		return null;
	}
	if (!fs.existsSync(resolved)) return null;

	const stat = fs.statSync(resolved);
	if (!stat.isFile()) return null;

	// Use OpenHanako's atomic CheckpointStore (handles binary filtering & NUL detection)
	const store = getWorkspaceStore(opts.workspace);
	const diskId = await store.save({
		sessionPath: opts.sessionId || "default",
		tool: opts.toolName,
		filePath: resolved,
		maxSizeKb: MAX_CHECKPOINT_KB,
		source: "llm",
		reason: `tool-${opts.toolName}`,
	});
	if (!diskId) return null;

	const relPath = path.relative(root, resolved).replace(/\\/g, "/");
	const content = fs.readFileSync(resolved, "utf8");
	return insertCheckpointRow({
		workspace_id: opts.workspace.id,
		session_id: opts.sessionId,
		tool_name: opts.toolName,
		file_path: relPath,
		content,
		size_bytes: stat.size,
	});
}

export async function rollbackCheckpoint(checkpointId: string): Promise<{ ok: boolean; filePath: string }> {
	const chk = getCheckpointById(checkpointId);
	if (!chk) throw new Error(`Checkpoint not found: ${checkpointId}`);
	const ws = getWorkspaceById(chk.workspace_id);
	if (!ws) throw new Error(`Workspace not found for checkpoint: ${chk.workspace_id}`);

	const target = resolveSafeWorkspacePath(ws, chk.file_path);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	atomicWriteSync(target, chk.content);

	insertAuditLog({
		workspace_id: ws.id,
		session_id: chk.session_id,
		tool_name: "checkpoint_rollback",
		args_preview: `${chk.id} -> ${chk.file_path}`,
		decision: "approved",
		reason: `Rolled back to checkpoint ${chk.id}`,
	});

	return { ok: true, filePath: chk.file_path };
}
