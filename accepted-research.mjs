import {
  acceptedSource,
  sourceHost,
  sameSourceHost,
  countedEvidence,
} from "./source-policy.mjs";
import { acceptedDomainsForSearch } from "./source-registry.mjs";
import { keywordQuery } from "./retrievers.mjs";

export function acceptedSearchQuery(text, round) {
  if (!round) return String(text).slice(0, 380);
  if (round === 1) return keywordQuery(text, 16).slice(0, 380);
  // Another neutral phrasing, without discarding numeric/date qualifiers.
  const words = String(text)
    .split(/\s+/)
    .filter(
      (w) =>
        !/^(according|approximately|about|that|the|a|an|has|have|had|was|were|is|are|while|which)$/i.test(
          w,
        ),
    );
  return words.join(" ").slice(0, 380);
}

/** Search providers are restricted at the API and checked again locally. */
export async function searchAcceptedSources(
  claim,
  env,
  registry,
  { round = 0, exclude = [], fetchImpl = globalThis.fetch } = {},
) {
  const domains = acceptedDomainsForSearch(registry).filter(
    (d) => !exclude.some((h) => sameSourceHost(d, h)),
  );
  const query = acceptedSearchQuery(claim.claim, round),
    errors = [];
  if (!domains.length) return { results: [], errors, query };
  const ask = async (name, url, init, pick) => {
    try {
      const response = await fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        const reason =
          [432, 433].includes(response.status) && name.startsWith("tavily")
            ? "usage limit reached"
            : [401, 403].includes(response.status)
              ? "access unavailable"
              : response.status === 429
                ? "rate limit reached"
                : "request failed";
        errors.push(`${name}: ${reason} (HTTP ${response.status})`);
        return [];
      }
      const rows = pick(await response.json());
      if (!Array.isArray(rows)) throw new Error("Invalid search response");
      return rows.map((r) => ({
        url: r.url,
        title: r.title,
        date: r.published_date ?? r.publishedDate ?? r.page_age,
        snippet: (r.content ?? r.description)?.slice(0, 200),
        via: `accepted:${name}:${round + 1}`,
      }));
    } catch {
      errors.push(`${name}: search unavailable`);
      return [];
    }
  };
  const requests = [];
  // Tavily supports at most 300 include_domains; don't silently truncate a
  // growing registry. Later rounds use smaller batches for more outlet variety.
  if (env.TAVILY_API_KEY) {
    const size = round === 2 ? 80 : 300;
    for (let i = 0; i < domains.length; i += size) {
      for (const topic of round === 0 ? ["general", "news"] : ["general"]) {
        requests.push(
          ask(
            `tavily-${topic}`,
            "https://api.tavily.com/search",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${env.TAVILY_API_KEY}`,
              },
              body: JSON.stringify({
                query,
                topic,
                search_depth: "advanced",
                max_results: 12,
                include_domains: domains.slice(i, i + size),
                include_domains_mode: "restrict",
                include_answer: false,
              }),
            },
            (b) => b.results,
          ),
        );
      }
    }
  }
  if (env.EXA_API_KEY)
    for (let i = 0; i < domains.length; i += 1200) {
      requests.push(
        ask(
          "exa",
          "https://api.exa.ai/search",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-api-key": env.EXA_API_KEY,
            },
            body: JSON.stringify({
              query,
              includeDomains: domains.slice(i, i + 1200),
              numResults: 15,
              type: "auto",
            }),
          },
          (b) => b.results,
        ),
      );
    }
  let results = (await Promise.all(requests)).flat();
  // Existing Brave credentials can keep research running when both native
  // domain-filter providers are unavailable. Results still pass the same gate.
  if (
    (!requests.length || errors.length === requests.length) &&
    (env.BRAVE_API_KEY || env.BRAVE_SEARCH_API_KEY)
  ) {
    const batch = domains.slice(
      (round * 15) % domains.length,
      ((round * 15) % domains.length) + 15,
    );
    const q = `${keywordQuery(claim.claim, 10)} (${batch.map((d) => `site:${d}`).join(" OR ")})`;
    results = await ask(
      "brave",
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=20`,
      {
        headers: {
          "X-Subscription-Token": env.BRAVE_API_KEY || env.BRAVE_SEARCH_API_KEY,
          Accept: "application/json",
        },
      },
      (b) => b.web?.results ?? [],
    );
  }
  if (!requests.length && !env.BRAVE_API_KEY && !env.BRAVE_SEARCH_API_KEY)
    errors.push("No approved-domain search provider is configured");
  // A provider ignoring its domain restriction cannot admit an unapproved URL.
  const rejected = results.filter(
    (r) => !acceptedSource(r.url, registry),
  ).length;
  return {
    results: results.filter((r) => acceptedSource(r.url, registry)),
    rejected,
    errors,
    query,
  };
}

/** Retry based on verified evidence, never just the number of returned hits. */
export async function researchAcceptedEvidence({
  initial,
  registry,
  assess,
  search,
  prepare = (s) => s,
  evaluate = (s) => s,
  origins = [],
  keyOf = (s) => s.url,
  withinTime = () => true,
  onProgress = () => {},
  target = 3,
  maxRounds = 3,
  maxSources = 36,
}) {
  const seen = new Set(),
    sources = [],
    rounds = [];
  let pool = initial,
    pending = [],
    attempted = 0,
    excluded = 0,
    duplicates = 0,
    budgetSkipped = 0;
  let stopReason = "search_limit",
    eligible = [],
    errorCount = 0;
  for (let round = 0; round < maxRounds; round++) {
    if (round > 0) {
      if (!withinTime()) {
        stopReason = "time_limit";
        break;
      }
      onProgress(
        `Only ${eligible.length} verified approved sources so far; searching approved outlets again…`,
      );
      const answer = await search(
        round,
        eligible.map((s) => sourceHost(s.url)),
      );
      pool = [...pending, ...answer.results];
      errorCount += answer.errors?.length ?? 0;
      excluded += answer.rejected ?? 0;
      rounds.push({
        round: round + 1,
        query: answer.query,
        searchErrors: answer.errors ?? [],
        found: pool.length,
      });
    } else rounds.push({ round: 1, found: pool.length, searchErrors: [] });
    const fresh = pool.filter((c) => {
      if (
        !acceptedSource(c?.url, registry) ||
        origins.some((h) => sameSourceHost(sourceHost(c.url), h))
      ) {
        excluded++;
        return false;
      }
      const key = keyOf(c);
      if (seen.has(key)) {
        duplicates++;
        return false;
      }
      seen.add(key);
      return true;
    });
    const sorted = prepare(fresh);
    const batch = sorted.slice(
      0,
      Math.min(round ? 9 : 18, maxSources - attempted),
    );
    // Keep approved candidates that haven't been read, even if the next
    // provider query is empty or fails. Never re-read an assessed URL.
    pending = sorted.slice(batch.length);
    for (const c of pending) seen.delete(keyOf(c));
    budgetSkipped = pending.length;
    attempted += batch.length;
    const assessed = batch.length ? await assess(batch) : [];
    sources.push(...assessed.filter((s) => acceptedSource(s.url, registry)));
    eligible = evaluate(sources).filter(countedEvidence);
    const publishers = [];
    for (const s of eligible) {
      const h = sourceHost(s.url);
      if (!publishers.some((p) => sameSourceHost(p, h))) publishers.push(h);
    }
    Object.assign(rounds.at(-1), {
      assessed: batch.length,
      counted: eligible.length,
      independentPublishers: publishers.length,
    });
    if (publishers.length >= target) {
      stopReason = "enough_evidence";
      break;
    }
    if (attempted >= maxSources) {
      stopReason = "source_limit";
      break;
    }
  }
  if (!attempted && errorCount) stopReason = "search_unavailable";
  return {
    sources,
    diagnostics: {
      target,
      rounds,
      attempted,
      excluded,
      duplicates,
      budgetSkipped,
      eligibleSources: eligible.length,
      stopReason,
    },
  };
}
