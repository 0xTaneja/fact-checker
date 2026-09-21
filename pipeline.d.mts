// Types for pipeline.mjs — the implementation stays plain ESM so the CLI runs
// with no build step, but the web app gets real types over the same module.

export interface ClaimInput {
  id: string;
  claim: string;
  story_date?: string | null;
  origin_urls?: string[];
  expected?: string | null;
  kind?: string;
  language?: string;
}

export type Stance = "supporting" | "opposing" | "context" | "irrelevant" | "error";
/** "opposed", not "refuted", so the verdict uses the same word as the section
 *  of sources that produced it — and as the claim ontology. */
export type Verdict = "supported" | "opposed" | "mixed" | "unverifiable";
export type Modality = "x-post" | "forum" | "blog" | "official" | "web";

/** Who is behind a post, as returned by the search arm that found it. */
export interface PostAccount {
  kind: "x" | "reddit";
  handle?: string | null;
  name?: string | null;
  followers?: number;
  location?: string | null;
  bio?: string | null;
  isVerified?: boolean;
  isBlueVerified?: boolean;
  isAutomated?: boolean;
  createdAt?: string | null;
  subreddit?: string | null;
  title?: string | null;
  score?: number | null;
  comments?: number | null;
  ratio?: number | null;
  subscribers?: number | null;
}

/** What we know about the outlet behind a source. */
export interface OutletRating {
  domain: string;
  reliability: {
    score: number;
    label: "High" | "Medium" | "Low" | null;
    /** "rated" = a rater's factual-reporting score; "computed" = observed from the site. */
    basis: "rated" | "computed";
    from: string | null;
    why: string[];
  };
  bias: {
    label: "left" | "lean-left" | "center" | "lean-right" | "right" | "fringe" | "satire" | null;
    /** "estimated" is grounded in the outlet's own pages and is never a rating. */
    basis: "rated" | "estimated" | "unknown";
    from: string | null;
    why?: string[];
  };
  /** Pew audience survey: reach and partisan trust split. US outlets only. */
  audience: {
    reach?: number; awareness?: number; trust?: number; distrust?: number;
    trustRepublican?: number; trustDemocrat?: number;
    from: string; year: number;
  } | null;
  /** AllSides bias rating (CC BY-NC — private use now, license before prod).
   *  `split` = different desks of the outlet carry different verdicts. */
  allsides: { bias: string; name: string; split?: boolean } | null;
  /** Ad Fontes ratings from the gitignored prototype overlay (native scales:
   *  bias ±42, reliability 0-64). Null on machines without the file. */
  adfontes: {
    name?: string | null;
    bias: number | null; biasLabel: string | null;
    reliability: number | null; reliabilityLabel: string | null;
    coverage?: string | null; owner?: string | null;
  } | null;
  /** Crawled Verity two-axis lean, 1–5 each. LLM-origin; display-only. */
  verity: { name?: string; lr: number; cp: number; n: number } | null;
  /** Our own SCOPE-generated profile. Self-generated; never moves a verdict.
   *  `factual` is MBFC-comparable 0-100 (mapped from the label);
   *  `factualRisk` is SCOPE's native 0-10 where lower is better. */
  scope: {
    name?: string;
    bias: number | null;
    biasLabel?: string | null;
    factual: number | null;
    factualLabel?: string | null;
    factualRisk?: number | null;
    credibility?: number | null;
    mediaType?: string | null;
  } | null;
  /** Every rater's opinion side by side — never silently averaged. */
  raters: Array<{
    key: string;
    kind: "reliability" | "bias";
    value?: number;
    label?: string | null;
    lr?: number; cp?: number; n?: number;
    bias?: number | null;
    biasLabel?: string | null;
    raw?: number | null;
    split?: boolean;
    /** Coarse High/Medium/Low class used by the dispute flag. */
    cls?: string | null;
  }>;
  /** True when one rater calls the outlet High and another calls it Low —
   *  a dispute the reader deserves to see, not an average to hide. */
  ratersDisagree: boolean;
  /** Whether Geo's own registry ("Source accepted by the space") accepts this
   *  outlet. Acceptance overrides our tables for counting; a non-accepted
   *  press source is shown but never judges. Null = registry file absent,
   *  alignment off. */
  accepted: boolean | null;
  tier: 1 | 2 | 3;
  authorityRank: number | null;
  country: string | null;
  owner: string | null;
  mediaType: string | null;
  blocklisted: boolean;
  ifcnVerified: boolean;
  efcsnVerified?: boolean;
  credentials?: Array<{ provider: string; verified: boolean; status: string; sourceUrl?: string; validUntil?: string | null }>;
}

export type AuthorityTier = "authoritative" | "notable" | "drop";

/** What the authority gate decided about a post, and on what grounds. */
export interface Authority {
  tier: AuthorityTier;
  score: number;
  reasons: string[];
  /** The claim is about this account, and it is verified — primary evidence,
   *  and for that reason not independent confirmation. */
  primary?: boolean;
  /** Handle of the earlier post from this same account. */
  repeatOf?: string;
  relevance: "domain" | "location" | "both" | "none" | "unknown";
  type: string;
}

