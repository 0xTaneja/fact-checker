import test from "node:test";
import assert from "node:assert/strict";
import { resolveClaim } from "../workspace/checks.mjs";
import {
  buildCorrection,
  improveWording,
  prepareCorrection,
  PROPERTIES,
} from "../workspace/curation.mjs";
import {
  rewindInput,
  TYPES,
  validDate,
  publicUrl,
} from "../workspace/validation.mjs";
import { consumeEvents } from "../workspace/stream.mjs";
import {
  googleComparison,
  providerComparison,
} from "../workspace/comparisons.mjs";
import {
  hatchetConfig,
  listJobs,
  startJob,
  getJob,
  cancelJob,
} from "../workspace/jobs.mjs";
import { opsJsonReplacer, opsJsonReviver } from "../workspace/ops-json.mjs";

const claimId = "96f859efa1ca4b229372c86ad58b694b",
  spaceId = "c9f267dcb0d270718c2a3c45a64afd32";
const current = {
  id: claimId,
  name: "The observatory opened in 2024.",
  description: null,
  values: [],
  relations: [],
  typeIds: [TYPES.claim],
  spaces: [{ id: spaceId, type: "DAO" }],
};
const source = {
  url: "https://example.org/observatory",
  title: "The observatory opens",
  quote: "The observatory opened on May 4, 2024.",
  stance: "supporting",
  date: "2024-05-04",
};
const draft = {
  entity: current,
  field: "name",
  before: current.name,
  after: "The observatory opened on May 4, 2024.",
  date: "",
  originalDate: "",
  sources: [source],
};
const idHex = (bytes) => Buffer.from(bytes).toString("hex");

