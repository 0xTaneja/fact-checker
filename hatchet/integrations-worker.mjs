// Separate from Rewind: this worker only downloads data. Starting it cannot
// launch entity sweeps or send Geo proposals or Meedan review messages.
import { hatchet, env } from "./client.mjs";
import { refreshFactcheckData } from "../integrations/maintenance.mjs";

if (!env.HATCHET_CLIENT_TOKEN) throw new Error("HATCHET_CLIENT_TOKEN is required");
const refresh = hatchet.workflow({ name: "factcheck-data-refresh",
  description: "Refresh fact-check datasets and publisher credentials",
  on: { cron: env.FACTCHECK_REFRESH_CRON || "0 2 * * *" } });
refresh.task({ name: "refresh-datasets", retries: 0, executionTimeout: "60m", fn: async () => {
  const result = await refreshFactcheckData(env, { onProgress: console.log });
  if (result.status === "partial") throw new Error("Some dataset refreshes failed; inspect maintenance.json and refresh-status.json");
  return result;
} });
const worker = await hatchet.worker("factcheck-data-worker", { workflows: [refresh], slots: 1 });
console.log(`factcheck data refresh worker: cron ${env.FACTCHECK_REFRESH_CRON || "0 2 * * *"}`);
await worker.start();
