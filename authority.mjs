// Whether a social account has standing to be cited as evidence about a claim.
//
// The problem this solves: a fact-check that quotes a 200-follower account in
// Manila on whether Ukraine should join NATO is not evidence, it is noise
// wearing evidence's clothes. Reach alone does not fix that — a large crypto
// influencer is still not a source on Ethereum internals — so standing is
// judged on three axes and posts are ranked, not merely filtered.
//
//   reach      how many people the account actually reaches
//   identity   is there a nameable person or organisation behind it
//   relevance  does this account have any connection to THIS claim's subject
//              or place — the axis that reach cannot substitute for
//
// The model classifies type and relevance because those need reading a bio;
// every threshold and the final decision stay here in plain code so they can be
// audited and tuned without re-reading a prompt.

import { geminiJson } from "./lib.mjs";
import { formatFollowers } from "./presentation.mjs";
import { acceptedSources } from "./ratings.mjs";

/** Armando's bar: at or above this, an account's opinion is treated as evidence. */
export const AUTHORITATIVE_FOLLOWERS = 100_000;

/** Below this, an account is an ordinary individual regardless of what it says. */
export const ORDINARY_FOLLOWERS = 5_000;

/** A Reddit post nobody upvoted is one person talking, not a community signal. */
export const MIN_REDDIT_SCORE = 25;

/** Below this a "subreddit" is a handful of accounts, not a community whose
 *  upvotes mean anything — r/CryptoSignalTalk has 41 members. */
export const MIN_SUBREDDIT_SUBSCRIBERS = 1_000;

/** Account kinds whose institutional standing does not depend on follower count. */
const INSTITUTIONAL = new Set(["official", "organization", "media"]);

/**
 * How far from the claim's own date a post can be and still be about it.
 *
 * Matches the window the X search already applies, so in practice this only
 * ever catches forum posts, which are searched over all time: a ballroom check
 * kept an r/politics megathread from 2018 because upvotes were the only thing
 * being measured.
 */
const DAYS_BEFORE = 60;
const DAYS_AFTER = 120;

/** Is the account itself what the claim is about? A company's own verified
 *  account announcing its own news is the primary source for it. */
function isSubjectOf(account, claimText) {
  const names = [account.name, account.handle].filter(Boolean);
  for (const raw of names) {
    // Handles run words together (@WhiteHouse), so compare on letters alone.
    const name = String(raw).replace(/[^a-z0-9]/gi, "");
    if (name.length < 4) continue;
    if (String(claimText).replace(/[^a-z0-9]/gi, "").toLowerCase().includes(name.toLowerCase())) return true;
  }
  return false;
}

/** Days between a post and the event, or null when either date is unknown. */
function daysFromEvent(account, storyDate) {
  const post = Date.parse(account.date ?? "");
  const event = Date.parse(storyDate ?? "");
  if (Number.isNaN(post) || Number.isNaN(event)) return null;
  return (post - event) / 86_400_000;
}

/** Account kinds that are never evidence, however large. */
const NEVER = new Set(["anonymous", "bot"]);

/**
 * Accounts per model call. The model spends thinking tokens from the same
 * allowance as its output, and a call that runs out mid-thought returns no text
 * at all — which looks exactly like a parse failure. Ten accounts sat right on
 * that edge and failed intermittently, so batches stay small and run in
 * parallel instead.
 */
const BATCH = 5;

const TYPES = new Set(["official", "organization", "media", "expert", "person", "anonymous", "bot"]);
const RELEVANCES = new Set(["domain", "location", "both", "none"]);

const RELEVANCE_WEIGHT = { both: 1, domain: 0.9, location: 0.6, none: 0 };

const clamp01 = (n) => Math.max(0, Math.min(1, n));

/** Reach on a log scale: the step from 1k to 10k followers matters more than
 *  the step from 1M to 10M. */
function reachScore(followers) {
  if (!followers || followers <= 0) return 0;
  return clamp01(Math.log10(followers) / 7); // 10M followers ≈ 1.0
}

