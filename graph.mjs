// graph.mjs — the Neo4j lane: every finished check lands in the track-record
// graph, and the seeder shares its speaker-identity rules from here.
//
// Writes go through an outbox (Rushab's design): the intended write is saved
// as a file in neo4j/outbox/ first, then everything pending is applied to the
// database oldest-first, and a file is deleted only once its transaction
// committed. A stopped container costs nothing — the files wait, and the next
// run replays them before its own. The pipeline never fails on this lane:
// no NEO4J_PASSWORD in the environment means the lane is quietly off
// (serverless deploys), and a down database means the outbox grows.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import neo4j from "neo4j-driver";
import { registrable } from "./ratings.mjs";
import { bucketRating } from "./pipeline.mjs";
import { countedEvidence, exclusionReason } from "./source-policy.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));

/** The outbox prefers to live in the repo, where files survive restarts. On a
 *  read-only filesystem (Vercel serverless) it falls back to the OS temp dir —
 *  ephemeral, but the outbox is a retry buffer, not a ledger, and without the
 *  fallback setting NEO4J_PASSWORD on Vercel would throw on every check. */
function outboxDir() {
  const preferred = path.join(DIR, "neo4j", "outbox");
  try {
    fs.mkdirSync(preferred, { recursive: true });
    return preferred;
  } catch {
    const tmp = path.join(os.tmpdir(), "factchecker-neo4j-outbox");
    fs.mkdirSync(tmp, { recursive: true });
    return tmp;
  }
}

const cfg = (env) => ({
  uri: env?.NEO4J_URI ?? process.env.NEO4J_URI ?? "bolt://localhost:7687",
  user: env?.NEO4J_USERNAME ?? process.env.NEO4J_USERNAME ?? "neo4j",
  password: env?.NEO4J_PASSWORD ?? process.env.NEO4J_PASSWORD,
});

export function graphDriver(env) {
  const { uri, user, password } = cfg(env);
  if (!password) return null;
  return neo4j.driver(uri, neo4j.auth.basic(user, password), { disableLosslessIntegers: true });
}

// ── Speaker identity ────────────────────────────────────────────────────────
//
// Claimant strings arrive dirty ("Donald J. Trump", "Viral image", "Bloggers").
// Everyone becomes a Speaker; `kind` keeps non-people out of person lists
// instead of pretending they don't exist — "viral posts" have thousands of
// rulings and that is track-record material too.

// The rulings corpus is multilingual — "Mensagem em redes sociais" (pt),
// "Sosyal medya" (tr) and "Redes sociales" (es) are among its biggest
// claimants, so the viral patterns have to speak those languages too.
const VIRAL = /\b(facebook|instagram|twitter|tiktok|snapchat|whatsapp|telegram|reddit|youtube|threads|fb)\b|\b(posts|memes?|images?|videos?|bloggers?|chain e-?mails?|viral|social media|internet users?|websites?|multiple sources|various)\b|redes socia(les|is)|sosyal medya|r[eé]seaux sociaux|soziale medien|sociale media|\b(mensagem|mensajes?|publicaci[oó]n(es)?|usu[aá]rios?|internaut[ae]s|correntes?|gebruikers?|nutzer(innen)?|netzwerke|an[oó]nim[oa]?s?|anonymous|users?|tweets?|someone)\b/i;
const ORG = /\b(party|committee|campaign|pac|caucus|association|coalition|institute|foundation|network|administration|department|agency|union|group|council|congress|senate|university|govt|government|ministry)\b/i;

export function claimantKind(name) {
  const t = String(name ?? "").trim();
  // "n/a" is a checker saying the claimant is nobody in particular — that is
  // an unknown, not a person and not a platform.
  if (/^(n\/?a|unknown|not applicable|none)$/i.test(t)) return "unknown";
  // A one-or-two-letter claimant is a platform ("X"), never a person's name.
  if (t.length <= 2 || VIRAL.test(t)) return "viral";
  if (ORG.test(t)) return "org";
  return "person";
}

const tokensOf = (name) =>
  String(name ?? "")
    .toLowerCase()
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/).filter(Boolean);

/** name:<slug> key from a raw claimant/speaker string, initials kept. */
export function speakerKey(name) {
  const t = tokensOf(name);
  return t.length ? `name:${t.join("-")}` : null;
}

