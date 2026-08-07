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
import { parseJson, originHosts, resolveRedirect, unblockerFetch, geminiJson } from "./lib.mjs";
import { host, modality } from "./presentation.mjs";
import { assessAccounts } from "./authority.mjs";
import { rateOutlet, needsBiasEstimate } from "./ratings.mjs";
import { readTrustSignals, estimateBias } from "./trust-signals.mjs";
import { tavily, exa, brave, xsearch, reddit, blogs, gserp, docs as docsArm } from "./retrievers.mjs";
// Statically imported, not `await import(expr)` — a bundler cannot resolve a
// dynamic specifier, and the web route is bundled.
import { checkClaim as checkWithGemini } from "./engines/gemini.mjs";
import { checkClaim as checkWithClaude } from "./engines/claude.mjs";

// ── Shared helpers ──────────────────────────────────────────────────────────

// Naming, ordering and linking live in presentation.mjs so the browser can
// import them without pulling this module's Node dependencies along. Re-exported
// here so the pipeline's public surface is unchanged for existing callers.
export * from "./presentation.mjs";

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

// Oxylabs Web Unblocker — same product and credentials news-worker uses. The
// transport lives in lib.mjs because the reddit arm needs it too; here it is
// only wrapped to strip the returned HTML down to text.
async function oxylabsFetch(url, env) {
  const res = await unblockerFetch(url, env);
  if (res.error) {
    // Keep the page's own words on an HTTP failure: "429 quota exceeded" is a
    // far more useful line in a run log than a bare status code.
    return { error: res.body ? `${res.error} — ${strip(res.body).slice(0, 90).trim()}` : res.error };
  }
  return { text: strip(res.body) };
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

QUOTE RULE: the quote must be the sentence that CARRIES THE EVIDENCE — the one a
reader could read on its own and see the claim confirmed or contradicted. It is
not the sentence that is merely most on-topic. Copy it verbatim from the
document above, changing nothing.

If no single sentence does that — the document supports the claim only through
several sentences together, or only by implication — return null. A null quote
is the correct answer far more often than a loosely related sentence, which
tells a reader nothing and makes the check look careless.

Respond with ONLY this JSON:
{"stance":"supporting|opposing|context|irrelevant","confidence":0.0,"quote":"the verbatim evidence-carrying sentence, or null","content_note":"attributed claims only: what the doc says about the content's truth, else null"}`;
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

// ── Quote integrity ─────────────────────────────────────────────────────────

/** Whitespace and typographic quirks differ between the extracted text and the
 *  model's copy of it; nothing else is allowed to. */
const flatten = (s) =>
  String(s ?? "").toLowerCase()
    .replace(/[‘’“”]/g, "'").replace(/[–—]/g, "-")
    .replace(/[^a-z0-9'\-]+/g, " ").trim();

/**
 * Is this quote actually in the document it is attributed to?
 *
 * Free, deterministic, and it catches the two failures a model makes here:
 * paraphrasing a sentence while presenting it as a quotation, and inventing one
 * outright. It also protects the deep-link — a text fragment that isn't on the
 * page silently fails to highlight, so a non-verbatim quote is a broken link as
 * well as a misquotation.
 */
export function quoteIsVerbatim(doc, quote) {
  if (!doc || !quote || quote === "null") return false;
  const needle = flatten(quote);
  if (needle.length < 20) return false;
  return flatten(doc).includes(needle);
}

/**
 * Does the quote, read on its own, actually support or refute the claim?
 *
 * This is the defect Armando raised twice: "the idea of the fact-check is that
 * the quote you are extracting is supporting or refuting the claim — this is
 * not the case here." A quote that merely shares a subject with the claim looks
 * like evidence and isn't, which is worse than showing none.
 *
 * Judged without the surrounding document on purpose. A reader sees only the
 * sentence, so the sentence alone has to carry it.
 */
export async function verifyQuotes(claimText, sources, env) {
  const candidates = sources
    .map((s, i) => ({ i, s }))
    .filter(({ s }) => s.quote && s.quote !== "null" && (s.stance === "supporting" || s.stance === "opposing"));
  if (!candidates.length) return sources;

  const verdicts = await Promise.all(candidates.map(async ({ s }) => {
    const reply = await geminiJson(
      `CLAIM: "${claimText}"

QUOTE: "${s.quote}"

A reader will see this quote presented as the evidence that the claim is
${s.stance === "supporting" ? "TRUE" : "FALSE"}.

Reading ONLY the quote, with no other context: does it actually do that?

Answer false when the quote is merely about the same subject, gives background,
mentions the topic without addressing the specific assertion, or would leave a
reader asking "and?". Being on-topic is not the same as being evidence.

Respond with ONLY: {"carries_evidence":true|false,"why":"under 10 words"}`,
      env,
      { maxOutputTokens: 2048 },
    );
    // A failed check leaves the quote alone: this pass exists to remove weak
    // evidence, not to delete good evidence when the model errors.
    return reply?.error ? true : reply?.carries_evidence !== false;
  }));

  const dropped = new Map();
  candidates.forEach(({ i }, k) => { if (!verdicts[k]) dropped.set(i, true); });

  return sources.map((s, i) => (dropped.has(i)
    ? { ...s, quote: null, quote_dropped: "does not support or refute the claim on its own" }
    : s));
}

// ── Independence ────────────────────────────────────────────────────────────

/**
 * Press-release distribution wires. These are not publishers — they are how a
 * company's announcement reaches everyone else — so a claim "confirmed" by a
 * wire and its reprints is confirmed by nobody. Seen in testing: a Wintermute
 * claim backed by prnewswire, wintermute.com and seven outlets carrying the
 * same release, reported as "independent sources confirm it".
 */
const PR_WIRE = /^(www\.)?(prnewswire|businesswire|globenewswire|prweb|accesswire|einpresswire|newswire|presswire|marketwired|prlog|openpr|newsfile|issuewire)\.[a-z.]+$/;

/**
 * Is this domain the subject of the claim talking about itself? A company's own
 * announcement is the thing being checked, not evidence for it.
 */
function isSelfInterested(url, claimText) {
  const h = host(url);
  const name = h.split(".").slice(-2, -1)[0];
  if (!name || name.length < 4) return false;
  return new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(claimText);
}

/** Overlapping 4-word runs — enough to catch a reprint through minor edits,
 *  short enough not to fire on two outlets covering the same event. */
function shingles(text) {
  const words = String(text ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const out = new Set();
  for (let i = 0; i + 4 <= words.length; i++) out.add(words.slice(i, i + 4).join(" "));
  return out;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const x of a) if (b.has(x)) shared++;
  return shared / (a.size + b.size - shared);
}

/**
 * Group sources that are carrying the same text as each other.
 *
 * A wire story or press release republished by five outlets is one source, not
 * five, and counting it five times is how a claim gets called "supported by
 * independent sources" on the strength of a single company announcement.
 * Measured on our own results, 60% of claims contained at least one such pair.
 *
 * Each source keeps its place in the report — nothing is hidden — but only the
 * first of a group counts toward the verdict, and the rest say what they
 * duplicate.
 */
export function markSyndication(sources, threshold = 0.5, claimText = "") {
  // Compare in authority order so the lead of each group is its strongest
  // carrier. Left in arrival order, a wire story gets represented by whichever
  // outlet the search happened to return first — which is how a Reuters report
  // ended up attributed to a sports radio station.
  const order = sources
    .map((s, i) => ({ i, rank: s.outlet?.authorityRank ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.i);
  const ranked = order.map((i) => sources[i]);
  const marked = markSyndicationInOrder(ranked, threshold);
  const out = new Array(sources.length);
  order.forEach((original, pos) => { out[original] = marked[pos]; });
  return out.map((s) => {
    if (s.independent === false) return s;
    if (PR_WIRE.test(host(s.url))) {
      return { ...s, independent: false, notIndependent: "press-release wire, not independent reporting" };
    }
    if (claimText && isSelfInterested(s.url, claimText)) {
      return { ...s, independent: false, notIndependent: "the subject's own site" };
    }
    return s;
  });
}

function markSyndicationInOrder(sources, threshold) {
  // Two texts are only comparable on the same basis. Matching one source's long
  // quote against another's short headline scores near zero however identical
  // the underlying story — which let the same press release through twice.
  const quotes = sources.map((s) => (s.quote && s.quote !== "null" ? shingles(s.quote) : null));
  const titles = sources.map((s) => shingles(s.title));
  const leadOf = new Array(sources.length).fill(-1);

  for (let i = 0; i < sources.length; i++) {
    if (leadOf[i] !== -1) continue;
    leadOf[i] = i;
    for (let j = i + 1; j < sources.length; j++) {
      if (leadOf[j] !== -1) continue;
      const sim = quotes[i] && quotes[j]
        ? jaccard(quotes[i], quotes[j])
        : jaccard(titles[i], titles[j]);
      if (sim >= threshold) leadOf[j] = i;
    }
  }

  return sources.map((s, i) => (leadOf[i] === i
    ? { ...s, independent: true }
    : {
      ...s,
      independent: false,
      duplicateOf: host(sources[leadOf[i]].url),
      sameOutlet: host(s.url) === host(sources[leadOf[i]].url),
    }));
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
  // A search engine or aggregator is a route to a source, never a source. These
  // leak in as grounding-redirect and SERP URLs, and once through they get a
  // publisher's rating and a bias label, which is worse than dropping them.
  const NOT_A_PUBLISHER = /^(news\.)?google\.[a-z.]+$|^news\.yahoo\.|^(www\.)?bing\.com$|^duckduckgo\.com$|^t\.co$|^lnkd\.in$/;
  // Sites that can never settle a factual claim, whatever they say. Homework
  // answers and quote-scraper pages restate things confidently with no reporting
  // behind them, and a staging server is a publisher's unfinished draft — one
  // showed up in testing as `digital-dev.thehill.com`, inheriting The Hill's
  // rating for a page The Hill never published.
  const JUNK = /^(www\.)?(brainly|chegg|quizlet|coursehero|numerade|doubtnut|toppr|vedantu|byjus|socratic|sparknotes|homeworklib|studocu|scribd|answers|study|enotes|cliffsnotes)\.[a-z.]+$|biggo\.|tradingkey\.|^(www\.)?(youtube|instagram|facebook|tiktok|pinterest)\.[a-z.]+$/;
  const isDraftHost = (h) => {
    const parts = h.split(".");
    // Only a subdomain counts — dev.to and test.com are real sites.
    return parts.length >= 3 && /^(dev|staging|stage|test|preview|uat|qa)$/.test(parts[0].split("-").pop());
  };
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
    const h = host(r.url);
    if (oHosts.includes(h) || NOT_A_PUBLISHER.test(h) || JUNK.test(h) || isDraftHost(h)) {
      funnel.originFiltered++;
      continue;
    }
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

  // ── 2.5 authority gate on posts ───────────────────────────────────────────
  // Runs before extraction so a dropped post costs no extraction and no stance
  // call. Posts that survive carry a tier: only "authoritative" ones are
  // allowed to count toward the verdict.
  const postCandidates = candidates.filter((c) => c.account);
  const dropped = [];
  if (postCandidates.length) {
    say("authority", `Weighing ${postCandidates.length} post${postCandidates.length === 1 ? "" : "s"} — who is speaking, and do they have standing here…`);
    const assessed = await assessAccounts(claim.claim, postCandidates.map((c) => c.account), env)
      .catch(() => []);

    assessed.forEach((a, i) => { postCandidates[i].authority = a.authority; });

    for (let i = candidates.length - 1; i >= 0; i--) {
      const auth = candidates[i].authority;
      if (auth?.tier !== "drop") continue;
      dropped.push({
        url: candidates[i].url,
        title: candidates[i].title ?? null,
        via: candidates[i].via,
        handle: candidates[i].account?.handle ?? null,
        followers: candidates[i].account?.followers ?? null,
        reasons: auth.reasons,
      });
      candidates.splice(i, 1);
    }

    // Named one by one, the same way unreadable sources are. A filter this
    // aggressive has to be legible while it runs, or a wrongly refused source
    // is indistinguishable from one that was never found.
    for (const d of dropped) {
      say("authority", `Dropped ${d.handle ? `@${d.handle}` : host(d.url)} — ${d.reasons[0]}`, { dropped: d.url });
    }

    const kept = postCandidates.length - dropped.length;
    const authoritative = postCandidates.filter((c) => c.authority?.tier === "authoritative").length;
    say(
      "authority",
      `${kept} post${kept === 1 ? "" : "s"} kept (${authoritative} authoritative), ${dropped.length} dropped`,
      { droppedPosts: dropped },
    );
  }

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
  let stanced = [];
  for (let i = 0; i < docs.length; i += 4) {
    const batch = docs.slice(i, i + 4);
    const results = await Promise.all(batch.map((d) => classify(claim.claim, d, env)));
    batch.forEach((d, j) => {
      const r = results[j];
      // A quote the model could not have copied from this document is either a
      // paraphrase wearing quotation marks or an invention. Neither belongs on
      // screen, and the deep-link would fail on both.
      const verbatim = quoteIsVerbatim(d.doc, r?.quote);
      stanced.push({
        url: d.url, title: d.title, via: d.via, modality: modality(d.url),
        date: d.date, extracted_via: d.extracted_via,
        account: d.account ?? null, authority: d.authority ?? null,
        ...r,
        quote: verbatim ? r.quote : null,
        ...(r?.quote && r.quote !== "null" && !verbatim
          ? { quote_dropped: "not found verbatim in the source" }
          : {}),
      });
    });
    say("stance", `Judging sources against the claim… ${Math.min(i + 4, docs.length)}/${docs.length}`, {
      done: Math.min(i + 4, docs.length), total: docs.length,
    });
  }

  // ── 4.4 quote verification ────────────────────────────────────────────────
  const quoted = stanced.filter((s) => s.quote && s.quote !== "null").length;
  if (quoted) {
    say("verify", `Checking that ${quoted} quote${quoted === 1 ? "" : "s"} actually support or refute the claim…`);
    const before = quoted;
    stanced = await verifyQuotes(claim.claim, stanced, env).catch(() => stanced);
    const after = stanced.filter((s) => s.quote && s.quote !== "null").length;
    const notVerbatim = stanced.filter((s) => s.quote_dropped?.startsWith("not found")).length;
    say("verify", `${after} of ${before} quotes carry the evidence${notVerbatim ? `, ${notVerbatim} were not verbatim` : ""}`);
  }

  // ── 4.5 outlet ratings + independence ─────────────────────────────────────
  say("rating", `Looking up who published these ${stanced.length} sources…`);
  const withRatings = await Promise.all(stanced.map(async (s) => {
    // The site's own pages, read once per domain and reused. Skipped for posts:
    // an X account has no corrections policy, and its standing was already
    // settled by the authority gate.
    const signals = s.account ? null : await readTrustSignals(s.url, env).catch(() => null);
    // A court docket or agency database has no editorial voice to read, and a
    // guess at one ("sec.gov leans right") is both wrong and embarrassing.
    const estimated = !s.account && modality(s.url) !== "official" && needsBiasEstimate(s.url)
      ? await estimateBias(s.url, { signals }, env).catch(() => null)
      : null;
    return { ...s, outlet: rateOutlet(s.url, { signals, estimated }) };
  }));

  const rated = withRatings.filter((s) => s.outlet?.bias?.basis === "rated").length;
  const estimatedCount = withRatings.filter((s) => s.outlet?.bias?.basis === "estimated").length;
  say("rating", `${rated} outlets have a published bias rating, ${estimatedCount} estimated from the outlet's own pages`);

  // ── 5. merge + report ─────────────────────────────────────────────────────
  const groups = { supporting: [], opposing: [], context: [], irrelevant: [], error: [] };
  for (const s of markSyndication(withRatings, 0.5, claim.claim)) {
    // A post that survived the gate without being authoritative can still be
    // read and quoted, but it does not get to move the verdict: a mid-sized
    // account agreeing with a claim is not evidence that the claim is true. It
    // lands in context whichever way it leans.
    const demoted = s.authority && s.authority.tier !== "authoritative"
      && (s.stance === "supporting" || s.stance === "opposing");
    if (demoted) groups.context.push({ ...s, demoted_from: s.stance });
    else (groups[s.stance] ?? groups.error).push(s);
  }

  // Only independent sources count. A wire story republished five times is one
  // piece of evidence, and the verdict has to say so or "independent sources
  // confirm it" becomes a claim we cannot stand behind.
  const independent = (g) => g.filter((s) => s.independent !== false).length;
  const evVerdict = evidenceVerdict(independent(groups.supporting), independent(groups.opposing));
  const disagreement = Boolean(verdict.verdict && evVerdict !== verdict.verdict);

  // Gemini's self-reported sources can contain grounding redirect URLs —
  // resolve them to real publisher links so reports are readable.
  if (Array.isArray(verdict.sources)) {
    verdict.sources = await Promise.all(verdict.sources.map(async (s) =>
      s?.url?.includes("grounding-api-redirect") ? { ...s, url: await resolveRedirect(s.url) } : s,
    ));
  }

  // One-sidedness, from the outlets we actually have a rating for. When every
  // source backing a claim leans one way and every source against it leans the
  // other, the disagreement is political rather than factual — which a verdict
  // of "supported" would misrepresent. Computed only from rated outlets; an
  // estimate is not solid enough to carry this.
  const leaning = (g) => g
    .filter((s) => s.outlet?.bias?.basis === "rated" && s.outlet.bias.label)
    .map((s) => s.outlet.bias.label);
  const side = (labels) => {
    const l = labels.filter((x) => x === "left" || x === "lean-left").length;
    const r = labels.filter((x) => x === "right" || x === "lean-right").length;
    return l >= 2 && r === 0 ? "left" : r >= 2 && l === 0 ? "right" : null;
  };
  const supSide = side(leaning(groups.supporting));
  const oppSide = side(leaning(groups.opposing));
  const oneSided = Boolean(supSide && oppSide && supSide !== oppSide)
    ? { supporting: supSide, opposing: oppSide }
    : null;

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
    one_sided: oneSided,
    stance_model: stanceName,
    supporting: groups.supporting,
    opposing: groups.opposing,
    context: groups.context,
    // Full lists, not counts: a tool whose whole claim is "here is the
    // evidence" has to let a reader audit what it threw away too.
    irrelevant: groups.irrelevant,
    stance_failed: groups.error,
    unread,
    // Posts refused before they were ever read, and why. Kept in the report for
    // the same reason `unread` is: a filter nobody can inspect is a filter
    // nobody can correct.
    dropped_posts: dropped,
    retrieval,
  };
}
