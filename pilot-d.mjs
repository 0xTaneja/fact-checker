// Pilot D CLI — a thin wrapper over pipeline.mjs (the single implementation,
// shared with the web app at app/api/check/route.ts).
//
//   node pilot-d.mjs --id real-60 [--engine gemini|claude] [--stance gemini|haiku]
//   node pilot-d.mjs --claim "..." [--date 2026-07-01]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv, loadClaims } from "./lib.mjs";
import { runFactCheck } from "./pipeline.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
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
  claim = {
    id: `adhoc-${Date.now() % 1e6}`, claim: arg("--claim"),
    story_date: arg("--date") ?? null, origin_urls: [], expected: null, kind: "adhoc",
  };
} else {
  console.error('usage: node pilot-d.mjs --id <benchmark-id> | --claim "..." [--date YYYY-MM-DD] [--engine gemini|claude] [--stance gemini|haiku]');
  process.exit(1);
}

console.log(`\n══════ PILOT D · ${claim.id} · verdict=${engineName} stance=${stanceName} ══════`);
if (arg("--language")) claim = { ...claim, language: arg("--language") };
console.log(`claim: ${claim.claim}\n`);

const report = await runFactCheck({
  claim, env, engineName, stanceName,
  onProgress: ({ phase, message, ms }) =>
    console.log(`${String((ms / 1000).toFixed(1)).padStart(6)}s [${phase}] ${message}`),
});

const outDir = path.join(DIR, "results", "pilot-d");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, `${claim.id}.json`), JSON.stringify(report, null, 1));

console.log(`\n──────── REPORT ────────`);
console.log(`engine verdict:   ${report.engine.verdict ?? "ERROR: " + report.engine.error} (conf ${report.engine.confidence ?? "-"})`);
console.log(`evidence verdict: ${report.evidence_verdict}  ${report.disagreement ? "⚠ DISAGREEMENT → human review" : "(agrees)"}`);
if (report.engine.rationale) console.log(`rationale: ${String(report.engine.rationale).slice(0, 220)}`);
console.log(`saved report: ${report.report_id ?? "unavailable"} · review ${report.review_queue?.status ?? "not required"}`);
for (const p of report.provider_assessments ?? []) {
  console.log(`assessment ${p.provider}: ${p.status}${p.error ? ` — ${p.error}` : ""}`);
  for (const a of p.assessments ?? []) console.log(`  ${String(a.originalVerdict)} · ${a.claimMatch} statement · confidence ${a.confidence ?? "unspecified"} (${a.confidenceScale})`);
}
for (const s of report.fact_check_statuses ?? []) console.log(`lookup ${s.provider}: ${s.status}${s.freshness ? ` · data ${s.freshness.status}, fetched ${s.freshness.fetchedAt ?? "unknown"}` : ""}`);

for (const g of ["supporting", "opposing", "context", "irrelevant"]) {
  console.log(`\n${g.toUpperCase()} (${report[g].length}):`);
  for (const s of report[g]) {
    console.log(`  - [${s.modality}|${s.via}|${s.extracted_via}] ${String(s.title ?? "").slice(0, 80)}`);
    console.log(`    ${s.url}`);
    if (s.quote && s.quote !== "null") console.log(`    "${String(s.quote).slice(0, 140)}"`);
    if (s.content_note && s.content_note !== "null") console.log(`    note: ${String(s.content_note).slice(0, 120)}`);
  }
}

if (report.engine.sources?.length) {
  console.log(`\nENGINE'S OWN CITATIONS (${report.engine.sources.length}):`);
  for (const s of report.engine.sources) {
    console.log(`  - [${s.stance ?? "?"}|${s.type ?? "?"}] ${String(s.title ?? "").slice(0, 80)}`);
    console.log(`    ${s.url ?? "(no url)"}`);
    if (s.note) console.log(`    ${String(s.note).slice(0, 120)}`);
  }
}

if (report.unread.length) {
  console.log(`\nCOULD NOT READ (${report.unread.length}):`);
  for (const s of report.unread) console.log(`  - [${s.via}] ${s.url}\n    ${s.reason}`);
}

const r = report.retrieval;
console.log(`\nretrieval: ${r.found} found → ${r.kept} kept, ${r.kept - r.reprints} read first-hand (${r.duplicates} dupe, ${r.originFiltered} origin-outlet/unusable, ${r.reprints} reprints, ${r.searchErrors} search errors)`);
console.log(`  ${r.perArm.map((a) => `${a.via} ${a.kept}/${a.seen}`).join("  ")}`);
if (report.stance_failed.length) console.log(`stance errors: ${report.stance_failed.length}`);

// Concurrent stages are each timed in full, so the work always sums past the
// wall clock. That ratio is the useful number: it is how much of the run is
// happening at once, and bars are scaled to the largest stage rather than to
// the total, which a stage can now exceed several times over.
const { total_ms, stages } = report.timings;
const work = Object.values(stages).reduce((a, b) => a + b, 0);
const widest = Math.max(...Object.values(stages), 1);
console.log(`\ntiming: ${(total_ms / 1000).toFixed(1)}s wall · ${(work / 1000).toFixed(1)}s of work across stages (${(work / total_ms).toFixed(1)}× overlap)`);
for (const [name, ms] of Object.entries(stages).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${name.padEnd(10)} ${String((ms / 1000).toFixed(1)).padStart(6)}s  ${"█".repeat(Math.round((ms / widest) * 30))}`);
}
console.log(`saved: results/pilot-d/${claim.id}.json`);
