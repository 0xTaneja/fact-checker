import test from "node:test";
import assert from "node:assert/strict";
import { firecrawlFetch } from "../firecrawl.mjs";
import { extractDoc } from "../pipeline.mjs";
import { reddit } from "../retrievers.mjs";
import { readTrustSignals } from "../trust-signals.mjs";

const env = { FIRECRAWL_API_KEY: "fixture-secret" };
const text =
  "The observatory opened on May 4, 2024. Its first observations were independently recorded by the research team. ".repeat(
    5,
  );
const html = `<html><head><title>Observatory opening</title></head><body><article><h1>Observatory opening</h1><p>${text}</p></article></body></html>`;
const ok = (data) =>
  Response.json({
    success: true,
    data: { metadata: { statusCode: 200 }, ...data },
  });

test("Firecrawl reads fresh original HTML with an authenticated bounded request", async () => {
  let request;
  const data = await firecrawlFetch("https://source.example/news", env, {
    fetchImpl: async (url, init) => {
      request = { url, ...init, payload: JSON.parse(init.body) };
      return ok({ rawHtml: html });
    },
  });
  assert.equal(request.url, "https://api.firecrawl.dev/v2/scrape");
  assert.equal(request.headers.Authorization, "Bearer fixture-secret");
  assert.deepEqual(request.payload.formats, ["rawHtml"]);
  assert.deepEqual(request.payload.parsers, []);
  assert.equal(request.payload.maxAge, 0);
  assert.equal(request.payload.onlyMainContent, false);
  assert.equal(request.payload.storeInCache, false);
  assert.equal(request.payload.timeout, 44_000);
  assert.equal(data.body, html);
  assert.equal(data.status, 200);
});

test("missing credentials and unsafe input never invoke a scrape", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    throw new Error("must not call");
  };
  for (const [url, keys] of [
    ["https://source.example", {}],
    ["file:///etc/passwd", env],
    ["https://user:password@source.example", env],
  ]) {
    assert.ok((await firecrawlFetch(url, keys, { fetchImpl })).error);
  }
  assert.equal(calls, 0);
});

test("authentication, credits and rate-limit failures stay explicit, redacted and un-retried", async () => {
  for (const status of [401, 402, 429, 500]) {
    let calls = 0;
    const data = await firecrawlFetch("https://source.example", env, {
      fetchImpl: async () => {
        calls++;
        return Response.json(
          { error: "fixture-secret must not leak" },
          { status },
        );
      },
    });
    assert.equal(calls, 1);
    assert.equal(data.status, status);
    assert.match(data.error, new RegExp(String(status)));
    assert.doesNotMatch(JSON.stringify(data), /fixture-secret/);
    assert.equal(data.body, undefined);
  }
});

test("a successful API response cannot turn an upstream error page into evidence", async () => {
  for (const statusCode of [403, 404, 500]) {
    const data = await firecrawlFetch("https://source.example", env, {
      fetchImpl: async () => ok({ rawHtml: html, metadata: { statusCode } }),
    });
    assert.equal(data.status, statusCode);
    assert.ok(data.error);
    assert.equal(data.body, undefined);
  }
});

test("malformed payloads and missing source status never produce a readable document", async () => {
  for (const payload of [
    { success: false },
    { success: true, data: {} },
    { success: true, data: { rawHtml: html } },
    { success: true, data: { metadata: { statusCode: 200 }, rawHtml: 5 } },
  ]) {
    const data = await firecrawlFetch("https://source.example", env, {
      fetchImpl: async () => Response.json(payload),
    });
    assert.ok(data.error);
    assert.equal(data.body, undefined);
  }
  const invalid = await firecrawlFetch("https://source.example", env, {
    format: "rawBase64",
    fetchImpl: async () => ok({ rawBase64: "not base64!" }),
  });
  assert.ok(invalid.error);
});

test("raw JSON preserves Reddit's native scores and community metadata", async () => {
  const original = globalThis.fetch;
  let format;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://www.reddit.com"))
      return new Response("Blocked", { status: 403 });
    assert.equal(url, "https://api.firecrawl.dev/v2/scrape");
    format = JSON.parse(init.body).formats;
    return ok({
      rawBase64: Buffer.from(
        JSON.stringify({
          data: {
            children: [
              {
                data: {
                  permalink: "/r/science/comments/123/opening/",
                  title: "Observatory opened",
                  selftext: text,
                  subreddit: "science",
                  score: 73,
                  num_comments: 12,
                  upvote_ratio: 0.98,
                  subreddit_subscribers: 12000,
                  author: "researcher",
                },
              },
            ],
          },
        }),
      ).toString("base64"),
    });
  };
  try {
    const posts = await reddit(
      { claim: "The observatory opened in May 2024." },
      env,
    );
    assert.deepEqual(format, ["rawBase64"]);
    assert.equal(posts[0].via, "reddit:firecrawl");
    assert.equal(posts[0].account.score, 73);
    assert.equal(posts[0].account.subscribers, 12000);
    assert.equal(posts[0].account.comments, 12);
  } finally {
    globalThis.fetch = original;
  }
});

test("extraction falls back to Firecrawl but still parses and retains source text", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    return String(url).includes("api.firecrawl.dev")
      ? ok({ rawHtml: html })
      : new Response("Blocked", { status: 403 });
  };
  try {
    const result = await extractDoc(
      { url: "https://source.example/opening" },
      "",
      env,
    );
    assert.equal(result.via, "firecrawl");
    assert.ok(result.doc.includes("The observatory opened on May 4, 2024."));
    assert.doesNotMatch(result.doc, /<article>|<html>/);
    assert.equal(calls.length, 2);
    calls.length = 0;
    const firstTier = await extractDoc(
      { url: "https://source.example/opening" },
      text,
      env,
    );
    assert.equal(firstTier.via, "tavily");
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("publisher trust reading retains JSON-LD from Firecrawl's raw HTML", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) =>
    String(url).includes("api.firecrawl.dev")
      ? ok({
          rawHtml:
            '<html><script type="application/ld+json">{"@type":"NewsMediaOrganization","correctionsPolicy":"https://publisher-firecrawl.example/corrections"}</script><body>About this publisher.</body></html>',
        })
      : new Response("Blocked", { status: 403 });
  try {
    const result = await readTrustSignals(
      "https://publisher-firecrawl.example/story",
      env,
    );
    assert.equal(result.checked, true);
    assert.equal(result.correctionsPolicy, true);
    assert.equal(result.declaresSchemaOrg, true);
    assert.ok(result.text.includes("About this publisher."));
  } finally {
    globalThis.fetch = original;
  }
});

test("transport exceptions do not echo credentials and timeouts remain identifiable", async () => {
  const timeout = await firecrawlFetch("https://source.example", env, {
    fetchImpl: async () => {
      throw new DOMException("fixture-secret", "TimeoutError");
    },
  });
  assert.equal(timeout.error, "Firecrawl request timed out");
  const failed = await firecrawlFetch("https://source.example", env, {
    fetchImpl: async () => {
      throw new Error("fixture-secret");
    },
  });
  assert.equal(failed.error, "Firecrawl request failed");
});
