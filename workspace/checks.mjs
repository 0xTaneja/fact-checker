import { randomUUID } from "node:crypto";
import { runFactCheck } from "../pipeline.mjs";
import { runRewind } from "../rewind.mjs";
import { fetchEntity, fetchGeoClaim } from "../geo-claims.mjs";
import {
  GEO_ID,
  TYPES,
  inputError,
  plainBody,
  publicUrl,
  validDate,
  rewindInput,
} from "./validation.mjs";

export async function resolveClaim(value, fetchClaim = fetchGeoClaim) {
  const body = plainBody(value);
  if (body.geoId != null) {
    if (!GEO_ID.test(body.geoId)) throw inputError("Invalid Geo claim ID.");
    const selected = await fetchClaim(body.geoId);
    if (!selected) throw inputError("This Geo claim was not found.", 404);
    // The current record, including its provenance, wins over client-supplied text.
    return {
      id: selected.id,
      claim: selected.claim,
      story_date: selected.story_date,
      origin_urls: selected.origin_urls,
      kind: "geo",
      expected: null,
    };
  }
  const claim = typeof body.claim === "string" ? body.claim.trim() : "";
  if (claim.length < 15 || claim.length > 8000)
    throw inputError(
      "Enter a factual statement between 15 and 8,000 characters.",
    );
  if (body.date && !validDate(body.date))
    throw inputError("Use a valid date in YYYY-MM-DD format.");
  return {
    id: `web-${randomUUID()}`,
    claim,
    story_date: body.date || null,
    expected: null,
    kind: "adhoc",
    origin_urls: (Array.isArray(body.originUrls) ? body.originUrls : [])
      .map(publicUrl)
      .filter(Boolean)
      .slice(0, 8),
  };
}

export async function runWorkspaceRewind(value, env, onProgress) {
  const input = rewindInput(value);
  if (input.kind === "claim") {
    const claim = await resolveClaim(
      input.entityId ? { geoId: input.entityId } : { claim: input.text },
    );
    return {
      kind: "claim",
      report: await runFactCheck({ claim, env, onProgress }),
    };
  }
  if (input.entityId) {
    const entity = await fetchEntity(input.entityId);
    if (!entity) throw inputError("This Geo record was not found.", 404);
    const allowed =
      input.kind === "project"
        ? [TYPES.project, TYPES.company]
        : [TYPES.person];
    if (!entity.typeIds.some((id) => allowed.includes(id)))
      throw inputError(`Select a ${input.kind} record.`);
  }
  return {
    kind: input.kind,
    report: await runRewind({ ...input, env, onProgress }),
  };
}
