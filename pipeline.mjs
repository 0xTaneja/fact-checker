// The composed fact-checker — everything the probes validated, wired end to
// end. claim in → verdict + supporting[] / opposing[] / context[] sources
// across news, web, blogs, official documents, and X.
//
// This module is the single implementation. `pilot-d.mjs` is the CLI over it;
// `app/api/check/route.ts` is the web one. Neither reimplements any of it.
//
// Probe-validated choices: verdict = Gemini grounded (A); retrieval = Tavily +
// Brave + Exa personal-site + twitterapi.io (B); extraction = Tavily extract →
// raw fetch → Oxylabs Web Unblocker (C noise source); stance = Gemini 3 Flash
// (C winner), attributed-claim rule in prompt; engine-vs-evidence disagreement
// flag → human review.
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { parseJson, originHosts, resolveRedirect } from "./lib.mjs";
import { tavily, exa, brave, xsearch, reddit, blogs, gserp, docs as docsArm } from "./retrievers.mjs";
// Statically imported, not `await import(expr)` — a bundler cannot resolve a
// dynamic specifier, and the web route is bundled.
import { checkClaim as checkWithGemini } from "./engines/gemini.mjs";
import { checkClaim as checkWithClaude } from "./engines/claude.mjs";

// ── Shared helpers ──────────────────────────────────────────────────────────

export const host = (u) => {
  try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; }
};

export function modality(u) {
  const h = host(u);
  if (/(^|\.)x\.com$|twitter\.com$/.test(h)) return "x-post";
  if (/reddit\.com$/.test(h)) return "forum";
  if (/medium\.com$|substack\.com$|wordpress\.|blogspot\.|github\.io$|mirror\.xyz$/.test(h)) return "blog";
  if (/\.gov$|\.mil$|europa\.eu$|\.courts\.|courtlistener\.com$|federalregister\.gov$/.test(h)) return "official";
  return "web";
}

// Per-arm caps bound the cost of a single check. Raising these raises the API
// bill roughly linearly — each extra candidate is an extraction + a stance call.
const CAPS = {
  "tavily:news": 3, "tavily:web": 2, "brave:news": 2, "brave:web": 1,
  "exa:web": 2, "exa:personal site": 2, "twitterapi:x": 4,
  "reddit:search": 3, "brightdata:reddit": 3, "brightdata:blogs": 2,
  "brightdata:google": 2, "docs:edgar": 2, "docs:fedreg": 2, "docs:courtlistener": 2,
};

const strip = (html) =>
  html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

// ── Extraction tiers ────────────────────────────────────────────────────────

async function tavilyExtract(urls, env) {
  if (!env.TAVILY_API_KEY || !urls.length) return {};
  try {
    const res = await fetch("https://api.tavily.com/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.TAVILY_API_KEY}` },
      body: JSON.stringify({ urls }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return {};
    return Object.fromEntries(((await res.json()).results ?? []).map((r) => [r.url, r.raw_content]));
  } catch { return {}; }
}

async function rawFetch(url) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; geo-pilot)" },
    });
    if (!res.ok) return { error: `direct fetch HTTP ${res.status}` };
    return { text: strip(await res.text()) };
  } catch (e) {
    return { error: `direct fetch failed (${String(e?.message ?? e).slice(0, 60)})` };
  }
}

// Oxylabs Web Unblocker — same product/creds news-worker uses. Routed through
// undici's ProxyAgent rather than shelling out to curl, so this tier survives
// in serverless runtimes where no curl binary exists.
//
// Returns the failure reason rather than null: a dead tier here looks exactly
// like "the page has no text", and the difference matters — an exhausted
// Oxylabs quota silently drops every paywalled and bot-walled source, which
// reads as thin coverage rather than as a billing problem.
async function oxylabsFetch(url, env) {
  const u = env.OXYLABS_WU_USERNAME, p = env.OXYLABS_WU_PASSWORD;
  if (!u || !p) return { error: "no unblocker credentials configured" };
  let agent;
  try {
    agent = new ProxyAgent({
      uri: "http://unblock.oxylabs.io:60000",
      token: `Basic ${Buffer.from(`${u}:${p}`).toString("base64")}`,
      requestTls: { rejectUnauthorized: false },
    });
    const res = await undiciFetch(url, {
      dispatcher: agent,
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(45_000),
    });
    const body = await res.text();
    if (!res.ok) {
      return { error: `unblocker HTTP ${res.status} — ${strip(body).slice(0, 90).trim()}` };
    }
    return { text: strip(body) };
  } catch (e) {
    return { error: `unblocker failed (${String(e?.message ?? e).slice(0, 60)})` };
  } finally {
    await agent?.close().catch(() => {});
  }
}

const MIN_DOC_CHARS = 300;

/**
 * Read one candidate through the three extraction tiers, reporting which one
 * won or why all three lost.
 */
