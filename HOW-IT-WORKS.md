# How the fact-checker works

A walkthrough of the whole thing, ending with what changed in the last push
(source reliability, bias, post authority, quote verification, independence).

Read this, then tell me what looks wrong. Every threshold in here is a number in
a file, not a prompt, so anything you disagree with is a one-line change.

---

## The shape of it

One claim goes in. Out comes **one verdict** and a list of sources, each one
labelled with where it stands, a quote that carries the evidence, and what we
know about who published it.

```
claim
  ├─ verdict engine (Gemini + Google grounding) ─────────┐   runs in parallel
  └─ 9 search arms (news, web, blogs, X, reddit, docs) ──┤   with the search
        ↓                                                 │
     candidates ── authority gate ── extraction ── stance ─┤
        ↓                                                 │
     quote verification ── outlet ratings ── independence  │
        ↓                                                 ↓
     EVIDENCE VERDICT  ←──── compared against ────  engine verdict
        ↓                                          (disagreement → human review)
     report
```

The **evidence verdict is the one shown**. The engine's verdict survives only as
a disagreement flag. That was deliberate: on 4 of the 25 benchmark claims the
engine said "supported" while 6 sources on screen opposed it, and a headline
that contradicts the list beneath it is worse than no headline.

Everything lives in `pipeline.mjs`. The CLI (`pilot-d.mjs`) and the web route
(`app/api/check/route.ts`) are thin wrappers — they cannot behave differently.

---

## The eight stages

These are exactly the phases you see in the run log — but they do **not** run in
order. Retrieval finishes first, and then everything else happens at once: each
source reads, gets judged and has its quote verified in its own chain, while the
authority gate and the outlet lookups run alongside. A check does ~380–615
seconds of work in 50–80 seconds of wall clock.

That's why the log interleaves — `stance` lines appear while `extract` is still
going, and `authority` reports its verdict in the middle of both. Reading it top
to bottom shows what was happening when, not a queue.

### 1. `retrieval` — find candidates

Ten arms fire at once: Tavily (news + web), Brave (news + web), Exa (web +
personal sites), twitterapi.io (X), Reddit, Bright Data blogs, Bright Data
Google SERP, SEC EDGAR / Federal Register / CourtListener, and a Wikipedia
citations arm (`wikirefs`) that follows the external links on the two closest
Wikipedia articles. Alongside them, **not as a candidate to be read** — the
Google Fact Check Tools API (`factchecks`) looks up whether a professional,
IFCN-affiliated fact-checker has already published a ClaimReview verdict on
this claim, and if so shows it as itself next to our own working, not folded
into the evidence count.

Then four filters, all counted in the run log so nothing vanishes silently:

| filter | what it removes | why |
|---|---|---|
| origin hosts | the outlets the claim itself came from | a story citing itself is not confirmation |
| not-a-publisher | news.google, bing, t.co, lnkd.in | a route to a source, never a source |
| junk | Brainly/Chegg/Quizlet/YouTube/Instagram/… | restate things confidently with no reporting behind them |
| draft hosts | `digital-dev.thehill.com` | a publisher's unfinished draft inheriting the publisher's rating |
| per-arm caps | 1–4 per arm | cost. Each extra candidate = one extraction + one stance call |

### 2. `authority` — who is speaking (X / Reddit only)

One model call, ~15–35s. Posts wait behind it so a dropped post is never read or
judged; web sources don't, so it costs no wall clock at all. Detail below.

### 3. `extract` — read the page

Three tiers in order: Tavily extract → raw fetch → Oxylabs Web Unblocker.
Needs 300 characters of readable text to count as read. Every failure is named
with its reason ("429 quota exceeded" rather than a bare status code) and lands
in the report under `unread`.

### 4. `stance` — where each source stands

Gemini 3 Flash, temperature 0, four sources at a time. Returns
supporting / opposing / context / irrelevant, plus a quote.

Two rules in the prompt matter:
- **Attributed claims**: for "X said Y", judge whether X actually said it. A
  document confirming X said Y is supporting even if it debunks Y — what it says
  about Y goes in a separate note.
- **Quote rule**: the quote must be the sentence a reader could read *alone* and
  see the claim confirmed. If no single sentence does that, return null. A null
  quote is the right answer more often than a loosely related one.

### 5. `verify` — does the quote actually carry the evidence

Two checks. Detail below.

### 6. `rating` — who published it

Reliability + bias per outlet. Depends on the URL and nothing else, so it starts
the moment the candidates are known rather than waiting for a verdict on their
stance — the single largest block of work in a run, and it costs no wall clock.
Detail below.

### 7. independence + verdict

Syndication grouping, then the verdict from the count of **independent**
supporting vs opposing sources.

