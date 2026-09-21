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

/** A single claim, loaded by id so a bookmarked selection retains provenance. */
export async function fetchGeoClaim(id) {
  if (!isId(id)) throw new Error("Invalid Geo claim ID");
  const data = await gql(`{ entity(id: "${id}") {
    id name types { id }
    values(first: 100) { nodes { property { id } datetime date text } }
    relations(first: 100) { nodes { type { id } toEntity { values(first: 20) { nodes { property { id } text } } } } }
    backlinks(first: 100) { nodes { type { id } fromEntity { id name types { id } } } }
  } }`);
  const e = data.entity;
  if (!e?.types?.some((t) => t.id === CLAIM)) return null;
  const stories = (e.backlinks?.nodes ?? []).filter((b) => b.type?.id === NOTABLE_CLAIMS && b.fromEntity?.types?.some((t) => t.id === NEWS_STORY)).map((b) => b.fromEntity);
  const ownDate = (e.values?.nodes ?? []).find((v) => v.property.id === PUBLISH_DATETIME);
  const ownUrls = (e.relations?.nodes ?? []).filter((r) => r.type.id === SOURCES)
    .map((r) => (r.toEntity?.values?.nodes ?? []).find((v) => v.property.id === WEB_URL)?.text).filter(Boolean);
  const base = { id: e.id, claim: e.name, story: null, story_id: null, story_date: null, origin_urls: [] };
  const joined = await attachStories(stories.length ? stories.map((s) => ({ ...base, story: s.name, story_id: s.id })) : [base], true);
  return { ...joined[0], story_date: ownDate?.datetime ?? ownDate?.date ?? ownDate?.text ?? joined[0].story_date,
    origin_urls: [...new Set([...ownUrls, ...joined.flatMap((c) => c.origin_urls)])] };
}

/**
 * Fill in each claim's story date and source URLs.
 *
 * One query for every story on the page rather than one per claim: the newest
 * claims arrive in story-sized clumps, so fifty claims are usually a handful of
 * stories. A failure here costs the origin filter, not the picker.
 */
