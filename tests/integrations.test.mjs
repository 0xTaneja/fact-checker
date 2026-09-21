import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assessWith, normalizeAssessment, providerCandidates, triageClaims } from "../integrations/providers.mjs";
import { googleReviews, mergeReviews, normalizeReview, unpackReviews, matchReviews, sameSpeaker, localSpeakerReviews } from "../integrations/reviews.mjs";
import { parseDataset, parseDuke, parseEfcsnProfile, parseGigafact, parseIfcn, parseCheckYourFact } from "../integrations/parsers.mjs";
import { request } from "../integrations/http.mjs";
import { saveSnapshot, readSnapshot, freshness, atomicWrite } from "../integrations/storage.mjs";
import { fetchCachedText } from "../integrations/downloads.mjs";
import { publisherCredentials } from "../integrations/datasets.mjs";
import { claimReviewExport, persistReport, loadReport, queueReview, sendReview, finalizeReport, flushReviews } from "../integrations/reports.mjs";
import { prepareVercelData, PUBLIC_DATASETS } from "../scripts/prepare-vercel-data.mjs";
import { refreshClaimReview } from "../scripts/refresh-claimreview.mjs";
import { enabled } from "../integrations/catalog.mjs";
import { cofactsReviews } from "../integrations/cofacts.mjs";
import { whyNotCounted, demoteToRelated, evidenceVerdict } from "../pipeline.mjs";
import { reportSteps } from "../graph.mjs";

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const claim = { claim: "The moon is made of cheese.", language: "en" };
const review = (overrides = {}) => ({ claim: claim.claim, url: "https://checker.example/review", publisher: "Checker", rating: "False", foundVia: ["google"], ...overrides });
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "factcheck-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { FACTCHECK_DATA_DIR: dir };
}

test("Google paginates, omits an assumed language, and retains results after a later page fails", async () => {
  const calls = [];
  const result = await googleReviews(claim.claim, { FACTCHECK_API_KEY: "private-key" }, { pages: 2, fetchImpl: async (url) => {
    calls.push(new URL(url));
    return calls.length === 1 ? json({ claims: [{ text: claim.claim, claimReview: [{ url: review().url, textualRating: "False", publisher: { name: "Checker", site: "checker.example" } }] }], nextPageToken: "next" }) : json({}, 403);
  } });
  assert.equal(calls[0].searchParams.has("languageCode"), false);
  assert.equal(calls[1].searchParams.get("pageToken"), "next");
  assert.equal(result.status, "partial"); assert.equal(result.reviews.length, 1);
  assert.doesNotMatch(result.error, /private-key/);
});

test("duplicate indexes enrich one ruling while different claims and community replies survive", () => {
  const r = mergeReviews([review(), review({ url: "http://www.checker.example/review?utm_source=feed", foundVia: ["insights"], explanation: "Evidence" }), review({ claim: "Another claim" })]);
  assert.equal(r.length, 2); assert.deepEqual(r[0].foundVia, ["google", "insights"]); assert.equal(r[0].explanation, "Evidence");
  assert.equal(mergeReviews([review({ reviewKind: "community", providerId: "a" }), review({ reviewKind: "community", providerId: "b", rating: "True" })]).length, 2);
});

test("nearby numerical claims are related, never presented as exact prior rulings", () => {
  const matches = matchReviews("Revenue was $58.6 billion in 2025.", [review({ claim: "Revenue was $5.86 billion in 2025." })]);
  assert.equal(matches[0].match, "related");
  assert.equal(sameSpeaker("Donald Trump", "Donald Trump Jr."), false);
  assert.equal(sameSpeaker("Donald Trump", "Melania Trump"), false);
  assert.equal(sameSpeaker("DONALD TRUMP", "Donald Trump"), true);
});

