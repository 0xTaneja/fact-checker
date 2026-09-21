// What an outlet's own site says about how it operates.
//
// The commercial raters score criteria — corrections, transparency, ownership,
// independence — rather than consulting a list. Those criteria are properties
// of a website, so for the ~60% of our sources no rater covers we can read them
// ourselves instead of leaving the card blank.
//
// One fetch per domain serves two purposes: the structured trust markup, and
// the outlet's own self-description, which is what grounds the bias estimate.
// Asking a model "is cryptobriefing.com left or right" from memory correlates
// only ~0.5-0.64 with expert ratings and confabulates confidently on outlets it
// has never seen; giving it the outlet's own words is a different question.

import { geminiJson } from "./lib.mjs";
import { firecrawlFetch } from "./firecrawl.mjs";
import { host } from "./presentation.mjs";
import { registrable } from "./ratings.mjs";

/** Trust Project indicators, as they appear in schema.org / JSON-LD markup. */
const TRUST_FIELDS = [
  "correctionsPolicy", "ethicsPolicy", "ownershipFundingInfo", "publishingPrinciples",
  "actionableFeedbackPolicy", "diversityPolicy", "verificationFactCheckingPolicy", "masthead",
];

/**
 * Per-domain cache. Deliberately in-memory only: a serverless instance has no
 * durable filesystem, and a corrections policy does not change often enough for
 * a cold start to matter. Warm instances pay once per domain per lifetime.
 */
const cache = new Map();

const strip = (html) =>
  html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

async function fetchHome(domain, env) {
  const url = `https://${domain}/`;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; geo-fact-check)" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return await res.text();
  } catch { /* fall through to Firecrawl */ }
  // Many publishers refuse datacentre IPs outright — reuters and cryptobriefing
  // both 401/403 on a direct call — so the same tier the extractor uses.
  const unblocked = await firecrawlFetch(url, env, { timeoutMs: 30_000 });
  return unblocked.error ? null : unblocked.body;
}

/**
 * Read one outlet's homepage for trust markup and self-description.
 * Returns { checked: false } when the site could not be read at all — which is
 * NOT the same as a site that published nothing, and must not be scored as if
 * it were.
 */
export async function readTrustSignals(url, env) {
  const domain = registrable(host(url));
  if (!domain) return { checked: false };
  if (cache.has(domain)) return cache.get(domain);

  const html = await fetchHome(domain, env);
  if (!html) {
    const miss = { checked: false, domain };
    cache.set(domain, miss);
    return miss;
  }

  const signals = { checked: true, domain, text: strip(html).slice(0, 4000) };
  for (const field of TRUST_FIELDS) signals[field] = html.includes(field);
  signals.declaresSchemaOrg = /"@type"\s*:\s*"(NewsMediaOrganization|Organization|NewsArticle)"/.test(html);
  signals.namesAuthors = /"author"\s*:/.test(html) || /\bby\s+[A-Z][a-z]+\s+[A-Z][a-z]+/.test(html);

  cache.set(domain, signals);
  return signals;
}

/**
 * Estimate an outlet's leaning from its own self-description.
 *
 * Only ever called where no rater covers the outlet, and the result is always
 * marked as an estimate rather than presented as a rating. The prompt is built
 * to make refusal cheap: an outlet with nothing political about it should come
 * back "unknown", because a confident wrong label is worse here than a blank —
 * the reader has no way to tell the two apart once it is on screen.
 */
export async function estimateBias(url, { signals, country, owner }, env) {
  if (!signals?.checked || !signals.text) return null;
  const domain = registrable(host(url));

  const reply = await geminiJson(
    `You are labelling the editorial leaning of a news outlet, for a fact-checking tool.

OUTLET: ${domain}
${country ? `COUNTRY: ${country}\n` : ""}${owner ? `OWNER: ${owner}\n` : ""}
TEXT FROM THE OUTLET'S OWN HOME PAGE:
"""
${signals.text}
"""

Judge ONLY from the text above and the outlet's own self-description. Do not use
recollection about this outlet's reputation — if the text does not support a
judgement, answer "unknown".

Answer "unknown" whenever:
  - the outlet covers a non-political subject (markets, technology, sport,
    crypto prices) without a discernible political stance
  - the page is mostly headlines with no editorial voice
  - you are drawing on prior knowledge rather than the text

label: "left" | "lean-left" | "center" | "lean-right" | "right" | "unknown"

Respond with ONLY this JSON:
{"label":"...","why":"under 12 words, quoting or paraphrasing the page","confident":true|false}`,
    env,
    { maxOutputTokens: 4096 },
  );

  if (!reply || reply.error) return null;
  const label = String(reply.label ?? "").toLowerCase();
  const allowed = ["left", "lean-left", "center", "lean-right", "right"];
  // An unconfident guess is the failure mode this whole design is built to
  // avoid, so it is dropped rather than shown with a caveat.
  if (!allowed.includes(label) || reply.confident === false) return null;

  return { bias: label, why: reply.why ? [String(reply.why)] : [], from: "grounded-llm" };
}
