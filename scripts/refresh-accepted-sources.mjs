#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT, atomicWrite } from "../integrations/storage.mjs";
import { fetchGeoAcceptedSources } from "../source-registry.mjs";
import { syncNewsSources } from "./sync-news-sources.mjs";

export async function refreshAcceptedSources({
  root = PROJECT,
  log = console.log,
  fetchImpl,
} = {}) {
  syncNewsSources({
    output: path.join(root, "data", "news-worker-sources.json"),
    log,
  });
  const geo = await fetchGeoAcceptedSources({ fetchImpl });
  atomicWrite(
    path.join(root, "data", "accepted-sources.json"),
    JSON.stringify(geo, null, 1) + "\n",
  );
  log(
    `Refreshed ${geo.domains.length} Geo-tagged source domains; news-worker additions remain separate.`,
  );
  return geo;
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await refreshAcceptedSources();
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