test("Insights JSON-LD and multiline CSV retain the original rating, attribution and provenance", () => {
  const rows = unpackReviews({ dataFeedElement: [{ item: { "@type": "ClaimReview", claimReviewed: claim.claim, url: review().url,
    author: { name: "Checker", url: "https://checker.example" }, itemReviewed: { author: { name: "Speaker" } }, reviewRating: { alternateName: "Half True" } } }] }, "insights");
  assert.equal(rows[0].rating, "Half True"); assert.equal(rows[0].claimant, "Speaker");
  const csv = 'claimReviewed,url,author.name,reviewRating.alternateName,reviewRating.ratingExplanation\r\n"A claim",https://checker.example/r,Checker,False,"Line one\nLine ""two"""';
  assert.equal(parseDataset(csv, "insights")[0].explanation, 'Line one\nLine "two"');
  assert.equal(normalizeReview({ claim: "x", url: "javascript:alert(1)" }, "insights"), null);
});

test("FactCheckDatabase's native export uses link, source, verdict_raw and normalized publication date", () => {
  const input = { claim: claim.claim, link: review().url, source: { name: "Original newsroom", url: "https://checker.example" },
    verdict_raw: "Not supported by evidence", verdict_normalized: "unsupported", published_at_normalized: "2026-01-14T09:22:00Z", language: "en" };
  const rows = unpackReviews([input], "factcheckdatabase");
  assert.equal(rows.length, 1); assert.equal(rows[0].publisher, "Original newsroom");
  assert.equal(rows[0].rating, "Not supported by evidence"); assert.equal(rows[0].reviewDate, "2026-01-14T09:22:00Z");
  assert.equal(unpackReviews([{ ...input, claim: null }], "factcheckdatabase").length, 0);
});

test("Veritier null is unverifiable, and simulated responses never supply evidence", async () => {
  const data = { results: [{ claim: claim.claim, verdict: null, confidence_score: 0, source_urls: ["https://source.example/a"], explanation: "No evidence" }] };
  assert.equal(normalizeAssessment("veritier", claim, data)[0].verdict, "unverifiable");
  const result = await assessWith("veritier", claim, { VERITIER_API_KEY: "key" }, { fetchImpl: async (_, opts) => {
    assert.equal(JSON.parse(opts.body).grounding_mode, "web"); return json({ ...data, is_test: true });
  } });
  assert.equal(result.status, "test_only"); assert.deepEqual(providerCandidates([result]), []);
});

test("Lenz polls the existing task and stops on clarification instead of selecting a different claim", async () => {
  let calls = 0;
  const result = await assessWith("lenz", claim, { LENZ_API_KEY: "key" }, { pollIntervalMs: 0, fetchImpl: async (url, opts) => {
    calls++;
    if (calls === 1) { assert.equal(JSON.parse(opts.body).visibility, "private"); assert.ok(opts.headers["Idempotency-Key"]); return json({ task_id: "task/1" }); }
    assert.match(url, /task%2F1$/); return json({ status: "needs_input", reason: "multi_claim", claims: ["Different claim"] });
  } });
  assert.equal(calls, 2); assert.equal(result.status, "needs_input"); assert.deepEqual(providerCandidates([result]), []);
});

test("Facticity uses its public key API and polls without resubmitting a paid job", async () => {
  const calls = [];
  const result = await assessWith("facticity", { ...claim, story_date: "2026-01-01" }, { FACTICITY_API_KEY: "key" }, { pollIntervalMs: 0, fetchImpl: async (url, opts) => {
    calls.push(url); assert.equal(opts.headers["X-API-KEY"], "key");
    if (calls.length === 1) { assert.equal(JSON.parse(opts.body).mode, "async"); return json({ task_id: "job" }); }
    if (calls.length === 2) return json({ detail: "Task not found" }, 404);
    if (calls.length === 3) return json({ status: "processing" });
    return json({ status: "completed", input: claim.claim, Classification: "False", overall_assessment: "A rock", sources: [
      JSON.stringify({ url: "https://source.example/a", title: "Lunar composition", outcome: "false", summary: "Provider-generated text" }),
      "https://source.example/a", "{broken", JSON.stringify({ url: "javascript:alert(1)" }),
    ] });
  } });
  assert.equal(result.status, "ok");
  assert.equal(calls.filter((u) => u.endsWith("/fact-check")).length, 1);
  assert.equal(calls.length, 4);
  assert.equal(result.assessments[0].verdict, "opposed"); assert.equal(result.assessments[0].sources.length, 1);
  assert.equal(result.assessments[0].sources[0].title, "Lunar composition");
  assert.equal(providerCandidates([result])[0].stance, undefined);
  assert.equal(providerCandidates([result])[0].quote, undefined);
});

