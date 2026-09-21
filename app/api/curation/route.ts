import { fetchEntity } from "../../../geo-claims.mjs";
import {
  buildCorrection,
  improveWording,
  prepareCorrection,
} from "../../../workspace/curation.mjs";
import { plainBody, GEO_ID } from "../../../workspace/validation.mjs";
import { authorized, privateHeaders } from "../access";
import { opsJsonReplacer } from "../../../workspace/ops-json.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
function reply(data: unknown) {
  return new Response(JSON.stringify(data, opsJsonReplacer), {
    headers: { ...privateHeaders, "Content-Type": "application/json" },
  });
}
export async function POST(req: Request) {
  if (!authorized(req))
    return Response.json(
      { error: "Unlock the workspace to review corrections." },
      { status: 401, headers: privateHeaders },
    );
  try {
    const raw = await req.text();
    if (raw.length > 150000)
      return Response.json(
        { error: "This draft is too large." },
        { status: 413 },
      );
    const body = plainBody(JSON.parse(raw));
    if (!GEO_ID.test(body.draft?.entity?.id ?? ""))
      return Response.json(
        { error: "Select a valid Geo record." },
        { status: 400 },
      );
    if (body.action === "suggest")
      return Response.json(await improveWording(body.draft, process.env), {
        headers: privateHeaders,
      });
    if (body.action === "preview")
      return reply(
        buildCorrection(body.draft, await fetchEntity(body.draft.entity.id)),
      );
    if (body.action === "prepare" && body.reviewed === true)
      return reply(
        await prepareCorrection(body.draft, body.spaceId, process.env),
      );
    return Response.json(
      {
        error:
          "Choose preview, suggest, or prepare an explicitly reviewed correction.",
      },
      { status: 400 },
    );
  } catch (e) {
    const status =
      (e as { status?: number }).status ??
      (e instanceof SyntaxError ? 400 : 502);
    return Response.json(
      {
        error:
          status === 502
            ? "Could not complete the Geo request. Your draft is still available; try again later."
            : (e as Error).message,
      },
      { status, headers: privateHeaders },
    );
  }
}
