// Probe B: multi-modal retrieval coverage. For a subset of benchmark claims,
// query Tavily / Exa / Brave / twitterapi.io directly and measure what each
// surfaces that the Probe A verdict engines never saw — especially X posts
// and blogs. Retrievers without keys are skipped.
// Usage: node probe-b.mjs [--only claim-id]
import fs from "node:fs";
import { loadEnv, loadClaims } from "./lib.mjs";
import { tavily, exa, brave, xsearch } from "./retrievers.mjs";

const env = loadEnv();
const RETRIEVERS = { tavily, exa, brave, xsearch };

// 8 claims: 6 real across spaces/buckets + 2 corrupted (opposing-evidence test).
const SUBSET = ["real-03", "real-21", "real-39", "real-60", "real-79", "real-88", "corrupt-46", "corrupt-79"];

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
const claims = loadClaims().filter((c) => (only ? c.id === only : SUBSET.includes(c.id)));

// Everything Probe A engines already saw, per claim (model + api-level).
function probeAUrls() {
  const seen = {};
  for (const f of ["gemini", "claude", "perplexity"]) {
    const p = `results/${f}.jsonl`;
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, "utf8").trim().split("\n")) {
      const r = JSON.parse(line);
      const urls = [...(r.sources ?? []), ...(r.api_sources ?? [])].map((s) => s.url).filter(Boolean);
      (seen[r.id] ??= new Set());
      for (const u of urls) { try { seen[r.id].add(new URL(u).href); } catch {} }
    }
  }
  return seen;
}

const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
function modality(u) {
  const h = host(u);
  if (/(^|\.)x\.com$|twitter\.com$/.test(h)) return "x-post";
  if (/reddit\.com$/.test(h)) return "forum";
  if (/medium\.com$|substack\.com$|wordpress\.|blogspot\.|github\.io$|mirror\.xyz$|paragraph\.xyz$/.test(h)) return "blog";
  if (/\.gov$|sec\.gov$|europa\.eu$|\.mil$/.test(h)) return "official";
  return "web";
}

const seenA = probeAUrls();
fs.writeFileSync("results/probe-b.jsonl", "");
const totals = {};

for (const claim of claims) {
  console.log(`\n════ ${claim.id} [${claim.space}/${claim.bucket}/${claim.kind}] ════`);
  console.log(`claim: ${claim.claim.slice(0, 110)}`);
  const aSeen = seenA[claim.id] ?? new Set();
  const aHosts = new Set([...aSeen].map(host));

  for (const [name, fn] of Object.entries(RETRIEVERS)) {
    let results;
    try { results = await fn(claim, env); }
    catch (e) { results = [{ error: String(e).slice(0, 150) }]; }
    if (results === null) { console.log(`  [${name}] skipped (no key)`); continue; }
    const errs = results.filter((r) => r.error);
    const ok = results.filter((r) => !r.error && r.url);
    // dedupe by url
    const uniq = [...new Map(ok.map((r) => [r.url, r])).values()];
    const fresh = uniq.filter((r) => !aSeen.has(r.url));
    const freshHosts = uniq.filter((r) => !aHosts.has(host(r.url)));
    const byMod = {};
    for (const r of uniq) (byMod[modality(r.url)] ??= []).push(r);

    const t = (totals[name] ??= { results: 0, newUrls: 0, newHosts: 0, x: 0, blog: 0, official: 0, errors: 0 });
    t.results += uniq.length; t.newUrls += fresh.length; t.newHosts += freshHosts.length;
    t.x += (byMod["x-post"] ?? []).length; t.blog += (byMod["blog"] ?? []).length + (byMod["forum"] ?? []).length;
    t.official += (byMod["official"] ?? []).length; t.errors += errs.length;

    console.log(`  [${name}] ${uniq.length} results | new-vs-ProbeA: ${fresh.length} urls / ${freshHosts.length} hosts | modalities: ${Object.entries(byMod).map(([m, v]) => `${m}:${v.length}`).join(" ")}${errs.length ? ` | ERRORS ${errs.length}: ${errs[0].error}` : ""}`);
    for (const r of uniq.slice(0, 12)) {
      const tag = aSeen.has(r.url) ? " (seen in A)" : "";
      console.log(`    - [${modality(r.url)}|${r.via}] ${String(r.title ?? "").slice(0, 90)} ${r.url}${tag}`);
    }
    fs.appendFileSync("results/probe-b.jsonl", JSON.stringify({ id: claim.id, retriever: name, results: uniq, new_urls: fresh.length, new_hosts: freshHosts.length, errors: errs }) + "\n");
  }
}

console.log(`\n══════ PROBE B TOTALS (across ${claims.length} claims) ══════`);
for (const [name, t] of Object.entries(totals)) {
  console.log(`  ${name.padEnd(8)} results:${String(t.results).padStart(4)}  newUrls:${String(t.newUrls).padStart(4)}  newHosts:${String(t.newHosts).padStart(4)}  x-posts:${String(t.x).padStart(3)}  blog/forum:${String(t.blog).padStart(3)}  official:${String(t.official).padStart(3)}  errors:${t.errors}`);
}
console.log("\nInterpretation: newUrls/newHosts = evidence the Probe A engines never surfaced; x-posts + blog/forum = the modalities Geo's framework wants beyond news.");
