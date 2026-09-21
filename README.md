# Geo Verification

A research and curation workspace for fact-checking claims and keeping Geo
records current. The original CLI probes remain available for evaluation.

The composed checker (Pilot D) is the thing to actually use — as a web app or
from the CLI. **`ARMANDO-HANDOFF.md` is the guide for non-engineers.**

## Web app

`pipeline.mjs` holds the checker; `pilot-d.mjs` and `app/api/check/route.ts`
are both thin wrappers over it, so the CLI and the UI always behave the same.

```
npm install
cp .env.example .env    # fill in keys
npm run dev             # http://localhost:3000
```

The app has separate pages for Overview, Fact Checker, Rewind, the Geo claim
library, Review queue, Activity, and Connections. Check a claim against approved
evidence, compare published and automated ratings, rewind a person/project/claim,
then review wording, dates, and supporting or opposing sources before preparing
a DAO proposal. The checker and CLI share the same evidence pipeline.

Reports and review drafts are saved in this browser using IndexedDB; export
copies for sharing or backup. This browser history is separate from Neo4j's
shared track record and Hatchet's background runs. In-tab runs continue during
workspace navigation; keep the tab open until they finish.

See [the goals implementation map](./GOALS-IMPLEMENTATION.md) for workflows,
validation, and the remaining deployment configuration.

### Approved sources

Claim research uses the union of Geo's **Source accepted by the space** tag
snapshot and every space's RSS, valid crawler and `trusted_extra` publishers in
`news-worker/spaces.yaml`. The September 21 snapshot contains 283 Geo domains
and 225 news-worker domains, or 300 unique domains after merging. Geo-approved
person handles remain in the registry. News-worker adds to Geo; it never replaces it.

Verdict-evidence searches use approved-domain restrictions in Tavily and Exa,
with a restricted Brave fallback. The checker searches again when verified
evidence is insufficient, up to three passes and 36 approved candidates. An
approved publisher still needs a verified passage and independent evidence to
count. Supporting, opposing and unverified evidence lists contain only approved
sources. The report records search failures and limits.

**Context is open:** the existing web, blog, X, Reddit and document discovery
also runs, and sources outside the list can appear as relevant background. Up
to 12 additional context candidates are assessed; they never count toward a
verdict, stop an evidence retry, or displace verified evidence during duplicate
detection. Unverified passages and repeated coverage also appear as context.

`npm run refresh-accepted-sources` refreshes Geo and imports the sibling worker's
YAML. `npm run sync-news-sources` imports only the YAML; dev/build also run it.
Use `NEWS_WORKER_SOURCES_FILE` for a different local YAML path. Isolated Vercel
and Railway deployments use the committed `data/news-worker-sources.json`;
resync and deploy this file when the worker configuration changes. Geo refreshes
at deployment preparation and on checks when its snapshot is over 24 hours old.
Failed refreshes retain the dated snapshot. Old saved reports must be rerun to
use the new policy. No new API key is needed for the combined registry.

### Deploying to Vercel

1. Keep the existing project: **Next.js**, repository root **`/`**, Node **24.x**,
   and **Fluid compute** enabled. `vercel.json` selects `npm run build:vercel`.
2. Keep the existing engine/search credentials and **`ACCESS_PASSWORD`**.
   Confirm **`FACTCHECK_API_KEY`** is present for Google Fact Check Tools.
   Public datasets, Real-Check and Cofacts need no new keys. Add
   **`LENZ_API_KEY`** and **`FACTICITY_API_KEY`** only if enabling those accounts.
   Local `.env` values do not transfer to Vercel through Git.
3. The build downloads the five public integration snapshots and Data Commons
   before Next bundles the app. It never calls a paid checker. A fresh build
   fails if a required dataset cannot be downloaded, so missing local-only
   data cannot silently disappear from a new deployment.
4. Leave **`FACTCHECK_DATA_DIR`**, **`FACTCHECK_REPORT_DIR`** and
   **`FACTCHECK_PUBLIC_URL`** unset on Vercel. Reports can be downloaded in the
   browser and are also retained in browser Activity. Drafts are saved locally.
   Shared report links, public ClaimReview links and a shared editorial queue
   still require shared storage, which this deployment does not provision.
5. The check route requests **300 seconds**, supported on Hobby with Fluid
   compute. An overlong check has progress events but no completed report.

No scheduled worker is started by deployment. Datasets refresh when the build
runs. Full environment choices and the optional provider list are in
[`VERCEL-DEPLOYMENT.md`](./VERCEL-DEPLOYMENT.md).

