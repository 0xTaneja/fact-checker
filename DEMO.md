# Geo claim fact-checker

**Live:** https://fact-checker-mocha.vercel.app/

One claim in. Out comes one verdict, plus every source we found, each with where
it stands, a quote carrying the evidence, and who published it.

```
claim ──┬─ research engine (Gemini + Google grounding)      both run at once
        └─ 9 search arms (news, web, blogs, X, reddit,
                          official docs, Wikipedia refs)
             ↓
      read each source → judge stance → verify quote → rate outlet
             ↓
      VERDICT from the evidence   vs   engine's verdict → differ = human review
```

The **evidence verdict is the one shown**. The engine's answer is only a
disagreement flag. A headline that contradicts the sources under it is worse
than no headline.

**~80 seconds** per check. Nothing is capped: a typical claim finds ~170
candidates and shows ~110 sources.

---

## Reliability

Every source gets a score, **100% coverage**. Either a published rating (~40% of
outlets) or one we compute from the site itself, always marked `est`.

**High ≥ 70 · Medium ≥ 45 · Low < 45.** Hover a pill for the reasons.
Calculation below.

**It works one way only.** Blocklisted and low-reliability sources are shown and
rated but cannot move a verdict. Reliable sources are **not** weighted up.
Discounting the unreliable is fine. Amplifying the mainstream is how a tool
starts encoding "mainstream therefore correct".

## Bias

Covers ~40% of sources and says so. Neutral blue pill, never green/amber/red,
because bias is a position, not a quality mark. Centre is not a grade.

**Bias never weights the verdict.** One derived flag only: when every rated
source supporting a claim leans one way and every rated one opposing leans the
other, the disagreement is political, not factual. Skipped entirely for official
sources.

## Extra context

Third section, after Supporting and Opposing. Everything real but not
evidential: forum posts, notable-but-not-authoritative accounts, Wikipedia
itself, background reporting.

Sources here are shown and quoted but **cannot move the verdict**. If no single
sentence settles the claim, the card shows the closest **Related** passage
instead of a bare headline, labelled as related so it is never mistaken for
evidence.

## Authority (X and Reddit)

Scored on reach, identity, and **relevance to this specific claim**, the axis
follower count cannot substitute for.

| | |
|---|---|
| **Dropped**, never read | no connection to the subject or place at any size, ordinary accounts, bots, posts far outside the date window, repeat posts from an account already quoted |
| **Notable** | shown, quotable, cannot move the verdict. All Reddit lands here |
| **Authoritative** | 100K+ followers and relevant, or a verified official body of any size, or the verified account the claim is about |

Every dropped post is named in the log with its reason.

## Track record

1. **Prior rulings on this claim**, from the ClaimReview index the IFCN
   signatories publish to. Shown above our own sources: a professional ruling
   outranks anything we derive.
2. **Corrections** found in each article's own text. Shown, never scored
   against the outlet. Publishing corrections is a good sign, not a bad one.
3. **The speaker's history** when a claim is attributed to someone.

All three read **other people's** records. Nothing is written yet, so nothing
accumulates. That is the Geo question below.

## The verdict

```
under 2 sources either way   → unverifiable   (not "false")
over 20% dissent             → mixed
otherwise                    → supported / opposed
```

Proportional, so it holds at 5 sources or 100. What counts as a source by then
is the section further down.

---

## Live example

*"Donald Trump said the White House ballroom is entirely privately funded and
costs taxpayers nothing."*

**SUPPORTED** · 9 supporting, 0 opposing, 73 extra context · ⚠ engine said
opposed, flagged for review

- **Prior fact-checks (4):** Snopes *Correct Attribution*, Snopes *True*, Thai
  PBS *Disinformation*
- **Attributed to Donald Trump:** 44 previous claims ruled on, 30 false, 12
  mixed, 1 true. Context for the reader, never used in the verdict.
- **Why the flag fired:** the claim is attributed, so the question is "did he
  say it", not "is the ballroom privately funded". Snopes drew the same
  distinction and calls it *Correct Attribution*, which is also the distinction
  the Geo claim ontology draws.

---

## How reliability and bias are calculated

### The datasets

**34,753 outlets**, about 9 MB vendored into the repo, rebuilt with
`npm run refresh-ratings`. All free and openly licensed.

| dataset | gives us | rows | licence |
|---|---|---|---|
| idiap (MBFC-derived) | factual-reporting score, bias label | 4,435 factual, 3,406 bias | Apache-2.0 |
| Iffy Index | blocklist of unreliable domains | 2,005 | MIT |
| IFCN signatories | verified fact-checking organisations | 137 | CC0 |
| Wikidata | owner, country | 10,560 owners, 33,041 countries | CC0 |
| Majestic Million | authority rank (how much of the web links to it) | 1,000,000 | CC BY 3.0 |
| our own tier list | tier 1 / tier 2 news outlets, from news-worker | 28 + 77 | internal |

