// What we know about the outlet behind a source.
//
// Two things a reader needs and they have very different availability:
//
//   reliability — is this outlet careful? Available for EVERY source, because
//                 where no rater has reviewed it we can still observe how the
//                 site behaves: whether it is blocklisted, how much of the web
//                 links to it, whether it publishes a corrections policy.
//   bias        — which way does it lean? Available for ~40%. It cannot be
//                 observed from a site's structure the way carefulness can,
//                 so outside the rated set it is estimated, and always says so.
//
// Every value carries the source it came from. Armando is building a merged
// rater of his own; when it lands it becomes another provenance key rather
// than a rewrite, and a reader can be told "MBFC says left-center" instead of
// an average nobody can trace.

import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { host, modality } from "./presentation.mjs";
import { readJson } from "./integrations/storage.mjs";
import { publisherCredentials } from "./integrations/datasets.mjs";

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "data");

// ── vendored tables, revalidated after replacement ─────────────────────────

let _tiers, _authority, _authoritySignature;

function ratings() {
  return readJson(path.join(DATA, "ratings.json"))?.outlets ?? {};
}

function tiers() {
  const raw = readJson(path.join(DATA, "tiers.json"), {});
  if (_tiers?.raw !== raw) {
    _tiers = { raw, 1: new Set(raw.tier1), 2: new Set(raw.tier2) };
  }
  return _tiers;
}

/**
 * Rank-ordered domain list: a domain's authority rank is its line number.
 * Held as a Map because a linear scan of a million entries per source, times
 * ~25 sources per check, is the kind of thing that looks fine until it isn't.
 */
function authority() {
  const file = path.join(DATA, "authority.txt.gz");
  const stat = fs.statSync(file);
  const signature = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  if (!_authority || signature !== _authoritySignature) {
    const text = zlib.gunzipSync(fs.readFileSync(file)).toString();
    _authority = new Map();
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) if (lines[i]) _authority.set(lines[i], i + 1);
    _authoritySignature = signature;
  }
  return _authority;
}

// ── domain handling ─────────────────────────────────────────────────────────

/** Registrable-ish domain: "ir.amd.com" → "amd.com", so a subdomain inherits
 *  its parent's rating rather than silently going unrated. */
export function registrable(hostname) {
  const parts = String(hostname ?? "").split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  // Two-part public suffixes we actually meet (co.uk, com.au, co.in…).
  const twoPart = /^(co|com|net|org|gov|ac|edu)\.[a-z]{2}$/.test(parts.slice(-2).join("."));
  return parts.slice(twoPart ? -3 : -2).join(".");
}

/** Outlets that moved domain after the rating tables listed them, resolved to
 *  the domain the tables know. Renames of the same outlet only — never a
 *  sister publication or a different edition. */
const RENAMED = {
  "jacobin.com": "jacobinmag.com",
  "abcnews.com": "abcnews.go.com",
};

const lookup = (table, hostname) => {
  const h = RENAMED[hostname] ?? hostname;
  return table.get?.(h) ?? table.get?.(registrable(h)) ??
    table[h] ?? table[registrable(h)];
};

/**
 * Ad Fontes ratings, as a runtime overlay rather than a build-time source.
 *
 * Deliberately separate from the committed table: this data is All Rights
 * Reserved with no licence to redistribute, so it lives in a gitignored file
 * (scripts/refresh-adfontes.mjs) that a fresh clone simply won't have —
 * prototype-only until their Data Platform is licensed. Every other rater
 * ships in ratings.json; this one must not.
 */
function adfontes() {
  return readJson(path.join(DATA, "adfontes.json"))?.outlets ?? null;
}

/** Ad Fontes' reliability wording → the coarse class the dispute flag compares.
 *  Order matters: "Generally Reliable/Analysis OR Other Issues" must read as
 *  Medium, not match "Reliable" first. */
