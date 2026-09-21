import path from "node:path";
import crypto from "node:crypto";
import { PROJECT, readJson } from "./integrations/storage.mjs";
import { sourceHost } from "./source-policy.mjs";

export const GEO_ACCEPTED_TAG = "044f2dc2ce504281a69afda8b5285853";
const WEBSITE = "eed38e74e67946bf8a42ea3e4f8fb5fb",
  X_PROP = "0d6259784b3c4b57a86fde45c997c73c";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
let liveGeo = null,
  inFlight = null,
  lastAttempt = 0,
  refreshError = null;

export function combineSourceRegistries(geo, news) {
  const valid = (data) =>
    Array.isArray(data?.domains) && data.domains.length > 0;
  if (!valid(geo) || !valid(news))
    throw new Error(
      "Approved sources are unavailable. Refresh the Geo and news-worker source snapshots before checking claims.",
    );
  const domains = new Set(
    [...geo.domains, ...news.domains]
      .map((d) => sourceHost(`https://${d}`))
      .filter(Boolean),
  );
  const persons = new Map();
  for (const s of geo.sources ?? []) {
    if (s.kind !== "person" || !s.x) continue;
    const handle = s.x
      .split("/")
      .filter(Boolean)
      .pop()
      ?.replace(/^@/, "")
      .toLowerCase();
    if (handle && /^[a-z0-9_]{1,15}$/.test(handle)) persons.set(handle, s.name);
  }
  if (!domains.size) throw new Error("The approved-source registry is empty.");
  return {
    domains,
    persons,
    metadata: {
      mode: "accepted-only",
      origin: "geo-tags+news-worker",
      domainCount: domains.size,
      personCount: persons.size,
      geoDomainCount: geo.domains.length,
      newsDomainCount: news.domains.length,
      geoFetchedAt: geo.fetchedAt ?? geo.fetched ?? null,
      newsImportedAt: news.importedAt ?? null,
      newsConfigHash: news.configSha256 ?? null,
      version: crypto
        .createHash("sha256")
        .update(
          JSON.stringify([[...domains].sort(), [...persons.keys()].sort()]),
        )
        .digest("hex")
        .slice(0, 16),
      refreshError,
    },
  };
}
export function sourceRegistry() {
  const disk = readJson(path.join(PROJECT, "data", "accepted-sources.json"));
  const diskTime = Date.parse(disk?.fetchedAt ?? disk?.fetched ?? "") || 0;
  const geo =
    liveGeo && Date.parse(liveGeo.fetchedAt) > diskTime ? liveGeo : disk;
  return combineSourceRegistries(
    geo,
    readJson(path.join(PROJECT, "data", "news-worker-sources.json")),
  );
}

// Public Geo data only. Incomplete refreshes never replace the previous list.
export async function fetchGeoAcceptedSources({
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  const gql = async (query, variables) => {
    const res = await fetchImpl("https://api-testnet.geobrowser.io/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: signal ?? AbortSignal.timeout(30_000),
    });
    if (!res.ok)
      throw new Error(`Geo source registry returned HTTP ${res.status}`);
    const body = await res.json();
    if (body.errors?.length || !body.data)
      throw new Error("Geo source registry query failed");
    return body.data;
  };
  const data = await gql(`{ entity(id: "${GEO_ACCEPTED_TAG}") {
    name backlinks(first: 1000) { nodes { type { name } fromEntity { id name types { name } spaceIds } } }
  } }`);
  const links = data.entity?.backlinks?.nodes;
  if (!Array.isArray(links) || links.length >= 1000)
    throw new Error(
      "Geo accepted-source list is missing or exceeds the supported page size",
    );
  const entities = [
    ...new Map(
      links
        .filter((n) => n.type?.name === "Tags" && n.fromEntity?.name)
        .map((n) => [n.fromEntity.id, n.fromEntity]),
    ).values(),
  ];
  if (!entities.length)
    throw new Error("Geo returned an empty accepted-source list");
  const details = new Map();
  for (let i = 0; i < entities.length; i += 100) {
    const ids = entities.slice(i, i + 100).map((e) => e.id);
    const batch = await gql(
      `query($f: EntityFilter) { entities(first: 100, filter: $f) {
      id values(first: 80) { nodes { property { id } text } }
    } }`,
      { f: { id: { in: ids } } },
    );
    if (!Array.isArray(batch.entities) || batch.entities.length !== ids.length)
      throw new Error("Geo returned incomplete source details");
    for (const e of batch.entities) {
      const vals = e.values?.nodes ?? [];
      details.set(e.id, {
        website: vals.find((v) => v.property?.id === WEBSITE)?.text ?? null,
        x: vals.find((v) => v.property?.id === X_PROP)?.text ?? null,
      });
    }
  }
  const sources = entities.map((e) => {
    const d = details.get(e.id),
      types = [...new Set((e.types ?? []).map((t) => t.name))];
    return {
      id: e.id,
      name: e.name,
      types,
      kind: types.includes("Person") ? "person" : "outlet",
      website: d.website,
      domain: sourceHost(d.website),
      x: d.x,
      spaces: e.spaceIds ?? [],
    };
  });
  const domains = [
    ...new Set(sources.map((s) => s.domain).filter(Boolean)),
  ].sort();
  if (!domains.length) throw new Error("Geo returned no accepted domains");
  return {
    fetched: new Date().toISOString().slice(0, 10),
    fetchedAt: new Date().toISOString(),
    tag: GEO_ACCEPTED_TAG,
    tagName: data.entity.name,
    counts: {
      entities: sources.length,
      domains: domains.length,
      outlets: sources.filter((s) => s.kind === "outlet").length,
      persons: sources.filter((s) => s.kind === "person").length,
    },
    domains,
    sources,
  };
}
export async function ensureSourceRegistry({
  now = Date.now(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const current = sourceRegistry(),
    fetched = Date.parse(current.metadata.geoFetchedAt ?? "");
  if (Number.isFinite(fetched) && now - fetched < MAX_AGE_MS) return current;
  if (inFlight) {
    await inFlight;
    return sourceRegistry();
  }
  if (now - lastAttempt < 5 * 60_000) return current;
  lastAttempt = now;
  inFlight = fetchGeoAcceptedSources({
    fetchImpl,
    signal: AbortSignal.timeout(12_000),
  })
    .then((fresh) => {
      liveGeo = fresh;
      refreshError = null;
    })
    .catch(() => {
      refreshError =
        "Live Geo refresh unavailable; using the last saved approved-source list.";
    })
    .finally(() => {
      inFlight = null;
    });
  await inFlight;
  return sourceRegistry();
}
export function acceptedDomainsForSearch(registry) {
  const all = [...registry.domains];
  return all
    .filter(
      (d) => !all.some((parent) => parent !== d && d.endsWith(`.${parent}`)),
    )
    .sort();
}
