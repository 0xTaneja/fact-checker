import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Local preview and browser acceptance use both loopback hostnames.
  allowedDevOrigins: ["localhost", "127.0.0.1"],
  // This repo sits inside a larger workspace; without an explicit root,
  // Turbopack walks up and picks the parent's lockfile.
  turbopack: { root: dirname(fileURLToPath(import.meta.url)) },

  outputFileTracingIncludes: {
    // Files read from disk at runtime rather than imported. Nothing references
    // them statically, so the tracer cannot find them on its own and the
    // deployed function would throw ENOENT on the first check — a failure that
    // never appears locally, because locally the files are simply there.
    "/api/check": [
      "./claims.json",
      // Outlet ratings + the rank-ordered authority list, both read by
      // ratings.mjs. ~9 MB together, well inside the function size limit.
      "./data/ratings.json",
      "./data/authority.txt.gz",
      "./data/tiers.json",
      "./data/accepted-sources.json",
      "./data/news-worker-sources.json",
      "./data/factcheck-publishers.json",
      "./data/speaker-record.json",
      "./data/claimreview.json.gz",
      "./data/euvsdisinfo.json",
      "./data/adfontes.json",
      "./data/integrations/*.json.gz",
      "./data/integrations/refresh-status.json",
    ],
    "/api/integrations": [
      "./data/ratings.json",
      "./data/accepted-sources.json",
      "./data/news-worker-sources.json",
      "./data/factcheck-publishers.json",
      "./data/speaker-record.json",
      "./data/claimreview.json.gz",
      "./data/integrations/*.json.gz",
      "./data/integrations/refresh-status.json",
    ],
  },
  outputFileTracingExcludes: {
    "/*": [
      "./data/integrations/reports/**",
      "./data/integrations/review-queue/**",
      // Local database volumes and retry buffers are never serving assets.
      // The graph module's dynamic disk paths otherwise pull them into traces.
      "./neo4j/data/**",
      "./neo4j/outbox/**",
      "./results/**",
      "./.env*",
      // Input caches belong to the refresh worker, not the serving function.
      "./data/*.csv",
      "./data/*.xlsx",
      "./data/*.meta.json",
      "./data/rsp-*.json",
      "./data/ifcn.txt",
      "./data/ifcn-directory.json",
      "./data/iffy.json",
      "./data/wikidata-outlets.json",
      "./data/pew.json",
      "./data/politifact-speakers.json",
      "./data/allsides.json",
      "./data/verity.json",
      "./data/integrations/*.tmp",
      "./data/integrations/refresh.lock",
    ],
  },
};

// Rewind's claim mode uses the same evidence pipeline as Fact Checker. Keep
// runtime data in every route that now calls it; browser history needs no disk.
nextConfig.outputFileTracingIncludes["/api/rewind"] =
  nextConfig.outputFileTracingIncludes["/api/check"];
nextConfig.outputFileTracingIncludes["/api/curation"] = [
  "./data/ratings.json",
  "./data/authority.txt.gz",
  "./data/tiers.json",
  "./data/accepted-sources.json",
  "./data/news-worker-sources.json",
  "./data/factcheck-publishers.json",
];
nextConfig.outputFileTracingIncludes["/api/workspace"] = [
  "./data/accepted-sources.json",
  "./data/news-worker-sources.json",
];

export default nextConfig;
