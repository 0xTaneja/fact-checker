import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { refreshDatasets } from "./datasets.mjs";
import { PROJECT, dataDir, atomicWrite, readJson } from "./storage.mjs";

const run = promisify(execFile);
const LEGACY = { ratings: "build-ratings.mjs", claimreview: "refresh-claimreview.mjs", "accepted-sources": "refresh-accepted-sources.mjs" };

// Used by both the command and the dedicated Hatchet worker. The lock stops
// simultaneous refreshes from clobbering the manifest or a previous snapshot.
export async function refreshFactcheckData(env, { force = false, legacy = Object.keys(LEGACY), onProgress = () => {} } = {}) {
  const dir = dataDir(env); fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, "refresh.lock");
  let handle;
  try { handle = fs.openSync(lock, "wx", 0o600); }
  catch (error) { if (error.code === "EEXIST") return { status: "busy", message: "Another refresh holds the lock" }; throw error; }
  fs.writeFileSync(handle, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  const results = [];
  try {
    results.push(...await refreshDatasets(env, { force, onProgress }));
    const previous = readJson(path.join(dir, "maintenance.json"), {});
    for (const id of legacy) {
      if (!LEGACY[id]) throw new Error(`Unknown legacy dataset: ${id}`);
      const last = previous.results?.find((r) => r.provider === id && r.status === "ok");
      const days = id === "ratings" ? 7 : 1;
      if (!force && last && Date.now() - Date.parse(last.checkedAt) < days * 86400000) { results.push(last); continue; }
      onProgress(`Refreshing ${id}`);
      try {
        await run(process.execPath, [path.join(PROJECT, "scripts", LEGACY[id])], {
          cwd: PROJECT, env: { ...process.env, ...env }, timeout: 20 * 60 * 1000, maxBuffer: 8_000_000,
        });
        results.push({ provider: id, status: "ok", checkedAt: new Date().toISOString() });
      } catch {
        results.push({ provider: id, status: "error", error: `Refresh failed; run node scripts/${LEGACY[id]} for details`, checkedAt: new Date().toISOString() });
      }
      onProgress(`${id}: ${results.at(-1).status}`);
    }
    const failed = results.filter((r) => !["ok", "cached", "needs_access", "unavailable"].includes(r.status));
    const report = { status: failed.length ? "partial" : "ok", checkedAt: new Date().toISOString(), results };
    atomicWrite(path.join(dir, "maintenance.json"), JSON.stringify(report, null, 2));
    return report;
  } finally { fs.closeSync(handle); fs.unlinkSync(lock); }
}
