# Evidence-coverage audit of the retrieval stack (2026-08-05, researched)

Question: "if public evidence about a claim exists — X post, blog, Reddit,
video, official doc — can our stack find it?" Modality-by-modality answer.

## Coverage matrix

| Modality | Status | Notes |
|---|---|---|
| X/Twitter | ✅ covered well | twitterapi.io = full archive to ~2006, $0.15/1k, no tier gating — still the right pick (official X API is now $5/1k = 33×; socialdata.tools $0.20/1k = failover). Caveats: use `since_time`/`until_time` unix params (date-string operators currently unsupported); keyword-AND misses paraphrases → add one OR-of-distinctive-phrases query per claim. |
| General web/news | ✅ covered well | Google reached twice (Gemini grounding + optional Serper), Brave = the ONLY remaining independent Western index (Bing API dead Aug 2025), Exa neural. Essentially full indexable-web coverage. |
| Blogs/newsletters | ✅ patched (Bright Data site: arm) | Exa `personal site` survives the category purge and is the best blog arm that exists; Substack/Medium are Google-indexed. Patchy: mirror.xyz, paid newsletters. Cheap patch: Serper `site:substack.com OR site:medium.com OR site:mirror.xyz`. |
| **Reddit/forums** | ✅ ADDED 2026-08-05 | Where technical claims get debunked first. Fix ≈ free: Serper/Brave `site:reddit.com` + official Reddit API `/search` (OAuth, free 100 QPM) for thread detail; Arctic Shift for history (per-subreddit FTS only); PullPush unstable. Pushshift dead since 2023. |
| **Official/primary docs** | ✅ ADDED 2026-08-05 (EDGAR+FedReg; CourtListener w/ token) | Highest precision-per-dollar, all FREE: SEC EDGAR full-text search (efts.sec.gov, keyless), Federal Register API (keyless), GovInfo (free key), CourtListener v4 (free token, 9M+ opinions + RECAP dockets). Fire conditionally when claim mentions a public company / regulation / lawsuit. |
| **YouTube/video** | ❌ deferred (Rushab call, revisit later) | Data API v3 search (free ~100 searches/day bucket) + youtube-transcript-api routed through our existing Oxylabs proxy (cloud IPs get blocked) or managed transcript API ($0.001-0.01/video). |
| Academic | 🟡 partial | Exa's new `publication` category (350M papers); Semantic Scholar + OpenAlex free if paper claims appear. |
| Non-English news | 🟡 partial | **GDELT DOC 2.0** — free, keyless, 65 languages machine-translated, full-text searchable. Best cheap patch. |
| Bluesky/Mastodon | ❌ (cheap add) | Bluesky `searchPosts` free/official; increasingly journalist-heavy. |
| FB/IG/TikTok/Discord/private Telegram | ❌ **not coverable by anyone** | No legitimate keyword-search API exists in 2026 (Meta Graph = own-account only; CrowdTangle dead; vendors scrape curated account lists, not "search all posts"). Commercial misinfo vendors have the same hole. |

## Stack changes recommended

1. **Keep**: twitterapi.io, Tavily, Exa (personal site + consider publication), Gemini grounding, Oxylabs.
2. **Brave → watch/demote**: free tier killed Feb 2026; $5/1k vs Serper $0.30-1/1k for Google SERP. Since Gemini already provides Google, Brave's only differentiator is its independent index — keep 1 call/claim or swap the volume to **Serper** (also powers the site:reddit/substack queries).
3. **Add (all ~free)**: Reddit arm, primary-docs arm (EDGAR/FedReg/GovInfo/CourtListener), YouTube arm; GDELT for non-English; Bluesky one-afternoon add.
4. **Gemini pricing watch**: Gemini 3.x grounding now bills per executed search query ($14/1k after 5k free), not per prompt — multi-search prompts cost more than budgeted.
5. twitterapi.io reliability: mostly positive but occasional latency spikes — socialdata.tools as failover.

## Honest bottom line

With the three free adds, the stack reaches: all crawlable public web (both
remaining index families), full X archive, Reddit, YouTube, US primary
documents, 65-language news. Nobody in 2026 can offer: keyword search inside
Facebook/Instagram/TikTok/Discord/private Telegram, hard-paywalled archive
content without a known URL, deleted posts. That is the true ceiling of
"whole internet" — and this stack + adds sits at it.