/**
 * Reddit's equivalent of reach. Upvotes carry most of the weight — they are the
 * community's verdict on this particular post — with subreddit size behind
 * them, because 8,000 upvotes in a 10M-member subreddit is a different signal
 * from 8,000 in a niche one.
 */
function redditReach(account) {
  const up = account.score > 0 ? clamp01(Math.log10(account.score) / 5) : 0; // 100k upvotes ≈ 1.0
  const subs = account.subscribers > 0 ? clamp01(Math.log10(account.subscribers) / 7) : 0;
  return 0.65 * up + 0.35 * subs;
}

/** Signals that a nameable, established entity is behind the account. */
function identityScore(account) {
  let s = 0;
  if (account.type === "official") s += 0.45;
  else if (INSTITUTIONAL.has(account.type)) s += 0.35;
  else if (account.type === "expert") s += 0.3;
  else if (account.type === "person") s += 0.1;

  if (account.isVerified) s += 0.2; // legacy verified — notability, not a purchase
  else if (account.isBlueVerified) s += 0.05;

  if (account.bio) s += 0.1;
  if (account.isAutomated) s -= 0.25;

  const ageYears = account.createdAt ? (Date.now() - Date.parse(account.createdAt)) / 3.156e10 : 0;
  if (ageYears >= 3) s += 0.15;
  else if (ageYears >= 1) s += 0.07;

  return clamp01(s);
}

/**
 * Rank one assessed account and decide what happens to it.
 *
 * "drop"          not evidence and not worth a reader's attention
 * "notable"       real but not authoritative — kept as context, never counted
 *                 toward the verdict
 * "authoritative" counted as evidence alongside news and official documents
 */
