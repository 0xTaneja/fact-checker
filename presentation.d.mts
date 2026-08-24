// Types for presentation.mjs. Type-only imports from pipeline.mjs, so nothing
// here creates a runtime dependency back onto the pipeline.

import type { Modality, PostAccount, Report, SourceStance, Verdict } from "./pipeline.mjs";

export function host(url: string): string;
export function modality(url: string): Modality;

/** Reader-facing kind of a source, plus its rank in the evidentiary order. */
export function sourceType(url: string): { key: Modality; label: string; rank: number };

/** Official → News → Blog → Forum → Post; most authoritative post first. */
export function sortSources<T extends { url: string; date?: string | null; authority?: { score: number } | null }>(
  sources: T[],
): T[];

/** Short label for a post's standing, or null for non-post sources. */
export function authorityLabel(source: Pick<SourceStance, "authority">): string | null;

/** Compact reach, e.g. 61712 → "62K followers". */
export function formatFollowers(n?: number | null): string | null;

/** Reach in the units the platform uses: followers on X, upvotes on Reddit. */
export function formatReach(account?: PostAccount | null): string | null;

/** Link that lands on the quoted sentence inside the article, where supported. */
export function quoteLink(url: string, quote?: string | null): string;

/** The single verdict shown to a reader, plus the engine's independent read. */
export function finalVerdict(report: Report): {
  verdict: Verdict;
  engineVerdict: Verdict | null;
  disagreement: boolean;
};

/** One line per rater for the trust-pill hover — every opinion, its own name. */
export function raterLines(outlet: { raters?: Array<Record<string, unknown>> } | null | undefined): string[];

/** The notCounted reason for press sources outside the space's accepted-source
 *  registry — the UI groups these into their own section. */
export const NOT_ACCEPTED: string;
