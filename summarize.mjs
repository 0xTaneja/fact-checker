// Aggregates results/<engine>.jsonl into the Probe A comparison table.
import fs from "node:fs";
import { loadClaims, originHosts } from "./lib.mjs";
import { normalizeVerdict } from "./presentation.mjs";

const claims = Object.fromEntries(loadClaims().map((c) => [c.id, c]));
const files = fs.readdirSync("results").filter((f) => f.endsWith(".jsonl"));
if (!files.length) { console.log("No results yet."); process.exit(0); }

for (const f of files) {
  const engine = f.replace(".jsonl", "");
  const rows = fs.readFileSync(`results/${f}`, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const ok = rows.filter((r) => !r.error && r.verdict);
  // Normalised on both sides so runs recorded before the refuted→opposed rename
  // still score against claims.json as it reads today.
  const correct = ok.filter((r) => normalizeVerdict(r.verdict) === normalizeVerdict(r.expected));
  const corrupted = rows.filter((r) => r.kind === "corrupted");
  const caught = corrupted.filter((r) => normalizeVerdict(r.verdict) === "opposed");
  const freshReal = rows.filter((r) => r.kind === "real" && r.bucket === "fresh");
  const freshUnv = freshReal.filter((r) => r.verdict === "unverifiable");

  // Circularity: engine cited one of the claim's own origin hosts.
  let circular = 0;
  for (const r of ok) {
    const hosts = originHosts(claims[r.id] ?? {});
    const all = [...(r.sources ?? []), ...(r.api_sources ?? [])].map((s) => { try { return new URL(s.url).hostname.replace(/^www\./, ""); } catch { return ""; } });
    if (all.some((h) => hosts.includes(h))) circular++;
  }
  const avgLat = ok.length ? Math.round(ok.reduce((a, r) => a + r.latency_ms, 0) / ok.length) : 0;
  const avgSrc = ok.length ? (ok.reduce((a, r) => a + (r.api_sources?.length ?? 0), 0) / ok.length).toFixed(1) : 0;
  const errs = rows.filter((r) => r.error).length;
  const parseFails = rows.filter((r) => !r.error && !r.verdict).length;

  console.log(`\n== ${engine} (${rows.length} runs, ${errs} errors, ${parseFails} parse-fails) ==`);
  console.log(`  accuracy vs expected: ${correct.length}/${ok.length}`);
  console.log(`  corrupted claims caught (opposed): ${caught.length}/${corrupted.length}`);
  console.log(`  fresh real claims marked unverifiable: ${freshUnv.length}/${freshReal.length}`);
  console.log(`  circularity (cited an origin host): ${circular}/${ok.length}`);
  console.log(`  avg latency ${avgLat}ms · avg api-level sources/claim ${avgSrc}`);
  const misses = ok.filter((r) => normalizeVerdict(r.verdict) !== normalizeVerdict(r.expected));
  if (misses.length) {
    console.log(`  misses:`);
    for (const m of misses) console.log(`   - ${m.id} (${m.kind}) got ${m.verdict}, expected ${m.expected}`);
  }
}
