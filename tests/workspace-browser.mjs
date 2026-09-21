// Deterministic UI acceptance checks. API calls are intercepted: this never
// spends provider credits, starts real jobs, or submits Geo proposals.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SOLUTIONS } from "../integrations/catalog.mjs";

const base = process.env.WORKSPACE_TEST_URL ?? "http://127.0.0.1:3100";
const artifacts =
  process.env.WORKSPACE_TEST_ARTIFACTS ?? "/tmp/geo-workspace-ui";
fs.mkdirSync(artifacts, { recursive: true });
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ??
  [
    "/root/.cache/ms-playwright/chromium-1134/chrome-linux/chrome",
    "/root/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome",
  ].find((p) => fs.existsSync(p));
const browser = await chromium.launch({
  headless: true,
  executablePath,
  args: ["--no-sandbox", "--disable-background-networking"],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1100 },
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const claimId = "96f859efa1ca4b229372c86ad58b694b",
  personId = "7ed45f2bc48b419e8e4664d5ff680b0d",
  projectId = "484a18c5030a499cb0f2ef588ff16d50";
const spaceId = "c9f267dcb0d270718c2a3c45a64afd32",
  jobId = "c1111111-1111-4111-8111-111111111111";
const claim = {
  id: claimId,
  claim: "The Lunar Array observatory opened in May 2024.",
  story: "A new chapter for the observatory",
  story_id: projectId,
  story_date: "2024-05-04",
  origin_urls: ["https://origin.example/announcement"],
};
const entity = {
  id: claimId,
  name: claim.claim,
  description: null,
  typeIds: [claimId],
  types: ["Claim"],
  spaces: [{ id: spaceId, type: "DAO" }],
  spaceIds: [spaceId],
  values: [],
  relations: [],
};
const people = {
  id: personId,
  name: "Morgan Ellis",
  description: "Morgan Ellis has led the Lunar Array observatory since 2024.",
  typeIds: [personId],
  types: ["Person"],
  spaces: entity.spaces,
  spaceIds: [spaceId],
  values: [],
  relations: [],
};
const project = {
  ...people,
  id: projectId,
  name: "Lunar Array",
  description: "Lunar Array is an observatory that opened in May 2024.",
  typeIds: [projectId],
  types: ["Project"],
};
const makeSource = (url, stance, quote) => ({
  url,
  title:
    stance === "supporting"
      ? "The observatory opens its doors"
      : stance === "opposing"
        ? "A different date in the record"
        : "About the observatory",
  via: "tavily",
  modality: "official",
  date: "2024-05-04",
  extracted_via: "article",
  stance,
  quote,
  independent: true,
  outlet: {
    accepted: stance !== "context",
    reliability: { score: 85, label: "High", basis: "rated" },
    bias: { label: "center", basis: "rated" },
  },
});
const report = {
  report_id: "ui-report-claim",
  checked_at: "2026-09-20T12:00:00Z",
  claim_id: claimId,
  claim: claim.claim,
  story_date: claim.story_date,
  evidence_verdict: "supported",
  disagreement: false,
  one_sided: null,
  source_policy: {
    mode: "accepted-only",
    contextMode: "open",
    origin: "geo-tags+news-worker",
    domainCount: 300,
    geoDomainCount: 283,
    newsDomainCount: 225,
    personCount: 63,
    geoFetchedAt: "2026-09-21T09:00:00Z",
    newsImportedAt: "2026-09-21T09:00:00Z",
    version: "fixture",
    newsConfigHash: "fixture",
    research: {
      target: 3,
      attempted: 3,
      excluded: 1,
      duplicates: 0,
      budgetSkipped: 0,
      eligibleSources: 2,
      stopReason: "search_limit",
      rounds: [
        { round: 1, found: 3, searchErrors: [] },
        { round: 2, found: 0, searchErrors: [] },
        { round: 3, found: 0, searchErrors: [] },
      ],
    },
  },
  engine: {
    name: "gemini",
    verdict: "supported",
    rationale: "Two independent sources state when the observatory opened.",
  },
  timings: { total_ms: 42000, stages: {} },
  supporting: [
    makeSource(
      "https://research.example/first",
      "supporting",
      "The Lunar Array observatory opened on May 4, 2024.",
    ),
    makeSource(
      "https://archive.example/second",
      "supporting",
      "The observatory’s opening ceremony took place in May 2024.",
    ),
  ],
  opposing: [],
  context: [
    makeSource(
      "https://context.example/history",
      "context",
      "The observatory supports research into nearby star systems.",
    ),
  ],
  unread: [],
  irrelevant: [],
  stance_failed: [],
  dropped_posts: [],
  retrieval: { found: 3, kept: 3, perArm: [] },
  quote_integrity: { shown: 3, dropped: 0, repaired: 0, demoted: 0 },
  fact_checks: [
    {
      publisher: "Science Review",
      claim: claim.claim,
      rating: "True",
      match: "exact",
      foundVia: ["google"],
      url: "https://reviews.example/check",
      reviewDate: "2024-05-05",
    },
  ],
  fact_check_statuses: [{ provider: "google", status: "ok" }],
  provider_assessments: ["lenz", "facticity"].map((provider) => ({
    provider,
    status: "ok",
    assessments: [
      {
        claim: claim.claim,
        claimMatch: "exact",
        originalVerdict: provider === "lenz" ? "True" : "Supported",
        confidence: 0.9,
        confidenceScale: "0–1",
        explanation: "The cited reports describe the opening in May 2024.",
        sources: [{ url: "https://research.example/first" }],
      },
    ],
  })),
  about: {
    incident: "the opening of an observatory",
    product: null,
    entities: [
      {
        name: "Lunar Array",
        kind: "project",
        role: "Observatory",
        site: null,
        x: null,
        statement: null,
      },
    ],
  },
  speaker: null,
  review_required: false,
  stance_model: "gemini",
  fact_checks_error: null,
};
const rewindReport = {
  entity: people,
  checked_at: "2026-09-20",
  facts: [
    {
      property: "description (role)",
      stored: people.description,
      statement: people.description,
      verdict: "outdated",
      confidence: 0.94,
      rationale: "A newer announcement names a successor.",
      proposed_fix:
        "Morgan Ellis led the Lunar Array observatory from 2024 to August 2026.",
      sources: [
        {
          url: "https://research.example/leadership",
          title: "A new director for Lunar Array",
          quote: "Morgan Ellis stepped down as director in August 2026.",
          date: "2026-08-20",
          stance: "supersedes",
          outlet: null,
        },
      ],
    },
  ],
  tally: { accurate: 0, outdated: 1, wrong: 0, unverifiable: 0, unchecked: 0 },
  timings: { total_ms: 17000 },
  quote_integrity: { shown: 1, repaired: 0, dropped: 0 },
};
let gate = false,
  streamDelay = 220,
  brokenStream = false,
  unavailableGeo = false,
  geoChecks = 0,
  rewinds = [],
  starts = 0,
  curationCalls = [],
  proposalCalls = 0;
const json = (route, body, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
await page.route("**/api/**", async (route) => {
  const request = route.request(),
    url = new URL(request.url()),
    pathname = url.pathname;
  const body = request.method() === "POST" ? request.postDataJSON() : null;
  const unlocked =
    !gate || request.headers()["x-access-password"] === "test-password";
  if (pathname === "/api/workspace")
    return json(route, {
      authRequired: gate,
      unlocked,
      hatchet: true,
      proposals: true,
      research: true,
      search: true,
      extraction: true,
      sourceApproval: report.source_policy,
      providerMode: "evidence",
    });
  if (pathname.startsWith("/api/claims/")) {
    const id = pathname.split("/").at(-1);
    return json(route, {
      entity: id === personId ? people : id === projectId ? project : entity,
      claim: id === claimId ? claim : null,
    });
  }
  if (pathname === "/api/check" && request.method() === "GET")
    return unavailableGeo
      ? json(
          route,
          { error: "Geo is unavailable. Try again or write a claim." },
          502,
        )
      : json(route, { claims: [claim], more: false, depthLimited: false });
  if (
    pathname === "/api/check" ||
    (pathname === "/api/rewind" && request.method() === "POST")
  ) {
    if (!unlocked) return json(route, { error: "Unlock the workspace." }, 401);
    if (pathname === "/api/check" && body.geoId) {
      assert.equal(body.geoId, claimId);
      geoChecks++;
    }
    if (pathname === "/api/rewind") rewinds.push(body.kind);
    const selected =
      pathname === "/api/check" || body.kind === "claim"
        ? report
        : {
            ...rewindReport,
            entity: body.kind === "project" ? project : people,
          };
    const stream =
      'event: progress\ndata: {"phase":"retrieval","message":"Reading independent evidence…","ms":200}\n\n' +
      (brokenStream
        ? ""
        : `event: report\ndata: ${JSON.stringify(selected)}\n\n`);
    await new Promise((resolve) => setTimeout(resolve, streamDelay));
    return route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: stream,
    });
  }
  if (pathname === "/api/rewind")
    return json(route, {
      entities: [url.searchParams.get("type") === "project" ? project : people],
      more: false,
    });
  if (pathname === "/api/curation") {
    curationCalls.push(body.action);
    if (body.action === "suggest")
      return json(route, {
        text: "The Lunar Array observatory opened on May 4, 2024.",
        notes: ["Replaced the month-only date using the cited passage."],
        unresolved: [],
      });
    if (body.action === "prepare") proposalCalls++;
    return json(route, {
      entityId: claimId,
      network: "Geo testnet",
      changes: [
        { field: "Claim wording" },
        {
          field: "Supporting argument and source",
          url: "https://research.example/first",
        },
      ],
      spaces: entity.spaces,
      ops: [{ type: "updateEntity", id: { $bytes: claimId } }],
      evidenceNote: "Curator review is required.",
    });
  }
  if (pathname === "/api/jobs") {
    if (body?.action === "start") {
      starts++;
      return json(
        route,
        {
          id: jobId,
          status: "QUEUED",
          kind: body.kind,
          title: "Lunar Array",
          geoId: projectId,
          createdAt: "2026-09-20",
        },
        202,
      );
    }
    if (url.searchParams.has("id"))
      return json(route, {
        id: jobId,
        title: "Lunar Array",
        kind: "project",
        status: "COMPLETED",
        geoId: projectId,
        createdAt: "2026-09-20",
        report: { ...rewindReport, entity: project },
      });
    return json(route, {
      connected: true,
      ready: true,
      jobs: starts
        ? [
            {
              id: jobId,
              title: "Lunar Array",
              kind: "project",
              status: "COMPLETED",
              geoId: projectId,
              createdAt: "2026-09-20",
            },
          ]
        : [],
      more: false,
    });
  }
  if (pathname === "/api/integrations")
    return json(route, {
      solutions: SOLUTIONS.map((s, i) => ({
        ...s,
        status: i % 3 ? "configured" : "needs_key",
        missing: i % 3 ? [] : s.keys,
        freshness: ["feed", "dataset", "credentials", "directory"].includes(
          s.kind,
        )
          ? { status: "fresh", fetchedAt: "2026-09-20", count: 200 }
          : null,
      })),
      datasets: [],
    });
  if (pathname === "/api/graph") return json(route, { connected: false });
  throw new Error(`Unmocked API request: ${request.method()} ${pathname}`);
});
async function visible(locator) {
  await locator.waitFor({ state: "visible", timeout: 12000 });
}
async function screenshot(name) {
  await page.evaluate(() => document.fonts.ready);
  await noOverflow();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(80);
  await page.screenshot({
    path: path.join(artifacts, name),
    fullPage: true,
    animations: "disabled",
  });
}
async function noOverflow() {
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
    true,
    `Horizontal overflow on ${page.url()}`,
  );
}
try {
  await page.goto(base);
  await visible(
    page.getByRole("heading", { name: "Your verification workspace." }),
  );
  await visible(page.getByText("Workspace ready", { exact: true }));
  await screenshot("01-overview-desktop.png");
  await noOverflow();
  await page.keyboard.press("Control+k");
  assert.equal(
    await page
      .getByRole("textbox", { name: "Search the claim library" })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await page
    .getByRole("textbox", { name: "Search the claim library" })
    .fill("Lunar");
  await page
    .getByRole("textbox", { name: "Search the claim library" })
    .press("Enter");
  await page.waitForURL("**/claims?q=Lunar");
  await visible(page.getByRole("heading", { name: claim.claim }));
  assert.equal(
    await page
      .getByRole("searchbox", { name: "Search claims in Geo" })
      .inputValue(),
    "Lunar",
  );
  await screenshot("11-claim-library-desktop.png");
  await page.getByRole("link", { name: "Check claim", exact: false }).click();
  await visible(page.getByText("Existing Geo claim", { exact: true }));
  streamDelay = 1300;
  await page.getByRole("button", { name: "Check claim", exact: true }).click();
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  await visible(
    page.getByRole("link", { name: /The Lunar Array observatory opened/ }),
  );
  assert.equal(
    new URL(page.url()).pathname,
    "/activity",
    "A finishing check must not navigate away from the user's current page",
  );
  await page
    .getByRole("link", { name: /The Lunar Array observatory opened/ })
    .click();
  streamDelay = 220;
  await visible(page.getByRole("region", { name: "Fact check report" }));
  assert.equal(geoChecks, 1);
  assert.equal(await page.locator(".verdict-card").count(), 4);
  await page.evaluate(() => document.fonts.ready);
  const verdictHeadingTops = await page
    .locator(".verdict-grid .verdict-card h3")
    .evaluateAll((headings) =>
      headings.map((heading) => heading.getBoundingClientRect().top),
    );
  assert.ok(
    Math.max(...verdictHeadingTops) - Math.min(...verdictHeadingTops) < 2,
    "The three comparison verdicts must align on the same row",
  );
  await visible(
    page.getByText(
      "Ratings belong to the publishers. Google indexes their reviews.",
    ),
  );
  await page.getByRole("button", { name: "Opposing", exact: false }).click();
  await visible(page.getByRole("heading", { name: "No sources in this view" }));
  await page.getByRole("button", { name: "All sources", exact: false }).click();
  await visible(page.getByRole("region", { name: "Approved-source research" }));
  await visible(
    page.getByText(
      /300 approved domains · 3 search passes · 2 sources counted/,
    ),
  );
  await visible(
    page.getByText(/Context can include other websites, X posts and Reddit/),
  );
  await screenshot("02-fact-check-desktop.png");
  assert.equal(
    await page
      .getByRole("link", { name: "Evidence explorer", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await page
      .getByRole("group", { name: "Claim connected to its sources" })
      .count(),
    0,
  );
  await page
    .getByRole("button", { name: /Evidence graph.*Explore connections/ })
    .click();
  await visible(
    page.getByRole("group", { name: "Claim connected to its sources" }),
  );
  await page
    .getByRole("button", { name: "Inspect source archive.example" })
    .focus();
  await page.keyboard.press("Enter");
  assert.equal(
    await page
      .getByRole("button", { name: "Inspect source archive.example" })
      .getAttribute("aria-pressed"),
    "true",
  );
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await noOverflow();
  await page.getByRole("button", { name: "Reset graph zoom" }).click();
  await page
    .getByRole("group", { name: "Connection filters" })
    .getByRole("button", { name: "Counted", exact: true })
    .click();
  assert.equal(await page.locator(".map-source").count(), 2);
  await page
    .getByRole("group", { name: "Connection filters" })
    .getByRole("button", { name: "Opposing", exact: true })
    .click();
  await visible(
    page.getByText("No connections match this filter.", { exact: true }),
  );
  await page
    .getByRole("group", { name: "Connection filters" })
    .getByRole("button", { name: "All connections", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Inspect source context.example" })
    .click();
  await visible(
    page
      .locator(".map-inspector")
      .getByText(/Background or unrelated material/),
  );
  assert.equal(
    await page
      .locator(".map-inspector")
      .getByText("Approved source", { exact: true })
      .count(),
    0,
  );
  await screenshot("14-report-graph-desktop.png");
  await page
    .getByRole("button", { name: /Evidence graph.*Close graph/ })
    .click();
  assert.equal(
    await page
      .getByRole("group", { name: "Claim connected to its sources" })
      .count(),
    0,
  );
  assert.ok(
    await page
      .locator(".finding > p")
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize) >= 18),
  );
  assert.ok(
    await page
      .locator(".verdict-grid .provider-verdict")
      .nth(1)
      .locator(":scope > p")
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize) >= 15),
  );
  await page.getByLabel("Comparison 3 provider").selectOption("realcheck");
  await visible(page.getByRole("heading", { name: "Not run", exact: true }));
  await page.getByLabel("Comparison 3 provider").selectOption("lenz");
  await page.locator(".evidence-entry > summary").first().click();
  await visible(
    page.getByRole("button", { name: "Add to claim review" }).first(),
  );
  await screenshot("12-evidence-expanded-desktop.png");
  const savedReportUrl = page.url();
  await page
    .getByRole("link", { name: "New verification", exact: true })
    .click();
  await visible(page.getByLabel("Claim to check"));
  assert.equal(await page.getByLabel("Claim to check").inputValue(), "");
  assert.equal(
    await page.getByRole("region", { name: "Fact check report" }).count(),
    0,
  );
  await screenshot("13-intake-desktop.png");
  await page.goto(savedReportUrl);
  await page.reload();
  await visible(page.getByRole("region", { name: "Fact check report" }));
  await page.getByRole("button", { name: "Improve this claim" }).click();
  await visible(
    page.getByRole("heading", { name: "Improve this claim", exact: true }),
  );
  await page
    .getByLabel("Proposed wording", { exact: true })
    .fill("The Lunar Array observatory opened on May 4, 2024.");
  await page
    .getByLabel("Statement publication date", { exact: true })
    .fill("2024-05-04");
  await page.getByRole("button", { name: "Suggest clearer wording" }).click();
  await visible(page.getByRole("button", { name: "Apply suggestion" }));
  await page.getByRole("button", { name: "Apply suggestion" }).click();
  await page.getByRole("button", { name: "Preview Geo changes" }).click();
  await visible(page.getByRole("heading", { name: "Proposed changes" }));
  assert.equal(
    await page
      .getByRole("button", { name: "Prepare proposal", exact: true })
      .isDisabled(),
    true,
  );
  await screenshot("03-review-desktop.png");
  await page.reload();
  await visible(page.getByLabel("Proposed wording", { exact: true }));
  assert.equal(
    await page.getByLabel("Proposed wording", { exact: true }).inputValue(),
    "The Lunar Array observatory opened on May 4, 2024.",
  );
  assert.equal(
    await page
      .getByLabel("Statement publication date", { exact: true })
      .inputValue(),
    "2024-05-04",
  );
  await page.getByRole("link", { name: "Rewind", exact: true }).click();
  await page.getByRole("button", { name: /Morgan Ellis/ }).click();
  await page.getByRole("button", { name: "Start rewind", exact: true }).click();
  await visible(page.getByRole("region", { name: "Rewind report" }));
  await screenshot("04-rewind-desktop.png");
  const savedRewindUrl = page.url();
  await page.getByRole("button", { name: "Review correction" }).click();
  await visible(page.getByRole("heading", { name: "Update Morgan Ellis" }));
  assert.match(
    await page.getByLabel("Proposed wording", { exact: true }).inputValue(),
    /August 2026/,
  );
  await page.getByRole("link", { name: "Rewind", exact: true }).click();
  await page.getByRole("button", { name: /A project/ }).click();
  await page
    .getByRole("button", { name: /Lunar Array is an observatory/ })
    .click();
  await page.getByLabel("Run in background").check();
  await page.getByRole("button", { name: "Start rewind", exact: true }).click();
  await visible(page.getByRole("heading", { name: "Activity", exact: true }));
  await page.getByRole("button", { name: "Open report" }).click();
  await visible(page.getByRole("region", { name: "Rewind report" }));
  assert.equal(starts, 1);
  await page.getByRole("link", { name: "Rewind", exact: true }).click();
  await page.getByRole("button", { name: /A claim/ }).click();
  await page
    .getByRole("button", { name: /The Lunar Array observatory opened/ })
    .click();
  await page.getByRole("button", { name: "Start rewind", exact: true }).click();
  await visible(page.getByRole("region", { name: "Fact check report" }));
  assert.deepEqual(rewinds, ["person", "claim"]);
  await page.getByRole("link", { name: "Connections", exact: true }).click();
  await visible(page.getByRole("heading", { name: "Lenz", exact: true }));
  assert.equal(await page.locator(".connection-card").count(), 19);
  await screenshot("05-connections-desktop.png");
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  await visible(page.getByRole("link", { name: /Morgan Ellis/ }));
  await screenshot("06-activity-desktop.png");
  brokenStream = true;
  await page.goto(`${base}/fact-check`);
  await page
    .getByLabel("Claim to check")
    .fill("This statement will exercise the interrupted stream path.");
  await page.getByRole("button", { name: "Check claim", exact: true }).click();
  await visible(
    page.getByRole("alert").filter({ hasText: "before a report arrived" }),
  );
  brokenStream = false;
  unavailableGeo = true;
  await page.goto(`${base}/claims`);
  await visible(
    page.getByRole("alert").filter({ hasText: "Geo is unavailable" }),
  );
  unavailableGeo = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await visible(page.getByRole("heading", { name: claim.claim }));
  gate = true;
  await page.goto(`${base}/fact-check`);
  await visible(page.getByLabel("Workspace password"));
  assert.equal(
    await page
      .getByRole("button", { name: "Check claim", exact: true })
      .isDisabled(),
    true,
  );
  await page.getByLabel("Workspace password").fill("wrong");
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await visible(page.getByRole("alert").filter({ hasText: "did not match" }));
  await page.getByLabel("Workspace password").fill("test-password");
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await visible(page.getByText("Workspace ready", { exact: true }));
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [route, name] of [
    ["/", "07-overview-mobile.png"],
    ["/fact-check?report=ui-report-claim", "08-fact-check-mobile.png"],
    ["/review", "09-review-mobile.png"],
    ["/connections", "10-connections-mobile.png"],
  ]) {
    await page.goto(`${base}${route}`);
    await page.waitForTimeout(500);
    await noOverflow();
    await screenshot(name);
    if (route.startsWith("/fact-check?report=")) {
      await page
        .getByRole("button", { name: /Evidence graph.*Explore connections/ })
        .click();
      await visible(
        page.getByRole("group", { name: "Claim connected to its sources" }),
      );
      await page.getByRole("button", { name: "Zoom in", exact: true }).click();
      await noOverflow();
      await page.getByRole("button", { name: "Reset graph zoom" }).click();
      await screenshot("15-report-graph-mobile.png");
    }
  }
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  assert.equal(
    await page
      .getByRole("button", { name: "Open navigation" })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await page.getByRole("button", { name: "Open navigation" }).click();
  await visible(page.getByRole("link", { name: "Claim library", exact: true }));
  await page.getByRole("link", { name: "Claim library", exact: true }).click();
  await visible(page.getByRole("heading", { name: "The claim library" }));
  await noOverflow();
  for (const width of [1280, 1024, 768, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of [
      "/",
      "/fact-check?report=ui-report-claim",
      savedRewindUrl,
      "/review",
    ]) {
      await page.goto(new URL(route, base).href);
      await page.waitForTimeout(300);
      await noOverflow();
      if (route.startsWith("/fact-check?report=")) {
        await page
          .getByRole("button", { name: /Evidence graph.*Explore connections/ })
          .click();
        await noOverflow();
      }
    }
  }
  assert.equal(
    proposalCalls,
    0,
    "Browser tests must not prepare or submit real proposals",
  );
  assert.ok(
    curationCalls.includes("preview") && curationCalls.includes("suggest"),
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: navigation, readable checker comparisons, report evidence graph (filters, keyboard, zoom), persisted reports/drafts, person/project/claim Rewind, review preview, Hatchet activity, 19 connections, error/auth states and responsive layouts.",
  );
  console.log(`Screenshots: ${artifacts}`);
} catch (error) {
  await page.screenshot({
    path: path.join(artifacts, "failure.png"),
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
}
