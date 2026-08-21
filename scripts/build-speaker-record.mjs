#!/usr/bin/env node
// Builds data/speaker-record.json — how often a public figure's claims have
// been rated true or false, so "who is making this claim" has an answer that
// does not depend on an API key.
//
// Source: a CC BY 4.0 scrape of PolitiFact's speaker pages, published on Zenodo
// (record 19062297, scraped 2026-03-17) by Universidad de Oviedo and Karlsruhe
// UAS. The companion scraper is Apache-2.0, so this can be refreshed rather
// than waiting for the authors to publish again.
//
//     npm run refresh-speaker-record
//
// Why vendor it rather than call the Fact Check Tools API. That API only tells
// us about individual rulings, its claimant field is empty for most publishers,
// and without FACTCHECK_API_KEY it returns nothing at all — which is the state
// this project is actually in. PolitiFact publishes the aggregate directly:
// Donald Trump 1,148 rulings, 676 of them false or pants-on-fire; Barack Obama
// 603 rulings, 289 true or mostly true. That is a track record, and it costs
// one lookup in a local table.
//
// Attribution required by CC BY 4.0: ratings are PolitiFact's, via the Zenodo
// dataset above. The number shown is always PolitiFact's count, never ours.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data");
const CACHE = path.join(DATA, "politifact-speakers.json");
const OUT = path.join(DATA, "speaker-record.json");

const SOURCE = "https://zenodo.org/api/records/19062297/files/politifact.speakers.json/content";

/**
 * PolitiFact files anonymous viral content under a standing placeholder rather
 * than a person. "Facebook posts" has 3,124 rulings and is the single largest
 * entry in the file — as a speaker record it is meaningless, and matching a
 * real claimant against it would be worse than finding nothing. Matched
 * exactly, not by pattern: a regex for this list also caught Kent Conrad.
 */
const NOT_A_SPEAKER = new Set([
  "Facebook posts", "Instagram posts", "X posts", "Threads posts", "TikTok posts",
  "YouTube videos", "Viral image", "Bloggers", "Chain email", "Chain message",
  "Social Media",
]);

/**
 * Below three rulings there is no record to report — one "false" makes nobody a
 * serial fabricator, and 2,953 of the file's 4,843 entries have exactly one.
 */
const MIN_RULINGS = 3;

const COUNTS = [
  ["true_counts", "true"],
  ["mostly_true_counts", "mostlyTrue"],
  ["half_true_counts", "halfTrue"],
  ["mostly_false_counts", "mostlyFalse"],
  ["false_counts", "false"],
  ["pants_on_fire_counts", "pantsOnFire"],
];

async function load() {
  if (fs.existsSync(CACHE)) return JSON.parse(fs.readFileSync(CACHE, "utf8"));
  process.stdout.write(`  fetching ${SOURCE.slice(0, 70)}… `);
  const res = await fetch(SOURCE, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${res.status} fetching the speaker dataset`);
  const text = await res.text();
  console.log(`${(text.length / 1024 / 1024).toFixed(1)} MB`);
  fs.writeFileSync(CACHE, text);
  return JSON.parse(text);
}

/** Lowercase, unaccented, punctuation-free — the key a lookup can actually hit. */
export const speakerKey = (name) =>
  String(name ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

const raw = await load();
const speakers = {};
let skippedPlaceholder = 0;
let skippedThin = 0;

for (const s of raw) {
  if (!s?.name) continue;
  if (NOT_A_SPEAKER.has(s.name)) { skippedPlaceholder++; continue; }
  const counts = {};
  let total = 0;
  for (const [src, key] of COUNTS) {
    const n = Number(s[src]) || 0;
    if (n) counts[key] = n;
    total += n;
  }
  if (total < MIN_RULINGS) { skippedThin++; continue; }
  const key = speakerKey(s.name);
  if (!key) continue;
  // Keep the fuller record if a name collides.
  if (speakers[key] && speakers[key].total >= total) continue;
  speakers[key] = {
    name: s.name,
    total,
    counts,
    description: (s.description || "").trim().slice(0, 300) || undefined,
    url: s.speaker_url || undefined,
  };
}

fs.writeFileSync(OUT, `${JSON.stringify({
  source: "PolitiFact speaker pages, via Zenodo record 19062297 (scraped 2026-03-17)",
  licence: "CC BY 4.0 — ratings are PolitiFact's",
  minRulings: MIN_RULINGS,
  speakers,
}, null, 0)}\n`);

console.log(
  `speaker-record.json: ${Object.keys(speakers).length} speakers `
  + `(${skippedPlaceholder} viral-content placeholders and ${skippedThin} with fewer than ${MIN_RULINGS} rulings excluded) `
  + `— ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`,
);
