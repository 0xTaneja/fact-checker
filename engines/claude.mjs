import { buildPrompt, parseJson, originHosts } from "../lib.mjs";

// Claude web search: the only engine with domain controls — we pass the
// claim's origin hosts as blocked_domains so circular self-verification is
// structurally impossible (for the others we can only instruct in-prompt).
export async function checkClaim(claim, env) {
  const model = process.env.ANTHROPIC_MODEL ?? "claude-haiku-4-5-20251001";
  const blocked = originHosts(claim);
  const t0 = Date.now();
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 8192,
      messages: [{ role: "user", content: buildPrompt(claim) }],
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 5, ...(blocked.length ? { blocked_domains: blocked } : {}) }],
    }),
    signal: AbortSignal.timeout(180_000),
  });
  const latency_ms = Date.now() - t0;
  if (!res.ok) return { error: `HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`, latency_ms };
  const body = await res.json();

  const text = (body.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
  const parsed = parseJson(text) ?? {};

  // API-level: every result the search tool actually returned + cited spans.
  const api_sources = [];
  for (const block of body.content ?? []) {
    if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
      for (const r of block.content) {
        if (r.type === "web_search_result") api_sources.push({ url: r.url, title: r.title, date: r.page_age });
      }
    }
    if (block.type === "text" && block.citations) {
      for (const c of block.citations) {
        if (c.url) api_sources.push({ url: c.url, title: c.title ?? "", cited: true });
      }
    }
  }
  const searches = (body.content ?? []).filter((b) => b.type === "server_tool_use").length;
  return { ...parsed, api_sources, searches_used: searches, blocked_domains: blocked, model, latency_ms, usage: body.usage, raw_text: text.slice(0, 2000) };
}
