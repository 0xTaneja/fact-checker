// Claims as they exist in Geo, so the tool can offer the real ones instead of
// asking someone to copy one across from the browser.
//
// Convenience is the smaller half of this. A claim pasted by hand arrives with
// nothing but its text; pulled from here it carries its story's publish date
// and the URLs the story was reported from — and those source URLs are what let
// the checker rule out the claim's own outlets as evidence for it. Hand-pasted,
// that filter has nothing to work with.
//
// Shared by the benchmark builder and the web app, so both see the same Geo.

const API = "https://api-testnet.geobrowser.io/graphql";

// Geo testnet type and property ids.
const CLAIM = "96f859efa1ca4b229372c86ad58b694b";
const NEWS_STORY = "e550fe517e904b2c8fffdf13408f5634";
const PUBLISH_DATETIME = "94e43fe8faf241009eb887ab4f999723";
const NOTABLE_CLAIMS = "e1371bcda7044396adb7ea7ecc8fe3d4";
const SOURCES = "49c5d5e1679a4dbdbfd33f618f227c94";
const WEB_URL = "412ff593e9154012a43d4c27ec5c68b6";

/** The spaces the news pipeline publishes into. Used by the benchmark builder,
 *  which wants a stratified sample rather than whatever is newest. */
export const SPACES = {
  crypto: "c9f267dcb0d270718c2a3c45a64afd32",
  "world-affairs": "89bd89bf28ff8a0963faf92a8c905e20",
  ai: "41e851610e13a19441c4d980f2f2ce6b",
  health: "52c7ae149838b6d47ce0f3b2a5974546",
  "us-politics": "4582fbbee28a16589154f7e36f1ee3c5",
};

async function gql(query, variables, timeoutMs = 25_000) {
  const res = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.json();
  if (body.errors) throw new Error(body.errors[0].message);
  return body.data;
}

/** Geo ids are 32 hex characters. Checked because these are interpolated into a
 *  query rather than passed as variables — the search text never is. */
const isId = (s) => typeof s === "string" && /^[0-9a-f]{32}$/.test(s);

// ── Claims, globally ────────────────────────────────────────────────────────

/**
 * Claims from anywhere in Geo, newest first, optionally matching a search.
 *
 * All 273k of them are reachable, which is why both the search and the paging
 * run on Geo's side rather than over a list we fetched — a picker that only
 * searches the hundred claims it happens to be holding tells you "no results"
 * about a claim that plainly exists.
 *
 * The search text goes through a GraphQL variable, never string interpolation.
 */
export async function searchClaims({ query = "", first = 50, offset = 0 } = {}) {
  const text = String(query ?? "").trim();
  const data = await gql(
    `query Claims($filter: EntityFilter, $first: Int!, $offset: Int!) {
      entities(typeId: "${CLAIM}", first: $first, offset: $offset, orderBy: CREATED_AT_DESC, filter: $filter) {
        id name
        backlinks(first: 4) { nodes { type { id } fromEntity { id name types { id } } } }
      }
    }`,
    {
      filter: text ? { name: { includesInsensitive: text } } : null,
      first: Math.min(first, 100),
      offset: Math.max(0, offset),
    },
  );

  const claims = (data.entities ?? []).map((e) => {
    // The story a claim was extracted from, if any — Geo holds plenty of claims
    // that never came from a news story, and those are still fact-checkable.
    const from = (e.backlinks?.nodes ?? []).find(
      (b) => b.type?.id === NOTABLE_CLAIMS && b.fromEntity?.types?.some((t) => t.id === NEWS_STORY),
    )?.fromEntity;
    return {
      id: e.id,
      claim: e.name,
      story: from?.name ?? null,
      story_id: from?.id ?? null,
      story_date: null,
      origin_urls: [],
    };
  });

  return attachStories(claims);
}

/**
 * Fill in each claim's story date and source URLs.
 *
 * One query for every story on the page rather than one per claim: the newest
 * claims arrive in story-sized clumps, so fifty claims are usually a handful of
 * stories. A failure here costs the origin filter, not the picker.
 */
