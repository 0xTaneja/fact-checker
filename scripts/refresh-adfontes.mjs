#!/usr/bin/env node
// Builds data/adfontes.json — Ad Fontes Media's ratings, from the dataset
// their interactive chart page embeds in __NEXT_DATA__ (one unauthenticated
// GET; 4,625 sources with domain, bias and reliability on their native
// scales, ownership and coverage).
//
// PROTOTYPE ONLY. This data is "© Ad Fontes Media, All Rights Reserved" —
// unlike every other source in the table there is no licence to stand on, so
// the file is gitignored, loaded as a runtime overlay that never enters the
// committed ratings table, and must be replaced by their licensed Data
// Platform before anything ships publicly (see emails-for-production.md).
// Their free-use grant covers education and non-commercial use, which is what
// this private deployment is.
//
//     npm run refresh-adfontes

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "adfontes.json");
const PAGE = "https://app.adfontesmedia.com/chart/interactive";

const res = await fetch(PAGE, {
  headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36" },
  redirect: "follow",
  signal: AbortSignal.timeout(60_000),
});
if (!res.ok) throw new Error(`chart page returned ${res.status}`);
const html = await res.text();
const m = /<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s.exec(html);
if (!m) throw new Error("no __NEXT_DATA__ on the chart page — layout changed");

/** The dataset is the one large array of source objects, wherever the page
 *  keeps it this week. Hunted rather than hard-pathed so a Next.js reshuffle
 *  fails loudly here instead of silently returning nothing. */
function hunt(o) {
  if (Array.isArray(o)) {
    if (o.length > 800 && o[0] && typeof o[0] === "object" && "bias_mean" in o[0]) return o;
    for (const v of o) { const r = hunt(v); if (r) return r; }
  } else if (o && typeof o === "object") {
    for (const v of Object.values(o)) { const r = hunt(v); if (r) return r; }
  }
  return null;
}
const sources = hunt(JSON.parse(m[1]));
if (!sources) throw new Error("dataset array not found in __NEXT_DATA__");

const norm = (d) => String(d ?? "").toLowerCase().replace(/^\.+/, "").replace(/^www\./, "").trim();

const outlets = {};
for (const s of sources) {
  const domain = norm(s.domain);
  if (!domain || !domain.includes(".")) continue;
  outlets[domain] = {
    name: s.moniker_name ?? null,
    // Native scales, unconverted: bias −42 (left) … +42 (right), reliability
    // 0…64. The labels are theirs and carry the meaning.
    bias: s.bias_mean != null ? Math.round(s.bias_mean * 10) / 10 : null,
    biasLabel: s.bias_label ?? null,
    reliability: s.reliability_mean != null ? Math.round(s.reliability_mean * 10) / 10 : null,
    reliabilityLabel: s.reliability_label ?? null,
    coverage: s.coverage ?? null,
    owner: Array.isArray(s.ownership) && s.ownership.length ? s.ownership.map((o) => o?.name ?? o).join(", ") : null,
  };
}

fs.writeFileSync(OUT, JSON.stringify({
  fetched: new Date().toISOString().slice(0, 10),
  provenance: "adfontes — © Ad Fontes Media, All Rights Reserved. PROTOTYPE ONLY: gitignored, never committed, never shipped; replace with their licensed Data Platform for production.",
  scale: { bias: "-42 left .. +42 right", reliability: "0 .. 64, higher is better" },
  outlets,
}, null, 1));
console.log(`  ${Object.keys(outlets).length} outlets → ${OUT}`);
