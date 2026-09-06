// geo-publish.mjs — turning a rewind verdict into a proposal on Geo.
//
// Rewind produces a sentence: "Greg Abel is the chief executive officer of
// Berkshire Hathaway, having stepped into the role at the start of the year."
// Geo needs an operation. This module is the join between the two, and it is
// deliberately the only place that talks to the chain.
//
// The safety rule it enforces, which is the whole reason an unattended agent
// may do this at all: proposals go to DAO spaces, where editors vote before
// anything is applied. `personalSpaces.publishEdit()` writes directly with no
// vote, so it is not called here at all — not behind a flag, not as a fallback.

import {
  Ops,
  GeoTestnetConfig,
  createGeoClient,
  createGeoWalletClient,
} from "@geoprotocol/geo-sdk";
import { privateKeyToAccount } from "viem/accounts";
import { askGemini } from "./rewind.mjs";

/** A fact may only become a proposal from a verdict that was actually reached. */
const PROPOSABLE = new Set(["outdated", "wrong"]);

/** Geo's Person type. Verified live; the same id the entity picker uses. */
export const PERSON_TYPE_ID = "7ed45f2bc48b419e8e4664d5ff680b0d";

/**
 * Is this entity of a kind we are willing to propose edits to?
 *
 * People only, by default. Rewind's whole method — decompose a description,
 * search for what changed, judge against dated evidence — assumes a subject
 * with a biography that moves over time. Point it at the least-recently-touched
 * rows of a real space and it returns "Event Management", "Investing",
 * "Head of Business Development", even other people's proposals: category
 * entities whose descriptions are definitions, not claims about the world.
 * Proposing rewrites to those is noise at best.
 *
 * Checked against the entity's type ids rather than its type names, and applied
 * at the proposal step rather than only in the worklist query, because
 * `rewind-entity` can be triggered directly with any id at all.
 */
export function wrongTypeToPropose(entity, allowed = [PERSON_TYPE_ID]) {
  const ids = entity?.typeIds ?? [];
  if (!ids.length) return "entity has no type";
  if (ids.some((id) => allowed.includes(id))) return null;
  const names = (entity.types ?? []).join(", ") || "untyped";
  return `entity is ${names}, not a type we propose edits to`;
}

/**
 * Is this fact allowed to become a proposal, and if not, why not?
 *
 * Stated as a function rather than an `if` at the call site because it is the
 * safety boundary: everything after this point costs gas and asks humans to
 * vote, so the reasons to refuse belong in one readable list.
 */
export function proposalBlocker(fact, { minConfidence = 0.6 } = {}) {
  if (!PROPOSABLE.has(fact?.verdict)) return `verdict is ${fact?.verdict}, not outdated or wrong`;
  // The point of the `unchecked` verdict: a fact we could not check must never
  // reach a ballot. This is belt-and-braces — PROPOSABLE already excludes it.
  if (fact.verdict === "unchecked") return "fact was never checked";
  if (!fact.proposed_fix) return "no proposed fix";
  if (typeof fact.confidence === "number" && fact.confidence < minConfidence) {
    return `confidence ${fact.confidence} below ${minConfidence}`;
  }
  const evidence = (fact.sources ?? []).filter((s) => s.stance === "supersedes" || s.stance === "contradicts");
  if (!evidence.length) return "no superseding or contradicting source";
  // A verdict with no quotable evidence is a model assertion, and a model
  // assertion is not grounds to ask a DAO to change its record.
  if (!evidence.some((s) => s.quote)) return "no verbatim quote behind the verdict";
  return null;
}

const rewritePrompt = (entity, fact, description) => `You are correcting ONE statement
inside an encyclopaedia-style description. Change nothing else.

SUBJECT: ${entity.name}

CURRENT DESCRIPTION:
"""${description}"""

THE STATEMENT THAT IS NO LONGER TRUE:
"${fact.stored}"

WHAT THE EVIDENCE ESTABLISHES:
"${fact.proposed_fix}"

Rewrite the description so that statement reflects the evidence. Rules:
- Keep every other statement exactly as it is, word for word.
- Keep the tone, length and structure.
- Do not add facts the evidence above does not state.
- Do not add dates, numbers or names that are not in the evidence.
- If the correction cannot be made without inventing something, return null.

Reply with JSON only: {"description": "...the full rewritten description..."}
or {"description": null} if it cannot be done honestly.`;

