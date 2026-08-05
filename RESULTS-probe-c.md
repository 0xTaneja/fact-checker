# Probe C results — stance classification head-to-head (2026-08-05)

36 (claim, document) pairs from Probe B's real retrieval results (32 extracted
web docs + 4 substantive X posts). **Gemini 3 Flash vs Claude Haiku 4.5**, pure
classification (no search), identical prompt. Cost: ~$0.25 total.

| | Gemini 3 Flash | Haiku 4.5 |
|---|---|---|
| Classified | 36/36¹ | 36/36 |
| Distribution | 17 sup / 9 opp / 4 ctx / 6 irr | 14 sup / 12 opp / 1 ctx / 9 irr |
| Agreement | 26/36 (72%) | — |

¹ after raising `maxOutputTokens` 1024→4096 — Flash is a thinking model and
burned the whole budget on thought (7 empty responses). Recurring gotcha.

## Disagreement adjudication (all 10, by hand)

- **Gemini clearly right (4):** the Courthouse News pair (Gemini quotes the
  actual holding "drug manufacturers do not owe a duty of care…"; Haiku called
  it opposing off a stray date artifact) and **both CBS pairs on the attributed
  Trump claim** — Gemini judged "doc proves he said it → supporting" *without
  being given the attributed-claim rule*, while Haiku fell into the known trap
  (labeling the debunk of the content as opposing the attribution). Plus
  factcheck.org as context (Haiku: irrelevant).
- **Haiku clearly right (1–2):** the Yahoo tariffs page (URL literally says
  "99.4% of US imports"; Gemini called it irrelevant at confidence 1.0).
- **Washes (4):** pairs where extraction returned boilerplate/paywall stubs
  (Fox ©-line, empty Reuters) — both models were guessing.

## Conclusions

1. **Gemini 3 Flash is the better stance judge** — stronger on legal nuance and
   attributed claims. Use it as primary classifier; keep Haiku as the option.
2. **Gemini's calibration is worse when wrong** (confidence 1.0 on its clearest
   miss). Don't treat classifier confidence as truth; disagreement between
   models is the more reliable review signal.
3. **Extraction quality is the dominant noise source** — nearly half the
   disagreements trace to empty/boilerplate documents, not judgment. This
   confirms the Pilot D extraction chain: Tavily extract → raw fetch →
   **Oxylabs Web Unblocker** fallback (Rushab's suggestion; worker creds).
4. A philosophical split worth keeping: on empty docs, Haiku says "irrelevant"
   (evidence-strict) while Gemini infers from URL/title (recall-friendly).
   Fixing extraction mostly dissolves the split.

## Probe C verdict

Stance classifier for Pilot D: **Gemini 3 Flash** (4096+ output tokens), Haiku
as `--stance haiku` alternative; attributed-claim rule stays in the prompt
(helps Haiku, costs Gemini nothing); extraction fallback chain mandatory.
