import fs from "node:fs";
import zlib from "node:zlib";
import { request, runProvider, ProviderError, integer } from "./http.mjs";
import { saveSnapshot, readSnapshot, recordRefresh, freshness } from "./storage.mjs";
import { mergeReviews, googleReviews } from "./reviews.mjs";
import { parseDataset, parseIfcn, parseEfcsnProfile, parseDuke, parseGigafact, parseCheckYourFact, links } from "./parsers.mjs";

export const DATASETS = {
  insights: { file: "FACTCHECK_INSIGHTS_FILE", urlKey: "FACTCHECK_INSIGHTS_URL", token: "FACTCHECK_INSIGHTS_TOKEN", days: 1 },
  factcheckdatabase: { file: "FACTCHECK_DATABASE_FILE", urlKey: "FACTCHECK_DATABASE_URL", token: "FACTCHECK_DATABASE_TOKEN", days: 7 },
  // Full Fact AI has no public verification API contract. Its licensed exports
  // enter as monitoring records; they cannot masquerade as published verdicts.
  fullfact: { file: "FULLFACT_EXPORT_FILE", urlKey: "FULLFACT_EXPORT_URL", token: "FULLFACT_API_KEY", days: 1 },
  ifcn: { url: "https://ifcn-cop-prod-server-8q9x7.ondigitalocean.app/api/organization/signatories", days: 7 },
  efcsn: { url: "https://members.efcsn.com/signatories", days: 7 },
  duke: { url: "https://reporterslab.org/fact-checking/", days: 7 },
  gigafact: { url: "https://gigafact.org/wp-json/wp/v2/giga-fact-brief", days: 1 },
  checkyourfact: { url: "https://checkyourfact.com/", days: 1 },
};