async function attachStories(claims) {
  const ids = [...new Set(claims.map((c) => c.story_id).filter(isId))];
  if (!ids.length) return claims;

  let stories = new Map();
  try {
    const data = await gql(`{ entities(filter: { id: { in: [${ids.map((i) => `"${i}"`).join(",")}] } }, first: ${ids.length}) {
      id
      values(first: 30) { nodes { property { id } datetime } }
      relations(first: 100) { nodes { type { id } toEntity { values(first: 10) { nodes { property { id } text } } } } }
    } }`);
    stories = new Map((data.entities ?? []).map((s) => [s.id, {
      date: (s.values?.nodes ?? []).find((v) => v.property.id === PUBLISH_DATETIME)?.datetime ?? null,
      urls: (s.relations?.nodes ?? [])
        .filter((r) => r.type.id === SOURCES)
        .map((r) => (r.toEntity?.values?.nodes ?? []).find((v) => v.property.id === WEB_URL)?.text)
        .filter(Boolean)
        .slice(0, 6),
    }]));
  } catch {
    return claims;
  }

  return claims.map((c) => {
    const s = stories.get(c.story_id);
    return s ? { ...c, story_date: s.date, origin_urls: s.urls } : c;
  });
}

// ── Stories, per space (the benchmark builder's view) ───────────────────────

/**
 * News stories in one space, newest first.
 *
 * Ordered by the story's own Publish datetime rather than by when the entity
 * reached the chain — a backlog replay would otherwise put months-old stories
 * at the top of the list.
 */
export async function latestStories(spaceId, { first = 3, offset = 0 } = {}) {
  const data = await gql(`{ entitiesOrderedByProperty(propertyId: "${PUBLISH_DATETIME}", spaceIds: "${spaceId}", sortDirection: DESC, dataType: "datetime", first: ${first}, offset: ${offset}, filter: { typeIds: { anyEqualTo: "${NEWS_STORY}" } }) {
    id name
    values(first: 30) { nodes { property { id } datetime } }
    relations(first: 100) { nodes { type { id } toEntity { id name values(first: 10) { nodes { property { id } text } } } } }
  } }`);
  return data.entitiesOrderedByProperty ?? [];
}

/** One story's notable claims, each carrying what the checker needs to treat
 *  the story's own outlets as non-independent. */
export function claimsOf(story, space) {
  const rels = story.relations?.nodes ?? [];
  const storyDate = (story.values?.nodes ?? []).find((v) => v.property.id === PUBLISH_DATETIME)?.datetime ?? null;
  const originUrls = rels
    .filter((r) => r.type.id === SOURCES)
    .map((r) => (r.toEntity?.values?.nodes ?? []).find((v) => v.property.id === WEB_URL)?.text)
    .filter(Boolean);

  return rels
    .filter((r) => r.type.id === NOTABLE_CLAIMS && r.toEntity?.name)
    .map((r) => ({
      id: r.toEntity.id,
      claim: r.toEntity.name,
      space,
      story: story.name,
      story_id: story.id,
      story_date: storyDate,
      origin_urls: originUrls.slice(0, 6),
    }));
}

// ── Entities (the rewind checker's view) ────────────────────────────────────

/**
 * Entities from anywhere in Geo matching a name, for the rewind picker.
 * Type names ride along so the picker can say "Person" or "Project" — rewind
 * checks any entity, but a reader choosing between three "Mercury"s needs to
 * know which is the planet.
 */
// Personal spaces are typed Space AND Person (or Project…), so a People browse
// fills with "TEst account"-style space entities unless they are excluded.
const SPACE_TYPE = "362c1dbddc6444bba3c4652f38a642d7";

