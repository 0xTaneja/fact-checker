import path from "node:path";
import { PROJECT, readJson, readSnapshot, freshness } from "./storage.mjs";
import { enabled, configured } from "./catalog.mjs";
import { request, publicUrl, runProvider, integer, ProviderError } from "./http.mjs";
import { cofactsReviews } from "./cofacts.mjs";

export const normalizedText = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
export function canonicalUrl(value) {
  const valid = publicUrl(value);
  if (!valid) return null;
  const u = new URL(valid);
  u.hash = ""; u.hostname = u.hostname.replace(/^www\./, "");
  for (const key of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|ref$|ref_src$)/i.test(key)) u.searchParams.delete(key);
  u.searchParams.sort();
  return u.href.replace(/\/$/, "").replace(/^http:/, "https:");
}
export const validDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s) && Number.isFinite(Date.parse(s)) && +s.slice(0, 4) >= 1900 ? s : null;
const arr = (x) => Array.isArray(x) ? x : x == null ? [] : [x];
const str = (x) => typeof x === "string" ? x.trim() || null : null;

export function normalizeReview(raw, provider) {
  if (!raw || typeof raw !== "object") return null;
  const url = publicUrl(raw.url ?? raw.link ?? raw.review_url ?? raw.fact_check_url);
  const claim = str(raw.claimReviewed ?? raw.claim ?? raw.claim_text);
  if (!url || !claim) return null;
  const author = arr(raw.author)[0] ?? {};
  const item = arr(raw.itemReviewed)[0] ?? {};
  const rating = arr(raw.reviewRating)[0] ?? {};
  return {
    claim, url, claimant: str(raw.claimant ?? item.author?.name ?? raw["itemReviewed.author.name"]),
    claimDate: validDate(raw.claimDate ?? item.datePublished ?? raw["itemReviewed.datePublished"]),
    publisher: str(raw.publisher?.name ?? raw.publisher ?? raw.source?.name ?? raw["source.name"] ?? author.name ?? raw["author.name"]) ?? "Unknown publisher",
    publisherSite: publicUrl(raw.publisherSite ?? raw.publisher?.site ?? raw.source?.url ?? raw["source.url"] ?? author.url ?? raw["author.url"])
      ?? new URL(url).origin,
    title: str(raw.title), rating: str(raw.rating ?? raw.verdict_raw ?? rating.alternateName ?? raw["reviewRating.alternateName"]),
    reviewDate: validDate(raw.reviewDate ?? raw.datePublished ?? raw.published_at_normalized ?? raw.published_at),
    explanation: str(raw.explanation ?? rating.ratingExplanation ?? raw["reviewRating.ratingExplanation"]),
    appearances: [...new Set([
      ...arr(raw.appearances ?? item.appearance), ...arr(item.firstAppearance), raw["itemReviewed.firstAppearance.url"],
      ...Object.entries(raw).filter(([key]) => /^itemReviewed\.appearance\.\d+\.url$/.test(key)).map(([, value]) => value),
    ].map((a) => publicUrl(a?.url ?? a)).filter(Boolean))],
    reviewKind: provider === "cofacts" ? "community" : provider === "fullfact" ? "monitoring" : provider === "veridi" ? "manual_comparison" : raw.reviewKind ?? "published",
    foundVia: [...new Set([provider, ...arr(raw.foundVia)].filter(Boolean))],
    ...(raw.id ? { providerId: String(raw.id) } : {}),
    ...(str(raw.language) ? { language: raw.language } : {}),
  };
}

// Schema.org objects, an Insights array, a DataFeed, and documented CSV column
// names all land in the same record. Unknown envelopes fail at refresh time.
export function unpackReviews(payload, provider) {
  const walk = (v) => {
    if (Array.isArray(v)) return v.flatMap(walk);
    if (!v || typeof v !== "object") return [];
    if (v["@type"] === "ClaimReview" || v.claimReviewed || (v.claim && (v.url || v.link || v.review_url)) || (v.claim_text && (v.url || v.fact_check_url))) return [v];
    return ["dataFeedElement", "item", "@graph", "reviews", "items", "data", "claimReviews", "ClaimReview", "records", "claims"].flatMap((k) => v[k] ? walk(v[k]) : []);
  };
  return mergeReviews(walk(payload).map((r) => normalizeReview(r, provider)).filter(Boolean));
}