async function mapLimit(items, count, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(count, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

async function downloadFile(spec, env, options) {
  if (env[spec.file]) {
    const file = env[spec.file]; const bytes = fs.readFileSync(file);
    return { text: (file.endsWith(".gz") ? zlib.gunzipSync(bytes) : bytes).toString(), sourceUrl: "local import", upstreamUpdatedAt: null };
  }
  const url = env[spec.urlKey];
  if (!url) throw new ProviderError("needs_access", `Configure ${spec.file} or ${spec.urlKey}`);
  const downloaded = await request(url, { ...options, raw: true, timeoutMs: 180000, maxBytes: 500_000_000,
    headers: env[spec.token] ? { Authorization: `Bearer ${env[spec.token]}` } : {} });
  // Signed URLs and file paths are credentials / local details, not provenance.
  const sourceUrl = new URL(url).origin + new URL(url).pathname;
  return { text: downloaded.text, sourceUrl, upstreamUpdatedAt: downloaded.headers.get("last-modified") };
}

export async function refreshDataset(id, env = {}, { fetchImpl, force = true } = {}) {
  const spec = DATASETS[id];
  if (!spec) throw new Error(`Unknown dataset: ${id}`);
  const previous = readSnapshot(id, env);
  if (!force && freshness(previous, spec.days).status === "current") return { provider: id, status: "cached", count: previous.count, fetchedAt: previous.fetchedAt };
  const result = await runProvider(id, async () => {
    const options = { fetchImpl, timeoutMs: 30000, maxBytes: 20_000_000 };
    let items, sourceUrl = spec.url, upstreamUpdatedAt = null;
    if (spec.file) {
      const downloaded = await downloadFile(spec, env, options);
      sourceUrl = downloaded.sourceUrl; upstreamUpdatedAt = downloaded.upstreamUpdatedAt;
      items = parseDataset(downloaded.text, id);
    } else if (id === "ifcn") {
      items = parseIfcn(await request(spec.url, options));
    } else if (id === "efcsn") {
      const { text } = await request(spec.url, { ...options, raw: true });
      const profiles = [...new Set(links(text, spec.url).map((l) => l.url).filter((u) => new URL(u).hostname === "members.efcsn.com" && new URL(u).pathname.startsWith("/organization/")))];
      if (!profiles.length) throw new ProviderError("error", "No EFCSN member profiles found");
      items = await mapLimit(profiles, 5, async (url) => parseEfcsnProfile((await request(url, { ...options, raw: true })).text, url));
    } else if (id === "duke") {
      items = parseDuke((await request(spec.url, { ...options, raw: true })).text);
    } else if (id === "gigafact") {
      const organizations = await request("https://gigafact.org/wp-json/wp/v2/giga-organization?per_page=100", options);
      items = [];
      for (let page = 1; page <= integer(env.FACTCHECK_FEED_PAGES, 2, 1, 25); page++) {
        const rows = await request(`${spec.url}?per_page=100&page=${page}`, options);
        items.push(...parseGigafact(rows, organizations));
        if (rows.length < 100) break;
      }
      items = mergeReviews([...items, ...(previous?.items ?? [])]);
    } else if (id === "checkyourfact") {
      const home = (await request(spec.url, { ...options, raw: true })).text;
      // The /feed currently redirects to the parent's general news feed.
      // Read only articles explicitly linked as fact checks by this publisher.
      const urls = links(home, spec.url).filter((l) => /^FACT CHECK:/i.test(l.text)).map((l) => l.url);
      const reports = await mapLimit([...new Set(urls)].slice(0, 12), 3, async (url) => {
        try { return parseCheckYourFact((await request(url, { ...options, raw: true })).text, url); }
        catch { return []; }
      });
      const google = await googleReviews("fact check", env, { publisher: "checkyourfact.com", pages: 1, pageSize: 50, fetchImpl });
      items = mergeReviews([...reports.flat(), ...(google.reviews ?? []).map((r) => ({ ...r, foundVia: [...r.foundVia, id] })), ...(previous?.items ?? [])]);
      if (!reports.flat().length && !google.reviews?.length) throw new ProviderError("unavailable", "No labelled Check Your Fact rulings retrieved; parent news feed excluded");
    }
    if (previous?.count > 20 && items.length < previous.count * 0.5 && !["gigafact", "checkyourfact"].includes(id)) {
      throw new ProviderError("review_required", "Dataset lost more than half its records; previous version retained");
    }
    const dates = items.map((r) => r.reviewDate).filter((d) => Number.isFinite(Date.parse(d))).sort((a, b) => Date.parse(b) - Date.parse(a));
    const saved = saveSnapshot(id, items, { sourceUrl, upstreamUpdatedAt, newestReviewAt: dates[0] ?? null, coverage: "provider available records" }, env);
    return { count: saved.count, fetchedAt: saved.fetchedAt, status: "ok" };
  });
  recordRefresh(id, { ...result, ...(result.status === "ok" ? { lastSuccessAt: result.fetchedAt } : {}) }, env);
  return result;
}

export async function refreshDatasets(env = {}, options = {}) {
  const ids = options.ids ?? Object.keys(DATASETS);
  const results = [];
  // A single writer updates the manifest; no read-modify-write race.
  for (const id of ids) {
    options.onProgress?.(`Refreshing ${id}`);
    const result = await refreshDataset(id, env, options);
    results.push(result); options.onProgress?.(`${id}: ${result.status}${result.count ? ` (${result.count} records)` : ""}`);
  }
  return results;
}

export function publisherCredentials(hostname, env = process.env, now = Date.now()) {
  return ["ifcn", "efcsn"].map((id) => {
    const snapshot = readSnapshot(id, env);
    const matches = (snapshot?.items ?? []).filter((r) => hostname === r.domain || hostname.endsWith(`.${r.domain}`));
    const row = matches.find((r) => r.status === "verified" && (!r.validUntil || Date.parse(r.validUntil) + 86400000 > now)) ?? matches[0];
    return { provider: id, ...(row ?? { status: snapshot ? "not_listed" : "unknown" }),
      freshness: freshness(snapshot, 30, now), verified: Boolean(row?.status === "verified" && (!row.validUntil || Date.parse(row.validUntil) + 86400000 > now) && freshness(snapshot, 30, now).status === "current") };
  });
}

export function discoveredPublishers(env = process.env) {
  return [...new Set([
    "checkyourfact.com", "gigafact.org",
    ...(readSnapshot("duke", env)?.items ?? []).filter((p) => p.status === "active").map((p) => p.domain),
    ...["ifcn", "efcsn"].flatMap((id) => (readSnapshot(id, env)?.items ?? []).filter((p) => p.status === "verified").map((p) => p.domain)),
  ])];
}
