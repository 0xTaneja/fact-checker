import { runFactCheck, type ClaimInput, type ProgressEvent, type Report } from "../../../pipeline.mjs";
// Imported, not read from disk: bundling moves the module away from the file,
// and a runtime read would leave the benchmark picker silently empty.
import benchmarkClaims from "../../../claims.json";

// A check runs ~2-3 minutes of API calls, so this must not be an edge function
// and needs the long-duration ceiling. Vercel caps this at 300s on Hobby/Pro
// with Fluid compute; a check that outruns it still streamed its progress, and
// the client shows how far it got.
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

  let body: { claim?: string; date?: string; id?: string; engine?: string; stance?: string };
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
      origin_urls: [],
      expected: null,
      kind: "adhoc" as const,
    };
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

export async function GET() {
  return Response.json({
    authRequired: Boolean(process.env.ACCESS_PASSWORD),
    benchmarkClaims: (benchmarkClaims as ClaimInput[])
      .map((c) => ({ id: c.id, claim: c.claim, expected: c.expected ?? null, kind: c.kind ?? null })),
  });
}
