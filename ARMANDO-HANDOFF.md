# Geo claim fact-checker — pilot (how to run)

Checks one claim at a time: searches approved publishers independently,
classifies each source as supporting /
opposing / context with a verbatim quote, and gives two verdicts — the
research engine's and one derived purely from the evidence. When the two
disagree, it flags the claim for human review instead of pretending.

Approved sources combine Geo's tagged snapshot with all publishers configured
in news-worker's five spaces. Evidence searches target that combined list and run
additional passes when verified evidence is insufficient. An approved publisher
still needs an independent, relevant, verified passage to influence the verdict.
The report shows search limitations and explains why context does not count.
Context can come from outside the approved list, including websites, X and
Reddit. The approval restriction applies to supporting, opposing and unverified
evidence; background context never changes the verdict.
Rerun older saved reports to apply the new source policy.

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

Gemini + Google grounding supplies the research-engine opinion. Tavily and Exa
search approved domains, with Brave as fallback. Tavily extraction, direct
fetching and Firecrawl read original pages. Gemini assesses stance and verifies
quotations; approval, independence and duplicate checks govern the evidence
verdict. Open web, X, Reddit and document searches supply background context.

## Cost note

Checks use the existing model and search accounts. Cost varies with the pages
read, extraction fallback and additional searches. Claim research allows up to
three evidence search passes and 36 approved candidates, plus up to 12 outside
context candidates; provider limits are reported
instead of being treated as evidence that a claim has no coverage.
