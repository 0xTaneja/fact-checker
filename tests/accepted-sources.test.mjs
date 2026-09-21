import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  newsSourceSnapshot,
  syncNewsSources,
} from "../scripts/sync-news-sources.mjs";
import {
  combineSourceRegistries,
  sourceRegistry,
  fetchGeoAcceptedSources,
} from "../source-registry.mjs";
import { acceptedSource, countedEvidence } from "../source-policy.mjs";
import {
  searchAcceptedSources,
  researchAcceptedEvidence,
} from "../accepted-research.mjs";
import {
  runFactCheck,
  markReprints,
  groupEvidence,
  evidenceVerdict,
  whyNotCounted,
} from "../pipeline.mjs";
import { countedSources } from "../integrations/reports.mjs";

const registry = combineSourceRegistries(
  {
    domains: ["geo.example", "a.example", "b.example", "c.example"],
    sources: [
      { kind: "person", name: "Approved person", x: "https://x.com/approved" },
    ],
  },
  { domains: ["worker.example"], configSha256: "fixture" },
);
const candidate = (domain, suffix = "story") => ({
  url: `https://${domain}/${suffix}`,
  title: `Record from ${domain}`,
  via: "fixture",
});
const evidence = (s, extra = {}) => ({
  ...s,
  stance: "supporting",
  independent: true,
  quote: "The original report establishes the claim.",
  outlet: { accepted: true },
  ...extra,
});

test("news-worker import uses RSS, valid crawler entries and trusted_extra, not sitemap/search settings", () => {
  const snapshot = newsSourceSnapshot(`spaces:
  desk:
    sources:
      rss: [https://feeds.paper.example/rss]
      crawler:
        - {url: https://crawler.example/section, tier: 2}
        - {url: https://malformed.example, tier: 8}
      trusted_extra: [https://extra.example/news]
      sitemaps: [https://not-trusted.example/map.xml]
      search_queries: [https://not-a-source.example]
`);
  assert.deepEqual(snapshot.domains, [
    "crawler.example",
    "extra.example",
    "feeds.paper.example",
  ]);
  assert.throws(() => newsSourceSnapshot("spaces: {}"), /empty/);
});

test("source union retains Geo-only publishers and adds news-worker-only publishers", () => {
  assert.equal(acceptedSource("https://geo.example/story", registry), true);
  assert.equal(acceptedSource("https://worker.example/story", registry), true);
  assert.equal(
    acceptedSource("https://unapproved.example/story", registry),
    false,
  );
  assert.throws(
    () => combineSourceRegistries(null, { domains: ["a.example"] }),
    /unavailable/,
  );
});

test("host matching follows worker parent/subdomain rules without accepting suffix spoofing or credentials", () => {
  assert.equal(
    acceptedSource("https://regional.geo.example/story", registry),
    true,
  );
  assert.equal(
    acceptedSource("https://geo.example.attacker.com/story", registry),
    false,
  );
  assert.equal(acceptedSource("https://notgeo.example/story", registry), false);
  assert.equal(
    acceptedSource("https://password@geo.example/story", registry),
    false,
  );
  assert.equal(acceptedSource("file:///geo.example/story", registry), false);
  assert.equal(
    acceptedSource("https://x.com/approved/status/1", registry),
    true,
  );
  assert.equal(
    acceptedSource("https://x.com/random/status/1", registry),
    false,
  );
});

test("unchanged news-worker input retains its date and malformed input cannot replace it", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "accepted-sources-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, "spaces.yaml"),
    output = path.join(root, "sources.json");
  fs.writeFileSync(
    input,
    "spaces:\n  desk:\n    sources:\n      rss: [https://worker.example/feed]\n",
  );
  const first = syncNewsSources({ input, output, log: () => {} });
  const again = syncNewsSources({ input, output, log: () => {} });
  assert.equal(again.importedAt, first.importedAt);
  fs.writeFileSync(input, "spaces: {}");
  assert.throws(
    () => syncNewsSources({ input, output, log: () => {} }),
    /empty/,
  );
  assert.equal(
    JSON.parse(fs.readFileSync(output, "utf8")).configSha256,
    first.configSha256,
  );
});

