import { searchEntities } from "../../../geo-claims.mjs";
import { runWorkspaceRewind } from "../../../workspace/checks.mjs";
import { rewindInput, TYPES } from "../../../workspace/validation.mjs";
import { authorized, privateHeaders } from "../access";
import { eventStream } from "../stream";
export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const q = (params.get("q") ?? "").trim().slice(0, 120);
  const typeId = TYPES[params.get("type") as keyof typeof TYPES] ?? null;
  const offset = Math.min(
    Math.max(Math.trunc(Number(params.get("offset")) || 0), 0),
    1000,
  );
  const first = Math.min(
    Math.max(Math.trunc(Number(params.get("first")) || 12), 1),
    50,
  );
  try {
    const entities =
      q || typeId
        ? await searchEntities({ query: q, first, offset, typeId })
        : [];
    return Response.json(
      {
        entities,
        more: entities.length >= first && offset + first <= 1000,
        depthLimited: offset + first > 1000,
      },
      { headers: privateHeaders },
    );
  } catch {
    return Response.json(
      { error: "Geo is unavailable. Please try again.", entities: [] },
      { status: 502, headers: privateHeaders },
    );
  }
}
export async function POST(req: Request) {
  if (!authorized(req))
    return Response.json(
      { error: "Unlock the workspace to run Rewind." },
      { status: 401, headers: privateHeaders },
    );
  let input;
  try {
    input = rewindInput(await req.json());
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Invalid request." },
      { status: 400 },
    );
  }
  return eventStream(async (send) => {
    const result = await runWorkspaceRewind(
      input,
      process.env,
      (event: unknown) => send("progress", event),
    );
    send("report", result.report);
  });
}