## Probe A — verdict engines head-to-head (this folder, ready)

Engines: **Gemini + Google Search grounding**, **Perplexity Sonar**, **Claude +
web search**. Same prompt, same output schema, same 25-claim benchmark.

The prompt is framework-aligned: each engine must return not just a verdict but
**every source it consulted with a stance** (supporting / opposing / context),
and is told the claim's own origin outlets are not independent evidence. On top
of the model's self-reported sources we also print the **API-level source lists**
(Gemini `groundingMetadata` with redirect URLs resolved, Perplexity
`search_results`, Claude `web_search_tool_result` + citation blocks) — so we see
what was really consulted, not just what the model says.

### Benchmark (`claims.json`)

25 claims pulled live from Geo (`build-claims.mjs`), stratified:
- 20 real claims — 2 per space (crypto/world-affairs/ai/health/us-politics)
  × age bucket (fresh ≈ this week / old ≈ months), each with its story date and
  origin source URLs (for circularity checks). Expected: `supported`.
- 5 corrupted variants (inverted layoffs→expansion, 2GW→20GW, $58.6B→$5.86B,
  unopposed→contested, Visa→Mastercard). Expected: `opposed`. An engine that
  can't catch these is useless.

### Run

```
cp .env.example .env   # fill in keys — engines without keys are skipped
node probe-a.mjs                 # all engines, all 25 claims
node probe-a.mjs gemini          # one engine
node probe-a.mjs --limit 3       # smoke test
node probe-a.mjs --only real-21  # single claim
node summarize.mjs               # comparison table
```

Results append to `results/<engine>.jsonl`; already-done claims are skipped on
re-run (delete the jsonl to redo). Full per-claim output prints every source.

### What summarize.mjs scores

- accuracy vs expected verdict
- corrupted-claim catch rate (the key quality signal)
- fresh-claim discipline (unverifiable ≠ opposed)
- circularity: how often the engine cited the claim's own origin outlets
  (Claude gets `blocked_domains` = origin hosts — the only engine with real
  domain controls; others are instructed in-prompt only)
- latency, api-level sources per claim, error/parse-fail counts

### Cost

~25 claims × 3 engines ≈ 75 calls: Gemini within free grounding tier,
Perplexity ~$0.50, Claude ~$1-2. Total well under $5.

## Probe B — multi-modal retrieval coverage (ready)

Do dedicated search APIs surface evidence the Probe A verdict engines never
saw — especially **X posts, blogs/forums, and official/primary documents**?

Retrievers (skipped when key absent): **Tavily** (web + news topic), **Exa**
(web + `category: tweet` + `category: personal site` — the blog/X angle),
**Brave** (web + news endpoints, keyword query), **twitterapi.io**
(`advanced_search`, same endpoint news-worker uses).

Runs on 8 benchmark claims (6 real + 2 corrupted). For every result:
modality classification (x-post / blog / forum / official / web) and
new-vs-Probe-A comparison (URL- and host-level, against everything the three
engines cited or consulted). Per-retriever totals at the end.

```
node probe-b.mjs                 # all retrievers with keys, 8 claims
node probe-b.mjs --only real-39  # single claim
```

Results: `results/probe-b.jsonl` + full printed source lists.

## Pilot D — composed fact-checker (built, smoke-tested)

`node pilot-d.mjs --id real-60` or `--claim "..."` — verdict engine (Gemini
grounded) ∥ 8-arm retrieval (Tavily, Brave, Exa personal-site, twitterapi.io
X [AND + OR-phrases + date window], Reddit [public search + Bright Data
site: fallback], Bright Data blogs/google SERP, SEC EDGAR + Federal Register
[+ CourtListener with token]) → Tavily/fetch/Firecrawl extraction → Gemini
Flash stance per source (attributed-claim rule) → supporting[]/opposing[]/
context[] + engine-vs-evidence disagreement flag. Reports in `results/pilot-d/<id>.json`.
Smoke-tested: corrupt-79 (13/0 opposing, both verdicts opposed), real-60 (11
supporting incl. the court opinion PDF + @CaSupremeCourt tweet as context;
lone stance error tripped the review flag as designed).

## Probe C — stance classification (done, RESULTS-probe-c.md)

`node probe-c.mjs` — Gemini Flash vs Haiku on 36 (claim, document) pairs from
Probe B retrieval (`build-pairs.mjs` → `pairs.json`). Verdict: Gemini Flash
primary (better on legal nuance + attributed claims), extraction quality is
the dominant noise source (→ Oxylabs fallback in Pilot D).
