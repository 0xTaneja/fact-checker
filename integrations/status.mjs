import path from "node:path";
import { SOLUTIONS, configured, enabled } from "./catalog.mjs";
import { readSnapshot, readJson, freshness, dataDir, PROJECT } from "./storage.mjs";

export function integrationStatus(env = process.env) {
  const refresh = readJson(path.join(dataDir(env), "refresh-status.json"), {});
  return SOLUTIONS.map((s) => {
    const snapshot = readSnapshot(s.id, env);
    let status;
    if (!enabled(s.id, env)) status = "disabled";
    else if (snapshot) status = "data_available";
    else if (s.kind === "manual") status = "manual_reference";
    else if (s.kind === "export") status = "implemented";
    else if (s.kind === "review") status = s.keys.every((k) => configured(env, k)) ? "configured" : "needs_instance";
    else if (["dataset", "monitoring"].includes(s.kind)) status = s.keys.some((k) => configured(env, k)) ? "ready_to_import" : "needs_access";
    else if (["feed", "directory", "credentials"].includes(s.kind)) status = "needs_refresh";
    else if (s.anonymous || !s.keys.length) status = s.keys.length && s.keys.every((k) => configured(env, k)) ? "configured" : "keyless_available";
    else status = s.keys.every((k) => configured(env, k)) ? "configured" : "needs_key";
    return { ...s, status, missing: s.keys.filter((k) => !configured(env, k)), freshness: snapshot ? freshness(snapshot, ["gigafact", "checkyourfact", "insights", "fullfact"].includes(s.id) ? 1 : 7) : null,
      lastRefresh: refresh[s.id] ?? null,
      ...(s.id === "fullfact" ? { note: "Licensed monitoring export importer; a public Full Fact API contract is not available" } : {}),
      ...(s.id === "veridi" ? { note: "Manual methodology reference and comparison import; no verified public API" } : {}) };
  });
}

export function legacyDataStatus() {
  return ["accepted-sources", "factcheck-publishers", "speaker-record", "ratings", "claimreview"].map((id) => {
    const snapshot = readJson(path.join(PROJECT, "data", `${id}.json${id === "claimreview" ? ".gz" : ""}`));
    return { id, ...freshness(snapshot && { ...snapshot, fetchedAt: snapshot.fetchedAt ?? snapshot.fetched ?? null }, 30),
      generatedAt: snapshot?.generatedAt ?? snapshot?.generated ?? null, sourceSnapshots: snapshot?.sourceSnapshots ?? null };
  });
}