async function attachStories(claims, strict = false) {
  const ids = [...new Set(claims.map((c) => c.story_id).filter(isId))];
  if (!ids.length) return claims;

  let stories = new Map();
  try {
    const data = await gql(`{ entities(filter: { id: { in: [${ids.map((i) => `"${i}"`).join(",")}] } }, first: ${ids.length}) {
      id
      values(first: 30) { nodes { property { id } datetime date text } }
      relations(first: 100) { nodes { type { id } toEntity { values(first: 10) { nodes { property { id } text } } } } }
    } }`);
    stories = new Map((data.entities ?? []).map((s) => [s.id, {
      date: (() => { const v = (s.values?.nodes ?? []).find((v) => v.property.id === PUBLISH_DATETIME); return v?.datetime ?? v?.date ?? v?.text ?? null; })(),
      urls: (s.relations?.nodes ?? [])
        .filter((r) => r.type.id === SOURCES)
        .map((r) => (r.toEntity?.values?.nodes ?? []).find((v) => v.property.id === WEB_URL)?.text)
        .filter(Boolean)
        .slice(0, 6),
    }]));
  } catch (error) {
    if (strict) throw error;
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
 * The entities most overdue a check, oldest-touched first.
 *
 * This is the sweep's worklist, and it is a Geo query rather than a local one
 * on purpose: `updatedAt` already records when a record last changed, which is
 * exactly the staleness the rewind lane exists to catch. Nothing has to be
 * remembered on our side for the first pass.
 *
 * Two things about the field that are easy to get wrong. `updatedAt` is a
 * string of **epoch seconds**, not a date — a cutoff of "2026-06-01" silently
 * string-compares and matches everything. And it is filtered with a StringFilter,
 * which is safe only because epoch seconds are fixed-width for the next
 * two centuries, so lexicographic order is chronological order.
 *
 * `spaceId` is required, not optional. Sorting all of Geo by oldest-updated
 * returns test accounts — "Nik test 447", "wow2" — because abandoned scratch
 * entities are by definition the least recently touched. A sweep must aim at
 * spaces someone actually curates.
 */
export async function staleEntities({ spaceId, typeId = null, before = null, first = 20, offset = 0 } = {}) {
  if (!isId(spaceId)) throw new Error(`staleEntities needs a space id, got: ${spaceId}`);
  const scope = isId(typeId) ? `typeId: "${typeId}", ` : "";
  const filter = { spaceIds: { anyEqualTo: spaceId } };
  if (before) {
    const seconds = before instanceof Date ? Math.floor(before.getTime() / 1000) : Number(before);
    if (Number.isFinite(seconds)) filter.updatedAt = { lessThan: String(Math.floor(seconds)) };
  }
  const data = await gql(
    `query Stale($filter: EntityFilter, $first: Int!, $offset: Int!) {
      entities(${scope}filter: $filter, orderBy: UPDATED_AT_ASC, first: $first, offset: $offset) {
        id name description updatedAt spacesIn { id type }
      }
    }`,
    { filter, first, offset },
  );
  return (data.entities ?? []).map((e) => ({
    id: e.id,
    name: e.name ?? null,
    description: e.description ?? null,
    /** Epoch seconds as a number, so callers never re-learn the unit. */
    updatedAt: Number(e.updatedAt) || null,
    spaces: (e.spacesIn ?? []).map((s) => ({ id: s.id, type: s.type })).filter((s) => s.id),
  }));
}

/**
 * A random sample of entities from a space.
 *
 * The alternative — oldest-updated first — sounds like the right way to find
 * rot and is not. The least-recently-touched rows of a real space are its
 * abandoned scratch records: on Industries that lane returned "Walaa04",
 * "Vii Dohtem", "Nik test 447", accounts typed as Person with nothing anyone
 * has ever published about them. A random offset over the same space returns
 * Tadashi Yanai, Travis Boersma, Stilson Hutchins — people the press writes
 * about, which is the only kind of subject this check can say anything about.
 *
 * Implemented as one count plus one single-row read per pick, because the API
 * has no random ordering. That is `count + 1` cheap queries, which at the
 * budgets a sweep actually uses is nothing.
 *
 * `withDescription` defaults true: a proposal can only be built from a
 * description today, so sampling an entity without one spends a slot to
 * discover there was never anything to proposeated.
 */
/** Geo refuses an offset above this, so a pool larger than it cannot be sampled
 *  uniformly in one query — hence the pick-a-space-first strategy below. */
const MAX_OFFSET = 1000;

/**
 * Every DAO space a given space is a member of.
 *
 * Membership is the permission that matters: it is what lets us file a proposal,
 * so it is also the right definition of "everywhere this agent may work". Being
 * an editor is a different thing — that is the right to *vote*, which we neither
 * have nor want.
 */
export async function memberDaoSpaces(authorSpaceId) {
  if (!isId(authorSpaceId)) throw new Error(`memberDaoSpaces needs a space id, got: ${authorSpaceId}`);
  const data = await gql(
    `query Mine($filter: MemberFilter) {
      members(filter: $filter, first: 100) {
        spaceId
        space { id type page { name } }
      }
    }`,
    { filter: { memberSpaceId: { is: authorSpaceId } } },
  );
  return (data?.members ?? [])
    .filter((m) => m.space?.type === "DAO" && m.spaceId)
    .map((m) => ({ id: m.spaceId, name: m.space?.page?.name ?? null }));
}

export async function randomEntities({ spaceId, spaceIds, typeId = null, count = 2, withDescription = true } = {}) {
  const pool = (spaceIds ?? (spaceId ? [spaceId] : [])).filter((id) => isId(id));
  if (!pool.length) throw new Error("randomEntities needs at least one space id");
  const scope = isId(typeId) ? `typeId: "${typeId}", ` : "";

  const filterFor = (id) => {
    const f = { spaceIds: { anyEqualTo: id } };
    if (withDescription) f.description = { isNull: false };
    return f;
  };

  // A space is chosen first, then an offset inside it. The obvious approach —
  // one `overlaps` filter across every space and a random offset over the whole
  // population — cannot work: that pool is 8,400+ people and Geo rejects any
  // offset above 1,000, so 88% of them would be unreachable. Sampling per space
  // keeps every space in play and every offset legal.
  const counts = new Map();
  const countOf = async (id) => {
    if (!counts.has(id)) {
      const c = await gql(
        `query Count($filter: EntityFilter) { entitiesConnection(${scope}filter: $filter) { totalCount } }`,
        { filter: filterFor(id) },
      );
      counts.set(id, c?.entitiesConnection?.totalCount ?? 0);
    }
    return counts.get(id);
  };

  const picked = new Map();
  // Bounded, because a small space plus an unlucky streak of repeats should not
  // spin forever — a short sweep is better than a stuck one.
  for (let attempt = 0; picked.size < count && attempt < count * 6; attempt++) {
    const id = pool[Math.floor(Math.random() * pool.length)];
    const total = await countOf(id);
    if (!total) continue;
    const offset = Math.floor(Math.random() * Math.min(total, MAX_OFFSET));
    const d = await gql(
      `query One($filter: EntityFilter, $offset: Int!) {
        entities(${scope}filter: $filter, orderBy: NATURAL, first: 1, offset: $offset) {
          id name description updatedAt spacesIn { id type }
        }
      }`,
      { filter: filterFor(id), offset },
    );
    const e = (d?.entities ?? [])[0];
    if (e?.id && !picked.has(e.id)) {
      picked.set(e.id, {
        id: e.id,
        name: e.name ?? null,
        description: e.description ?? null,
        updatedAt: Number(e.updatedAt) || null,
        spaces: (e.spacesIn ?? []).map((s) => ({ id: s.id, type: s.type })).filter((s) => s.id),
      });
    }
  }
  return [...picked.values()];
}

/**
 * One entity in full: description, typed values, and relations — everything
 * rewind decomposes into checkable facts.
 */
export async function fetchEntity(id) {
  if (!isId(id)) throw new Error(`not a Geo entity id: ${id}`);
  // The ids and data types are selected because an edit cannot be built
  // without them: `Ops.entities.update` needs a property id and the right
  // typed field, and `Ops.relations.update` needs the relation's own id. They
  // used to be fetched and then dropped by the flattening below, which is a
  // cheap mistake to make and an expensive one to debug.
  const data = await gql(
    `{ entity(id: "${id}") {
      id name description spaceIds
      spacesIn { id type page { name } }
      types { id name }
      values(first: 100) { nodes { propertyId property { id name dataTypeName } text date datetime boolean decimal integer float } }
      relations(first: 100) { nodes { id typeId type { id name } toEntity { id name } } }
    } }`,
  );
  const e = data.entity;
  if (!e) return null;
  return {
    id: e.id,
    name: e.name,
    description: e.description ?? null,
    spaceIds: e.spaceIds ?? [],
    /** Spaces this entity lives in, with their governance type. A DAO space
     *  votes on proposals; a PERSONAL space applies edits directly, which is
     *  why nothing unattended may write to one. */
    spaces: (e.spacesIn ?? []).map((s) => ({ id: s.id, type: s.type, name: s.page?.name ?? null })).filter((s) => s.id),
    types: (e.types ?? []).map((t) => t.name).filter(Boolean),
    /** Type ids, kept beside the names because a safety check must compare ids —
     *  "Person" is a label anyone can reuse, the id is the type. */
    typeIds: (e.types ?? []).map((t) => t.id).filter(Boolean),
    values: (e.values?.nodes ?? []).map((v) => ({
      property: v.property?.name ?? null,
      propertyId: v.propertyId ?? v.property?.id ?? null,
      /** Geo's own name for the type — "Text", "Number", "Time"… Which of the
       *  typed columns below carries the value, and which one an edit must set. */
      dataType: v.property?.dataTypeName ?? null,
      // Kept as one field for every existing reader, and alongside the typed
      // columns rather than instead of them: coalescing loses which type it
      // was, and an op has to say.
      value: v.text ?? v.date ?? v.datetime ?? v.boolean ?? v.decimal ?? v.integer ?? v.float ?? null,
      typed: {
        text: v.text ?? null, date: v.date ?? null, datetime: v.datetime ?? null,
        boolean: v.boolean ?? null, decimal: v.decimal ?? null,
        integer: v.integer ?? null, float: v.float ?? null,
      },
    })).filter((v) => v.property && v.value !== null),
    relations: (e.relations?.nodes ?? []).map((r) => ({
      /** The relation's own id — what `Ops.relations.update` addresses. */
      id: r.id ?? null,
      type: r.type?.name ?? null,
      typeId: r.typeId ?? r.type?.id ?? null,
      to: r.toEntity?.name ?? null,
      toId: r.toEntity?.id ?? null,
    })).filter((r) => r.type && r.to),
  };
}
