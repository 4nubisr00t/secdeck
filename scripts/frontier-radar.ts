import * as path from "node:path";
import {
	MAX_RADAR_ITEMS_PER_DIGEST,
	runFrontierRadar,
	saveRadarDigestFile,
} from "../server/eval/frontier-radar.js";

const rootDir = path.resolve(
	path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
	"..",
);
const statePath = path.join(rootDir, "evals", "radar_seen.json");
const outDir = path.join(rootDir, "evals", "radar");

const digest = await runFrontierRadar({
	statePath,
	maxItems: MAX_RADAR_ITEMS_PER_DIGEST,
});
const outPath = saveRadarDigestFile(outDir, digest);
console.log(
	`[frontier-radar] fetched=${digest.totalFetched} new=${digest.newCandidates} selected=${digest.selected.length}/${MAX_RADAR_ITEMS_PER_DIGEST} skippedSeen=${digest.skippedSeen}`,
);
console.log(`[frontier-radar] digest saved: ${outPath}`);
