#!/usr/bin/env node
// Builds data/ratings.json — the vendored outlet table the fact-checker reads.
//
// Vendored rather than fetched at runtime for three reasons: a check should not
// depend on GitHub being up, a serverless instance has nowhere to cache a 20 MB
// download, and a rating that changes underneath us mid-benchmark makes scores
// incomparable. Re-run this deliberately: `npm run refresh-ratings`.
//
// Every field records WHICH source it came from. Armando is building a merged
// rater of his own and will hand us its output; when that arrives it becomes
// one more provenance key rather than a rewrite, and a reader can still be told
// "MBFC says left-center" instead of an unattributable average.

import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DATA = path.join(ROOT, "data");

const SOURCES = {
  // Apache-2.0. Deliberately chosen over the larger unlicensed MBFC dumps:
  // measured against our own results both cover the same 40% of outlets we
  // actually cite, so the extra rows buy nothing and the licence buys a lot.
  idiap: "https://raw.githubusercontent.com/idiap/Factual-Reporting-and-Political-Bias-Web-Interactions/main/data/mbfc_raw.csv",
  // MIT. Unreliable-domains blocklist.
  iffy: "https://opensheet.elk.sh/1ck1_FZC-97uDLIlvRJDTrGqBk0FuDe9yHkluROgpGS8/Iffy-news",
  // CC0. Verified fact-checking organisations.
  ifcn: "https://raw.githubusercontent.com/IFCN/verified-signatories/main/list",
  // CC BY 3.0. Link-graph authority for ~1M domains — the only free signal
  // that reaches the long tail no human rater covers.
  majestic: "https://downloads.majestic.com/majestic_million.csv",
  // Pew Research Center, News Media Tracker (American Trends Panel wave 165,
  // 9,482 US adults). Free to use with attribution. Thirty outlets only, but it
  // is the one free source that measures something no rater does: how many
  // people actually go there, and how differently Republicans and Democrats
  // trust it. Armando asked for exactly this — "the New York Times is generally
  // recognized as high reliability, but its popularity is very low" — and no
  // reliability rating can answer it, because reach and quality are different
  // questions. Tab 2 of the published sheet; tab 1 is the methodology notes.
  pew: "https://opensheet.elk.sh/10UKS5LiJi9qmPshiBAH0Hoelgvto1qYCoW2qNTo2hVg/2",
};

/**
 * Pew names its outlets for readers, not machines, so the thirty rows have to
 * be pointed at domains by hand. Written out in full rather than fuzzy-matched:
 * a wrong guess here silently attaches one outlet's audience to another's, and
 * thirty lines is a cheap price for never having to wonder.
 *
 * "The Joe Rogan Experience" is deliberately absent — it is a podcast with no
 * news domain to key on, and mapping it to a platform URL would attach its
 * audience to Spotify.
 */
const PEW_DOMAIN = {
  "ABC News": "abcnews.go.com",
  "NBC News": "nbcnews.com",
  "CBS News": "cbsnews.com",
  Telemundo: "telemundo.com",
  "The Wall Street Journal": "wsj.com",
  "New York Post": "nypost.com",
  NPR: "npr.org",
  "The Hill": "thehill.com",
  "The Atlantic": "theatlantic.com",
  "The Guardian": "theguardian.com",
  Forbes: "forbes.com",
  "The Associated Press": "apnews.com",
  Newsmax: "newsmax.com",
  Breitbart: "breitbart.com",
  Univision: "univision.com",
  "Fox News": "foxnews.com",
  CNN: "cnn.com",
  MSNBC: "msnbc.com",
  "The New York Times": "nytimes.com",
  "The Washington Post": "washingtonpost.com",
  PBS: "pbs.org",
  Axios: "axios.com",
  "USA Today": "usatoday.com",
  HuffPost: "huffpost.com",
  Newsweek: "newsweek.com",
  Politico: "politico.com",
  "BBC News": "bbc.com",
  "The Daily Wire": "dailywire.com",
  "Tucker Carlson Network": "tuckercarlson.com",
};

const norm = (h) =>
  String(h ?? "").toLowerCase().trim()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");

/** MBFC's factual-reporting wording → a 0-100 score. Armando works in scores
 *  ("a bunch of scores… for credibility, reliability"), so the number is what
 *  we store; the UI renders a category from it. */
const FACTUAL_SCORE = {
  "very high": 95, high: 85, "mostly factual": 70, mixed: 50, low: 25, "very low": 10,
};

/** MBFC's five-way bias wording → our canonical labels. */
const BIAS_LABEL = {
  left: "left", "left-center": "lean-left", "least biased": "center",
  "right-center": "lean-right", right: "right",
  "pro-science": "center", conspiracy: "fringe", "questionable sources": "fringe", satire: "satire",
};