test("the shipped registry includes every Geo and news-worker host", () => {
  const live = sourceRegistry();
  for (const file of ["accepted-sources.json", "news-worker-sources.json"]) {
    const snapshot = JSON.parse(
      fs.readFileSync(new URL(`../data/${file}`, import.meta.url), "utf8"),
    );
    for (const domain of snapshot.domains)
      assert.ok(live.domains.has(domain), `${file}: ${domain}`);
  }
  const file = new URL("../../news-worker/spaces.yaml", import.meta.url);
  if (fs.existsSync(file)) {
    const expected = newsSourceSnapshot(fs.readFileSync(file, "utf8"));
    assert.equal(live.metadata.newsConfigHash, expected.configSha256);
  }
});

test("incomplete or oversized Geo responses cannot replace the registry", async () => {
  await assert.rejects(
    fetchGeoAcceptedSources({
      fetchImpl: async () =>
        Response.json({ data: { entity: { backlinks: { nodes: [] } } } }),
    }),
    /empty/,
  );
  await assert.rejects(
    fetchGeoAcceptedSources({
      fetchImpl: async () =>
        Response.json({
          data: { entity: { backlinks: { nodes: Array(1000).fill({}) } } },
        }),
    }),
    /page size/,
  );
  let calls = 0;
  await assert.rejects(
    fetchGeoAcceptedSources({
      fetchImpl: async () =>
        Response.json({
          data:
            ++calls === 1
              ? {
                  entity: {
                    name: "Accepted",
                    backlinks: {
                      nodes: [
                        {
                          type: { name: "Tags" },
                          fromEntity: { id: "one", name: "Source", types: [] },
                        },
                      ],
                    },
                  },
                }
              : { entities: [] },
        }),
    }),
    /incomplete/,
  );
});

test("search applies API domain restrictions and rejects off-list results even when the provider ignores them", async () => {
  const requests = [];
  const result = await searchAcceptedSources(
    { claim: "The observatory opened in May 2024." },
    { TAVILY_API_KEY: "fixture", EXA_API_KEY: "fixture" },
    registry,
    {
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        requests.push({ url, body });
        return Response.json({
          results: [
            candidate("worker.example"),
            candidate("unapproved.example"),
          ],
        });
      },
    },
  );
  assert.equal(requests.length, 3);
  assert.ok(requests[0].body.include_domains.includes("geo.example"));
  assert.equal(requests[0].body.include_domains_mode, "restrict");
  assert.ok(requests[2].body.includeDomains.includes("worker.example"));
  assert.equal(result.results.length, 3);
  assert.equal(result.rejected, 3);
  assert.ok(result.results.every((r) => acceptedSource(r.url, registry)));
});

test("large registries are batched without dropping the last approved domains", async () => {
  const large = {
    ...registry,
    domains: new Set(
      Array.from({ length: 305 }, (_, i) => `source${i}.example`),
    ),
  };
  const batches = [];
  await searchAcceptedSources(
    { claim: "A claim with a date in September 2026." },
    { TAVILY_API_KEY: "fixture" },
    large,
    {
      round: 1,
      fetchImpl: async (_, init) => {
        batches.push(JSON.parse(init.body).include_domains);
        return Response.json({ results: [] });
      },
    },
  );
  assert.ok(batches.every((b) => b.length <= 300));
  assert.equal(new Set(batches.flat()).size, 305);
});

test("missing credentials stay an explicit search failure, not proof of absent coverage", async () => {
  const result = await searchAcceptedSources(
    { claim: "A claim." },
    {},
    registry,
    {
      fetchImpl: () => {
        throw new Error("must not fetch");
      },
    },
  );
  assert.equal(result.results.length, 0);
  assert.match(result.errors[0], /No approved-domain search provider/);
});

test("eight approved hits that fail quote verification trigger further searches and never count", async () => {
  const initial = Array.from({ length: 8 }, (_, i) =>
    candidate("geo.example", `old-${i}`),
  );
  const searched = [];
  const result = await researchAcceptedEvidence({
    initial,
    registry,
    assess: async (batch) =>
      batch.map((s) =>
        evidence(
          s,
          s.url.includes("old-")
            ? { quote: null, notCounted: "no verified evidential quote" }
            : {},
        ),
      ),
    search: async (round) => {
      searched.push(round);
      return {
        results:
          round === 1
            ? [candidate("a.example"), candidate("b.example")]
            : [candidate("c.example")],
        errors: [],
      };
    },
  });
  assert.deepEqual(searched, [1, 2]);
  assert.equal(result.diagnostics.eligibleSources, 3);
  assert.equal(result.diagnostics.stopReason, "enough_evidence");
});

