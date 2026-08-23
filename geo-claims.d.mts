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

/** A picker hit from entity search — enough to choose between namesakes. */
export interface GeoEntityHit {
  id: string;
  name: string;
  description: string | null;
  types: string[];
}

/** One entity in full, as rewind decomposes it. */
export interface GeoEntityFull extends GeoEntityHit {
  spaceIds: string[];
  values: Array<{ property: string; value: string | number | boolean }>;
  relations: Array<{ type: string; to: string; toId: string | null }>;
}

/** Entities matching a name: exact-name lookup merged ahead of a contains
 *  pool, statement-shaped types (Claim, News story) ranked last. With no
 *  query, browses `typeId` newest-first (never all of Geo unfiltered). */
export function searchEntities(opts?: {
  query?: string;
  first?: number;
  offset?: number;
  typeId?: string | null;
}): Promise<GeoEntityHit[]>;

export function fetchEntity(id: string): Promise<GeoEntityFull | null>;