const AF_CLASS = (label) => {
  const t = String(label ?? "");
  if (/unreliable|problematic|misleading|inaccurate|fabricated/i.test(t)) return "Low";
  if (/other issues|opinion|mixed/i.test(t)) return "Medium";
  if (/reliable|fact/i.test(t)) return "High";
  return null;
};

// ── reliability ─────────────────────────────────────────────────────────────

/** A rated outlet's factual-reporting score is the reliability score. */
const RATED = "rated";
/** No rater covers it, so the score comes from what the site itself shows. */
const COMPUTED = "computed";

export function reliabilityLabel(score) {
  if (score == null) return null;
  return score >= 70 ? "High" : score >= 45 ? "Medium" : "Low";
}

/**
 * Reliability where no rater has an opinion.
 *
 * Built from signals that exist for any domain, weighted the way the
 * commercial raters describe their own criteria — corrections, transparency,
 * independence — plus how much of the web links to the outlet. Starts from a
 * deliberately unopinionated 55: an outlet nobody has reviewed is not thereby
 * suspect, and this must never read as an accusation.
 */
function computeReliability({ rank, blocklisted, ifcnVerified, efcsnVerified, tier, signals, official, platform }) {
  if (blocklisted) return { score: 15, why: ["listed as an unreliable source"] };

  // A government or court site publishing about its own procedures is a primary
  // source, and nothing else here measures that.
  if (official) return { score: 90, why: ["official government or court source"] };

  let score = 55;
  const why = [];

  if (ifcnVerified || efcsnVerified) { score += 20; why.push("verified fact-checking organisation"); }

  if (tier === 1) { score += 20; why.push("tier 1 outlet"); }
  else if (tier === 2) { score += 10; why.push("tier 2 outlet"); }

  // Reddit, X and Wikipedia sit in the global top 100, which says everything
  // about the platform and nothing about the person who posted. Borrowing that
  // rank would print "High reliability" on an anonymous forum thread.
  if (platform) {
    return {
      score: 50,
      why: ["reliability depends on the individual post, not the platform"],
    };
  }

  if (rank != null) {
    // Log-scaled: the gap between rank 500 and 5,000 says far more than the
    // gap between 500,000 and 900,000.
    const r = Math.log10(rank);            // 1 → 6 across the million
    score += Math.round((6 - r) * 4);      // ~+20 at the top, ~0 at the tail
    if (rank <= 5_000) why.push(`widely cited (authority rank ${rank.toLocaleString()})`);
    else if (rank > 200_000) why.push(`little of the web links to it (rank ${rank.toLocaleString()})`);
  } else {
    score -= 8;
    why.push("outside the top million domains");
  }

  if (signals) {
    if (signals.correctionsPolicy) { score += 8; why.push("publishes a corrections policy"); }
    if (signals.ownershipFundingInfo) { score += 6; why.push("discloses ownership"); }
    if (signals.ethicsPolicy) { score += 4; why.push("publishes an ethics policy"); }
    const declared = ["correctionsPolicy", "ownershipFundingInfo", "ethicsPolicy"].filter((k) => signals[k]);
    if (signals.checked && declared.length === 0) {
      score -= 6;
      why.push("no corrections policy or ownership disclosure found");
    }
  }

  return { score: Math.max(0, Math.min(100, score)), why };
}

// ── the public call ─────────────────────────────────────────────────────────

/**
 * Everything known about the outlet behind a URL.
 *
 * @param url        the source URL
 * @param signals    optional output of trust-signals.mjs for this domain
 * @param estimated  optional { bias, why } from the grounded estimator, used
 *                   only when no rater covers the outlet
 */
/**
 * The space's own source registry: every entity tagged "Source accepted by the
 * space" in Geo (all spaces, one Root tag), harvested by
 * scripts/refresh-accepted-sources.mjs. This is Armando's alignment list — the
 * sources the fact-checker is allowed to judge with. Null when the file is
 * missing, and every consumer must then behave as if alignment is off.
 */
