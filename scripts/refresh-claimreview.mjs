#!/usr/bin/env node
// Builds data/claimreview.json.gz — a local mirror of Google's Data Commons
// ClaimReview bulk feed (CC BY), the whole markup-tool corpus in one file.
//
// Why mirror instead of only querying the Fact Check Tools API: the API answers
// claim-at-a-time and returns claim + rating + URL, nothing else. The feed
// carries what the API withholds — the rating explanation, the URLs where the
// claim appeared, the claim's own date — and it enables corpus-scale joins the
// API cannot do at all: every ruling naming one claimant is a speaker's track
// record. Google retired ClaimReview search snippets in June 2025, so the feed
// is also insurance: mirror it while it exists.
//
// The mirror is gitignored and local-only (~250k reviews). Where the file is
// absent — a fresh clone, the serverless deploy — every consumer quietly runs
// API-only, so this is an enrichment, never a dependency.
//
//     npm run refresh-claimreview

import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FEED = "https://storage.googleapis.com/datacommons-feeds/claimreview/latest/data.json";
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "claimreview.json.gz");

console.log("fetching the Data Commons ClaimReview feed (~200 MB)…");
const res = await fetch(FEED, { signal: AbortSignal.timeout(900_000) });
if (!res.ok) throw new Error(`feed returned ${res.status}`);
const feed = JSON.parse(await res.text());

// One compact record per review, in the exact field names claimReviewSearch()
// returns — so the two backends merge without a translation layer.
const seen = new Set();
const reviews = [];
for (const el of feed.dataFeedElement ?? []) {
  for (const cr of el.item ?? []) {
    if (cr?.["@type"] !== "ClaimReview" || !cr.url || seen.has(cr.url)) continue;
    seen.add(cr.url);
    reviews.push({
      claim: cr.claimReviewed?.trim() || null,
      claimant: cr.itemReviewed?.author?.name ?? null,
      claimDate: cr.itemReviewed?.datePublished ?? null,
      publisher: cr.author?.name ?? "unknown",
      publisherSite: cr.author?.url ?? null,
      url: cr.url,
      title: null,
      rating: cr.reviewRating?.alternateName ?? null,
      reviewDate: cr.datePublished ?? null,
      // The two fields the query API never returns.
      explanation: cr.reviewRating?.ratingExplanation?.trim() || null,
      appearances: (cr.itemReviewed?.appearance ?? []).map((a) => a?.url).filter(Boolean),
    });
  }
}

fs.writeFileSync(OUT, zlib.gzipSync(JSON.stringify({
  built: feed.dateModified ?? null,
  fetched: new Date().toISOString().slice(0, 10),
  licence: "CC BY (Data Commons fact-check feed)",
  count: reviews.length,
  reviews,
}), { level: 9 }));

const withClaimant = reviews.filter((r) => r.claimant).length;
console.log(`  ${reviews.length} reviews (${withClaimant} with a named claimant)`);
console.log(`  → ${OUT} (${(fs.statSync(OUT).size / 1024 / 1024).toFixed(1)} MB)`);
