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
import { fetchCachedText } from "../integrations/downloads.mjs";
import { atomicWrite, saveSnapshot } from "../integrations/storage.mjs";
import { parseIfcn } from "../integrations/parsers.mjs";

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
  // IFCN's public signatory directory. Membership metadata, not a truth rating.
  ifcn: "https://ifcn-cop-prod-server-8q9x7.ondigitalocean.app/api/organization/signatories",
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

const sourceSnapshots = {};
async function fetchText(url, cachePath) {
  const downloaded = await fetchCachedText(url, cachePath, { offline: process.argv.includes("--offline") });
  sourceSnapshots[Object.keys(SOURCES).find((k) => SOURCES[k] === url) ?? path.basename(cachePath)] = downloaded.metadata;
  console.log(`  ${path.basename(cachePath)}: ${downloaded.metadata.offline ? "offline cache" : "checked upstream"}`);
  return downloaded.text;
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

  // ── IFCN: current signatory directory ────────────────────────────────────
  const ifcn = parseIfcn(JSON.parse(await fetchText(SOURCES.ifcn, path.join(cache, "ifcn-directory.json"))));
  let ifcnRows = 0;
  for (const row of ifcn) {
    if (row.status !== "verified") continue;
    upsert(row.domain, { ifcnVerified: true });
    ifcnRows++;
  }
  if (!ifcnRows) throw new Error("IFCN returned no verified publishers; existing tables retained");
  if (!process.argv.includes("--offline")) saveSnapshot("ifcn", ifcn, { sourceUrl: SOURCES.ifcn });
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

  // ── Verity (crawled, LLM-origin): the second bias axis ────────────────────
  // From scripts/refresh-verity.mjs — LR (left→right) plus CP (critical→
  // pro-establishment), the axis no other rater measures. Cache-only: absent
  // file, absent column, nothing breaks.
  const verityPath = path.join(DATA, "verity.json");
  if (fs.existsSync(verityPath)) {
    const v = JSON.parse(fs.readFileSync(verityPath, "utf8")).outlets ?? {};
    for (const [domain, r] of Object.entries(v)) upsert(domain, { verity: r });
    console.log(`  verity     ${Object.keys(v).length} outlets`);
  }

  // ── SCOPE (self-generated): the outlets no rater covers ───────────────────
  // Our own profiles for the crypto/AI trade press, generated by the Apache-2.0
  // SCOPE profiler. Self-generated means display-only forever: our ratings
  // counting toward our own verdicts would be circular.
  const scopePath = path.join(DATA, "scope-profiles.json");
  if (fs.existsSync(scopePath)) {
    const s = JSON.parse(fs.readFileSync(scopePath, "utf8")).outlets ?? {};
    for (const [domain, r] of Object.entries(s)) upsert(domain, { scope: r });
    console.log(`  scope      ${Object.keys(s).length} outlets (self-generated)`);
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
  atomicWrite(authorityPath, zlib.gzipSync(ranked.join("\n"), { level: 9 }));
  console.log(`  majestic   ${ranked.length} rows → authority.txt.gz`);

  // ── AllSides (CC BY-NC 4.0): the second human bias rater ─────────────────
  // From the harvested ratings API dump (data/allsides.json, gitignored). The
  // API returns names without domains, so rows are joined to domains through
  // names we already trust — the Pew hand-map and Verity crawl names — plus
  // slug candidates verified against the Majestic million. A row that no
  // route can pin to a domain is dropped, never guessed: a wrong join
  // silently attaches one outlet's politics to another.
  const asPath = path.join(DATA, "allsides.json");
  if (fs.existsSync(asPath)) {
    const AS_BIAS = {
      left: "left", "lean left": "lean-left", center: "center",
      "lean right": "lean-right", right: "right", mixed: "mixed",
    };
    const nameKey = (s) => String(s ?? "").toLowerCase()
      .replace(/\([^)]*\)/g, "").replace(/^the\s+/, "")
      .replace(/[^a-z0-9 ]+/g, "").replace(/\s+/g, " ").trim();

    // Domains for names, most-trusted route first — later routes never
    // overwrite an earlier claim.
    const name2dom = new Map();
    const claim = (name, domain) => {
      const k = nameKey(name);
      if (k && !name2dom.has(k)) name2dom.set(k, domain);
    };
    // Hand-verified rows the automatic routes cannot pin — or would pin to
    // the WRONG site: "The Free Press" is thefp.com, and the slug route would
    // hand its lean-right to freepress.org, a different and progressive
    // organisation; "Morning Star" is the UK socialist paper, not the
    // investment-research firm at morningstar.com; "The Nation" is the US
    // magazine, not the Pakistani daily at nation.com.pk. Names that used to
    // resolve through Wikipedia RSP row names live here now that RSP is gone.
    // Where an outlet moved domain (MSNBC → ms.now, The Times → thetimes.com)
    // the rating goes to the row that already carries the other raters' data,
    // so one row speaks for the outlet.
    const AS_DOMAIN = {
      "The Business Times": "businesstimes.com.sg", // the Singapore paper; IBT has its own row
      "The Free Press": "thefp.com",
      "Morning Star": "morningstaronline.co.uk",
      "The Nation": "thenation.com",
      "Yahoo News": "news.yahoo.com",
      "International Business Times": "ibtimes.com",
      "MS NOW": "msnbc.com",
      "The Times": "thetimes.co.uk",
      "GB News": "gbnews.uk",
      "PinkNews": "pinknews.co.uk",
      "Jacobin": "jacobinmag.com",
      "Blaze Media": "theblaze.com",
      "The Epoch Times": "theepochtimes.com",
      "Infowars": "infowars.com",
      "Occupy Democrats": "occupydemocrats.com",
      "Christian Science Monitor": "csmonitor.com",
      "Deseret News": "deseret.com",
      "FrontPage Magazine": "frontpagemag.com",
      "CNET": "cnet.com",
      "NewsNation": "newsnationnow.com",
      "Voice of America": "voanews.com",
      "GLAAD": "glaad.org",
      "Salon": "salon.com",
      "Southern Poverty Law Center": "splcenter.org",
      "Vox": "vox.com",
      "Deutsche Welle": "dw.com",
      "Heavy.com": "heavy.com",
      "New York Daily News": "nydailynews.com",
      "U.S. News & World Report": "usnews.com",
      "Cato Institute": "cato.org",
      "Daily Express": "express.co.uk",
      "Independent Journal Review": "ijr.com",
      "Media Research Center": "mrc.org",
      "Sky News Australia": "skynews.com.au",
      "Breitbart News": "breitbart.com",
      "Daily Mail": "dailymail.co.uk",
      "One America News Network": "oann.com",
      "The Cradle": "thecradle.co",
      "The Onion": "theonion.com",
      "Vogue": "vogue.com",
    };
    for (const [name, domain] of Object.entries(AS_DOMAIN)) claim(name, domain);
    for (const [name, domain] of Object.entries(PEW_DOMAIN)) claim(name, domain);
    for (const [domain, v] of outlets) {
      if (v.verity?.name) claim(v.verity.name, domain);
    }

    // One outlet, several desks: "Fox News", "Fox News (Opinion)". The plain
    // row speaks for the outlet; differing desk verdicts are marked split.
    const byId = new Map();
    for (const page of JSON.parse(fs.readFileSync(asPath, "utf8"))) {
      for (const r of page?.data?.results ?? []) byId.set(r.id, r);
    }
    const groups = new Map();
    for (const r of byId.values()) {
      const type = r.newsSourceType?.name;
      if (!["News Media", "Fact Check", "News Aggregator", "Think Tank / Policy Group"].includes(type)) continue;
      const bias = AS_BIAS[String(r.newsBias?.title ?? "").toLowerCase()];
      if (!bias) continue; // "Not Rated" rows carry nothing worth joining
      const k = nameKey(r.title);
      if (!k) continue;
      (groups.get(k) ?? groups.set(k, []).get(k)).push({ title: r.title.trim(), bias });
    }

    const rankedSet = new Set(ranked);
    const claimed = new Set();
    let joined = 0;
    let slugged = 0;
    for (const [k, rows] of groups) {
      let domain = name2dom.get(k);
      if (!domain) {
        // Slug route, verified: the name as a bare domain, only when that
        // domain demonstrably exists (Majestic top million) and the slug is
        // long enough that a collision is implausible.
        const slug = k.replace(/ /g, "");
        if (slug.length >= 6) {
          domain = [`${slug}.com`, `${slug}.org`, `${slug}.net`, `${slug}.news`, `the${slug}.com`]
            .find((c) => rankedSet.has(c));
          if (domain) slugged++;
        }
        if (!domain) continue;
      }
      if (claimed.has(domain)) continue;
      claimed.add(domain);
      const primary = rows.find((r) => !r.title.includes("(")) ?? rows[0];
      const biases = new Set(rows.map((r) => r.bias));
      upsert(domain, {
        allsides: {
          bias: primary.bias,
          name: primary.title,
          ...(biases.size > 1 ? { split: true } : {}),
        },
      });
      joined++;
    }
    console.log(`  allsides   ${byId.size} rows → ${joined} domains (${slugged} via verified slug)`);
  }

  const table = Object.fromEntries(
    [...outlets.entries()].map(([d, v]) => [d, Object.fromEntries(Object.entries(v).filter(([, x]) => x != null))]),
  );

  const out = path.join(DATA, "ratings.json");
  atomicWrite(out, JSON.stringify({
    generatedAt: new Date().toISOString(),
    sourceSnapshots,
    builtFrom: Object.keys(SOURCES),
    licences: {
      idiap: "Apache-2.0", iffy: "MIT", ifcn: "Public signatory directory; redistribution terms not verified", majestic: "CC BY 3.0",
      pew: "Pew Research Center — free reuse with attribution",
      allsides: "CC BY-NC 4.0 (AllSides) — noncommercial use only, attribution required",
    },
    outlets: table,
  }));

  const rated = Object.values(table).filter((v) => v.bias || v.factual != null).length;
  console.log(`\n  → ${out}  (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
  console.log(`    ${Object.keys(table).length} domains, ${rated} with a bias/factual rating`);
  console.log(`  → ${authorityPath}  (${(fs.statSync(authorityPath).size / 1024 / 1024).toFixed(1)} MB)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
