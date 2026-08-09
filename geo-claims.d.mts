// Types for geo-claims.mjs — the implementation stays plain ESM so the CLI
// builder runs with no build step, but the web app gets real types over it.

/**
 * A claim in Geo, with whatever the checker needs to treat the story it came
 * from as non-independent.
 *
 * `story` and everything derived from it are null for the many claims that
 * never came from a news story — those are still perfectly checkable, they just
 * have no origin outlets to exclude.
 */
export interface GeoClaim {
  id: string;
  claim: string;
  story: string | null;
  story_id: string | null;
  /** The story's Publish datetime, ISO 8601, or null. */
  story_date: string | null;
  origin_urls: string[];
  /** Space slug, set only by the per-space builder path. */
  space?: string;
}

export interface GeoStory {
  id: string;
  name: string;
  values?: { nodes: Array<{ property: { id: string }; datetime?: string | null }> };
  relations?: {
    nodes: Array<{
      type: { id: string };
      toEntity?: {
        id: string;
        name?: string | null;
        values?: { nodes: Array<{ property: { id: string }; text?: string | null }> };
      } | null;
    }>;
  };
}

export const SPACES: Record<string, string>;

/** Claims from anywhere in Geo, newest first. Both `query` and `offset` are
 *  applied on Geo's side, not over an already-fetched list. */
export function searchClaims(opts?: {
  query?: string;
  first?: number;
  offset?: number;
}): Promise<GeoClaim[]>;

export function latestStories(
  spaceId: string,
  opts?: { first?: number; offset?: number },
): Promise<GeoStory[]>;

export function claimsOf(story: GeoStory, space: string): GeoClaim[];
