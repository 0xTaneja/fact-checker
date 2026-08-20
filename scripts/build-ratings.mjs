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
  // CC BY-SA 4.0. Community reliability consensus, one status per outlet —
  // the seven subpages of Wikipedia:Reliable sources/Perennial sources.
  wikiRsp: "https://en.wikipedia.org/w/api.php?action=parse&prop=wikitext&format=json&page=",
  // CC BY 3.0. Link-graph authority for ~1M domains — the only free signal
  // that reaches the long tail no human rater covers.
  majestic: "https://downloads.majestic.com/majestic_million.csv",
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

/**
 * Wikipedia's own reliability consensus, one status per domain: generally
 * reliable / no consensus / generally unreliable / deprecated / blacklisted.
 * Derived from repeated, closed noticeboard discussions rather than one
 * editorial team's criteria — a different kind of signal from idiap/MBFC, and
 * one that reaches outlets MBFC has never reviewed.
 *
 * The list lives across seven subpages (…/Perennial_sources/1 through /7);
 * each row carries a `class="s-<code>"` status marker and a
 * `{{WP:RSPUSES|domain1|domain2|…}}` template naming the domains it covers.
 */
const RSP_STATUS = { gr: "generally-reliable", nc: "no-consensus", gu: "generally-unreliable", d: "deprecated", bl: "blacklisted" };
// Best → worst. Some domains (Fox News, Bloomberg, Forbes, the Guardian, ~7%
// of the list) carry more than one row, because Wikipedia's own reliability
// verdict is topic-conditional ("politics and science" vs. everything else).
// We have no way to tell what topic a given article is about, so we take the
// most cautious status across a domain's rows rather than whichever row
// happened to be parsed last — silently picking by document order produced
// wrong results in testing. `blacklisted` is spam, not reliability (see the
// deprecated-only short-circuit below), so it's ranked but excluded when a
// non-blacklist status exists for the same domain.
const RSP_SEVERITY = { "generally-reliable": 0, "no-consensus": 1, "generally-unreliable": 2, deprecated: 3, blacklisted: 4 };

async function fetchWikiRsp(cache) {
  const perDomain = new Map(); // domain -> Set<status>
  for (let i = 1; i <= 7; i++) {
    const page = `Wikipedia:Reliable sources/Perennial sources/${i}`;
    const cachePath = path.join(cache, `wiki-rsp-${i}.wikitext`);
    let wikitext;
    if (fs.existsSync(cachePath)) {
      wikitext = fs.readFileSync(cachePath, "utf8");
    } else {
      const res = await fetch(SOURCES.wikiRsp + encodeURIComponent(page), {
        headers: { "User-Agent": "geo-fact-check (dev@geobrowser.io)" },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`wiki-rsp ${res.status} on subpage ${i}`);
      wikitext = (await res.json()).parse?.wikitext?.["*"] ?? "";
      fs.writeFileSync(cachePath, wikitext);
    }
    const rowRe = /\|- class="s-(\w+)"[^\n]*\n([\s\S]*?)(?=\n\|-|\n\|\})/g;
    let m;
    while ((m = rowRe.exec(wikitext))) {
      const status = RSP_STATUS[m[1]];
      if (!status) continue;
      const usesMatch = m[2].match(/\{\{WP:RSPUSES\|([^}]*)\}\}/);
      if (!usesMatch) continue;
      for (const d of usesMatch[1].split("|").map((s) => norm(s)).filter(Boolean)) {
        if (!perDomain.has(d)) perDomain.set(d, new Set());
        perDomain.get(d).add(status);
      }
    }
  }

  const out = new Map();
  for (const [domain, statuses] of perDomain) {
    const nonSpam = [...statuses].filter((s) => s !== "blacklisted");
    const pool = nonSpam.length ? nonSpam : [...statuses];
    out.set(domain, pool.reduce((worst, s) => (RSP_SEVERITY[s] > RSP_SEVERITY[worst] ? s : worst)));
  }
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

  // ── Wikipedia RSP (CC BY-SA 4.0): community reliability consensus ─────────
  const wikiRsp = await fetchWikiRsp(cache);
  for (const [domain, status] of wikiRsp) upsert(domain, { wikiConsensus: status, wikiConsensusFrom: "wikipedia-rsp" });
  console.log(`  wiki-rsp   ${wikiRsp.size} rows`);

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
  }
  console.log(`  wikidata   ${wikidataRows} rows${wikidataRows ? "" : "  (no cache — see scripts/README for the SPARQL query)"}`);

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
      idiap: "Apache-2.0", iffy: "MIT", ifcn: "CC0", majestic: "CC BY 3.0", wikiRsp: "CC BY-SA 4.0",
    },
    outlets: table,
  }));

  const rated = Object.values(table).filter((v) => v.bias || v.factual != null).length;
  console.log(`\n  → ${out}  (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
  console.log(`    ${Object.keys(table).length} domains, ${rated} with a bias/factual rating`);
  console.log(`  → ${authorityPath}  (${(fs.statSync(authorityPath).size / 1024 / 1024).toFixed(1)} MB)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