test("Factiverse preserves its own label map and passes explicit claims", async () => {
  const result = await assessWith("factiverse", claim, { FACTIVERSE_API_KEY: "token" }, { fetchImpl: async (_, opts) => {
    assert.deepEqual(JSON.parse(opts.body).explicit_claims, [claim.claim]);
    return json({ fact_checks: [{ claim: claim.claim, finalPrediction: 9, labelMap: { 9: "Disputed" }, finalScore: 0.9,
      evidence: [{ url: "https://source.example/a", evidenceSnippet: "A model quote" }] }] });
  } });
  assert.equal(result.assessments[0].originalVerdict, "Disputed");
  assert.equal(result.assessments[0].verdict, null);
  assert.equal(providerCandidates([result])[0].quote, undefined);
  assert.equal(providerCandidates([result])[0].stance, undefined);
});

test("unknown verdicts and broken schemas are not converted to false", async () => {
  assert.equal(normalizeAssessment("realcheck", claim, { verdict: "misleading", confidence: 0 })[0].verdict, null);
  const result = await assessWith("realcheck", claim, {}, { fetchImpl: async () => json({ error: "oops" }) });
  assert.equal(result.status, "error"); assert.equal(result.assessments, undefined);
});

test("Cofacts retains community provenance and excludes removed replies", async () => {
  const result = await cofactsReviews({ claim: "月球是乳酪做的" }, {}, { fetchImpl: async () => json({ data: { ListArticles: { edges: [{ node: {
    id: "article", text: "月球是乳酪做的", articleReplies: [
      { status: "NORMAL", positiveFeedbackCount: 2, negativeFeedbackCount: 1, reply: { id: "reply", text: "不是", type: "RUMOR" } },
      { status: "DELETED", reply: { id: "removed", text: "是", type: "NOT_RUMOR" } },
      { status: "NORMAL", reply: { id: "not-a-claim", text: "Not a claim", type: "NOT_ARTICLE" } },
    ],
  } }] } } }) });
  assert.equal(result.reviews.length, 1); assert.equal(result.reviews[0].reviewKind, "community");
});

test("a short rumor can match a passage in a longer community post without becoming an exact claim match", () => {
  const query = "月球是乳酪做的";
  const rows = matchReviews(query, [review({ claim: `這是一段很長的網路傳言，說${query}。後面还有很多文字提供背景資料以及其他不同的主題內容。` })], 20, { allowPassage: true });
  assert.equal(rows.length, 1); assert.equal(rows[0].match, "related");
});

test("claim triage retains a low-scoring explicitly submitted statement", async () => {
  const result = await triageClaims(claim.claim, { CLAIMBUSTER_API_KEY: "key" }, { fetchImpl: async () => json({ results: [{ text: claim.claim, score: 0.01 }] }) });
  assert.equal(result.claims.length, 1); assert.equal(result.claims[0].checkworthiness, 0.01);
});

test("failed quote verification excludes even an accepted publisher from counting", () => {
  const source = demoteToRelated({ stance: "supporting", quote: "Related background", outlet: { accepted: true }, independent: true });
  assert.equal(whyNotCounted(source), "no verified evidential quote");
  assert.equal(evidenceVerdict(0, 0), "unverifiable");
});

