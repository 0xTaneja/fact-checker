import { loadEnv } from "../lib.mjs";
import { refreshFactcheckData } from "../integrations/maintenance.mjs";

const result = await refreshFactcheckData(loadEnv(), { force: process.argv.includes("--force"),
  ...(process.argv.includes("--integrations-only") ? { legacy: [] } : {}), onProgress: console.log });
console.log(JSON.stringify(result, null, 2));
if (result.status === "partial") process.exitCode = 1;