test("Geo checks reload the actual claim and keep its ID, date and origins", async () => {
  const resolved = await resolveClaim(
    {
      geoId: claimId,
      claim: "A stale or forged browser claim",
      originUrls: [],
    },
    async (id) => ({
      id,
      claim: current.name,
      story_date: "2024-05-04",
      origin_urls: [source.url],
    }),
  );
  assert.equal(resolved.id, claimId);
  assert.equal(resolved.claim, current.name);
  assert.deepEqual(resolved.origin_urls, [source.url]);
  assert.equal(resolved.story_date, "2024-05-04");
});
test("invalid claim bodies, dates and entity IDs are rejected before any research", async () => {
  for (const value of [
    null,
    [],
    { claim: {} },
    { claim: "short" },
    { claim: "a".repeat(8001) },
    { geoId: "../etc/passwd" },
    { claim: current.name, date: "2024-02-30" },
  ])
    await assert.rejects(resolveClaim(value));
  assert.equal(validDate("2024-02-29"), true);
  assert.equal(validDate("2025-02-29"), false);
  assert.equal(publicUrl("javascript:alert(1)"), null);
  assert.equal(publicUrl("https://user:password@example.org"), null);
});
test("Rewind supports all three kinds and refuses arbitrary workflow input", () => {
  for (const kind of ["claim", "person", "project"])
    assert.deepEqual(
      rewindInput({ kind, entityId: claimId, reviewOnly: false }),
      { kind, entityId: claimId },
    );
  assert.throws(() => rewindInput({ kind: "sweep", entityId: claimId }));
  assert.throws(() => rewindInput({ kind: "person", text: "Too short" }));
});
test("published ratings found through Google retain exact versus related matches", () => {
  const report = {
    fact_checks: [
      {
        foundVia: ["google"],
        publisher: "An editor",
        match: "related",
        rating: "False",
      },
      {
        foundVia: ["datacommons"],
        publisher: "Another editor",
        match: "exact",
        rating: "True",
      },
    ],
  };
  assert.equal(googleComparison(report).exact.length, 0);
  assert.equal(googleComparison(report).related.length, 1);
  const automated = {
    provider_assessments: [
      {
        provider: "lenz",
        status: "ok",
        assessments: [{ claimMatch: "related", originalVerdict: "True" }],
      },
    ],
  };
  assert.equal(providerComparison(automated, "lenz").exact.length, 0);
  assert.equal(providerComparison(automated, "lenz").related.length, 1);
});
test("a correction encodes supporting and opposing arguments linked to cited articles", () => {
  const preview = buildCorrection(
    {
      ...draft,
      sources: [
        source,
        {
          ...source,
          url: "https://example.net/correction",
          stance: "opposing",
        },
      ],
    },
    current,
  );
  assert.equal(preview.changes.length, 3);
  const links = preview.ops.filter((op) => op.type === "createRelation");
  assert.ok(
    links.some((op) => idHex(op.relationType) === PROPERTIES.supporting),
  );
  assert.ok(links.some((op) => idHex(op.relationType) === PROPERTIES.opposing));
  assert.ok(links.some((op) => idHex(op.relationType) === PROPERTIES.sources));
  const rename = preview.ops.find(
    (op) => op.type === "updateEntity" && idHex(op.id) === claimId,
  );
  assert.ok(rename);
  assert.equal(preview.spaces[0].id, spaceId);
});
test("date edits use typed dates, and existing dates cannot silently change underneath a draft", () => {
  const preview = buildCorrection({ ...draft, date: "2024-05-04" }, current);
  const date = preview.ops
    .flatMap((op) => op.set ?? [])
    .find((s) => idHex(s.property) === PROPERTIES.published);
  assert.equal(date.value.type, "datetime");
  assert.equal(date.value.value, "2024-05-04T00:00:00Z");
  assert.throws(
    () =>
      buildCorrection(draft, {
        ...current,
        values: [
          { propertyId: PROPERTIES.published, value: "2024-05-05T12:00:00Z" },
        ],
      }),
    { status: 409 },
  );
});
test("concurrent edits, missing evidence, unsafe URLs and duplicate sources cannot prepare an edit", () => {
  assert.throws(
    () =>
      buildCorrection(draft, {
        ...current,
        name: "Someone else improved this claim.",
      }),
    { status: 409 },
  );
  for (const sources of [
    [],
    [{ ...source, quote: "" }],
    [{ ...source, url: "file:///etc/passwd" }],
    [source, source],
  ])
    assert.throws(() => buildCorrection({ ...draft, sources }, current));
  assert.throws(() =>
    buildCorrection(
      { ...draft, field: "name" },
      { ...current, typeIds: [TYPES.person] },
    ),
  );
});
test("proposal preparation validates current DAO membership and returns unsigned calldata only", async () => {
  let called = false;
  const deps = {
    fetchEntity: async () => current,
    geo: {
      daoSpaces: {
        proposeEdit: async (args) => {
          called = true;
          assert.equal(args.daoSpaceId, spaceId);
          return {
            to: "0x1111",
            calldata: "0x1234",
            proposalId: "proposal",
            cid: "cid",
          };
        },
      },
    },
  };
  await assert.rejects(prepareCorrection(draft, spaceId, {}, deps), {
    status: 503,
  });
  assert.equal(called, false);
  await assert.rejects(
    prepareCorrection(
      draft,
      claimId,
      { REWIND_AUTHOR_SPACE_ID: spaceId },
      deps,
    ),
  );
  assert.equal(called, false);
  const result = await prepareCorrection(
    draft,
    spaceId,
    { REWIND_AUTHOR_SPACE_ID: spaceId },
    deps,
  );
  assert.equal(result.proposal.chainId, 55516);
  assert.equal(result.proposal.data, "0x1234");
  assert.equal(result.proposal.txHash, undefined);
  const personal = {
    ...deps,
    fetchEntity: async () => ({
      ...current,
      spaces: [{ id: spaceId, type: "PERSONAL" }],
    }),
  };
  await assert.rejects(
    prepareCorrection(
      draft,
      spaceId,
      { REWIND_AUTHOR_SPACE_ID: spaceId },
      personal,
    ),
  );
});
test("Geo operation exports preserve SDK byte IDs and typed values losslessly", () => {
  const ops = buildCorrection(draft, current).ops;
  const json = JSON.stringify(ops, opsJsonReplacer);
  assert.ok(json.includes('"$bytes"'));
  assert.deepEqual(JSON.parse(json, opsJsonReviver), ops);
});
function stream(parts) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (const part of parts) c.enqueue(encoder.encode(part));
        c.close();
      },
    }),
  );
}
test("SSE handles split frames, CRLF and heartbeats without dropping progress", async () => {
  const events = [];
  await consumeEvents(
    stream([
      ": heartbeat\r\n\r\nevent: pro",
      'gress\r\ndata: {"message":"Reading"}\r\n\r\nevent: report\ndata: {"claim":"Café"}\n',
      "\n",
    ]),
    (event, data) => events.push([event, data]),
  );
  assert.deepEqual(
    events.map((e) => e[0]),
    ["progress", "report"],
  );
  assert.equal(events[1][1].claim, "Café");
});
test("an interrupted or failed check never turns into a completed report", async () => {
  await assert.rejects(
    consumeEvents(
      stream(['event: progress\ndata: {"message":"Reading"}\n\n']),
      () => {},
    ),
    /before a report arrived/,
  );
  await assert.rejects(
    consumeEvents(
      stream(['event: failed\ndata: {"error":"No search available"}\n\n']),
      () => {},
    ),
    /No search available/,
  );
  await assert.rejects(
    consumeEvents(
      new Response(JSON.stringify({ error: "Unlock workspace" }), {
        status: 401,
      }),
      () => {},
    ),
    /Unlock/,
  );
});

