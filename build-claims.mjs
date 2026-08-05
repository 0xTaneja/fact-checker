import dns from "node:dns"; dns.setDefaultResultOrder("ipv4first");
// Benchmark builder: pull real claims from Geo, stratified by space and age.
// Grabs stories (fresh + old) per space, then their Notable-claims with the
// story's source-article URLs (needed for circularity checks).
const API = "https://api-testnet.geobrowser.io/graphql";
const NEWS = "e550fe517e904b2c8fffdf13408f5634";
const PUB = "94e43fe8faf241009eb887ab4f999723";
const NOTABLE = "e1371bcda7044396adb7ea7ecc8fe3d4";
const SOURCES = "49c5d5e1679a4dbdbfd33f618f227c94";
const WEB_URL = "412ff593e9154012a43d4c27ec5c68b6";
const SPACES = { crypto: "c9f267dcb0d270718c2a3c45a64afd32", "world-affairs": "89bd89bf28ff8a0963faf92a8c905e20", ai: "41e851610e13a19441c4d980f2f2ce6b", health: "52c7ae149838b6d47ce0f3b2a5974546", "us-politics": "4582fbbee28a16589154f7e36f1ee3c5" };

async function gql(q) {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: q }) });
  const b = await r.json();
  if (b.errors) throw new Error(b.errors[0].message);
  return b.data;
}

async function storiesAt(spaceId, offset, n) {
  const d = await gql(`{ entitiesOrderedByProperty(propertyId: "${PUB}", spaceIds: "${spaceId}", sortDirection: DESC, dataType: "datetime", first: ${n}, offset: ${offset}, filter: { typeIds: { anyEqualTo: "${NEWS}" } }) {
    id name
    values(first: 30) { nodes { property { id } datetime } }
    relations(first: 100) { nodes { type { id } toEntity { id name values(first: 10) { nodes { property { id } text } } } } }
  } }`);
  return d.entitiesOrderedByProperty ?? [];
}

function extract(story, space, bucket) {
  const date = story.values.nodes.find((v) => v.property.id === PUB)?.datetime ?? null;
  const rels = story.relations.nodes;
  const srcUrls = rels.filter((r) => r.type.id === SOURCES).map((r) => r.toEntity?.values?.nodes.find((v) => v.property.id === WEB_URL)?.text).filter(Boolean);
  const claims = rels.filter((r) => r.type.id === NOTABLE && r.toEntity?.name).map((r) => ({ id: r.toEntity.id, text: r.toEntity.name }));
  return claims.slice(0, 3).map((c) => ({ claim_id: c.id, claim: c.text, space, bucket, story: story.name, story_id: story.id, story_date: date, origin_urls: srcUrls.slice(0, 6) }));
}

const out = [];
for (const [slug, id] of Object.entries(SPACES)) {
  for (const [bucket, offset] of [["fresh", 0], ["old", 120]]) {
    const stories = await storiesAt(id, offset, 3);
    for (const s of stories) out.push(...extract(s, slug, bucket));
  }
}
console.log(JSON.stringify(out, null, 1));