test("snapshot reads notice replacement and invalid updates retain the previous dataset", (t) => {
  const env = temporary(t);
  assert.equal(readSnapshot("insights", env), null);
  saveSnapshot("insights", [review()], {}, env); assert.equal(readSnapshot("insights", env).count, 1);
  assert.throws(() => saveSnapshot("insights", [], {}, env)); assert.equal(readSnapshot("insights", env).count, 1);
  saveSnapshot("insights", [review(), review({ claim: "New claim" })], {}, env); assert.equal(readSnapshot("insights", env).count, 2);
  assert.equal(freshness({ fetchedAt: "2020-01-01" }).status, "stale");
});

test("manual and monitoring records never become professional speaker-history rulings", (t) => {
  const env = temporary(t);
  saveSnapshot("veridi", [review({ claimant: "Example Speaker", reviewKind: "manual_comparison" })], {}, env);
  saveSnapshot("fullfact", [review({ claimant: "Example Speaker", reviewKind: "monitoring" })], {}, env);
  assert.deepEqual(localSpeakerReviews("Example Speaker", env), []);
  assert.equal(normalizeReview(review({ reviewKind: "published" }), "fullfact").reviewKind, "monitoring");
});

test("graph diagnostics retain comparisons without giving related or community claims a professional ruling edge", () => {
  const steps = reportSteps({ claim: claim.claim, supporting: [], opposing: [], context: [], fact_checks: [
    review({ match: "related", reviewKind: "published" }), review({ match: "exact", reviewKind: "community" }),
  ] }, "check-id", "2026-09-13");
  assert.equal(steps.some((s) => s.cypher.includes("MERGE (r:Ruling")), false);
  assert.equal(JSON.parse(steps[0].params.props.diagnostics).fact_checks.length, 2);
});

test("an existing ratings download still checks upstream unless explicitly offline", async (t) => {
  const env = temporary(t), file = path.join(env.FACTCHECK_DATA_DIR, "ratings.csv"); fs.writeFileSync(file, "old"); let calls = 0;
  const downloaded = await fetchCachedText("https://data.example/ratings", file, { fetchImpl: async () => { calls++; return new Response("new"); } });
  assert.equal(downloaded.text, "new"); assert.equal(calls, 1);
  assert.equal((await fetchCachedText("https://data.example/ratings", file, { offline: true })).metadata.offline, true);
  await assert.rejects(fetchCachedText("https://data.example/ratings", file, { fetchImpl: async () => new Response("bad", { status: 500 }) }));
  assert.equal(fs.readFileSync(file, "utf8"), "new");
});

test("certification expires and directory inclusion alone conveys no certification", (t) => {
  const env = temporary(t);
  const rows = parseIfcn({ organizations: [{ name: "Checker", slug: "checker", organization_owner: { website: "Checker.example" }, signatory_status: "Verified Signatory", expired: false }] });
  assert.equal(rows[0].domain, "checker.example"); saveSnapshot("ifcn", rows, {}, env);
  saveSnapshot("efcsn", [{ domain: "checker.example", status: "verified", validUntil: "2020-01-01" }], {}, env);
  const credentials = publisherCredentials("checker.example", env);
  assert.equal(credentials.find((c) => c.provider === "ifcn").verified, true);
  assert.equal(credentials.find((c) => c.provider === "efcsn").verified, false);
  const html = 'Website:</span><a href="https://checker.example">Site</a>Valid Until: </span><span> 13 Jul  2027</span>';
  assert.equal(parseEfcsnProfile(html, "https://members.efcsn.com/organization/checker", Date.parse("2026-01-01")).status, "verified");
});

test("Duke records activity and Gigafact uses the original newsroom and answer", () => {
  const encoded = Buffer.from(JSON.stringify({ places: [{ id: 1, title: "Desk", location: { country: "Country", extra_fields: { url: "https://desk.example", active: "Active" } } }] })).toString("base64");
  const duke = parseDuke(`window.wpgmp.mapdata3 = "${encoded}";`);
  assert.equal(duke[0].scope, "unknown"); assert.equal(duke[0].status, "active"); assert.equal(duke[0].credential, undefined);
  const rows = parseGigafact([{ id: 1, status: "publish", type: "giga-fact-brief", title: { rendered: "Is it true?" }, link: "https://gigafact.org/brief", meta: {
    canonical_url: "https://desk.example/brief", organization_id: 1, answer: "no", content: "<p>Explanation</p>",
  } }], [{ id: 1, title: { rendered: "Original desk" } }]);
  assert.equal(rows[0].publisher, "Original desk"); assert.equal(rows[0].url, "https://desk.example/brief"); assert.equal(rows[0].rating, "no");
});