/**
 * Middle-initial merge, collision-safe and key-stable. "Donald J. Trump"
 * folds into "Donald Trump" only when BOTH hold: plain "Donald Trump" exists
 * as a claimant in its own right, and no second variant collapses to the same
 * base (the two Bush presidents both shrink to "george-bush", so neither is
 * touched). Requiring the plain form keeps keys immutable across re-seeds —
 * without it, "George P. Bush" alone would take the base key today and lose
 * it the day "George W. Bush" enters the corpus. A missed merge is two nodes
 * to join later; a wrong or unstable merge poisons the record.
 * Returns Map<rawName, canonicalKey>.
 */
export function collapseInitialVariants(rawNames) {
  const full = new Map(); // raw -> full slug tokens
  for (const raw of rawNames) {
    const t = tokensOf(raw);
    if (t.length) full.set(raw, t);
  }
  const fullSlugs = new Set([...full.values()].map((t) => t.join("-")));
  const byBase = new Map(); // base slug -> Set<full slug> that shrank to it
  for (const t of full.values()) {
    const base = t.filter((x) => x.length > 1);
    if (base.length >= 2 && base.length < t.length) {
      const key = base.join("-");
      if (!byBase.has(key)) byBase.set(key, new Set());
      byBase.get(key).add(t.join("-"));
    }
  }
  const out = new Map();
  for (const [raw, t] of full) {
    const base = t.filter((x) => x.length > 1);
    const baseSlug = base.join("-");
    const shrank = base.length >= 2 && base.length < t.length;
    const safe = shrank && byBase.get(baseSlug).size === 1 && fullSlugs.has(baseSlug);
    out.set(raw, `name:${safe ? baseSlug : t.join("-")}`);
  }
  return out;
}

const domainOf = (site) => {
  const host = String(site ?? "").replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  return host.includes(".") ? registrable(host) : null;
};

/** The Claim node key: writes and reads must hash identically or a claim can
 *  never find its own history. */
export const claimKeyOf = (text) => crypto.createHash("sha256")
  .update(String(text ?? "").toLowerCase().replace(/\s+/g, " ").trim())
  .digest("hex");

// ── The outbox ──────────────────────────────────────────────────────────────

function outboxWrite(id, steps) {
  const file = path.join(outboxDir(), `${Date.now()}-${id}.json`);
  fs.writeFileSync(file, JSON.stringify({ id, steps }));
  return file;
}

/**
 * Apply every pending outbox file, oldest first, one transaction per file.
 * Stops at the first failure — if the database is down for the first file it
 * is down for the rest, and order is part of the contract.
 */
export async function flushOutbox(env) {
  const dir = outboxDir();
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort(); } catch { /* no outbox yet */ }
  if (!files.length) return { applied: 0, pending: 0 };
  const driver = graphDriver(env);
  if (!driver) return { applied: 0, pending: files.length };
  let applied = 0;
  const session = driver.session();
  try {
    for (const f of files) {
      // turbopackIgnore: outbox files are runtime retry artifacts — tracing
      // them statically would drag the whole project into the server bundle.
      const file = path.join(/*turbopackIgnore: true*/ dir, f);
      const { steps } = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8"));
      await session.executeWrite(async (tx) => {
        for (const s of steps) await tx.run(s.cypher, s.params);
      });
      fs.unlinkSync(/*turbopackIgnore: true*/ file);
      applied++;
    }
  } catch (e) {
    console.warn(`graph: outbox stalled after ${applied}/${files.length}: ${String(e.message ?? e).slice(0, 140)}`);
  } finally {
    await session.close();
    await driver.close();
  }
  return { applied, pending: files.length - applied };
}

// ── The report writer ───────────────────────────────────────────────────────

