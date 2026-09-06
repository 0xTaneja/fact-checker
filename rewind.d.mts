// Types for rewind.mjs — the implementation stays plain ESM, the web app gets
// real types over the same module.

import type { OutletRating, ProgressEvent } from "./pipeline.mjs";
import type { GeoEntityFull } from "./geo-claims.mjs";

export type { GeoEntityHit } from "./geo-claims.mjs";

/** The rewind vocabulary. `outdated` is the value the claims side cannot
 *  express: was true, superseded — always shipped with a proposed fix.
 *  (`incomplete` is reserved for a later phase: right but missing something.)
 *
 *  `unchecked` is not a judgement: it means the check could not run — a dead
 *  search lane, a failed judge — and it is the only verdict the model never
 *  produces. It exists so a failure can never be read as evidence of absence,
 *  and no proposal may ever be composed from a fact carrying it. */
export type RewindVerdict = "accurate" | "outdated" | "wrong" | "unverifiable" | "unchecked";

/** One source's stance toward a STORED fact. `supersedes` is what separates a
 *  lie from time passing: newer information replacing older truth. */
export type RewindStance = "confirms" | "contradicts" | "supersedes" | "context";

/** For a pasted-text rewind there is no Geo entity: `id` is null, the pasted
 *  text stands as the description, and the subject name is extracted. */
export type RewindEntity = Omit<GeoEntityFull, "id"> & { id: string | null };

export interface RewindSource {
  url: string;
  title: string | null;
  date: string | null;
  stance: RewindStance;
  /** Verbatim by construction: the page's own characters, or the page's own
   *  sentence where the judge paraphrased, or null where neither exists. */
  quote: string | null;
  /** The quote is the source's sentence matched to a judge paraphrase. */
  quote_repaired?: boolean;
  /** Why a claimed quote was removed: not found in the source text. */
  quote_dropped?: string;
  outlet: OutletRating | null;
}

export interface RewindFact {
  /** The Geo relation type, or "description (aspect)". */
  property: string;
  /** The value as Geo stores it. */
  stored: string;
  /** The stored value as a self-contained checkable statement. */
  statement: string;
  verdict: RewindVerdict;
  confidence: number | null;
  rationale: string | null;
  /** Set only for outdated/wrong: the corrected fact, drawn from the evidence.
   *  Display-only — publishing it to Geo is a later phase. */
  proposed_fix: string | null;
  sources: RewindSource[];
}

export interface RewindReport {
  entity: RewindEntity;
  checked_at: string;
  facts: RewindFact[];
  tally: { accurate: number; outdated: number; wrong: number; unverifiable: number; unchecked: number };
  /** Quote accuracy as counts: every shown quote passed the verbatim gate. */
  quote_integrity?: { shown: number; repaired: number; dropped: number };
  note?: string;
  timings: { total_ms: number };
}

export interface GeoEntityHit {
  id: string;
  name: string;
  description: string | null;
  types: string[];
}

export function runRewind(opts: {
  /** A Geo entity id — or omit it and pass `text` instead. */
  entityId?: string;
  /** Pasted text to check as-is: a bio, a role, a stored description. */
  text?: string;
  env: Record<string, string | undefined>;
  onProgress?: (event: ProgressEvent) => void;
}): Promise<RewindReport>;
