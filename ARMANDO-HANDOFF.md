# Geo claim fact-checker — pilot (how to run)

Checks one claim at a time: searches the web independently (news, blogs,
official documents, X posts), classifies every source as supporting /
opposing / context with a verbatim quote, and gives two verdicts — the
research engine's and one derived purely from the evidence. When the two
disagree, it flags the claim for human review instead of pretending.

## The easy way: the web app

Open the link Rushab sends you, enter the access password once, paste a claim,
press **Check claim**. You'll watch it work (searching → reading sources →
judging each one) and then get the report described below. Nothing to install.

**Search claims on Geo** loads real claims without copying anything from the
browser. Click it for the newest claims across Geo and keep scrolling to load
more, or type to search all 273,000 of them. Each result shows the story it
came from underneath it.

A claim loaded this way also brings its story's date and the outlets it was
reported from, so the check knows to exclude those outlets from its own
evidence. A pasted claim can't tell it that.

To see it catch a deliberately false claim, use the CLI — `node pilot-d.mjs
--id corrupt-79` — or paste one in by hand.

## Setup for running it yourself (optional)

1. Install Node.js 20 or newer (node --version to check).
2. Get the folder (`fact-check-probes/`) and put the provided `.env` file
   inside it (it carries the API keys — don't commit or share it).
3. Run `npm install` once.

To run the web app locally: `npm run dev`, then open http://localhost:3000.

## Check any claim from the command line

```
node pilot-d.mjs --claim "Visa is purchasing BioCatch for $2.4 billion." --date 2026-08-03
```

- `--claim "..."` — any factual statement, in quotes. Works best on atomic,
  self-contained claims (one fact per claim, names spelled out).
- `--date YYYY-MM-DD` — optional but recommended: roughly when the claimed
  event happened. Helps the search find the right period.

Takes about a minute. You'll see progress lines with a running clock — the
stages overlap, so reading and judging appear interleaved rather than in order —
then the report: both verdicts, the ⚠ DISAGREEMENT flag when they differ,
and every source grouped SUPPORTING / OPPOSING / CONTEXT with its link and
the exact quote it was judged on. The same report is saved as JSON under
`results/pilot-d/`.

## Re-run the benchmark claims

`claims.json` holds 25 test claims (20 real ones from Geo + 5 deliberately
corrupted ones like "Mastercard is purchasing BioCatch"). Run one by id:

```
node pilot-d.mjs --id corrupt-79     # the fake Mastercard claim → opposed
node pilot-d.mjs --id real-60        # Gilead court ruling → supported, cites the actual opinion PDF
```

## Reading the verdicts

- `supported` / `opposed` — independent sources confirm / contradict it
- `mixed` — credible sources genuinely conflict
- `unverifiable` — no independent evidence either way (NOT the same as false;
  common for very fresh or niche claims)
- **⚠ DISAGREEMENT → human review** — the research engine and the evidence
  arm reached different verdicts. In our 25-claim test this fired on 4 claims,
  and every one was genuinely ambiguous (imprecise wording, attributed
  statements, exact financial figures) — it's the "a human should look at
  this" signal, and it's the honest part of the system.

## What's under the hood (one line each)

Gemini + Google Search grounding (verdict + research) · Tavily, Brave, Exa
(web/news/blog search + article text extraction) · twitterapi.io (X posts,
full archive) · Reddit public search + Bright Data Google SERP (reddit/blog/
web arms) · SEC EDGAR + Federal Register (free primary-document search) ·
Oxylabs (paywalled-page fallback) · Gemini Flash (per-source stance
classification). Each component won its slot in a measured head-to-head on
real Geo claims — see RESULTS-probe-a/b/c.md and RESULTS-pilot-d.md in this
folder for the numbers.

## Cost note

Each claim costs roughly $0.05–0.08 in API credits across the keys in .env —
fine for testing freely, just don't script it over thousands of claims
without checking in.
