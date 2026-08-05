# Probe A results — verdict engines head-to-head (2026-08-04)

25-claim Geo benchmark (20 real across 5 spaces × fresh/old, 5 corrupted traps).
Models: **gemini-3-flash-preview** (Search grounding), **claude-opus-5** (web
search, `blocked_domains` = claim's origin hosts), **sonar-pro**.

| Metric | Gemini 3 Flash | Claude Opus 5 | Perplexity sonar-pro |
|---|---|---|---|
| Accuracy vs expected | **25/25** | 23/25 | 22/25 |
| Corrupted claims caught | **5/5** | **5/5** | 4/5 ⚠ |
| Circularity (cited origin outlet) | 2/25 | **0/25** | **16/25** ⚠ |
| Avg latency | 21.5s | 38.6s | **15.5s** |
| API-level sources/claim | 12.8 | 22.6 | **24.9** |
| Errors / parse fails | 0 / 0 | 0 / 0 | 0 / 0 |

## Key findings

1. **Fact-checking caught a real error in Geo content.** `real-52` ("OpenAI
   merch launch July 15 2026, *first time* publicly available"): Opus 5 and
   sonar-pro refuted it — OpenAI had a public store around its Dec 2025
   anniversary. Gemini (conf 1.0) says supported, explicitly reasoning the Dec
   2025 opening was a limited-time pop-up so July was the first *full* public
   launch. The claim's wording is genuinely ambiguous → exactly the kind of
   thing that should surface for human adjudication. Engines disagreeing with
   *reasons and citations* is the feature, not a bug.
2. **Number/entity corruption is reliably caught.** All 5 traps (layoffs→
   expansion, 2GW→20GW, $58.6B→$5.86B, unopposed→contested, Visa→Mastercard)
   caught by Gemini and Claude. Perplexity missed the $5.86B switch — called it
   supported *while citing the real $58.6B figure* (sloppy number comparison).
3. **Perplexity's circularity is structural**: 16/25 runs cited the claim's own
   origin outlets despite explicit prompt instructions. Claude's
   `blocked_domains` reduces this to zero by construction; Gemini stayed low
   (2/25) on instruction alone.
4. **Fresh-claim coverage fear was overblown**: 0 "unverifiable" verdicts
   across 30 fresh-claim runs — independent coverage existed for everything,
   including claims published this week.
5. **Model-access gotchas (worth remembering):**
   - `gemini-3.1-pro-preview` accepts the `google_search` tool but **never
     searches** (no groundingMetadata) — parametric answers only. Useless for
     evidence. `gemini-3-pro-preview` is retired (404 → new Interactions API).
     On classic generateContent, **flash is the grounding-capable tier**.
   - Truncation ≠ failure: two "parse fails" were correct verdicts cut by
     max-token limits (fixed: 8192 cap + regex fallback parser).
   - Worker's Gemini key HAS grounding + Gemini 3; Anthropic org HAS web search.

## Read on cost (approx, per claim)

Gemini Flash grounded: ~$0.02 (free under 5k searches/mo) · Opus 5 + search:
~$0.20–0.35 (Haiku/Sonnet would cut this 5–15×) · sonar-pro: ~$0.02–0.03.

## Probe A verdict

- **Primary engine: Gemini + Search grounding** — best accuracy, all traps
  caught, low circularity, cheapest, existing stack. (Use flash; do NOT use
  3.1-pro until grounding works on the new API.)
- **Escalation/second-opinion: Claude + web search** — zero circularity by
  construction, richest evidence (SEC filings, official pressers, X posts),
  most conservative. Worth its cost on disagreements and high-stakes claims.
- **Perplexity: demoted to optional third opinion** — fastest and most sources,
  but the circularity rate and the missed number-trap disqualify it as primary.
  (Research had it #2; the data moved it down — this is why we test.)
- Engine *disagreement* itself is signal → route to human review.