### 8. `done`

---

## Reliability — every source gets one

The commercial raters (MBFC, NewsGuard, Ad Fontes) don't consult a list; they
score *criteria* — corrections, transparency, ownership, independence. Those are
properties of a website, so where no rater covers an outlet we read them
ourselves rather than leaving the card blank.

**Result: reliability is available for 100% of sources.** Two bases:

**`rated`** — a published factual-reporting score, from the idiap dataset
(4,435 outlets, Apache-2.0).

**`computed`** — marked `est` on screen. Starts at a deliberately unopinionated
**55** and moves:

| signal | effect |
|---|---|
| on the Iffy blocklist | → **15**, stop |
| Wikipedia editors deprecated it (RfC consensus) | → **15**, stop |
| government / court / regulator site | → **90**, stop |
| X, Reddit, Wikipedia | → **50**, stop ("depends on the post, not the platform") |
| IFCN-verified fact-checker | +20 |
| our tier 1 / tier 2 outlet | +20 / +10 |
| Wikipedia editors call it generally reliable / unreliable | +8 / −8 |
| authority rank (log-scaled) | +20 at the top → 0 at the tail |
| outside the top million domains | −8 |
| publishes a corrections policy | +8 |
| discloses ownership | +6 |
| publishes an ethics policy | +4 |
| site read, none of the three found | −6 |

Labels: **High ≥ 70 · Medium ≥ 45 · Low < 45**. Hovering a pill shows the
reasons that produced it.

Three fixes worth knowing about, all from things that actually appeared:

- **Platforms** were scoring High because reddit.com ranks ~20 globally. That
  printed "High reliability" on an anonymous forum thread. Now flat 50.
- **`supremecourt.gov`** scored Medium·est because a court site has no
  corrections policy. Official sources now short-circuit to 90.
- **Subdomains** inherit the parent (`ir.amd.com` → `amd.com`) instead of
  silently going unrated.
- **Wikipedia's own verdict is sometimes topic-conditional** — Fox News alone
  has three separate rows (general / politics & science / talk shows), and
  ~7% of the ~640 domains it covers carry more than one status. We can't tell
  what topic a given article is about, so we take the most cautious status
  across a domain's rows rather than whichever row a naive parse happened to
  read last — the difference between the two was measured on Fox News
  (no-consensus vs. generally-unreliable) before the fix.