/** Build the write steps for one finished report — pure, no I/O, testable. */
export function reportSteps(report, checkId, date) {
  const claimKey = claimKeyOf(report.claim);

  const steps = [{
    cypher: `
      MERGE (c:Claim {key: $claimKey})
        ON CREATE SET c.origin = 'check'
      SET c.text = $claimText, c.sourceId = $sourceId
      MERGE (k:Check {id: $checkId})
      SET k += $props
      MERGE (k)-[:ABOUT]->(c)`,
    params: {
      claimKey, claimText: report.claim, sourceId: report.claim_id ?? null, checkId,
      props: {
        date,
        verdict: report.evidence_verdict,
        engineVerdict: report.engine?.verdict ?? null,
        engineModel: report.engine?.model ?? null,
        confidence: report.engine?.confidence ?? null,
        disagreement: !!report.disagreement,
        stanceModel: report.stance_model ?? null,
        storyDate: report.story_date ?? null,
        totalMs: report.timings?.total_ms ?? null,
        balanceLeft: report.balance?.left ?? null,
        balanceRight: report.balance?.right ?? null,
        balanceCenter: report.balance?.center ?? null,
        balanceUnrated: report.balance?.unrated ?? null,
        origin: "check",
        // Run diagnostics stay on the Check node, as agreed — JSON because
        // Neo4j properties hold primitives, not nested maps.
        diagnostics: JSON.stringify({
          report_id: report.report_id ?? null,
          checked_at: report.checked_at ?? date,
          provider_mode: report.provider_mode ?? null,
          provider_assessments: report.provider_assessments ?? [],
          fact_check_statuses: report.fact_check_statuses ?? [],
          // Preserve all comparisons, including community/monitoring records
          // and related statements, without asserting they rule on this claim.
          fact_checks: report.fact_checks ?? [],
          triage: report.triage ?? null,
          review_reasons: report.review_reasons ?? [],
          one_sided: report.one_sided ?? null,
          unread: report.unread?.length ?? 0,
          dropped_posts: report.dropped_posts?.length ?? 0,
          retrieval: report.retrieval ?? null,
          source_policy: report.source_policy ?? null,
        }),
      },
    },
  }];

  if (report.speaker?.name) {
    steps.push({
      cypher: `
        MERGE (s:Speaker {key: $key})
          ON CREATE SET s.name = $name, s.kind = $kind, s.origin = 'check'
        WITH s
        MATCH (c:Claim {key: $claimKey})
        MERGE (c)-[:ATTRIBUTED_TO]->(s)`,
      params: {
        key: speakerKey(report.speaker.name), name: report.speaker.name,
        kind: claimantKind(report.speaker.name), claimKey,
      },
    });
  }

  const stanceRows = ["supporting", "opposing", "context", "irrelevant", "stance_failed"]
    .flatMap((g) => (report[g] ?? []).map((s) => ({
      id: `${checkId}:${s.url}`,
      url: s.url,
      title: s.title ?? null,
      stance: s.stance,
      via: s.via ?? null,
      confidence: s.confidence ?? null,
      counted: countedEvidence(s),
      approved: s.outlet?.accepted === true,
      exclusionReason: exclusionReason(s),
      domain: s.outlet?.domain ?? null,
    })));
  if (stanceRows.length) {
    steps.push({
      cypher: `
        MATCH (k:Check {id: $checkId})
        UNWIND $rows AS row
        MERGE (st:Stance {id: row.id})
        SET st.stance = row.stance, st.url = row.url, st.via = row.via,
            st.confidence = row.confidence, st.counted = row.counted,
            st.approved = row.approved, st.exclusionReason = row.exclusionReason
        MERGE (k)-[:HAS]->(st)
        MERGE (a:Article {url: row.url})
          ON CREATE SET a.origin = 'check'
        SET a.title = coalesce(row.title, a.title)
        MERGE (st)-[:FROM]->(a)
        FOREACH (d IN CASE WHEN row.domain IS NULL THEN [] ELSE [row.domain] END |
          MERGE (o:Outlet {domain: d})
          MERGE (a)-[:PUBLISHED_BY]->(o))`,
      params: { checkId, rows: stanceRows },
    });
  }

  // Only a published ruling on the same statement gets an ABOUT edge. Nearby
  // statements and non-editorial comparisons remain in the check diagnostics.
  const rulingRows = (report.fact_checks ?? [])
    .filter((r) => r.url && r.match !== "related" && (!r.reviewKind || r.reviewKind === "published"))
    .map((r) => ({
      url: r.url, claim: r.claim ?? null, rating: r.rating ?? null,
      bucket: bucketRating(r.rating), publisher: r.publisher ?? null,
      reviewDate: r.reviewDate ?? null, domain: domainOf(r.publisherSite ?? r.url),
      foundVia: r.foundVia ?? [],
    }));
  if (rulingRows.length) {
    steps.push({
      cypher: `
        MATCH (c:Claim {key: $claimKey})
        UNWIND $rows AS row
        MERGE (r:Ruling {url: row.url})
          ON CREATE SET r.origin = 'check'
        SET r.claim = coalesce(r.claim, row.claim), r.rating = coalesce(row.rating, r.rating),
            r.bucket = coalesce(row.bucket, r.bucket),
            r.publisher = coalesce(row.publisher, r.publisher),
            r.reviewDate = coalesce(row.reviewDate, r.reviewDate),
            r.foundVia = row.foundVia
        MERGE (r)-[:ABOUT]->(c)
        FOREACH (d IN CASE WHEN row.domain IS NULL THEN [] ELSE [row.domain] END |
          MERGE (o:Outlet {domain: d})
          MERGE (r)-[:PUBLISHED_BY]->(o))`,
      params: { claimKey, rows: rulingRows },
    });
  }

  return steps;
}

