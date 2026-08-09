import dns from "node:dns"; dns.setDefaultResultOrder("ipv4first");
// Benchmark builder: pull real claims from Geo, stratified by space and age.
// Grabs stories (fresh + old) per space, then their Notable-claims with the
// story's source-article URLs (needed for circularity checks).
//
// The Geo queries themselves live in geo-claims.mjs, shared with the web app's
// "Latest claims on Geo" picker — one definition of what a claim looks like.
import { SPACES, latestStories, claimsOf } from "./geo-claims.mjs";

const out = [];
for (const [slug, id] of Object.entries(SPACES)) {
  // Two windows per space: what just published, and what published months ago.
  for (const [bucket, offset] of [["fresh", 0], ["old", 120]]) {
    for (const story of await latestStories(id, { first: 3, offset })) {
      for (const c of claimsOf(story, slug).slice(0, 3)) {
        out.push({
          claim_id: c.id, claim: c.claim, space: c.space, bucket,
          story: c.story, story_id: c.story_id,
          story_date: c.story_date, origin_urls: c.origin_urls,
        });
      }
    }
  }
}
console.log(JSON.stringify(out, null, 1));
