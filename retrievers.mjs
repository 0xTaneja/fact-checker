// Probe B retrievers — one function per search API, normalized result shape:
// { url, title, snippet?, date?, via } . Each returns [] when its key is absent.

import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unblockerFetch } from "./lib.mjs";

const STOP = new Set("the a an and or of in on at to for with by from as is are was were has have had be been this that its their his her they it he she we you not no also over under about after before during between more most than up down out into amid".split(" "));

// Deterministic keyword query: proper nouns, numbers, quoted phrases survive.
export function keywordQuery(claim, max = 9) {
  const words = claim.replace(/["""'']/g, "").split(/[^A-Za-z0-9$%.]+/).filter(Boolean);
  const picked = [];
  for (const w of words) {
    const isNum = /\d/.test(w);
    const isProper = /^[A-Z]/.test(w) && !STOP.has(w.toLowerCase());
    const isRare = w.length > 6 && !STOP.has(w.toLowerCase());
    if ((isNum || isProper || isRare) && !picked.includes(w)) picked.push(w);
    if (picked.length >= max) break;
  }
  return picked.join(" ");
}

// The two queries an arm makes are independent, so they go together rather than
// one after the other. Only Brave stays serial below, and only because its free
// tier allows one request per second.
/** One Tavily call. The claims pipeline pairs two of these; rewind makes one
 *  per fact with `include_raw_content` so the page text arrives with the hit. */
export async function tavilySearch(query, env, opts = {}) {
  if (!env.TAVILY_API_KEY) return null;
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.TAVILY_API_KEY}` },
    body: JSON.stringify({ query: String(query).slice(0, 380), search_depth: "advanced", max_results: 10, ...opts }),
    signal: AbortSignal.timeout(40_000),
  });
  if (!res.ok) return [{ error: `tavily ${res.status}: ${(await res.text()).slice(0, 150)}` }];
  const body = await res.json();
  return (body.results ?? []).map((r) => ({
    url: r.url, title: r.title, snippet: r.content?.slice(0, 200),
    raw: r.raw_content ?? null, date: r.published_date,
    via: opts.topic ? "tavily:news" : "tavily:web",
  }));
}

export async function tavily(claim, env) {
  if (!env.TAVILY_API_KEY) return null;
  const both = await Promise.all([
    tavilySearch(claim.claim, env, { topic: "news" }),
    tavilySearch(claim.claim, env),
  ]);
  return both.flat();
}

/**
 * One domain-restricted Tavily search, used only to widen the pool toward an
 * underrepresented side of a claim's bias mix (see the balance check in
 * pipeline.mjs). `domains` are real outlets already carrying that bias label
 * in the vendored ratings table — this never invents a source, it just asks
 * Tavily to look harder among outlets already known to lean that way.
 */
export async function tavilyBalance(claim, env, domains, bucket) {
  if (!env.TAVILY_API_KEY || !domains?.length) return [];
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.TAVILY_API_KEY}` },
    body: JSON.stringify({
      query: claim.claim.slice(0, 380), search_depth: "advanced", max_results: 10, include_domains: domains,
    }),
    signal: AbortSignal.timeout(40_000),
  });
  if (!res.ok) return [{ error: `tavily ${res.status}: ${(await res.text()).slice(0, 150)}` }];
  const body = await res.json();
  return (body.results ?? []).map((r) => ({
    url: r.url, title: r.title, snippet: r.content?.slice(0, 200), date: r.published_date,
    via: `tavily:balance-${bucket}`,
  }));
}

export async function exa(claim, env) {
  if (!env.EXA_API_KEY) return null;
  const search = async (cat) => {
    const res = await fetch("https://api.exa.ai/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": env.EXA_API_KEY },
      body: JSON.stringify({ query: claim.claim.slice(0, 380), numResults: 10, type: "auto", ...(cat ? { category: cat } : {}) }),
      signal: AbortSignal.timeout(40_000),
    });
    if (!res.ok) return [{ error: `exa[${cat ?? "web"}] ${res.status}: ${(await res.text()).slice(0, 150)}` }];
    const body = await res.json();
    return (body.results ?? []).map((r) => ({ url: r.url, title: r.title, date: r.publishedDate, via: `exa:${cat ?? "web"}` }));
  };
  // "tweet" category removed by Exa (2026) — X coverage comes from xsearch.
  return (await Promise.all([search(null), search("personal site")])).flat();
}

// Serial, unlike the arms above: the free tier allows one request per second.
export async function brave(claim, env) {
  if (!env.BRAVE_API_KEY) return null;
  const q = encodeURIComponent(keywordQuery(claim.claim));
  const endpoints = [
    ["web/search", (b) => b.web?.results, "brave:web"],
    ["news/search", (b) => b.results, "brave:news"],
  ];
  const out = [];
  for (const [i, [path, pick, via]] of endpoints.entries()) {
    // Spaced before the call rather than after it, so the last request does not
    // leave a second of dead time behind it.
    if (i > 0) await new Promise((r) => setTimeout(r, 1100));
    const res = await fetch(`https://api.search.brave.com/res/v1/${path}?q=${q}&count=10`, {
      headers: { "X-Subscription-Token": env.BRAVE_API_KEY, Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) { out.push({ error: `${via} ${res.status}: ${(await res.text()).slice(0, 150)}` }); continue; }
    for (const r of pick(await res.json()) ?? []) out.push({ url: r.url, title: r.title, snippet: r.description?.slice(0, 200), date: r.age ?? r.page_age, via });
  }
  return out;
}

// Distinctive quoted phrases for an OR query — catches paraphrased posts the
// strict-AND keyword query misses (coverage-audit fix).
export function distinctivePhrases(claim, max = 6) {
  const phrases = [];
  // Proper-noun runs of 2+ words ("Ethereum Foundation", "Markwayne Mullin")
  for (const m of claim.matchAll(/([A-Z][A-Za-z0-9.&'-]+(?: [A-Z][A-Za-z0-9.&'-]+)+)/g)) {
    if (!phrases.includes(m[1])) phrases.push(m[1]);
  }
  // Distinctive single proper nouns (BioCatch, Permira) — skip sentence-common
  // capitalized words via a length/lowercase-body heuristic.
  for (const m of claim.matchAll(/(?:^|\s)([A-Z][a-zA-Z0-9]{4,})/g)) {
    const w = m[1];
    if (!STOP.has(w.toLowerCase()) && !phrases.some((p) => p.includes(w))) phrases.push(w);
  }
  // Distinctive numbers with units ($58.6 billion, 12,467 ETH, 20%)
  for (const m of claim.matchAll(/(\$?[\d,.]+%?(?: (?:billion|million|trillion|gigawatts?|ETH|BTC))?)/g)) {
    const v = m[1].trim();
    if (v.length >= 3 && /\d/.test(v) && !phrases.includes(v)) phrases.push(v);
  }
  return phrases.slice(0, max);
}

export function phraseOrQuery(claim, max = 4) {
  return distinctivePhrases(claim, max).map((p) => (p.includes(" ") ? `"${p}"` : p)).join(" OR ");
}

// twitterapi.io advanced_search — same endpoint/auth news-worker uses.
// Two queries per claim: strict-AND keywords + OR-of-distinctive-phrases;
// windowed by since_time/until_time when the claim has a date (the date-string
// since:/until: operators are unsupported per their docs).
export async function xsearch(claim, env) {
  if (!env.TWITTERAPI_IO_KEY) return null;
  let window = "";
  if (claim.story_date) {
    const t = Date.parse(claim.story_date);
    if (!Number.isNaN(t)) {
      const since = Math.floor(t / 1000) - 60 * 86400;
      const until = Math.min(Math.floor(t / 1000) + 120 * 86400, Math.floor(Date.now() / 1000));
      window = ` since_time:${since} until_time:${until}`;
    }
  }
  const queries = [keywordQuery(claim.claim, 6)];
  const orQ = phraseOrQuery(claim.claim);
  if (orQ) queries.push(orQ);
  // Strict-AND with 6 terms often over-filters — add a looser 3-term variant.
  const loose = keywordQuery(claim.claim, 3);
  if (loose && !queries.includes(loose)) queries.push(loose);

  const search = async (q) => {
    const res = await fetch(`https://api.twitterapi.io/twitter/tweet/advanced_search?query=${encodeURIComponent(q + window)}&queryType=Latest`, {
      headers: { "X-API-Key": env.TWITTERAPI_IO_KEY, Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return [{ error: `xsearch ${res.status}: ${(await res.text()).slice(0, 150)}` }];
    const body = await res.json();
    return (body.tweets ?? []).slice(0, 12).map((t) => {
      const a = t.author ?? {};
      return {
        url: `https://x.com/${a.userName ?? "i"}/status/${t.id}`,
        title: `@${a.userName ?? "?"}: ${String(t.text ?? "").slice(0, 160)}`,
        date: t.createdAt,
        via: "twitterapi:x",
        // Carried through so the authority gate can judge who is speaking. All
        // of it arrives on the same response we already pay for.
        account: {
          kind: "x",
          handle: a.userName ?? null,
          name: a.name ?? null,
          followers: Number(a.followers ?? 0),
          location: a.location || null,
          bio: a.description || a.profile_bio?.description || null,
          isVerified: a.isVerified === true,
          isBlueVerified: a.isBlueVerified === true,
          isAutomated: a.isAutomated === true,
          createdAt: a.createdAt ?? null,
        },
      };
    });
  };

  return (await Promise.all(queries.map(search))).flat();
}

/**
 * One X account, looked up by handle.
 *
 * Used to *verify* a handle rather than to discover one. A model asked for an
 * organisation's account will produce a plausible handle whether or not it
 * exists, and a wrong link on an official-looking card is worse than no link,
 * so nothing is shown until this confirms the account is real and reports who
 * it actually is.
 */
export async function xProfile(handle, env) {
  const clean = String(handle ?? "").replace(/^@/, "").trim();
  if (!env.TWITTERAPI_IO_KEY || !/^[A-Za-z0-9_]{1,15}$/.test(clean)) return null;
  try {
    const res = await fetch(`https://api.twitterapi.io/twitter/user/info?userName=${encodeURIComponent(clean)}`, {
      headers: { "X-API-Key": env.TWITTERAPI_IO_KEY, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const d = (await res.json())?.data ?? {};
    if (!d.userName) return null;
    return {
      handle: d.userName,
      name: d.name ?? null,
      followers: Number(d.followers ?? 0),
      isVerified: d.isVerified === true,
      isBlueVerified: d.isBlueVerified === true,
      url: `https://x.com/${d.userName}`,
    };
  } catch {
    return null;
  }
}

// ── Bright Data SERP (same Direct API + zone news-worker uses) ──────────────
// Google SERP parsed to JSON via brd_json=1; powers the reddit and blog arms
// and a general organic arm (covers the Brave/Serper role).
async function brightSerp(query, env, via) {
  if (!env.BRIGHTDATA_API_KEY) return null;
  const zone = env.BRIGHTDATA_SERP_ZONE || "serp_api1";
  const target = `https://www.google.com/search?q=${encodeURIComponent(query)}&num=10&brd_json=1`;
  const res = await fetch("https://api.brightdata.com/request", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.BRIGHTDATA_API_KEY}` },
    body: JSON.stringify({ zone, url: target, format: "raw" }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) return [{ error: `${via} ${res.status}: ${(await res.text()).slice(0, 150)}` }];
  let data;
  try { data = JSON.parse(await res.text()); }
  catch { return [{ error: `${via}: non-JSON SERP response` }]; }
  return (data.organic ?? []).slice(0, 10).map((r) => ({
    url: r.link, title: r.title, snippet: r.description?.slice(0, 200), via,
  }));
}

/** Reddit's search JSON → our result shape, keeping the signals that let the
 *  authority gate tell a 10M-subscriber discussion from a 41-subscriber one. */
function fromRedditJson(text, via) {
  let posts;
  try {
    posts = (JSON.parse(text).data?.children ?? []).map((c) => c.data).filter(Boolean);
  } catch { return []; }
  return posts.slice(0, 10).map((p) => ({
    url: `https://www.reddit.com${p.permalink}`,
    title: `r/${p.subreddit}: ${String(p.title ?? "").slice(0, 130)}`,
    snippet: String(p.selftext ?? "").slice(0, 200),
    date: p.created_utc ? new Date(p.created_utc * 1000).toISOString() : undefined,
    via,
    // Reddit has no follower count, so standing comes from the community: how
    // far the post was voted up, and how large the subreddit voting is.
    account: {
      kind: "reddit",
      subreddit: p.subreddit ?? null,
      title: p.title ?? null,
      score: typeof p.score === "number" ? p.score : null,
      comments: typeof p.num_comments === "number" ? p.num_comments : null,
      ratio: typeof p.upvote_ratio === "number" ? p.upvote_ratio : null,
      subscribers: typeof p.subreddit_subscribers === "number" ? p.subreddit_subscribers : null,
      handle: p.author ?? null,
    },
  }));
}

/**
 * Reddit arm, three tiers deep.
 *
 * The search JSON is what we actually want — it is the only path that carries
 * upvotes and subreddit size, and without those a reddit post cannot be ranked
 * at all. Reddit blocks datacentre IPs, so when the direct call fails we go
 * back for the same JSON through the unblocker rather than settling for a SERP.
 * The Bright Data site: search is the last resort: it finds the posts but knows
 * nothing about them.
 */
export async function reddit(claim, env) {
  const q = keywordQuery(claim.claim, 6);
  const searchUrl = `https://www.reddit.com/search.json?q=${encodeURIComponent(q)}&limit=10&sort=relevance&t=all`;

  try {
    const res = await fetch(searchUrl, {
      headers: { "User-Agent": "geo-news-worker/1.0 (+https://news.geobrowser.io)", Accept: "application/json" },
      signal: AbortSignal.timeout(25_000),
    });
    if (res.ok) {
      const posts = fromRedditJson(await res.text(), "reddit:search");
      if (posts.length) return posts;
    }
  } catch {}

  const unblocked = await unblockerFetch(searchUrl, env, { timeoutMs: 45_000 });
  if (!unblocked.error) {
    const posts = fromRedditJson(unblocked.body, "reddit:unblocked");
    if (posts.length) return posts;
  }

  // Nothing left but the SERP. These carry no score or subscriber count, so the
  // gate can only judge them on relevance — never drop them for thin support.
  const serp = (await brightSerp(`site:reddit.com ${q}`, env, "brightdata:reddit")) ?? [];
  return serp.map((r) => (r.url
    ? {
      ...r,
      account: {
        kind: "reddit",
        subreddit: r.url.match(/reddit\.com\/r\/([^/]+)/i)?.[1] ?? null,
        title: r.title ?? null,
        score: null,
        comments: null,
        ratio: null,
        subscribers: null,
        handle: null,
      },
    }
    : r));
}

// Blog arm patch: newsletter/blog platforms Exa's personal-site misses.
export async function blogs(claim, env) {
  const q = keywordQuery(claim.claim, 6);
  return brightSerp(`(site:substack.com OR site:medium.com OR site:mirror.xyz) ${q}`, env, "brightdata:blogs");
}

// General Google organic arm via Bright Data (the Brave/Serper coverage role).
export async function gserp(claim, env) {
  return brightSerp(keywordQuery(claim.claim, 8), env, "brightdata:google");
}

// ── Professional fact-checks (ClaimReview) ──────────────────────────────────

/**
 * What the professionals already concluded.
 *
 * Google's Fact Check Tools API indexes ClaimReview markup published by IFCN
 * signatories — PolitiFact, FactCheck.org, AFP Factuel, Full Fact, Snopes and
 * the rest. Two uses, the same endpoint:
 *
 *   by claim text  has anyone already ruled on this exact claim
 *   by claimant    every claim by this speaker that a fact-checker reviewed —
 *                  which is a track record, sourced externally, needing no
 *                  database of our own
 *
 * Errors are returned rather than swallowed. An empty fact-check section has to
 * mean "nobody has checked this", and a disabled API returning nothing quietly
 * would say the same thing while meaning something else entirely.
 */
async function claimReviewSearch(query, env, { pageSize = 10, publisher = null } = {}) {
  if (!env.FACTCHECK_API_KEY) return { error: "no FACTCHECK_API_KEY configured" };
  if (!query?.trim()) return { reviews: [] };
  const params = new URLSearchParams({
    query: query.slice(0, 200), languageCode: "en",
    pageSize: String(pageSize), key: env.FACTCHECK_API_KEY,
    ...(publisher ? { reviewPublisherSiteFilter: publisher } : {}),
  });
  try {
    const res = await fetch(`https://factchecktools.googleapis.com/v1alpha1/claims:search?${params}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const reason = (() => {
        try { return JSON.parse(body).error?.message; } catch { return null; }
      })();
      return { error: `fact-check API ${res.status}${reason ? `: ${reason.slice(0, 120)}` : ""}` };
    }
    const claims = (await res.json()).claims ?? [];
    const reviews = claims.flatMap((c) => (c.claimReview ?? []).map((r) => ({
      claim: c.text ?? null,
      claimant: c.claimant ?? null,
      claimDate: c.claimDate ?? null,
      publisher: r.publisher?.name ?? r.publisher?.site ?? "unknown",
      publisherSite: r.publisher?.site ?? null,
      url: r.url ?? null,
      title: r.title ?? null,
      rating: r.textualRating ?? null,
      reviewDate: r.reviewDate ?? null,
    })));
    return { reviews };
  } catch (e) {
    return { error: `fact-check search failed (${String(e?.message ?? e).slice(0, 60)})` };
  }
}

// ── Professional fact-checkers as a search arm ──────────────────────────────
//
// The prior-rulings lookups above find published ClaimReview verdicts. This is
// different: it searches the fact-checkers' own sites for ARTICLES about the
// claim, which then enter the candidate pool to be read, judged and quoted
// like any other source — a fact-checker's reporting as evidence, not just its
// one-word rating. Three lanes, all free:
//
//   tavily:factcheckers  the 369-domain national bucket from the Claim
//                        Solutions tab, as a domain-restricted search — one
//                        query covers Snopes, PolitiFact, AFP, Full Fact and
//                        everyone else at once
//   factcheck.org        their own wp-json search — more precise than a web
//                        search on their site, and free of a key entirely
//   snopes:rss           the live feed's ~20 newest items, title-matched —
//                        tiny window, but Snopes is absent from the DC feed
//                        and its archive cannot be searched without scraping

export async function factcheckers(claim, env) {
  const q = keywordQuery(claim.claim, 6);
  if (!q) return [];

  const bucket = async () => {
    if (!env.TAVILY_API_KEY) return [];
    const domains = publisherScopes();
    const national = [...domains.entries()].filter(([, s]) => s === "national").map(([d]) => d);
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.TAVILY_API_KEY}` },
      body: JSON.stringify({
        query: claim.claim.slice(0, 380), max_results: 8,
        // Tavily caps the domain list; the bucket is alphabetical, so a plain
        // slice keeps an arbitrary-but-stable 300 of the 369.
        include_domains: national.slice(0, 300),
      }),
      signal: AbortSignal.timeout(40_000),
    });
    if (!res.ok) return [{ error: `factcheckers ${res.status}: ${(await res.text()).slice(0, 120)}` }];
    return ((await res.json()).results ?? []).map((r) => ({
      url: r.url, title: r.title, snippet: r.content?.slice(0, 200), date: r.published_date,
      via: "tavily:factcheckers",
    }));
  };

  const factcheckOrg = async () => {
    const res = await fetch(
      `https://www.factcheck.org/wp-json/wp/v2/posts?search=${encodeURIComponent(q)}&per_page=6&_fields=link,title,date`,
      { signal: AbortSignal.timeout(20_000), headers: { "User-Agent": "Mozilla/5.0 (compatible; geo-fact-checker)" } },
    );
    if (!res.ok) return [{ error: `factcheck.org ${res.status}` }];
    return (await res.json()).map((p) => ({
      url: p.link, title: String(p.title?.rendered ?? "").replace(/&#\d+;|&[a-z]+;/g, "'"),
      date: p.date, via: "factcheck.org",
    }));
  };

  const snopesRss = async () => {
    const res = await fetch("https://www.snopes.com/feed/", {
      signal: AbortSignal.timeout(20_000), headers: { "User-Agent": "Mozilla/5.0 (compatible; geo-fact-checker)" },
    });
    if (!res.ok) return [{ error: `snopes ${res.status}` }];
    const xml = await res.text();
    const terms = q.toLowerCase().split(" ").filter(Boolean);
    const items = [];
    for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const title = /<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/.exec(m[1])?.[1]?.trim();
      const link = /<link>([\s\S]*?)<\/link>/.exec(m[1])?.[1]?.trim();
      const date = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(m[1])?.[1]?.trim();
      if (!title || !link) continue;
      const hay = title.toLowerCase();
      if (terms.filter((t) => hay.includes(t)).length >= 2) {
        items.push({ url: link, title, date, via: "snopes:rss" });
      }
    }
    return items;
  };

  const settled = await Promise.allSettled([bucket(), factcheckOrg(), snopesRss()]);
  return settled.flatMap((s) => (s.status === "fulfilled" ? s.value : [{ error: String(s.reason).slice(0, 120) }]));
}

// ── The Data Commons ClaimReview mirror ─────────────────────────────────────
//
// The bulk feed (CC BY) as a local corpus — see scripts/refresh-claimreview.mjs
// for why it exists. It runs BESIDE the query API, never instead of it: the two
// lanes answer together and merge, because each holds rulings the other lacks
// (the API's crawled publishers vs the feed's markup-tool submitters, plus the
// feed's explanations and appearance URLs the API never returns). Where the
// mirror file is absent — fresh clone, serverless — the lane is quietly empty.

let _dc;
export function dcCorpus() {
  if (_dc === undefined) {
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "data");
    let rows = null;
    try {
      rows = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, "claimreview.json.gz"))).toString()).reviews ?? null;
    } catch { /* no mirror on this machine */ }
    // EUvsDisinfo cases ride the same lane: each is a professional ruling on a
    // claim, in the same row shape, from the one corpus outside ClaimReview.
    // The disproof lives behind their site's bot wall, so `explanation` is
    // null and the link carries the reader there.
    try {
      const eu = JSON.parse(fs.readFileSync(path.join(dir, "euvsdisinfo.json"), "utf8")).cases ?? [];
      const mapped = eu.map((c) => ({
        claim: c.claim, claimant: null, claimDate: null,
        publisher: "EUvsDisinfo (EU StratCom)", publisherSite: "euvsdisinfo.eu",
        url: c.url, title: null, rating: "Disinformation", reviewDate: c.reviewDate,
        explanation: null, appearances: [],
      }));
      rows = rows ? rows.concat(mapped) : mapped;
    } catch { /* no EU harvest on this machine */ }
    _dc = rows;
  }
  return _dc;
}

/** Each ruling's own distinctive terms, computed once per process — the
 *  reverse direction of the match needs them for every lookup. */
let _dcRulingTerms;
function dcRulingTerms(corpus) {
  if (!_dcRulingTerms) {
    // Terms under four characters are poison in the reverse direction: a
    // ruling whose "claim" is spaced-out shouting ("N O T I C I A …") yields
    // ten single-letter terms that substring-match every claim on earth.
    _dcRulingTerms = corpus.map((r) =>
      r.claim ? keywordQuery(r.claim, 10).toLowerCase().split(" ").filter((t) => t.length >= 4) : null,
    );
  }
  return _dcRulingTerms;
}

/** Rulings on this claim from the mirror: a review matches when most of the
 *  claim's distinctive terms appear in its claim text. Strong matches first. */
function dcFactchecks(claimText) {
  const corpus = dcCorpus();
  if (!corpus) return [];
  const terms = keywordQuery(claimText, 12).toLowerCase().split(" ").filter(Boolean);
  // One or two terms match half the corpus; that is noise, not a lookup.
  if (terms.length < 3) return [];
  // Names and countries are cheap — "donald trump united states" matches every
  // Trump ruling in the corpus. A number is the opposite: when the claim turns
  // on one, a ruling that lacks it is about something else, however many of
  // the other words it shares.
  const numeric = terms.filter((t) => /\d/.test(t));
  // A matched number carries most of the precision on its own — rulings often
  // phrase the claim without its claimant ("The U.S. has given Ukraine $350
  // billion"), so demanding many shared words on top of the number loses the
  // exact rulings this lookup exists to find. Without a number, shared words
  // are all there is, and names are the cheapest of them — so the bar is high.
  const need = numeric.length ? 3 : Math.max(3, Math.ceil(terms.length * 0.7));
  // A long term matches on its stem — the claim says "stokes", the ruling says
  // "stoke", and losing that pair to morphology is how an exact ruling misses
  // the bar. Six characters keeps "deliberately"/"deliberate" together without
  // letting short words blur into each other.
  const matches = (hay, t) => hay.includes(t) || (t.length > 6 && hay.includes(t.slice(0, 6)));
  const claimHay = claimText.toLowerCase();
  const hits = [];
  const rTerms = dcRulingTerms(corpus);
  for (let i = 0; i < corpus.length; i++) {
    const r = corpus[i];
    if (!r.claim) continue;
    const hay = r.claim.toLowerCase();
    if (numeric.length && !numeric.some((t) => hay.includes(t))) continue;
    let n = 0;
    for (const t of terms) if (matches(hay, t)) n++;
    // Both directions, because either side can carry extra clauses: forward —
    // most of the claim's terms appear in the ruling; reverse — the ruling's
    // own distinctive terms are nearly all inside the claim, which stays
    // precise however long the claim runs on, since it is the ruling that
    // must be contained.
    let hit = n >= need;
    if (!hit && rTerms[i] && rTerms[i].length >= 4) {
      let m = 0;
      for (const t of rTerms[i]) if (matches(claimHay, t)) m++;
      hit = m / rTerms[i].length >= 0.8;
      if (hit) n = m;
    }
    if (hit) hits.push([n, r]);
  }
  return hits.sort((a, b) => b[0] - a[0]).slice(0, 20).map(([, r]) => r);
}

/** Every ruling in the mirror naming this speaker as the claimant — the
 *  corpus-scale join the query API cannot do. Newest first. */
function dcSpeaker(name) {
  const corpus = dcCorpus();
  if (!corpus) return [];
  const n = String(name).toLowerCase();
  return corpus
    .filter((r) => r.claimant && r.claimant.toLowerCase().includes(n))
    .sort((a, b) => String(b.reviewDate ?? "").localeCompare(String(a.reviewDate ?? "")))
    .slice(0, 60);
}

// ── Publisher scope ─────────────────────────────────────────────────────────

/**
 * How wide a fact-check publisher's beat is, from the directory's Claim
 * Solutions tab. Armando's instruction: national and state yes, single-city
 * desks no — a "9News Truth Test" ruling on a county commissioner is not
 * evidence about a national claim, and with ten results to fill it can push out
 * the publisher that actually covered the story.
 *
 * It ranks rather than filters, and that is deliberate. The directory files NPR
 * Fact Check as "Local / city" and PolitiFact — the flagship — as "State /
 * province", so a hard drop on this column would delete the two best US sources
 * we have. Ranking gets the same result where the data is right and costs
 * nothing where it is wrong.
 */
let _scopes;
function publisherScopes() {
  if (!_scopes) {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "data", "factcheck-publishers.json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    _scopes = new Map();
    for (const d of raw.local) _scopes.set(d, "local");
    for (const d of raw.state) _scopes.set(d, "state");
    for (const d of raw.national) _scopes.set(d, "national");
  }
  return _scopes;
}

const SCOPE_RANK = { national: 0, state: 1, unknown: 2, local: 3 };

function scopeOfPublisher(site) {
  if (!site) return "unknown";
  const host = String(site).replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0].toLowerCase();
  return publisherScopes().get(host) ?? "unknown";
}

/**
 * Existing professional rulings on this claim, widest beat first.
 *
 * Asks for more than it keeps: the ranking is only worth anything if there is
 * something to rank, and a page of ten filled by city desks cannot be reordered
 * into national coverage that was never fetched.
 */
export async function factchecks(claim, env) {
  // Both lanes at once — the API and the local mirror each hold rulings the
  // other lacks, so neither is a fallback for the other.
  const api = await claimReviewSearch(keywordQuery(claim.claim, 7), env, { pageSize: 30 });
  const seen = new Set();
  const ranked = [...(api.reviews ?? []), ...dcFactchecks(claim.claim)]
    .filter((r) => r.url && !seen.has(r.url) && seen.add(r.url))
    .map((r) => ({ ...r, scope: scopeOfPublisher(r.publisherSite) }))
    .sort((a, b) => SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope]);
  // The API's error still matters when the mirror also found nothing — an empty
  // section has to mean "nobody has ruled", not "the key is missing".
  if (!ranked.length && api.error) return api;
  return { reviews: ranked.slice(0, 10) };
}

/**
 * Fact-checkers that record WHO made the claim.
 *
 * Most do not. The ClaimReview `claimant` field is optional and the majority
 * fill it with wherever a claim spread — measured across a Trump query, Snopes,
 * AP, Lead Stories and USA Today returned "x.com", "facebook.com" or nothing at
 * all, while these three name the person 8, 10 and 10 times out of 10.
 *
 * A general search is useless for this: it matches claim text, so it returns
 * everything written *about* someone rather than everything *by* them. On the
 * same query it found one usable row in twenty.
 */
const SPEAKER_INDEXED = ["politifact.com", "factcheck.org", "washingtonpost.com"];

/**
 * PolitiFact's published tally for a speaker, from a vendored table.
 *
 * The rulings above are individual and recent; this is the whole history in one
 * number — 1,148 rulings on Donald Trump, 676 of them false or pants-on-fire.
 * It is a local lookup, which matters more than it sounds: the fact-check API
 * needs FACTCHECK_API_KEY, and without one the track record was simply blank.
 * This answers with no key, no quota and no network.
 *
 * Ratings are PolitiFact's own, reproduced under CC BY 4.0 — see
 * scripts/build-speaker-record.mjs for provenance.
 */
let _speakers;
const speakerKey = (name) =>
  String(name ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

export function publishedRecord(speaker) {
  if (!_speakers) {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "data", "speaker-record.json");
    try { _speakers = JSON.parse(fs.readFileSync(file, "utf8")).speakers ?? {}; }
    catch { _speakers = {}; }
  }
  return _speakers[speakerKey(speaker)] ?? null;
}

/**
 * A speaker's checked history — Armando's discourse integrity, as far as it can
 * be built without recording anything ourselves. It is only ever what other
 * fact-checkers have published, which is both its strength (independent of us)
 * and its limit: silent about anyone they have never covered, and heavily
 * weighted toward US politics, because that is who covers it.
 *
 * Two layers, because they fail differently. `reviews` are the individual
 * recent rulings and need the API; `record` is the published lifetime tally and
 * needs nothing. When the key is missing the record still answers, so a missing
 * key costs detail rather than the whole section.
 */
export async function speakerRecord(speaker, env) {
  const record = publishedRecord(speaker);
  const results = await Promise.all(
    SPEAKER_INDEXED.map((publisher) => claimReviewSearch(speaker, env, { pageSize: 20, publisher })),
  );
  const failed = results.find((r) => r.error);
  const seen = new Set();
  // The mirror joins by claimant across the whole corpus, so it reaches every
  // publisher that names speakers — not just the three the API path trusts.
  const reviews = [...results.flatMap((r) => r.reviews ?? []), ...dcSpeaker(speaker)]
    .filter((r) => r.url && !seen.has(r.url) && seen.add(r.url));
  // Every publisher failing is an outage worth reporting; one failing is not —
  // and neither is worth reporting as a failure when the tally came through.
  return reviews.length || !failed || record
    ? { reviews, record }
    : { error: failed.error, reviews: [], record: null };
}

// ── Wikipedia references arm — keyless ──────────────────────────────────────

/**
 * Links Wikipedia keeps for its own machinery rather than as citations.
 *
 * Two families: the encyclopaedia's own infrastructure, and the library
 * authority files that hang off every article about an institution — ISNI, VIAF,
 * Library of Congress identifiers. Both are metadata about the subject, never
 * reporting on it, and an article about a court is mostly made of them.
 */
const NOT_A_CITATION = new RegExp([
  "(^|\\.)(wikimedia|wikidata|wikisource|wiktionary|mediawiki)\\.org",
  "toolforge\\.org|geohack",
  "worldcat\\.org|isbnsearch|jstor\\.org/stable/\\d+$",
  "^https?://(dx\\.)?doi\\.|doi\\.org",
  "isni\\.org|viaf\\.org|id\\.loc\\.gov|d-nb\\.info|catalogue\\.bnf\\.fr|trove\\.nla\\.gov\\.au",
  "collections\\.yale\\.edu|legislink\\.org",
  "archive\\.org/(details|search)",
].join("|"), "i");

/**
 * The sources Wikipedia's editors chose, not Wikipedia itself.
 *
 * An article's reference list is a human-curated bibliography on that subject —
 * on average a better candidate pool than a search engine's first page, and it
 * reaches primary documents (agency statements, filings) that keyword search
 * buries. We are using Wikipedia's editors as a search engine, never as a
 * witness: the encyclopaedia article itself is a tertiary source and is held to
 * context by the pipeline.
 *
 * Worth least on the freshest claims, which is where it costs least too — a
 * ruling from three days ago has no article, so the search simply returns
 * nothing.
 */
export async function wikirefs(claim, env, { articles = 2, perArticle = 20 } = {}) {
  const api = "https://en.wikipedia.org/w/api.php";
  const opts = { headers: { "User-Agent": "geo-fact-check (dev@geobrowser.io)" }, signal: AbortSignal.timeout(20_000) };
  try {
    // The whole claim, not extracted keywords. Wikipedia's search reads natural
    // language well, and the keyword soup matched the wrong article entirely:
    // on a ballroom ruling it found the court's own page and returned its
    // library catalogue entries.
    const found = await fetch(
      `${api}?action=query&list=search&format=json&srlimit=${articles}&srsearch=${encodeURIComponent(claim.claim.slice(0, 300))}`,
      opts,
    );
    if (!found.ok) return [{ error: `wikirefs ${found.status}` }];
    const titles = ((await found.json()).query?.search ?? []).map((r) => r.title);
    if (!titles.length) return [];

    const perTitle = await Promise.all(titles.map(async (title) => {
      const res = await fetch(
        `${api}?action=query&prop=extlinks&format=json&ellimit=500&titles=${encodeURIComponent(title)}`,
        opts,
      );
      if (!res.ok) return [];
      const page = Object.values((await res.json()).query?.pages ?? {})[0] ?? {};
      return (page.extlinks ?? [])
        .map((l) => l["*"])
        .filter((u) => /^https?:\/\//.test(u ?? "") && !NOT_A_CITATION.test(u))
        .slice(0, perArticle)
        .map((url) => ({ url, title: `Cited by Wikipedia: ${title}`, via: "wikipedia:refs" }));
    }));
    return perTitle.flat();
  } catch (e) {
    return [{ error: `wikirefs failed (${String(e?.message ?? e).slice(0, 60)})` }];
  }
}

// ── Primary documents arm — all free/keyless (coverage-audit gap #2) ────────
export async function docs(claim, env) {
  const q = keywordQuery(claim.claim, 5);

  // SEC EDGAR full-text search (keyless, needs User-Agent). Multi-term AND
  // over-filters — query the two most distinctive entities separately.
  const entities = distinctivePhrases(claim.claim, 2).filter((p) => !/^[\d$,.%]+/.test(p));
  const edgar = async (entity) => {
    try {
      const res = await fetch(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(entity.includes(" ") ? `"${entity}"` : entity)}&hits=4`, {
        headers: { "User-Agent": "geo-fact-check probe (contact: dev@geobrowser.io)" },
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) return [];
      const body = await res.json();
      const out = [];
      for (const h of (body.hits?.hits ?? []).slice(0, 3)) {
        const s = h._source ?? {};
        const [adsh, file] = String(h._id ?? "").split(":");
        const cik = (s.ciks ?? [])[0];
        if (!adsh || !cik) continue;
        out.push({
          url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${adsh.replace(/-/g, "")}/${file ?? ""}`,
          title: `SEC ${s.form_type ?? "filing"}: ${(s.display_names ?? []).join(", ").slice(0, 90)}`,
          date: s.file_date, via: "docs:edgar",
        });
      }
      return out;
    } catch { return []; }
  };

  // Federal Register (keyless)
  const fedreg = async () => {
    try {
      const res = await fetch(`https://www.federalregister.gov/api/v1/documents.json?conditions%5Bterm%5D=${encodeURIComponent(q)}&per_page=5&order=relevance`, {
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) return [];
      const body = await res.json();
      return (body.results ?? []).slice(0, 5).map((d) => ({
        url: d.html_url, title: `FedReg ${d.type}: ${String(d.title ?? "").slice(0, 100)}`,
        date: d.publication_date, via: "docs:fedreg",
      }));
    } catch { return []; }
  };

  // CourtListener v4 (free token, optional)
  const courts = async () => {
    if (!env.COURTLISTENER_TOKEN) return [];
    try {
      const res = await fetch(`https://www.courtlistener.com/api/rest/v4/search/?q=${encodeURIComponent(q)}&type=o&order_by=score%20desc`, {
        headers: { Authorization: `Token ${env.COURTLISTENER_TOKEN}` },
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) return [];
      const body = await res.json();
      return (body.results ?? []).slice(0, 4).map((r) => ({
        url: `https://www.courtlistener.com${r.absolute_url}`,
        title: `Court: ${String(r.caseName ?? "").slice(0, 100)}`,
        date: r.dateFiled, via: "docs:courtlistener",
      }));
    } catch { return []; }
  };

  // Three different registries with nothing to say to each other.
  const lookups = [...(entities.length ? entities : [q]).map((e) => edgar(e)), fedreg(), courts()];
  return (await Promise.all(lookups)).flat();
}
