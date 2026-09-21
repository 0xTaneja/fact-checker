import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

dns.setDefaultResultOrder("ipv4first");

const DIR = path.dirname(fileURLToPath(import.meta.url));

// Minimal .env loader. Lines: KEY=value, # comments ignored.
//
// Starts from process.env so a deployment that has no .env on disk (Vercel,
// Docker, CI) works unchanged — the file, when present, wins for local runs.
export function loadEnv() {
  const env = { ...process.env };
  const file = path.join(DIR, ".env");
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith("#")) {
      env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      process.env[m[1]] ??= env[m[1]];
    }
  }
  return env;
}

// CLI only. The web route imports claims.json directly instead, so the
// benchmark ships inside the bundle rather than depending on a runtime read
// from a path that does not survive bundling.
export function loadClaims() {
  return JSON.parse(fs.readFileSync(path.join(DIR, "claims.json"), "utf8"));
}

export function originHosts(claim) {
  const hosts = new Set();
  for (const u of claim.origin_urls ?? []) {
    try { hosts.add(new URL(u).hostname.replace(/^www\./, "")); } catch {}
  }
  return [...hosts];
}

// The shared task prompt — framework-aligned: verdict AND per-source stances.
export function buildPrompt(claim) {
  const hosts = originHosts(claim);
  return `You are a rigorous fact-checking engine. Today's date is ${new Date().toISOString().slice(0, 10)}.

CLAIM (published around ${claim.story_date ?? "unknown date"}):
"${claim.claim}"

TASK:
1. Search the web for INDEPENDENT evidence about this claim. Look across source
   types: established news, official/primary documents (filings, court records,
   press releases), blogs, and social media posts (X/Twitter) where relevant.
2. The claim originally came from these outlets — they are NOT independent
   evidence. Do not base your verdict on them: ${hosts.join(", ") || "(none listed)"}
3. Classify the claim:
   - "supported": independent sources confirm it
   - "opposed": independent sources contradict it
   - "mixed": credible sources genuinely conflict
   - "unverifiable": no independent evidence found either way (a claim being
     recent or niche is NOT evidence it is false)
4. For EVERY source you consulted, report its stance: "supporting", "opposing",
   or "context" (relevant background that neither confirms nor contradicts).

Respond with ONLY this JSON (no markdown fences):
{
  "verdict": "supported|opposed|mixed|unverifiable",
  "confidence": 0.0,
  "rationale": "2-3 sentences",
  "sources": [
    { "url": "...", "title": "...", "type": "news|official|blog|social|other", "stance": "supporting|opposing|context", "note": "what it says, one line" }
  ]
}`;
}

// Extract the first JSON object from model text (tolerates fences/preambles).
export function parseJson(text) {
  if (!text) return null;
  const stripped = text.replace(/```(?:json)?/g, "");
  const start = stripped.indexOf("{");
  if (start < 0) return null;
  for (let end = stripped.length; end > start; end--) {
    try { return JSON.parse(stripped.slice(start, end)); } catch {}
  }
  // Truncated-output fallback: recover the scalar fields via regex so a
  // max-token cutoff mid-sources-array doesn't discard the verdict.
  const field = (name) => stripped.match(new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`))?.[1];
  const num = stripped.match(/"confidence"\s*:\s*([0-9.]+)/)?.[1];
  const verdict = field("verdict");
  if (!verdict) return null;
  const sources = [];
  for (const m of stripped.matchAll(/\{[^{}]*"url"[^{}]*\}/g)) {
    try { sources.push(JSON.parse(m[0])); } catch {}
  }
  return { verdict, confidence: num ? Number(num) : null, rationale: field("rationale"), sources, truncated: true };
}

/**
 * One JSON-returning Gemini Flash call. Shared by every classifier in the
 * pipeline (stance, authority) so the model, temperature and parsing behaviour
 * stay in one place instead of drifting apart per call site.
 *
 * Returns the parsed object, or { error } — never throws.
 */
export async function geminiJson(prompt, env, { maxOutputTokens = 4096, timeoutMs = 90_000, retries = 1 } = {}) {
  if (!env.GEMINI_API_KEY) return { error: "no GEMINI_API_KEY" };
  for (let attempt = 0; ; attempt++) {
    // A rate limit or a bad gateway is the API asking us to come back, not an
    // answer. Retrying makes it safe to run many of these at once, which is the
    // only way a check finishes in under a minute — without it, extra
    // concurrency turns into sources that silently fail to be judged.
    const retriable = (status) => attempt < retries && (status === 429 || status >= 500);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=${env.GEMINI_API_KEY}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0, maxOutputTokens },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
      if (!res.ok) {
        if (retriable(res.status)) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
        return { error: `${res.status}` };
      }
      const body = await res.json();
      return parseJson((body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("")) ?? { error: "parse" };
    } catch (e) {
      if (attempt < retries) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
      return { error: String(e?.message ?? e).slice(0, 80) };
    }
  }
}

// Resolve redirect-style URLs (Gemini grounding) to the final publisher URL.
export async function resolveRedirect(url, timeoutMs = 8000) {
  try {
    const res = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    return res.url || url;
  } catch { return url; }
}

export function writeResult(engine, record) {
  const file = path.join(DIR, "results", `${engine}.jsonl`);
  fs.appendFileSync(file, JSON.stringify(record) + "\n");
}

export function printResult(claim, engine, out) {
  const mark = out.verdict === claim.expected ? "✓" : out.verdict ? "✗" : "?";
  console.log(`\n[${engine}] ${claim.id} ${mark} verdict=${out.verdict ?? "PARSE_FAIL"} (expected ${claim.expected}) conf=${out.confidence ?? "-"} ${out.latency_ms}ms`);
  console.log(`  claim: ${claim.claim.slice(0, 100)}`);
  if (out.rationale) console.log(`  rationale: ${String(out.rationale).slice(0, 160)}`);
  for (const s of out.sources ?? []) {
    console.log(`   - [${s.stance ?? "?"}|${s.type ?? "?"}] ${s.title ?? ""} ${s.url ?? ""}`);
  }
  if (out.api_sources?.length) {
    console.log(`  api-level sources (${out.api_sources.length}):`);
    for (const s of out.api_sources) console.log(`   * ${s.title ?? ""} ${s.url ?? ""}${s.date ? " (" + s.date + ")" : ""}`);
  }
  if (out.error) console.log(`  ERROR: ${out.error}`);
}
