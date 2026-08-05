// Probe A: verdict-engine head-to-head on the 25-claim Geo benchmark.
// Usage: node probe-a.mjs [engine ...] [--only claim-id] [--limit N]
// Engines run only when their key is present in .env.
import fs from "node:fs";
import { loadEnv, loadClaims, writeResult, printResult } from "./lib.mjs";

const env = loadEnv();
const ENGINES = {
  gemini: { key: "GEMINI_API_KEY", mod: "./engines/gemini.mjs" },
  perplexity: { key: "PERPLEXITY_API_KEY", mod: "./engines/perplexity.mjs" },
  claude: { key: "ANTHROPIC_API_KEY", mod: "./engines/claude.mjs" },
};

const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const limit = args.includes("--limit") ? Number(args[args.indexOf("--limit") + 1]) : Infinity;
const wanted = args.filter((a) => ENGINES[a]);
const selected = (wanted.length ? wanted : Object.keys(ENGINES)).filter((e) => {
  if (!env[ENGINES[e].key]) { console.log(`[skip] ${e}: ${ENGINES[e].key} not set in .env`); return false; }
  return true;
});
if (!selected.length) { console.error("No engines have keys. Fill in .env (see .env.example)."); process.exit(1); }

let claims = loadClaims();
if (only) claims = claims.filter((c) => c.id === only);
claims = claims.slice(0, limit);
console.log(`Running ${selected.join(", ")} on ${claims.length} claims…`);

for (const name of selected) {
  const { checkClaim } = await import(ENGINES[name].mod);
  const done = new Set(
    fs.existsSync(`results/${name}.jsonl`)
      ? fs.readFileSync(`results/${name}.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).id)
      : []
  );
  for (const claim of claims) {
    if (done.has(claim.id)) { console.log(`[${name}] ${claim.id} already done, skipping (delete results/${name}.jsonl to redo)`); continue; }
    let out;
    try { out = await checkClaim(claim, env); }
    catch (e) { out = { error: String(e).slice(0, 300), latency_ms: -1 }; }
    printResult(claim, name, out);
    writeResult(name, { id: claim.id, expected: claim.expected, kind: claim.kind, space: claim.space, bucket: claim.bucket, ...out });
  }
}
console.log("\nDone. Run: node summarize.mjs");
