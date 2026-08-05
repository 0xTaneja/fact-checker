import { buildPrompt, parseJson, resolveRedirect } from "../lib.mjs";

const BASE = "https://generativelanguage.googleapis.com/v1beta";
// Preference order; first one the key can actually use wins.
const PREFERRED = ["gemini-3-flash-preview", "gemini-3-pro-preview", "gemini-2.5-flash", "gemini-2.5-pro"];

let cachedModel = null;

export async function pickModel(key) {
  if (cachedModel) return cachedModel;
  const res = await fetch(`${BASE}/models?pageSize=200&key=${key}`);
  if (!res.ok) throw new Error(`ListModels ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const names = ((await res.json()).models ?? []).map((m) => m.name.replace("models/", ""));
  const envModel = process.env.GEMINI_MODEL;
  cachedModel = envModel ?? PREFERRED.find((p) => names.some((n) => n === p || n.startsWith(p))) ?? names.find((n) => n.includes("flash"));
  if (!cachedModel) throw new Error("no usable Gemini model for this key");
  console.log(`[gemini] using model: ${cachedModel} (${names.length} models visible)`);
  return cachedModel;
}

export async function checkClaim(claim, env) {
  const key = env.GEMINI_API_KEY;
  const model = await pickModel(key);
  const t0 = Date.now();
  const res = await fetch(`${BASE}/models/${model}:generateContent?key=${key}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: buildPrompt(claim) }] }],
      tools: [{ google_search: {} }],
      generationConfig: { temperature: 0.1, maxOutputTokens: 8192 },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const latency_ms = Date.now() - t0;
  if (!res.ok) return { error: `HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`, latency_ms };
  const body = await res.json();
  const cand = body.candidates?.[0];
  const text = (cand?.content?.parts ?? []).map((p) => p.text ?? "").join("");
  const parsed = parseJson(text) ?? {};

  // API-level ground truth of what was actually consulted, independent of what
  // the model chose to claim in its JSON. Redirect URIs resolved to real URLs.
  const chunks = cand?.groundingMetadata?.groundingChunks ?? [];
  const api_sources = await Promise.all(
    chunks.map(async (c) => ({
      url: await resolveRedirect(c.web?.uri ?? ""),
      title: c.web?.title ?? "",
    }))
  );
  const queries = cand?.groundingMetadata?.webSearchQueries ?? [];
  return { ...parsed, api_sources, search_queries: queries, model, latency_ms, raw_text: text.slice(0, 2000) };
}
