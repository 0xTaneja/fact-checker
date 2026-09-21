// rewind.mjs — fact-checking what Geo already stores.
//
// The claims pipeline asks "is this statement true?"; rewind asks "is this
// stored fact STILL true?" — so an entity is decomposed into checkable facts
// (each relation, plus the checkable statements inside the description), each
// fact gets a light targeted check, and the verdict vocabulary has the value
// the claims side cannot express: `outdated` — was true, superseded, with the
// proposed fix carried alongside. Most entity rot is time passing, not lies.
//
// Deliberately lighter than runFactCheck: one search and one judge call per
// fact, page text arriving with the search hit. Escalating a disputed fact to
// the full pipeline is a later phase; proposals stay display-only for now.

import { geminiJson } from "./lib.mjs";
import { tavilySearch } from "./retrievers.mjs";
import { rateOutlet } from "./ratings.mjs";
import { fetchEntity } from "./geo-claims.mjs";
import { snapToSource } from "./pipeline.mjs";

/** Relations that describe Geo's own structure rather than the world — a
 *  "Types" or "Cover" edge is not a fact anyone can check against reality.
 *  Social records ("Tweeted") are excluded too: they log what an account
 *  posted, which is not an entity property that can go stale. */
const STRUCTURAL = /^(types?|cover|avatar|blocks?|tabs?|data sources?|templates?|placeholder|foreign types|related (spaces|entities)|broader.*|sub ?topics?|tags?|sources?|source spaces?|tweeted|posts?|tweets?|posted|retweeted|quoted.*|repl(y|ied).*|community notes?|polls?)$/i;

/** What the judge is allowed to return. `unchecked` is deliberately absent: it
 *  is not a judgement, it is the absence of one, and only this file sets it. */
const VERDICTS = ["accurate", "outdated", "wrong", "unverifiable"];
const STANCES = ["confirms", "contradicts", "supersedes", "context"];

/**
 * Did a search lane fail, as opposed to finding nothing?
 *
 * `tavilySearch` reports both without throwing: `null` when the key is missing,
 * `[{ error }]` when the API answered non-OK. Both used to be filtered out
 * alongside genuine misses, so a rate limit reached the reader as "No sources
 * found." — we never asked, and the report said we looked. Those are different
 * claims and a fact-checker must not confuse them.
 */
const laneFailure = (hits) => {
  if (hits === null) return "no TAVILY_API_KEY";
  return hits.find((h) => h?.error)?.error ?? null;
};

// ── Gemini keys, round-robined ──────────────────────────────────────────────

/**
 * One entity costs ~13 model calls — one decompose plus one judge per fact —
 * and a free-tier key allows 5 a minute, so a single key spends most of a run
 * rate-limited. Every extra key multiplies that budget: put them in
 * GEMINI_API_KEY_2, _3, … and each call takes the next one in turn.
 *
 * This lives here rather than inside `geminiJson` because that function is
 * shared with the claims lane. It already takes `env` per call, so handing it a
 * different key each time changes nothing for anybody else.
 */
