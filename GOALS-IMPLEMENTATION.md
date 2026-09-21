# Fact Checker and Rewind goals

Implementation of `action-items/fact-check-goals.txt` (in the parent workspace),
on branch `feat/verification-workspace`.

| Armando's goal                         | Working implementation                                                                                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Separate Fact Checker and Rewind       | Dedicated `/fact-check` and `/rewind` routes, shared navigation, mobile drawer and persistent run state.                                                                                                                             |
| Dynamic, engaging Fact Checker UI      | Claim composer, live progress, four comparison cards, evidence balance, source cards, context panel and meaningful loading/error/empty states.                                                                                       |
| Straightforward filters and vocabulary | Supporting, Opposing, Context, Counted evidence only; Rewind's All facts, Needs an update, Still accurate, Not established and Could not check.                                                                                      |
| Our verdict based on approved sources  | Geo-tagged sources plus all news-worker configured publishers. Restricted searches retry when verified evidence is insufficient; only approved, independent evidence with verified quotations counts. Provider opinions stay separate. |
| Google's verdict                       | Google Fact Check comparison displays the **publisher's** native rating, attribution and link. Google indexes reviews; related statements never appear as exact-claim verdicts.                                                      |
| Third and fourth verdicts              | Two selectable provider cards (Lenz, Facticity, Real-Check, Veritier, Factiverse), native ratings/confidence scales, exact/related matching and explicit missing/unavailable states.                                                 |
| Context                                | Reference date, named subjects, background sources and an expandable research explanation. Existing publisher details and shared graph history remain accessible.                                                                    |
| Rewind a person                        | Geo person selection or pasted biography, fact decomposition, web research, dated findings and reviewable description corrections.                                                                                                   |
| Rewind a project                       | Separate project selection, project facts and milestones, web research and reviewable description corrections.                                                                                                                       |
| Rewind a claim                         | Existing Geo claim or pasted statement goes through the full approved-source checker and can enter the correction queue.                                                                                                             |
| Web search for people/projects         | Reuses the existing Rewind confirmation/new-development search and verified quotations. Failed checks remain `unchecked`, not a factual verdict.                                                                                     |
| Fact-check existing claims             | `/claims` searches/paginates live Geo records. The server reloads the selected ID, current text, publication context and source URLs rather than trusting stale browser text.                                                        |
| Add supporting/opposing sources        | `/review` creates evidence arguments attached to the existing claim, with cited Article entities and source passages. Uses Geo's actual Supporting/Opposing arguments → Claim → Sources → Article schema, verified against live Geo. |
| Correct dates and context independence | Before/after editor, statement date, source publication dates, explicit subject/date guidance and model-assisted wording suggestions. Suggestions never automatically replace the draft.                                             |
| Simplified Hatchet interface           | Start a review-only background run from Rewind; list/status/poll/cancel/open completed reports in Activity. Dedicated workflow registration avoids an old worker inheriting automatic proposal settings.                             |

## Review and storage behavior

- The review editor saves drafts in IndexedDB. A failed save is visible; export
  remains available. Reports and drafts are local to this browser, not a shared
  editorial database. Hatchet jobs and Neo4j history use their existing stores.
- Evidence added manually is curator-provided, not presented as automatically
  verified. Every source needs a public HTTP(S) URL and a relevant passage.
  Source stance must be reassessed when the proposed wording changes.
- Preview, preparation and the final wallet handoff compare the current Geo
  wording/date with the draft's starting snapshot. Concurrent edits require a
  fresh draft. Proposals target existing DAO membership, never a personal-space
  direct edit.
- Statement publication dates and event dates remain distinct. Day-only dates
  are encoded at midnight UTC. Unknown dates can stay empty.
- Geo operation exports use `geo-ops-json-v1`: byte IDs are represented as
  `{ "$bytes": "hex" }`. Use `opsJsonReviver` from `workspace/ops-json.mjs` to
  restore SDK-compatible operations. This export does not submit anything.
