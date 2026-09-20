import { SOLUTIONS, configured, enabled } from "./catalog.mjs";
import { request, runProvider, ProviderError, publicUrl, integer, pause } from "./http.mjs";
import { normalizedText, canonicalUrl } from "./reviews.mjs";
import { digest } from "./storage.mjs";

export function normalizeVerdict(value) {
  if (value === true) return "supported";
  if (value === false) return "opposed";
  const label = String(value ?? "").trim().toLowerCase();
  return ({ true: "supported", supported: "supported", accurate: "supported", false: "opposed", opposed: "opposed", inaccurate: "opposed",
    mixed: "mixed", unverifiable: "unverifiable", unverified: "unverifiable", "insufficient evidence": "unverifiable" })[label] ?? null;
}

export function sourcesFrom(value) {
  const found = new Map();
  const visit = (v, depth = 0) => {
    if (depth > 6 || !v) return;
    if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return; }
    // Facticity returns individual citations as JSON-encoded objects. Decode
    // those before extracting URLs, with the same nesting and URL limits.
    if (typeof v === "string" && /^\s*[\[{]/.test(v)) {
      try { visit(JSON.parse(v), depth + 1); } catch { /* Ignore malformed citations. */ }
      return;
    }
    const url = publicUrl(typeof v === "string" ? v : v.url ?? v.link ?? v.source_url);
    if (url) {
      const key = canonicalUrl(url), previous = found.get(key);
      found.set(key, { url, title: (typeof v === "object" ? v.title ?? v.source_name : null) ?? previous?.title ?? null,
        date: (typeof v === "object" ? v.date ?? v.publishDate : null) ?? previous?.date ?? null });
    }
    if (typeof v === "object") for (const [key, x] of Object.entries(v)) {
      if (["sources", "source_urls", "evidence", "references", "citations", "searchResults"].includes(key)) visit(x, depth + 1);
    }
  };
  visit(value);
  return [...found.values()];
}

function assessment(provider, requested, data) {
  const claim = typeof data.claim === "string" ? data.claim : requested.claim;
  return { provider, claim, claimMatch: normalizedText(claim) === normalizedText(requested.claim) ? "exact" : "related",
    verdict: normalizeVerdict(data.verdict), originalVerdict: data.verdict ?? null,
    confidence: typeof data.confidence === "number" || typeof data.confidence === "string" ? data.confidence : null,
    confidenceScale: data.confidenceScale ?? "provider-native", explanation: String(data.explanation ?? ""),
    sources: sourcesFrom(data.sources), sourceDateContext: requested.story_date ?? null };
}

export function normalizeAssessment(provider, claim, raw) {
  let items;
  if (provider === "veritier") {
    if (!Array.isArray(raw.results)) throw new ProviderError("error", "Missing Veritier results array");
    items = raw.results.map((r) => ({ claim: r.claim, verdict: r.verdict === null ? "unverifiable" : r.verdict,
      confidence: r.confidence_score, confidenceScale: "0–1", explanation: r.explanation, sources: r.source_urls }));
  } else if (provider === "lenz") {
    if (typeof raw.verdict !== "string") throw new ProviderError("error", "Missing Lenz verdict");
    items = [{ ...raw, explanation: raw.key_finding || raw.executive_summary, confidenceScale: "provider category" }];
  } else if (provider === "realcheck") {
    if (typeof raw.verdict !== "string") throw new ProviderError("error", "Missing Real-Check verdict");
    items = [{ ...raw, explanation: raw.summary, confidenceScale: "0–100" }];
  } else if (provider === "facticity") {
    if (typeof raw.Classification !== "string") throw new ProviderError("error", "Missing Facticity classification");
    items = [{ claim: raw.input, verdict: raw.Classification, explanation: raw.overall_assessment, sources: raw.sources }];
  } else if (provider === "factiverse") {
    if (!Array.isArray(raw.fact_checks)) throw new ProviderError("error", "Missing Factiverse fact_checks array");
    items = raw.fact_checks.map((r) => ({ claim: r.claim, verdict: r.finalLabelDescription ?? r.labelMap?.[r.finalPrediction] ?? null,
      confidence: r.finalScore, confidenceScale: "0–1", explanation: Array.isArray(r.summary) ? r.summary.join("\n") : r.summary, sources: r.evidence }));
  } else throw new ProviderError("error", "Unsupported assessment provider");
  return items.map((r) => assessment(provider, claim, r));
}

const endpoint = (env, key, fallback) => (env[key] || fallback).replace(/\/$/, "");
const bearer = (key) => ({ Authorization: `Bearer ${key}` });

async function pollTask(get, { isDone, isFailed, needsInput, signal, interval = 2000, taskId, allowInitialNotFound = false }) {
  let seenTask = false;
  while (!signal.aborted) {
    let data;
    try { data = await get(); }
    catch (error) {
      // Facticity may return 404 before a just-created task becomes visible.
      // Poll only the ID returned by our submission, within the same deadline;
      // never create a second paid job to recover a pending first one.
      if (allowInitialNotFound && !seenTask && error.httpStatus === 404 && !signal.aborted) {
        await pause(interval); continue;
      }
      throw error;
    }
    seenTask = true;
    if (isDone(data)) return data;
    if (isFailed(data)) throw new ProviderError("error", "Provider task failed", { taskId });
    if (needsInput?.(data)) return data;
    await pause(interval);
  }
  throw new ProviderError("timeout", "Provider task is still pending", { taskId });
}

export async function assessWith(provider, claim, env, { fetchImpl, timeoutMs, pollIntervalMs, includeRaw = false } = {}) {
  const entry = SOLUTIONS.find((s) => s.id === provider && s.kind === "assessment");
  if (!entry) return { provider, status: "unsupported", error: "No published assessment API for this entry" };
  if (!enabled(provider, env)) return { provider, status: "disabled" };
  const key = entry.keys[0];
  if (!configured(env, key) && !entry.anonymous) return { provider, status: "needs_key", error: `${key} is not configured` };
  const duration = integer(timeoutMs ?? env.FACTCHECK_PROVIDER_TIMEOUT_MS, 120000, 1000, 180000);
  const signal = AbortSignal.timeout(duration);
  let taskId;
  const result = await runProvider(provider, async () => {
    const opts = { fetchImpl, signal, timeoutMs: duration };
    let raw;
    if (provider === "veritier") {
      raw = await request(`${endpoint(env, "VERITIER_API_URL", "https://api.veritier.ai")}/v1/verify`, {
        ...opts, headers: bearer(env[key]), json: { text: claim.claim, grounding_mode: "web", use_webhook: false },
      });
      if (raw.is_test) return { status: "test_only", warnings: ["Provider returned simulated results; excluded from evidence"], assessments: [], ...(includeRaw ? { raw } : {}) };
    } else if (provider === "lenz") {
      const base = endpoint(env, "LENZ_API_URL", "https://lenz.io/api/v1");
      const headers = { ...bearer(env[key]), "Idempotency-Key": digest(JSON.stringify([claim.claim, claim.story_date, claim.language, new Date().toISOString().slice(0, 10)])) };
      const submitted = await request(`${base}/verify`, { ...opts, headers, json: { claim: claim.claim, visibility: "private", depth: "standard", ...(claim.language ? { language: claim.language } : {}) } });
      taskId = submitted.task_id;
      if (!taskId) throw new ProviderError("error", "Missing Lenz task_id");
      const completed = await pollTask(() => request(`${base}/verify/status/${encodeURIComponent(taskId)}`, { ...opts, headers: bearer(env[key]) }), {
        isDone: (s) => s.status === "completed", isFailed: (s) => s.status === "failed", needsInput: (s) => s.status === "needs_input", signal, interval: pollIntervalMs ?? 2000, taskId,
      });
      if (completed.status === "needs_input") return { status: "needs_input", taskId, reason: completed.reason, choices: completed.claims ?? completed.candidates ?? completed.similar_claims ?? [], assessments: [] };
      raw = completed.result;
    } else if (provider === "realcheck") {
      raw = await request(`${endpoint(env, "REALCHECK_API_URL", "https://real-check.org/api")}/factcheck`, {
        ...opts, headers: configured(env, key) ? bearer(env[key]) : {}, json: { claim: claim.claim, mode: "factcheck" },
      });
    } else if (provider === "facticity") {
      const base = endpoint(env, "FACTICITY_API_URL", "https://api.facticity.ai");
      const headers = { "X-API-KEY": env[key] };
      const submitted = await request(`${base}/fact-check`, { ...opts, headers,
        json: { query: claim.claim, mode: "async", ...(claim.story_date ? { timestamp: claim.story_date } : {}) } });
      taskId = submitted.task_id;
      if (!taskId) throw new ProviderError("error", "Missing Facticity task_id");
      raw = await pollTask(() => request(`${base}/check-task-status?${new URLSearchParams({ task_id: taskId })}`, { ...opts, headers }), {
        isDone: (s) => s.status === "completed" || typeof s.Classification === "string", isFailed: (s) => ["failed", "error"].includes(s.status), signal, interval: pollIntervalMs ?? 2000, taskId, allowInitialNotFound: true,
      });
    } else if (provider === "factiverse") {
      raw = await request(`${endpoint(env, "FACTIVERSE_API_URL", "https://api.factiverse.ai/v1")}/fact_check`, { ...opts, headers: bearer(env[key]),
        json: { text: claim.claim, explicit_claims: [claim.claim], lang: claim.language ?? "", logging: false } });
    }
    const assessments = normalizeAssessment(provider, claim, raw);
    return { status: assessments.length ? "ok" : "empty", taskId, assessments, warnings: Array.isArray(raw.warnings) ? raw.warnings : [], ...(includeRaw ? { raw } : {}) };
  });
  return { ...result, ...(taskId ? { taskId } : {}) };
}

export async function assessProviders(claim, env, options = {}) {
  return Promise.all(SOLUTIONS.filter((s) => s.kind === "assessment").map((s) => assessWith(s.id, claim, env, options)));
}

export function providerCandidates(results) {
  const candidates = new Map();
  for (const result of results) {
    if (result.status !== "ok") continue;
    for (const a of result.assessments ?? []) for (const source of a.sources) {
      const key = canonicalUrl(source.url);
      const previous = candidates.get(key);
      candidates.set(key, { ...source, via: previous ? `${previous.via},${result.provider}` : `factcheck:${result.provider}` });
    }
  }
  // No provider verdict, quote, stance or confidence is inherited. Every URL
  // must be read and assessed by the existing evidence pipeline.
  return [...candidates.values()];
}

export async function triageClaims(text, env, { provider = "claimbuster", fetchImpl } = {}) {
  if (!["claimbuster", "lenz"].includes(provider)) return { provider, status: "unsupported", claims: [], error: "Choose claimbuster or lenz" };
  if (!enabled(provider, env)) return { provider, status: "disabled", claims: [] };
  const key = provider === "lenz" ? "LENZ_API_KEY" : "CLAIMBUSTER_API_KEY";
  if (!configured(env, key)) return { provider, status: "needs_key", claims: [], error: `${key} is not configured` };
  return runProvider(provider, async () => {
    const raw = provider === "lenz"
      ? await request(`${endpoint(env, "LENZ_API_URL", "https://lenz.io/api/v1")}/extract`, { fetchImpl, timeoutMs: 30000, headers: bearer(env[key]), json: { text } })
      : await request(`${endpoint(env, "CLAIMBUSTER_API_URL", "https://idir.uta.edu/claimbuster/api/v2")}/score/text/`, { fetchImpl, timeoutMs: 20000, headers: { "x-api-key": env[key] }, json: { input_text: text } });
    const rows = provider === "lenz" ? raw.identified_claims ?? (raw.claim ? [raw.claim] : []) : raw.results;
    if (!Array.isArray(rows)) throw new ProviderError("error", "Invalid claim extraction response");
    return { claims: rows.map((r) => typeof r === "string" ? { claim: r, checkworthiness: null } : { claim: r.text, checkworthiness: r.score })
      .filter((r) => typeof r.claim === "string" && r.claim.trim()), status: "ok" };
  });
}
