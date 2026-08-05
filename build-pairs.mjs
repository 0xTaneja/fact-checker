// Probe C prep: build (claim, source-document) pairs from Probe B's retrieval
// results. Web pages fetched via Tavily /extract (5 URLs per credit), fallback
// to raw fetch + tag strip. X posts use the tweet text we already have.
// Output: pairs.json (~50 pairs across the 8 Probe B claims).
import fs from "node:fs";
import { loadEnv, loadClaims } from "./lib.mjs";

const env = loadEnv();
const claims = Object.fromEntries(loadClaims().map((c) => [c.id, c]));
const rows = fs.readFileSync("results/probe-b.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));

// Pick a diverse slice per claim: 2 tavily, 1 brave, 1 exa personal-site, 2 x-posts.
const wanted = [];
const byClaim = {};
for (const r of rows) (byClaim[r.id] ??= []).push(r);
for (const [id, rs] of Object.entries(byClaim)) {
  const take = (retriever, viaFilter, n) => {
    const row = rs.find((r) => r.retriever === retriever);
    if (!row) return [];
    return row.results.filter((x) => !viaFilter || x.via === viaFilter).slice(0, n);
  };
  const picks = [
    ...take("tavily", null, 2),
    ...take("brave", "brave:news", 1),
    ...take("exa", "exa:personal site", 1),
    ...take("xsearch", null, 2),
  ];
  for (const p of picks) wanted.push({ claim_id: id, ...p });
}
console.log(`${wanted.length} pairs selected; fetching content…`);

async function tavilyExtract(urls) {
  const res = await fetch("https://api.tavily.com/extract", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.TAVILY_API_KEY}` },
    body: JSON.stringify({ urls }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) return {};
  const body = await res.json();
  return Object.fromEntries((body.results ?? []).map((r) => [r.url, r.raw_content]));
}

async function rawFetch(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { "User-Agent": "Mozilla/5.0 (compatible; geo-probe)" } });
    const html = await res.text();
    return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 6000);
  } catch { return null; }
}

const pairs = [];
const webPairs = wanted.filter((w) => !w.via.startsWith("twitterapi"));
const xPairs = wanted.filter((w) => w.via.startsWith("twitterapi"));

// X posts: the advanced_search title already carries the tweet text.
for (const w of xPairs) {
  const text = w.title.replace(/^@[^:]+: /, "");
  if (text.length < 25) continue; // t.co-only stubs are useless as documents
  pairs.push({ claim_id: w.claim_id, claim: claims[w.claim_id].claim, url: w.url, via: w.via, doc: text });
}

// Web pages: Tavily extract in batches of 5, raw-fetch fallback.
for (let i = 0; i < webPairs.length; i += 5) {
  const batch = webPairs.slice(i, i + 5);
  const extracted = env.TAVILY_API_KEY ? await tavilyExtract(batch.map((b) => b.url)) : {};
  for (const w of batch) {
    let doc = extracted[w.url] ?? (await rawFetch(w.url));
    if (!doc || doc.length < 200) { console.log(`  drop (no content): ${w.url.slice(0, 80)}`); continue; }
    pairs.push({ claim_id: w.claim_id, claim: claims[w.claim_id].claim, url: w.url, via: w.via, doc: String(doc).slice(0, 6000) });
  }
  console.log(`  ${Math.min(i + 5, webPairs.length)}/${webPairs.length} web pages processed`);
}

fs.writeFileSync("pairs.json", JSON.stringify(pairs, null, 1));
console.log(`\nWrote pairs.json: ${pairs.length} pairs (${pairs.filter((p) => p.via.startsWith("twitterapi")).length} X posts, ${pairs.length - pairs.filter((p) => p.via.startsWith("twitterapi")).length} web docs)`);
