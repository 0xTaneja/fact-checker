import { fetchEntity, fetchGeoClaim } from "../../../../geo-claims.mjs";
import { GEO_ID } from "../../../../workspace/validation.mjs";
import { privateHeaders } from "../../access";
export const dynamic = "force-dynamic";
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!GEO_ID.test(id))
    return Response.json({ error: "Invalid Geo ID." }, { status: 400 });
  try {
    const [entity, claim] = await Promise.all([
      fetchEntity(id),
      fetchGeoClaim(id),
    ]);
    if (!entity)
      return Response.json({ error: "Geo record not found." }, { status: 404 });
    return Response.json({ entity, claim }, { headers: privateHeaders });
  } catch {
    return Response.json(
      { error: "Geo is unavailable. Please try again." },
      { status: 502, headers: privateHeaders },
    );
  }
}