/** A rewind run: the Entity joins the graph by its Geo id, the judgement is a
 *  Rewind node carrying the tally, with per-fact detail as JSON for now — the
 *  fact rows become their own nodes when Armando's schema review settles. */
export function rewindSteps(report, rewindId, date) {
  return [{
    cypher: `
      MERGE (e:Entity {key: $entityId})
        ON CREATE SET e.origin = 'geo'
      SET e.name = $name, e.geoId = $entityId
      MERGE (w:Rewind {id: $rewindId})
      SET w += $props
      MERGE (w)-[:ABOUT]->(e)`,
    params: {
      entityId: report.entity.id, name: report.entity.name, rewindId,
      props: {
        date,
        accurate: report.tally.accurate, outdated: report.tally.outdated,
        wrong: report.tally.wrong, unverifiable: report.tally.unverifiable,
        totalMs: report.timings?.total_ms ?? null,
        origin: "check",
        facts: JSON.stringify(report.facts.map((f) => ({
          property: f.property, stored: f.stored, verdict: f.verdict, proposed_fix: f.proposed_fix,
        }))),
      },
    },
  }];
}

/**
 * Queue this report for the graph and flush everything pending. Never throws:
 * the check's answer must not depend on a side database being up.
 */
export async function writeRewind(report, env) {
  if (!cfg(env).password) return { skipped: "no NEO4J_PASSWORD" };
  try {
    const rewindId = crypto.randomUUID();
    outboxWrite(rewindId, rewindSteps(report, rewindId, new Date().toISOString()));
    return await flushOutbox(env);
  } catch (e) {
    console.warn(`graph: rewind write failed: ${String(e.message ?? e).slice(0, 140)}`);
    return { error: String(e.message ?? e).slice(0, 140) };
  }
}

/** See writeRewind — same contract, for the claims pipeline. */
export async function writeReport(report, env) {
  if (!cfg(env).password) return { skipped: "no NEO4J_PASSWORD" };
  try {
    const checkId = report.report_id ?? crypto.randomUUID();
    outboxWrite(checkId, reportSteps(report, checkId, new Date().toISOString()));
    return await flushOutbox(env);
  } catch (e) {
    console.warn(`graph: write failed: ${String(e.message ?? e).slice(0, 140)}`);
    return { error: String(e.message ?? e).slice(0, 140) };
  }
}

// ── The read side ───────────────────────────────────────────────────────────
//
// What the UI shows back out of the graph: has this exact claim been through
// the checker before, what does the graph hold on this speaker (our own
// verdicts plus the seeded professional rulings), and how an entity's rewinds
// have gone over time.

/** Keys a speaker might be filed under: the full slug, plus the base slug the
 *  seeder's middle-initial merge may have folded it into ("donald-j-trump"
 *  also looks at "donald-trump"). The Alias lane covers raw spellings. */
function speakerKeyCandidates(name) {
  const key = speakerKey(name);
  if (!key) return [];
  const t = tokensOf(name);
  const base = t.filter((x) => x.length > 1);
  return base.length >= 2 && base.length < t.length ? [key, `name:${base.join("-")}`] : [key];
}

/** Every Speaker node a name could refer to — by key variant or seeded alias.
 *  A union, because a missed merge leaves the record split across nodes and
 *  the display should still add it back up. */
