import { runRewind, type RewindReport } from "../../../rewind.mjs";
import { searchEntities } from "../../../geo-claims.mjs";
import type { ProgressEvent } from "../../../pipeline.mjs";

// A rewind is a bundle of small checks — same long-duration, non-edge needs as
// the claim checker, same shared-password gate over the same live API keys.
export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

function authorized(req: Request): boolean {
  const expected = process.env.ACCESS_PASSWORD;
  if (!expected) return true;
  return req.headers.get("x-access-password") === expected;
}

/** The types the picker can browse — verified live testnet ids (the ones the
 *  SDK docs list are stale). Search with no type crosses everything. */
const TYPE_IDS: Record<string, string> = {
  person: "7ed45f2bc48b419e8e4664d5ff680b0d",
  project: "484a18c5030a499cb0f2ef588ff16d50",
  company: "e059a29e6f6b437bbc15c7983d078c0d",
};

/** Entity picker: GET ?q=<name>&type=person|project|company&offset=N.
 *  Also how the page learns about the gate. */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const q = params.get("q")?.trim() ?? "";
  const typeId = TYPE_IDS[params.get("type") ?? ""] ?? null;
  const offset = Math.min(Math.max(Number(params.get("offset")) || 0, 0), 1000);
  const first = Math.min(Math.max(Number(params.get("first")) || 8, 1), 50);
  let entities: Awaited<ReturnType<typeof searchEntities>> = [];
  if (q || typeId) {
    try {
      entities = await searchEntities({ query: q, first, offset, typeId });
    } catch {
      // Geo being unreachable costs the picker, not the page.
    }
  }
  return Response.json({
    authRequired: Boolean(process.env.ACCESS_PASSWORD),
    entities,
    more: entities.length >= first,
  });
}

export async function POST(req: Request) {
  if (!authorized(req)) {
    return Response.json({ error: "Wrong password." }, { status: 401 });
  }

  let body: { entityId?: string; text?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 });
  }
  // Either a picked Geo entity, or a pasted blob (a bio, a role, a stored
  // description from anywhere) checked as-is.
  const entityId = String(body.entityId ?? "").trim();
  const text = String(body.text ?? "").trim().slice(0, 8000);
  if (!/^[0-9a-f]{32}$/.test(entityId) && text.length < 40) {
    return Response.json({ error: "Pick an entity from the search results, or paste at least a sentence or two to check." }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // Client disconnected mid-run; nothing to recover.
        }
      };
      try {
        const report: RewindReport = await runRewind({
          ...(/^[0-9a-f]{32}$/.test(entityId) ? { entityId } : { text }),
          env: process.env,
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
      "X-Accel-Buffering": "no",
    },
  });
}
