// Types for pipeline.mjs — the implementation stays plain ESM so the CLI runs
// with no build step, but the web app gets real types over the same module.

export interface ClaimInput {
  id: string;
  claim: string;
  story_date?: string | null;
  origin_urls?: string[];
  expected?: string | null;
  kind?: string;
}

export type Stance = "supporting" | "opposing" | "context" | "irrelevant" | "error";
export type Verdict = "supported" | "refuted" | "mixed" | "unverifiable";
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
  tier: 1 | 2 | 3;
  authorityRank: number | null;
  country: string | null;
  owner: string | null;
  mediaType: string | null;
  blocklisted: boolean;
  ifcnVerified: boolean;
}

export type AuthorityTier = "authoritative" | "notable" | "drop";

/** What the authority gate decided about a post, and on what grounds. */
export interface Authority {
  tier: AuthorityTier;
  score: number;
  reasons: string[];
  relevance: "domain" | "location" | "both" | "none" | "unknown";
  type: string;
}

export interface SourceStance {
  url: string;
  title?: string | null;
  via: string;
  modality: Modality;
  date?: string | null;
  extracted_via: string;
  stance: Stance;
  confidence?: number | null;
  quote?: string | null;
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
  /** Why this source can never count as independent (wire, self-interest). */
  notIndependent?: string;
  /** Why a quote was removed: not verbatim, or not actually evidential. */
  quote_dropped?: string;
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

/** Where the retrieval funnel lost results, so the caps stay auditable. */
export interface RetrievalFunnel {
  found: number;
  searchErrors: number;
  originFiltered: number;
  duplicates: number;
  cappedOut: number;
  kept: number;
  perArm: Array<{ via: string; kept: number; seen: number }>;
}

export interface Report {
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
  phase: "start" | "retrieval" | "authority" | "extract" | "stance" | "verify" | "rating" | "done";
  message: string;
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
