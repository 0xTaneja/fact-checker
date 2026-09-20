import { loadReport, claimReviewExport } from "../../../../integrations/reports.mjs";
import { authorized, privateHeaders } from "../../access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  if (!authorized(req)) return Response.json({ error: "Wrong password." }, { status: 401, headers: privateHeaders });
  const { id } = await context.params;
  const report = loadReport(id, process.env);
  if (!report) return Response.json({ error: "Saved report not found on this server." }, { status: 404, headers: privateHeaders });
  if (new URL(req.url).searchParams.get("format") === "claimreview") {
    try {
      const data = claimReviewExport(report, { baseUrl: process.env.FACTCHECK_PUBLIC_URL });
      return new Response(JSON.stringify(data, null, 2), { headers: { ...privateHeaders, "Content-Type": "application/ld+json",
        "Content-Disposition": `attachment; filename="${report.report_id}.claimreview.json"` } });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "ClaimReview export unavailable." }, { status: 409, headers: privateHeaders });
    }
  }
  return Response.json(report, { headers: privateHeaders });
}
