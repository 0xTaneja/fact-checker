import { integrationStatus, legacyDataStatus } from "../../../integrations/status.mjs";
import { triageClaims } from "../../../integrations/providers.mjs";
import { authorized, privateHeaders } from "../access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: "Wrong password." }, { status: 401, headers: privateHeaders });
  return Response.json({ solutions: integrationStatus(process.env), datasets: legacyDataStatus() }, { headers: privateHeaders });
}

export async function POST(req: Request) {
  if (!authorized(req)) return Response.json({ error: "Wrong password." }, { status: 401, headers: privateHeaders });
  let body;
  try { body = await req.json(); } catch { return Response.json({ error: "Expected JSON." }, { status: 400 }); }
  if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 30000 || !["claimbuster", "lenz"].includes(body.provider)) {
    return Response.json({ error: "Provide text (up to 30,000 characters) and provider claimbuster or lenz." }, { status: 400 });
  }
  return Response.json(await triageClaims(body.text, process.env, { provider: body.provider }), { headers: privateHeaders });
}
