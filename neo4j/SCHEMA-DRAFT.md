# Fact-checker graph schema — DRAFT for review

Status: **draft v1, 2026-08-23** — Rushab approved the modelling style (Option B, reified
judgements); the concrete labels/keys below are proposed for Armando's review and are
expected to change. Nothing here is wired yet.

## The one design rule

Two classes of node, never mixed:

- **Durable facts** — things that exist regardless of what anyone thinks of them:
  `Claim`, `Article`, `Quote`, `Outlet`, `Owner`, `Speaker`, `Entity`, `Topic`, `Rater`, `Alias`.
- **Judgements** — somebody's dated opinion about a durable fact, each judgement its own
  node with provenance, never overwritten, never averaged:
  `Check` (our pipeline run), `Ruling` (a professional fact-checker's published verdict),
  `Stance` (one source's position inside a Check), `Rating` (one rater's opinion of one outlet).

Re-running a check adds a second `Check` node next to the first — history is data.
This is the graph version of the same principle the pipeline already follows with
`raters[]`: disagreement is shown, not averaged away.

## Track record — the main event

The product question this schema exists to answer: *what is this speaker's record?*

```
(Speaker)<-[:ATTRIBUTED_TO]-(Claim)<-[:ABOUT]-(Check {verdict, date})
(Speaker)<-[:CLAIM_BY]-(Ruling {rating, publisher, date})
```

Both professional rulings and our own checks accumulate on the same Speaker, clearly
separated by label — so "PolitiFact says" and "our pipeline says" can never blur.
Day-one seeding: the Data Commons ClaimReview mirror has **82,335 claimant-named
rulings**, so major public figures have populated track records before our pipeline has
checked a single claim.

## Nodes and keys

Every node carries `origin: "geo" | "check"` and a nullable `geoId`
(null = queued for eventual write-back to Geo). Keys are immutable once assigned.

| Label | Key (unique) | Notes |
|---|---|---|
| Claim | `key` = geoId, else sha256 of normalised text | 297k mirrored from Geo + ours |
| Article | `url` (canonicalised) | |
| Quote | `key` = sha256(url + normalised text) | |
| Outlet | `domain` (registrable host) | ratings hang off this |
| Owner | `name` (normalised) | ownership datasets later |
| Speaker | `key` prefixed: `geo:<id>` / `wd:<QID>` / `name:<slug>` | best id wins; aliases below |
| Alias | `name` (normalised) | `(Alias)-[:OF]->(Speaker)`; reuse news-worker Levenshtein resolution |
| Entity | `key` = geoId, else `name:<slug>` | what a claim is about |
| Topic | `key` = geoId, else slug | **open question: node now or later?** (needed for per-topic bias balance) |
| Rater | `key` = provenance key already in code (`mbfc`, `wikipedia_rsp`, `allsides`, `verity_llm`, `scope_selfhosted`, `adfontes`) | |
| Check | `id` = uuid per run | run diagnostics (unread, dropped_posts, timings, balance) stay properties here |
| Ruling | `url` | from Google API + DC mirror + EUvsDisinfo |
| Stance | `id` = checkId + source url | ALL stances stored, incl. context/irrelevant |
| Rating | `id` = raterKey + domain + fetched date | |

## Relationships

```
(Claim)-[:ATTRIBUTED_TO]->(Speaker)      (Check)-[:ABOUT]->(Claim)
(Claim)-[:MENTIONS]->(Entity)            (Check)-[:HAS]->(Stance)-[:FROM]->(Article)
(Claim)-[:ON_TOPIC]->(Topic)             (Ruling)-[:ABOUT]->(Claim)        // when matched
(Article)-[:PUBLISHED_BY]->(Outlet)      (Ruling)-[:CLAIM_BY]->(Speaker)   // claimant
(Quote)-[:FROM]->(Article)               (Ruling)-[:PUBLISHED_BY]->(Outlet)
(Outlet)-[:OWNED_BY]->(Owner)            (Rating)-[:OF]->(Outlet)
(Alias)-[:OF]->(Speaker)                 (Rating)-[:BY]->(Rater)
```

## What the graph can answer that the JSON reports cannot

- **Speaker track record over time** — count Check + Ruling verdicts per year per speaker.
- **Outlet dispute map** — outlets where Ratings disagree High-vs-Low across raters.
- **Per-topic balance** — the shipped left/center/right mix, sliced by Topic.
- **Ownership lens** — verdict patterns across outlets sharing an Owner.
- **Our own track record** — how often a re-check changed our verdict, and why.

## Constraints (the only schema Neo4j enforces)

One uniqueness constraint per key above (~10). Syntax, once:

```cypher
CREATE CONSTRAINT outlet_domain IF NOT EXISTS
FOR (o:Outlet) REQUIRE o.domain IS UNIQUE;
```

The rest follow the same shape. (Geo itself has 16 duplicate "Key claim" Type entities —
this is the layer that makes that class of bug impossible here.)

## Open questions for review

1. Topic as a node now vs later (per-topic balance needs it).
2. `Ruling` as its own label vs a `Check` with `origin:"external"` — draft says own label,
   so professional verdicts and ours can never be confused in a query.
3. Rating granularity: one node per rater×outlet×fetch keeps rating history; is that
   worth the volume vs latest-only?
4. Verdict vocabulary for the rewind phase (entity properties need "was true, now stale" —
   supported/opposed can't say that). Separate model, same DB, later.
