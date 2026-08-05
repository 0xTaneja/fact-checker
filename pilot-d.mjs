// Pilot D: the composed fact-checker — everything the probes validated, wired
// end to end. claim in → verdict + supporting[] / opposing[] / context[]
// sources across news, web, blogs, and X.
//
//   node pilot-d.mjs --id real-60 [--engine gemini|claude] [--stance gemini|haiku]
//   node pilot-d.mjs --claim "..." [--date 2026-07-01]
//
// Probe-validated choices: verdict = Gemini grounded (A); retrieval = Tavily +
// Brave + Exa personal-site + twitterapi.io (B); extraction = Tavily extract →
// raw fetch → Oxylabs Web Unblocker (C noise source); stance = Gemini 3 Flash
// (C winner), attributed-claim rule in prompt; engine-vs-evidence disagreement
// flag → human review.
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadEnv, loadClaims, parseJson, originHosts } from "./lib.mjs";
import { tavily, exa, brave, xsearch, reddit, blogs, gserp, docs as docsArm } from "./retrievers.mjs";

const execFileP = promisify(execFile);
const env = loadEnv();
const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

const engineName = arg("--engine") ?? "gemini";
const stanceName = arg("--stance") ?? "gemini";
let claim;
if (arg("--id")) {
  claim = loadClaims().find((c) => c.id === arg("--id"));
  if (!claim) { console.error(`unknown id ${arg("--id")}`); process.exit(1); }
} else if (arg("--claim")) {
  claim = { id: `adhoc-${Date.now() % 1e6}`, claim: arg("--claim"), story_date: arg("--date") ?? null, origin_urls: [], expected: null, kind: "adhoc" };
} else {
  console.error('usage: node pilot-d.mjs --id <benchmark-id> | --claim "..." [--date YYYY-MM-DD] [--engine gemini|claude] [--stance gemini|haiku]');
  process.exit(1);
}

console.log(`\n══════ PILOT D · ${claim.id} · verdict=${engineName} stance=${stanceName} ══════`);
console.log(`claim: ${claim.claim}\n`);

// ── 1+2. verdict engine ∥ retrieval fan-out ─────────────────────────────────
const { checkClaim } = await import(engineName === "claude" ? "./engines/claude.mjs" : "./engines/gemini.mjs");
const [verdict, tavR, exaR, braveR, xR, redditR, blogR, gserpR, docsR] = await Promise.all([
  checkClaim(claim, env).catch((e) => ({ error: String(e).slice(0, 200) })),
  tavily(claim, env).catch(() => []),
  exa(claim, env).catch(() => []),
  brave(claim, env).catch(() => []),
  xsearch(claim, env).catch(() => []),
  reddit(claim, env).catch(() => []),
  blogs(claim, env).catch(() => []),
  gserp(claim, env).catch(() => []),
  docsArm(claim, env).catch(() => []),
]);

const oHosts = originHosts(claim);
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
const modality = (u) => {
  const h = host(u);
  if (/(^|\.)x\.com$|twitter\.com$/.test(h)) return "x-post";
  if (/reddit\.com$/.test(h)) return "forum";
  if (/medium\.com$|substack\.com$|wordpress\.|blogspot\.|github\.io$|mirror\.xyz$/.test(h)) return "blog";
  if (/\.gov$|\.mil$|europa\.eu$|\.courts\.|courtlistener\.com$|federalregister\.gov$/.test(h)) return "official";
  return "web";
};

// Union, drop origin hosts (independence rule), cap per arm to bound cost.
const CAPS = { "tavily:news": 3, "tavily:web": 2, "brave:news": 2, "brave:web": 1, "exa:web": 2, "exa:personal site": 2, "twitterapi:x": 4, "reddit:search": 3, "brightdata:reddit": 3, "brightdata:blogs": 2, "brightdata:google": 2, "docs:edgar": 2, "docs:fedreg": 2, "docs:courtlistener": 2 };
const perVia = {};
const candidates = [];
for (const r of [...(tavR ?? []), ...(exaR ?? []), ...(braveR ?? []), ...(xR ?? []), ...(redditR ?? []), ...(blogR ?? []), ...(gserpR ?? []), ...(docsR ?? [])]) {
  if (!r?.url || r.error) continue;
  if (oHosts.includes(host(r.url))) continue;
  if (candidates.some((c) => c.url === r.url)) continue;
  perVia[r.via] = (perVia[r.via] ?? 0) + 1;
  if (perVia[r.via] > (CAPS[r.via] ?? 2)) continue;
  candidates.push(r);
}
console.log(`[retrieval] ${candidates.length} candidates after dedupe/origin-filter/caps (${Object.entries(perVia).map(([k, v]) => `${k}:${Math.min(v, CAPS[k] ?? 2)}`).join(" ")})`);

