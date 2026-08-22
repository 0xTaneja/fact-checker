#!/usr/bin/env node
// Builds data/verity.json — per-outlet bias records crawled from Verity
// (Improve the News). Their story pages embed, for every cited source, a
// two-axis label no other rater offers: LR (1 left → 5 right) and CP
// (1 critical → 5 pro-establishment). The second axis is the point — every
// other bias source measures left–right only.
//
// Crawling is what their robots.txt invites (Allow: / — only /api/ is out of
// bounds) and the labels are LLM-generated on their side, which is why the
// provenance key is `verity_llm` and the pipeline treats it as display-only,
// like every estimate. Aggregated across recent stories: an outlet's label is
// the mean of its appearances, and the appearance count rides along so a
// one-appearance outlet is legible as weakly evidenced.
//
//     node scripts/refresh-verity.mjs [storyCount=350]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "verity.json");
const UA = { "User-Agent": "Mozilla/5.0 (compatible; geo-fact-checker)" };
const STORIES = Number(process.argv[2]) || 350;

const get = async (url) => {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`${res.status} on ${url}`);
  return res.text();
};

const locs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

const host = (u) => {
  try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch { return null; }
};

// Newest year first, newest entries last within a sitemap — walk backwards.
const index = locs(await get("https://www.verity.news/sitemaps/story-index.xml"))
  .sort().reverse();

const stories = [];
for (const sitemap of index) {
  if (stories.length >= STORIES) break;
  const entries = locs(await get(sitemap)).reverse();
  stories.push(...entries.slice(0, STORIES - stories.length));
}
console.log(`crawling ${stories.length} stories…`);

// domain → accumulated LR/CP appearances
const acc = new Map();
let crawled = 0;
let failed = 0;
for (const url of stories) {
  try {
    const html = (await get(url)).replace(/\\"/g, '"');
    for (const m of html.matchAll(/"title":"([^"]{1,80})","url":"(https?:\/\/[^"]+?)","fid":"[^"]*","LR":(\d+),"CP":(\d+)/g)) {
      const domain = host(m[2]);
      if (!domain) continue;
      const a = acc.get(domain) ?? { name: m[1], lrSum: 0, cpSum: 0, n: 0 };
      a.lrSum += Number(m[3]);
      a.cpSum += Number(m[4]);
      a.n++;
      acc.set(domain, a);
    }
    crawled++;
    if (crawled % 50 === 0) console.log(`  ${crawled}/${stories.length} stories, ${acc.size} outlets so far`);
  } catch {
    failed++;
  }
  await new Promise((r) => setTimeout(r, 300)); // polite
}

// One appearance is an anecdote, not a rating.
const outlets = {};
for (const [domain, a] of acc) {
  if (a.n < 2) continue;
  outlets[domain] = {
    name: a.name,
    lr: Math.round((a.lrSum / a.n) * 10) / 10,
    cp: Math.round((a.cpSum / a.n) * 10) / 10,
    n: a.n,
  };
}

fs.writeFileSync(OUT, JSON.stringify({
  fetched: new Date().toISOString().slice(0, 10),
  storiesCrawled: crawled,
  provenance: "verity_llm — LLM-generated labels from verity.news story pages",
  scale: { lr: "1 left → 5 right", cp: "1 critical → 5 pro-establishment" },
  outlets,
}, null, 1));

console.log(`  ${crawled} stories crawled (${failed} failed), ${Object.keys(outlets).length} outlets with 2+ appearances`);
console.log(`  → ${OUT}`);