export function rankAccount(account, claimText = "", storyDate = null) {
  const reach = account.kind === "reddit" ? redditReach(account) : reachScore(account.followers);
  const identity = identityScore(account);
  const relevance = RELEVANCE_WEIGHT[account.relevance] ?? 0;
  const age = daysFromEvent(account, storyDate);
  // Posted around the event, decaying over a year. Unknown dates score neutral
  // rather than badly — not knowing when something was posted is not evidence
  // against it.
  const recency = age == null ? 0.5 : Math.max(0, 1 - Math.abs(age) / 365);
  const score = Number((0.35 * reach + 0.2 * identity + 0.25 * relevance + 0.2 * recency).toFixed(4));

  // Two different bars, because the two badges mean different things.
  //
  // Blue is a subscription. It proves someone paid, which is why a 279-follower
  // account describing itself as a news outlet arrived holding one — it is not
  // evidence of being an institution, and cannot be what excuses an account
  // from the follower floor.
  //
  // For the promotion routes below it is enough, because it is never the only
  // test: those also require the claim to name the account, or the model to
  // place its expertise on this subject.
  const established = account.isVerified === true;
  const verified = established || account.isBlueVerified === true;

  const reasons = [];
  const known = RELEVANCES.has(account.relevance);
  const decide = () => {
    // Nothing posted years from the event is about the event, whatever its
    // standing. The X search is already windowed, so this is really about forum
    // posts, which are searched over all time.
    if (age != null && (age < -DAYS_BEFORE || age > DAYS_AFTER)) {
      const when = Math.abs(Math.round(age));
      reasons.push(`posted ${when} days ${age < 0 ? "before" : "after"} the event`);
      return "drop";
    }
    return null;
  };
  const decideStanding = () => {
    // A voice the space itself accepts — the person carries the "Source
    // accepted by the space" tag in Geo — outranks every standing heuristic
    // below: the registry is the space's own judgement of who to listen to,
    // and follower bars measure audiences, not that.
    const handle = account.handle ? String(account.handle).replace(/^@/, "").toLowerCase() : null;
    if (handle && acceptedSources()?.persons.has(handle)) {
      reasons.push("a source accepted by the space");
      return "authoritative";
    }
    // Reddit is judged on the strength of the community behind a post, never on
    // topical fit. Fit is the stance classifier's job and it does it better,
    // having read the post rather than its title — judging it twice here only
    // added a way to delete good evidence. A null score is the SERP fallback,
    // where we know nothing and so refuse nothing. Reddit never reaches
    // authoritative: Armando does not treat forum posts as evidence.
    if (account.kind === "reddit") {
      if (account.subscribers != null && account.subscribers < MIN_SUBREDDIT_SUBSCRIBERS) {
        reasons.push(`r/${account.subreddit} has only ${account.subscribers} members`);
        return "drop";
      }
      if (account.score != null && account.score < MIN_REDDIT_SCORE) {
        reasons.push(`thin community signal (${account.score} upvotes)`);
        return "drop";
      }
      reasons.push("forum post — context, not evidence");
      return "notable";
    }
    // No connection to the subject or the place. This is the Manila-on-Ukraine
    // case, and no amount of following repairs it.
    if (account.relevance === "none") {
      reasons.push("no connection to this claim's subject or place");
      return "drop";
    }
    // An unrecognised label means the model answered off-script. Keep the
    // account but never promote it: a classifier that drifted is not grounds
    // for either deleting a source or certifying one.
    if (!known) {
      reasons.push("standing could not be established");
      return "notable";
    }
    if (NEVER.has(account.type)) {
      reasons.push(account.type === "bot" ? "automated account" : "no identifiable person or organisation");
      return "drop";
    }
    // An ordinary individual with a small following is one person's opinion.
    // The institutional exemption requires proof, not a self-description: a
    // 279-follower account calling itself a news outlet in its own bio used to
    // walk straight through this, and anyone can write that.
    if (account.followers < ORDINARY_FOLLOWERS && !(INSTITUTIONAL.has(account.type) && established)) {
      reasons.push(`ordinary account (${account.followers ?? 0} followers)`);
      return "drop";
    }
    if (account.followers >= AUTHORITATIVE_FOLLOWERS) {
      reasons.push(`${formatFollowers(account.followers)}, relevant to this claim`);
      return "authoritative";
    }
    // ── Standing that a follower count cannot see ────────────────────────────
    // The reach bar above measures an audience. These three measure what the
    // account actually is, so they admit accounts the bar was always wrong
    // about — each requires verification, because every one of them reads a
    // type label the account wrote about itself.
    if (verified && (account.type === "organization" || account.type === "official")
      && isSubjectOf(account, claimText)) {
      // The claim is about this account. Its own announcement is the primary
      // source for it — and, for the same reason, not independent confirmation
      // of it, exactly as we treat the subject's own website.
      reasons.push("the subject's own verified account");
      return "authoritative";
    }
    if (verified && account.type === "expert" && (account.relevance === "domain" || account.relevance === "both")) {
      // A protocol's lead developer with 30K followers is the best source on
      // that protocol's internals that exists. Standing here is the expertise,
      // not the audience.
      reasons.push("verified expert on this subject");
      return "authoritative";
    }
    // A ministry with a small following is still the ministry, and its own
    // statement is the best evidence there is.
    if (account.type === "official" && verified) {
      reasons.push("official account, relevant to this claim");
      return "authoritative";
    }
    reasons.push(`below ${AUTHORITATIVE_FOLLOWERS / 1000}K followers — kept as context`);
    return "notable";
  };

  const tier = decide() ?? decideStanding();
  // A verified subject account is primary, and for the same reason not
  // independent — its announcement is the thing being checked, not a second
  // party confirming it.
  const primary = tier === "authoritative" && reasons[0] === "the subject's own verified account";
  return { tier, score, reasons, primary, relevance: account.relevance, type: account.type };
}

function accountLine(a, n) {
  if (a.kind === "reddit") {
    return `[${n}] r/${a.subreddit ?? "unknown"} — reddit post${a.score != null ? `, ${a.score} upvotes` : ""} — title: "${String(a.title ?? "").slice(0, 120)}"`;
  }
  return [
    `[${n}] @${a.handle ?? "unknown"}`,
    a.name ? `— ${a.name}` : "",
    `— ${a.followers ?? 0} followers`,
    a.location ? `— location: "${a.location}"` : "",
    a.bio ? `— bio: "${String(a.bio).slice(0, 200)}"` : "— bio: (none)",
  ].filter(Boolean).join(" ");
}