async function extractDoc(candidate, tavilyText, env) {
  if (tavilyText && tavilyText.length >= MIN_DOC_CHARS) {
    return { doc: tavilyText, via: "tavily" };
  }

  const direct = await rawFetch(candidate.url);
  if (direct.text && direct.text.length >= MIN_DOC_CHARS) {
    return { doc: direct.text, via: "fetch" };
  }

  const unblocked = await oxylabsFetch(candidate.url, env);
  if (unblocked.text && unblocked.text.length >= MIN_DOC_CHARS) {
    return { doc: unblocked.text, via: "oxylabs" };
  }

  // Every tier lost. Report the most informative reason: an infrastructure
  // failure explains more than "the page was short", and a short page explains
  // more than a generic miss.
  const longest = Math.max(tavilyText?.length ?? 0, direct.text?.length ?? 0, unblocked.text?.length ?? 0);
  if (unblocked.error) return { error: unblocked.error };
  if (longest > 0) return { error: `only ${longest} characters of readable text` };
  return { error: direct.error ?? "no readable text found" };
}

// ── Stance classification ───────────────────────────────────────────────────

function stancePrompt(claimText, pair) {
  return `You are a stance classifier for a fact-checking system.

CLAIM: "${claimText}"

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

async function stanceGemini(claimText, pair, env) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=${env.GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: stancePrompt(claimText, pair) }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 4096 },
      }),
      signal: AbortSignal.timeout(90_000),
    },
  );
  if (!res.ok) return { stance: "error", error: `${res.status}` };
  const body = await res.json();
  return parseJson((body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("")) ?? { stance: "error", error: "parse" };
}

async function stanceHaiku(claimText, pair, env) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 1024,
      messages: [{ role: "user", content: stancePrompt(claimText, pair) }],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) return { stance: "error", error: `${res.status}` };
  return parseJson(((await res.json()).content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("")) ?? { stance: "error", error: "parse" };
}

// ── Verdict from evidence ───────────────────────────────────────────────────

/**
 * A lone opposing outlier among many supporters is more likely a stance error
 * than genuine conflict — require 2+ opposing before calling it mixed/refuted.
 */
export function evidenceVerdict(sup, opp) {
  if (opp >= 2 && opp > sup) return "refuted";
  if (sup >= 2 && opp <= (sup >= 6 ? 1 : 0)) return "supported";
  if (sup && opp >= 2) return "mixed";
  if (sup === 1 && !opp) return "unverifiable";
  if (sup && opp) return "mixed";
  return "unverifiable";
}

// ── The pipeline ────────────────────────────────────────────────────────────

/**
 * Fact-check one claim.
 *
 * @param claim   { id, claim, story_date?, origin_urls?, expected? }
 * @param env     key bag (loadEnv() output, or process.env)
 * @param onProgress  called with { phase, message, ...detail } as work happens;
 *                    both the CLI and the web UI render from these events
 * @returns the report object (also what results/pilot-d/<id>.json holds)
 */
export async function runFactCheck({ claim, env, engineName = "gemini", stanceName = "gemini", onProgress = () => {} }) {
  const say = (phase, message, detail = {}) => onProgress({ phase, message, ...detail });

  // ── 1+2. verdict engine ∥ retrieval fan-out ───────────────────────────────
  say("start", `Checking claim with ${engineName} (stance: ${stanceName})`);
  const checkClaim = engineName === "claude" ? checkWithClaude : checkWithGemini;

  say("retrieval", "Searching news, web, blogs, forums, X, and official documents…");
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

  // Union, drop origin hosts (independence rule), cap per arm to bound cost.
  // Every drop is counted, because "23 candidates" alone hides how much was
  // found and thrown away — and the caps are the main tuning dial here.
  const oHosts = originHosts(claim);
  const perVia = {};
  const candidates = [];
  const pool = [...(tavR ?? []), ...(exaR ?? []), ...(braveR ?? []), ...(xR ?? []),
    ...(redditR ?? []), ...(blogR ?? []), ...(gserpR ?? []), ...(docsR ?? [])];
  const funnel = { found: 0, searchErrors: 0, originFiltered: 0, duplicates: 0, cappedOut: 0 };
  const cappedByArm = {};

  for (const r of pool) {
    if (!r?.url) { if (r?.error) funnel.searchErrors++; continue; }
    if (r.error) { funnel.searchErrors++; continue; }
    funnel.found++;
    if (oHosts.includes(host(r.url))) { funnel.originFiltered++; continue; }
    if (candidates.some((c) => c.url === r.url)) { funnel.duplicates++; continue; }
    perVia[r.via] = (perVia[r.via] ?? 0) + 1;
    if (perVia[r.via] > (CAPS[r.via] ?? 2)) {
      funnel.cappedOut++;
      cappedByArm[r.via] = (cappedByArm[r.via] ?? 0) + 1;
      continue;
    }
    candidates.push(r);
  }

  const retrieval = {
    ...funnel,
    kept: candidates.length,
    perArm: Object.entries(perVia)
      .map(([via, seen]) => ({ via, kept: Math.min(seen, CAPS[via] ?? 2), seen }))
      .sort((a, b) => b.kept - a.kept),
  };
  const capNote = funnel.cappedOut > 0
    ? `, ${funnel.cappedOut} over per-arm caps (${Object.entries(cappedByArm).map(([v, n]) => `${v} +${n}`).join(", ")})`
    : "";
  say(
    "retrieval",
    `${funnel.found} results found → ${candidates.length} to read (${funnel.duplicates} duplicate, ${funnel.originFiltered} from the claim's own outlets${capNote})`,
    { retrieval },
  );

  // ── 3. extraction: tavily extract → raw fetch → oxylabs ───────────────────
  say("extract", `Reading ${candidates.length} sources…`);
  const xDocs = candidates.filter((c) => c.via === "twitterapi:x");
  const webDocs = candidates.filter((c) => c.via !== "twitterapi:x");
  const extracted = await tavilyExtract(webDocs.map((c) => c.url), env);

  const docs = [];
  const unread = [];
  const note = (c, reason) => {
    unread.push({ url: c.url, title: c.title ?? null, via: c.via, modality: modality(c.url), reason });
    say("extract", `Could not read ${host(c.url)} — ${reason}`, { failed: c.url, reason });
  };

  for (const c of xDocs) {
    const text = c.title.replace(/^@[^:]+: /, "");
    // An X result carries its whole text in the title, so a very short one has
    // nothing to judge. Previously dropped in silence, which made the read
    // count fall by more than the number of reported failures.
    if (text.length < 25) { note(c, "post too short to judge"); continue; }
    docs.push({ ...c, doc: text, extracted_via: "x-text" });
  }

  for (const c of webDocs) {
    const result = await extractDoc(c, extracted[c.url], env);
    if (result.error) { note(c, result.error); continue; }
    docs.push({ ...c, doc: result.doc.slice(0, 6000), extracted_via: result.via });
  }

  const rescues = docs.filter((d) => d.extracted_via === "oxylabs").length;
  say("extract", `Read ${docs.length} of ${candidates.length} sources${rescues ? ` (${rescues} via unblocker)` : ""}`, {
    read: docs.length, total: candidates.length, rescues, unread: unread.length,
  });

  // ── 4. stance per source ──────────────────────────────────────────────────
  const classify = stanceName === "haiku" ? stanceHaiku : stanceGemini;
  const stanced = [];
  for (let i = 0; i < docs.length; i += 4) {
    const batch = docs.slice(i, i + 4);
    const results = await Promise.all(batch.map((d) => classify(claim.claim, d, env)));
    batch.forEach((d, j) => stanced.push({
      url: d.url, title: d.title, via: d.via, modality: modality(d.url),
      date: d.date, extracted_via: d.extracted_via, ...results[j],
    }));
    say("stance", `Judging sources against the claim… ${Math.min(i + 4, docs.length)}/${docs.length}`, {
      done: Math.min(i + 4, docs.length), total: docs.length,
    });
  }

  // ── 5. merge + report ─────────────────────────────────────────────────────
  const groups = { supporting: [], opposing: [], context: [], irrelevant: [], error: [] };
  for (const s of stanced) (groups[s.stance] ?? groups.error).push(s);

  const evVerdict = evidenceVerdict(groups.supporting.length, groups.opposing.length);
  const disagreement = Boolean(verdict.verdict && evVerdict !== verdict.verdict);

  // Gemini's self-reported sources can contain grounding redirect URLs —
  // resolve them to real publisher links so reports are readable.
  if (Array.isArray(verdict.sources)) {
    verdict.sources = await Promise.all(verdict.sources.map(async (s) =>
      s?.url?.includes("grounding-api-redirect") ? { ...s, url: await resolveRedirect(s.url) } : s,
    ));
  }

  say("done", "Report ready");

  return {
    claim_id: claim.id,
    claim: claim.claim,
    story_date: claim.story_date,
    expected: claim.expected,
    engine: {
      name: engineName, model: verdict.model, verdict: verdict.verdict,
      confidence: verdict.confidence, rationale: verdict.rationale,
      sources: verdict.sources, error: verdict.error,
    },
    evidence_verdict: evVerdict,
    disagreement,
    stance_model: stanceName,
    supporting: groups.supporting,
    opposing: groups.opposing,
    context: groups.context,
    // Full lists, not counts: a tool whose whole claim is "here is the
    // evidence" has to let a reader audit what it threw away too.
    irrelevant: groups.irrelevant,
    stance_failed: groups.error,
    unread,
    retrieval,
  };
}
