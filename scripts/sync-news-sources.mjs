import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { PROJECT, atomicWrite, readJson } from "../integrations/storage.mjs";
import { sourceHost } from "../source-policy.mjs";

export function newsSourceSnapshot(
  text,
  importedAt = new Date().toISOString(),
) {
  const config = parse(text);
  if (!config?.spaces || typeof config.spaces !== "object")
    throw new Error("news-worker spaces.yaml has no spaces");
  const spaces = {};
  for (const [slug, entry] of Object.entries(config.spaces)) {
    const s = entry.sources ?? {};
    // Same inputs as the worker; sitemaps/search queries are not extra trust.
    const urls = [
      ...(s.rss ?? []),
      ...(s.trusted_extra ?? []),
      ...(s.crawler ?? [])
        .filter((c) => c && typeof c === "object" && [1, 2, 3].includes(c.tier))
        .map((c) => c.url),
    ];
    const domains = [...new Set(urls.map(sourceHost).filter(Boolean))].sort();
    spaces[slug] = {
      name: entry.name ?? slug,
      spaceId: entry.onchain?.space_id ?? null,
      domains,
    };
  }
  const domains = [
    ...new Set(Object.values(spaces).flatMap((s) => s.domains)),
  ].sort();
  if (!domains.length)
    throw new Error(
      "news-worker source configuration is empty; refusing to overwrite the snapshot",
    );
  return {
    schemaVersion: 1,
    origin: "news-worker/spaces.yaml",
    importedAt,
    configSha256: crypto.createHash("sha256").update(text).digest("hex"),
    domains,
    spaces,
  };
}
export function syncNewsSources({
  input = process.env.NEWS_WORKER_SOURCES_FILE,
  output = path.join(PROJECT, "data", "news-worker-sources.json"),
  log = console.log,
} = {}) {
  const file =
    input || path.resolve(PROJECT, "..", "news-worker", "spaces.yaml");
  const previous = readJson(output);
  if (!fs.existsSync(file)) {
    if (input || !previous?.domains?.length)
      throw new Error(
        "Cannot read news-worker/spaces.yaml. Set NEWS_WORKER_SOURCES_FILE or include the synced news-worker snapshot in the deployment.",
      );
    log(
      `Using bundled news-worker sources (${previous.domains.length} domains, imported ${previous.importedAt}).`,
    );
    return previous;
  }
  const next = newsSourceSnapshot(fs.readFileSync(file, "utf8"));
  if (next.configSha256 === previous?.configSha256) {
    log(
      `news-worker sources match spaces.yaml (${next.domains.length} domains).`,
    );
    return previous;
  }
  atomicWrite(output, JSON.stringify(next, null, 2) + "\n");
  log(
    `Synced ${next.domains.length} news-worker domains from ${Object.keys(next.spaces).length} spaces.`,
  );
  return next;
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    syncNewsSources({
      input: process.argv[2] || process.env.NEWS_WORKER_SOURCES_FILE,
    });
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
