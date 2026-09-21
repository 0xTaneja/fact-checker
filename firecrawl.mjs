// Firecrawl v2 is the last extraction tier after Tavily and direct fetch.
// Request source material, not generated summaries/JSON: the existing article
// parser and verbatim-quote gates must still judge the publisher's own words.
export async function firecrawlFetch(
  url,
  env,
  { timeoutMs = 45_000, format = "rawHtml", fetchImpl = globalThis.fetch } = {},
) {
  const key = env?.FIRECRAWL_API_KEY;
  if (!key) return { error: "Firecrawl API key is not configured" };
  if (!["rawHtml", "rawBase64"].includes(format))
    return { error: "Unsupported Firecrawl source format" };
  let target;
  try {
    target = new URL(url);
  } catch {
    return { error: "Invalid source URL" };
  }
  if (
    !["https:", "http:"].includes(target.protocol) ||
    target.username ||
    target.password
  )
    return { error: "Source URL must be public HTTP(S)" };
  const budget = Math.min(
    120_000,
    Math.max(5_000, Number(timeoutMs) || 45_000),
  );
  try {
    const response = await fetchImpl("https://api.firecrawl.dev/v2/scrape", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        url: target.href,
        formats: [format],
        onlyMainContent: false,
        maxAge: 0,
        storeInCache: false,
        timeout: budget - 1000,
        // Don't add PDF parsing or LLM extraction charges to a page fallback.
        parsers: [],
      }),
      signal: AbortSignal.timeout(budget),
    });
    // Provider error text can echo credentials or page content. Return only a
    // stable status here; don't leak it into the report or retry a paid scrape.
    if (!response.ok) {
      const reason = {
        401: "authentication failed",
        402: "credits exhausted",
        403: "access denied",
        429: "rate limit reached",
      }[response.status];
      return {
        error: `Firecrawl ${reason || "request failed"} (HTTP ${response.status})`,
        status: response.status,
      };
    }
    const payload = await response.json();
    if (
      payload?.success !== true ||
      !payload.data ||
      typeof payload.data !== "object"
    )
      return { error: "Firecrawl did not return a successful scrape" };
    const data = payload.data;
    const status = Number(data.metadata?.statusCode);
    if (!Number.isFinite(status))
      return { error: "Firecrawl did not return the source page status" };
    if (!((status >= 200 && status < 300) || status === 304))
      return {
        error: `Source page returned HTTP ${status} through Firecrawl`,
        status,
      };
    let body = data[format];
    if (typeof body !== "string" || !body.trim())
      return { error: "Firecrawl returned no source content", status };
    if (format === "rawBase64") {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(body) || body.length % 4 !== 0)
        return { error: "Firecrawl returned invalid raw source bytes", status };
      body = Buffer.from(body, "base64").toString("utf8");
    }
    return { status, body };
  } catch (error) {
    return {
      error:
        error?.name === "TimeoutError" || error?.name === "AbortError"
          ? "Firecrawl request timed out"
          : "Firecrawl request failed",
    };
  }
}
