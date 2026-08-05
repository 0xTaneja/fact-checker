# Pilot D results — full 25-claim sweep (2026-08-05)

The composed fact-checker (`pilot-d.mjs`): Gemini-grounded verdict engine ∥
4-arm retrieval (Tavily, Brave, Exa personal-site, twitterapi.io) → extraction
(Tavily → raw fetch → Oxylabs WU) → Gemini 3 Flash stance per source
(attributed-claim rule) → merged report + disagreement flag.

## Scorecard

| Metric | Result |
|---|---|
| Engine verdict correct | **25/25** (5/5 corrupted traps) |
| Evidence verdict correct | 21/25 (5/5 corrupted traps) |
| Every evidence miss flagged for review? | **Yes — 4/4** |
| Disagreement flags (human-review rate) | 4/25 (16%) |
| Stance-labeled evidence items | 292 (189 supporting / 65 opposing / 38 context) |
| Irrelevant results pruned | 49 |
| Stance call errors | 1 |
| Modalities in evidence | 269 web · 19 x-posts · 4 official |
| Oxylabs rescues needed this run | 0 (Tavily+fetch sufficed) |

## The 4 flagged claims (the system's honest "please review" list)

- **real-52** (OpenAI merch "first time") — evidence says *refuted* (Dec 2025
  store), engine says supported (calls it a pop-up). The known genuinely
  ambiguous claim; the flag is the correct outcome.
- **real-21** (tariffs cover >99% of imports) — evidence mixed: stance splits
  on whether lawsuit-coverage docs confirm the 99% figure.
- **real-71** (UnitedHealth Q2 EPS $6.38) — evidence mixed on financial-detail
  docs.
- **real-83** (Mullin's 400k-dead-voters claim) — attributed claim; evidence
  mixed between attribution-confirmers and content-debunkers.

Pattern: flags cluster on ambiguous wording, attributed claims, and precise
financial figures — exactly where human judgment belongs. Nothing incorrect
passed silently: engine verdicts were perfect, and every evidence-arm wobble
raised its hand.

## Cost & runtime (observed)

~2.5 min/claim wall (Brave pacing dominates), ≈$0.05–0.08/claim with the
verdict call on Gemini grounding free tier + Flash stance calls + retrievals.
At 5k claims/mo ≈ $250–400 all-in with paid grounding — or materially less if
stance batches use Batch APIs.

## Addendum: Google Fact Check Tools API — now tested (2026-08-05)

Queried Google's fact-check index (via the Fact Check Explorer endpoint —
same corpus as the claims:search API) for all 25 benchmark claims:
**3/25 matched anything, 0/25 were actual fact-checks of our claim** (all 3
were topic-adjacent checks of different claims). Confirms the registry
research verdict empirically: keep as a free optional pre-lookup, cannot be
the checker. Note: the official API needs its own GCP key with "Fact Check
Tools API" enabled — AI Studio Gemini keys are rejected. Perplexity's
exclusion is likewise data-based (Probe A: 16/25 circular citations, missed
the $58.6B trap).

## What this proves (for the team conversation)

1. Automated claim → **verdict + supporting/opposing/context evidence across
   modalities** works end-to-end on real Geo claims at high accuracy.
2. The evidence sets are the Geo fact-checking framework's Stage 3 + Stage 6
   output (collect evidence; test source-claim relationship) — the community
   layers (source acceptance, credibility points, reputation weighting) plug
   in on top without changing the machine.
3. The disagreement flag yields a natural editor review queue (~16%),
   concentrated on exactly the claims humans should adjudicate.
4. Productionization path: `claims.fact_check` task in extraction-api reusing
   this flow; per-claim JSON reports in `results/pilot-d/` are the demo
   artifacts.