test("Check Your Fact imports labelled fact checks and never promotes a general parent news article to a ruling", () => {
  const html = '<h1>FACT CHECK: Did an event happen?</h1><p><strong>Verdict: False</strong></p><p>The evidence says otherwise.</p>' +
    '<script type="application/ld+json">{"@type":"NewsArticle","headline":"FACT CHECK: Did an event happen?","publisher":{"name":"The Daily Caller"},"datePublished":"2025-03-11"}</script>';
  const rows = parseCheckYourFact(html, "https://dailycaller.com/fact-check/example");
  assert.equal(rows[0].rating, "False"); assert.equal(rows[0].publisher, "The Daily Caller");
  assert.equal(rows[0].reviewDate, "2025-03-11");
  assert.deepEqual(parseCheckYourFact(html.replaceAll("FACT CHECK:", "BREAKING:"), "https://dailycaller.com/news"), []);
});

test("saved reports export the evidence verdict and queued reviews are idempotent", async (t) => {
  const env = { ...temporary(t), MEEDAN_API_URL: "https://check.example/api", MEEDAN_API_KEY: "secret", MEEDAN_TEAM_ID: "7" };
  const report = { claim: claim.claim, evidence_verdict: "unverifiable", review_required: true, supporting: [], opposing: [], engine: { verdict: "supported" } };
  const saved = persistReport(report, env);
  assert.ok(loadReport(saved.id, env)); assert.equal(loadReport("../../secret", env), null);
  const exported = claimReviewExport(saved.report, { baseUrl: "https://checker.example" });
  assert.equal(exported.reviewRating.alternateName, "Unverifiable (automated)"); assert.deepEqual(exported.citation, []);
  const item = queueReview(saved.report, env); let calls = 0;
  const sent = await sendReview(item, env, { fetchImpl: async (_, options) => {
    calls++; const body = JSON.parse(options.body); assert.equal(body.variables.input.team_id, 7);
    assert.equal(options.headers["X-Check-Token"], "secret"); return json({ data: { createProjectMedia: { project_media: { id: "remote" } } } });
  } });
  assert.equal(sent.status, "ok"); const again = queueReview(saved.report, env); assert.equal(again.remoteId, "remote");
  assert.equal((await sendReview(again, env)).status, "already_sent"); assert.equal(calls, 1);
});

test("HTTP errors redact secrets and non-idempotent submissions are not retried", async () => {
  let calls = 0;
  await assert.rejects(request("https://provider.example/?key=SECRET", { json: { claim: "test" }, headers: { Authorization: "Bearer SECRET" },
    fetchImpl: async (_, opts) => { calls++; assert.equal(opts.redirect, "error"); return new Response("SECRET", { status: 500 }); } }), (e) => !e.message.includes("SECRET"));
  assert.equal(calls, 1);
});

test("a later report cannot silently retry an uncertain Meedan delivery", async (t) => {
  const env = temporary(t), report = persistReport({ claim: claim.claim, evidence_verdict: "unverifiable" }, env).report;
  const item = queueReview(report, env);
  atomicWrite(path.join(env.FACTCHECK_DATA_DIR, "review-queue", `${item.id}.json`), JSON.stringify({ ...item, status: "delivery_unknown" }));
  const again = queueReview(report, env);
  assert.equal(again.status, "delivery_unknown");
  assert.equal((await sendReview(again, env)).status, "delivery_unknown");
});

