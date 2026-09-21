import { runFactCheck, type ClaimInput } from "../../../pipeline.mjs";
import benchmarkClaims from "../../../claims.json";
import { searchClaims, type GeoClaim } from "../../../geo-claims.mjs";
import { resolveClaim } from "../../../workspace/checks.mjs";
import { plainBody } from "../../../workspace/validation.mjs";
import { authorized, privateHeaders } from "../access";
import { eventStream } from "../stream";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!authorized(req))
    return Response.json(
      { error: "Unlock the workspace to run a check." },
      { status: 401, headers: privateHeaders },
    );
  let body: Record<string, unknown>;
  let claim: ClaimInput;
  try {
    body = plainBody(await req.json());
    if (body.id) {
      const found = (benchmarkClaims as ClaimInput[]).find(
        (c) => c.id === body.id,
      );
      if (!found)
        return Response.json(
          { error: "Benchmark claim not found." },
          { status: 404 },
        );
      claim = found;
    } else claim = await resolveClaim(body);
    if (
      typeof body.language === "string" &&
      /^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(body.language)
    )
      claim = { ...claim, language: body.language };
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Invalid claim." },
      {
        status: (e as { status?: number }).status ?? 400,
        headers: privateHeaders,
      },
    );
  }
  return eventStream(async (send) => {
    const report = await runFactCheck({
      claim,
      env: process.env,
      engineName: body.engine === "claude" ? "claude" : "gemini",
      stanceName: body.stance === "haiku" ? "haiku" : "gemini",
      onProgress: (event) => send("progress", event),
    });
    send("report", report);
  });
}

/** One page of the picker. Small enough to render instantly, big enough that
 *  most searches end on the first one. */
const PAGE = 50;

/** Geo refuses an offset past this — "Pagination argument offset cannot exceed
 *  1000". So the list can be scrolled about a thousand claims deep and then
 *  searching is the only way further down, which the picker has to say rather
 *  than quietly stopping as though it had reached the end of Geo. */
const MAX_OFFSET = 1000;

/**
 * The first page of the unsearched list, cached per warm instance.
 *
 * Only that one is worth holding: it is what every page load asks for, and it
 * changes at the speed the news pipeline publishes. Searches and later pages go
 * straight through — they are already about a second, and caching them would
 * mean holding an unbounded number of queries to save nobody anything.
 */
const GEO_TTL_MS = 5 * 60_000;
let geoCache: { at: number; claims: GeoClaim[] } | null = null;

async function geoClaims(query: string, offset: number): Promise<GeoClaim[]> {
  const cacheable = !query && offset === 0;
  if (cacheable && geoCache && Date.now() - geoCache.at < GEO_TTL_MS)
    return geoCache.claims;
  const claims = await searchClaims({ query, offset, first: PAGE });
  if (cacheable) geoCache = { at: Date.now(), claims };
  return claims;
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  // Both capped before they reach a query: these are the fields a browser
  // controls, and an enormous ILIKE pattern or a deep offset is a slow query
  // waiting to happen.
  const query = (params.get("q") ?? "").slice(0, 120);
  const offset = Math.min(
    Math.max(0, Math.trunc(Number(params.get("offset")) || 0)),
    MAX_OFFSET,
  );
  let claims: GeoClaim[];
  try {
    claims = await geoClaims(query, offset);
  } catch {
    return Response.json(
      { error: "Geo is unavailable. Try again or write a claim.", claims: [] },
      { status: 502, headers: privateHeaders },
    );
  }
  return Response.json(
    {
      authRequired: Boolean(process.env.ACCESS_PASSWORD),
      claims,
      // Whether asking again would return anything, so the picker never has to
      // infer the end of the list from a page that merely came back short.
      more: claims.length === PAGE && offset + PAGE <= MAX_OFFSET,
      depthLimited: offset + PAGE > MAX_OFFSET,
    },
    { headers: privateHeaders },
  );
}