**Where reliability comes from:** idiap (Apache-2.0) · Iffy Index blocklist
(MIT, 2,005 domains) · IFCN signatories (CC0, 137) · Wikipedia Reliable
Sources/Perennial Sources (CC BY-SA 4.0, ~640 domains — a different kind of
signal from the rest: repeated, closed community discussions rather than one
rater's criteria, reaching outlets no commercial rater has ever reviewed) ·
Wikidata owner/country (CC0, 10,560) · Majestic top-million authority rank
(CC BY 3.0) · our own 3-tier list vendored from `news-worker/lib/news-outlets.ts`
(28 tier-1, 90 tier-2 — 13 lean-right/right outlets added 2026-08-20 to correct
a tier-2 skew that was silently under-scoring reputable right-leaning outlets
relative to left-leaning peers of similar idiap-rated factual accuracy).
35,101 outlets total, rebuilt with `npm run refresh-ratings`.

**We did not buy the $10/mo MBFC licence** — measured, and idiap covers *exactly
the same 40%* of our real outlets as the 8,756-row unlicensed MBFC dump. The
extra rows buy nothing.

---

## Bias — 40%, and it says so

Bias is not visible in a site's structure the way carefulness is. There is no
markup for "this outlet leans left". So it does not get the same treatment:

| basis | coverage | shown as |
|---|---|---|
| `rated` | ~40% of our sources | "Lean left" |
| `estimated` | some of the rest | "Lean left `est`" |
| `unknown` | the remainder | nothing at all |

The estimate is **grounded, not recalled**. We fetch the outlet's own homepage
and ask the model to judge from that text only — never from what it remembers
about the outlet. Asking a model from memory correlates only ~0.5–0.64 with
expert ratings, and every one of the 53 models on the public leaderboard rates
right-leaning outlets less credible, which is a systematic skew you do not want
inside a bias badge.

The prompt is built to make **refusal cheap**. It returns "unknown" when the
outlet covers a non-political subject, when the page is headlines with no
editorial voice, or when the model is drawing on prior knowledge. An
unconfident answer is discarded rather than shown with a caveat. In practice it
declines roughly three times out of four — that is the design working, not a
failure.

Skipped entirely for official sources: a court docket has no editorial voice,
and "sec.gov leans right" is both wrong and embarrassing. (It happened once.)

**Bias never weights the verdict.** It only appears in one derived signal:
`one_sided`, which fires when every *rated* source supporting a claim leans one
way and every rated source opposing it leans the other — i.e. the disagreement
is political rather than factual. Computed from rated outlets only; an estimate
isn't solid enough to carry it.

**Bias is a position, not a quality mark**, so the pill is deliberately neutral
blue — never the green/amber/red the reliability pill uses. Centre is not a
grade.

---

## Post authority — ranking X and Reddit

Your ask: rank most-to-least authoritative, **drop** ordinary accounts, **demote**
borderline ones, 100K followers as a hard floor.

Three axes, weighted `0.45 reach + 0.25 identity + 0.30 relevance`:

- **reach** — followers on X (log-scaled: 1K→10K matters more than 1M→10M),
  upvotes + subreddit size on Reddit
- **identity** — account type, legacy-verified, bio present, account age,
  automated penalty
- **relevance** — does this account connect to *this* claim's subject or place.
  The axis reach cannot substitute for.

The model reads the bio and returns two labels (type, relevance). **Every
threshold and the actual decision are plain code** in `authority.mjs`, so they
can be tuned without touching a prompt.

Three outcomes:

| tier | meaning |
|---|---|
| **drop** | never read, never shown; named in the run log with the reason |
| **notable** | shown in Context, can be quoted, **cannot move the verdict** |
| **authoritative** | counts as evidence alongside news and official documents |

The rules, in order:

1. Reddit → judged on community strength only. `<1,000` subreddit members or
   `<25` upvotes = drop; otherwise **notable, never authoritative** (you're not
   a fan of forum posts as evidence).
2. No connection to the subject *or* the place → **drop**. This is the
   Manila-account-on-Ukraine case; no follower count repairs it.
3. Bot or anonymous → **drop**.
4. Under 5,000 followers and not institutional → **drop**. Ordinary account.
5. **100,000+ followers and relevant → authoritative.**
6. Verified *official* body (ministry, regulator, court) → authoritative
   regardless of size. A ministry with 3,000 followers is still the ministry.
7. Everything else → **notable**: "below 100K followers — kept as context".

That's your 40K crypto influencer — read, quoted, visible, but not counted.

One bug worth recording: the first version let *any* account the model labelled
"media" bypass the follower floor, and promoted a 1,390-follower account that
described itself as a journalist in its own bio. Anyone can write that. The
override is now restricted to `official` **and** verified.

---

## Quote integrity — your twice-repeated ask

> "the idea of the fact-check is that the quote you are extracting is supporting
> or refuting the claim — this is not the case here"

Two passes:

**Verbatim check** (free, deterministic). Is this sentence actually in the
document it's attributed to? Catches paraphrase-wearing-quotation-marks and
outright invention. It also protects the deep link — a text fragment that isn't
on the page silently fails to highlight, so a non-verbatim quote is a broken
link as well as a misquotation.

**Evidential check** (one model call per quote). The quote is shown **alone**,
with no document around it, and the question is: reading only this, does it
support/refute the claim? Judged without context on purpose — a reader sees only
the sentence, so the sentence has to carry it. "Being on-topic is not the same
as being evidence."

Measured on the existing benchmark results: **37 of 123 quotes (30%) failed** —
including a Lockheed claim whose quote described an entirely different contract.
Failed quotes are removed and the card says why; the source itself stays.

If the check errors, the quote is kept. This pass exists to remove weak
evidence, not to delete good evidence when a model call fails.

---

## Independence — the fix I'd most want you to look at

A Wintermute claim came back with **9 sources**, reported as "independent
sources confirm it". All 9 traced to a single press release.

Three rules now:

1. **Syndication grouping.** Overlapping 4-word runs, Jaccard ≥ 0.5. A wire
   story republished by five outlets is one source. All five stay visible; only
   the lead counts, and the rest say what they duplicate.
2. **Press-release wires** (prnewswire, businesswire, globenewswire, …) are not
   publishers — they're how an announcement reaches everyone else. Never
   independent.
3. **The subject's own site.** If the claim is about Wintermute, wintermute.com
   is the thing being checked, not evidence for it.

That Wintermute claim now reads 4 of 9 independent.

Two subtleties that were wrong first time round:

- The group's **lead is the highest-authority carrier**, not whichever arm
  returned first. A Reuters wire was being attributed to a sports radio station
  ranked 925,032.
- Comparison is **like-for-like** — quote↔quote when both have one, else
  title↔title. Matching a long quote against a bare headline scores near zero
  however identical the story, which let the same press release through twice.

Honest note: across 25 claims this collapsed 47 duplicate sources and changed
**zero verdicts**. The value is transparency and protection on thin claims, not
accuracy today.

---

## The verdict

From independent supporting vs independent opposing counts only:

```
opp ≥ 2 and opp > sup                     → opposed
sup ≥ 2 and opp ≤ (1 if sup ≥ 6 else 0)   → supported
sup ≥ 1 and opp ≥ 2                       → mixed
sup = 1 and opp = 0                       → unverifiable
otherwise                                 → unverifiable
```

A lone opposing outlier among many supporters is more likely a stance error than
genuine conflict, so 2+ opposing is required before calling it mixed or opposed.

`unverifiable` means no independent evidence either way. It is **not** "false" —
common for very fresh or niche claims.

---

## What the UI shows

- **Verdict hero** — one word at 40px with a colour rail, the meaning beneath it,
  and an evidence balance bar (green/red) so the split reads from across a room.
- **Sections ordered by verdict**: Supporting → Opposing → Context. Empty ones
  are hidden. Context is collapsed.
- **Within a section**, sources sort Official → News → Blog → Forum → Post, then
  by authority score, then newest.
- **Each card**: publisher line, headline, then the quote as a tinted block —
  the quote is the loudest thing on the card, because it's the evidence. It
  links straight to the sentence inside the article via a text fragment.
- **Trust pills**: `High reliability` (green/amber/red) and `Lean left`
  (neutral blue). `est` means we worked it out; no badge means it's a published
  rating. Hovering either shows why.
- **Run log** stays, collapsed, with a column for the elapsed time and one for
  the phase name.
- **The claim picker** reaches all 273,000 claims in Geo — everywhere, not just
  the news spaces — newest first, 50 at a time as you scroll, with the story
  each came from shown beneath it. Both the search and the paging run on Geo's
  side rather than over a fetched page, because a picker that says "no match"
  about a claim that exists is indistinguishable from a real absence. Geo
  refuses an offset past 1,000, so the list says so at that depth instead of
  pretending to have reached the end.

  That's the convenience half. The other half is that a claim loaded from Geo
  carries its story's publish date and source URLs, so the origin-host filter in
  stage 1 has something to work with. A pasted claim gives it nothing.

Removed at your request: the second verdict, confidence scores, the "via
tavily:news" arm labels, and four of the five folded detail sections.

---

## What changed in the last push (`e7150fb`)

| | before | now |
|---|---|---|
| verdicts shown | two, could contradict each other | one; engine survives as a disagreement flag |
| source ordering | arrival order | by verdict, then evidentiary type, then authority |
| quotes | shown as returned | verbatim-checked + evidence-checked (30% removed) |
| X / Reddit posts | all counted equally | dropped / demoted / authoritative, 100K floor |
| outlet info | none | reliability 100%, bias 40% + marked estimates |
| duplicates | counted as separate confirmations | grouped; wires and self-interested sites not independent |
| junk sources | Brainly, staging servers, google.com | filtered, counted in the log |
| UI | functional | rebuilt around the verdict and the quote |

New files: `presentation.mjs` (browser-safe naming/ordering/linking),
`authority.mjs`, `ratings.mjs`, `trust-signals.mjs`,
`scripts/build-ratings.mjs`, `data/` (~9 MB of vendored tables).

---

## Limits I'd flag before you find them

- **Bias sits at 40% and the estimate refuses most of the time.** That's honest
  but it means most cards show no bias pill. The ceiling only moves with a real
  rating source — your merged rater would slot in as another provenance key,
  not a rewrite.
- **Trade press is the coverage gap, not non-US press.** scmp, dawn, france24,
  straitstimes are all rated. 0 of 15 crypto/AI trade outlets are, by any free
  rater. Our own tier list is the only thing covering them, and it covers 15%
  of the hosts we actually see.
- **Both verdicts come from Gemini.** The engine and the stance classifier are
  the same model, so the disagreement flag is currently Gemini checking itself.
  Probe A recommended Claude as the independent second opinion — one-line swap,
  not done yet.
- **Syndication changed no verdicts yet.** Worth watching whether it ever does.
- **Every check costs ~$0.05–0.08** and takes 50–80 seconds. Parallelism made
  it faster without making it cheaper — the same calls, just at once. The
  per-arm caps in `CAPS` are the dial that changes both.
- **No persistence.** Nothing records how an outlet's sources have scored over
  time, so there's no track-record signal.

---

## Running it

```
npm run dev          # http://localhost:3000
node pilot-d.mjs --claim "..." --date 2026-08-03
node pilot-d.mjs --id corrupt-79      # a deliberately false claim → opposed
npm run refresh-ratings               # rebuild data/ from the upstream sources
```

Deployed on Vercel; auto-deploys on push. `ACCESS_PASSWORD` guards the API bill.
