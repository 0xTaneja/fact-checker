import fs from "node:fs";
import { atomicWrite, readJson } from "./storage.mjs";
import { ProviderError } from "./http.mjs";

// Cached bytes are a fallback for an explicit offline rebuild, never evidence
// that an upstream source was refreshed. Conditional GETs update checkedAt.
export async function fetchCachedText(url, cachePath, { offline = false, fetchImpl = fetch } = {}) {
  const metadata = readJson(`${cachePath}.meta.json`, {});
  if (offline) {
    if (!fs.existsSync(cachePath)) throw new Error("Offline rebuild is missing a required cached download");
    return { text: fs.readFileSync(cachePath, "utf8"), metadata: { ...metadata, offline: true } };
  }
  const hasCache = fs.existsSync(cachePath);
  const headers = hasCache ? { ...(metadata.etag ? { "If-None-Match": metadata.etag } : {}), ...(metadata.lastModified ? { "If-Modified-Since": metadata.lastModified } : {}) } : {};
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(180000) });
  if (response.status !== 304 && !response.ok) throw new ProviderError("error", `Download returned HTTP ${response.status}`);
  const at = new Date().toISOString();
  if (response.status === 304) {
    if (!hasCache) throw new Error("Provider returned 304 without a local copy");
    const next = { ...metadata, checkedAt: at, offline: false };
    atomicWrite(`${cachePath}.meta.json`, JSON.stringify(next));
    return { text: fs.readFileSync(cachePath, "utf8"), metadata: next };
  }
  const text = await response.text();
  if (!text.trim()) throw new Error("Refusing to replace a cached download with an empty response");
  const next = { url, checkedAt: at, fetchedAt: at, etag: response.headers.get("etag"), lastModified: response.headers.get("last-modified"), offline: false };
  atomicWrite(cachePath, text); atomicWrite(`${cachePath}.meta.json`, JSON.stringify(next));
  return { text, metadata: next };
}