let _accepted, _acceptedRaw;
export function acceptedSources() {
  const raw = readJson(path.join(DATA, "accepted-sources.json"));
  if (_accepted === undefined || _acceptedRaw !== raw) {
    try {
      if (!raw) throw new Error("Missing registry");
      const persons = new Map();
      for (const s of raw.sources ?? []) {
        const handle = s.kind === "person" && s.x ? s.x.split("/").pop()?.replace(/^@/, "").toLowerCase() : null;
        if (handle) persons.set(handle, s.name);
      }
      _accepted = { domains: new Set(raw.domains ?? []), persons };
    } catch {
      _accepted = null;
    }
    _acceptedRaw = raw;
  }
  return _accepted;
}

export function rateOutlet(url, { signals, estimated } = {}) {
  const hostname = host(url);
  if (!hostname) return null;

  const credentials = publisherCredentials(hostname);
  const rated = { ...(lookup(ratings(), hostname) ?? {}),
    ifcnVerified: credentials.some((c) => c.provider === "ifcn" && c.verified),
    efcsnVerified: credentials.some((c) => c.provider === "efcsn" && c.verified) };
  const kind = modality(url);
  const t = tiers();
  const tier = t[1].has(hostname) || t[1].has(registrable(hostname)) ? 1
    : t[2].has(hostname) || t[2].has(registrable(hostname)) ? 2 : 3;
  const rank = authority().get(hostname) ?? authority().get(registrable(hostname)) ?? null;

  // Reliability: a rater's factual-reporting score when we have one, otherwise
  // what the site itself demonstrates.
  const reliability = rated.factual != null
    ? { score: rated.factual, basis: RATED, from: rated.factualFrom ?? "mbfc", why: [] }
    : {
      ...computeReliability({
        rank, blocklisted: rated.blocklisted, ifcnVerified: rated.ifcnVerified, efcsnVerified: rated.efcsnVerified, tier, signals,
        official: kind === "official",
        platform: kind === "x-post" || kind === "forum" || /^(en\.)?wikipedia\.org$/.test(hostname),
      }),
      basis: COMPUTED, from: null,
    };
  reliability.label = reliabilityLabel(reliability.score);

  // Bias: never computed from structure, because it isn't visible in structure.
  // Rated where a rater covers it; otherwise an explicitly-marked estimate, or
  // nothing at all.
  const bias = rated.bias
    ? { label: rated.bias, basis: RATED, from: rated.biasFrom ?? "mbfc" }
    : estimated?.bias
      ? { label: estimated.bias, basis: "estimated", from: estimated.from ?? "grounded-llm", why: estimated.why }
      : { label: null, basis: "unknown", from: null };

  // Every rater's opinion, side by side — never averaged into a number nobody
  // can trace. The pipeline's working score stays MBFC's for now (flipping it
  // to a median is a deliberate later step, after real runs are watched); what
  // changes today is that no rater's view is hidden behind another's.
  const af = adfontes() ? lookup(adfontes(), hostname) : null;

  const raters = [];
  if (rated.factual != null) {
    raters.push({ key: rated.factualFrom ?? "mbfc", kind: "reliability", value: rated.factual, label: reliabilityLabel(rated.factual), cls: reliabilityLabel(rated.factual) });
  }
  if (rated.bias) raters.push({ key: rated.biasFrom ?? "mbfc", kind: "bias", label: rated.bias });
  if (rated.allsides) raters.push({ key: "allsides", kind: "bias", label: rated.allsides.bias, split: rated.allsides.split });
  if (af) {
    raters.push({
      key: "adfontes", kind: "reliability", label: af.reliabilityLabel, raw: af.reliability,
      bias: af.bias, biasLabel: af.biasLabel, cls: AF_CLASS(af.reliabilityLabel),
    });
  }
  if (rated.rsp) {
    const cls = rated.rsp.status === "generally-reliable" ? "High"
      : rated.rsp.status === "no-consensus" ? "Medium" : "Low";
    raters.push({ key: "wikipedia_rsp", kind: "reliability", label: rated.rsp.status, split: rated.rsp.split, cls });
  }
  // Verity (LLM-origin) and SCOPE (self-generated) are deliberately absent:
  // Armando's rule is that only published professional raters appear — an
  // estimate we generated ourselves is not a rating, however labelled.

  // Raters disagreeing is information, not noise to average away: one says
  // High while another says Low, and a reader deserves to see the dispute.
  const classes = new Set();
  for (const r of raters) if (r.kind === "reliability" && r.cls) classes.add(r.cls);
  const ratersDisagree = classes.has("High") && classes.has("Low");

  return {
    domain: hostname,
    reliability,
    bias,
    raters,
    ratersDisagree,
    // How many people actually go there, and how differently the two parties
    // trust it (Pew, 30 US outlets). Deliberately its own field and deliberately
    // not part of either score above: reach is not carefulness. The New York
    // Times rates high on reliability and low on reach, and a reader is better
    // served seeing both than seeing them averaged into one number that means
    // neither.
    audience: rated.audience ?? null,
    /** AllSides bias rating, joined by verified name→domain routes. CC BY-NC:
     *  fine while this runs privately; a production release needs their
     *  commercial consent (see emails-for-production). */
    allsides: rated.allsides ?? null,
    /** Ad Fontes ratings from the gitignored prototype overlay — native
     *  scales (bias ±42, reliability 0-64). Absent on any machine without
     *  the file, and never part of the committed table. */
    adfontes: af ?? null,
    /** Whether Geo's own registry accepts this outlet as a source — the
     *  alignment flag (null = registry file absent, alignment off). Acceptance
     *  overrides our reliability tables for counting: the space's decision is
     *  the credibility decision. */
    accepted: acceptedSources()
      ? acceptedSources().domains.has(hostname) || acceptedSources().domains.has(registrable(hostname))
      : null,
    tier,
    authorityRank: rank,
    country: rated.country ?? null,
    owner: rated.owner ?? null,
    mediaType: rated.mediaType ?? null,
    blocklisted: Boolean(rated.blocklisted),
    ifcnVerified: Boolean(rated.ifcnVerified),
    efcsnVerified: Boolean(rated.efcsnVerified),
    credentials,
  };
}

