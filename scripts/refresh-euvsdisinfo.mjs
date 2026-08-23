#!/usr/bin/env node
// Builds data/euvsdisinfo.json — recent cases from the EUvsDisinfo database
// (EU StratCom Task Force), the one professional rulings corpus that sits
// entirely outside the ClaimReview world: pro-Kremlin disinformation claims,
// each dated and ruled on, none of them reachable through the Google Fact
// Check API or the Data Commons feed.
//
// Harvested from the public case archive listing, which is server-rendered
// and paginates by offset — 20 cases per page, claim title + date + link.
// The disproof text lives on per-case pages a bot cannot open, so the record
// carries the ruling and the link, and the reader clicks through for the
// reasoning. Attribution: EUvsDisinfo / EU East StratCom Task Force. An
// official export/licence is still worth an email (emails-for-production.md);
// this listing harvest is the polite interim.
//
//     node scripts/refresh-euvsdisinfo.mjs [maxCases=1500]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "euvsdisinfo.json");
const MAX = Number(process.argv[2]) || 1500;
const UA = { "User-Agent": "Mozilla/5.0 (compatible; geo-fact-checker)" };

const ROW = /<a class="b-archive__database-item" href="(\/report\/[^"]+)">[\s\S]*?item-date">(\d{2})\.(\d{2})\.(\d{4})<[\s\S]*?DISINFO:<\/span>\s*([\s\S]*?)<\/span>/g;

const cases = [];
const seen = new Set();
for (let offset = 0; cases.length < MAX; offset += 20) {
  const res = await fetch(`https://euvsdisinfo.eu/disinformation-cases/?offset=${offset}`, {
    headers: UA, signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) { console.error(`  stopped at offset ${offset}: HTTP ${res.status}`); break; }
  const html = await res.text();
  let fresh = 0;
  for (const m of html.matchAll(ROW)) {
    const url = `https://euvsdisinfo.eu${m[1]}`;
    if (seen.has(url)) continue;
    seen.add(url);
    fresh++;
    cases.push({
      claim: m[5].replace(/\s+/g, " ").trim(),
      url,
      reviewDate: `${m[4]}-${m[3]}-${m[2]}`,
    });
  }
  if (!fresh) break; // past the end of the archive
  if (offset % 200 === 0 && offset > 0) console.log(`  ${cases.length} cases so far…`);
  await new Promise((r) => setTimeout(r, 300)); // polite
}

fs.writeFileSync(OUT, JSON.stringify({
  fetched: new Date().toISOString().slice(0, 10),
  attribution: "EUvsDisinfo — EU East StratCom Task Force (euvsdisinfo.eu)",
  count: cases.length,
  cases,
}, null, 1));
console.log(`  ${cases.length} cases → ${OUT}`);
