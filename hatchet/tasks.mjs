// The Rewind lane as durable tasks.
//
// Nothing here re-implements Rewind. `decompose` and `checkFact` are imported
// from rewind.mjs and called as they are — the whole point is that the
// judgement stays in one place and this file only decides when it runs, how
// often, and what happens when it fails.
//
// The division of labour with `runRewind`: that function is the in-process
// lane the web UI and CLI use, and it swallows a failed fact as `unchecked`
// because it has nowhere to retry. Here the failure is allowed to propagate,
// because Hatchet retrying the step is exactly what we came for.

import { decompose, checkFact } from "../rewind.mjs";
import { fetchEntity, staleEntities, randomEntities, memberDaoSpaces } from "../geo-claims.mjs";
import { composeDescription, descriptionOps, daoSpaceOf, proposalBlocker, proposeCorrection, wrongTypeToPropose, PERSON_TYPE_ID } from "../geo-publish.mjs";
import { hatchet, env } from "./client.mjs";

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Proposals are OFF unless REWIND_PROPOSE=send.
 *
 * Two gates rather than one because the failure modes differ: `off` skips the
 * work entirely, `dry` exercises composition and IPFS publication so the whole
 * path can be trusted before a transaction is ever signed. The default is the
 * safest of the three, and turning it up is a deliberate act.
 */
const PROPOSE_MODE = env.REWIND_PROPOSE ?? "off"; // off | dry | send

/**
 * One stored fact, checked — the unit of work and the unit of retry.
 *
 * Its own task workflow so the parent can spawn one per fact and Hatchet can
 * spread them across workers. Two rate limits because one fact spends two
 * Tavily searches and one Gemini judge; declaring them here is what makes the
 * budget hold across concurrent runs rather than within a single one.
 */
export const checkFactTask = hatchet.task({
  name: "check-fact",
  // Sized for a rate limit, not a flaky network. Gemini's 429 asks for ~14s and
  // a free key allows 5 requests a minute, so a fact can legitimately wait
  // minutes for a slot. Three quick retries just burn the budget and give up.
  retries: 5,
  // Hatchet waits `factor ^ attempt` seconds, so the factor sets the FIRST
  // interval, not just the growth. factor 2 gave 2s/4s/8s/16s/32s — every
  // retry landed inside the same exhausted quota minute and all five were
  // spent in under a minute. 4 gives 4s/16s/64s/120s/120s, which actually
  // outlives a rate-limit window.
  backoff: { factor: 4, maxSeconds: 120 },
  executionTimeout: "3m",
  rateLimits: [
    { staticKey: "tavily", units: 2 },
    { staticKey: "gemini", units: 1 },
  ],
  fn: async (input, ctx) => {
    const { entity, fact, checkedAt } = input;
    ctx?.logger?.info?.(`checking ${fact.property}`);
    // Deliberately unguarded: a throw here is the signal that the check could
    // not run, and Hatchet's retry is the response. Catching it would recreate
    // the bug this lane exists to avoid — a failure recorded as a verdict.
    return await checkFact(entity, fact, env, checkedAt ?? today());
  },
});

/**
 * One entity, start to finish. Also the on-demand entry point: the sweep
 * spawns it per entity, and a human can trigger it for a single entity from
 * the dashboard with the same input.
 */
export const rewindEntity = hatchet.workflow({
  name: "rewind-entity",
  description: "Check whether the facts Geo stores about one entity are still true.",
});

const resolveEntity = rewindEntity.task({
  name: "resolve-entity",
  retries: 3,
  fn: async (input) => {
    const entity = await fetchEntity(input.entityId);
    if (!entity) throw new Error(`no Geo entity with id ${input.entityId}`);
    return { entity };
  },
});

const decomposeTask = rewindEntity.task({
  name: "decompose",
  parents: [resolveEntity],
  // Everything downstream is built from this task's output, so it retries at
  // least as patiently as the checks do — a decompose lost to a rate limit
  // costs the whole entity, not one fact.
  retries: 5,
  // Hatchet waits `factor ^ attempt` seconds, so the factor sets the FIRST
  // interval, not just the growth. factor 2 gave 2s/4s/8s/16s/32s — every
  // retry landed inside the same exhausted quota minute and all five were
  // spent in under a minute. 4 gives 4s/16s/64s/120s/120s, which actually
  // outlives a rate-limit window.
  backoff: { factor: 4, maxSeconds: 120 },
  rateLimits: [{ staticKey: "gemini", units: 1 }],
  fn: async (input, ctx) => {
    const { entity } = await ctx.parentOutput(resolveEntity);
    const facts = await decompose(entity, env, input.checkedAt ?? today());
    return { facts };
  },
});

