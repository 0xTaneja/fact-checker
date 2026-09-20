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

## Reports

Vercel runs in download mode. A completed check is visible in the browser and
can be saved as JSON, including its ID, time, evidence and human-review reasons.
It does not write reports or review queues to the function filesystem or `/tmp`.
Saved-report links and ClaimReview exports remain available on installations
with persistent filesystem storage. Shared cloud report storage has not been
added, so no new storage account is required for this release.

## Checks after deployment

Open the app, confirm the existing password still works, and check that the
build log lists IFCN, EFCSN, Duke, Gigafact, Check Your Fact and Data Commons.
The authenticated `/api/integrations` endpoint exposes dataset availability
and configured/missing provider status without returning credentials.

Official references: [environment variables](https://vercel.com/docs/environment-variables),
[Node versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions),
[function duration](https://vercel.com/docs/functions/configuring-functions/duration),
[bundling files](https://vercel.com/kb/guide/how-can-i-use-files-in-serverless-functions).
