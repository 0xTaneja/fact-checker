import { UUID, inputError, rewindInput } from "./validation.mjs";
export const WORKSPACE_WORKFLOW = "verification-rewind-v1";
const origin = "geo-verification-workspace";
const workflowNameFor = (env) => {
  const ns = (env.HATCHET_CLIENT_NAMESPACE ?? "").toLowerCase();
  return `${ns && !ns.endsWith("_") ? `${ns}_` : ns}${WORKSPACE_WORKFLOW}`;
};
export function hatchetConfig(env) {
  if (!env.HATCHET_CLIENT_TOKEN) return null;
  try {
    const claims = JSON.parse(
      Buffer.from(
        env.HATCHET_CLIENT_TOKEN.split(".")[1],
        "base64url",
      ).toString(),
    );
    const base = new URL(env.HATCHET_CLIENT_API_URL || claims.server_url);
    if (!["https:", "http:"].includes(base.protocol) || !UUID.test(claims.sub))
      throw new Error();
    return {
      token: env.HATCHET_CLIENT_TOKEN,
      base: base.href.replace(/\/$/, ""),
      tenant: claims.sub,
    };
  } catch {
    throw inputError(
      "The Hatchet token or API address is invalid. Check the server configuration.",
      503,
    );
  }
}
export function hatchetRequest(env, fetchImpl = fetch) {
  const cfg = hatchetConfig(env);
  if (!cfg)
    throw inputError(
      "Hatchet is not connected. Add HATCHET_CLIENT_TOKEN to use background runs.",
      503,
    );
  return async (path, body) => {
    let res;
    try {
      res = await fetchImpl(
        `${cfg.base}${path.replace(":tenant", cfg.tenant)}`,
        {
          method: body ? "POST" : "GET",
          headers: {
            Authorization: `Bearer ${cfg.token}`,
            "Content-Type": "application/json",
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          redirect: "error",
          signal: AbortSignal.timeout(18000),
        },
      );
    } catch {
      throw inputError(
        body
          ? "Hatchet did not confirm this request. Check background activity before starting another run."
          : "Could not reach Hatchet. Try refreshing activity.",
        502,
      );
    }
    if (!res.ok)
      throw inputError(
        res.status === 401 || res.status === 403
          ? "Hatchet refused access. Check the server token permissions."
          : `Hatchet returned ${res.status}. Refresh activity before trying again.`,
        502,
      );
    return await res.json();
  };
}
function jobOf(row, report) {
  const meta = row.additionalMetadata ?? {};
  return {
    id: row.workflowRunExternalId ?? row.metadata?.id,
    title: meta.title ?? "Background rewind",
    kind: meta.kind ?? "person",
    geoId: meta.entityId,
    status: row.status,
    createdAt: row.createdAt ?? row.metadata?.createdAt,
    error: row.errorMessage
      ? "This run failed. Review its task details in Hatchet before retrying."
      : undefined,
    ...(report ? { report } : {}),
  };
}
export async function listJobs(env, { offset = 0, fetchImpl } = {}) {
  if (!hatchetConfig(env))
    return { connected: false, ready: false, jobs: [], more: false };
  const request = hatchetRequest(env, fetchImpl);
  const workflowName = workflowNameFor(env);
  const workflows = await request(
    `/api/v1/tenants/:tenant/workflows?name=${encodeURIComponent(workflowName)}&limit=100`,
  );
  const workflow = workflows.rows?.find((w) => w.name === workflowName);
  if (!workflow)
    return {
      connected: true,
      ready: false,
      jobs: [],
      more: false,
      note: "Restart the Rewind worker with this version to register the review-only workspace workflow.",
    };
  const params = new URLSearchParams({
    since: new Date(Date.now() - 30 * 86400000).toISOString(),
    only_tasks: "false",
    include_payloads: "false",
    limit: "30",
    offset: String(offset),
    workflow_ids: workflow.metadata.id,
    additional_metadata: `source:${origin}`,
  });
  const data = await request(
    `/api/v1/stable/tenants/:tenant/workflow-runs?${params}`,
  );
  const rows = (data.rows ?? []).filter(
    (r) => r.additionalMetadata?.source === origin,
  );
  return {
    connected: true,
    ready: true,
    jobs: rows.map((row) => jobOf(row)),
    more: (data.rows ?? []).length === 30,
  };
}
export async function getJob(id, env, fetchImpl) {
  if (!UUID.test(id)) throw inputError("Invalid run ID.");
  const data = await hatchetRequest(
    env,
    fetchImpl,
  )(`/api/v1/stable/workflow-runs/${id}`);
  if (data.run?.additionalMetadata?.source !== origin)
    throw inputError(
      "This run does not belong to the verification workspace.",
      404,
    );
  // A one-task workflow returns either the task output directly or keyed by
  // task name, depending on the Hatchet server version.
  const outputs = [
    data.run.output,
    ...Object.values(data.run.output ?? {}),
    ...(data.tasks ?? []).map((t) => t.output),
  ];
  const result = outputs.find(
    (o) =>
      o &&
      typeof o === "object" &&
      o.report &&
      ["claim", "person", "project"].includes(o.kind),
  );
  return jobOf(
    data.run,
    data.run.status === "COMPLETED" ? result?.report : undefined,
  );
}
export async function startJob(value, env, fetchImpl) {
  const input = rewindInput(value);
  if (!input.entityId)
    throw inputError(
      "Choose a Geo record for a background run. Pasted text can be checked in this tab.",
    );
  const request = hatchetRequest(env, fetchImpl);
  const readiness = await listJobs(env, { fetchImpl });
  if (!readiness.ready)
    throw inputError(
      readiness.note ?? "The workspace workflow is not registered in Hatchet.",
      503,
    );
  const title =
    typeof value.title === "string" ? value.title.slice(0, 240) : "Geo record";
  const data = await request(
    "/api/v1/stable/tenants/:tenant/workflow-runs/trigger",
    {
      workflowName: workflowNameFor(env),
      input,
      additionalMetadata: {
        source: origin,
        kind: input.kind,
        title,
        entityId: input.entityId,
      },
    },
  );
  const run = data.run ?? data;
  const id = run.metadata?.id ?? run.workflowRunExternalId;
  if (!UUID.test(id ?? ""))
    throw inputError(
      "Hatchet accepted a request but did not return a run ID. Check activity before starting another run.",
      502,
    );
  return {
    id,
    title,
    kind: input.kind,
    geoId: input.entityId,
    status: run.status ?? "QUEUED",
    createdAt: run.createdAt ?? new Date().toISOString(),
  };
}
export async function cancelJob(id, env, fetchImpl) {
  const run = await getJob(id, env, fetchImpl);
  if (!["RUNNING", "QUEUED"].includes(run.status))
    throw inputError("This run has already finished.", 409);
  await hatchetRequest(env, fetchImpl)(
    "/api/v1/stable/tenants/:tenant/tasks/cancel",
    { externalIds: [id] },
  );
  return { requested: true };
}
