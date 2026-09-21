import { hatchet, env } from "./client.mjs";
import { rewindEntity } from "./tasks.mjs";
import { rewindInput, TYPES } from "../workspace/validation.mjs";
import { runWorkspaceRewind } from "../workspace/checks.mjs";
import { fetchEntity } from "../geo-claims.mjs";
import { WORKSPACE_WORKFLOW } from "../workspace/jobs.mjs";

// A separate registration prevents older workers that auto-propose from
// receiving web requests. The UI can only start this review-only workflow.
export const workspaceRewind = hatchet.task({
  name: WORKSPACE_WORKFLOW,
  retries: 0,
  executionTimeout: "30m",
  scheduleTimeout: "30m",
  fn: async (value) => {
    const input = rewindInput(value);
    if (!input.entityId)
      throw new Error("Background runs require a Geo record.");
    if (input.kind === "claim") return runWorkspaceRewind(input, env);
    const entity = await fetchEntity(input.entityId);
    const types =
      input.kind === "person" ? [TYPES.person] : [TYPES.project, TYPES.company];
    if (!entity?.typeIds.some((id) => types.includes(id)))
      throw new Error(`Select a ${input.kind} record.`);
    const started = Date.now();
    const result = await rewindEntity.run({
      entityId: input.entityId,
      reviewOnly: true,
    });
    if (!result.aggregate?.facts)
      throw new Error("Rewind finished without an aggregate report.");
    return {
      kind: input.kind,
      report: {
        ...result.aggregate,
        entity,
        timings: { total_ms: Date.now() - started },
      },
    };
  },
});