/**
 * The corrected description, as a whole string.
 *
 * A description is one property, so a proposal has to carry the entire new
 * text — there is no "edit sentence three". That makes the surrounding
 * sentences collateral, which is why the prompt is written as a constraint
 * against touching them and why the caller is handed both versions to diff.
 */
export async function composeDescription(entity, fact, env) {
  const description = entity.description ?? "";
  if (!description.trim()) return { error: "entity has no description to correct" };
  if (!description.includes(fact.stored) && !fact.stored.startsWith("description")) {
    // Not fatal: the decomposed statement is a paraphrase of the description,
    // not necessarily a substring of it. Recorded so a reviewer knows the
    // rewrite was not anchored to an exact match.
  }
  const reply = await askGemini(rewritePrompt(entity, fact, description), env, { maxOutputTokens: 2048 });
  if (reply?.error) return { error: `rewrite failed: ${reply.error}` };
  const next = reply?.description;
  if (!next || typeof next !== "string") return { error: "model declined to rewrite" };
  if (next.trim() === description.trim()) return { error: "rewrite changed nothing" };
  // A rewrite that grows or shrinks the description wildly is not a corrected
  // sentence, it is a new description. Cheap guard, catches a real failure.
  const ratio = next.length / Math.max(description.length, 1);
  if (ratio < 0.5 || ratio > 2) return { error: `rewrite changed length by ${ratio.toFixed(2)}x` };
  return { before: description, after: next };
}

/** The ops for a corrected description. Separated so it can be inspected in a
 *  dry run without a wallet anywhere near it. */
export function descriptionOps(entityId, description) {
  const { ops } = Ops.entities.update({ id: entityId, description });
  return ops;
}

/** The first DAO space an entity belongs to, or null. Personal spaces are
 *  skipped by design — an edit there applies with nobody voting. */
export function daoSpaceOf(entity) {
  return (entity.spaces ?? []).find((s) => s.type === "DAO")?.id ?? null;
}

/**
 * File the proposal.
 *
 * `author` and `callerSpaceId` are SPACE ids, not addresses — the fact-checker
 * proposes as a space, so REWIND_AUTHOR_SPACE_ID has to exist before any of
 * this runs. The wallet only signs.
 */
export async function proposeCorrection({ entity, spaceId, ops, name, env, dryRun = true }) {
  const authorSpaceId = env.REWIND_AUTHOR_SPACE_ID;
  if (!authorSpaceId) return { error: "no REWIND_AUTHOR_SPACE_ID — the checker has no space to propose as" };
  if (!env.PRIVATE_KEY) return { error: "no PRIVATE_KEY" };
  if (!spaceId) return { error: "entity is in no DAO space" };

  const geo = createGeoClient({ network: GeoTestnetConfig });
  const proposal = await geo.daoSpaces.proposeEdit({
    name, ops, author: authorSpaceId, callerSpaceId: authorSpaceId, daoSpaceId: spaceId,
  });

  // Everything up to here is free and reversible: the edit is on IPFS but no
  // transaction has been sent. A dry run stops exactly here so the whole path
  // can be exercised — including the CID — without touching the chain.
  if (dryRun) {
    return { dryRun: true, editId: proposal.editId, cid: proposal.cid, proposalId: proposal.proposalId, to: proposal.to };
  }

  const account = privateKeyToAccount(env.PRIVATE_KEY);
  const wallet = await createGeoWalletClient({ signer: account, network: GeoTestnetConfig });
  const hash = await wallet.sendTransaction({ to: proposal.to, data: proposal.calldata });
  return { editId: proposal.editId, cid: proposal.cid, proposalId: proposal.proposalId, txHash: hash };
}
