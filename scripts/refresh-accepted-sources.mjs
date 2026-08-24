#!/usr/bin/env node
// Builds data/accepted-sources.json — every entity in Geo carrying the
// "Source accepted by the space" tag, with its website domain.
//
// This is the registry Armando aligns the fact-checker against: the sources
// the space itself accepts (2026-08-25 call). Publishers, news agencies,
// magazines — and accepted Persons, who have no domain but do have X handles.
//
//     node scripts/refresh-accepted-sources.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registrable } from "../ratings.mjs";

const API = "https://api-testnet.geobrowser.io/graphql";
const ACCEPTED_TAG = "044f2dc2ce504281a69afda8b5285853"; // "Source accepted by the space" (Root space)
const WEBSITE = "eed38e74e67946bf8a42ea3e4f8fb5fb";
const X_PROP = "0d6259784b3c4b57a86fde45c997c73c";

async function gql(query, variables) {
  const res = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json();
  if (body.errors) throw new Error(body.errors[0].message);
  return body.data;
}

const tag = await gql(`{ entity(id: "${ACCEPTED_TAG}") {
  name
  backlinks(first: 1000) { nodes { type { name } fromEntity { id name types { name } spaceIds } } }
} }`);

const seen = new Set();
const tagged = tag.entity.backlinks.nodes
  .filter((n) => n.type.name === "Tags" && n.fromEntity?.name)
  .map((n) => n.fromEntity)
  .filter((e) => !seen.has(e.id) && seen.add(e.id));
console.log(`"${tag.entity.name}": ${tagged.length} tagged entities`);

const domainOf = (url) => {
  try { return registrable(new URL(url).hostname.replace(/^www\./, "")); } catch { return null; }
};

// Websites arrive in id-batches — one call per hundred beats 476 round trips.
const details = new Map();
for (let i = 0; i < tagged.length; i += 100) {
  const ids = tagged.slice(i, i + 100).map((e) => e.id);
  const data = await gql(
    `query($f: EntityFilter) { entities(first: 100, filter: $f) {
      id values(first: 80) { nodes { property { id } text } }
    } }`,
    { f: { id: { in: ids } } },
  );
  for (const e of data.entities ?? []) {
    const vals = e.values?.nodes ?? [];
    details.set(e.id, {
      website: vals.find((v) => v.property.id === WEBSITE)?.text ?? null,
      x: vals.find((v) => v.property.id === X_PROP)?.text ?? null,
    });
  }
}

const sources = tagged.map((e) => {
  const d = details.get(e.id) ?? {};
  const types = [...new Set(e.types.map((t) => t.name))];
  return {
    id: e.id,
    name: e.name,
    types,
    kind: types.includes("Person") ? "person" : "outlet",
    website: d.website ?? null,
    domain: d.website ? domainOf(d.website) : null,
    x: d.x ?? null,
    spaces: e.spaceIds,
  };
});

const domains = [...new Set(sources.map((s) => s.domain).filter(Boolean))].sort();
const outlets = sources.filter((s) => s.kind === "outlet");
const persons = sources.filter((s) => s.kind === "person");
console.log(`outlets: ${outlets.length} (${outlets.filter((s) => !s.domain).length} without a website)`);
console.log(`persons: ${persons.length} (${persons.filter((s) => s.x).length} with an X handle)`);
console.log(`distinct domains: ${domains.length}`);

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "accepted-sources.json");
fs.writeFileSync(OUT, JSON.stringify({
  fetched: new Date().toISOString().slice(0, 10),
  tag: ACCEPTED_TAG,
  tagName: tag.entity.name,
  counts: { entities: sources.length, outlets: outlets.length, persons: persons.length, domains: domains.length },
  domains,
  sources,
}, null, 1));
console.log(`→ ${OUT}`);
