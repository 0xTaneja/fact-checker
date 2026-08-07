// Probe B retrievers — one function per search API, normalized result shape:
// { url, title, snippet?, date?, via } . Each returns [] when its key is absent.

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

export async function tavily(claim, env) {
  if (!env.TAVILY_API_KEY) return null;
  const out = [];
  for (const opts of [{ topic: "news" }, {}]) {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.TAVILY_API_KEY}` },
      body: JSON.stringify({ query: claim.claim.slice(0, 380), search_depth: "advanced", max_results: 10, ...opts }),
      signal: AbortSignal.timeout(40_000),
    });
    if (!res.ok) { out.push({ error: `tavily ${res.status}: ${(await res.text()).slice(0, 150)}` }); continue; }
    const body = await res.json();
    for (const r of body.results ?? []) out.push({ url: r.url, title: r.title, snippet: r.content?.slice(0, 200), date: r.published_date, via: opts.topic ? "tavily:news" : "tavily:web" });
  }
  return out;
}

export async function exa(claim, env) {
  if (!env.EXA_API_KEY) return null;
  const out = [];
  // "tweet" category removed by Exa (2026) — X coverage comes from xsearch.
  for (const cat of [null, "personal site"]) {
    const res = await fetch("https://api.exa.ai/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": env.EXA_API_KEY },
      body: JSON.stringify({ query: claim.claim.slice(0, 380), numResults: 10, type: "auto", ...(cat ? { category: cat } : {}) }),
      signal: AbortSignal.timeout(40_000),
    });
    if (!res.ok) { out.push({ error: `exa[${cat ?? "web"}] ${res.status}: ${(await res.text()).slice(0, 150)}` }); continue; }
    const body = await res.json();
    for (const r of body.results ?? []) out.push({ url: r.url, title: r.title, date: r.publishedDate, via: `exa:${cat ?? "web"}` });
  }
  return out;
}

export async function brave(claim, env) {
  if (!env.BRAVE_API_KEY) return null;
  const q = encodeURIComponent(keywordQuery(claim.claim));
  const out = [];
  for (const [path, pick, via] of [
    ["web/search", (b) => b.web?.results, "brave:web"],
    ["news/search", (b) => b.results, "brave:news"],
  ]) {
    const res = await fetch(`https://api.search.brave.com/res/v1/${path}?q=${q}&count=10`, {
      headers: { "X-Subscription-Token": env.BRAVE_API_KEY, Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) { out.push({ error: `${via} ${res.status}: ${(await res.text()).slice(0, 150)}` }); continue; }
    for (const r of pick(await res.json()) ?? []) out.push({ url: r.url, title: r.title, snippet: r.description?.slice(0, 200), date: r.age ?? r.page_age, via });
    await new Promise((r) => setTimeout(r, 1100)); // free tier: 1 req/s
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

  const out = [];
  for (const q of queries) {
    const res = await fetch(`https://api.twitterapi.io/twitter/tweet/advanced_search?query=${encodeURIComponent(q + window)}&queryType=Latest`, {
      headers: { "X-API-Key": env.TWITTERAPI_IO_KEY, Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) { out.push({ error: `xsearch ${res.status}: ${(await res.text()).slice(0, 150)}` }); continue; }
    const body = await res.json();
    for (const t of (body.tweets ?? []).slice(0, 12)) {
      const a = t.author ?? {};
      out.push({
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
      });
    }
  }
  return out;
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

// ── Primary documents arm — all free/keyless (coverage-audit gap #2) ────────
export async function docs(claim, env) {
  const q = keywordQuery(claim.claim, 5);
  const out = [];
  // SEC EDGAR full-text search (keyless, needs User-Agent). Multi-term AND
  // over-filters — query the two most distinctive entities separately.
  const entities = distinctivePhrases(claim.claim, 2).filter((p) => !/^[\d$,.%]+/.test(p));
  for (const entity of entities.length ? entities : [q]) {
    try {
      const res = await fetch(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(entity.includes(" ") ? `"${entity}"` : entity)}&hits=4`, {
        headers: { "User-Agent": "geo-fact-check probe (contact: dev@geobrowser.io)" },
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) continue;
      const body = await res.json();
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
    } catch {}
  }
  // Federal Register (keyless)
  try {
    const res = await fetch(`https://www.federalregister.gov/api/v1/documents.json?conditions%5Bterm%5D=${encodeURIComponent(q)}&per_page=5&order=relevance`, {
      signal: AbortSignal.timeout(25_000),
    });
    if (res.ok) {
      const body = await res.json();
      for (const d of (body.results ?? []).slice(0, 5)) {
        out.push({ url: d.html_url, title: `FedReg ${d.type}: ${String(d.title ?? "").slice(0, 100)}`, date: d.publication_date, via: "docs:fedreg" });
      }
    }
  } catch {}
  // CourtListener v4 (free token, optional)
  if (env.COURTLISTENER_TOKEN) {
    try {
      const res = await fetch(`https://www.courtlistener.com/api/rest/v4/search/?q=${encodeURIComponent(q)}&type=o&order_by=score%20desc`, {
        headers: { Authorization: `Token ${env.COURTLISTENER_TOKEN}` },
        signal: AbortSignal.timeout(25_000),
      });
      if (res.ok) {
        const body = await res.json();
        for (const r of (body.results ?? []).slice(0, 4)) {
          out.push({ url: `https://www.courtlistener.com${r.absolute_url}`, title: `Court: ${String(r.caseName ?? "").slice(0, 100)}`, date: r.dateFiled, via: "docs:courtlistener" });
        }
      }
    } catch {}
  }
  return out;
}
