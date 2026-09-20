import { runFactCheck, type ClaimInput, type ProgressEvent, type Report } from "../../../pipeline.mjs";
// Imported, not read from disk: bundling moves the module away from the file,
// and a runtime read would leave the benchmark picker silently empty.
import benchmarkClaims from "../../../claims.json";
import { searchClaims, type GeoClaim } from "../../../geo-claims.mjs";

// A check runs a minute or so of API calls, so this must not be an edge function
// and needs a long-duration ceiling. 300s works on Hobby with Fluid compute;
// a check that outruns it still streamed progress but has no completed report.
export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * Shared-password gate.
 *
 * The deployment holds live API keys and every check costs real credits, so a
 * public URL without this is an open tab on someone else's bill. When
 * ACCESS_PASSWORD is unset (local dev) the gate is open.
 */
function authorized(req: Request): boolean {
  const expected = process.env.ACCESS_PASSWORD;
  if (!expected) return true;
  return req.headers.get("x-access-password") === expected;
}

export async function POST(req: Request) {
  if (!authorized(req)) {
    return Response.json({ error: "Wrong password." }, { status: 401 });
  }

  let body: {
    claim?: string; date?: string; id?: string; engine?: string; stance?: string; language?: string;
    /** Where the claim was reported, when it came from the Geo picker. Used to
     *  rule the claim's own outlets out as evidence for it. */
    originUrls?: string[];
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  let claim: ClaimInput;
  if (body.id) {
    const found = (benchmarkClaims as ClaimInput[]).find((c) => c.id === body.id);
    if (!found) return Response.json({ error: `No benchmark claim with id "${body.id}".` }, { status: 404 });
    claim = found;
  } else {
    const text = (body.claim ?? "").trim();
    if (text.length < 15) {
      return Response.json({ error: "Give me a full factual statement to check." }, { status: 400 });
    }
    claim = {
      id: `web-${Date.now().toString(36)}`,
      claim: text,
      story_date: body.date?.trim() || null,
      // Sent by the Geo picker, absent for a hand-typed claim. Bounded and
      // type-checked because it reaches a URL parser and a model prompt.
      origin_urls: (Array.isArray(body.originUrls) ? body.originUrls : [])
        .filter((u): u is string => typeof u === "string" && /^https?:\/\//.test(u))
        .slice(0, 8),
      expected: null,
      kind: "adhoc" as const,
    };
  }

  if (typeof body.language === "string" && /^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(body.language)) {
    claim = { ...claim, language: body.language };
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // Client disconnected mid-check; the run finishes but nobody is
          // listening. Nothing to recover.
        }
      };

      try {
        const report: Report = await runFactCheck({
          claim,
          env: process.env,
          engineName: body.engine === "claude" ? "claude" : "gemini",
          stanceName: body.stance === "haiku" ? "haiku" : "gemini",
          onProgress: (e: ProgressEvent) => send("progress", e),
        });
        send("report", report);
      } catch (e) {
        send("failed", { error: e instanceof Error ? e.message : String(e) });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Nginx/proxy buffering would hold progress events until the very end,
      // which defeats the point of streaming a 3-minute job.
      "X-Accel-Buffering": "no",
    },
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
  if (cacheable && geoCache && Date.now() - geoCache.at < GEO_TTL_MS) return geoCache.claims;
  try {
    const claims = await searchClaims({ query, offset, first: PAGE });
    if (cacheable) geoCache = { at: Date.now(), claims };
    return claims;
  } catch {
    // Geo being unreachable costs the picker, not the page — the box still
    // takes a pasted claim.
    return cacheable ? geoCache?.claims ?? [] : [];
  }
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  // Both capped before they reach a query: these are the fields a browser
  // controls, and an enormous ILIKE pattern or a deep offset is a slow query
  // waiting to happen.
  const query = (params.get("q") ?? "").slice(0, 120);
  const offset = Math.min(Math.max(0, Number(params.get("offset")) || 0), MAX_OFFSET);
  const claims = await geoClaims(query, offset);
  return Response.json({
    authRequired: Boolean(process.env.ACCESS_PASSWORD),
    claims,
    // Whether asking again would return anything, so the picker never has to
    // infer the end of the list from a page that merely came back short.
    more: claims.length === PAGE && offset + PAGE <= MAX_OFFSET,
    depthLimited: offset + PAGE > MAX_OFFSET,
  });
}