/** True when no rater covers this outlet, so a bias estimate is worth its cost. */
export function needsBiasEstimate(url) {
  const hostname = host(url);
  return Boolean(hostname) && !(lookup(ratings(), hostname) ?? {}).bias;
}

// ── domains that can never carry evidence ───────────────────────────────────
// Shared by the retrieval filter in pipeline.mjs and the balance targeting
// below, so the two can never disagree about what counts as a publisher.

/**
 * Press-release distribution wires. These are not publishers — they are how a
 * company's announcement reaches everyone else — so a claim "confirmed" by a
 * wire and its reprints is confirmed by nobody. Seen in testing: a Wintermute
 * claim backed by prnewswire, wintermute.com and seven outlets carrying the
 * same release, reported as "independent sources confirm it".
 */
export const PR_WIRE = /^(www\.)?(prnewswire|businesswire|globenewswire|prweb|accesswire|einpresswire|newswire|presswire|marketwired|prlog|openpr|newsfile|issuewire)\.[a-z.]+$/;

/** A search engine or aggregator is a route to a source, never a source. These
 *  leak in as grounding-redirect and SERP URLs, and once through they get a
 *  publisher's rating and a bias label, which is worse than dropping them. */
export const NOT_A_PUBLISHER = /^(news\.)?google\.[a-z.]+$|^news\.yahoo\.|^(www\.)?bing\.com$|^duckduckgo\.com$|^t\.co$|^lnkd\.in$/;