- Wallet submission is explicit and uses the curator's wallet, not a server
  private key. Uncertain submissions remain locked for wallet reconciliation;
  the UI does not automatically retry them. A returned transaction hash is not
  represented as a published edit or an approved DAO proposal.
- Person/project relationship findings are shown with proposed facts; this
  release edits their descriptions and attaches evidence. Changing a relation's
  target still requires reviewing the Geo record. Claim correction/source
  workflows above are implemented in the app.

## Interface design

The workspace retains the warm background of the supplied
[Crosscheck reference by Suhayel Ahmed Nasim](https://dribbble.com/shots/27572034-Crosscheck-AI-Fact-Check-Verdict-Page),
with a slate navigation rail, white reading panels and restrained blue, red and amber evidence
colors. Inter Variable replaces the earlier decorative fonts. Findings use a
20px reading size, source passages 18px, and checker explanations 16px on
desktop; mobile keeps report copy at readable sizes. Fonts are hosted locally
with their open licenses. Navigation, chart entrances and source selection
have short transitions that respect reduced-motion preferences.

Completed checks open as verification briefs. Evidence expands into the full
source audit, with supporting/opposing/context filters and source attachment
actions preserved. All four verdicts remain available. The headline metric is
the actual count of eligible versus available sources, not an invented
confidence score. Search in the header opens matching Geo claims; Ctrl/Cmd+K
focuses that search. New verification opens a clean composer.

The other-verdicts section presents each service's name, statement match,
native verdict, full explanation, supplied confidence scale and source links.
An unavailable checker or a related statement never appears as a ruling on
this claim. Dashboard charts use browser-saved checks; report balance uses the
eligible evidence counts.

Browser acceptance also checks search, source expansion, fresh verification,
and report/draft restoration without hydration errors. Layout checks cover
1440, 1280, 1024, 768, 390 and 320 pixel widths.

## Report evidence graph

Completed claim reports include a collapsed **Evidence graph** section. It
expands on demand, using the source assessments from that exact report,
including independence and quote gates for counted evidence. It does not
substitute sources from a newer check of the same claim.

Select nodes with a mouse or keyboard, filter by stance or counted status,
zoom, and page through eight connections at a time. Links open the original
sources. Existing Neo4j history remains available through the report's shared
history control. There is no standalone explorer page or graph browsing API.

## Firecrawl extraction

[Firecrawl v2](https://docs.firecrawl.dev/api-reference/endpoint/scrape)
replaces Oxylabs after Tavily extraction and direct fetch. It also
handles publisher homepage fallback and raw Reddit JSON fallback. Original
HTML/bytes are passed to existing article parsers, stance assessment, and
verbatim quotation gates; generated summaries are never treated as source text.
Scrapes request fresh content (`maxAge: 0`), use bounded timeouts, and validate
the upstream page status independently of the Firecrawl API status. Missing
keys, quota failures, rate limits, malformed content and target-page errors
remain read failures. Paid scrape requests are not retried automatically.

`FIRECRAWL_API_KEY` is server-only. Connection settings show whether it is
configured. Oxylabs credentials are no longer read by this application.

## Approved-source research

The checker retains the Geo tag snapshot and adds RSS, valid crawler and
`trusted_extra` hosts from all five spaces in `news-worker/spaces.yaml`, using
the worker's parent/subdomain matching. Current counts: 283 Geo hosts, 225 worker
hosts, 300 unique combined hosts, plus 63 Geo-approved person handles.

Tavily and Exa receive native domain restrictions for verdict-evidence searches;
their returned URLs pass the same approval gate before extraction and assessment.
Brave provides a restricted fallback. Evidence research continues for up to
three passes and 36 approved candidates, aiming
for verified evidence from three distinct publishers. No later search starts
after 180 seconds. These are research limits, not a promise of a verdict.
Every source must still pass quotation and independence checks. Missing quotes
and repeated coverage move to context instead of inflating supporting counts.
Different monthly editions are no longer treated as copies of one headline.

Context retains open web, X, Reddit, blog and document discovery. It can include
outside-list sources, with up to 12 additional background candidates assessed.
These sources appear only in Context, never in supporting/opposing/unverified
evidence. Context cannot satisfy the evidence threshold, stop another approved
search or suppress a verified source through duplicate detection. Its passages
remain tied to the original page, and the graph does not label outside sources
as approved.

Reports include the registry version, provenance, refresh dates, research passes,
failures, counted sources and stop reason. Connections shows both lists' dates
and counts. Report graphs explain exclusions; exports and UI counts use the
same eligibility function. Earlier saved reports retain their original data
and prompt the reader to rerun under the current policy.

Geo refreshes daily when used; news-worker's YAML syncs during dev/build when
available, and its committed snapshot ships with isolated deployments. See
`VERCEL-DEPLOYMENT.md` for updates after the worker source configuration changes.

## Validation

Verified on September 21, 2026: all 72 automated tests, the production build
(including TypeScript), and desktop/mobile browser acceptance passed. Browser
acceptance ran against the production app on port 3000, including the report
graph at 320–1440px widths. The removed explorer page and API are absent from
the production route manifest. The local Firecrawl key is absent from browser
assets and stays in ignored `.env`.

Earlier live Geo validation on September 20 loaded current claims, originating
sources and named DAO spaces, and generated an unsigned correction preview
without an upload or transaction. Local Neo4j volumes remain excluded from
deployment traces.

- `npm test`: integration regression tests plus workspace tests for provenance,
  exact/related verdicts, typed correction operations, stale snapshots, DAO
  restrictions, lossless exports, stream truncation and Hatchet workflow scope.
  Nine Firecrawl cases cover fallback extraction, original JSON/HTML, publisher
  trust markup, missing keys, quota/rate limits, malformed responses, upstream
  failures and timeouts without leaking credentials.
  Nineteen source-policy tests cover YAML parity, Geo/news-worker union,
  provider restrictions, spoofed domains, missing snapshots, bounded retries,
  partial provider outages, quotation failures, dated editions and the complete
  pipeline recovering verified evidence after eight unusable supporting hits.
  The same pipeline test keeps outside web/X/Reddit context without counting
  it; a separate regression confirms context cannot displace approved evidence.
- `npm run typecheck` and `npm run build`: all pages and server routes, including
  the lazily loaded browser-wallet SDK.
- `npm run test:ui`: deterministic Chromium acceptance tests against a running
  production app. Covers claim library → check → four verdicts → evidence
  filters → draft → suggestion → preview → refresh, person and claim rewinds,
  project background runs, saved activity, all 19 connections, password/error
  states, report graph filters/keyboard/zoom, readable comparison descriptions
  and desktop/mobile layouts. All provider, Hatchet and curation API
  responses in this browser test are fixtures; no credits or transactions.
- Read-only live Geo verification confirmed single-claim loading, source
  provenance and the supporting/opposing argument relation types.
- A live Firecrawl v2 scrape using the supplied key returned HTTP 200 and
  95,449 characters of original HTML from `https://www.factcheck.org/about/`.
  This confirms credentials and the raw-HTML request contract; it does not
  imply every protected publisher or Reddit endpoint will be readable.
- A live restricted search for the Russia crude-export claim returned 15 Exa
  results across eight approved publishers, with zero off-list results admitted.
  Tavily returned HTTP 432 (usage limit); the report now records partial search
  failures. This was a retrieval check, not a fresh full verdict on that claim.
- Full live checker-provider runs, Hatchet worker execution and wallet
  transaction submission are not part of this validation. They require the
  relevant deployment configuration and deliberate user actions.

Run the browser suite locally:

```sh
npm ci
npm run build
npm run start -- --hostname 127.0.0.1 --port 3100
# In another terminal; install Chromium once if not already available:
npx playwright-core install chromium
npm run test:ui
```

`WORKSPACE_TEST_URL`, `PLAYWRIGHT_CHROMIUM_EXECUTABLE` and
`WORKSPACE_TEST_ARTIFACTS` can override the app URL, browser executable and
screenshot directory. See `VERCEL-DEPLOYMENT.md` for worker and author-space setup.