const SPEAKER_MATCH = `
  CALL {
    MATCH (s:Speaker) WHERE s.key IN $keys RETURN s
    UNION
    MATCH (:Alias {name: $name})-[:OF]->(s:Speaker) RETURN s
  }
  WITH DISTINCT s`;

const tallied = (result, key) => Object.fromEntries(
  result.records.map((r) => [r.get(key) ?? "other", r.get("n")]),
);

/**
 * One round trip per section, nothing thrown at the caller: a down database
 * reads as `connected: false` and the UI simply has no history to show.
 * `withStats: false` lets the API route serve label counts from its cache
 * instead of re-counting on every call.
 */
export async function readTrackRecord({ claimText, speakerName, entityId, withStats = true }, env) {
  const driver = graphDriver(env);
  if (!driver) return { connected: false };
  const session = driver.session({ defaultAccessMode: neo4j.session.READ });
  try {
    const out = { connected: true };

    if (withStats) {
      // Per-label counts answer from the count store — no scan at any size.
      const r = await session.run(`
        MATCH (n:Ruling) RETURN 'rulings' AS k, count(n) AS n
        UNION ALL MATCH (n:Check) RETURN 'checks' AS k, count(n) AS n
        UNION ALL MATCH (n:Rewind) RETURN 'rewinds' AS k, count(n) AS n
        UNION ALL MATCH (n:Claim) RETURN 'claims' AS k, count(n) AS n
        UNION ALL MATCH (n:Speaker) RETURN 'speakers' AS k, count(n) AS n
        UNION ALL MATCH (n:Outlet) RETURN 'outlets' AS k, count(n) AS n`);
      // A union branch counting a label no node has ever carried returns no
      // row at all (planner quirk), so every key gets a zero to fall back on.
      out.stats = {
        rulings: 0, checks: 0, rewinds: 0, claims: 0, speakers: 0, outlets: 0,
        ...Object.fromEntries(r.records.map((rec) => [rec.get("k"), rec.get("n")])),
      };
    }

    if (claimText) {
      const r = await session.run(`
        MATCH (:Claim {key: $key})<-[:ABOUT]-(k:Check)
        RETURN k.verdict AS verdict, k.date AS date
        ORDER BY k.date DESC LIMIT 12`,
        { key: claimKeyOf(claimText) });
      out.claim = {
        checks: r.records.map((rec) => ({ verdict: rec.get("verdict"), date: rec.get("date") })),
      };
    }

    if (speakerName) {
      const params = { keys: speakerKeyCandidates(speakerName), name: String(speakerName).trim() };
      const ours = await session.run(`${SPEAKER_MATCH}
        MATCH (s)<-[:ATTRIBUTED_TO]-(:Claim)<-[:ABOUT]-(k:Check)
        WITH DISTINCT k
        RETURN coalesce(k.verdict, 'unverifiable') AS verdict, count(*) AS n`, params);
      const rulings = await session.run(`${SPEAKER_MATCH}
        MATCH (s)<-[:CLAIM_BY]-(r:Ruling)
        WITH DISTINCT r
        RETURN coalesce(r.bucket, 'other') AS bucket, count(*) AS n`, params);
      out.speaker = {
        name: params.name,
        ourVerdicts: tallied(ours, "verdict"),
        rulings: tallied(rulings, "bucket"),
      };
    }

    if (entityId) {
      const r = await session.run(`
        MATCH (:Entity {key: $entityId})<-[:ABOUT]-(w:Rewind)
        RETURN w.date AS date, w.accurate AS accurate, w.outdated AS outdated,
               w.wrong AS wrong, w.unverifiable AS unverifiable
        ORDER BY w.date DESC LIMIT 12`, { entityId });
      out.entity = {
        rewinds: r.records.map((rec) => ({
          date: rec.get("date"),
          accurate: rec.get("accurate") ?? 0, outdated: rec.get("outdated") ?? 0,
          wrong: rec.get("wrong") ?? 0, unverifiable: rec.get("unverifiable") ?? 0,
        })),
      };
    }

    return out;
  } catch (e) {
    console.warn(`graph: read failed: ${String(e.message ?? e).slice(0, 140)}`);
    return { connected: false };
  } finally {
    await session.close();
    await driver.close();
  }
}