// ── 3. extraction: tavily extract → raw fetch → oxylabs ─────────────────────
async function tavilyExtract(urls) {
  if (!env.TAVILY_API_KEY || !urls.length) return {};
  try {
    const res = await fetch("https://api.tavily.com/extract", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.TAVILY_API_KEY}` },
      body: JSON.stringify({ urls }), signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return {};
    return Object.fromEntries(((await res.json()).results ?? []).map((r) => [r.url, r.raw_content]));
  } catch { return {}; }
}
const strip = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
async function rawFetch(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { "User-Agent": "Mozilla/5.0 (compatible; geo-pilot)" } });
    return strip(await res.text());
  } catch { return null; }
}
// Oxylabs Web Unblocker — same product/creds news-worker uses; curl = no deps.
async function oxylabsFetch(url) {
  const u = env.OXYLABS_WU_USERNAME, p = env.OXYLABS_WU_PASSWORD;
  if (!u || !p) return null;
  try {
    const { stdout } = await execFileP("curl", ["-sk", "-m", "45", "-x", `http://${encodeURIComponent(u)}:${encodeURIComponent(p)}@unblock.oxylabs.io:60000`, "-A", "Mozilla/5.0", url], { maxBuffer: 8 * 1024 * 1024 });
    return strip(stdout);
  } catch { return null; }
}

const xDocs = candidates.filter((c) => c.via === "twitterapi:x");
const webDocs = candidates.filter((c) => c.via !== "twitterapi:x");
const extracted = await tavilyExtract(webDocs.map((c) => c.url));
const docs = [];
for (const c of xDocs) {
  const text = c.title.replace(/^@[^:]+: /, "");
  if (text.length >= 25) docs.push({ ...c, doc: text, extracted_via: "x-text" });
}
for (const c of webDocs) {
  let doc = extracted[c.url], how = "tavily";
  if (!doc || doc.length < 300) { doc = await rawFetch(c.url); how = "fetch"; }
  if (!doc || doc.length < 300) { doc = await oxylabsFetch(c.url); how = "oxylabs"; }
  if (!doc || doc.length < 300) { console.log(`  [extract] FAILED ${c.url.slice(0, 80)}`); continue; }
  docs.push({ ...c, doc: doc.slice(0, 6000), extracted_via: how });
}
console.log(`[extract] ${docs.length}/${candidates.length} docs (oxylabs rescues: ${docs.filter((d) => d.extracted_via === "oxylabs").length})`);

// ── 4. stance per source ────────────────────────────────────────────────────
function stancePrompt(pair) {
  return `You are a stance classifier for a fact-checking system.

CLAIM: "${claim.claim}"

DOCUMENT (from ${pair.url}):
"""
${pair.doc}
"""

Classify the document's relationship to the claim:
- "supporting": provides evidence the claim is true
- "opposing": provides evidence the claim is false or contradicts a specific detail (entity, number, date)
- "context": relevant background; neither confirms nor contradicts
- "irrelevant": not actually about this claim

ATTRIBUTED-CLAIM RULE: if the claim is of the form "X said/claimed Y", judge
whether X actually made the statement — a document confirming X said Y is
"supporting" even if it also debunks Y itself; put what the document says about
Y's truth in content_note.

Respond with ONLY this JSON:
{"stance":"supporting|opposing|context|irrelevant","confidence":0.0,"quote":"most relevant sentence, verbatim, or null","content_note":"attributed claims only: what the doc says about the content's truth, else null"}`;
}
async function stanceGemini(pair) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=${env.GEMINI_API_KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: stancePrompt(pair) }] }], generationConfig: { temperature: 0, maxOutputTokens: 4096 } }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) return { stance: "error", error: `${res.status}` };
  const body = await res.json();
  return parseJson((body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("")) ?? { stance: "error", error: "parse" };
}
async function stanceHaiku(pair) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: "claude-haiku-4-5-20251001", max_tokens: 1024, messages: [{ role: "user", content: stancePrompt(pair) }] }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) return { stance: "error", error: `${res.status}` };
  return parseJson(((await res.json()).content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("")) ?? { stance: "error", error: "parse" };
}
const classify = stanceName === "haiku" ? stanceHaiku : stanceGemini;