async function fetchText(url, cachePath) {
  if (cachePath && fs.existsSync(cachePath)) return fs.readFileSync(cachePath, "utf8");
  process.stdout.write(`  fetching ${url.slice(0, 72)}… `);
  const res = await fetch(url, { signal: AbortSignal.timeout(900_000) });
  if (!res.ok) throw new Error(`${res.status} on ${url}`);
  const text = await res.text();
  console.log(`${(text.length / 1024 / 1024).toFixed(1)} MB`);
  if (cachePath) fs.writeFileSync(cachePath, text);
  return text;
}

/** Minimal CSV row splitter — handles the quoted fields these files contain. */
function splitCsv(line) {
  const out = []; let cur = ""; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted; }
    else if (c === "," && !quoted) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

async function main() {
  fs.mkdirSync(DATA, { recursive: true });
  const cache = process.env.RATINGS_CACHE_DIR || DATA;
  const outlets = new Map();
  const upsert = (domain, patch) => {
    const d = norm(domain);
    if (!d || !d.includes(".")) return;
    outlets.set(d, { ...(outlets.get(d) ?? {}), ...patch });
  };

  // ── idiap (Apache-2.0): bias + factual reporting + credibility ────────────
  const idiap = await fetchText(SOURCES.idiap, path.join(cache, "idiap-mbfc.csv"));
  let idiapRows = 0;
  for (const line of idiap.split("\n").slice(1)) {
    if (!line.trim()) continue;
    const [source, country, bias, factual, , mediaType] = splitCsv(line);
    const factScore = FACTUAL_SCORE[String(factual).toLowerCase().trim()];
    upsert(source, {
      bias: BIAS_LABEL[String(bias).toLowerCase().trim()] ?? null,
      biasFrom: BIAS_LABEL[String(bias).toLowerCase().trim()] ? "mbfc" : undefined,
      factual: factScore ?? null,
      factualFrom: factScore != null ? "mbfc" : undefined,
      country: country?.trim() || undefined,
      mediaType: mediaType?.trim() || undefined,
    });
    idiapRows++;
  }
  console.log(`  idiap      ${idiapRows} rows`);

  // ── Iffy (MIT): unreliable-domain blocklist ───────────────────────────────
  const iffy = JSON.parse(await fetchText(SOURCES.iffy, path.join(cache, "iffy.json")));
  for (const row of iffy) upsert(row.Domain, { blocklisted: true, blocklistFrom: "iffy" });
  console.log(`  iffy       ${iffy.length} rows`);

  // ── IFCN (CC0): verified fact-checking organisations ──────────────────────
  const ifcn = await fetchText(SOURCES.ifcn, path.join(cache, "ifcn.txt"));
  let ifcnRows = 0;
  for (const line of ifcn.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    upsert(line, { ifcnVerified: true });
    ifcnRows++;
  }
  console.log(`  ifcn       ${ifcnRows} rows`);

  // ── Pew (attribution): who actually reads it, and who trusts it ───────────
  // Kept apart from the reliability score on purpose. Reach is not quality —
  // conflating them would let a large audience vouch for a careless outlet and
  // penalise a careful one nobody reads, which is the exact confusion Armando
  // pointed at. The partisan split rides along because a source Republicans and
  // Democrats trust equally is telling a reader something a single average hides.
  const pew = JSON.parse(await fetchText(SOURCES.pew, path.join(cache, "pew.json")));
  const num = (v) => {
    const n = Number(String(v ?? "").replace(/[^0-9.-]/g, ""));
    return Number.isFinite(n) ? n : undefined;
  };
  const byOutlet = new Map();
  for (const row of pew) {
    const domain = PEW_DOMAIN[row.Outlet_Display];
    if (!domain) continue;
    const a = byOutlet.get(domain) ?? {};
    const total = num(row.Total);
    if (row.Measure === "use") a.reach = total;
    else if (row.Measure === "heard-of") a.awareness = total;
    else if (row.Measure === "trust") {
      a.trust = total;
      a.trustRepublican = num(row["Rep/Lean Rep"]);
      a.trustDemocrat = num(row["Dem/Lean Dem"]);
    } else if (row.Measure === "distrust") a.distrust = total;
    byOutlet.set(domain, a);
  }
  for (const [domain, a] of byOutlet) {
    upsert(domain, { audience: { ...a, from: "pew", year: 2025 } });
  }
  const unmapped = [...new Set(pew.map((r) => r.Outlet_Display))].filter((n) => !PEW_DOMAIN[n]);
  console.log(`  pew        ${byOutlet.size} outlets${unmapped.length ? `  (skipped: ${unmapped.join(", ")})` : ""}`);

  // ── Wikidata (CC0): who owns the outlet ───────────────────────────────────
  // Political alignment is a dead end here — only 403 of 168,000 news-outlet
  // items carry it, and none of the outlets we actually cite. Ownership is a
  // different story: 59× better covered, and for a reader deciding how to weigh
  // a source, "owned by Alibaba" is both more useful than a left/right arrow
  // and a verifiable fact rather than a judgement we would have to defend.
  const wdPath = path.join(cache, "wikidata-outlets.json");
  let wikidataRows = 0;
  if (fs.existsSync(wdPath)) {
    const bindings = JSON.parse(fs.readFileSync(wdPath, "utf8")).results?.bindings ?? [];
    for (const b of bindings) {
      const domain = norm(b.website?.value);
      if (!domain) continue;
      const owner = b.ownerLabel?.value;
      const country = b.countryLabel?.value;
      // Skip Wikidata's Q-id placeholders, which appear when a label is missing.
      const patch = {};
      if (owner && !/^Q\d+$/.test(owner)) patch.owner = owner;
      if (country && !/^Q\d+$/.test(country)) patch.wdCountry = country;
      if (Object.keys(patch).length) { upsert(domain, patch); wikidataRows++; }
    }
  } else {
    // The Wikidata step is the one source with no URL to re-fetch: it comes
    // from a SPARQL query someone ran by hand and cached. Rebuilding without
    // that cache used to drop ownership for 10,560 outlets and country for
    // 30,050 — silently, because the run still exits 0 and every other column
    // looks right. Carrying the previous table's values forward makes a refresh
    // safe to run on a machine that never had the cache.
    const prev = path.join(DATA, "ratings.json");
    if (fs.existsSync(prev)) {
      const old = JSON.parse(fs.readFileSync(prev, "utf8")).outlets ?? {};
      for (const [domain, v] of Object.entries(old)) {
        const patch = {};
        if (v.owner) patch.owner = v.owner;
        if (v.wdCountry) patch.wdCountry = v.wdCountry;
        if (Object.keys(patch).length) { upsert(domain, patch); wikidataRows++; }
      }
      console.log(`  wikidata   ${wikidataRows} rows carried over from the previous table (no cache)`);
    }
  }
  if (fs.existsSync(wdPath) || !wikidataRows) {
    console.log(`  wikidata   ${wikidataRows} rows${wikidataRows ? "" : "  (no cache — see scripts/README for the SPARQL query)"}`);
  }

  // ── Majestic (CC BY 3.0): link-graph authority for the long tail ──────────
  // Written to its own gzipped file rather than folded into the table above.
  // All million rows are kept — the obscure outlets are the entire point of
  // this column and a top-N cut would drop exactly those — but as a rank-
  // ordered domain list, so a domain's rank IS its line number. That loses no
  // information and takes 7 MB instead of the 32 MB the same data costs as
  // JSON key/value pairs, which matters because this ships in a serverless
  // bundle and is parsed at cold start.
  const majestic = await fetchText(SOURCES.majestic, path.join(cache, "majestic.csv"));
  const ranked = [];
  for (const line of majestic.split("\n").slice(1)) {
    if (!line.trim()) continue;
    const domain = norm(splitCsv(line)[2]);
    if (domain) ranked.push(domain);
  }
  const authorityPath = path.join(DATA, "authority.txt.gz");
  fs.writeFileSync(authorityPath, zlib.gzipSync(ranked.join("\n"), { level: 9 }));
  console.log(`  majestic   ${ranked.length} rows → authority.txt.gz`);

  const table = Object.fromEntries(
    [...outlets.entries()].map(([d, v]) => [d, Object.fromEntries(Object.entries(v).filter(([, x]) => x != null))]),
  );

  const out = path.join(DATA, "ratings.json");
  fs.writeFileSync(out, JSON.stringify({
    builtFrom: Object.keys(SOURCES),
    licences: {
      idiap: "Apache-2.0", iffy: "MIT", ifcn: "CC0", majestic: "CC BY 3.0",
      pew: "Pew Research Center — free reuse with attribution",
    },
    outlets: table,
  }));

  const rated = Object.values(table).filter((v) => v.bias || v.factual != null).length;
  console.log(`\n  → ${out}  (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
  console.log(`    ${Object.keys(table).length} domains, ${rated} with a bias/factual rating`);
  console.log(`  → ${authorityPath}  (${(fs.statSync(authorityPath).size / 1024 / 1024).toFixed(1)} MB)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
