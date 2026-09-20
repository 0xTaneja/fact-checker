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
// The mirror is gitignored. The Vercel build prepares and traces a fresh copy;
// other installations can run this command independently.
//
//     npm run refresh-claimreview

import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWrite } from "../integrations/storage.mjs";
import { unpackReviews } from "../integrations/reviews.mjs";

const FEED = "https://storage.googleapis.com/datacommons-feeds/claimreview/latest/data.json";
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "claimreview.json.gz");

export async function refreshClaimReview({ output = OUT, fetchImpl = fetch, log = console.log } = {}) {
  log("Fetching the public Data Commons ClaimReview feed…");
  const res = await fetchImpl(FEED, { signal: AbortSignal.timeout(900_000) });
  if (!res.ok) throw new Error(`feed returned ${res.status}`);
  const feed = JSON.parse(await res.text());

// One compact record per review, in the exact field names claimReviewSearch()
// returns — so the two backends merge without a translation layer.
  const reviews = unpackReviews(feed, "datacommons");
  if (!reviews.length) throw new Error("No valid ClaimReview records; previous snapshot retained");

  const snapshot = {
  built: feed.dateModified ?? null,
  fetched: new Date().toISOString().slice(0, 10),
  fetchedAt: new Date().toISOString(),
  sourceUrl: FEED,
  licence: "CC BY (Data Commons fact-check feed)",
  count: reviews.length,
  reviews,
  };
  atomicWrite(output, zlib.gzipSync(JSON.stringify(snapshot), { level: 9 }));

  const withClaimant = reviews.filter((r) => r.claimant).length;
  log(`  ${reviews.length} reviews (${withClaimant} with a named claimant)`);
  log(`  → ${output} (${(fs.statSync(output).size / 1024 / 1024).toFixed(1)} MB)`);
  return snapshot;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await refreshClaimReview();
