import { readTrackRecord, type GraphStats } from "../../../graph.mjs";
import { authorized, privateHeaders } from "../access";

// Reads only — a handful of count-store hits and two indexed lookups — but it
// still dials the database, so no edge runtime and no static caching.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Label counts change at the speed checks run, so per warm instance they are
 *  worth holding — the masthead asks for them on every page load. */
const STATS_TTL_MS = 5 * 60_000;
let statsCache: { at: number; stats: GraphStats } | null = null;

/**
 * GET ?claim=<text>&speaker=<name>&entity=<geo id> — any subset, all optional.
 * With no params it answers just the connection + label counts, which is what
 * the masthead badge wants.
 */
export async function GET(req: Request) {
  if (!authorized(req))
    return Response.json(
      { error: "Unlock the workspace to read shared history." },
      { status: 401, headers: privateHeaders },
    );
  const params = new URL(req.url).searchParams;
  // Bounded before they reach a hash or a query: these are browser-controlled.
  const claimText = (params.get("claim") ?? "").trim().slice(0, 2000) || null;
  const speakerName =
    (params.get("speaker") ?? "").trim().slice(0, 120) || null;
  const entityRaw = params.get("entity") ?? "";
  const entityId = /^[0-9a-f]{32}$/.test(entityRaw) ? entityRaw : null;

  const statsFresh = statsCache && Date.now() - statsCache.at < STATS_TTL_MS;
  const record = await readTrackRecord(
    { claimText, speakerName, entityId, withStats: !statsFresh },
    process.env as Record<string, string | undefined>,
  );
  if (record.connected) {
    if (record.stats) statsCache = { at: Date.now(), stats: record.stats };
    else if (statsCache) record.stats = statsCache.stats;
  }
  return Response.json(record, { headers: privateHeaders });
}