export function mergeReviews(reviews) {
  const merged = new Map();
  for (const r of reviews) {
    const url = canonicalUrl(r?.url);
    if (!url || !r.claim) continue;
    // An article can check several claims. Never collapse those into one ruling.
    const key = `${url}\n${normalizedText(r.claim)}${r.reviewKind === "community" ? `\n${r.providerId}` : ""}`;
    const old = merged.get(key);
    if (!old) { merged.set(key, { ...r, foundVia: r.foundVia ?? [] }); continue; }
    const newest = (Date.parse(r.reviewDate) || 0) > (Date.parse(old.reviewDate) || 0) ? r : old;
    merged.set(key, {
      ...old, ...newest,
      explanation: newest.explanation || old.explanation || r.explanation,
      claimant: newest.claimant || old.claimant || r.claimant,
      foundVia: [...new Set([...old.foundVia, ...(r.foundVia ?? [])])],
      appearances: [...new Set([...(old.appearances ?? []), ...(r.appearances ?? [])])],
      ratingVariants: [...new Set([...(old.ratingVariants ?? []), old.rating, r.rating].filter(Boolean))],
    });
  }
  return [...merged.values()];
}

const STOP = new Set("the a an of in on to and or is was were are has have had by for from with that this it as at be been said says their its".split(" "));
function terms(text) {
  const normalized = normalizedText(text);
  const words = normalized.match(/[\p{L}\p{N}]+(?:[.,][\p{N}]+)*/gu) ?? [];
  const out = words.filter((w) => w.length > 1 && !STOP.has(w));
  for (const run of normalized.match(/[\p{Script=Han}]{2,}/gu) ?? []) for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
  return [...new Set(out)];
}
const termCache = new WeakMap();
export function matchReviews(claim, reviews, limit = 20, { allowPassage = false } = {}) {
  const query = terms(claim);
  if (!query.length) return [];
  return reviews.map((r) => {
    let tokens = termCache.get(r);
    if (!tokens) { tokens = new Set(terms(r.claim)); termCache.set(r, tokens); }
    const overlap = query.filter((t) => tokens.has(t)).length;
    const exact = normalizedText(r.claim) === normalizedText(claim);
    const score = exact ? 1 : overlap / (allowPassage ? query.length : Math.max(query.length, tokens.size));
    return { ...r, match: exact ? "exact" : "related", matchScore: score, overlap };
  }).filter((r) => r.match === "exact" || (r.overlap >= Math.min(3, query.length) && r.matchScore >= (allowPassage ? 0.5 : 0.24)))
    .sort((a, b) => b.matchScore - a.matchScore || (Date.parse(b.reviewDate) || 0) - (Date.parse(a.reviewDate) || 0))
    .slice(0, limit).map(({ overlap, ...r }) => r);
}

export async function googleReviews(query, env, { pageSize = 30, publisher, language, fetchImpl, pages } = {}) {
  if (!configured(env, "FACTCHECK_API_KEY")) return { provider: "google", status: "needs_key", error: "FACTCHECK_API_KEY is not configured", reviews: [] };
  return runProvider("google", async () => {
    const reviews = []; let token; const seen = new Set(); let error = null;
    const maxPages = integer(pages ?? env.FACTCHECK_GOOGLE_PAGES, 2, 1, 5);
    for (let i = 0; i < maxPages; i++) {
      const params = new URLSearchParams({ query: query.slice(0, 200), pageSize: String(pageSize), key: env.FACTCHECK_API_KEY });
      const lang = language ?? env.FACTCHECK_LANGUAGE;
      if (lang && lang !== "auto") params.set("languageCode", lang);
      if (publisher) params.set("reviewPublisherSiteFilter", publisher);
      if (token) params.set("pageToken", token);
      let data;
      try { data = await request(`https://factchecktools.googleapis.com/v1alpha1/claims:search?${params}`, { fetchImpl }); }
      catch (e) { if (!reviews.length) throw e; error = e.message; break; }
      if (data.claims != null && !Array.isArray(data.claims)) throw new ProviderError("error", "Invalid Google claims response");
      for (const c of data.claims ?? []) for (const r of c.claimReview ?? []) {
        const review = normalizeReview({ claim: c.text, claimant: c.claimant, claimDate: c.claimDate, publisher: r.publisher?.name,
          publisherSite: r.publisher?.site ? `https://${r.publisher.site.replace(/^https?:\/\//, "")}` : null,
          url: r.url, title: r.title, rating: r.textualRating, reviewDate: r.reviewDate }, "google");
        if (review) reviews.push(review);
      }
      token = data.nextPageToken;
      if (!token || seen.has(token)) break;
      seen.add(token);
    }
    return { status: error ? "partial" : "ok", reviews: mergeReviews(reviews), error, truncated: Boolean(token) };
  });
}

