// The composed fact-checker — everything the probes validated, wired end to
// end. claim in → verdict + supporting[] / opposing[] / context[] sources
// across news, web, blogs, official documents, and X.
//
// This module is the single implementation. `pilot-d.mjs` is the CLI over it;
// `app/api/check/route.ts` is the web one. Neither reimplements any of it.
//
// Probe-validated choices: verdict = Gemini grounded (A); approved retrieval =
// Tavily + Exa with Brave fallback; extraction = Tavily extract →
// raw fetch → Firecrawl source-page fallback; stance = Gemini 3 Flash
// (C winner), attributed-claim rule in prompt; engine-vs-evidence disagreement
// flag → human review.
import { extractFromHtml } from "@extractus/article-extractor";
import { parseJson, originHosts, resolveRedirect, geminiJson } from "./lib.mjs";
import { firecrawlFetch } from "./firecrawl.mjs";
import { ensureSourceRegistry } from "./source-registry.mjs";
import { acceptedSource, countedEvidence, sameSourceHost, sourceHost } from "./source-policy.mjs";
import { searchAcceptedSources, researchAcceptedEvidence } from "./accepted-research.mjs";
import { host, modality, NOT_ACCEPTED } from "./presentation.mjs";
import { assessAccounts } from "./authority.mjs";
import {
  rateOutlet, needsBiasEstimate, registrable, topOutletsByBias,
  PR_WIRE, NOT_A_PUBLISHER, JUNK,
} from "./ratings.mjs";
import { readTrustSignals, estimateBias } from "./trust-signals.mjs";
import {
  tavily, exa, brave, xsearch, reddit, blogs, gserp, wikirefs, docs as docsArm,
  factcheckers, factchecks, speakerRecord, xProfile, tavilyBalance,
} from "./retrievers.mjs";
// Statically imported, not `await import(expr)` — a bundler cannot resolve a
// dynamic specifier, and the web route is bundled.
import { checkClaim as checkWithGemini } from "./engines/gemini.mjs";
import { checkClaim as checkWithClaude } from "./engines/claude.mjs";
import { assessProviders, providerCandidates, triageClaims } from "./integrations/providers.mjs";
import { finalizeReport } from "./integrations/reports.mjs";
import { sameSpeaker } from "./integrations/reviews.mjs";

// ── Shared helpers ──────────────────────────────────────────────────────────

// Naming, ordering and linking live in presentation.mjs so the browser can
// import them without pulling this module's Node dependencies along. Re-exported
// here so the pipeline's public surface is unchanged for existing callers.
export * from "./presentation.mjs";

// Research uses an explicit, reported source budget and up to three searches.
// Limits and exhausted searches are recorded in source_policy.research.

// ── HTML → text ─────────────────────────────────────────────────────────────
// Ported from news-worker's article-fetch (decodeEntities / dropNonContentMarkup
// / htmlToMarkdownBody), flattened to plain text: nothing here renders markdown,
// so links keep their anchor text and lose their URLs, emphasis loses its
// markers. What the doc holds is what a quote can carry to the UI — so entities
// are decoded and markup is removed HERE, not patched over at display time.

// Named forms first, then numeric — a feed that double-encodes (&amp;#8217;)
// decodes all the way down in the one chained pass. &lt;/&gt; can uncover
// markup that was encoded in the source, so every caller re-strips after.
const decodeEntities = (s) => String(s)
  .replace(/&nbsp;/gi, " ")
  .replace(/&amp;/gi, "&")
  .replace(/&quot;|&ldquo;|&rdquo;/gi, '"')
  .replace(/&apos;|&lsquo;|&rsquo;|&#0*39;|&#x0*27;/gi, "'")
  .replace(/&mdash;/gi, "—")
  .replace(/&ndash;/gi, "–")
  .replace(/&hellip;/gi, "…")
  // Soft hyphens are invisible on the page but poison text-fragment links.
  .replace(/&shy;|&#0*173;|&#x0*ad;|­/gi, "")
  .replace(/&lt;/gi, "<")
  .replace(/&gt;/gi, ">")
  .replace(/&#(\d{1,7});/g, (m, n) => (+n >= 32 && +n <= 0x10ffff ? String.fromCodePoint(+n) : m))
  .replace(/&#x([0-9a-f]{1,6});/gi, (m, h) => {
    const n = parseInt(h, 16);
    return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });

// Markup that never carries body text: script/style/svg/template subtrees and
// stray SVG primitives (an icon's <path>, <g>, …). Applied twice on the way to
// text — once literal, once after entity decoding — so markup that arrived
// ENCODED (a verified-badge SVG serialized as &lt;path&gt;…) is removed
// instead of resurfacing as literal text in a quote.
const dropNonContentMarkup = (s) => s
  .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, "")
  .replace(
    /<\/?(?:path|g|circle|rect|polygon|polyline|line|ellipse|use|defs|symbol|clippath|lineargradient|radialgradient|stop|mask|marker|filter)\b[^>]*>/gi,
    "",
  );

// Final normalisation shared by every extraction path: decode entities, re-drop
// markup the decode uncovered, collapse spaces but KEEP newlines — snapToSource
// splits candidate sentences on them.
const finishText = (s) => dropNonContentMarkup(decodeEntities(s))
  .replace(/<[^>]+>/g, " ")
  .replace(/[^\S\n]+/g, " ")
  .replace(/[^\S\n]*\n[^\S\n]*/g, "\n")
  .replace(/\n{3,}/g, "\n\n")
  .trim();

export function htmlToText(html) {
  let s = dropNonContentMarkup(String(html));
  // Drop tables wholesale — an infobox flattens into cell-mash that reads as a
  // "sentence" and can win snapToSource's fuzzy repair, putting mash on the UI.
  // Innermost-first so nested tables don't orphan a stray </table>.
  const tableRe = /<table\b[^>]*>(?:(?!<\/?table\b)[\s\S])*?<\/table>/gi;
  let prev;
  do { prev = s; s = s.replace(tableRe, ""); } while (s !== prev);
  return finishText(
    s.replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|blockquote|section|article|ul|ol|li|h[1-6]|tr|header|footer|figcaption)\s*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  );
}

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
    return { html: await res.text() };
  } catch (e) {
    return { error: `direct fetch failed (${String(e?.message ?? e).slice(0, 60)})` };
  }
}

/**
 * HTML → the article's own text. @extractus/article-extractor (the same parser
 * news-worker publishes through) isolates the article body, so nav, cookie
 * banners and comment threads never reach the doc — they can't leak into a
 * displayed quote or eat the 6,000-character read budget. Pages it can't parse
 * (registers, bot shells, non-articles) fall back to whole-page text.
 */
async function articleText(html, url) {
  try {
    const article = await extractFromHtml(html, url);
    const text = article?.content ? htmlToText(article.content) : "";
    if (text.length >= MIN_DOC_CHARS) return text;
  } catch { /* not an article — whole-page text below */ }
  return htmlToText(html);
}

const MIN_DOC_CHARS = 300;

/**
 * A published correction on this specific article.
 *
 * Deliberately narrow. "This story has been updated" is routine — outlets add
 * developments all day and it says nothing about accuracy. What these patterns
 * catch is a publisher stating that something they printed was wrong, which is
 * an integrity signal about the article in hand rather than about the outlet's
 * policy page.
 *
 * Correcting the record is a mark in an outlet's favour, not against it, so
 * this is surfaced as information and never scored.
 */
const CORRECTION = new RegExp([
  "\\b(correction|retraction)s?\\s*[:—–-]",
  "\\bwe regret the error\\b",
  "\\ban earlier version of this (article|story|post|report|piece)\\b",
  "\\bthis (article|story|post) (has been|was) (corrected|amended)\\b",
  // An editor's note is only sometimes a correction. FactCheck.org opens every
  // page with one explaining that it does not accept advertising — so the note
  // has to be followed by an admission of error to count.
  "\\beditor['’]?s?['’]?\\s*note\\s*[:—–-][\\s\\S]{0,200}?\\b(correct|error|amend|withdraw|retract|misstat|inaccura|misidentif|misspell)",
].join("|"), "i");

export function findCorrection(doc) {
  const at = doc.search(CORRECTION);
  if (at < 0) return null;
  // Enough of the surrounding sentence to be worth reading on its own.
  return doc.slice(at, at + 220).replace(/\s+/g, " ").trim();
}

/**
 * Read one candidate through the three extraction tiers, reporting which one
 * won or why all three lost.
 */
export async function extractDoc(candidate, tavilyText, env) {
  // Tavily returns already-extracted text, no HTML for the article parser —
  // finishText still decodes its entities and drops stray tags. Cleaned BEFORE
  // the length gate, so junk characters can't carry a thin page over it.
  const fromTavily = tavilyText ? finishText(tavilyText) : "";
  if (fromTavily.length >= MIN_DOC_CHARS) {
    return { doc: fromTavily, via: "tavily" };
  }

  const direct = await rawFetch(candidate.url);
  const directText = direct.html ? await articleText(direct.html, candidate.url) : "";
  if (directText.length >= MIN_DOC_CHARS) {
    return { doc: directText, via: "fetch" };
  }

  const unblocked = await firecrawlFetch(candidate.url, env);
  const unblockedText = unblocked.body ? await articleText(unblocked.body, candidate.url) : "";
  if (unblockedText.length >= MIN_DOC_CHARS) {
    return { doc: unblockedText, via: "firecrawl" };
  }

  // Every tier lost. Report the most informative reason: an infrastructure
  // failure explains more than "the page was short", and a short page explains
  // more than a generic miss.
  const longest = Math.max(fromTavily.length, directText.length, unblockedText.length);
  if (unblocked.error) return { error: unblocked.error };
  if (longest > 0) return { error: `only ${longest} characters of readable text` };
  return { error: direct.error ?? "no readable text found" };
}

