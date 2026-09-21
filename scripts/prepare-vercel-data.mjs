import path from "node:path";
import { fileURLToPath } from "node:url";
import { refreshDatasets } from "../integrations/datasets.mjs";
import { PROJECT, readSnapshot, readJson } from "../integrations/storage.mjs";
import { refreshClaimReview } from "./refresh-claimreview.mjs";
import { refreshAcceptedSources } from "./refresh-accepted-sources.mjs";
import { syncNewsSources } from "./sync-news-sources.mjs";

export const PUBLIC_DATASETS = ["ifcn", "efcsn", "duke", "gigafact", "checkyourfact"];

// A Git deployment starts without ignored local downloads. Fetch only public
// sources before Next traces its runtime files. Never load .env or pass API
// credentials to refresh: building must not spend assessment/search credits.
export async function prepareVercelData({ root = PROJECT, env = process.env, refresh = refreshDatasets,
  archive = refreshClaimReview, accepted = refreshAcceptedSources, sync = syncNewsSources, log = console.log } = {}) {
  if (env.VERCEL === "1" && env.FACTCHECK_DATA_DIR) throw new Error("Leave FACTCHECK_DATA_DIR unset on Vercel so bundled datasets can be read");
  const dataEnv = { FACTCHECK_DATA_DIR: path.join(root, "data", "integrations"), FACTCHECK_FEED_PAGES: "2" };
  sync({ output: path.join(root, "data", "news-worker-sources.json"), log });
  try { await accepted({ root, log }); }
  catch { log("Geo source refresh did not complete; retaining the dated approved-source snapshot."); }
  if (!readJson(path.join(root, "data", "accepted-sources.json"))?.domains?.length)
    throw new Error("Deployment data missing: Geo approved sources. Refresh the source registry and rebuild.");
  const results = await refresh(dataEnv, { ids: PUBLIC_DATASETS, force: true, onProgress: log });
  for (const result of results) if (result.status !== "ok") {
    log(`${result.provider}: refresh did not complete; checking for a previous snapshot`);
  }
  const archiveFile = path.join(root, "data", "claimreview.json.gz");
  try { await archive({ output: archiveFile, log }); }
  catch { log("Data Commons refresh did not complete; checking for a previous snapshot"); }

  const missing = PUBLIC_DATASETS.filter((id) => !readSnapshot(id, dataEnv)?.items?.length);
  const reviews = readJson(archiveFile);
  if (!reviews?.reviews?.length) missing.push("datacommons");
  if (missing.length) throw new Error(`Deployment data missing: ${missing.join(", ")}. Fix the download failure and rebuild; the previous deployment remains available.`);
  log("Public datasets are ready for the deployment bundle. Existing snapshot dates are preserved when a refresh fails.");
  return { datasets: PUBLIC_DATASETS, reviews: reviews.count ?? reviews.reviews.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await prepareVercelData(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