We looked at paying for MBFC ($10/month) and measured before buying. A larger
8,756-row MBFC dump covers **exactly the same 40%** of the outlets we actually
meet as the free idiap set does. The extra rows are outlets we never see.

### Reliability, per source

1. **Domain normalised.** `ir.amd.com` → `amd.com`, so subdomains inherit their
   parent's rating instead of silently going unrated.
2. **Rated?** Use the published factual-reporting score. Stop. Basis `rated`.
3. **Not rated?** Compute it, basis `computed`, shown as `est`:

```
blocklisted                    → 15,  stop
government / court / regulator → 90,  stop
X · Reddit · Wikipedia         → 50,  stop   (the post varies, the platform does not)

otherwise, start at 55:
  + 20   IFCN-verified fact-checker
  + 20   tier 1 outlet          + 10   tier 2
  +20→0  authority rank, log-scaled     − 8   outside the top million
  then fetch the outlet's homepage:
  +  8   publishes a corrections policy
  +  6   discloses ownership
  +  4   publishes an ethics policy
  −  6   read the site, found none of the three
  clamp 0-100 → High / Medium / Low
```

Starting at **55** is deliberate. An outlet nobody has reviewed is not thereby
suspect, and this must never read as an accusation.

The three policy signals are the same criteria the commercial raters describe
using. They score criteria rather than consulting a list, and those criteria are
properties of a website, so we can read them ourselves.

### Bias, per source

1. **Rated?** Use the label. Stop.
2. **Not rated?** Estimate it from the homepage **we already fetched in step 3
   above**, so it costs no extra request. The model sees the outlet's own words
   and is told to judge from that text only, never from recollection, and to
   answer "unknown" if the outlet is non-political, if the page is headlines
   with no editorial voice, or if it finds itself drawing on prior knowledge.
3. **Anything unconfident is discarded**, not shown with a caveat. The result
   must be one of the five allowed labels **and** flagged confident, or the
   outlet shows no bias pill at all.

In practice it declines about three times out of four, which is the design
working. The reason for all of this: models asked about an outlet from memory
correlate only **0.5 to 0.64** with expert ratings, and all 53 on the public
leaderboard rate right-leaning outlets less credible. That is a systematic skew,
and a bias badge is the last place you want one.

Every value carries where it came from, so a reader can be told "MBFC says
left-center" rather than an average nobody can trace. When Armando's merged
rater lands it becomes another provenance key, not a rewrite.

---

## How the verdict is generated

Seven steps, per source, then one count.

**1. Stance.** Each source that was successfully read goes to a classifier
(Gemini Flash, temperature 0) as supporting / opposing / context / irrelevant,
with a quote. Four rules do the heavy lifting:

- **Date rule.** Judge the document against *the specific event*, not the
  subject in general. A different filing or an earlier ruling in the same matter
  states the opposite outcome in the same words about the same parties. This is
  the commonest way a document looks like opposition and is not.
- **Attributed-claim rule.** For "X said Y", judge whether X said it. A document
  confirming X said Y is supporting even if it debunks Y, and what it says about
  Y goes in a separate note.
- **Quote rule.** The quote must be the sentence a reader could read *alone* and
  see the claim settled. If no single sentence does that, return null.
- **Related rule.** Null quotes get the closest on-topic sentence instead,
  labelled Related, so a source we read never renders as a bare headline.

**2. Quote verification.** Two passes. A **verbatim** check, free and
deterministic, catches paraphrase wearing quotation marks (it also protects the
deep link, since a text fragment that is not on the page fails to highlight).
Then an **evidential** check: the quote is shown to a model *alone*, with no
document around it, asking whether it carries the claim by itself. Measured on
the benchmark, **30% of quotes failed** and were removed. The source stays, the
card says why.

**3. Post demotion.** X and Reddit sources that did not clear the authority bar
move out of supporting/opposing into Extra context.

**4. Independence.** Overlapping 4-word runs, Jaccard ≥ 0.5, groups reprints of
the same text. All copies stay visible, only the lead counts, and the lead is
the **highest-authority carrier** rather than whichever arm returned first. Wire
services are never independent, since a press release is how an announcement
reaches everyone rather than a publisher confirming it. Neither is the subject's
own website.

**5. Counting floor.** Blocklisted outlets, anything under 45 reliability, and
tertiary sources like Wikipedia are shown, ranked and rated, but cannot move the
verdict.

**6. The count.** What survives 3 to 5 is counted, and the rule at the top of
this doc applies.

**7. The engine, separately.** The research engine answered the same claim from
scratch in parallel. If it disagrees with the evidence count, the report is
flagged for human review. Its answer is never shown as the verdict.