export async function searchEntities({ query = "", first = 8, offset = 0, typeId = null } = {}) {
  const text = String(query ?? "").trim();
  const scope = isId(typeId) ? `typeId: "${typeId}", ` : "";
  // Sibling EntityFilter fields AND together; only type-scoped lookups drop
  // Space-typed rows — an unscoped search may legitimately want one.
  const base = scope ? { not: { typeIds: { anyEqualTo: SPACE_TYPE } } } : {};
  const QUERY = `query Entities($filter: EntityFilter, $first: Int!, $offset: Int!) {
    entities(${scope}first: $first, offset: $offset, orderBy: CREATED_AT_DESC, filter: $filter) {
      id name description types { id name }
    }
  }`;
  const shape = (e) => ({
    id: e.id,
    name: e.name,
    description: e.description ?? null,
    types: (e.types ?? []).map((t) => t.name).filter(Boolean),
  });

  // No search text: browse the type newest-first — but never browse ALL of
  // Geo unfiltered, which is just whatever the pipelines published last.
  if (!text) {
    if (!scope) return [];
    const data = await gql(QUERY, { filter: base, first, offset });
    return (data.entities ?? []).map(shape);
  }

  // Two lookups, not one: hundreds of claims and stories mention any famous
  // name, and a single contains-page can miss the person entirely — the
  // exact-name query cannot. Past page one, the exact lane has already been
  // delivered, so only the pool pages.
  const title = text.replace(/\S+/g, (w) => (w[0]?.toUpperCase() ?? "") + w.slice(1));
  const [exact, pool] = await Promise.all([
    offset === 0
      ? gql(QUERY, { filter: { ...base, name: { in: [...new Set([text, title])] } }, first, offset: 0 })
      : Promise.resolve({ entities: [] }),
    gql(QUERY, { filter: { ...base, name: { includesInsensitive: text } }, first: Math.max(first, 24), offset }),
  ]);
  const seen = new Set();
  const rows = [...(exact.entities ?? []), ...(pool.entities ?? [])]
    .filter((e) => !seen.has(e.id) && seen.add(e.id))
    .map(shape);
  // "Sam Altman" should return the person, not the hundreds of claims and
  // stories whose names mention him: exact name first, then prefixes, and
  // statement-shaped types sink to the bottom.
  const lower = text.toLowerCase();
  const statement = (e) => e.types.some((t) => /^(claim|news story|quote|article)$/i.test(t));
  // Geo is full of exact-name duplicates; among them, the one with types and
  // a description is the real entity, the bare ones are strays.
  const rank = (e) => {
    const n = String(e.name ?? "").toLowerCase();
    return (n === lower ? 0 : n.startsWith(lower) ? 1 : 2) + (statement(e) ? 8 : 0)
      + (e.types.length ? 0 : 2) + (e.description ? 0 : 1);
  };
  return rows.sort((a, b) => rank(a) - rank(b) || String(a.name).length - String(b.name).length).slice(0, first);
}

/**
 * One entity in full: description, typed values, and relations — everything
 * rewind decomposes into checkable facts.
 */
export async function fetchEntity(id) {
  if (!isId(id)) throw new Error(`not a Geo entity id: ${id}`);
  const data = await gql(
    `{ entity(id: "${id}") {
      id name description spaceIds
      types { id name }
      values(first: 100) { nodes { property { id name } text date boolean decimal integer float } }
      relations(first: 100) { nodes { type { id name } toEntity { id name } } }
    } }`,
  );
  const e = data.entity;
  if (!e) return null;
  return {
    id: e.id,
    name: e.name,
    description: e.description ?? null,
    spaceIds: e.spaceIds ?? [],
    types: (e.types ?? []).map((t) => t.name).filter(Boolean),
    values: (e.values?.nodes ?? []).map((v) => ({
      property: v.property?.name ?? null,
      value: v.text ?? v.date ?? v.boolean ?? v.decimal ?? v.integer ?? v.float ?? null,
    })).filter((v) => v.property && v.value !== null),
    relations: (e.relations?.nodes ?? []).map((r) => ({
      type: r.type?.name ?? null,
      to: r.toEntity?.name ?? null,
      toId: r.toEntity?.id ?? null,
    })).filter((r) => r.type && r.to),
  };
}
