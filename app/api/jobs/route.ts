import {
  listJobs,
  getJob,
  startJob,
  cancelJob,
} from "../../../workspace/jobs.mjs";
import { plainBody } from "../../../workspace/validation.mjs";
import { authorized, privateHeaders } from "../access";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const denied = () =>
  Response.json(
    { error: "Unlock the workspace to manage background runs." },
    { status: 401, headers: privateHeaders },
  );
function failed(e: unknown) {
  return Response.json(
    { error: e instanceof Error ? e.message : "Hatchet request failed." },
    {
      status: (e as { status?: number }).status ?? 502,
      headers: privateHeaders,
    },
  );
}
export async function GET(req: Request) {
  if (!authorized(req)) return denied();
  const params = new URL(req.url).searchParams;
  try {
    return Response.json(
      params.has("id")
        ? await getJob(params.get("id"), process.env)
        : await listJobs(process.env, {
            offset: Math.min(
              1000,
              Math.max(0, Number(params.get("offset")) || 0),
            ),
          }),
      { headers: privateHeaders },
    );
  } catch (e) {
    return failed(e);
  }
}
export async function POST(req: Request) {
  if (!authorized(req)) return denied();
  try {
    const body = plainBody(await req.json());
    if (body.action === "cancel")
      return Response.json(await cancelJob(body.id, process.env), {
        headers: privateHeaders,
      });
    if (body.action !== "start")
      return Response.json(
        { error: "Choose start or cancel." },
        { status: 400 },
      );
    return Response.json(await startJob(body, process.env), {
      status: 202,
      headers: privateHeaders,
    });
  } catch (e) {
    return failed(e);
  }
}
