#!/usr/bin/env node
// CLI probe for rewind — check one Geo entity's stored facts from the terminal.
//
//     npm run rewind -- "Sam Altman"        (search by name, first hit)
//     npm run rewind -- <32-hex entity id>  (exact entity)

import { loadEnv } from "../lib.mjs";
import { searchEntities } from "../geo-claims.mjs";
import { runRewind } from "../rewind.mjs";

const env = loadEnv();
const arg = process.argv.slice(2).join(" ").trim();
if (!arg) {
  console.error('usage: npm run rewind -- "<entity name or id>"');
  process.exit(1);
}

let entityId = arg;
if (!/^[0-9a-f]{32}$/.test(arg)) {
  const found = await searchEntities({ query: arg, first: 5 });
  if (!found.length) {
    console.error(`no Geo entity matching "${arg}"`);
    process.exit(1);
  }
  for (const [i, e] of found.entries()) {
    console.log(`${i === 0 ? "→" : " "} ${e.name} (${e.types.join(", ") || "untyped"}) ${e.id}`);
  }
  entityId = found[0].id;
}

const report = await runRewind({
  entityId, env,
  onProgress: (e) => console.log(`  [${(e.ms / 1000).toFixed(1)}s] ${e.message}`),
});

// "!" not "?" for unchecked: a question mark reads as "we looked and could not
// tell", which is exactly the confusion this verdict exists to end.
const PILL = { accurate: "✓", outdated: "⏲", wrong: "✗", unverifiable: "?", unchecked: "!" };
console.log(`\n${report.entity.name} — checked ${report.checked_at}`);
console.log(`${report.facts.length} facts · ${report.tally.accurate} accurate · ${report.tally.outdated} outdated · ${report.tally.wrong} wrong · ${report.tally.unverifiable} unverifiable${report.tally.unchecked ? ` · ${report.tally.unchecked} could not be checked` : ""}`);
const qi = report.quote_integrity;
if (qi) {
  console.log(`quotes: ${qi.shown} shown, all verbatim${qi.repaired ? ` · ${qi.repaired} snapped to the page's own sentence` : ""}${qi.dropped ? ` · ${qi.dropped} dropped (not in source)` : ""}`);
}
console.log();
for (const f of report.facts) {
  console.log(`${PILL[f.verdict]} ${f.verdict.toUpperCase()}  ${f.property}: ${f.stored}`);
  if (f.rationale) console.log(`    ${f.rationale}`);
  if (f.proposed_fix) console.log(`    → propose: ${f.proposed_fix}`);
  for (const s of f.sources) {
    if (s.stance === "context") continue;
    console.log(`    [${s.stance}] ${s.url}${s.date ? ` (${s.date})` : ""}`);
    if (s.quote) console.log(`      "${s.quote.slice(0, 140)}${s.quote.length > 140 ? "…" : ""}"${s.quote_repaired ? " (snapped)" : ""}`);
    if (s.quote_dropped) console.log(`      (quote dropped: ${s.quote_dropped})`);
  }
  console.log();
}
if (report.note) console.log(report.note);
