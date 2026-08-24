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

const VERDICTS = ["accurate", "outdated", "wrong", "unverifiable"];
const STANCES = ["confirms", "contradicts", "supersedes", "context"];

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

async function decompose(entity, env, today, maxDescriptionFacts = MAX_DESCRIPTION_FACTS) {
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
    const reply = await geminiJson(decomposePrompt(entity, today), env);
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
  const reply = await geminiJson(`Today is ${today}. This text describes one main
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

async function checkFact(entity, fact, env, today) {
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

  const reply = await geminiJson(judgePrompt(entity, fact, sources, today), env, { maxOutputTokens: 2048 });
  if (reply?.error || !VERDICTS.includes(reply?.verdict)) {
    return {
      ...fact, verdict: "unverifiable", confidence: null,
      rationale: `Judge failed (${reply?.error ?? "bad verdict"}).`, proposed_fix: null,
      sources: sources.map((s) => ({ url: s.url, title: s.title, date: s.date ?? null, stance: "context", quote: null, outlet: rateOutlet(s.url) })),
    };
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
      spaceIds: [], types: subject.kind ? [subject.kind] : [],
      values: [], relations: [],
    };
  }

  say("decompose", `Decomposing "${entity.name}" into checkable facts…`);
  // A pasted blob is all description, so it gets the whole fact budget.
  const facts = await decompose(entity, env, today, entityId ? MAX_DESCRIPTION_FACTS : 8);
  if (!facts.length) {
    return {
      entity, checked_at: today, facts: [],
      tally: { accurate: 0, outdated: 0, wrong: 0, unverifiable: 0 },
      note: "Nothing checkable: no world-facing relations and no substantive description.",
      timings: { total_ms: Date.now() - t0 },
    };
  }
  say("check", `Checking ${facts.length} facts…`);

  // A small pool: each fact is one search and one judge call, and Tavily's
  // rate limit is the binding constraint, not our patience.
  const results = new Array(facts.length);
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: Math.min(4, facts.length) }, async () => {
    while (next < facts.length) {
      const i = next++;
      results[i] = await checkFact(entity, facts[i], env, today);
      say("check", `${++done}/${facts.length}: ${results[i].property} → ${results[i].verdict}`);
    }
  }));

  const tally = { accurate: 0, outdated: 0, wrong: 0, unverifiable: 0 };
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
