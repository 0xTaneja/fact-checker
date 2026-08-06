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
  stance_model: string;
  supporting: SourceStance[];
  opposing: SourceStance[];
  context: SourceStance[];
  irrelevant: SourceStance[];
  stance_failed: SourceStance[];
  unread: UnreadSource[];
  retrieval: RetrievalFunnel;
}

export interface ProgressEvent {
  phase: "start" | "retrieval" | "extract" | "stance" | "done";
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
export function modality(url: string): Modality;
export function host(url: string): string;
