// Probe C: stance classification quality — Gemini Flash vs Claude Haiku on the
// same (claim, document) pairs. No web search: pure classification. Prints an
// agreement matrix and every disagreement for human adjudication.
// Usage: node probe-c.mjs [--limit N]
import fs from "node:fs";
import { loadEnv, parseJson } from "./lib.mjs";

const env = loadEnv();
const limit = process.argv.includes("--limit") ? Number(process.argv[process.argv.indexOf("--limit") + 1]) : Infinity;
const pairs = JSON.parse(fs.readFileSync("pairs.json", "utf8")).slice(0, limit);

function prompt(pair) {
  return `You are a stance classifier for a fact-checking system.

CLAIM: "${pair.claim}"

DOCUMENT (from ${pair.url}):
"""
${pair.doc}
"""

Classify the document's relationship to the claim:
- "supporting": the document provides evidence the claim is true
- "opposing": the document provides evidence the claim is false or contradicts a specific detail (entity, number, date)
- "context": relevant background; neither confirms nor contradicts the claim itself
- "irrelevant": not actually about this claim

Respond with ONLY this JSON:
{"stance":"supporting|opposing|context|irrelevant","confidence":0.0,"quote":"the single most relevant sentence from the document, verbatim, or null"}`;
}

async function gemini(pair) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=${env.GEMINI_API_KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt(pair) }] }], generationConfig: { temperature: 0, maxOutputTokens: 4096 } }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) return { error: `${res.status}` };
  const body = await res.json();
  return parseJson((body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("")) ?? { error: "parse" };
}

async function haiku(pair) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: "claude-haiku-4-5-20251001", max_tokens: 1024, messages: [{ role: "user", content: prompt(pair) }] }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) return { error: `${res.status}` };
  const body = await res.json();
  return parseJson((body.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("")) ?? { error: "parse" };
}

const out = [];
let i = 0;
for (const pair of pairs) {
  const [g, h] = await Promise.all([gemini(pair), haiku(pair)]);
  out.push({ ...pair, doc: undefined, gemini: g, haiku: h });
  const agree = g.stance && g.stance === h.stance ? "agree" : "DISAGREE";
  console.log(`${++i}/${pairs.length} [${pair.claim_id}|${pair.via}] gemini=${g.stance ?? "ERR"} haiku=${h.stance ?? "ERR"} ${agree}  ${pair.url.slice(0, 70)}`);
}
fs.writeFileSync("results/probe-c.json", JSON.stringify(out, null, 1));

const ok = out.filter((r) => r.gemini.stance && r.haiku.stance);
const agree = ok.filter((r) => r.gemini.stance === r.haiku.stance);
console.log(`\n══════ PROBE C SUMMARY ══════`);
console.log(`pairs: ${out.length} · both classified: ${ok.length} · agreement: ${agree.length}/${ok.length} (${Math.round((100 * agree.length) / ok.length)}%)`);
const dist = (name) => {
  const c = {};
  for (const r of ok) c[r[name].stance] = (c[r[name].stance] ?? 0) + 1;
  return Object.entries(c).map(([k, v]) => `${k}:${v}`).join(" ");
};
console.log(`gemini distribution: ${dist("gemini")}`);
console.log(`haiku  distribution: ${dist("haiku")}`);
console.log(`\n=== disagreements (for human adjudication) ===`);
for (const r of ok.filter((x) => x.gemini.stance !== x.haiku.stance)) {
  console.log(`\n[${r.claim_id}] ${r.claim.slice(0, 90)}`);
  console.log(`  doc: ${r.url}`);
  console.log(`  gemini: ${r.gemini.stance} (${r.gemini.confidence}) "${String(r.gemini.quote).slice(0, 110)}"`);
  console.log(`  haiku:  ${r.haiku.stance} (${r.haiku.confidence}) "${String(r.haiku.quote).slice(0, 110)}"`);
}