function geminiKeys(env) {
  // Matches GEMINI_API_KEY, GEMINI_API_KEY2 and GEMINI_API_KEY_2 alike. The
  // underscore is optional on purpose: both spellings are the obvious thing to
  // type, and four keys silently sitting unused because of one character is a
  // bad way to find out which one this file expected.
  const seen = new Set();
  return Object.keys(env)
    .filter((k) => /^GEMINI_API_KEY_?\d*$/.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((k) => String(env[k] ?? "").trim())
    .filter((v) => v && !seen.has(v) && seen.add(v));
}

let keyTurn = 0;

/**
 * One model call, rotating keys and stepping to the next key on a rate limit.
 *
 * Rotating beats waiting: Gemini's 429 asks for a ~14s pause, while a sibling
 * key is usable immediately. `geminiJson` retries once after 1.5s, which can
 * never clear that window — and it is shared code, so the fix belongs here.
 */
export async function askGemini(prompt, env, opts) {
  const keys = geminiKeys(env);
  if (!keys.length) return { error: "no GEMINI_API_KEY" };
  let reply;
  // Try every key before giving up. The cap used to be 3, which quietly wasted
  // the 4th and 5th keys exactly when the rate limit made them worth having.
  for (let attempt = 0; attempt < keys.length; attempt++) {
    const key = keys[keyTurn++ % keys.length];
    // retries: 0 makes one call here mean exactly one HTTP request. It matters
    // for the durable lane: Hatchet meters this against a declared per-minute
    // budget, and geminiJson's own retry would spend requests the meter never
    // saw — the budget would read 5 while the API saw 10. Retrying is the
    // orchestrator's job, and its backoff is long enough to clear a 429;
    // geminiJson's 1.5s is not.
    reply = await geminiJson(prompt, { ...env, GEMINI_API_KEY: key }, { ...opts, retries: 0 });
    if (!reply?.error || !/\b429\b/.test(String(reply.error))) return reply;
  }
  return reply;
}

const MAX_RELATION_FACTS = 8;
const MAX_DESCRIPTION_FACTS = 4;
const SOURCES_PER_FACT = 5;

// ── Decompose ───────────────────────────────────────────────────────────────

const decomposePrompt = (entity, today) => `Today is ${today}.

"${entity.name}" (${entity.types.join(", ") || "entity"}) has this stored description:

"""${entity.description}"""

Extract the objectively checkable factual statements from it: roles, employment,
affiliations, founding, dates, numbers, locations. Skip opinions, vague praise,
and anything with no possible evidence. At most ${MAX_DESCRIPTION_FACTS}, the most
load-bearing first. Each statement must be self-contained (repeat the name, never
"he/she/it") and must assert what the DESCRIPTION says — even if you believe the
description is out of date, state its version: the check happens later.

Reply with JSON only:
{"facts": [{"statement": "...", "aspect": "one or two words, e.g. role, employer"}]}`;

export async function decompose(entity, env, today, maxDescriptionFacts = MAX_DESCRIPTION_FACTS) {
  const facts = [];
  for (const r of entity.relations) {
    if (STRUCTURAL.test(r.type)) continue;
    if (facts.length >= MAX_RELATION_FACTS) break;
    facts.push({
      property: r.type,
      stored: r.to,
      statement: `${entity.name} — ${r.type}: ${r.to}`,
    });
  }
  if (entity.description && entity.description.trim().length >= 40) {
    const reply = await askGemini(decomposePrompt(entity, today), env);
    // Same rule as the checks themselves: a failed call is not an empty result.
    // Swallowing it here silently shrinks the fact list — a rate limit turned a
    // six-fact Buffett into a two-fact one, and the report still read as a
    // complete run. The description is most of what a person's record asserts,
    // so losing it quietly is worse than failing loudly.
    if (reply?.error) throw new Error(`decompose failed: ${reply.error}`);
    for (const f of (reply?.facts ?? []).slice(0, maxDescriptionFacts)) {
      if (f?.statement) {
        facts.push({ property: `description (${f.aspect ?? "fact"})`, stored: f.statement, statement: f.statement });
      }
    }
  }
  return facts;
}

/** Who a pasted blob is about — pasted text arrives with no entity attached,
 *  and every search query and judge prompt needs the subject's name. */
async function subjectOf(text, env, today) {
  const reply = await askGemini(`Today is ${today}. This text describes one main
subject — a person, organisation, project or product:

"""${text.slice(0, 4000)}"""

Reply with JSON only: {"name": "the subject's name", "kind": "person|org|project|product|other"}`, env);
  return reply?.name ? { name: reply.name, kind: reply.kind ?? null } : null;
}

// ── Check one fact ──────────────────────────────────────────────────────────

const judgePrompt = (entity, fact, sources, today) => `Today is ${today}. You are
checking whether a fact STORED in a knowledge graph is still accurate.

Entity: ${entity.name} (${entity.types.join(", ") || "entity"})
Stored fact — ${fact.property}: "${fact.stored}"

Evidence (numbered, newest first; each has a date when known):
${sources.map((s, i) => `[${i}] ${s.title ?? s.url} (${s.date ?? "undated"})
${(s.raw ?? s.snippet ?? "").slice(0, 1500)}`).join("\n\n")}

For each useful source, its stance toward the STORED fact:
- "confirms": agrees with the stored fact as of that source's date
- "contradicts": disagrees with it
- "supersedes": shows newer information replacing what was once true (a change,
  a departure, a rename — the stored fact WAS right and the world moved on)
- "context": related but not evidence either way

Then the verdict on the stored fact:
- "accurate": current evidence confirms it
- "outdated": evidence confirms it was true AND newer evidence supersedes it
- "wrong": contradicted, with no trace it was ever true
- "unverifiable": not enough evidence either way
When contradicted and genuinely unsure whether it was ever true, prefer
"outdated" — the gentler reading; the fix is the same.
A stored fact already phrased about a finished period ("from 2015 to 2024",
"former", "until") is "accurate" when the evidence confirms that period —
history correctly recorded is not outdated, even when life moved on since.
Older sources confirming the stored fact do NOT outweigh a newer source
showing it changed: one dated announcement of a change supersedes any number
of pages still carrying the old wording.

For "outdated" or "wrong", propose the corrected fact in one sentence, drawn
only from the evidence above. Quotes must be verbatim from the evidence text.

Reply with JSON only:
{"verdict": "accurate|outdated|wrong|unverifiable", "confidence": 0.0,
 "rationale": "one or two sentences",
 "proposed_fix": null,
 "sources": [{"n": 0, "stance": "confirms|contradicts|supersedes|context", "quote": null}]}`;

/**
 * One stored fact, checked. Pure in `(entity, fact, env, today)` — no shared
 * state with its siblings — which is what lets the durable lane run each fact
 * as its own retryable task.
 *
 * Throws when the check could not run. The caller decides what that means:
 * `runRewind` records the fact `unchecked` and continues, a Hatchet task lets
 * the throw through so the step is retried.
 */
export async function checkFact(entity, fact, env, today) {
  const isDesc = fact.property.startsWith("description");
  // Searching the stored statement alone is confirmation-biased: the pages
  // that rank for "chairman and CEO of Berkshire Hathaway" are the ones that
  // still SAY that — exactly the stale ones. Whether news of a change cracked
  // the top results was up to the search engine's mood, which is how the same
  // entity flipped between accurate and outdated across runs. So every fact
  // gets a second lane that hunts the change itself, and dated evidence is
  // put in front of the judge newest-first.
  const aspect = /\(([^)]+)\)/.exec(fact.property)?.[1];
  const confirmQ = `${entity.name} ${isDesc ? fact.stored : `${fact.property} ${fact.stored}`}`.slice(0, 300);
  const probeQ = `${entity.name} ${isDesc ? aspect ?? "" : fact.stored} ${today.slice(0, 4)}`.slice(0, 300);
  const [confirm, probe] = await Promise.all([
    tavilySearch(confirmQ, env, { include_raw_content: true, max_results: SOURCES_PER_FACT + 2 }),
    tavilySearch(probeQ, env, { include_raw_content: true, max_results: SOURCES_PER_FACT, topic: "news" }),
  ]);
  // Either lane failing is fatal to this fact, not merely lossy. Losing the
  // probe lane silently restores the confirmation bias the two-lane search was
  // built to remove — the state in which the same entity flipped between
  // accurate and outdated across runs. Throwing hands the retry to the caller:
  // Hatchet retries the task, runRewind records the fact as unchecked.
  const failure = laneFailure(confirm) ?? laneFailure(probe);
  if (failure) throw new Error(`search failed: ${failure}`);
  const seen = new Set();
  const pool = [...(confirm ?? []), ...(probe ?? [])]
    .filter((h) => h.url && !h.error && !seen.has(h.url) && seen.add(h.url));
  // Newest dated evidence first; undated pages (often official bios — useful,
  // but dateless) keep their lane order behind the dated ones.
  const when = (h) => (h.date ? Date.parse(h.date) || 0 : 0);
  const sources = pool.sort((a, b) => when(b) - when(a)).slice(0, SOURCES_PER_FACT + 2);
  if (!sources.length) {
    return { ...fact, verdict: "unverifiable", confidence: null, rationale: "No sources found.", proposed_fix: null, sources: [] };
  }

  const reply = await askGemini(judgePrompt(entity, fact, sources, today), env, { maxOutputTokens: 2048 });
  // Same rule as the search lanes: a judge that errored or answered with a
  // verdict outside the vocabulary did not judge this fact. Recording that as
  // "unverifiable" would claim we weighed the evidence and could not decide.
  if (reply?.error || !VERDICTS.includes(reply?.verdict)) {
    throw new Error(`judge failed: ${reply?.error ?? `bad verdict ${JSON.stringify(reply?.verdict)}`}`);
  }

  const stanceOf = new Map((reply.sources ?? [])
    .filter((s) => Number.isInteger(s?.n) && STANCES.includes(s?.stance))
    .map((s) => [s.n, s]));
  return {
    ...fact,
    verdict: reply.verdict,
    confidence: typeof reply.confidence === "number" ? reply.confidence : null,
    rationale: reply.rationale ?? null,
    proposed_fix: reply.verdict === "outdated" || reply.verdict === "wrong" ? reply.proposed_fix ?? null : null,
    sources: sources.map((s, i) => {
      // The prompt asks for verbatim quotes; this is where that stops being a
      // request. Same gate as the claims lane: a faithful copy becomes the
      // page's exact characters, a paraphrase snaps to the sentence it
      // paraphrased, an invention is dropped — the card keeps its stance
      // either way.
      const claimed = stanceOf.get(i)?.quote;
      const snap = claimed && claimed !== "null" ? snapToSource(s.raw ?? s.snippet ?? "", claimed) : null;
      return {
        url: s.url, title: s.title ?? null, date: s.date ?? null,
        stance: stanceOf.get(i)?.stance ?? "context",
        quote: snap?.text ?? null,
        ...(snap?.repaired ? { quote_repaired: true } : {}),
        ...(claimed && claimed !== "null" && !snap
          ? { quote_dropped: "not found in the source text" }
          : {}),
        outlet: rateOutlet(s.url),
      };
    }),
  };
}

