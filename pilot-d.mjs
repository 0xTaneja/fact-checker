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
console.log(`claim: ${claim.claim}\n`);

const report = await runFactCheck({
  claim, env, engineName, stanceName,
  onProgress: ({ phase, message }) => console.log(`[${phase}] ${message}`),
});

const outDir = path.join(DIR, "results", "pilot-d");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, `${claim.id}.json`), JSON.stringify(report, null, 1));

console.log(`\n──────── REPORT ────────`);
console.log(`engine verdict:   ${report.engine.verdict ?? "ERROR: " + report.engine.error} (conf ${report.engine.confidence ?? "-"})`);
console.log(`evidence verdict: ${report.evidence_verdict}  ${report.disagreement ? "⚠ DISAGREEMENT → human review" : "(agrees)"}`);
if (report.engine.rationale) console.log(`rationale: ${String(report.engine.rationale).slice(0, 220)}`);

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
console.log(`\nretrieval: ${r.found} found → ${r.kept} read (${r.duplicates} dupe, ${r.originFiltered} origin-outlet, ${r.cappedOut} over cap, ${r.searchErrors} search errors)`);
console.log(`  ${r.perArm.map((a) => `${a.via} ${a.kept}/${a.seen}`).join("  ")}`);
if (report.stance_failed.length) console.log(`stance errors: ${report.stance_failed.length}`);
console.log(`saved: results/pilot-d/${claim.id}.json`);