const checkFacts = rewindEntity.task({
  name: "check-facts",
  parents: [resolveEntity, decomposeTask],
  // The children carry the retries and the rate limits; this task only waits.
  executionTimeout: "30m",
  fn: async (input, ctx) => {
    const { entity } = await ctx.parentOutput(resolveEntity);
    const { facts } = await ctx.parentOutput(decomposeTask);
    const checkedAt = input.checkedAt ?? today();

    // Fan out: one child run per fact. Hatchet spreads them over available
    // workers and holds them against the shared rate limits, which is what
    // replaces the four-worker pool in runRewind.
    const settled = await Promise.allSettled(
      facts.map((fact) => checkFactTask.run({ entity, fact, checkedAt })),
    );

    // A child that exhausted its retries is genuinely unreachable, so it lands
    // as `unchecked` — the honest verdict — rather than failing the entity and
    // discarding the facts that did check.
    const results = settled.map((s, i) => (s.status === "fulfilled" ? s.value : {
      ...facts[i],
      verdict: "unchecked",
      confidence: null,
      rationale: `Could not check: ${String(s.reason?.message ?? s.reason).slice(0, 140)}`,
      proposed_fix: null,
      sources: [],
    }));
    return { facts: results };
  },
});

const aggregate = rewindEntity.task({
  name: "aggregate",
  parents: [resolveEntity, checkFacts],
  fn: async (input, ctx) => {
    const { entity } = await ctx.parentOutput(resolveEntity);
    const { facts } = await ctx.parentOutput(checkFacts);

    const tally = { accurate: 0, outdated: 0, wrong: 0, unverifiable: 0, unchecked: 0 };
    for (const f of facts) tally[f.verdict] = (tally[f.verdict] ?? 0) + 1;

    const all = facts.flatMap((f) => f.sources ?? []);
    const quote_integrity = {
      shown: all.filter((s) => s.quote).length,
      repaired: all.filter((s) => s.quote_repaired).length,
      dropped: all.filter((s) => s.quote_dropped).length,
    };

    // Everything a proposal would be built from, and nothing that could not be
    // checked — Phase 3 composes edits from `proposals` alone.
    const proposals = facts.filter(
      (f) => (f.verdict === "outdated" || f.verdict === "wrong") && f.proposed_fix,
    );

    return {
      entity: { id: entity.id, name: entity.name },
      checked_at: input.checkedAt ?? today(),
      facts,
      tally,
      quote_integrity,
      proposals,
    };
  },
});

/**
 * Compose and file proposals for the facts that came back stale.
 *
 * Gated three ways before anything is signed: the fact must carry a verdict we
 * actually reached with quoted evidence behind it (`proposalBlocker`), the
 * entity must live in a DAO space where editors vote, and REWIND_PROPOSE must
 * be turned up. Every refusal is recorded with its reason rather than dropped,
 * because "why did it not propose this" is the question a reviewer will ask.
 */
rewindEntity.task({
  name: "propose",
  parents: [resolveEntity, aggregate],
  retries: 2,
  rateLimits: [
    { staticKey: "gemini", units: 1 },
    { staticKey: "propose", units: 1 },
  ],
  executionTimeout: "5m",
  fn: async (input, ctx) => {
    const { entity } = await ctx.parentOutput(resolveEntity);
    const report = await ctx.parentOutput(aggregate);

    if (input.reviewOnly === true || PROPOSE_MODE === "off") {
      return { mode: "off", filed: [], skipped: report.proposals.map((f) => ({ property: f.property, why: input.reviewOnly ? "Workspace run: human review required" : "REWIND_PROPOSE is off" })) };
    }

    // Type gate, before any per-fact work. Deliberately here and not only in
    // the worklist query: a direct trigger of rewind-entity never passes
    // through pick-worklist, so a filter there alone would not be a rule.
    const allowedTypes = (env.PROPOSE_TYPE_IDS ?? PERSON_TYPE_ID).split(",").map((s) => s.trim()).filter(Boolean);
    const typeProblem = wrongTypeToPropose(entity, allowedTypes);
    if (typeProblem) {
      return { mode: PROPOSE_MODE, filed: [], skipped: report.proposals.map((f) => ({ property: f.property, why: typeProblem })) };
    }

    const spaceId = daoSpaceOf(entity);
    const filed = [];
    const skipped = [];

    for (const fact of report.proposals) {
      const blocker = proposalBlocker(fact) ?? (spaceId ? null : "entity is in no DAO space");
      if (blocker) { skipped.push({ property: fact.property, why: blocker }); continue; }

      // Only description facts for now. A relation change needs its new target
      // to already exist in Geo, which is a lookup and a create-if-missing
      // decision — deliberately a later phase, not a guess made under a cron.
      if (!String(fact.property).startsWith("description")) {
        skipped.push({ property: fact.property, why: "relation proposals are a later phase" });
        continue;
      }

      const rewrite = await composeDescription(entity, fact, env);
      if (rewrite.error) { skipped.push({ property: fact.property, why: rewrite.error }); continue; }

      const result = await proposeCorrection({
        entity,
        spaceId,
        ops: descriptionOps(entity.id, rewrite.after),
        name: `Rewind: ${entity.name} — ${fact.property}`,
        env,
        dryRun: PROPOSE_MODE !== "send",
      });
      if (result.error) { skipped.push({ property: fact.property, why: result.error }); continue; }

      ctx?.logger?.info?.(`${result.dryRun ? "composed (dry run)" : "filed"} proposal for ${fact.property}`);
      // Both descriptions travel with the proposal so a voter can diff what we
      // changed rather than take the rewrite on trust.
      filed.push({ property: fact.property, before: rewrite.before, after: rewrite.after, ...result });
    }

    return { mode: PROPOSE_MODE, spaceId, filed, skipped };
  },
});