// ── The run ─────────────────────────────────────────────────────────────────

export async function runRewind({ entityId, text, env, onProgress }) {
  const t0 = Date.now();
  const say = (phase, message) => onProgress?.({ phase, message, ms: Date.now() - t0 });
  const today = new Date().toISOString().slice(0, 10);

  let entity;
  if (entityId) {
    say("entity", "Fetching the entity from Geo…");
    entity = await fetchEntity(entityId);
    if (!entity) throw new Error(`No Geo entity with id ${entityId}.`);
  } else {
    // Pasted text: no Geo entity, so the text IS the stored record — its
    // subject extracted first, because every search needs the name.
    say("entity", "Working out who the pasted text is about…");
    const subject = await subjectOf(text, env, today);
    if (!subject) throw new Error("Couldn't tell what the pasted text is about.");
    entity = {
      id: null, name: subject.name, description: text,
      spaceIds: [], spaces: [], typeIds: [], types: subject.kind ? [subject.kind] : [],
      values: [], relations: [],
    };
  }

  say("decompose", `Decomposing "${entity.name}" into checkable facts…`);
  // A pasted blob is all description, so it gets the whole fact budget.
  const facts = await decompose(entity, env, today, entityId ? MAX_DESCRIPTION_FACTS : 8);
  if (!facts.length) {
    return {
      entity, checked_at: today, facts: [],
      tally: { accurate: 0, outdated: 0, wrong: 0, unverifiable: 0, unchecked: 0 },
      note: "Nothing checkable: no world-facing relations and no substantive description.",
      timings: { total_ms: Date.now() - t0 },
    };
  }
  say("check", `Checking ${facts.length} facts…`);

  // A small pool: each fact is one search and one judge call, and Tavily's
  // rate limit is the binding constraint, not our patience.
  //
  // `checkFact` throws when it could not run — a dead search lane, a failed
  // judge. This lane has nowhere to retry, so it records the fact as
  // `unchecked` and carries on: one unreachable fact must not cost the other
  // eleven. The durable lane does the opposite and lets the throw reach
  // Hatchet, which retries it.
  const results = new Array(facts.length);
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: Math.min(4, facts.length) }, async () => {
    while (next < facts.length) {
      const i = next++;
      results[i] = await checkFact(entity, facts[i], env, today).catch((e) => ({
        ...facts[i],
        verdict: "unchecked",
        confidence: null,
        rationale: `Could not check: ${String(e?.message ?? e).slice(0, 140)}`,
        proposed_fix: null,
        sources: [],
      }));
      say("check", `${++done}/${facts.length}: ${results[i].property} → ${results[i].verdict}`);
    }
  }));

  const tally = { accurate: 0, outdated: 0, wrong: 0, unverifiable: 0, unchecked: 0 };
  for (const r of results) tally[r.verdict]++;

  // Same shape as the claims report: shown quotes are verbatim by
  // construction, and the counts say how they got there.
  const all = results.flatMap((r) => r.sources);
  const quote_integrity = {
    shown: all.filter((s) => s.quote).length,
    repaired: all.filter((s) => s.quote_repaired).length,
    dropped: all.filter((s) => s.quote_dropped).length,
  };

  const report = {
    entity, checked_at: today, facts: results, tally, quote_integrity,
    timings: { total_ms: Date.now() - t0 },
  };

  say("done", `Rewind ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  // Same best-effort graph lane as the claims pipeline. Pasted text has no
  // durable identity to hang a judgement on, so only Geo entities land.
  if (entity.id && (env?.NEO4J_PASSWORD ?? process.env.NEO4J_PASSWORD)) {
    await (await import("./graph.mjs")).writeRewind(report, env);
  }

  return report;
}
