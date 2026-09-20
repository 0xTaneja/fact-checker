# Armando's fact-check solutions

Implementation inventory for all 19 rows in `fact_check_solutions_plug_now (1).xlsx`. Last verified: 2026-09-13. Run `npm run integrations` for the current local readiness and refresh results. A configured key means the connector can run; it does not mean that credential has passed a live probe.

The workbook contains published reviews, automated assessments, directories, datasets and editorial tools. Each is connected according to its actual role. Only independently read and verified evidence can move the evidence verdict. Directory membership, a prior rating and an automated service's conclusion do not become additional votes.

## What is implemented and what access is needed

| Workbook entry | Implementation | Remaining access/configuration |
| --- | --- | --- |
| [Google Fact Check Tools](https://developers.google.com/fact-check/tools/api) | Paginated prior-review lookup, original ratings, language selection, partial-failure reporting and speaker lookup. | Existing `FACTCHECK_API_KEY` passed a live probe. Enable Fact Check Tools API in its Cloud project if using a new key. |
| [Fact-Check Insights](https://www.factcheckinsights.org/download) | JSON/JSON-LD/JSONL/CSV export importer, local claim and speaker search, deduplication with Google/Data Commons. | Free access requires [registration and approval](https://www.factcheckinsights.org/apply). Supply the approved JSON download through `FACTCHECK_INSIGHTS_FILE` or `FACTCHECK_INSIGHTS_URL`; JSON preserves the full review structure. Optional bearer `FACTCHECK_INSIGHTS_TOKEN` only if issued. The existing Data Commons snapshot is a separate source. |
| [ClaimReview](https://schema.org/ClaimReview) | Authenticated JSON-LD download with stable saved-report URL, explicit automated authorship, evidence verdict and counted citations. | No API key. Set `FACTCHECK_PUBLIC_URL` to the report website and provide persistent report storage. Export does not submit a review to Google or promise search indexing. |
| [Veritier](https://veritier.ai/docs) | Grounded verification API, native confidence, sources, indeterminate verdicts and simulated-test-key detection. | `VERITIER_API_KEY`. Use a live credential for actual assessments; simulated responses cannot supply evidence. |
| [Lenz](https://lenz.io/developers) | Private verification jobs, idempotent submission, status polling, clarification handling and claim extraction. | Supplied `LENZ_API_KEY` configured locally; live verification passed with cited sources. Clarification/multiple-claim responses remain unresolved for the operator. |
| [Real-Check.org](https://real-check.org/docs/api) | Fact-check API with native ratings and citations. Live anonymous probe passed. | Optional `REALCHECK_API_KEY` for account quota; anonymous access is limited. |
| [Facticity.AI](https://app.facticity.ai/api) | Public `X-API-KEY` API, async submission and task polling, date context, native classification and JSON-encoded citations. | Supplied `FACTICITY_API_KEY` configured locally; live verification passed with cited sources after correcting initial task-visibility delays and citation parsing. Uses `api.facticity.ai`. |
| [Factiverse](https://api.factiverse.ai/v1/redoc) | Explicit-claim fact checking, response label map, original confidence and cited evidence; provider logging disabled. | `FACTIVERSE_API_KEY`, containing the bearer credential issued for the API. Account provisioning/token renewal may be required by Factiverse. |
| [Veridi](https://veridi.org/) | Manual methodology reference attached to the review queue and manual-comparison export import. | No verified public API exists. This is a manual workflow, not a callable automated checker. |
| [ClaimBuster](https://idir.uta.edu/claimbuster/api/) | Checkworthiness API and claim extraction CLI/API; low scores never discard an explicitly submitted statement. | `CLAIMBUSTER_API_KEY`. Its public documentation URL returned 404 during this review; confirm service access and, if changed, `CLAIMBUSTER_API_URL` with the provider. Live operation is unverified. |
| [Full Fact AI](https://fullfact.ai/) | Licensed monitoring-export importer and local lookup, explicitly labelled as monitoring. | Ask for licensed export access and format documentation; configure `FULLFACT_EXPORT_FILE` or `FULLFACT_EXPORT_URL` and optional bearer `FULLFACT_API_KEY`. No public native API contract was available, so a native Full Fact AI connector is **not claimed**. |
| [Check by Meedan](https://github.com/meedan/check/wiki/Authentication-and-authorization-on-Check-API) | Persistent human-review queue and GraphQL creation of a claim in an existing workspace. Sent items are not resent; uncertain delivery requires reconciliation. | Running Check instance/workspace, `MEEDAN_API_URL` (ending `/api`), `MEEDAN_API_KEY`, numeric `MEEDAN_TEAM_ID`; provide `MEEDAN_TEAM_SLUG` for workspace routing. The public repo is not itself a hosted account. |
| [Cofacts](https://github.com/cofacts/rumors-api) | Chinese rumor search and published community replies, with original reply type, dates, feedback and references. Deleted replies and non-claim classifications are excluded. Live retrieval passed. | No key. Chinese is selected automatically; explicit `COFACTS_ALL_LANGUAGES=true` allows other queries. Replies retain community attribution. |
| [Gigafact](https://gigafact.org/) | Paginated fact-brief API snapshot, newsroom identity, canonical original URL, original yes/no answer, dates and explanation. | No key. Run refresh; default first load covers the latest 200 briefs and later refreshes retain earlier records. Set `FACTCHECK_FEED_PAGES` up to 25 to backfill more. |
| [EFCSN](https://members.efcsn.com/signatories) | Directory plus each member's validity date; expired/stale credentials do not confer a verified flag. Live refresh passed. | No key. Scheduled refresh. |
| [IFCN](https://ifcncodeofprinciples.poynter.org/signatories) | Current directory API, verified/expired status, publisher credential lookup and refresh-aware scoring. Live refresh passed. | No key. Scheduled refresh; no perpetual verified flag inherited from the old ratings file. |
| [Duke Reporters' Lab](https://reporterslab.org/fact-checking/) | Active/inactive directory import, countries and publisher discovery. Live refresh passed. | No key. Directory inclusion alone conveys no certification or editorial acceptance. |
| [FactCheckDatabase.com](https://factcheckdatabase.com/dataset) | Published native export schema and normalized export importer, with local review lookup and original newsroom attribution. | [Request dataset access](https://factcheckdatabase.com/dataset/request-access); requests are reviewed case by case. Supply `FACTCHECK_DATABASE_FILE` or `FACTCHECK_DATABASE_URL`, optional bearer `FACTCHECK_DATABASE_TOKEN` only if issued. The public schema passes contract tests; a complete approved export is still needed for live import validation. |
| [Check Your Fact](https://checkyourfact.com/) | Dedicated discovery domain and homepage-linked fact checks; JSON-LD or explicit labelled-verdict parsing; optional Google publisher lookup. | No separate key. Its general feed redirects to Daily Caller news and is excluded. Linked older fact checks retain their original dates and actual hosting publisher. This is archival coverage, not proof of a current full feed. |

Google, Lenz and Facticity have working local credentials, and Real-Check passed without an account key. Veritier, Factiverse and ClaimBuster still need credentials to validate live operation. Insights and FactCheckDatabase require approved downloads; Meedan needs a workspace; Full Fact AI needs an access agreement and export/contract details. These unavailable services report their access requirements while configured services continue running. Veridi cannot be enabled by supplying an API key.

For Insights, apply using the account owner's email and confirm that address. Their [application page](https://www.factcheckinsights.org/apply) says approval is usually determined within approximately one week. For FactCheckDatabase, the access form asks for name, email, affiliation and project description. Once approved, provide the export file or an authorized download link; the importers handle the remaining work. No access request has been submitted on the user's behalf.

For Meedan, an existing Check workspace **owner** opens **Integrations settings → enable API Access → + New API Key**, according to [Meedan's authentication documentation](https://github.com/meedan/check/wiki/Authentication-and-authorization-on-Check-API). If there is no workspace, use [Partner with us / Contact](https://meedan.org/get-involved) to request a Check workspace with API access. The token and workspace details configure the connector; this human-review integration is not required for the automated checks to run.

## Run, probe and import

Use server-side `.env` variables from `.env.example`. Existing engine/search keys remain necessary for the evidence pipeline. Never put provider credentials in `NEXT_PUBLIC_*` variables. Vercel defaults to the public integrations when `FACTCHECK_PROVIDERS` is unset; explicitly select Lenz/Facticity and configure their keys to enable those account-based assessments. Local runs retain all configured providers by default. See [VERCEL-DEPLOYMENT.md](./VERCEL-DEPLOYMENT.md).

```sh
npm run integrations
npm run refresh-integrations
npm run probe-integrations -- --providers google,realcheck --claim 'The Great Wall of China is visible from space with the naked eye.'
npm run probe-integrations -- --providers cofacts --claim '喝熱水可以殺死新冠病毒' --language zh-TW
npm run probe-integrations -- --providers veritier,lenz,facticity,factiverse,claimbuster --claim 'The Apollo 11 mission landed humans on the Moon in July 1969.'
npm run check -- --claim 'A full factual statement to check.' --language en
```

Probes write normalized results and, where supported, raw responses to ignored `results/integrations/`. They distinguish missing access, empty results, test responses, rate limits, provider failures and pending tasks. These are integration checks, not accuracy benchmarks. The broader tag-based test campaign remains deferred until the tag list is available.

The five automated providers run alongside the existing research engine when configured. Default `FACTCHECK_PROVIDER_MODE=shadow` displays their results. Set `FACTCHECK_PROVIDER_MODE=evidence` to also pass their cited URLs through extraction, quote verification, independence and accepted-source checks. Native ratings and confidence scales are never averaged. Unknown labels remain unmapped. Lenz/Facticity jobs are polled without resubmission and their task IDs survive timeouts. Facticity's initial 404 responses are retried only for the task ID returned by this submission, until it becomes visible or the existing deadline expires. Automatic polling ends at `FACTCHECK_PROVIDER_TIMEOUT_MS`; unresolved jobs need a later operator check with the provider.

```sh
npm run integrations -- extract --provider claimbuster --text 'A paragraph containing factual claims.'
npm run integrations -- extract --provider lenz --file paragraph.txt
npm run integrations -- import --provider insights --file /path/to/download.json
npm run integrations -- import --provider factcheckdatabase --file /path/to/download.csv
npm run integrations -- import --provider fullfact --file /path/to/monitoring-export.json
npm run integrations -- import --provider veridi --file /path/to/manual-comparisons.json
```

The standard import accepts schema.org ClaimReview objects, a DataFeed/`@graph`, or normalized rows. Minimum normalized shape (the following is a synthetic format example):

```json
[
  {
    "claim": "The original statement being reviewed",
    "url": "https://publisher.example/review/123",
    "publisher": "Original publisher",
    "rating": "Original rating, unchanged",
    "reviewDate": "2026-09-01",
    "claimant": "Named speaker, if provided",
    "explanation": "Publisher's explanation, if provided"
  }
]
```

CSV supports those names and dotted ClaimReview columns such as `author.name`, `reviewRating.alternateName`, and `reviewRating.ratingExplanation`. Missing/invalid dates remain unknown. A successful import proves the format can be read, not that the provider endorsed or authored every row. Preserve the licensed export's provenance. Full Fact monitoring and manual comparisons remain separately labelled and never become professional speaker-history statistics.

FactCheckDatabase's [published native schema](https://factcheckdatabase.com/dataset) is also accepted directly: `claim`, `link`, `verdict_raw`, `published_at_normalized`, `source.name`, `source.url` and `language`. The original `verdict_raw` is retained instead of replacing it with the dataset's standardized `verdict_normalized`. Records lacking a claim are skipped. Insights' original statement appearances and dates are retained from JSON or dotted CSV fields.

## Refreshing and deployment

```sh
npm run refresh-factcheck-data
npm run refresh-factcheck-data -- --force
npm run refresh-factcheck-data -- --integrations-only
npm run worker-integrations
```

The combined maintenance command refreshes the new public/registered datasets plus the existing ratings, Data Commons feed and Geo accepted-source registry. Daily feeds/imports and weekly directories/ratings use separate intervals. It reports missing private access without replacing old snapshots. Failed/empty responses and unexpected large dataset shrinkage retain the prior version. A `refresh.lock` prevents concurrent combined refreshes; after a killed process, verify no refresh is running before deleting its stale lock. `refresh-status.json` and `maintenance.json` record attempts and successful retrievals.

The dedicated Hatchet worker registers only `factcheck-data-refresh`, default cron `0 2 * * *`; `HATCHET_CLIENT_TOKEN` and a persistent writable installation are required. It has been implemented but **not started or scheduled remotely** in this change. The Rewind worker and Geo proposal flow are untouched. Meedan submissions also remain explicit through `send-reviews`.

Data is stored in ignored `data/integrations/`, or a mounted `FACTCHECK_DATA_DIR`. Reports use `FACTCHECK_REPORT_DIR`, defaulting to that data directory's `reports/`. Long-running processes notice atomic snapshot replacement without restarting. Credential expiry is checked at query time; an IFCN/EFCSN snapshot older than 30 days no longer confers verified status. Retrieval date, upstream date and newest review date are separate fields; downloading an old archive does not make its articles new. The PolitiFact speaker archive remains historical (scraped 2026-03-17).

Next's file tracing includes runtime datasets and excludes private saved reports, queues, probe results and env files. `vercel.json` runs `npm run build:vercel`, which downloads the five public snapshots and Data Commons **before building**, without calling assessment APIs or using private dataset credentials. It stops if a required dataset is missing. Existing failed refreshes keep their original snapshot dates. Redeploy to refresh the bundled data; no remote refresh schedule is started.

Vercel uses report-download mode: reports include an ID, time and review reasons and can be saved directly in the browser. It does not write to function disks or `/tmp`, expose temporary saved-report links, or claim that a review was persistently queued. Persistent report links, ClaimReview exports and the durable review queue remain available on servers with persistent filesystem storage. Leave `FACTCHECK_DATA_DIR`, `FACTCHECK_REPORT_DIR` and `FACTCHECK_PUBLIC_URL` unset on Vercel. No storage service was provisioned here.

The datasets retain their individual licenses and attribution. In particular, private/registered exports and the existing AllSides/Ad Fontes overlays are not automatically licensed for public redistribution. The IFCN live directory's reuse terms should not be conflated with the old GitHub snapshot's license.

## Reports and human review

Reports show related versus exact statement matches, professional versus community/monitoring provenance, native provider assessments, lookup failures and archive dates. The headline source counts now use the same eligibility rules as the verdict. A source without a verified evidential passage cannot count even if its publisher is accepted. A passage may include up to three consecutive sentences, copied verbatim; it cannot combine disconnected fragments.

`GET /api/integrations` returns operator readiness; `POST /api/integrations` accepts `{ "provider": "lenz", "text": "..." }` or ClaimBuster for extraction. `GET /api/reports/{id}` returns a saved report; add `?format=claimreview` for JSON-LD. These routes use the same `x-access-password` gate as the checker. `/reports/{id}` is the authenticated viewer. Report JSON is also downloadable directly from a completed web check, even if disk storage is unavailable.

```sh
npm run integrations -- export --id REPORT_UUID --base-url https://your-report-host.example
npm run integrations -- send-reviews
```

The local human-review queue records engine/evidence disagreement, conflicting or insufficient evidence, and exact-statement provider disagreement. The send command creates a claim in the configured Meedan workspace. A confirmed remote ID prevents duplicates. After an uncertain delivery, reconcile the remote workspace before retrying; rerunning the fact check does not reset the uncertain delivery flag. Connecting credentials alone never sends a message or creates a remote editorial item.

## Validation

`npm test` uses Node's built-in test runner in process (no extra test dependencies). Its 29 tests cover pagination and partial failures, duplicate index results, near-match attribution, provider schemas, polling, test-key exclusion, community moderation, native publisher parsing, quote eligibility, date expiry, refresh replacement, safe errors and report/review persistence. Deployment checks cover building datasets without API credentials, refusing missing snapshots, Vercel report downloads without filesystem writes and explicit opt-in for optional account-based checkers. `npm run build` checks the Next production bundle and TypeScript.

Public live checks covered Google and Real-Check, Chinese Cofacts replies, IFCN, EFCSN, Duke, Gigafact, Check Your Fact article parsing, and the legacy refresh path. Authenticated Lenz verification returned a completed result with 17 cited sources. Facticity's first submitted task briefly returned 404 and subsequently completed; inspecting that same task revealed its JSON-string citation format. Both issues were corrected, and a fresh Facticity check completed with nine cited sources. The 24 regression tests include these response shapes and the published FactCheckDatabase export schema. Veritier, Factiverse, ClaimBuster, registered exports and Meedan still need access for live acceptance tests; those cannot be certified by mocked tests. Saved-report routes, the password gate and export configuration were checked against the built local app. Full-pipeline smoke checks are recorded separately from any accuracy claim.

The Apollo 11 pipeline smoke check completed and saved a report. Its research engine and Real-Check returned supported, while the evidence verdict remained unverifiable: only one independently eligible supporting source survived the current quotation, publisher and independence rules (the threshold is two). The report exposes this disagreement and queues human review. This is a known recall limitation of the evidence rules, not evidence against the Moon landing; this change does not claim accuracy acceptance or relax the space's source policy to make that example pass.