const tenant = "a1111111-1111-4111-8111-111111111111",
  workflowId = "b1111111-1111-4111-8111-111111111111",
  runId = "c1111111-1111-4111-8111-111111111111";
const token = `header.${Buffer.from(JSON.stringify({ sub: tenant, server_url: "https://hatchet.example" })).toString("base64url")}.signature`;
const env = { HATCHET_CLIENT_TOKEN: token, HATCHET_CLIENT_NAMESPACE: "Geo" };
const meta = {
  source: "geo-verification-workspace",
  title: current.name,
  kind: "claim",
  entityId: claimId,
};
const response = (data) =>
  new Response(JSON.stringify(data), {
    headers: { "Content-Type": "application/json" },
  });
test("missing Hatchet configuration has an honest disconnected state", async () => {
  assert.equal(hatchetConfig({}), null);
  assert.equal((await listJobs({})).connected, false);
  assert.throws(
    () => hatchetConfig({ HATCHET_CLIENT_TOKEN: "bad" }),
    /invalid/,
  );
});
test("Hatchet web starts only the registered review workflow, with no proposal or sweep flags", async () => {
  let posted;
  const fake = async (url, options) => {
    if (url.includes("/workflows?"))
      return response({
        rows: [
          { name: "geo_verification-rewind-v1", metadata: { id: workflowId } },
        ],
      });
    if (url.includes("/trigger")) {
      posted = JSON.parse(options.body);
      return response({ run: { metadata: { id: runId }, status: "QUEUED" } });
    }
    return response({ rows: [] });
  };
  const run = await startJob(
    {
      kind: "claim",
      entityId: claimId,
      title: current.name,
      reviewOnly: false,
      propose: true,
    },
    env,
    fake,
  );
  assert.equal(posted.workflowName, "geo_verification-rewind-v1");
  assert.deepEqual(posted.input, { kind: "claim", entityId: claimId });
  assert.equal(run.id, runId);
  await assert.rejects(
    startJob({ kind: "claim", entityId: claimId }, env, async () =>
      response({
        rows: [{ name: "rewind-entity", metadata: { id: workflowId } }],
      }),
    ),
    /not registered|Restart/,
  );
});
test("only this workspace's runs can be opened or cancelled; report extraction respects completion", async () => {
  const record = {
    metadata: { id: runId },
    status: "COMPLETED",
    additionalMetadata: meta,
    output: { report: { claim: current.name }, kind: "claim" },
  };
  const run = await getJob(runId, env, async () => response({ run: record }));
  assert.equal(run.report.claim, current.name);
  const pending = await getJob(runId, env, async () =>
    response({ run: { ...record, status: "RUNNING" } }),
  );
  assert.equal(pending.report, undefined);
  await assert.rejects(
    cancelJob(runId, env, async () =>
      response({ run: { ...record, additionalMetadata: {} } }),
    ),
    { status: 404 },
  );
  let cancelled;
  await cancelJob(runId, env, async (url, options) => {
    if (url.includes("/cancel")) {
      cancelled = JSON.parse(options.body);
      return response({ ids: [runId] });
    }
    return response({ run: { ...record, status: "RUNNING" } });
  });
  assert.deepEqual(cancelled, { externalIds: [runId] });
});

test("wording suggestions keep curator edits and use the original story as dated context", async () => {
  let supplied;
  const edited = "The Lunar Array observatory opened this month in 2024.";
  const result = await improveWording(
    { ...draft, after: edited },
    {},
    {
      fetchEntity: async () => current,
      fetchClaim: async () => ({
        story: "Opening of the Lunar Array observatory",
        story_date: "2024-05-04",
      }),
      generate: async (prompt) => {
        supplied = JSON.parse(prompt.split("DATA:\n")[1]);
        return {
          text: "The Lunar Array observatory opened in May 2024.",
          notes: ["Resolved month from the original dated story."],
          unresolved: [],
        };
      },
    },
  );
  assert.equal(supplied.text, edited);
  assert.equal(supplied.originalText, current.name);
  assert.equal(supplied.originPublicationDate, "2024-05-04");
  assert.equal(supplied.statementDate, "");
  assert.equal(result.text, "The Lunar Array observatory opened in May 2024.");
});
