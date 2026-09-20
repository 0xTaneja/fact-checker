export class ProviderError extends Error {
  constructor(status, message, details = {}) { super(message); this.status = status; Object.assign(this, details); }
}
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const integer = (value, fallback, min, max) => Number.isFinite(Number(value)) && value !== "" && value != null
  ? Math.min(max, Math.max(min, Math.floor(Number(value)))) : fallback;

export function publicUrl(value) {
  try {
    const u = new URL(String(value));
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || h.endsWith(".local") || h.endsWith(".internal") || h.includes(":") || /^\d+\.\d+\.\d+\.\d+$/.test(h)) return null;
    return u.href;
  } catch { return null; }
}

// Error messages never contain request URLs, bearer tokens, response bodies or
// signed download parameters. The provider's request ID is enough for support.
export async function request(url, { json, headers = {}, method = json === undefined ? "GET" : "POST", timeoutMs = 20000,
  fetchImpl = fetch, retries = method === "GET" ? 1 : 0, signal, maxBytes = 8_000_000, raw = false } = {}) {
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      const deadline = AbortSignal.timeout(timeoutMs);
      response = await fetchImpl(url, {
        method, headers: { Accept: "application/json", ...(json === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
        ...(json === undefined ? {} : { body: JSON.stringify(json) }),
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        // Credentials must never follow a redirect to an unrelated host.
        redirect: Object.keys(headers).some((h) => /authorization|api.?key|token/i.test(h)) ? "error" : "follow",
      });
      if ((response.status === 429 || response.status >= 500) && attempt < retries) {
        const retryAfter = response.headers.get("retry-after");
        const delay = retryAfter ? (/^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()) : 500;
        await response.body?.cancel();
        if (!Number.isFinite(delay) || delay > 3000 || signal?.aborted) throw new ProviderError(response.status === 429 ? "rate_limited" : "error", `HTTP ${response.status}; retry later`);
        await pause(Math.max(0, delay));
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new ProviderError(response.status === 429 ? "rate_limited" : [401, 403].includes(response.status) ? "access_denied" : "error", `HTTP ${response.status}`, { httpStatus: response.status });
      }
      if (Number(response.headers.get("content-length")) > maxBytes) throw new ProviderError("error", "Response exceeds the size limit");
      const chunks = []; let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.length;
        if (size > maxBytes) throw new ProviderError("error", "Response exceeds the size limit");
        chunks.push(chunk);
      }
      const text = Buffer.concat(chunks).toString();
      if (raw) return { text, headers: response.headers, url: response.url || String(url) };
      try { return JSON.parse(text); } catch { throw new ProviderError("error", "Expected JSON from provider"); }
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      throw new ProviderError(e.name === "TimeoutError" || e.name === "AbortError" || signal?.aborted ? "timeout" : "error",
        e.name === "TimeoutError" || e.name === "AbortError" || signal?.aborted ? "Provider deadline exceeded" : "Provider request failed");
    }
  }
}

export async function runProvider(id, fn) {
  const start = Date.now();
  try { return { provider: id, status: "ok", ...await fn(), elapsedMs: Date.now() - start, checkedAt: new Date().toISOString() }; }
  catch (e) { return { provider: id, status: e.status ?? "error", error: e instanceof ProviderError ? e.message : "Provider returned an invalid response", elapsedMs: Date.now() - start, checkedAt: new Date().toISOString() }; }
}