/** Sites that can never settle a factual claim, whatever they say. Homework
 *  answers and quote-scraper pages restate things confidently with no reporting
 *  behind them, and a staging server is a publisher's unfinished draft — one
 *  showed up in testing as `digital-dev.thehill.com`, inheriting The Hill's
 *  rating for a page The Hill never published. */
export const JUNK = /^(www\.)?(brainly|chegg|quizlet|coursehero|numerade|doubtnut|toppr|vedantu|byjus|socratic|sparknotes|homeworklib|studocu|scribd|answers|study|enotes|cliffsnotes)\.[a-z.]+$|biggo\.|tradingkey\.|^(www\.)?(youtube|instagram|facebook|tiktok|pinterest)\.[a-z.]+$/;

/** Below this a source is not solid enough to decide anything, whatever it
 *  says. Deliberately the Medium threshold, so only "Low" is affected. */
export const MIN_COUNTING_RELIABILITY = 45;

// ── bias-bucket domain lists ────────────────────────────────────────────────

/**
 * Portals, platforms and hosts whose bias rating describes the company rather
 * than the articles: msn.com carries other outlets' reporting, blogspot
 * carries anyone's. A rater's label on these says nothing about what a search
 * will find there, so they are never balance targets — MBFC's lean-left 85
 * for bing.com is how a "widen left" search ended up pointed at a search
 * engine whose results the admission filter then threw straight back out.
 */
const NOT_AN_OUTLET = /^(www\.)?(msn|yahoo|aol|go|apple|flipboard|smartnews|newsbreak|blogspot|wordpress|medium|substack|wikipedia|x|twitter|reddit)\.[a-z.]+$/;

const BIAS_BUCKETS = {
  left: new Set(["left", "lean-left"]),
  right: new Set(["right", "lean-right"]),
  center: new Set(["center"]),
};

let _biasDomains;

/**
 * Well-known, well-rated domains carrying a given bias label, most-linked
 * first — used to widen retrieval toward an underrepresented side of a
 * claim's source mix (see the balance check in pipeline.mjs).
 *
 * The reliability floor is MIN_COUNTING_RELIABILITY — the same bar a source
 * must clear to move a verdict — and deliberately not a stricter one. The
 * first cut used 60, and in the rated table every major US right-leaning
 * outlet sits at exactly 50: the search built to add right-leaning sources
 * could not name foxnews.com, and "widen right" returned business wires and
 * European papers instead. An outlet the verdict is allowed to count is an
 * outlet the search is allowed to look for; what stays out is what the
 * verdict also refuses — the blocklist, and anything under the floor.
 */
export function topOutletsByBias(bucket, limit = 15) {
  if (!_biasDomains) {
    const t = ratings();
    const a = authority();
    const byBucket = { left: [], right: [], center: [] };
    for (const [domain, r] of Object.entries(t)) {
      if (!r.bias || r.blocklisted) continue;
      if (r.factual == null || r.factual < MIN_COUNTING_RELIABILITY) continue;
      if (NOT_AN_OUTLET.test(domain) || PR_WIRE.test(domain) || NOT_A_PUBLISHER.test(domain) || JUNK.test(domain)) continue;
      // Agencies, courts and universities have no press lean to balance — a
      // "center" label on cdc.gov is the same category error the bias
      // estimator refuses to make about official sources.
      if (/\.(edu|int)$/.test(domain) || modality(`https://${domain}/`) === "official") continue;
      for (const name of Object.keys(BIAS_BUCKETS)) {
        if (BIAS_BUCKETS[name].has(r.bias)) byBucket[name].push({ domain, rank: a.get(domain) ?? Infinity });
      }
    }
    for (const name of Object.keys(byBucket)) byBucket[name].sort((x, y) => x.rank - y.rank);
    _biasDomains = byBucket;
  }
  return (_biasDomains[bucket] ?? []).slice(0, limit).map((x) => x.domain);
}