/**
 * Read one candidate into the text its stance will be judged on.
 *
 * An X result carries its whole text in the title, so it needs no network at
 * all; everything else waits for the batched Tavily read and then goes through
 * the tiers. The wait happens outside the concurrency slot deliberately — a
 * source holding a read slot while it waits on a call it shares with twenty
 * others is a slot nobody can use.
 */
async function readSource(c, extractedReady, slot, env, clock) {
  if (c.via === "twitterapi:x") {
    const text = c.title.replace(/^@[^:]+: /, "");
    // A very short post has nothing to judge. Previously dropped in silence,
    // which made the read count fall by more than the reported failures.
    return text.length < 25 ? { error: "post too short to judge" } : { doc: text, via: "x-text" };
  }
  const extracted = await extractedReady;
  const result = await slot(() => clock.time("extract", () => extractDoc(c, extracted[c.url], env)));
  if (result.error) return result;
  // Looked for in the full text, before the 6,000-character cut — a correction
  // notice usually sits at the foot of an article, past where we truncate.
  return { doc: result.doc.slice(0, 6000), via: result.via, correction: findCorrection(result.doc) };
}

/** Everything known about the outlet behind one candidate. Depends on the URL
 *  and nothing else, which is why it can run while the source is being read. */
async function rateSource(c, env, clock) {
  return clock.time("rating", async () => {
    // The site's own pages, read once per domain and reused. Skipped for posts:
    // an X account has no corrections policy, and its standing was already
    // settled by the authority gate.
    const signals = c.account ? null : await readTrustSignals(c.url, env).catch(() => null);
    // A court docket or agency database has no editorial voice to read, and a
    // guess at one ("sec.gov leans right") is both wrong and embarrassing.
    const estimated = !c.account && modality(c.url) !== "official" && needsBiasEstimate(c.url)
      ? await estimateBias(c.url, { signals }, env).catch(() => null)
      : null;
    return rateOutlet(c.url, { signals, estimated });
  });
}

// ── Stance classification ───────────────────────────────────────────────────

function stancePrompt(claim, pair) {
  const when = claim.story_date ? String(claim.story_date).slice(0, 10) : null;
  return `You are a stance classifier for a fact-checking system.

CLAIM: "${claim.claim}"
${when ? `The claim concerns events around ${when}.\n` : ""}
DOCUMENT (from ${pair.url}${pair.date ? `, dated ${String(pair.date).slice(0, 16)}` : ""}):
"""
${pair.doc}
"""

DATE RULE: judge the document against the specific event in the claim, not the
subject in general. A document reporting a *different* decision, filing,
announcement or stage of the same matter — earlier or later — is not evidence
about this one however similar it reads, and belongs in "context".

This is the commonest way a document looks like opposition and is not: an
earlier ruling that this one reversed, or a preliminary step that this one
settled, will state the opposite outcome in the same words about the same
parties. Check what the document is describing and when before deciding it
contradicts the claim.

Classify the document's relationship to the claim:
- "supporting": provides evidence the claim is true
- "opposing": provides evidence the claim is false or contradicts a specific detail (entity, number, date)
- "context": relevant background; neither confirms nor contradicts
- "irrelevant": not actually about this claim

ATTRIBUTED-CLAIM RULE: if the claim is of the form "X said/claimed Y", judge
whether X actually made the statement — a document confirming X said Y is
"supporting" even if it also debunks Y itself; put what the document says about
Y's truth in content_note.

QUOTE RULE: "quote" must be the shortest contiguous passage that CARRIES THE
EVIDENCE: a reader can see the claim confirmed or contradicted, including its
material date, quantity and subject. Copy it verbatim from the document above.
Use up to three consecutive sentences when an adjacent sentence supplies the
subject or date. Never stitch together nonadjacent fragments or add words.

If no such passage establishes the claim, return null. Do not fill gaps by
implication or outside knowledge. A merely on-topic passage belongs in related.

RELATED RULE: "related" is that somewhere else. Give the sentence closest to
what the claim is about, copied verbatim, even though it settles nothing on its
own. The reader sees it under a "Related" label, explicitly not as evidence, so
being merely on topic is the right answer in this field. Return null only when
the document has nothing to do with the claim's subject at all.

Respond with ONLY this JSON:
{"stance":"supporting|opposing|context|irrelevant","confidence":0.0,"quote":"the verbatim evidence-carrying passage, or null","related":"the verbatim closest-on-topic sentence, or null","content_note":"attributed claims only: what the doc says about the content's truth, else null"}`;
}

async function stanceGemini(claim, pair, env) {
  // Same model, temperature and parsing as every other classifier here, so it
  // goes through the shared call rather than keeping a second copy of it — and
  // inherits the retry that makes running many of these at once safe.
  const reply = await geminiJson(stancePrompt(claim, pair), env);
  return reply?.error ? { stance: "error", error: reply.error } : reply;
}

