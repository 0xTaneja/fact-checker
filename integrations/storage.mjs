import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const dataDir = (env = process.env) => env.FACTCHECK_DATA_DIR || path.join(PROJECT, "data", "integrations");
export const digest = (s) => crypto.createHash("sha256").update(s).digest("hex");
const cache = new Map();

export function atomicWrite(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, content, { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
}

// Revalidate the signature, including atomic replacement, in long-lived workers.
// A missing optional file can appear later without restarting the process.
export function readJson(file, fallback = null) {
  try {
    const s = fs.statSync(file);
    const signature = `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
    if (cache.get(file)?.signature === signature) return cache.get(file).value;
    const bytes = fs.readFileSync(file);
    const value = JSON.parse((file.endsWith(".gz") ? zlib.gunzipSync(bytes) : bytes).toString());
    cache.set(file, { signature, value });
    return value;
  } catch { cache.delete(file); return fallback; }
}

export function snapshotFile(id, env) {
  if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error("Invalid dataset identifier");
  return path.join(dataDir(env), `${id}.json.gz`);
}
export const readSnapshot = (id, env) => readJson(snapshotFile(id, env));

export function saveSnapshot(id, items, metadata = {}, env) {
  if (!Array.isArray(items) || !items.length) throw new Error(`${id}: refusing to replace a dataset with an empty or invalid response`);
  const snapshot = { schemaVersion: 1, provider: id, ...metadata, fetchedAt: new Date().toISOString(), count: items.length, items };
  atomicWrite(snapshotFile(id, env), zlib.gzipSync(JSON.stringify(snapshot)));
  return snapshot;
}

export function recordRefresh(id, status, env) {
  const file = path.join(dataDir(env), "refresh-status.json");
  const previous = readJson(file, {});
  atomicWrite(file, JSON.stringify({ ...previous, [id]: { ...previous[id], ...status, attemptedAt: new Date().toISOString() } }, null, 2));
}

export function freshness(snapshot, days = 7, now = Date.now()) {
  if (!snapshot) return { status: "missing", fetchedAt: null, upstreamUpdatedAt: null };
  const fetchedAt = snapshot.fetchedAt ?? snapshot.fetched ?? null;
  const at = Date.parse(fetchedAt);
  return {
    status: !Number.isFinite(at) ? "unknown" : now - at > days * 86400000 ? "stale" : "current",
    fetchedAt, upstreamUpdatedAt: snapshot.upstreamUpdatedAt ?? snapshot.built ?? /scraped (\d{4}-\d{2}-\d{2})/.exec(snapshot.source ?? "")?.[1] ?? null,
    count: snapshot.count ?? snapshot.items?.length ?? snapshot.reviews?.length ?? null,
    newestReviewAt: snapshot.newestReviewAt ?? null,
  };
}
