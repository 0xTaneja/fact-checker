import { buildPrompt, parseJson } from "../lib.mjs";

// Perplexity DOES expose consulted sources: `search_results` (url/title/date)
// on the chat completion body (and legacy `citations`). We print both the
// model's per-source stance JSON and these API-level results.
export async function checkClaim(claim, env) {
  const model = process.env.PERPLEXITY_MODEL ?? "sonar";
  const t0 = Date.now();
  const res = await fetch("https://api.perplexity.ai/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.PERPLEXITY_API_KEY}` },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: buildPrompt(claim) }],
      temperature: 0.1,
      web_search_options: { search_context_size: "medium" },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const latency_ms = Date.now() - t0;
  if (!res.ok) return { error: `HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`, latency_ms };
  const body = await res.json();
  const text = body.choices?.[0]?.message?.content ?? "";
  const parsed = parseJson(text) ?? {};
  const api_sources = (body.search_results ?? []).map((s) => ({ url: s.url, title: s.title, date: s.date }));
  if (!api_sources.length && body.citations) {
    api_sources.push(...body.citations.map((u) => ({ url: u, title: "" })));
  }
  return { ...parsed, api_sources, model, latency_ms, usage: body.usage, raw_text: text.slice(0, 2000) };
}