Worth saying plainly: the verdict is **arithmetic over a visible list**, not a
model's opinion. Every number on screen traces to a card, every card to a quote,
and every quote has been checked to exist and to carry its weight.

---

## Integrating into Geo

The useful reframe: this is a **source evaluation engine** at least as much as a
verdict engine. It reads a claim, finds everything published about it, and tells
you which sources actually bear on it and how good each one is. That is a thing
Geo needs at the moment a source gets attached to a claim, not only after.

Geo already stores claims as first-class entities, 273,000 of them, each with a
`Sources →` relation. That is the expensive part every other fact-checking
effort has to build first. Three ways in.

### 1. "Add source to claim", a new tool in Geo

The same shape as the story publisher: paste one or more links, the tool works
out what each one is, creates the entity and attaches it to the claim via
`Sources`.

- takes **more than one link** at a time
- determines the entity type automatically (Article, Web page, Post, Report)
- publishes them as sources on the claim being added to

The fact-checker is what makes each link **evaluated rather than just attached**.
Before anything is published, every URL comes back with:

- **its stance on this specific claim**, supporting, opposing, or context, with
  the verbatim sentence that carries it. A link that turns out not to bear on
  the claim at all gets caught here rather than living on the claim forever.
- **the outlet's reliability and bias**, so five sources are not five blogs.
- **independence**, so five reprints of one wire story do not get attached as
  five sources.

A useful detail: in Geo a relation is itself an entity with its own id, so the
`Sources` relation can carry the **stance and the quote** as properties on the
edge. The evaluation lives with the link rather than in our repo, and a reader
can see why a source was attached.

**The second mode is the one I would push for.** The editor does not need to
have links at all. Given a claim, the tool already retrieves and ranks about 110
candidates, each labelled and quoted. Show the top ones, the editor ticks what
to attach.

That turns fact-checking into **source discovery**, and it lands on a real
problem: most claims in Geo carry one source, and single-sourced claims are what
Armando and Arturas have been escalating. Finding independent corroboration for
a claim that has only one source is precisely what this machine does.

### 2. In the pipelines: news-worker, podcasts

Claims are born in the pipelines, so that is where volume is. At curate or
publish time, each extracted claim gets checked, and the corroborating sources
found get attached to the claim before it is published. Claims that come back
opposed or unverifiable get flagged for a human instead of shipping.

Same hook works for the podcast pipeline, where episode claims have the same
one-source problem.

**Constraint worth stating up front:** a full check is 80 seconds and real API
spend, and a story carries several claims. Pipelines want a cheaper
**corroboration mode**: retrieval plus stance and nothing else, skipping the
research engine, the bias estimation and the track-record lookups. Most of the
cost is in the parts a pipeline does not need.

### 3. Outlet ratings as graph data

This one is separable from fact-checking entirely, and it is cheap.

We have **34,753 outlets** with reliability, bias, owner, country, tier and
blocklist status, all openly licensed. Geo already has entities for many of
these publishers. Attaching that data to them makes every story and every claim
in the graph inherit source-quality information, with no verdicts involved and
nothing to argue about.

It also makes the rest of this legible: the numbers behind a reliability pill
would be **in the graph**, queryable and correctable by anyone, instead of
sitting in a JSON file in our repo.

### What this unlocks, later

A claim in Geo does not record **who said it**. Add `Claim ──Stated by──▶
Person` and, once claims carry evaluated sources, a person's track record stops
being a database to build and becomes a query: all claims stated by X, grouped
by how they were evidenced. That is Armando's discourse integrity falling out of
the graph rather than being bolted onto it.

It is cheap for new claims, because news-worker already identifies the speaker
during extraction and currently throws it away.

---

## Not there yet

- **No persistence.** Every check starts from zero.
- **Not reproducible.** Same claim twice gave 9 and 11 supporting sources, both
  supported. Live search moves. Fine for a human, not for unattended writes.
- **Both verdicts are Gemini**, so the disagreement flag is Gemini checking
  itself. Claude as the second opinion is a one-line change.
- **Trade press is the gap.** Non-US press is well covered; crypto and AI trade
  outlets are rated by nobody free.

---

## Demoing it

Password once, then **Search claims on Geo** (newest claims across all of Geo,
scroll for more, search across all 273,000). Prefer the picker over pasting: a
claim from Geo brings its date and origin outlets, so the tool knows which
outlets to exclude from its own evidence.

Four claims worth showing, in order:

1. **An attributed claim** ("X said Y") for the attribution rule and the
   disagreement flag.
2. **A frequently checked public figure** for the track record block.
3. **A false claim typed by hand** to see it come back opposed.
4. **Something from this week** to see `unverifiable`, which means no
   independent evidence either way, not "false".

Full detail in `HOW-IT-WORKS.md`.
