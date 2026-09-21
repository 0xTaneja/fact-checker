"use client";
import Link from "next/link";
import { useState } from "react";
import type { Report, SourceStance } from "../../pipeline.mjs";
import { finalVerdict, sortSources, sourceType } from "../../presentation.mjs";
import {
  googleComparison,
  providerComparison,
  comparisonStatus,
} from "../../workspace/comparisons.mjs";
import {
  dateLabel,
  downloadJson,
  sourceDraft,
  type SavedRun,
} from "../lib/workspace";
import { Icon, Badge, EmptyState, Notice } from "./ui";
import { SourceCard, AboutBlock } from "./EvidenceDetails";
import { IntegrationResults } from "./IntegrationResults";
import { useReviewDraft } from "./useReviewDraft";
import { SharedHistory } from "./SharedHistory";
import { ReportDownloads } from "./ReportDownloads";
import { EvidenceBalance } from "./Charts";
import { safeEvidenceUrl } from "./EvidenceMap";
import { ReportGraph } from "./ReportGraph";
import { countedEvidence } from "../../source-policy.mjs";

const names: Record<string, string> = {
  lenz: "Lenz",
  facticity: "Facticity",
  realcheck: "Real-Check",
  veritier: "Veritier",
  factiverse: "Factiverse",
};
const meanings: Record<string, string> = {
  supported: "Independent evidence supports this claim.",
  opposed: "Independent evidence opposes this claim.",
  mixed: "The counted evidence conflicts.",
  unverifiable: "There is not enough independent evidence to decide.",
};
function ProviderCard({
  report,
  initial,
  number,
}: {
  report: Report;
  initial: string;
  number: number;
}) {
  const [provider, setProvider] = useState(initial);
  const comparison = providerComparison(report, provider),
    verdict = comparison.exact[0];
  return (
    <article
      className={`verdict-card provider-verdict ${verdict ? "has-assessment" : "no-assessment"}`}
    >
      <div className="comparison-identity">
        <span className="provider-monogram">
          {names[provider]?.slice(0, 1)}
        </span>
        <span>Independent checker</span>
      </div>
      <label className="sr-only" htmlFor={`comparison-${number}`}>
        Comparison {number} provider
      </label>
      <select
        id={`comparison-${number}`}
        value={provider}
        onChange={(e) => setProvider(e.target.value)}
      >
        {Object.entries(names).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      <div className="comparison-match">
        <Badge tone={verdict ? "good" : "neutral"}>
          {verdict
            ? "Same statement"
            : comparison.related.length
              ? "Related statements only"
              : "No assessment available"}
        </Badge>
      </div>
      <h3>
        {verdict
          ? String(verdict.originalVerdict ?? "No rating supplied")
          : comparisonStatus(comparison.status)}
      </h3>
      <p>
        {verdict
          ? verdict.explanation ||
            "This provider’s assessment of the same statement."
          : comparison.related.length
            ? `${comparison.related.length} related statement${comparison.related.length === 1 ? "" : "s"}; no verdict on this exact claim.`
            : "No verdict on this exact claim was returned."}
      </p>
      <div className="comparison-footer">
        {verdict?.confidence != null && (
          <p className="comparison-confidence">
            <span>Provider confidence</span>
            <strong>
              {verdict.confidence} <small>({verdict.confidenceScale})</small>
            </strong>
          </p>
        )}
        {verdict?.sources?.length ? (
          <div className="comparison-sources">
            {verdict.sources.slice(0, 3).map((source, i) => (
              <a
                key={`${source.url}-${i}`}
                href={safeEvidenceUrl(source.url)}
                target="_blank"
                rel="noreferrer"
              >
                {i === 0 ? "Read cited evidence" : hostOf(source.url)}
                <Icon name="external" size={14} />
              </a>
            ))}
            {verdict.sources.length > 3 && (
              <span className="small muted">
                + {verdict.sources.length - 3} more in the exported report
              </span>
            )}
          </div>
        ) : (
          <p className="comparison-note">
            {verdict
              ? "No source links supplied by this checker."
              : "Only a verdict on this same statement appears here."}
          </p>
        )}
      </div>
    </article>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function ClaimReport({ run }: { run: SavedRun & { report: Report } }) {
  const report = run.report;
  const { verdict, engineVerdict, disagreement } = finalVerdict(report);
  const google = googleComparison(report);
  const [filter, setFilter] = useState("all"),
    [onlyCounted, setOnlyCounted] = useState(false);
  const review = useReviewDraft();
  const counted = countedEvidence;
  const support = report.supporting.filter(counted).length,
    oppose = report.opposing.filter(counted).length;
  const groups = {
    all: [...report.supporting, ...report.opposing, ...report.context],
    supporting: report.supporting,
    opposing: report.opposing,
    context: report.context,
  };
  const sources = sortSources(groups[filter as keyof typeof groups]).filter(
    (s) =>
      !onlyCounted ||
      ((s.stance === "supporting" || s.stance === "opposing") && counted(s)),
  );
  const choices =
    report.provider_assessments
      ?.filter((p) => p.assessments?.some((a) => a.claimMatch === "exact"))
      .map((p) => p.provider) ?? [];
  const eligible = [...report.supporting, ...report.opposing].filter(counted);
  return (
    <section className="verification-report" aria-label="Fact check report">
      <div className="report-toolbar">
        <div className="report-toolbar-left">
          <Link
            href="/fact-check?new=1"
            className="button secondary back-button"
          >
            <span aria-hidden="true">←</span> New check
          </Link>
          <span className="eyebrow">
            {run.geoId ? "GEO RECORD" : "SUBMITTED STATEMENT"} · VERIFICATION
          </span>
        </div>
        <div className="inline-actions">
          {run.geoId && (
            <button
              className="secondary"
              disabled={review.busy}
              onClick={() =>
                review.create(
                  run.geoId!,
                  eligible.slice(0, 20).map(sourceDraft),
                  run.id,
                )
              }
            >
              {review.busy ? "Opening draft…" : "Improve this claim"}
            </button>
          )}
          <button
            className="primary"
            onClick={() => downloadJson(report, `fact-check-${run.id}.json`)}
          >
            <Icon name="download" size={14} /> Export report
          </button>
        </div>
      </div>
      <header className="report-header">
        <h2>“{report.claim}”</h2>
        <div className="report-meta">
          <span>
            Checked with{" "}
            <strong>
              {report.engine.name}
              {report.engine.model ? ` · ${report.engine.model}` : ""}
            </strong>
          </span>
          <span>{dateLabel(report.checked_at ?? run.createdAt)}</span>
          <span className="mono">
            {Math.round(report.timings.total_ms / 1000)}s of research
          </span>
          <Link href="/activity">
            Saved activity <Icon name="arrow" size={12} />
          </Link>
        </div>
      </header>
      {review.error && <Notice error>{review.error}</Notice>}
      <article className="verdict-card verdict-ribbon">
        <div className="ribbon-verdict">
          <div className="verdict-kicker">Our verdict</div>
          <span className={`verdict-stamp stamp-${verdict}`}>{verdict}</span>
        </div>
        <div className="ribbon-count">
          <div>
            <strong>{support + oppose}</strong>
            <span>/{groups.all.length}</span>
          </div>
          <small>sources counted / available</small>
        </div>
        <div className="ribbon-summary">
          <p>{meanings[verdict]}</p>
          <span>
            {support} supporting · {oppose} opposing. Approved sources with
            verified evidence; repeated coverage counts once.
          </span>
        </div>
        <div className="ribbon-record">
          <span>Report no.</span>
          <code>{run.id.slice(0, 12)}</code>
          <span>
            {run.geoId ? "Existing Geo claim" : "Submitted statement"}
          </span>
        </div>
      </article>
      {report.source_policy && (
        <section
          className="source-policy-note"
          aria-label="Approved-source research"
        >
          <strong>Verdict evidence from approved sources</strong>
          <p>
            Geo’s accepted sources plus news-worker’s configured publishers.{" "}
            {report.source_policy.domainCount} approved domains ·{" "}
            {report.source_policy.research.rounds.length} search passes ·{" "}
            {support + oppose} sources counted.
          </p>
          {report.source_policy.contextMode === "open" && (
            <p>
              Context can include other websites, X posts and Reddit. It does
              not count toward the verdict.
            </p>
          )}
          {support + oppose < 2 && (
            <p>
              {report.source_policy.research.stopReason === "search_unavailable"
                ? "The approved-source searches were unavailable. This check could not establish a verdict."
                : "The searches did not produce enough independent, verified evidence from approved sources. Approval alone does not establish this claim."}
            </p>
          )}
          {report.source_policy.refreshError && (
            <p>{report.source_policy.refreshError}</p>
          )}
          {report.source_policy.research.rounds.some(
            (round) => round.searchErrors.length > 0,
          ) && (
            <p>
              Some search providers were unavailable. This report uses the
              results returned by the available searches; coverage may be
              incomplete.
            </p>
          )}
        </section>
      )}
      {!report.source_policy && (
        <Notice>
          This saved report uses the earlier source policy. Start a new check to
          apply the updated approved-source list.
        </Notice>
      )}
      {disagreement && (
        <Notice>
          The research engine returned <strong>{engineVerdict}</strong>. Our
          evidence verdict is <strong>{verdict}</strong>; review both
          explanations before relying on the result.
        </Notice>
      )}
      {report.one_sided && (
        <Notice>
          The supporting and opposing sources split along political lines. Read
          the sources before treating this as settled.
        </Notice>
      )}
      <div className="report-body">
        <div className="report-main">
          <section className="finding">
            <h3 className="eyebrow">
              Finding <span>Research assessment</span>
            </h3>
            <p>
              {report.engine.rationale ||
                report.engine.error ||
                meanings[verdict]}
            </p>
          </section>
          <section aria-label="Evidence">
            <div className="section-heading evidence-heading">
              <h3 className="eyebrow">Evidence — click to expand</h3>
              <span className="mono tiny muted">
                {sources.length} sources in view
              </span>
            </div>
            <div className="filter-row" aria-label="Evidence filters">
              {(["all", "supporting", "opposing", "context"] as const).map(
                (key) => (
                  <button
                    key={key}
                    className="filter-chip"
                    aria-pressed={filter === key}
                    onClick={() => setFilter(key)}
                  >
                    {key === "all"
                      ? "All sources"
                      : key === "context"
                        ? "Context"
                        : key === "supporting"
                          ? "Supporting"
                          : "Opposing"}
                    <span>{groups[key].length}</span>
                  </button>
                ),
              )}
              <button
                className="filter-chip"
                aria-pressed={onlyCounted}
                onClick={() => setOnlyCounted(!onlyCounted)}
              >
                Counted evidence only
              </button>
            </div>
            <div className="evidence-list">
              {sources.length ? (
                sources.map((source, index) => (
                  <details
                    className="evidence-entry"
                    key={`${source.url}-${index}`}
                  >
                    <summary>
                      <span className="evidence-number">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <span className="evidence-summary">
                        <span className="evidence-source-line">
                          <strong>{source.title || hostOf(source.url)}</strong>
                        </span>
                        <span className="evidence-source-meta">
                          {hostOf(source.url)} · {sourceType(source.url).label}
                          {source.outlet?.reliability?.label
                            ? ` · ${source.outlet.reliability.label} reliability`
                            : ""}
                        </span>
                        <span className="evidence-excerpt">
                          {source.quote
                            ? `“${source.quote}”`
                            : source.related
                              ? `Related passage: ${source.related}`
                              : source.content_note ||
                                "Open to inspect this source."}
                        </span>
                      </span>
                      <span
                        className={`evidence-stance stance-${source.stance}`}
                      >
                        {source.stance === "supporting"
                          ? "Supports"
                          : source.stance === "opposing"
                            ? "Opposes"
                            : "Context"}
                        {source.stance !== "context" && !counted(source) && (
                          <small>Not counted</small>
                        )}
                      </span>
                      <span className="evidence-expand" aria-hidden="true">
                        +
                      </span>
                    </summary>
                    <div className="evidence-expanded">
                      <SourceCard
                        source={source}
                        kind={
                          source.stance === "supporting"
                            ? "Supporting"
                            : source.stance === "opposing"
                              ? "Opposing"
                              : "Context"
                        }
                      />
                      <div className="evidence-actions">
                        <Badge tone={source.stance}>{source.stance}</Badge>
                        {run.geoId &&
                        counted(source) &&
                        source.stance !== "context" ? (
                          <button
                            className="tertiary"
                            disabled={review.busy}
                            onClick={() =>
                              review.create(
                                run.geoId!,
                                [sourceDraft(source)],
                                run.id,
                              )
                            }
                          >
                            Add to claim review <Icon name="plus" size={13} />
                          </button>
                        ) : (
                          <span className="source-review-note">
                            {source.stance === "context"
                              ? "Background, outside the verdict"
                              : counted(source)
                                ? "Counted independent evidence"
                                : "Shown for context; not counted"}
                          </span>
                        )}
                      </div>
                    </div>
                  </details>
                ))
              ) : (
                <EmptyState title="No sources in this view">
                  Try a different filter. A lack of evidence does not establish
                  that a claim is false.
                </EmptyState>
              )}
            </div>
          </section>
        </div>
        <aside className="report-aside">
          <section className="report-aside-section">
            <h3 className="eyebrow">Context</h3>
            <p>
              {report.about?.incident
                ? `This claim concerns ${report.about.incident}${report.about.product ? ` involving ${report.about.product}` : ""}.`
                : "Read the claim in the context of its subject and time."}
            </p>
            {report.about?.entities?.length ? (
              <p>
                Involved: {report.about.entities.map((e) => e.name).join(", ")}.
              </p>
            ) : null}
            <dl className="record-facts">
              <div>
                <dt>Reference date</dt>
                <dd>
                  {report.story_date
                    ? dateLabel(report.story_date)
                    : "Not supplied"}
                </dd>
              </div>
              <div>
                <dt>Background sources</dt>
                <dd>{report.context.length}</dd>
              </div>
            </dl>
          </section>
          <section className="report-aside-section">
            <h3 className="eyebrow">The evidence record</h3>
            <EvidenceBalance
              support={support}
              oppose={oppose}
              context={report.context.length}
            />
            <dl className="record-facts">
              <div>
                <dt>Verified quotes shown</dt>
                <dd>{report.quote_integrity?.shown ?? 0}</dd>
              </div>
              {Boolean(report.quote_integrity?.dropped) && (
                <div>
                  <dt>Unverified quotes removed</dt>
                  <dd>{report.quote_integrity!.dropped}</dd>
                </div>
              )}
            </dl>
            <p className="aside-caption">
              Quotes link to the source’s exact words. Related claims provide
              context and never decide this claim.
            </p>
          </section>
          {report.review_required && (
            <section className="report-aside-section curator-note">
              <h3 className="eyebrow">
                {report.review_required
                  ? "Human review requested"
                  : "Before you use this finding"}
              </h3>
              <p>
                {report.review_required
                  ? report.review_reasons?.join(" · ")
                  : "Read the original passages. Check the dates and the subject. A useful correction should stand on its own."}
              </p>
              <Link
                href={
                  run.geoId
                    ? `/review?geo=${encodeURIComponent(run.geoId)}`
                    : "/claims"
                }
                className="button secondary"
              >
                {run.geoId ? "Review Geo record" : "Explore existing claims"}
              </Link>
            </section>
          )}
        </aside>
      </div>
      <ReportGraph report={report} />
      <section className="comparison-section" aria-label="Other verdicts">
        <div className="comparison-section-heading">
          <div>
            <span className="eyebrow">Compare the findings</span>
            <h2>What other fact-checkers say</h2>
            <p>
              Independent assessments of this statement, with each checker’s
              reasoning and sources.
            </p>
          </div>
          <Icon name="check" size={28} />
        </div>
        <div className="verdict-grid">
          <article
            className={`verdict-card provider-verdict ${google.exact.length ? "has-assessment" : "no-assessment"}`}
          >
            <div className="comparison-identity">
              <span className="provider-monogram">G</span>
              <span>Published fact checks</span>
            </div>
            <div className="comparison-provider">Google Fact Check</div>
            <div className="comparison-match">
              <Badge tone={google.exact.length ? "good" : "neutral"}>
                {google.exact.length
                  ? "Same statement"
                  : google.related.length
                    ? "Related statements only"
                    : "No assessment available"}
              </Badge>
            </div>
            <h3>
              {google.exact.length > 1
                ? `${google.exact.length} published ratings`
                : (google.exact[0]?.rating ?? comparisonStatus(google.status))}
            </h3>
            {google.exact.length ? (
              google.exact.map((r, i) => (
                <div key={`${r.url}-${i}`}>
                  <p>
                    <strong>{r.publisher}</strong> · {r.rating ?? "No rating"}
                  </p>
                  {r.url && (
                    <a href={r.url} target="_blank" rel="noreferrer">
                      Read this fact check <Icon name="arrow" size={12} />
                    </a>
                  )}
                </div>
              ))
            ) : (
              <p>
                {google.related.length
                  ? `${google.related.length} related claims found. None matches this statement exactly.`
                  : "No exact published review was returned for this statement."}
              </p>
            )}
            <p className="comparison-note comparison-footer">
              Ratings belong to the publishers. Google indexes their reviews.
            </p>
          </article>
          <ProviderCard
            key={`${run.id}-third`}
            report={report}
            initial={choices[0] ?? "lenz"}
            number={3}
          />
          <ProviderCard
            key={`${run.id}-fourth`}
            report={report}
            initial={
              choices[1] ??
              (choices[0] === "facticity" ? "realcheck" : "facticity")
            }
            number={4}
          />
        </div>
        <p className="comparison-context">
          <Icon name="book" size={16} />
          Each service uses its own methodology and rating scale. These
          comparisons are shown separately from our evidence verdict.
        </p>
      </section>
      <details className="result-details">
        <summary>
          Research explanation, comparison details &amp; coverage
        </summary>
        <div className="panel panel-body">
          <h3 className="small">
            Research engine · {report.engine.name}
            {report.engine.model ? ` (${report.engine.model})` : ""}
          </h3>
          <p className="small muted">
            {report.engine.rationale ??
              report.engine.error ??
              "No research explanation was returned."}
          </p>
          {report.about && <AboutBlock about={report.about} report={report} />}
          <IntegrationResults report={report} />
          {report.fact_checks.map((f, i) => (
            <p className="small" key={i}>
              {f.url ? (
                <a href={f.url} target="_blank" rel="noreferrer">
                  {f.publisher}: {f.rating ?? "Review"}
                </a>
              ) : (
                <strong>{f.publisher}</strong>
              )}{" "}
              · {f.match === "exact" ? "Same statement" : "Related statement"}
              <br />
              <span className="muted">{f.claim}</span>
            </p>
          ))}
          {report.speaker && (
            <p className="small muted">
              Attributed to {report.speaker.name}.{" "}
              {report.speaker.reviews.length} previous published reviews found
              about this speaker; this does not determine whether the present
              claim is true.
            </p>
          )}
          <p className="small muted">
            {report.unread.length} sources could not be read ·{" "}
            {report.stance_failed.length} could not be assessed ·{" "}
            {report.irrelevant.length} were unrelated.
          </p>
        </div>
      </details>
      <SharedHistory claim={report.claim} speaker={report.speaker?.name} />
      <ReportDownloads report={report} />
    </section>
  );
}