test("Vercel provides complete downloadable reports without writing an ephemeral saved report or queue", async (t) => {
  const env = { ...temporary(t), VERCEL: "1" };
  const report = finalizeReport({ claim: claim.claim, evidence_verdict: "unverifiable" }, env);
  assert.equal(report.report_storage, "download_only");
  assert.ok(report.report_id); assert.ok(Date.parse(report.checked_at));
  assert.equal(report.review_required, true); assert.equal(report.review_queue.status, "not_persisted");
  assert.equal(loadReport(report.report_id, env), null);
  assert.deepEqual(await flushReviews(env), []);
  assert.deepEqual(fs.readdirSync(env.FACTCHECK_DATA_DIR), []);
});

test("filesystem report finalization retains the queue and download metadata when reopened", (t) => {
  const env = temporary(t);
  const report = finalizeReport({ claim: claim.claim, evidence_verdict: "mixed" }, env);
  const saved = loadReport(report.report_id, env);
  assert.equal(saved.report_storage, "saved"); assert.equal(saved.review_queue.status, "queued");
  assert.deepEqual(saved, report);
});

test("deployment preparation builds ignored public data from scratch without passing provider credentials", async (t) => {
  const root = temporary(t).FACTCHECK_DATA_DIR;
  const result = await prepareVercelData({ root, env: { FACTCHECK_API_KEY: "must-not-be-used", LENZ_API_KEY: "must-not-be-used" }, log: () => {},
    sync: ({ output }) => atomicWrite(output, JSON.stringify({ domains: ["worker.example"] })),
    accepted: async ({ root, ...options }) => {
      assert.deepEqual(Object.keys(options), ["log"]);
      atomicWrite(path.join(root, "data", "accepted-sources.json"), JSON.stringify({ domains: ["geo.example"] }));
    },
    refresh: async (env, options) => {
      assert.deepEqual(Object.keys(env).sort(), ["FACTCHECK_DATA_DIR", "FACTCHECK_FEED_PAGES"]);
      assert.deepEqual(options.ids, PUBLIC_DATASETS);
      for (const id of options.ids) saveSnapshot(id, [review()], {}, env);
      return options.ids.map((provider) => ({ provider, status: "ok" }));
    },
    archive: (options) => refreshClaimReview({ ...options, fetchImpl: async (_, request) => {
      assert.equal(request.headers, undefined);
      return json([{ claimReviewed: claim.claim, url: review().url, reviewRating: { alternateName: "False" } }]);
    } }),
  });
  assert.equal(result.reviews, 1);
});

test("deployment preparation stops an incomplete fresh build and checks Vercel settings before downloading", async (t) => {
  const root = temporary(t).FACTCHECK_DATA_DIR;
  const options = { root, env: {}, log: () => {}, refresh: async () => [], archive: async () => { throw new Error("Unavailable"); },
    sync: ({ output }) => atomicWrite(output, JSON.stringify({ domains: ["worker.example"] })),
    accepted: async ({ root }) => atomicWrite(path.join(root, "data", "accepted-sources.json"), JSON.stringify({ domains: ["geo.example"] })) };
  await assert.rejects(prepareVercelData(options), /Deployment data missing: .*datacommons/);
  await assert.rejects(prepareVercelData({ ...options, env: { VERCEL: "1", ACCESS_PASSWORD: "test", FACTCHECK_DATA_DIR: "/tmp/wrong" } }), /Leave FACTCHECK_DATA_DIR unset/);
});

test("Vercel skips optional account-based assessments unless explicitly selected, even when keys exist", async () => {
  const env = { VERCEL: "1", LENZ_API_KEY: "key", FACTICITY_API_KEY: "key" };
  for (const provider of ["lenz", "facticity"]) {
    const result = await assessWith(provider, claim, env, { fetchImpl: async () => assert.fail("No account API should be called") });
    assert.equal(result.status, "disabled");
  }
  assert.equal(enabled("realcheck", env), true);
  assert.equal(enabled("lenz", { ...env, FACTCHECK_PROVIDERS: "google,lenz" }), true);
});