/**
 * The nightly sweep: pick what is most overdue, then rewind each one.
 *
 * Budget-capped rather than exhaustive. One entity costs ~24 Tavily searches
 * and ~13 model calls, so "check everything daily" is a bill, not a plan — the
 * sweep takes the N stalest each night and rotates through the space over days.
 * That matches what the lane is for: records rot over months, not hours.
 */
export const rewindSweep = hatchet.workflow({
  name: "rewind-sweep",
  description: "Nightly: rewind the least-recently-updated entities in a curated space.",
  on: { cron: env.SWEEP_CRON ?? "0 3 * * *" },
});

const pickWorklist = rewindSweep.task({
  name: "pick-worklist",
  retries: 3,
  fn: async (input) => {
    // Where to sweep, most explicit first:
    //   1. whatever the trigger passed
    //   2. SWEEP_SPACE_ID — one id, or a comma-separated list
    //   3. every DAO space our author space is a member of
    //
    // (3) is the useful default. Membership is exactly the permission that lets
    // us file a proposal, so "everywhere we may propose" and "everywhere we
    // should look" are the same set — and it stays right when someone adds us
    // to a new space, without an env var needing to be remembered.
    const configured = (input?.spaceIds ?? env.SWEEP_SPACE_ID ?? "")
      .toString().split(",").map((s) => s.trim()).filter(Boolean);
    const spaceIds = configured.length
      ? configured
      : (await memberDaoSpaces(env.REWIND_AUTHOR_SPACE_ID)).map((s) => s.id);
    if (!spaceIds.length) {
      throw new Error("no spaces to sweep — set SWEEP_SPACE_ID, or REWIND_AUTHOR_SPACE_ID so its DAO memberships can be read");
    }
    const budget = Number(input?.budget ?? env.SWEEP_BUDGET ?? 20);
    // Persons by default, not "everything in the space". Unfiltered, a sample
    // returns category entities and other people's proposals — slots spent on
    // entities the type gate is going to refuse anyway.
    const typeId = input?.typeId ?? env.SWEEP_TYPE_ID ?? PERSON_TYPE_ID;

    // Random by default. Oldest-updated-first sounds like the way to find rot,
    // but the least-recently-touched rows of a real space are its abandoned
    // test records — the sweep kept drawing "Walaa04" and "Vii Dohtem" while
    // the space also held Tadashi Yanai and Travis Boersma. No age filter
    // either: a record edited last week can still assert something that stopped
    // being true, and the check is what decides that, not the timestamp.
    const mode = input?.mode ?? env.SWEEP_ORDER ?? "random";
    const rows = mode === "stale"
      // `staleEntities` reads one space at a time, so the stale lane sweeps the
      // first configured space only. The random lane is the one that spans them.
      ? await staleEntities({
        spaceId: spaceIds[0], typeId, first: budget,
        before: Number(env.SWEEP_MIN_AGE_DAYS ?? 0) > 0
          ? Math.floor(Date.now() / 1000) - Number(env.SWEEP_MIN_AGE_DAYS) * 86400
          : null,
      })
      : await randomEntities({ spaceIds, typeId, count: budget });

    return {
      spaceIds, spaceCount: spaceIds.length, budget, mode,
      entities: rows.map((e) => ({ id: e.id, name: e.name, updatedAt: e.updatedAt })),
    };
  },
});

rewindSweep.task({
  name: "sweep",
  parents: [pickWorklist],
  executionTimeout: "60m",
  fn: async (_input, ctx) => {
    const { entities } = await ctx.parentOutput(pickWorklist);
    ctx?.logger?.info?.(`sweeping ${entities.length} entities`);

    // Sequential on purpose. The children fan out internally per fact and every
    // model call is metered by the same shared rate limit, so running entities
    // concurrently would only deepen the queue — it would not finish sooner,
    // and it would make a failure harder to read.
    const runs = [];
    for (const e of entities) {
      const out = await rewindEntity.run({ entityId: e.id }).catch((err) => ({ error: String(err?.message ?? err).slice(0, 160) }));
      const report = out?.aggregate ?? out;
      runs.push({
        entity: e.name ?? e.id,
        error: out?.error ?? null,
        tally: report?.tally ?? null,
        proposed: report?.proposals?.length ?? 0,
      });
    }
    const totals = runs.reduce((a, r) => {
      for (const [k, v] of Object.entries(r.tally ?? {})) a[k] = (a[k] ?? 0) + v;
      return a;
    }, {});
    return { checked: runs.length, totals, runs };
  },
});