export interface SourceStance {
  url: string;
  title?: string | null;
  via: string;
  modality: Modality;
  date?: string | null;
  /** Pre-read ranking: what kind of source, what outlet, how widely cited, how
   *  close to the event. Decides read order and display order. */
  score?: number;
  extracted_via: string;
  stance: Stance;
  confidence?: number | null;
  /** The sentence that carries the evidence — verbatim, and verified to
   *  actually support or refute the claim on its own. */
  quote?: string | null;
  /** Shown only when there is no quote: the sentence closest to the claim's
   *  subject, verbatim, labelled as related and explicitly not as evidence. */
  related?: string | null;
  content_note?: string | null;
  error?: string;
  account?: PostAccount | null;
  authority?: Authority | null;
  outlet?: OutletRating | null;
  /** False when this source carries the same text as an earlier one; only
   *  independent sources count toward the verdict. */
  independent?: boolean;
  duplicateOf?: string;
  /** Set when the duplicate came from the same outlet as its lead. */
  sameOutlet?: boolean;
  /** Set when a second post came from an account already quoted — the same
   *  voice saying more, not a second voice agreeing. */
  sameAccount?: boolean;
  /** Why this source can never count as independent (wire, self-interest). */
  notIndependent?: string;
  /** Why this source cannot move the verdict even though it is independent —
   *  blocklisted, low reliability, or a tertiary source like an encyclopaedia.
   *  It is still shown, ranked and rated. */
  notCounted?: string;
  /** Spotted as a reprint from its headline and never read; carries its lead's
   *  stance and cannot move the verdict. */
  reprint?: boolean;
  /** A published correction or retraction notice found on this article. Shown,
   *  never scored — correcting the record counts in an outlet's favour. */
  correction?: string | null;
  /** Why a quote was removed: not verbatim, or not actually evidential. */
  quote_dropped?: string;
  /** The quote is the page's own sentence, matched to a model paraphrase. */
  quote_repaired?: boolean;
  /** Set when a non-authoritative post was moved out of supporting/opposing. */
  demoted_from?: Stance;
}

/** A post refused before it was read, and why. */
export interface DroppedPost {
  url: string;
  title: string | null;
  via: string;
  handle: string | null;
  followers: number | null;
  reasons: string[];
}

export interface EngineSource {
  url?: string;
  title?: string;
  type?: string;
  stance?: string;
  note?: string;
}

/** A candidate that never became a document, and why. */
export interface UnreadSource {
  url: string;
  title: string | null;
  via: string;
  modality: Modality;
  reason: string;
}

/** Where the retrieval funnel lost results. Nothing is capped any more, so the
 *  only losses are duplicates, the claim's own outlets, unusable hosts, and
 *  reprints of a source already on the list. */
export interface RetrievalFunnel {
  found: number;
  searchErrors: number;
  originFiltered: number;
  duplicates: number;
  /** Kept and shown, but not read separately — they repeat another source. */
  reprints: number;
  kept: number;
  perArm: Array<{ via: string; kept: number; seen: number }>;
}

/** Wall-clock for the run. Concurrent stages are each timed in full, so the
 *  stages can sum to more than `total_ms` — the gap is the overlap. */
export interface Timings {
  total_ms: number;
  stages: Record<string, number>;
}

/** One published ClaimReview — from Google's query API, or from the local
 *  Data Commons bulk-feed mirror (the two lanes answer together and merge). */
export interface FactCheck {
  claim: string | null;
  claimant: string | null;
  claimDate: string | null;
  publisher: string;
  publisherSite: string | null;
  url: string | null;
  title: string | null;
  rating: string | null;
  reviewDate: string | null;
  /** Mirror-only: the fact-checker's stated reason for the rating. */
  explanation?: string | null;
  /** Mirror-only: URLs where the claim appeared. */
  appearances?: string[];
  foundVia?: string[];
  reviewKind?: "published" | "community" | "monitoring" | "manual_comparison";
  match?: "exact" | "related";
  matchScore?: number;
  ratingVariants?: string[];
  providerId?: string;
}

export interface Freshness {
  status: string;
  fetchedAt: string | null;
  upstreamUpdatedAt?: string | null;
  count?: number | null;
  newestReviewAt?: string | null;
}

export interface ProviderStatus {
  provider: string;
  status: string;
  error?: string | null;
  freshness?: Freshness;
  count?: number;
  elapsedMs?: number;
  checkedAt?: string;
  taskId?: string;
  reason?: string;
  warnings?: string[];
}

export interface ProviderAssessment extends ProviderStatus {
  assessments?: Array<{
    claim: string;
    claimMatch: "exact" | "related";
    verdict: Verdict | null;
    originalVerdict: string | boolean | null;
    confidence: number | string | null;
    confidenceScale: string;
    explanation: string;
    sources: Array<{ url: string; title?: string | null; date?: string | null }>;
  }>;
}