const stanced = [];
for (let i = 0; i < docs.length; i += 4) {
  const batch = docs.slice(i, i + 4);
  const results = await Promise.all(batch.map((d) => classify(d)));
  batch.forEach((d, j) => stanced.push({ url: d.url, title: d.title, via: d.via, modality: modality(d.url), date: d.date, extracted_via: d.extracted_via, ...results[j] }));
  console.log(`[stance] ${Math.min(i + 4, docs.length)}/${docs.length}`);
}

// ── 5. merge + report ───────────────────────────────────────────────────────
const groups = { supporting: [], opposing: [], context: [], irrelevant: [], error: [] };
for (const s of stanced) (groups[s.stance] ?? groups.error).push(s);
// A lone opposing outlier among many supporters is more likely a stance error
// than genuine conflict — require 2+ opposing before calling it mixed/refuted.
const sup = groups.supporting.length, opp = groups.opposing.length;
const evVerdict = opp >= 2 && opp > sup ? "refuted"
  : sup >= 2 && opp <= (sup >= 6 ? 1 : 0) ? "supported"
  : sup && opp >= 2 ? "mixed"
  : sup === 1 && !opp ? "unverifiable"
  : sup && opp ? "mixed" : "unverifiable";
const disagreement = Boolean(verdict.verdict && evVerdict !== verdict.verdict);

// Gemini's self-reported sources can contain grounding redirect URLs — resolve
// them to real publisher links so reports are readable.
if (Array.isArray(verdict.sources)) {
  const { resolveRedirect } = await import("./lib.mjs");
  verdict.sources = await Promise.all(verdict.sources.map(async (s) =>
    s?.url?.includes("grounding-api-redirect") ? { ...s, url: await resolveRedirect(s.url) } : s
  ));
}

const report = {
  claim_id: claim.id, claim: claim.claim, story_date: claim.story_date, expected: claim.expected,
  engine: { name: engineName, model: verdict.model, verdict: verdict.verdict, confidence: verdict.confidence, rationale: verdict.rationale, sources: verdict.sources, error: verdict.error },
  evidence_verdict: evVerdict, disagreement, stance_model: stanceName,
  supporting: groups.supporting, opposing: groups.opposing, context: groups.context,
  pruned_irrelevant: groups.irrelevant.length, stance_errors: groups.error.length,
};
fs.mkdirSync("results/pilot-d", { recursive: true });
fs.writeFileSync(`results/pilot-d/${claim.id}.json`, JSON.stringify(report, null, 1));

console.log(`\n──────── REPORT ────────`);
console.log(`engine verdict:   ${verdict.verdict ?? "ERROR: " + verdict.error} (conf ${verdict.confidence ?? "-"})`);
console.log(`evidence verdict: ${evVerdict}  ${disagreement ? "⚠ DISAGREEMENT → human review" : "(agrees)"}`);
if (verdict.rationale) console.log(`rationale: ${String(verdict.rationale).slice(0, 220)}`);
for (const g of ["supporting", "opposing", "context"]) {
  console.log(`\n${g.toUpperCase()} (${groups[g].length}):`);
  for (const s of groups[g]) {
    console.log(`  - [${s.modality}|${s.via}|${s.extracted_via}] ${String(s.title ?? "").slice(0, 80)}`);
    console.log(`    ${s.url}`);
    if (s.quote) console.log(`    "${String(s.quote).slice(0, 140)}"`);
    if (s.content_note && s.content_note !== "null") console.log(`    note: ${String(s.content_note).slice(0, 120)}`);
  }
}
console.log(`\npruned irrelevant: ${groups.irrelevant.length} · stance errors: ${groups.error.length}`);
console.log(`saved: results/pilot-d/${claim.id}.json`);
