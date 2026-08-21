// Builds data/factcheck-publishers.json — the scope of each fact-check publisher
// Google's Fact Check Tools API can return.
//
// Why this exists: the API indexes every ClaimReview publisher, and a large
// share of them are single-city desks — "9News Truth Test", "CBS4 Reality
// Check", "Fort Worth Report". A ruling on a county commissioner is not
// evidence about a national claim, and with a page size of ten it can crowd
// out the publisher that actually covered the story. Armando's instruction was
// explicit: state, province and national yes; local city no.
//
// Source is the Claim Solutions tab of the directory spreadsheet, which already
// carries a "Coverage level" column. Run:
//
//     npm run refresh-factcheck-publishers
//
// A domain can appear at more than one scope — cbsnews.com publishes both the
// national CBS News Fact Check and the local CBS Minnesota Reality Check, and
// gigafact.org fronts a national desk plus a dozen state and city ones. The
// widest scope wins, because dropping CBS News to filter out a Minnesota desk
// that shares its domain would cost far more than it saves.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const XLSX = path.join(ROOT, "data", "active_fact_checking_directory_reliability_bias_context_expanded_2026_english.xlsx");
const OUT = path.join(ROOT, "data", "factcheck-publishers.json");

// ── minimal xlsx reader ─────────────────────────────────────────────────────
// This workbook stores every cell inline (t="str", no sharedStrings table) and
// namespaces every element, so the general-purpose readers are more machinery
// than the two columns we need.

function unzipEntry(buf, name) {
  // Central directory: find the entry, then inflate its local record.
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("not a zip file");
  let off = buf.readUInt32LE(eocd + 16);
  const count = buf.readUInt16LE(eocd + 10);
  for (let i = 0; i < count; i++) {
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const entry = buf.toString("utf8", off + 46, off + 46 + nameLen);
    const local = buf.readUInt32LE(off + 42);
    if (entry === name) {
      const lNameLen = buf.readUInt16LE(local + 26);
      const lExtraLen = buf.readUInt16LE(local + 28);
      const start = local + 30 + lNameLen + lExtraLen;
      const method = buf.readUInt16LE(local + 8);
      const compSize = buf.readUInt32LE(off + 20);
      const raw = buf.subarray(start, start + compSize);
      return method === 0 ? raw : zlib.inflateRawSync(raw);
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`entry not found: ${name}`);
}

const colIdx = (ref) => {
  const m = /^([A-Z]+)/.exec(ref);
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

const unescape = (s) => s
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&amp;/g, "&").trim();

function sheetRows(xml) {
  const rows = [];
  const rowRe = /<(?:[a-z0-9]+:)?row\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9]+:)?row>/gi;
  const cellRe = /<(?:[a-z0-9]+:)?c\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:[a-z0-9]+:)?c>)/gi;
  const tRe = /<(?:[a-z0-9]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9]+:)?t>/gi;
  const vRe = /<(?:[a-z0-9]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9]+:)?v>/i;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const cells = [];
    let cm;
    cellRe.lastIndex = 0;
    while ((cm = cellRe.exec(rm[1]))) {
      const refM = /r="([A-Z]+\d+)"/.exec(cm[1] ?? "");
      const idx = refM ? colIdx(refM[1]) : cells.length;
      const body = cm[2] ?? "";
      let val = "";
      const isM = /<(?:[a-z0-9]+:)?is>([\s\S]*?)<\/(?:[a-z0-9]+:)?is>/i.exec(body);
      if (isM) {
        const parts = [];
        let tm;
        tRe.lastIndex = 0;
        while ((tm = tRe.exec(isM[1]))) parts.push(tm[1]);
        val = parts.join("");
      } else {
        val = vRe.exec(body)?.[1] ?? "";
      }
      while (cells.length < idx) cells.push("");
      cells[idx] = unescape(val);
    }
    rows.push(cells);
  }
  return rows;
}

// ── build ───────────────────────────────────────────────────────────────────

const HEADER_ROW = 3;          // rows 0-2 are the tab title and column groups
const CLAIM_SOLUTIONS = "xl/worksheets/sheet3.xml";

const domainOf = (url) => {
  try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); }
  catch { return null; }
};

// Language is not filtered here. The Fact Check Tools API is already queried
// with languageCode=en, so a Spanish desk never reaches us in the first place —
// and excluding them by name here had a nasty side effect: PolitiFact's only
// row marked "National" is its Español edition, so dropping it demoted
// politifact.com, the flagship US fact-checker, to state scope.

const rows = sheetRows(unzipEntry(fs.readFileSync(XLSX), CLAIM_SOLUTIONS).toString("utf8"));
const header = rows[HEADER_ROW];
const col = (name) => header.indexOf(name);
const iName = col("Name"), iType = col("Solution type");
const iCoverage = col("Coverage level"), iSite = col("Website");
if ([iName, iType, iCoverage, iSite].some((i) => i < 0)) {
  throw new Error("Claim Solutions columns moved — check the sheet layout");
}

// national > state > local, so the widest scope a domain publishes at wins.
const RANK = { national: 3, state: 2, local: 1 };
const scopeOf = (coverage) =>
  /Global|National|Multi-state/i.test(coverage) ? "national"
    : /State \/ province/i.test(coverage) ? "state"
      : /Local \/ city/i.test(coverage) ? "local" : null;

const best = new Map();
for (const r of rows.slice(HEADER_ROW + 1)) {
  const name = r[iName];
  if (!name || !/Fact-check publisher \/ archive/i.test(r[iType] ?? "")) continue;
  const scope = scopeOf(r[iCoverage] ?? "");
  const domain = domainOf(r[iSite] ?? "");
  if (!scope || !domain) continue;
  const prev = best.get(domain);
  if (!prev || RANK[scope] > RANK[prev]) best.set(domain, scope);
}

const bucket = (s) => [...best.entries()].filter(([, v]) => v === s).map(([d]) => d).sort();
const out = {
  generated: new Date().toISOString().slice(0, 10),
  source: "Claim Solutions tab, active_fact_checking_directory_reliability_bias_context_expanded_2026_english.xlsx",
  note: "Widest scope wins per domain. Used to rank prior rulings, never to drop "
    + "them: the directory files NPR Fact Check as local and PolitiFact as state, "
    + "so a hard filter on this column would delete the best sources we have.",
  national: bucket("national"),
  state: bucket("state"),
  local: bucket("local"),
};

fs.writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);
console.log(
  `factcheck-publishers.json: ${out.national.length} national, ` +
  `${out.state.length} state, ${out.local.length} local-only`,
);