/** Who the claim is attributed to, and their checked history. */
export interface Speaker {
  name: string;
  kind: string | null;
  reviews: FactCheck[];
  ratings: { false: number; mixed: number; true: number; other: number };
  error: string | null;
  record_freshness?: Freshness;
}

/** One organisation or person the claim turns on, with the pages where it
 *  speaks for itself. Every link here has been confirmed to exist. */
export interface InvolvedEntity {
  name: string;
  kind: string | null;
  /** Why it is in this claim, in a few words. */
  role: string | null;
  /** Its homepage, only when the page was fetched and names the entity. */
  site: string | null;
  /** Its X account, only when the handle resolved to a real profile. */
  x: { handle: string; name: string | null; followers: number; isVerified: boolean; isBlueVerified: boolean; url: string } | null;
  /** A page on its own domain that the search arms returned: its own words on
   *  this matter. An interested party, and shown as one. */
  statement: { url: string; title: string | null } | null;
}

/** What the claim is about, as opposed to whether it is true. */
export interface About {
  entities: InvolvedEntity[];
  /** The market, instrument, filing or product at issue. */
  product: string | null;
  /** The kind of event, as a short noun phrase. */
  incident: string | null;
}

export interface Report {
  source_policy?: {
    mode: "accepted-only";
    origin: string;
    domainCount: number;
    personCount: number;
    geoDomainCount: number;
    newsDomainCount: number;
    geoFetchedAt: string | null;
    newsImportedAt: string | null;
    newsConfigHash: string | null;
    version: string;
    refreshError?: string | null;
    contextMode?: "open";
    context?: { found: number; attempted: number; shown: number; unread: number; budgetSkipped: number; error?: string | null };
    research: {
      target: number;
      attempted: number;
      excluded: number;
      duplicates: number;
      budgetSkipped: number;
      eligibleSources: number;
      stopReason: string;
      rounds: Array<{ round: number; found: number; assessed?: number; counted?: number; independentPublishers?: number; query?: string; searchErrors: string[] }>;
    };
  };
  report_id?: string;
  checked_at?: string;
  report_storage?: "saved" | "unavailable" | "download_only";
  report_storage_error?: string;
  review_required?: boolean;
  review_reasons?: string[];
  review_queue?: { status: string; id?: string; remoteId?: string | null };
  provider_mode?: "shadow" | "evidence";
  provider_assessments?: ProviderAssessment[];
  fact_check_statuses?: ProviderStatus[];
  triage?: ProviderStatus & { claims?: Array<{ claim: string; checkworthiness: number | null }> };
  timings: Timings;
  fact_checks: FactCheck[];
  fact_checks_error: string | null;
  speaker: Speaker | null;
  about: About | null;
  claim_id: string;
  claim: string;
  story_date?: string | null;
  expected?: string | null;
  engine: {
    name: string;
    model?: string;
    verdict?: Verdict;
    confidence?: number | null;
    rationale?: string;
    sources?: EngineSource[];
    error?: string;
  };
  evidence_verdict: Verdict;
  disagreement: boolean;
  /** Set when rated outlets backing and opposing the claim split cleanly along
   *  political lines — a political disagreement, not a factual one. */
  one_sided: { supporting: string; opposing: string } | null;
  /** Lean of the sources that counted toward the verdict, and whether the
   *  balance widening fired at retrieval. Absent on gate-refused reports. */
  balance?: {
    left: number; right: number; center: number; unrated: number;
    widened: { for: string[]; added: number } | null;
  };
  /** Quote accuracy as counts: every shown quote passed the verbatim gate,
   *  `repaired` were snapped to the page's own sentence, `dropped` were
   *  removed as unfindable, `demoted` moved to Related as non-evidence. */
  quote_integrity?: { shown: number; repaired: number; dropped: number; demoted: number };
  stance_model: string;
  supporting: SourceStance[];
  opposing: SourceStance[];
  context: SourceStance[];
  irrelevant: SourceStance[];
  stance_failed: SourceStance[];
  unread: UnreadSource[];
  dropped_posts: DroppedPost[];
  retrieval: RetrievalFunnel;
}

export interface ProgressEvent {
  phase: "start" | "retrieval" | "factcheck" | "authority" | "extract" | "stance" | "verify" | "rating" | "done";
  message: string;
  /** Milliseconds since the check started. */
  ms: number;
  [key: string]: unknown;
}

export function runFactCheck(opts: {
  claim: ClaimInput;
  env: Record<string, string | undefined>;
  engineName?: "gemini" | "claude";
  stanceName?: "gemini" | "haiku";
  onProgress?: (event: ProgressEvent) => void;
}): Promise<Report>;

export function evidenceVerdict(supporting: number, opposing: number): Verdict;

// Naming, ordering and linking are re-exported from presentation.mjs at runtime,
// so the same names are available from either module.
export * from "./presentation.mjs";