test("repeated articles from one publisher cannot stop the rescue search", async () => {
  let searches = 0;
  const result = await researchAcceptedEvidence({
    initial: [
      candidate("geo.example", "1"),
      candidate("geo.example", "2"),
      candidate("geo.example", "3"),
    ],
    registry,
    assess: async (batch) => batch.map((s) => evidence(s)),
    search: async () => {
      searches++;
      return { results: [], errors: [] };
    },
  });
  assert.equal(searches, 2);
  assert.equal(result.diagnostics.stopReason, "search_limit");
});

test("retries are bounded and never admit rejected domains or the originating outlet", async () => {
  let calls = 0;
  const result = await researchAcceptedEvidence({
    initial: [candidate("geo.example"), candidate("unapproved.example")],
    registry,
    origins: ["geo.example"],
    assess: async () => {
      throw new Error("No source should be read");
    },
    search: async () => {
      calls++;
      return {
        results: [candidate("unapproved.example")],
        errors: ["provider unavailable"],
      };
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.sources.length, 0);
  assert.equal(result.diagnostics.stopReason, "search_unavailable");
  assert.equal(evidenceVerdict(0, 0), "unverifiable");
});

test("different dated monthly editions aren't skipped as headline reprints", () => {
  const editions = ["August 2026", "January 2026", "December 2025"].map(
    (period, i) => ({
      ...candidate("geo.example", `${i}`),
      title: `${period} — Monthly analysis of Russian fossil fuel exports and sanctions – Centre for Research on Energy and Clean Air`,
    }),
  );
  assert.ok(markReprints(editions).every((s) => !s.reprintOf));
  const copied = { ...editions[0], url: "https://worker.example/reprint" };
  assert.equal(
    markReprints([...editions, copied]).at(-1).reprintOf.url,
    editions[0].url,
  );
});

test("approved but unverified passages and reprints appear as context instead of inflated supporting counts", () => {
  const sources = [
    evidence(candidate("geo.example"), { quote: null }),
    evidence(candidate("worker.example"), {
      independent: false,
      reprint: true,
      quote: null,
    }),
  ];
  const grouped = groupEvidence(sources);
  assert.equal(grouped.supporting.length, 0);
  assert.equal(grouped.context.length, 2);
  assert.ok(grouped.context.every((s) => !countedEvidence(s)));
  assert.equal(countedSources({ supporting: sources, opposing: [] }).length, 0);
  assert.equal(
    whyNotCounted(
      evidence(candidate("worker.example"), {
        modality: "official",
        outlet: { accepted: false },
      }),
    ),
    "not a space-accepted source",
  );
});

test("unread approved candidates survive an empty retry without being fetched twice", async () => {
  const initial = Array.from({ length: 22 }, (_, i) =>
    candidate("geo.example", `story-${i}`),
  );
  const read = [];
  const result = await researchAcceptedEvidence({
    initial,
    registry,
    assess: async (batch) => {
      read.push(...batch.map((s) => s.url));
      return batch.map((s) => evidence(s, { quote: null }));
    },
    search: async () => ({ results: initial, errors: [] }),
  });
  assert.equal(read.length, 22);
  assert.equal(new Set(read).size, 22);
  assert.equal(result.diagnostics.budgetSkipped, 0);
});

test("the research deadline prevents another search and records incomplete coverage", async () => {
  const result = await researchAcceptedEvidence({
    initial: [candidate("geo.example")],
    registry,
    assess: async (batch) => batch.map((s) => evidence(s, { quote: null })),
    search: async () => {
      throw new Error("Deadline passed; no more searches");
    },
    withinTime: () => false,
  });
  assert.equal(result.diagnostics.stopReason, "time_limit");
  assert.equal(result.diagnostics.eligibleSources, 0);
});

test("a provider usage limit is reported while another approved-domain provider succeeds", async () => {
  const result = await searchAcceptedSources(
    { claim: "A verifiable claim." },
    { TAVILY_API_KEY: "fixture", EXA_API_KEY: "fixture" },
    registry,
    {
      fetchImpl: async (url) =>
        url.includes("tavily")
          ? new Response("private upstream details", { status: 432 })
          : Response.json({ results: [candidate("worker.example")] }),
    },
  );
  assert.equal(result.results.length, 1);
  assert.match(result.errors[0], /usage limit reached/);
  assert.ok(
    result.errors.every((error) => !error.includes("private upstream")),
  );
});

test("open context accepts outside publishers without entering or displacing approved evidence", () => {
  const approved = evidence(candidate("geo.example"), {
    outlet: { accepted: true, authorityRank: 1000 },
  });
  const outside = evidence(candidate("outside.example"), {
    title: approved.title,
    stance: "opposing",
    outlet: { accepted: false, authorityRank: 1 },
  });
  const context = evidence(candidate("worker.example"), {
    title: approved.title,
    stance: "context",
    outlet: { accepted: true, authorityRank: 2 },
  });
  const x = evidence(
    { url: "https://x.com/any_person/status/1", title: "Discussion" },
    { stance: "context", outlet: { accepted: false } },
  );
  const unverified = evidence(candidate("unknown.example"), {
    stance: "error",
    outlet: { accepted: false },
  });
  const groups = groupEvidence([outside, context, x, unverified, approved]);
  assert.equal(groups.supporting.length, 1);
  assert.equal(groups.supporting[0].url, approved.url);
  assert.equal(groups.opposing.length, 0);
  assert.equal(groups.error.length, 0);
  assert.equal(groups.context.length, 3);
  assert.ok(groups.context.every((s) => !countedEvidence(s)));
  assert.equal(whyNotCounted(x), null);
  assert.equal(countedSources(groups).length, 1);
});

test("the complete pipeline rescues failed quotes using both source lists and exports only verified approved evidence", async (t) => {
  const live = sourceRegistry(),
    requests = [],
    unexpected = [];
  const claim = {
    id: "approved-policy-fixture",
    claim: "The Lunar Array observatory opened in May 2024.",
  };
  const initial = Array.from({ length: 8 }, (_, i) => ({
    url: `https://brookings.edu/accepted-policy-fixture/background-${i}`,
    title: `Background record ${i}`,
    quote: `This background document discusses astronomy and scientific instrumentation near district ${i}.`,
  }));
  const verified = [
    {
      url: "https://pbs.org/accepted-policy-fixture/a",
      title: "Astronomers celebrate a new facility",
      quote:
        "Doors opened at the Lunar Array observatory in May 2024, welcoming astronomers and their families to the completed research facility.",
    },
    {
      url: "https://reuters.com/accepted-policy-fixture/b",
      title: "Lunar Array begins operations",
      quote:
        "May 2024 marked the formal inauguration of the Lunar Array observatory; local authorities recorded the first public visitors that month.",
    },
    {
      url: "https://bbc.com/accepted-policy-fixture/c",
      title: "Researchers welcome the first visitors",
      quote:
        "Our correspondent attended the opening ceremony for Lunar Array observatory during May 2024 and interviewed scientists at the entrance.",
    },
  ];
  for (const source of [...initial, ...verified])
    assert.ok(acceptedSource(source.url, live));
  const background = [
    {
      url: "https://outside-context.example/background",
      title: "Background on the observatory",
      stance: "context",
      quote: "The observatory supports research into nearby stars.",
    },
    {
      url: "https://x.com/context_person/status/123",
      title: "Visitors discuss the new telescope",
      stance: "supporting",
      quote:
        "We attended the observatory opening in May 2024 and posted photographs.",
    },
    {
      url: "https://reddit.com/r/astronomy/comments/example",
      title: "Questions about access to the site",
      stance: "opposing",
      quote: "I think the observatory only opened in June 2024.",
    },
    {
      url: "https://outside-context.example/unverified",
      title: "Unavailable material",
      stance: "error",
      quote: "Unusable background.",
    },
  ];
  const all = new Map(
    [...initial, ...verified, ...background].map((source) => [
      source.url,
      source,
    ]),
  );
  const forbidden = {
    url: "https://unapproved-fixture.example/story",
    title: "Off-list search hit",
  };
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input),
      parsed = new URL(url);
    requests.push(url);
    const body = init.body ? JSON.parse(init.body) : {};
    if (parsed.hostname === "api.tavily.com" && parsed.pathname === "/search") {
      if (!body.include_domains) return Response.json({ results: background });
      if (body.include_domains_mode !== "restrict")
        return Response.json({ results: [] }); // Fact-check publisher directory.
      if (body.include_domains.length < 100)
        return Response.json({ results: [] }); // Optional bias balancing.
      return Response.json({
        results: [
          ...(body.query === claim.claim ? initial : verified),
          forbidden,
        ],
      });
    }
    if (
      parsed.hostname === "api.tavily.com" &&
      parsed.pathname === "/extract"
    ) {
      return Response.json({
        results: body.urls.map((url) => ({
          url,
          raw_content: `${all.get(url).quote} ${"Additional publication details and methods are recorded here. ".repeat(30)}`,
        })),
      });
    }
    if (parsed.hostname === "generativelanguage.googleapis.com") {
      if (parsed.pathname.endsWith("/models"))
        return Response.json({
          models: [{ name: "models/gemini-3-flash-preview" }],
        });
      const prompt = body.contents?.[0]?.parts?.[0]?.text ?? "";
      let answer;
      if (prompt.includes("You are a stance classifier")) {
        const sourceUrl = prompt.match(/DOCUMENT \(from ([^,)]+)/)?.[1];
        answer = {
          stance: all.get(sourceUrl)?.stance ?? "supporting",
          quote: all.get(sourceUrl)?.quote,
          related: null,
        };
      } else if (prompt.includes('"carries_evidence"')) {
        answer = {
          carries_evidence: !prompt.includes("background document"),
          why: "Fixture passage verification",
        };
      } else if (prompt.includes("Is this claim ATTRIBUTED"))
        answer = { speaker: null };
      else if (prompt.includes("Identify what this claim is about"))
        answer = { entities: [] };
      else if (prompt.includes("You are a rigorous fact-checking engine"))
        answer = {
          verdict: "supported",
          rationale: "Fixture engine assessment",
          sources: [forbidden, verified[0], background[0]],
        };
      else answer = { label: null }; // Optional publisher bias estimate.
      return Response.json({
        candidates: [
          { content: { parts: [{ text: JSON.stringify(answer) }] } },
        ],
      });
    }
    if (parsed.hostname === "api-testnet.geobrowser.io")
      return new Response("Offline test: retain snapshot", { status: 503 });
    if (
      parsed.hostname === "www.factcheck.org" &&
      parsed.pathname === "/wp-json/wp/v2/posts"
    )
      return Response.json([]);
    if (parsed.hostname === "www.snopes.com" && parsed.pathname === "/feed/")
      return new Response("<rss><channel></channel></rss>");
    if (
      [
        "www.reddit.com",
        "en.wikipedia.org",
        "efts.sec.gov",
        "www.federalregister.gov",
      ].includes(parsed.hostname)
    )
      return Response.json({});
    if (
      [...all.keys()].some((u) => new URL(u).hostname === parsed.hostname) &&
      parsed.pathname === "/"
    ) {
      return new Response(
        "<html><body>Editorial standards and corrections policy.</body></html>",
      );
    }
    unexpected.push(`${parsed.hostname}${parsed.pathname}`);
    throw new Error("No live network is allowed in this test");
  };
  const result = await runFactCheck({
    claim,
    env: {
      GEMINI_API_KEY: "fixture",
      TAVILY_API_KEY: "fixture",
      FACTCHECK_PROVIDERS: "none",
      FACTCHECK_REPORT_STORAGE: "download",
      NEO4J_PASSWORD: "",
    },
  });
  assert.deepEqual(unexpected, []);
  assert.equal(result.evidence_verdict, "supported");
  assert.equal(result.supporting.length, 3);
  assert.equal(result.context.length, 11);
  assert.equal(result.source_policy.contextMode, "open");
  assert.equal(result.source_policy.context.shown, 3);
  assert.ok(
    result.context.some(
      (s) =>
        s.url === background[1].url &&
        !s.outlet.accepted &&
        !countedEvidence(s),
    ),
  );
  assert.ok(
    result.context.some(
      (s) =>
        s.url === background[2].url &&
        s.stance === "context" &&
        !countedEvidence(s),
    ),
  );
  assert.ok(
    ![...result.context, ...result.stance_failed].some(
      (s) => s.url === background[3].url,
    ),
  );
  assert.equal(result.source_policy.origin, "geo-tags+news-worker");
  assert.equal(result.source_policy.research.rounds.length, 2);
  assert.equal(result.source_policy.research.stopReason, "enough_evidence");
  assert.equal(countedSources(result).length, 3);
  assert.ok(
    [
      ...result.supporting,
      ...result.opposing,
      ...result.stance_failed,
      ...result.unread,
    ].every((source) => acceptedSource(source.url, live)),
  );
  assert.ok(
    !requests.some((url) => url.includes("unapproved-fixture.example")),
  );
  assert.ok(result.engine.sources.some((s) => s.url === background[0].url));
  assert.ok(
    result.engine.sources.every(
      (s) => s.stance === "context" || acceptedSource(s.url, live),
    ),
  );
  assert.equal(result.report_storage, "download_only");
});
