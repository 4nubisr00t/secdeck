// Thin compatibility barrel for the Milestone 2 agent-tree kernel.
// Existing routes keep importing from here without churn.
// Legacy migration note: old children used `workingDir: ws.root_dir`; each node now owns `.secdeck/runs/<runId>/`.
// The non-blocking `subagent_milestone` progress heartbeat is preserved in node-launcher.ts.
export * from "./agent-tree/node-launcher.js";
export * from "./agent-tree/tree-tools.js";
