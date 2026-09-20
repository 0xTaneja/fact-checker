#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { loadEnv, loadClaims } from "../lib.mjs";
import { integrationStatus, legacyDataStatus } from "../integrations/status.mjs";
import { refreshDatasets, DATASETS } from "../integrations/datasets.mjs";
import { assessWith, triageClaims } from "../integrations/providers.mjs";
import { googleReviews } from "../integrations/reviews.mjs";
import { cofactsReviews } from "../integrations/cofacts.mjs";
import { parseDataset } from "../integrations/parsers.mjs";
import { PROJECT, atomicWrite, saveSnapshot } from "../integrations/storage.mjs";
import { claimReviewExport, loadReport, flushReviews } from "../integrations/reports.mjs";
import { SOLUTIONS } from "../integrations/catalog.mjs";

const env = loadEnv();
const args = process.argv.slice(2);
const command = args[0] ?? "status";
const arg = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const out = (value) => console.log(JSON.stringify(value, null, 2));

if (command === "status") {
  out({ checkedAt: new Date().toISOString(), solutions: integrationStatus(env), legacyData: legacyDataStatus() });
} else if (command === "refresh") {
  const ids = arg("--only")?.split(",") ?? Object.keys(DATASETS);
  if (ids.some((id) => !DATASETS[id])) throw new Error("Unknown dataset in --only");
  const result = await refreshDatasets(env, { ids, force: !args.includes("--due"), onProgress: console.log });
  out(result);
  if (result.some((r) => !["ok", "cached", "needs_access", "unavailable"].includes(r.status))) process.exitCode = 1;
} else if (command === "import") {
  const provider = arg("--provider"), file = arg("--file");
  if (!file || !["insights", "factcheckdatabase", "fullfact", "veridi"].includes(provider)) throw new Error("Usage: import --provider insights|factcheckdatabase|fullfact|veridi --file export.json");
  const bytes = fs.readFileSync(file);
  const rows = parseDataset((file.endsWith(".gz") ? zlib.gunzipSync(bytes) : bytes).toString(), provider);
  if (provider === "veridi") rows.forEach((r) => { r.reviewKind = "manual_comparison"; });
  const saved = saveSnapshot(provider, rows, { sourceUrl: "local import", importedAt: new Date().toISOString() }, env);
  out({ provider, count: saved.count, fetchedAt: saved.fetchedAt });
} else if (command === "probe") {
  const selected = arg("--providers")?.split(",") ?? ["google", "realcheck", "cofacts"];
  const unknown = selected.filter((id) => !SOLUTIONS.some((s) => s.id === id));
  if (unknown.length) throw new Error(`Unknown providers: ${unknown.join(", ")}`);
  const id = arg("--id");
  const claim = id ? loadClaims().find((c) => c.id === id) : {
    id: "integration-smoke", claim: arg("--claim") || "The Great Wall of China is visible from space with the naked eye.",
    language: arg("--language") || undefined, story_date: arg("--date") || undefined,
  };
  if (!claim) throw new Error("Unknown benchmark claim ID");
  const probeEnv = { ...env, FACTCHECK_PROVIDERS: selected.join(","), COFACTS_ALL_LANGUAGES: "true" };
  const results = [];
  for (const provider of selected) {
    console.log(`Probing ${provider}…`);
    if (SOLUTIONS.find((s) => s.id === provider)?.kind === "assessment") results.push(await assessWith(provider, claim, probeEnv, { includeRaw: true }));
    else if (provider === "claimbuster") results.push(await triageClaims(claim.claim, probeEnv));
    else if (["google", "cofacts"].includes(provider)) {
      results.push(provider === "google" ? await googleReviews(claim.claim, probeEnv, { language: claim.language }) : await cofactsReviews(claim, probeEnv, { includeRaw: true }));
    } else results.push({ ...integrationStatus(probeEnv).find((s) => s.id === provider), note: "Use refresh/import for datasets and workflow checks for review/export entries" });
  }
  const report = { at: new Date().toISOString(), claim, results, note: "Integration smoke results; this run does not establish accuracy or independent corroboration" };
  const file = path.join(PROJECT, "results", "integrations", `${Date.now()}.json`);
  atomicWrite(file, JSON.stringify(report, null, 2));
  out(results.map(({ raw, ...r }) => r)); console.log(`Saved ${file}`);
  if (results.some((r) => ["error", "timeout", "access_denied"].includes(r.status))) process.exitCode = 1;
} else if (command === "extract") {
  const text = arg("--text") || (arg("--file") ? fs.readFileSync(arg("--file"), "utf8") : null);
  if (!text) throw new Error("Usage: extract --text 'paragraph' [--provider claimbuster|lenz]");
  out(await triageClaims(text, env, { provider: arg("--provider") || "claimbuster" }));
} else if (command === "export") {
  const report = arg("--file") ? JSON.parse(fs.readFileSync(arg("--file"), "utf8")) : loadReport(arg("--id") || "", env);
  if (!report) throw new Error("Saved report not found");
  out(claimReviewExport(report, { baseUrl: arg("--base-url") || env.FACTCHECK_PUBLIC_URL, author: env.FACTCHECK_REVIEWER_NAME }));
} else if (command === "send-reviews") {
  out(await flushReviews(env));
} else throw new Error("Commands: status, refresh, import, probe, extract, export, send-reviews");
