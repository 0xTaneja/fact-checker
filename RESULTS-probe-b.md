# Probe B results — multi-modal retrieval coverage (2026-08-04)

8 benchmark claims (6 real + 2 corrupted) × 4 retrievers, every result compared
against the full set of URLs/hosts the Probe A verdict engines cited or
consulted.

| Retriever | Results | New URLs vs Probe A | New hosts | X posts | Notes |
|---|---|---|---|---|---|
| Tavily (web+news) | 139 | 93 (67%) | 59 | 0 | Clean mainstream/news coverage, zero errors |
| Exa (web + personal-site) | 127 | 68 (54%) | 53 | 0 | `category:"tweet"` **officially removed** ("no longer supported"); `personal site` returned 80 blog-ish results |
| Brave (web+news) | 135 | 75 (56%) | 44 | 1 | Solid news recall at $5/1k; 1 req/s pacing |
| twitterapi.io (X search) | 69 | **69 (100%)** | 45 | **69** | The only X source — verdict engines had ~zero X coverage |

## Key findings

1. **The verdict engines see a narrow slice of the evidence.** Every retriever
   surfaced 54–100% new URLs. Multi-modal retrieval is not redundant with
   LLM search — it's additive, strongly.
2. **X coverage requires twitterapi.io, full stop.** Exa killed its tweet
   category; Brave found 1 X post in 135 results; the LLM engines cite X only
   when a search snippet happens to surface it. twitterapi.io returned 69
   posts, all unseen by Probe A.
3. **The decentralized-primary-source vision is real**: for the Gilead ruling
   claim (real-60), X search surfaced **@CaSupremeCourt itself posting the
   opinion filing** — a primary source straight from the institution, exactly
   what Yaniv's framework wants beyond established media.
4. **Raw X results need a relevance/stance filter**: alongside the gold there
   are t.co-only posts and random commentary. Keyword AND-search (6 terms) is
   the retrieval; Probe C's stance classifier is the quality gate that turns
   this into supporting/opposing evidence.
5. **New hosts are largely legit**, not junk: IBTimes, crypto.news, CoinDesk,
   Bloomberg, siliconvalley.com, official .gov/court domains (7 official-domain
   hits across retrievers).

## Read for the pipeline (Pilot D shape)

Verdict engine (Gemini grounded) supplies the verdict + core news evidence;
**Tavily or Brave** widens news/web coverage cheaply; **twitterapi.io** is the
mandatory X arm; **Exa `personal site`** is the blog arm if wanted. All feed
Probe C's stance classifier, which prunes irrelevant results and labels the
rest supporting/opposing/context.