export const DATASET_REVIEW_IDS = ["insights", "factcheckdatabase", "gigafact", "checkyourfact", "fullfact", "veridi"];
export function localReviews(claim, env = {}) {
  const statuses = [], matches = [];
  for (const id of DATASET_REVIEW_IDS) {
    if (!enabled(id, env)) { statuses.push({ provider: id, status: "disabled" }); continue; }
    const snap = readSnapshot(id, env);
    statuses.push({ provider: id, status: snap ? "ok" : id === "veridi" ? "manual_reference" : "needs_data", freshness: freshness(snap, ["gigafact", "checkyourfact"].includes(id) ? 2 : 7) });
    if (snap) matches.push(...matchReviews(claim, snap.items));
  }
  const dc = readJson(path.join(PROJECT, "data", "claimreview.json.gz"));
  statuses.push({ provider: "datacommons", status: dc ? "ok" : "needs_data", freshness: freshness(dc) });
  if (dc) matches.push(...matchReviews(claim, dc.reviews).map((r) => ({ ...r, foundVia: ["datacommons"], reviewKind: "published" })));
  const eu = readJson(path.join(PROJECT, "data", "euvsdisinfo.json"));
  if (eu?.cases) {
    const rows = eu.cases.map((c) => ({ claim: c.claim, url: c.url, publisher: "EUvsDisinfo (EU StratCom)", publisherSite: "https://euvsdisinfo.eu",
      rating: "Disinformation", reviewDate: c.reviewDate, foundVia: ["euvsdisinfo"], reviewKind: "published" }));
    matches.push(...matchReviews(claim, rows));
    statuses.push({ provider: "euvsdisinfo", status: "ok", freshness: freshness(eu) });
  }
  return { reviews: mergeReviews(matches), statuses };
}

export function sameSpeaker(a, b) {
  const name = (s) => normalizedText(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
  return name(a).length > 2 && name(a) === name(b);
}
export function localSpeakerReviews(speaker, env = {}) {
  return mergeReviews(DATASET_REVIEW_IDS.filter((id) => !["fullfact", "veridi"].includes(id) && enabled(id, env))
    .flatMap((id) => readSnapshot(id, env)?.items ?? []).filter((r) => (!r.reviewKind || r.reviewKind === "published") && sameSpeaker(r.claimant, speaker)));
}

export async function lookupReviews(claim, env, { fetchImpl } = {}) {
  const local = localReviews(claim.claim, env);
  const [google, cofacts] = await Promise.all([
    enabled("google", env) ? googleReviews(claim.claim, env, { language: claim.language, fetchImpl }) : { provider: "google", status: "disabled", reviews: [] },
    cofactsReviews(claim, env, { fetchImpl }),
  ]);
  const reviews = mergeReviews([...matchReviews(claim.claim, google.reviews ?? [], 30), ...local.reviews, ...(cofacts.reviews ?? [])])
    .sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0)).slice(0, 30);
  const statuses = [google, cofacts].map(({ reviews, ...s }) => ({ ...s, count: reviews?.length ?? 0 })).concat(local.statuses);
  const failures = statuses.filter((s) => !["ok", "disabled", "not_applicable", "manual_reference"].includes(s.status));
  return { reviews, statuses, error: failures.length ? failures.map((s) => `${s.provider}: ${s.error ?? s.status.replaceAll("_", " ")}`).join("; ") : null };
}