function prompt(claimText, accounts) {
  return `You are assessing whether social accounts have standing to be cited as
evidence about one specific claim.

CLAIM: "${claimText}"

ACCOUNTS:
${accounts.map((a, i) => accountLine(a, i + 1)).join("\n")}

For each account give:

type — what is behind the account:
  "official"     government body, regulator, court, central bank, official agency
  "organization" company, institution, NGO, foundation, protocol or project
  "media"        news outlet, publication, or a working journalist
  "expert"       named individual whose stated role or expertise covers this subject
  "person"       named individual with no stated expertise relevant to this claim
  "anonymous"    no identifiable person or organisation behind it
  "bot"          automated, aggregator or spam account
  For a reddit entry, judge the subreddit and use "organization" for an official
  or topic-authoritative subreddit and "person" otherwise.

relevance — the account's connection to THIS claim:
  "domain"   works in, covers professionally, or is directly involved with the subject
  "location" is in or from the country or region the claim concerns
  "both"     both of the above
  "none"     no connection to either the subject or the place

Judge individual accounts strictly. A general interest in a broad field is not
domain relevance for a person: an account posting market commentary is not
relevant to a claim about a protocol's internals, and living on a different
continent from the events in the claim is not location relevance.

Judge reddit entries by the community, not by that standard. A large subreddit
where this claim's subject is routinely discussed IS domain relevant, even
though it covers the whole field rather than this one topic — a broad community
is the normal home for a specific discussion, which is not true of a person.

Respond with ONLY this JSON:
{"accounts":[{"n":1,"type":"...","relevance":"...","why":"under 10 words"}]}`;
}

/**
 * Assess post accounts against one claim.
 *
 * Runs before extraction and stance, so a dropped post costs nothing further.
 * Accounts the model does not return are kept as "notable" rather than dropped:
 * a classifier failure must never silently delete evidence, and the reason it
 * failed travels with the account so the run log can say so.
 */
export async function assessAccounts(claim, accounts, env) {
  if (!accounts.length) return [];
  const claimText = claim.claim ?? claim;
  const storyDate = claim.story_date ?? null;

  const batches = [];
  for (let i = 0; i < accounts.length; i += BATCH) batches.push(accounts.slice(i, i + BATCH));

  const replies = await Promise.all(
    batches.map((batch) => geminiJson(prompt(claimText, batch), env, { maxOutputTokens: 8192 })),
  );

  // Posts already seen from the same account. A second post is the same voice
  // saying more, not a second voice agreeing — it stays, folded under the first
  // rather than counted again.
  const spoken = new Set();

  return batches.flatMap((batch, b) => {
    const reply = replies[b];
    const byIndex = new Map();
    for (const r of reply?.accounts ?? []) {
      if (Number.isInteger(r?.n)) byIndex.set(r.n, r);
    }

    return batch.map((account, i) => {
      const judged = byIndex.get(i + 1);
      // An account the model did not return is kept but never promoted: a
      // classifier that drifted is not grounds for deleting a source or for
      // certifying one.
      const ranked = judged
        ? rankAccount({
          ...account,
          type: TYPES.has(judged.type) ? judged.type : "unknown",
          relevance: judged.relevance,
        }, claimText, storyDate)
        : {
          tier: "notable",
          score: 0,
          reasons: [reply?.error ? `not assessed (${reply.error})` : "not assessed"],
          relevance: "unknown",
          type: "unknown",
        };
      if (judged?.why) ranked.reasons.push(String(judged.why));

      // Applied on every path, including the one above: a model failure must
      // not turn one account's three posts back into three voices.
      const who = account.handle ? String(account.handle).toLowerCase() : null;
      if (who && ranked.tier !== "drop") {
        if (spoken.has(who)) ranked.repeatOf = account.handle;
        else spoken.add(who);
      }
      return { ...account, authority: ranked };
    });
  });
}