async function stanceHaiku(claim, pair, env) {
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
      messages: [{ role: "user", content: stancePrompt(claim, pair) }],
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
    // Curly singles are apostrophes (Hathaway’s); curly doubles are quotation
    // punctuation and must vanish like straight ones do, or a page's “…”
    // never matches a model's "…".
    .replace(/[‘’]/g, "'").replace(/[“”]/g, " ").replace(/[–—]/g, "-")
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
 * The document's own characters for a quote the model copied.
 *
 * quoteIsVerbatim answers "is this in the document?" after normalising curly
 * quotes, dashes and punctuation away — so a quote can pass while its raw
 * characters differ from the page's, and the deep-link text fragment built
 * from those characters silently fails to highlight. This walks the document
 * once, building the same normalisation with a map back to raw offsets, and
 * returns the page's exact substring for the quote.
 */
export function rawFind(doc, quote) {
  const needle = flatten(quote);
  if (!doc || needle.length < 20) return null;
  const src = String(doc);
  const chars = [];
  const at = [];
  for (let i = 0; i < src.length; i++) {
    let c = src[i].replace(/[‘’]/, "'").replace(/[–—]/, "-").toLowerCase();
    if (c.length !== 1) c = " "; // rare expanding case-folds must not shift offsets
    if (/[a-z0-9'-]/.test(c)) { chars.push(c); at.push(i); }
    else if (chars.length && chars[chars.length - 1] !== " ") { chars.push(" "); at.push(i); }
  }
  const j = chars.join("").indexOf(needle);
  if (j < 0) return null;
  // The needle ends on a word, but the page's sentence ends on punctuation —
  // carry the closing characters along so the display reads finished.
  let end = at[j + needle.length - 1] + 1;
  while (end < src.length && /[.!?…”'")\]]/.test(src[end])) end++;
  return src.slice(at[j], end);
}

/**
 * What survives of a model-extracted quote, in three grades: the page's own
 * characters where the copy was faithful, the nearest real sentence where the
 * model paraphrased, and nothing where the document holds nothing close.
 *
 * The middle grade is the point. A paraphrase used to be dropped outright,
 * which was honest but wasteful — the sentence it paraphrased is sitting in a
 * document we already read, and showing that sentence is strictly better than
 * showing no evidence. The repair is deterministic (token containment against
 * the document's own sentences), so nothing shown here can be worse than
 * verbatim: either it was copied from the page, or it IS the page.
 */
/** Extracted text is often markdown-flavoured; the page a reader lands on is
 *  not. Stripping the syntax — plus, via finishText, any tag or entity that
 *  survived extraction — moves a recovered sentence closer to the page's
 *  rendered characters, which is also what the text-fragment link needs. */
const unmark = (s) => finishText(
  s.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/<[^>]+>/g, " "),
).replace(/\s+/g, " ").trim();

export function snapToSource(doc, quote) {
  if (!doc || !quote || quote === "null") return null;
  const exact = rawFind(doc, quote);
  if (exact) return { text: unmark(exact), repaired: false };

  // Possessives count as their base word — "Abel's" must match "Abel".
  const tokens = (s) => flatten(s).split(" ").map((w) => w.replace(/'s$/, "")).filter((w) => w.length > 1);
  const qTokens = new Set(tokens(quote));
  if (qTokens.size < 6) return null; // too few words to trust a fuzzy match

  const sentences = String(doc).split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim()).filter((s) => s.length >= 25).slice(0, 600);
  // Singles plus adjacent pairs: models routinely fuse two sentences into one.
  const candidates = sentences.concat(
    sentences.slice(0, -1).map((s, i) => `${s} ${sentences[i + 1]}`),
  );

  let best = null;
  for (const c of candidates) {
    const cTokens = new Set(tokens(c));
    let hit = 0;
    for (const w of qTokens) if (cTokens.has(w)) hit++;
    const score = hit / qTokens.size;
    if (score < 0.72) continue;
    // Ties go to the shorter candidate: the tightest span that still covers
    // the quote's words, not a paragraph that happens to contain them.
    if (!best || score > best.score || (score === best.score && c.length < best.text.length)) {
      best = { text: c, score };
    }
  }
  return best ? { text: unmark(best.text), repaired: true } : null;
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
    .filter(({ s }) => needsQuoteCheck(s));
  if (!candidates.length) return sources;

  const verdicts = await Promise.all(candidates.map(({ s }) => quoteCarriesEvidence(claimText, s, env)));

  const dropped = new Map();
  candidates.forEach(({ i }, k) => { if (!verdicts[k]) dropped.set(i, true); });

  return sources.map((s, i) => (dropped.has(i) ? demoteToRelated(s) : s));
}

/** A quote is only worth checking when it is being shown as the evidence. */
export const needsQuoteCheck = (s) =>
  Boolean(s.quote) && s.quote !== "null" && (s.stance === "supporting" || s.stance === "opposing");

/**
 * A quote that turned out not to be evidence becomes the related passage.
 *
 * It is not deleted, because it is still the sentence in that document closest
 * to the claim — and a source we read, judged and then showed as a bare
 * headline tells the reader less than we actually know. It moves to a field the
 * page labels "Related" and states plainly is not evidence, which is the
 * distinction that matters: showing an on-topic sentence *as* proof is the
 * defect; showing it as context is not.
 */
export const demoteToRelated = (s) =>
  ({
    ...s,
    quote: null,
    related: s.quote,
    quote_dropped: "does not support or refute the claim on its own",
  });

/** The check itself, for one quote. Also called per-source by the pipeline, so
 *  a quote can be verified the moment its source is classified. */
export async function quoteCarriesEvidence(claimText, s, env) {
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
  // Unknown verification is not successful verification. Keep the source in
  // the report, but do not count an unverified passage as evidential support.
  return reply?.error || typeof reply?.carries_evidence !== "boolean" ? null : reply.carries_evidence;
}

// ── Independence ────────────────────────────────────────────────────────────
// Press-release wires (PR_WIRE) are defined in ratings.mjs, beside the other
// never-a-publisher lists, so the balance targeting shares them.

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

// ── Identity ────────────────────────────────────────────────────────────────

/** Query parameters that identify a referrer or a campaign, never an article. */
const TRACKING_PARAM = /^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$|igshid$|ref$|ref_src$|source$|cmpid$|smid$|s_cid$|at_medium$|at_campaign$)/i;

/**
 * The key two results have in common when they are the same page.
 *
 * Exact-string matching let one Inquirer article arrive four times in a single
 * run — `https://www.inquirer.com/x`, `https://inquirer.com/x`,
 * `http://www.inquirer.com/x` and a syndicated `philly.com` copy. The reprint
 * check caught them by headline afterwards, but three of the four should never
 * have reached it: differing only by scheme, by `www.` or by a tracking
 * parameter does not make a different article.
 *
 * Returned as a comparison key only — the original URL is what gets stored,
 * fetched and linked.
 */
export function canonicalUrl(url) {
  try {
    const u = new URL(url);
    u.protocol = "https:";
    u.hostname = u.hostname.replace(/^www\./, "").toLowerCase();
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) {
      if (TRACKING_PARAM.test(key)) u.searchParams.delete(key);
    }
    u.pathname = u.pathname.replace(/\/+$/, "") || "/";
    return u.toString();
  } catch {
    return String(url ?? "");
  }
}

// ── Ranking ─────────────────────────────────────────────────────────────────

/** Evidentiary weight of a source's kind, before anything about it is known. */
const KIND_WEIGHT = { official: 30, web: 20, blog: 8, forum: 4, "x-post": 2 };

/**
 * What a candidate is worth, judged before it is read.
 *
 * Every input is a local lookup — the ratings tables are already in memory — so
 * scoring the whole pool costs nothing and adds no latency. This decides the
 * order sources are read in and the order they appear in the report. Unread
 * candidates outside the research budget are reported in the diagnostics.
 */
export function scoreCandidate(candidate, claimText, storyDate) {
  const outlet = rateOutlet(candidate.url) ?? {};
  let score = KIND_WEIGHT[modality(candidate.url)] ?? 10;

  // Our own tier list is a fallback, not a rater: it speaks only where no
  // rater covers the outlet. A rated outlet's standing comes from its rating —
  // stacking our tier bonus on top would be exactly the "rely on our own tier"
  // habit the raters exist to replace.
  if (outlet.reliability?.basis !== "rated") {
    if (outlet.tier === 1) score += 25;
    else if (outlet.tier === 2) score += 12;
  }

  // Only a published factual-reporting score counts here. The computed one is
  // built partly from tier and authority rank, which are already above.
  if (outlet.reliability?.basis === "rated") score += (outlet.reliability.score - 50) / 5;
  if (outlet.ifcnVerified || outlet.efcsnVerified) score += 8;
  if (outlet.blocklisted) score -= 40;

  // How much of the web links to the outlet, log-scaled: ~+18 at the very top,
  // 0 out at the tail of the million.
  if (outlet.authorityRank) score += Math.max(0, (6 - Math.log10(outlet.authorityRank)) * 3.5);

  // Neither of these is evidence about the claim, whatever it says.
  if (PR_WIRE.test(host(candidate.url))) score -= 20;
  if (isSelfInterested(candidate.url, claimText)) score -= 15;

  // Reporting from around the event beats reporting from a year later.
  const days = daysApart(candidate.date, storyDate);
  if (days != null) score += days <= 7 ? 10 : days <= 30 ? 5 : days > 365 ? -5 : 0;

  return Math.round(score * 10) / 10;
}

function daysApart(a, b) {
  const x = Date.parse(a ?? ""), y = Date.parse(b ?? "");
  if (Number.isNaN(x) || Number.isNaN(y)) return null;
  return Math.abs(x - y) / 86_400_000;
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

/**
 * Reprints, spotted from the headline alone — before anything is read.
 *
 * The same check runs again after reading, where it has the quotes to compare
 * and can be far more confident. This earlier pass exists only to stop us
 * paying to extract and classify a story we already have: across the benchmark,
 * 47 sources were fetched, read and judged and only then marked "same text as
 * X, doesn't count".
 *
 * Nothing is discarded. A candidate marked here still appears in the report,
 * with its outlet and rating, in the collapsed group beneath the source it
 * repeats — it simply inherits that source's stance instead of being read
 * separately, which is what "carrying the same report" means.
 *
 * The threshold is higher than the post-read one: titles are short, so a
 * coincidental overlap costs less evidence to be wrong about here.
 */
function differentEditions(a, b) {
  const facts = (c) => (String(c.title ?? "").toLowerCase().match(/\b(?:january|february|march|april|may|june|july|august|september|october|november|december|(?:19|20)\d{2}|q[1-4])\b/g) ?? []).sort().join(" ");
  const x = facts(a), y = facts(b);
  return Boolean(x && y && x !== y);
}
export function markReprints(candidates, threshold = 0.7) {
  const titles = candidates.map((c) => shingles(c.title));
  const leadOf = new Array(candidates.length).fill(-1);

  for (let i = 0; i < candidates.length; i++) {
    if (leadOf[i] !== -1) continue;
    leadOf[i] = i;
    for (let j = i + 1; j < candidates.length; j++) {
      // A post is never a reprint of an article — they share a headline only by
      // quoting it, and the post is its own evidence about who is saying it.
      if (leadOf[j] !== -1 || candidates[j].account || candidates[i].account) continue;
      if (!differentEditions(candidates[i], candidates[j]) && jaccard(titles[i], titles[j]) >= threshold) leadOf[j] = i;
    }
  }

  return candidates.map((c, i) => (leadOf[i] === i
    ? c
    : { ...c, reprintOf: candidates[leadOf[i]] }));
}

function markSyndicationInOrder(sources, threshold) {
  // Two texts are only comparable on the same basis. Matching one source's long
  // quote against another's short headline scores near zero however identical
  // the underlying story — which let the same press release through twice.
  const quotes = sources.map((s) => (s.quote && s.quote !== "null" ? shingles(s.quote) : null));
  const titles = sources.map((s) => shingles(s.title));
  const leadOf = new Array(sources.length).fill(-1);
  // Already settled by the pre-read pass: a reprint keeps that verdict, and
  // never leads a group of its own — a copy cannot be the source others copied.
  const SETTLED = -2;
  sources.forEach((s, i) => { if (s.independent === false) leadOf[i] = SETTLED; });

  for (let i = 0; i < sources.length; i++) {
    if (leadOf[i] !== -1) continue;
    leadOf[i] = i;
    for (let j = i + 1; j < sources.length; j++) {
      if (leadOf[j] !== -1) continue;
      if (differentEditions(sources[i], sources[j])) continue;
      const sim = quotes[i] && quotes[j]
        ? jaccard(quotes[i], quotes[j])
        : jaccard(titles[i], titles[j]);
      if (sim >= threshold) leadOf[j] = i;
    }
  }

  return sources.map((s, i) => (leadOf[i] === SETTLED
    ? s
    : leadOf[i] === i
      ? { ...s, independent: true }
      : {
        ...s,
        independent: false,
        duplicateOf: host(sources[leadOf[i]].url),
        sameOutlet: host(s.url) === host(sources[leadOf[i]].url),
      }));
}

// ── What is allowed to move a verdict ───────────────────────────────────────

/**
 * Encyclopaedias summarise other people's reporting. Wikipedia's own policy
 * calls itself a tertiary source and warns against citing it, and a fact-check
 * that leans on it is quoting a summary of the evidence rather than the
 * evidence. Kept and shown — it is often the clearest account of a background —
 * but held to context, never counted as confirming or contradicting.
 *
 * We do use Wikipedia heavily, in the one way that is sound: its editors'
 * reference lists are a search arm. See `wikirefs` in retrievers.mjs.
 */
const TERTIARY = /(^|\.)(wikipedia|wikiwand|dbpedia|britannica)\.[a-z.]+$/;

/**
 * Why a source cannot move the verdict, or null when it can.
 *
 * Deliberately asymmetric: unreliable sources are discounted, reliable ones are
 * never amplified. Discounting protects a verdict from junk; amplifying would
 * mean a claim is truer for being reported by a bigger outlet, which is how a
 * tool ends up encoding "mainstream therefore correct". Reuters and a regional
 * paper each count exactly once.
 *
 * Without this, five spam domains opposing twenty real ones cross the 20%
 * dissent line and turn a settled claim into "credible sources conflict".
 */
export function whyNotCounted(source) {
  if (source.stance === "context") return null;
  if (["supporting", "opposing"].includes(source.stance) && (!source.quote || source.quote === "null")) return "no verified evidential quote";
  // All evidence lanes use the same Geo + news-worker allowlist. A missing
  // or unapproved publisher never becomes eligible through a fallback rule.
  if (source.outlet?.accepted !== true) return NOT_ACCEPTED;
  return null;
}

// ── Verdict from evidence ───────────────────────────────────────────────────

/**
 * Above this share of sources, a minority is a real disagreement rather than
 * noise, and the verdict says so.
 */
const MAX_DISSENT = 0.2;

/**
 * The verdict, from the counts of independent sources on each side.
 *
 * Proportional, not absolute. The rule here used to tolerate exactly one
 * dissenting source however many agreed with the claim — fine while a check
 * read a dozen sources, wrong the moment it read a hundred. Twenty-two
 * supporting against two opposing came out as "credible sources genuinely
 * conflict", when 8% dissent is what near-unanimity looks like at that volume.
 *
 * The reasoning was always that a lone outlier among many is more likely a
 * stance error than a real conflict. That only holds as a *share* — the same
 * two dissenters mean something entirely different against five sources than
 * against fifty.
 *
 * "opposed" rather than "refuted": the claim ontology names the two sides
 * supporting and opposing, and a verdict that uses a third word for one of them
 * reads as a different judgement than the section beneath it.
 */
export function evidenceVerdict(sup, opp) {
  const total = sup + opp;
  // One source, or none, is not a finding in either direction.
  if (total < 2) return "unverifiable";
  if (Math.min(sup, opp) / total > MAX_DISSENT) return "mixed";
  return sup > opp ? "supported" : "opposed";
}

// ── Concurrency ─────────────────────────────────────────────────────────────

/**
 * At most `n` of the wrapped calls in flight at a time; the rest queue.
 *
 * Bounded rather than unbounded on purpose. Twenty simultaneous Firecrawl calls
 * trip its rate limit, and twenty simultaneous model calls earn 429s — which
 * would turn "faster" into "some sources silently went unjudged".
 */
function limiter(n) {
  let active = 0;
  const queue = [];
  const release = () => { active--; queue.shift()?.(); };
  return (fn) => new Promise((resolve, reject) => {
    const start = () => {
      active++;
      fn().then(resolve, reject).finally(release);
    };
    if (active < n) start(); else queue.push(start);
  });
}

// With the caps gone a check reads roughly five times as many sources, so these
// rise with it or the run outlasts the platform's request ceiling. The retry on
// 429/5xx in geminiJson is what makes the model figure safe to raise.

/** Sources being read at once. Reading is mostly waiting on someone else's
 *  server, so this can run wider than the model calls. */
const READ_CONCURRENCY = 16;

/** Model calls at once — stance and quote verification share the budget. */
const MODEL_CONCURRENCY = 20;

/** Outlet lookups at once. Each can mean a homepage fetch and a model call, and
 *  unbounded meant a hundred of both at once the moment the caps came off. */
const RATING_CONCURRENCY = 12;

// ── Who is making the claim ─────────────────────────────────────────────────

/**
 * The person or body a claim is attributed to, if any.
 *
 * "Trump said the ballroom is privately funded" is a claim about what Trump
 * said; "the ballroom is privately funded" is a claim about the world. Only the
 * first has a speaker, and only the first can carry a track record — which is
 * the whole point of extracting this: it is the key everything about discourse
 * integrity eventually hangs off.
 *
 * One small call, made while the search arms are still running, so it costs no
 * wall clock. It returns null far more often than not, and should.
 */
export async function extractSpeaker(claimText, env) {
  const reply = await geminiJson(
    `CLAIM: "${claimText}"

Is this claim ATTRIBUTED to someone — does it report what a specific person or
organisation said, claimed, announced or alleged?

Answer with the speaker only when the claim is about their statement. A claim
that merely mentions someone, or describes what they did rather than what they
said, has no speaker: "The court ruled against Trump" is an event, not an
attribution, and its speaker is null.

Respond with ONLY:
{"speaker":"their name, or null","kind":"person|organization|official|null"}`,
    env,
    { maxOutputTokens: 1024 },
  );
  const name = reply?.speaker;
  if (!name || reply.error || name === "null" || String(name).length < 3) return null;
  return { name: String(name).slice(0, 80), kind: reply.kind ?? null };
}

// ── What the claim is about ─────────────────────────────────────────────────

/**
 * The entities a claim turns on, the thing at issue, and the kind of event.
 *
 * A report that opens with "supported, 6 sources" tells a reader nothing about
 * *what* was supported. On a claim about a liquidation on Hyperliquid's SK Hynix
 * perpetual market, a reader who has not been following it needs to know which
 * exchange, which instrument, which company, and where each of those speaks for
 * itself. Those primary pages are not evidence — an exchange's own post-mortem
 * is an interested party — which is exactly why they belong in Extra context.
 *
 * The site and handle here are the model's suggestion and nothing more. Both are
 * checked against the real world before a reader sees them, because a confident
 * wrong link under an official-looking heading is worse than no link.
 */
export async function extractInvolved(claimText, env) {
  const reply = await geminiJson(
    `CLAIM: "${claimText}"

Identify what this claim is about, for a reader who has never heard of any of it.

"entities": the named organisations, companies, exchanges, institutions, agencies
or people the claim actually turns on — the ones a reader would want to look up.
Two to four, most central first. Skip anything merely mentioned in passing.

For each, give the domain of its official website and its X handle ONLY if you
actually know them. Both are verified before a reader sees them and a wrong guess
is silently discarded, so a null costs nothing and a guess buys nothing.

"product": the specific market, instrument, token, product, filing or document at
issue, if the claim turns on one. Null otherwise.
"incident": what kind of event this is, as a short noun phrase — "liquidation
event on a perpetual futures market", "merger announcement", "court ruling".

Respond with ONLY:
{"entities":[{"name":"...","kind":"company|exchange|institution|government|project|person","role":"under 12 words: why it is in this claim","site":"example.com or null","x":"handle or null"}],"product":"... or null","incident":"... or null"}`,
    env,
    { maxOutputTokens: 2048 },
  );
  if (!reply || reply.error) return null;
  const entities = (Array.isArray(reply.entities) ? reply.entities : [])
    .filter((e) => e?.name && String(e.name).length > 1)
    .slice(0, 4)
    .map((e) => ({
      name: String(e.name).slice(0, 60),
      kind: String(e.kind ?? "").slice(0, 20) || null,
      role: e.role ? String(e.role).slice(0, 90) : null,
      site: e.site && e.site !== "null" ? String(e.site).replace(/^https?:\/\//, "").replace(/\/.*$/, "") : null,
      x: e.x && e.x !== "null" ? String(e.x).replace(/^@/, "") : null,
    }));
  const text = (v) => (v && v !== "null" ? String(v).slice(0, 120) : null);
  if (!entities.length && !text(reply.incident)) return null;
  return { entities, product: text(reply.product), incident: text(reply.incident) };
}

/**
 * Does this domain spell the entity's name? skhynix.com for SK Hynix,
 * hyperliquid.xyz for Hyperliquid. True of most official domains, and it
 * settles them without a request.
 */
function domainNamesEntity(domain, name) {
  const flat = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const label = flat(String(domain).split(".")[0]);
  const n = flat(name);
  if (!label || !n) return false;
  if (label.includes(n)) return true;
  // Acronym domains are common for institutions: sec.gov, imf.org, bbc.co.uk.
  // Matched exactly, because a bare substring test lets a three-letter label
  // pass on any name that happens to contain it — "sec" inside "Second".
  const initials = String(name).toLowerCase().split(/[^a-z0-9]+/)
    .filter((w) => w && !["and", "of", "the", "for", "de", "du"].includes(w))
    .map((w) => w[0]).join("");
  if (label === initials) return true;
  return n.includes(label) && label.length >= 5;
}

/**
 * Turn the model's suggestions into links that are known to exist.
 *
 * Three routes to a primary page, in descending order of how much they prove:
 *   - the entity's own page among what the search arms already returned, which
 *     is free and is proof the page exists and is about this claim;
 *   - its homepage, fetched and confirmed to mention the entity by name;
 *   - its X account, looked up by handle and confirmed to be real.
 *
 * The homepage fetch is the same one the outlet ratings make, so on any entity
 * that also appeared as a source it costs nothing.
 */
async function resolveInvolved(about, candidates, env) {
  if (!about?.entities?.length) return about;

  const byDomain = new Map();
  for (const c of candidates) {
    const d = registrable(host(c.url));
    if (d && !byDomain.has(d)) byDomain.set(d, c);
  }

  const entities = await Promise.all(about.entities.map(async (e) => {
    const domain = e.site ? registrable(e.site) : null;

    const [siteOk, profile] = await Promise.all([
      // Free first: a domain that spells the name out is its own proof, and most
      // official domains do. Only the ones that do not are worth a fetch, and
      // then the whole name has to appear — matching the first word alone let
      // "SK Hynix" pass on any page containing "risk" or "task".
      !domain ? Promise.resolve(false)
        : domainNamesEntity(domain, e.name) ? Promise.resolve(true)
          : readTrustSignals(`https://${domain}/`, env)
            .then((s) => Boolean(s?.checked && s.text?.toLowerCase().includes(e.name.toLowerCase())))
            .catch(() => false),
      e.x ? xProfile(e.x, env).catch(() => null) : Promise.resolve(null),
    ]);

    // Their own page among what the arms already returned: their words on this
    // matter, and free. Only counted once the domain is known to be theirs.
    const own = siteOk && domain ? byDomain.get(domain) : null;

    return {
      name: e.name,
      kind: e.kind,
      role: e.role,
      site: siteOk && domain ? `https://${domain}/` : null,
      x: profile,
      // A page on their own domain that the search returned: sometimes a
      // post-mortem, sometimes the product page for the thing at issue. Either
      // way an interested party, and labelled as one.
      statement: own ? { url: own.url, title: own.title ?? null } : null,
    };
  }));

  // An entity we could not link to anywhere is a name we cannot stand behind.
  return { ...about, entities: entities.filter((e) => e.site || e.x || e.statement) };
}

/**
 * Ratings grouped into something a reader can take in at a glance.
 *
 * Every publisher words its verdicts differently and none of it is a taxonomy:
 * PolitiFact runs True → Pants on Fire, FactCheck.org writes prose
 * ("Distorts the facts", "Not the Whole Story"), and the Washington Post awards
 * *Pinocchios* — which a naive reading files under "other", as 12 of one
 * speaker's 45 rulings did before this handled them.
 *
 * Ordered, and the order matters: "Mostly False" must be read as false before
 * anything notices the word "true" is absent, and "Half True" as mixed before
 * "true" catches it.
 */
const RATING_PATTERNS = [
  // Snopes uses this for "they really did say it", which is a fact about the
  // quotation and not about the claim. It must not read as a true rating.
  ["other", /correct attribution|outdated|research in progress|unrated/],
  // Multilingual, because the rulings corpus is: Brazilian and Latin American
  // checkers rate in Portuguese and Spanish, Turkish ones in Turkish — an
  // English-only read filed 284 of one speaker's rulings under "other".
  ["false", /pants on fire|\bfalse\b|fake|incorrect|no evidence|unfounded|fabricat|four pinocchio|three pinocchio|scam|hoax|\bfals[oa]s?\b|\bfaux\b|\bfalsch\b|yanl[ıi]ş|sin evidencias?|sem evid[eê]ncias?/],
  ["mixed", /half|mixture|mixed|partly|misleading|exaggerat|lacks context|unproven|not the whole story|distorts|disputed|spins the facts|one pinocchio|two pinocchio|needs context|overstat|engan[oa]s[oa]|enga[ñn]os[oa]|trompeur|yan[ıi]lt[ıi]c[ıi]|impreciso/],
  ["true", /\btrue\b|correct|accurate|confirmed|geppetto|verified|verdadeir[oa]|verdader[oa]|\bvrai\b|\bwahr\b|do[ğg]ru/],
];

export function bucketRating(rating) {
  const text = String(rating ?? "").toLowerCase();
  const hit = RATING_PATTERNS.find(([, pattern]) => pattern.test(text));
  return hit ? hit[0] : "other";
}

export function summariseRatings(reviews) {
  const buckets = { false: 0, mixed: 0, true: 0, other: 0 };
  for (const r of reviews) buckets[bucketRating(r.rating)]++;
  return buckets;
}

// ── Timing ──────────────────────────────────────────────────────────────────

/**
 * Wall-clock per stage, so a slow check can be read off the run log rather than
 * guessed at from the control flow.
 *
 * Stages that run concurrently are each timed in full, so the parts can add up
 * to more than the total. That is the whole point of running them together, not
 * an accounting error — the gap between the sum and the total is how much
 * overlap we are actually getting.
 */
function stopwatch() {
  const t0 = Date.now();
  const stages = {};
  return {
    elapsed: () => Date.now() - t0,
    async time(name, fn) {
      const start = Date.now();
      try {
        return await fn();
      } finally {
        stages[name] = (stages[name] ?? 0) + (Date.now() - start);
      }
    },
    report: () => ({ total_ms: Date.now() - t0, stages: { ...stages } }),
  };
}

export function groupEvidence(sources, claimText = "") {
  const groups = { supporting: [], opposing: [], context: [], irrelevant: [], error: [] };
  const evidence = [];
  for (const source of sources) {
    if (source.outlet?.accepted !== true) {
      // An outside source may explain the story, but cannot appear in the
      // supporting/opposing/unverified evidence lists or move the verdict.
      if (["supporting", "opposing", "context"].includes(source.stance)) {
        groups.context.push(source.stance === "context" ? source : {
          ...source, stance: "context", demoted_from: source.stance,
          notCounted: "context only; outside the approved evidence sources",
        });
      }
      continue;
    }
    const why = whyNotCounted(source);
    const s = why ? { ...source, notCounted: why } : source;
    const took = s.stance === "supporting" || s.stance === "opposing";
    // A post that survived the gate without being authoritative can still be
    // read and quoted, but it does not get to move the verdict: a mid-sized
    // account agreeing with a claim is not evidence that the claim is true. It
    // lands in context whichever way it leans — as does an encyclopaedia, for
    // the different reason that it is summarising the sources rather than being
    // one.
    if (took && (!s.quote || s.quote === "null" || s.independent === false)) {
      groups.context.push({ ...s, stance: "context", demoted_from: s.stance });
    } else if (took && s.authority && s.authority.tier !== "authoritative") {
      groups.context.push({ ...s, stance: "context", demoted_from: s.stance });
    } else if (took && TERTIARY.test(host(s.url))) {
      groups.context.push({ ...s, stance: "context", demoted_from: s.stance, notCounted: "tertiary source" });
    } else if (took) {
      evidence.push(s);
    } else {
      (groups[s.stance] ?? groups.error).push(s);
    }
  }

  // Context never displaces a verified article as a syndication lead, even
  // when the contextual publisher has a higher web-authority rank.
  for (const s of markSyndication(evidence, 0.5, claimText)) {
    if (s.independent === false) groups.context.push({ ...s, stance: "context", demoted_from: s.stance });
    else groups[s.stance].push(s);
  }
  return groups;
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
  const clock = stopwatch();
  // Every event carries how long the check has been running. The run log renders
  // it, so where the minutes go is visible while it happens rather than only in
  // hindsight.
  const say = (phase, message, detail = {}) => onProgress({ phase, message, ms: clock.elapsed(), ...detail });

  // ── 1+2. verdict engine ∥ retrieval fan-out ───────────────────────────────
  say("start", `Checking claim with ${engineName} (stance: ${stanceName})`);
  const checkClaim = engineName === "claude" ? checkWithClaude : checkWithGemini;

  const registry = await ensureSourceRegistry();
  say("retrieval", `Searching ${registry.domains.size} approved domains from Geo and news-worker…`);
  const arm = (name, fn) => clock.time(`arm:${name}`, () => fn(claim, env)).catch(() => []);
  const providerMode = env.FACTCHECK_PROVIDER_MODE === "evidence" ? "evidence" : "shadow";
  const providersReady = clock.time("providers", () => assessProviders(claim, env));
  // Triage is informational for an explicitly submitted claim; it never drops it.
  const triageReady = clock.time("triage", () => triageClaims(claim.claim, env));
  // Who said it, and what fact-checkers have made of them before. Started here
  // and awaited only when the report is assembled: it is two model-and-API
  // round trips that nothing else depends on, and inside the retrieval barrier
  // it was the slowest arm — pushing that stage from ~20s to 51s on its own.
  const speakerReady = (async () => {
    const who = await extractSpeaker(claim.claim, env).catch(() => null);
    if (!who?.name) return null;
    const found = await clock.time("factcheck", () => speakerRecord(who.name, env)).catch(() => null);
    // The API matches claim text, so a search for a name returns everything
    // written *about* them too. Only rulings that name them as the claimant are
    // their record.
    const mine = (found?.reviews ?? []).filter((r) => sameSpeaker(r.claimant, who.name));
    // PolitiFact's lifetime tally, which arrives whether or not the API did.
    const record = found?.record ?? null;
    const falses = record ? (record.counts.false ?? 0) + (record.counts.pantsOnFire ?? 0) : 0;
    say(
      "factcheck",
      mine.length
        ? `Claim attributed to ${who.name} — fact-checkers have ruled on ${mine.length} of their claims before`
        : record
          ? `Claim attributed to ${who.name} — PolitiFact has ruled on ${record.total} of their claims, ${falses} false or pants-on-fire`
          : `Claim attributed to ${who.name} — no prior rulings on their claims found`,
      { speaker: who.name },
    );
    return { ...who, reviews: mine, ratings: summariseRatings(mine), record, record_freshness: found?.record_freshness, error: found?.error ?? null };
  })();

  // What the claim is about. Started here so the model call overlaps retrieval;
  // the links it suggests can only be checked once the candidates are in, so
  // resolving happens further down.
  const aboutReady = clock.time("about", () => extractInvolved(claim.claim, env)).catch(() => null);

  // Started, not awaited. Measured at 45s on one claim and 20s on another, and
  // for that whole time the candidate list is already in hand — every arm
  // finishes inside 7s. Nothing before the report needs the engine's opinion,
  // so waiting for it here left the pipeline idle for half a minute.
  // If the primary engine returns an error rather than a verdict, the other one
  // answers instead. The engines are interchangeable by design — same prompt,
  // same shape out — so this costs a second call only on the failure path.
  const engineWithFallback = async () => {
    const primary = await checkClaim(claim, env);
    if (!primary?.error) return primary;
    const other = engineName === "claude" ? checkWithGemini : checkWithClaude;
    const haveKey = engineName === "claude" ? env.GEMINI_API_KEY : env.ANTHROPIC_API_KEY;
    if (!haveKey) return primary;
    say("start", `${engineName} could not answer — asking ${engineName === "claude" ? "gemini" : "claude"} instead`);
    const backup = await other(claim, env).catch((e) => ({ error: String(e).slice(0, 200) }));
    // Keep the original error if the fallback fails too: two errors are more
    // informative than the second one alone.
    return backup?.error ? primary : { ...backup, fell_back_from: engineName };
  };

  const engineReady = clock.time("engine", engineWithFallback)
    .catch((e) => ({ error: String(e).slice(0, 200) }));

  const [approvedSearch, priorChecks, openSearches] = await clock.time("retrieval", () => Promise.all([
    searchAcceptedSources(claim, env, registry),
    factchecks(claim, env).catch((e) => ({ error: String(e).slice(0, 120) })),
    // Context keeps the existing open-web, X and Reddit discovery. Only
    // approved hits from these searches can join the evidence research.
    Promise.all([
      arm("context:tavily", tavily), arm("context:exa", exa),
      arm("context:brave", brave), arm("context:x", xsearch),
      arm("context:reddit", reddit), arm("context:blogs", blogs),
      arm("context:google", gserp), arm("context:wikipedia", wikirefs),
      arm("context:docs", docsArm), arm("context:factcheckers", factcheckers),
    ]),
  ]));

  // Gate the union before reading, then deduplicate and rank it. Rejected
  // sources and research budgets remain visible in the report diagnostics.
  const oHosts = originHosts(claim);
  // NOT_A_PUBLISHER (search engines, aggregators) and JUNK (homework mills,
  // social video) come from ratings.mjs — shared with the balance targeting.
  const isDraftHost = (h) => {
    const parts = h.split(".");
    // Only a subdomain counts — dev.to and test.com are real sites.
    return parts.length >= 3 && /^(dev|staging|stage|test|preview|uat|qa)$/.test(parts[0].split("-").pop());
  };
  const perVia = {};
  const supplemental = providerMode === "evidence" ? providerCandidates(await providersReady) : [];
  const pool = [...supplemental, ...approvedSearch.results];
  const funnel = { found: 0, searchErrors: approvedSearch.errors.length, originFiltered: 0,
    notAccepted: approvedSearch.rejected ?? 0, duplicates: 0, reprints: 0 };

  const seen = new Set();
  let candidates = [], contextCandidates = [];
  const admit = (results, allowContext = false) => {
    for (const r of results) {
      if (!r?.url) { if (r?.error) funnel.searchErrors++; continue; }
      if (r.error) { funnel.searchErrors++; continue; }
      funnel.found++;
      const h = sourceHost(r.url);
      if (!h) { funnel.originFiltered++; continue; }
      const approved = acceptedSource(r.url, registry);
      if (!approved && !allowContext) { funnel.notAccepted++; continue; }
      if (oHosts.some((origin) => sameSourceHost(h, origin)) || NOT_A_PUBLISHER.test(h) || JUNK.test(h) || isDraftHost(h)) {
        funnel.originFiltered++;
        continue;
      }
      const key = canonicalUrl(r.url);
      if (seen.has(key)) { funnel.duplicates++; continue; }
      seen.add(key);
      perVia[r.via] = (perVia[r.via] ?? 0) + 1;
      (approved ? candidates : contextCandidates).push(r);
    }
  };
  admit(pool);
  admit(openSearches.flat().filter(Boolean), true);

  // ── Left/right/center balance ─────────────────────────────────────────────
  //
  // The vendored bias table itself isn't skewed (left 30% / right 38% /
  // center 31% of the ~3,400 rated outlets) — an underrepresented side here
  // is almost always which outlets a claim's organic searches happened to
  // surface, not a shortage of rated outlets that lean that way. So this
  // only ever adds candidates from real, already-rated outlets on the short
  // side; it never removes one to fix a ratio, and never fires on a guess —
  // only a *rated* label counts, because compounding a search decision on
  // top of an LLM-estimated lean would be one guess built on another. Below
  // three rated outlets there isn't enough signal yet to call it a skew.
  const BALANCE_TARGET = { left: 0.4, right: 0.4, center: 0.2 };
  const BALANCE_MIN_TOTAL = 3;
  const BALANCE_GAP = 0.15;
  const biasBucket = (label) =>
    label === "left" || label === "lean-left" ? "left"
      : label === "right" || label === "lean-right" ? "right"
        : label === "center" ? "center" : null;

  const ratedMix = { left: 0, right: 0, center: 0 };
  for (const c of candidates) {
    const bias = rateOutlet(c.url)?.bias;
    const bucket = bias?.basis === "rated" ? biasBucket(bias.label) : null;
    if (bucket) ratedMix[bucket]++;
  }
  const ratedTotal = ratedMix.left + ratedMix.right + ratedMix.center;

  // Recorded for the report: did the widening fire, and did it find anything.
  // The retrieval-time mix above is only half the story — the half the reader
  // sees is the final mix of counted sources, computed where the report is
  // assembled.
  let balanceWidened = null;
  if (ratedTotal >= BALANCE_MIN_TOTAL) {
    const short = Object.keys(BALANCE_TARGET)
      .filter((b) => ratedMix[b] / ratedTotal < BALANCE_TARGET[b] - BALANCE_GAP);
    if (short.length) {
      say(
        "retrieval",
        `Source mix leans away from balanced (${ratedMix.left} left, ${ratedMix.right} right, ${ratedMix.center} center of ${ratedTotal} rated) — widening search for ${short.join(", ")}…`,
      );
      const supplements = await clock.time("retrieval:balance", () => Promise.all(
        short.map((bucket) => {
          // Widening must not reintroduce what alignment excludes: with the
          // registry present, only space-accepted outlets are worth fetching —
          // a non-accepted one could never count anyway.
          const domains = topOutletsByBias(bucket)
            .filter((d) => acceptedSource(`https://${d}`, registry));
          return domains.length ? arm(`tavily:balance-${bucket}`, (c, e) => tavilyBalance(c, e, domains, bucket)) : [];
        }),
      ));
      const before = candidates.length;
      admit(supplements.flat());
      const added = candidates.length - before;
      balanceWidened = { for: short, added };
      if (added) {
        say("retrieval", `Found ${added} more candidate${added === 1 ? "" : "s"} from underrepresented outlets`);
      }
    }
  }

  // Ranked before anything is read, from local tables only. Reading then runs
  // best-first, and the report comes out in this order rather than in whichever
  // order the search arms happened to answer.
  candidates = candidates
    .map((c) => ({ ...c, score: scoreCandidate(c, claim.claim, claim.story_date) }))
    .sort((a, b) => b.score - a.score);
  const contextFound = contextCandidates.length;
  contextCandidates = contextCandidates
    .map((c) => ({ ...c, score: scoreCandidate(c, claim.claim, claim.story_date) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);

  // Detached like everything else that nothing downstream waits on: at most one
  // homepage fetch and one profile lookup per entity, all four in parallel, and
  // the homepage is the same fetch the outlet ratings already make.
  const involvedReady = aboutReady
    .then((about) => (about ? clock.time("about", () => resolveInvolved(about, candidates, env)) : null))
    .catch(() => null);

  const retrieval = {
    ...funnel,
    kept: candidates.length,
    perArm: Object.entries(perVia)
      .map(([via, seen]) => ({ via, kept: seen, seen }))
      .sort((a, b) => b.kept - a.kept),
  };
  const reprintNote = funnel.reprints
    ? `, ${funnel.reprints} reprinting another source's headline`
    : "";
  say(
    "retrieval",
    `${funnel.found} results found → ${candidates.length - funnel.reprints} to read (${funnel.duplicates} duplicate, ${funnel.originFiltered} from the claim's own outlets or unusable${reprintNote})`,
    { retrieval },
  );

  // ── Prior rulings and the speaker's record ────────────────────────────────
  // Reported whether they found anything or not: an empty fact-check section
  // has to mean "nobody has ruled on this", and a misconfigured key returning
  // nothing would say the same thing while meaning something very different.
  if (priorChecks?.error) {
    say("factcheck", `Published-check lookup has gaps; ${priorChecks.reviews?.length ?? 0} candidate checks retrieved`, { statuses: priorChecks.statuses });
  } else if (priorChecks?.reviews?.length) {
    say("factcheck", `${priorChecks.reviews.length} published or community checks retrieved for comparison`);
  } else {
    say("factcheck", "No matching published checks were retrieved");
  }


  // ── 2.5–4.5 read, judge, verify, rate — all at once ───────────────────────
  //
  // These were five phases with a barrier between each: nothing was classified
  // until every source had been read, and one slow site stalled twenty. Now
  // every source runs its own chain and the stages overlap. Same calls, same
  // inputs, same report — what is gone is the waiting.

  const readSlot = limiter(READ_CONCURRENCY);
  const modelSlot = limiter(MODEL_CONCURRENCY);

  // Falling back to Anthropic when Gemini stops answering.
  //
  // This is the stage that would ruin a run. The engine failing costs a second
  // opinion; the stance classifier failing costs everything, because every
  // source comes back `stance: "error"`, nothing lands in supporting or
  // opposing, and the report renders "unverifiable" with a hundred sources on
  // screen. That is worse than an error message, because it looks like a
  // finding. Not hypothetical either: two Gemini keys in a sibling project hit
  // "exceeded its monthly spending cap" today.
  //
  // geminiJson already retries 429s and 5xxs, so this is for the hard failures
  // retrying cannot fix: quota gone, key revoked, model withdrawn. After three
  // consecutive failures the whole run switches over rather than paying a dead
  // call before every fallback.
  const GEMINI_FAILURE_LIMIT = 3;
  let geminiFailures = 0;
  let geminiDown = false;

  const classify = async (c, pair, e) => {
    if (stanceName === "haiku" || geminiDown) return stanceHaiku(c, pair, e);
    const out = await stanceGemini(c, pair, e);
    if (out?.stance !== "error") { geminiFailures = 0; return out; }
    if (++geminiFailures >= GEMINI_FAILURE_LIMIT && !geminiDown) {
      geminiDown = true;
      say("stance", "Gemini is not answering — switching the rest of this run to Claude");
    }
    // This source falls back too, so a failure costs a retry rather than a gap.
    return env.ANTHROPIC_API_KEY ? stanceHaiku(c, pair, e) : out;
  };

  // Started, not awaited. The gate is a single model call and only the posts
  // depend on it, so the web sources read and get judged while it runs. Posts
  // queue behind it, which is what keeps a refused post from costing anything.
  const postCandidates = [...candidates, ...contextCandidates].filter((c) => c.account);
  const dropped = [];
  if (postCandidates.length) {
    say("authority", `Weighing ${postCandidates.length} post${postCandidates.length === 1 ? "" : "s"} — who is speaking, and do they have standing here…`);
  }
  const authorityReady = (async () => {
    if (!postCandidates.length) return;
    const assessed = await clock
      // The post's own date travels with the account: standing is partly when
      // it was said, and an account object has no idea when it posted.
      .time("authority", () => assessAccounts(
        claim, postCandidates.map((c) => ({ ...c.account, date: c.date })), env,
      ))
      .catch(() => []);
    assessed.forEach((a, i) => { postCandidates[i].authority = a.authority; });

    for (const c of postCandidates) {
      if (c.authority?.tier !== "drop") continue;
      const d = {
        url: c.url,
        title: c.title ?? null,
        via: c.via,
        handle: c.account?.handle ?? null,
        followers: c.account?.followers ?? null,
        reasons: c.authority.reasons,
      };
      dropped.push(d);
      // Named one by one, the same way unreadable sources are. A filter this
      // aggressive has to be legible while it runs, or a wrongly refused source
      // is indistinguishable from one that was never found.
      say("authority", `Dropped ${d.handle ? `@${d.handle}` : host(d.url)} — ${d.reasons[0]}`, { dropped: d.url });
    }

    const kept = postCandidates.length - dropped.length;
    const authoritative = postCandidates.filter((c) => c.authority?.tier === "authoritative").length;
    say(
      "authority",
      `${kept} post${kept === 1 ? "" : "s"} kept (${authoritative} authoritative), ${dropped.length} dropped`,
      { droppedPosts: dropped },
    );
  })();

  // Also started, not awaited: what we know about an outlet follows from its
  // URL alone, so it has no reason to queue behind a verdict on the source's
  // stance. A source that turns out to be unreadable costs one wasted homepage
  // fetch, which is cheaper than the phase it replaces.
  const ratingSlot = limiter(RATING_CONCURRENCY);
  const unread = [];
  let readOk = 0, rescues = 0, judged = 0, quotesChecked = 0, contextUnread = 0;
  const assessBatch = async (input, { contextOnly = false } = {}) => {
    const candidates = markReprints(input);
    funnel.reprints += candidates.filter((c) => c.reprintOf).length;
    const outlets = new Map(candidates.map((c) => [c.url, ratingSlot(async () => ({
      ...await rateSource(c, env, clock), accepted: acceptedSource(c.url, registry),
    }))]));
    const firstHand = candidates.filter((c) => !c.reprintOf);
    const extractedReady = clock.time("extract", () => tavilyExtract(
      firstHand.filter((c) => c.via !== "twitterapi:x").map((c) => c.url), env,
    ));
    let settled = 0, batchReadOk = 0, batchRescues = 0;
    say("extract", `Reading ${firstHand.length} ${contextOnly ? "background" : "approved evidence"} sources…`);

    const note = (c, reason) => {
      if (contextOnly) contextUnread++;
      else unread.push({ url: c.url, title: c.title ?? null, via: c.via, modality: modality(c.url), reason });
      say("extract", `Could not read ${host(c.url)} — ${reason}`, { failed: c.url, reason });
    };

    // Emitted when the last source finishes reading rather than at the end of the
    // run, so the log still records when reading finished even though judging
    // started long before it did.
    const settle = () => {
      if (++settled < firstHand.length) return;
      const attempted = firstHand.filter((c) => c.authority?.tier !== "drop").length;
      say("extract", `Read ${batchReadOk} of ${attempted} sources${batchRescues ? ` (${batchRescues} via Firecrawl)` : ""}`, {
        read: batchReadOk, total: attempted, rescues: batchRescues, unread: unread.length,
      });
    };

    /**
     * How each first-hand source turned out, promised up front.
     *
     * Created before any of the work starts, so a reprint can await its lead
     * whichever order the two happen to run in — and every path below has to
     * settle its own entry, or a reprint waits on it forever.
     */
    const leadOutcome = new Map();
    const settleLead = new Map();
    for (const c of firstHand) {
      leadOutcome.set(c.url, new Promise((resolve) => settleLead.set(c.url, resolve)));
    }

    const processed = await Promise.all(candidates.map(async (c) => {
      // A reprint is never read. It waits for the source it repeats, takes that
      // source's stance — which is what "carrying the same report" means — and is
      // marked non-independent so it cannot move the verdict. It still appears in
      // the report, with its own outlet and rating.
      if (c.reprintOf) {
        const lead = await leadOutcome.get(c.reprintOf.url);
        if (!lead) return null;
        return {
          url: c.url, title: c.title, via: c.via, modality: modality(c.url),
          date: c.date, score: c.score, extracted_via: "not read",
          account: c.account ?? null, authority: null,
          stance: lead.stance, quote: null, content_note: null,
          independent: false,
          duplicateOf: host(c.reprintOf.url),
          sameOutlet: host(c.url) === host(c.reprintOf.url),
          reprint: true,
        };
      }

      // Settles this source's entry on the way out, whatever happened to it.
      const done = (record) => { settleLead.get(c.url)?.(record); return record; };

      // A post that fails the gate is never read and never judged — the whole
      // reason the gate goes first.
      if (c.account) {
        await authorityReady;
        if (c.authority?.tier === "drop") { settle(); return done(null); }
      }

      const read = await readSource(c, extractedReady, readSlot, env, clock);
      if (read.error) { note(c, read.error); settle(); return done(null); }
      readOk++;
      batchReadOk++;
      if (read.via === "firecrawl") { rescues++; batchRescues++; }
      settle();

      const r = await modelSlot(() => clock.time("stance", () => classify(claim, { ...c, doc: read.doc }, env)));
      judged++;
      if (judged % 4 === 0) {
        say("stance", `Judging sources against the claim… ${judged}/${readOk}`, { done: judged, total: readOk });
      }

      // A sentence the model could not have copied from this document is either a
      // paraphrase wearing quotation marks or an invention. Every quote is
      // resolved against the document it claims to come from: a faithful copy is
      // swapped for the page's exact characters (the deep-link needs them), a
      // paraphrase is replaced by the sentence it paraphrased, and only when the
      // document holds nothing close is the quote dropped. Both fields face the
      // same test — a fabricated "related" passage is no more acceptable than a
      // fabricated quote just because it claims less.
      const q = snapToSource(read.doc, r?.quote);
      const rel = snapToSource(read.doc, r?.related);
      let record = {
        url: c.url, title: c.title, via: c.via, modality: modality(c.url),
        date: c.date, score: c.score, extracted_via: read.via,
        account: c.account ?? null, authority: c.authority ?? null,
        correction: read.correction ?? null,
        ...r,
        quote: q?.text ?? null,
        related: rel?.text ?? null,
        ...(q?.repaired ? { quote_repaired: true } : {}),
        ...(r?.quote && r.quote !== "null" && !q
          ? { quote_dropped: "not found verbatim in the source" }
          : {}),
        // A second post from an account already quoted, and a verified subject
        // account talking about itself, are both shown and neither counts: one is
        // the same voice twice, the other is the announcement being checked.
        ...(c.authority?.repeatOf
          ? { independent: false, duplicateOf: `@${c.authority.repeatOf}`, sameAccount: true }
          : c.authority?.primary
            ? { independent: false, notIndependent: "the subject's own account" }
            : {}),
      };

      // Verified here rather than in a pass of its own: the check needs nothing
      // but this one source, so making it wait for the other twenty bought
      // nothing at all.
      if (!contextOnly && needsQuoteCheck(record)) {
        quotesChecked++;
        const carries = await modelSlot(() => clock.time("verify", () => quoteCarriesEvidence(claim.claim, record, env)))
          .catch(() => null);
        if (carries !== true) record = { ...demoteToRelated(record), ...(carries === null ? { quote_dropped: "quote verification unavailable" } : {}) };
      }

      return done(record);
    }));

    return Promise.all(processed.filter(Boolean).map(async (source) => ({ ...source, outlet: await outlets.get(source.url) })));
  };

  // Shares extraction/model limits but has its own small budget. Context is
  // never allowed to satisfy or suppress approved-evidence retries.
  let contextError = null;
  const contextReady = contextCandidates.length
    ? clock.time("context", () => assessBatch(contextCandidates, { contextOnly: true }))
      .catch(() => { contextError = "Background research did not complete."; return []; })
    : Promise.resolve([]);
  const research = await researchAcceptedEvidence({
    initial: candidates, registry, origins: oHosts,
    keyOf: (s) => canonicalUrl(s.url),
    prepare: (pool) => pool.map((c) => ({ ...c, score: scoreCandidate(c, claim.claim, claim.story_date) })).sort((a, b) => b.score - a.score),
    assess: assessBatch,
    evaluate: (sources) => { const g = groupEvidence(sources, claim.claim); return [...g.supporting, ...g.opposing]; },
    search: async (round, exclude) => {
      const result = await clock.time("retrieval:approved-retry", () => searchAcceptedSources(claim, env, registry, { round, exclude }));
      funnel.searchErrors += result.errors.length;
      funnel.notAccepted += result.rejected ?? 0;
      const before = candidates.length;
      admit(result.results);
      // The funnel owns rejected totals; don't count the same rejection twice.
      return { ...result, rejected: 0, results: candidates.slice(before) };
    },
    withinTime: () => clock.elapsed() < 180_000,
    onProgress: (message) => say("retrieval", message),
  });
  const contextResults = await contextReady;
  const contextSources = contextResults
    .filter((s) => ["supporting", "opposing", "context"].includes(s.stance))
    .map((s) => ({ ...s, stance: "context",
      ...(s.stance !== "context" ? { demoted_from: s.stance } : {}),
      // Preserve the page's words as related material, never as a verified
      // evidential quotation. Context does not need publisher approval.
      related: s.quote || s.related, quote: null,
      notCounted: "background context; excluded from the verdict",
    }));
  const withRatings = [...research.sources, ...contextSources];
  const stanced = withRatings;
  Object.assign(retrieval, funnel, { kept: withRatings.length,
    perArm: Object.entries(perVia).map(([via, seen]) => ({ via, kept: seen, seen })) });
  research.diagnostics.rounds[0].searchErrors = approvedSearch.errors;
  research.diagnostics.rounds[0].query = approvedSearch.query;
  research.diagnostics.excluded += funnel.notAccepted + funnel.originFiltered;
  say("stance", `Judged ${judged} source${judged === 1 ? "" : "s"} against the claim`, { done: judged, total: judged });

  // The proof behind "are the quotes accurate?": every quote on screen either
  // was copied from its page or IS its page, and the report carries the counts
  // of what was recovered, repaired and refused on the way there.
  const quoteIntegrity = {
    shown: stanced.filter((s) => s.quote && s.quote !== "null").length,
    repaired: stanced.filter((s) => s.quote_repaired).length,
    dropped: stanced.filter((s) => s.quote_dropped?.startsWith("not found")).length,
    demoted: stanced.filter((s) => s.quote_dropped?.startsWith("does not")).length,
  };
  if (quotesChecked) {
    say("verify", `${quoteIntegrity.shown} of ${quotesChecked} quotes carry the evidence`
      + (quoteIntegrity.repaired ? `, ${quoteIntegrity.repaired} snapped to the page's own sentence` : "")
      + (quoteIntegrity.dropped ? `, ${quoteIntegrity.dropped} dropped as not verbatim` : ""));
  }


  const rated = withRatings.filter((s) => s.outlet?.bias?.basis === "rated").length;
  const estimatedCount = withRatings.filter((s) => s.outlet?.bias?.basis === "estimated").length;
  say("rating", `${rated} outlets have a published bias rating, ${estimatedCount} estimated from the outlet's own pages`);

  // ── 5. merge + report ─────────────────────────────────────────────────────
  const groups = groupEvidence(withRatings, claim.claim);

  // What is allowed to count: an independent source, solid enough to decide
  // something. A wire story republished five times is one piece of evidence,
  // and a fabrication site is none — the verdict has to say so, or "independent
  // sources confirm it" becomes a claim we cannot stand behind.
  const counting = (g) => g.filter(countedEvidence).length;
  const evVerdict = evidenceVerdict(counting(groups.supporting), counting(groups.opposing));

  // The engine's own read, awaited here at the end rather than at the start —
  // by now it has almost always finished alongside the reading and judging.
  const verdict = await engineReady;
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

  // The final lean of what actually counted — not the retrieval-time mix, which
  // supplements can join and extraction can thin. This is the number Armando
  // checks by counting pills on screen, so the report has to carry it.
  const balanceMix = { left: 0, right: 0, center: 0, unrated: 0 };
  for (const s of [...groups.supporting, ...groups.opposing]) {
    if (s.independent === false || s.notCounted) continue;
    const b = s.outlet?.bias?.basis === "rated" ? biasBucket(s.outlet.bias.label) : null;
    if (b) balanceMix[b]++; else balanceMix.unrated++;
  }

  const providerAssessments = await providersReady;
  const triage = await triageReady;
  const timings = clock.report();
  say("done", `Report ready in ${(timings.total_ms / 1000).toFixed(1)}s`, { timings });

  const report = {
    timings,
    claim_id: claim.id,
    claim: claim.claim,
    story_date: claim.story_date,
    expected: claim.expected,
    engine: {
      name: engineName, model: verdict.model, verdict: verdict.verdict,
      confidence: verdict.confidence, rationale: verdict.rationale,
      sources: verdict.sources?.filter((s) => acceptedSource(s.url, registry) || (s.stance === "context" && sourceHost(s.url))), error: verdict.error,
    },
    source_policy: { ...registry.metadata, contextMode: "open", research: research.diagnostics,
      context: { found: contextFound, attempted: contextCandidates.length, shown: contextSources.length,
        unread: contextUnread, error: contextError, budgetSkipped: Math.max(0, contextFound - contextCandidates.length) } },
    evidence_verdict: evVerdict,
    disagreement,
    /** Rulings other fact-checkers have already published on this claim. Shown
     *  beside our own working, never folded into it — deferring to them would
     *  make this a search engine for other people's verdicts. */
    fact_checks: priorChecks?.reviews ?? [],
    fact_checks_error: priorChecks?.error ?? null,
    fact_check_statuses: priorChecks?.statuses ?? [],
    provider_assessments: providerAssessments,
    provider_mode: providerMode,
    triage,
    /** Who the claim is attributed to, and what fact-checkers have made of
     *  their claims before. Null for claims about the world rather than about
     *  what somebody said. */
    speaker: await speakerReady,
    /** What the claim turns on: the entities, the instrument at issue, and the
     *  kind of event — each entity with the pages where it speaks for itself.
     *  Primary and interested, so it heads Extra context rather than evidence. */
    about: await involvedReady,
    one_sided: oneSided,
    /** The lean of the counted sources, plus whether the balance search fired.
     *  The acceptance test for balance is counting pills on screen — so the
     *  report carries the count. */
    balance: { ...balanceMix, widened: balanceWidened },
    /** Quote accuracy, demonstrated rather than asserted: shown quotes are
     *  verbatim by construction, and these are the counts of how they got
     *  there — recovered as the page's characters, repaired to the page's own
     *  sentence, dropped as unfindable, or demoted to Related as non-evidence. */
    quote_integrity: quoteIntegrity,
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

  finalizeReport(report, env);

  // Track-record graph, best-effort: the module only loads when the env says a
  // database exists, and writeReport never throws — the answer must not depend
  // on a side database being up.
  if (env?.NEO4J_PASSWORD ?? process.env.NEO4J_PASSWORD) {
    await (await import("./graph.mjs")).writeReport(report, env);
  }

  return report;
}
