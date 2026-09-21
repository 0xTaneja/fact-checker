# Deploying the fact-check integrations

The existing Vercel project and Git deployment connection can stay in place.
The repository supplies the new build command through `vercel.json`.

## Environment variables

Use the Production environment, and Preview too if preview deployments should
have the same access. Existing deployments are not changed when variables are
edited; the next deployment uses the updated values.

| Variable | Value / action |
| --- | --- |
| `ACCESS_PASSWORD` | Keep the existing shared app password. |
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` | Keep the existing research and fallback keys. |
| Existing search/extraction/Neo4j variables | Keep the existing configuration. No new graph or search service is required. |
| `FIRECRAWL_API_KEY` | Page-extraction fallback replacing Oxylabs; set on Vercel and the Railway worker. |
| `FACTCHECK_API_KEY` | Existing Google key with Fact Check Tools API enabled. |
| `FACTCHECK_PROVIDER_MODE` | `shadow` (also the default). Provider assessments appear beside the evidence verdict. |
| `FACTCHECK_PROVIDERS` | Leave unset for the public integrations, or select providers explicitly as below. Remove a previous `all` value to use the Vercel default. |
| `LENZ_API_KEY`, `FACTICITY_API_KEY` | Optional: use the supplied account keys only when these providers should run. API plan/credit limits apply. |
| `FACTCHECK_DATA_DIR`, `FACTCHECK_REPORT_DIR`, `FACTCHECK_PUBLIC_URL` | Leave unset on Vercel. |

The Vercel default uses the public integrations and leaves Lenz/Facticity and
the services awaiting access disabled. Its explicit equivalent is:

```text
FACTCHECK_PROVIDERS=google,realcheck,cofacts,gigafact,ifcn,efcsn,duke,checkyourfact,claimreview
```

To also use the two supplied provider accounts, append `,lenz,facticity` and
configure their keys. This selection concerns the new fact-check integrations;
the existing research engine continues to use its configured model/search APIs.
No new subscription or access approval is needed for the public integrations.

## Build and runtime

- Framework: Next.js; root directory: repository root; Node.js: 24.x.
- Build command: `npm run build:vercel`, already selected by `vercel.json`.
- Fluid compute: enabled. The check route declares `maxDuration = 300`.
- Public downloads run before Next's file tracing so ignored local datasets
  are present in a Git-based deployment. Provider keys are not passed into the
  download step. Registered/private datasets are not downloaded by this build.
- A dataset refresh failure retains an existing snapshot with its original
  retrieval date. If a required snapshot is absent, the build stops; it does
  not replace the working deployment with incomplete data.
- Builds do not start the Hatchet worker, a cron schedule or Meedan submissions.
- Local Neo4j volumes, retry buffers, private reports and environment files are
  excluded from function bundles. The final production trace audit measured
  58.4 MiB for check, 58.4 MiB for Rewind, 39.0 MiB for curation and 20.0 MiB
  for workspace status, including bundled public data and source snapshots.

## Approved-source configuration

Both deployments use Geo's tagged snapshot **plus** the news-worker source
snapshot. The source JSON files are included explicitly in the server function
bundles. No new environment variable is required for this policy.

Before deploying changes to `news-worker/spaces.yaml`, run
`npm run sync-news-sources` in the checker and include the changed
`data/news-worker-sources.json` in its deployment. Dev/build sync automatically
when the sibling repository is present. In an isolated checkout, the build uses
the committed snapshot and preserves its import date; it cannot automatically
pull a private sibling repository. `NEWS_WORKER_SOURCES_FILE` optionally points
to another mounted/local YAML file; leave it unset on Vercel.

The public Geo tag list refreshes during deployment preparation, through the
existing maintenance task, and before a check if older than 24 hours. A failed
refresh retains the previous dated list and the report shows the refresh gap.
Missing or empty source registries stop claim research before paid calls.
Verdict-evidence queries use approved domains in Tavily/Exa, with Brave as
fallback. Open web/X/Reddit searches remain available for context, which does
not require approval or count toward a verdict. Provider limits are recorded
and never make an outside source eligible for supporting/opposing evidence.

## Extraction and report graphs

Firecrawl replaces the Oxylabs Web Unblocker fallback. Configure the supplied
`FIRECRAWL_API_KEY` on Vercel and Railway so both immediate checks and worker
runs can use it. `OXYLABS_WU_USERNAME` and `OXYLABS_WU_PASSWORD` are no longer
read. Tavily and direct fetching continue to run first. Requests use original
source content, fresh scrapes and bounded timeouts; provider/target-page
failures remain unavailable evidence. The local key is kept in ignored `.env`.

The expandable report graph is built from that report's own saved assessments;
it requires no additional service. Shared historical checks continue to use
the existing `NEO4J_URI`, `NEO4J_USERNAME` and `NEO4J_PASSWORD` on the web server.
There is no standalone explorer, graph migration, or new graph seeding step.

## Reports

Vercel's server report storage runs in download mode. The workspace now saves
completed reports and correction drafts to IndexedDB in the user's browser.
They survive navigation and refreshes on that device and origin, and can be
exported as JSON, including the ID, time, evidence and human-review reasons.
It does not write reports or review queues to the function filesystem or `/tmp`.
Saved-report links and ClaimReview exports remain available on installations
with persistent filesystem storage. Shared cloud report storage has not been
added, so no new storage account is required for this release.

## Rewind workspace and proposals

- Vercel serves the web workspace; Railway runs the existing Hatchet worker.
  The web job controls call Hatchet's API directly, so Vercel also needs the
  corresponding `HATCHET_CLIENT_TOKEN`. The worker keeps its Railway token and
  author-space configuration. Web proposal preparation separately reads
  `REWIND_AUTHOR_SPACE_ID` from Vercel; it can use the same author-space ID.
- `/rewind` can check a person, project, or existing claim immediately with the
  existing research/search credentials. Provider keys remain optional.
- Background controls use the server-side `HATCHET_CLIENT_TOKEN`. Optional
  `HATCHET_CLIENT_API_URL` and `HATCHET_CLIENT_NAMESPACE` follow the worker's
  settings. Restart the separately hosted worker with this revision so it
  registers `verification-rewind-v1`. Activity distinguishes a missing token
  from an unregistered workflow; it never reports either as a successful run.
- The web workflow cannot trigger a sweep or automatically publish a proposal.
  Its person/project child always uses `reviewOnly: true`, even if the worker's
  existing scheduled lane has `REWIND_PROPOSE=send`.
- `/review` supports editing, source attachment, stale-record checks, and Geo
  operation export without new credentials. Model-assisted wording uses the
  existing Gemini credential and always needs a curator to apply the suggestion.
- Set `REWIND_AUTHOR_SPACE_ID` to enable preparing a proposal for a DAO space
  the record belongs to. The curator submits using a browser wallet authorized
  for that author space on Geo testnet (chain 55516), through the Geo SDK wallet.
  Web submission never reads `PRIVATE_KEY` or signs with the worker's wallet.
  A transaction submission is recorded separately from DAO approval.
- A prepared proposal uploads the reviewed edit through the Geo SDK. It is
  only prepared after an explicit review acknowledgement; checking a claim,
  previewing local operations, or exporting a draft does not upload an edit.

No new paid service or storage subscription is required for the UI. The existing
research providers retain their own quotas. Browser storage is device/origin
specific and is removed if site data is cleared.

## Checks after deployment

Open the app, confirm the existing password still works, and check that the
build log lists IFCN, EFCSN, Duke, Gigafact, Check Your Fact and Data Commons.
The authenticated `/api/integrations` endpoint exposes dataset availability
and configured/missing provider status without returning credentials.

Official references: [environment variables](https://vercel.com/docs/environment-variables),
[Node versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions),
[function duration](https://vercel.com/docs/functions/configuring-functions/duration),
[bundling files](https://vercel.com/kb/guide/how-can-i-use-files-in-serverless-functions).
