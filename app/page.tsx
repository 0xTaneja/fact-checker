"use client";
import Link from "next/link";
import { useWorkspace } from "./components/WorkspaceProvider";
import { PageHead, Icon, EmptyState, ActionLink } from "./components/ui";
import { RunRow } from "./components/RunRow";
import { isClaimReport } from "./lib/workspace";
import { OverviewInsights } from "./components/OverviewInsights";

export default function Overview() {
  const { runs, drafts, hydrated } = useWorkspace();
  const pending = drafts.filter((d) => d.status === "draft").length;
  const metrics = [
    {
      label: "Claims checked",
      value: runs.filter((r) => r.kind === "claim").length,
      note: "Completed in this browser",
    },
    {
      label: "Records rewound",
      value: runs.filter((r) => r.kind !== "claim").length,
      note: "People and projects reviewed",
    },
    {
      label: "Awaiting review",
      value: pending,
      note: "Corrections ready to refine",
    },
    {
      label: "Sources read",
      value: runs.reduce(
        (n, r) =>
          n +
          (isClaimReport(r.report)
            ? r.report.supporting.length +
              r.report.opposing.length +
              r.report.context.length
            : new Set(
                r.report.facts.flatMap((f) => f.sources.map((s) => s.url)),
              ).size),
        0,
      ),
      note: "Across your saved reports",
    },
  ];
  return (
    <div className="desk-overview">
      <PageHead
        eyebrow="Overview"
        title="Your verification workspace."
        description="Check the facts, trace the evidence, and keep your knowledge up to date."
        action={
          <ActionLink href="/fact-check?new=1" primary>
            New verification
          </ActionLink>
        }
      />
      <div className="metrics" aria-label="Your workspace activity">
        {metrics.map((m) => (
          <div key={m.label} className="metric">
            <div className="metric-top">{m.label}</div>
            <strong>{hydrated ? m.value : "—"}</strong>
            <small>{m.note}</small>
          </div>
        ))}
      </div>
      <OverviewInsights />
      <div className="desk-columns">
        <section className="desk-ledger">
          <div className="section-heading">
            <h2>Recent research</h2>
            <Link href="/activity" className="text-arrow">
              All activity <Icon name="arrow" size={14} />
            </Link>
          </div>
          {runs.length ? (
            <div className="desk-runs">
              {runs.slice(0, 6).map((run) => (
                <RunRow key={run.id} run={run} />
              ))}
            </div>
          ) : (
            <div className="desk-empty">
              <EmptyState
                title="Your research starts here"
                icon="quote"
                action={
                  <ActionLink href="/fact-check?new=1" primary>
                    Start a verification
                  </ActionLink>
                }
              >
                Every finding begins with a question. Check a statement or
                revisit a record already in Geo.
              </EmptyState>
            </div>
          )}
          <div className="desk-footnote">
            <span className="status-dot" /> Your reports are saved in this
            browser and can be exported at any time.
          </div>
        </section>
        <aside className="desk-aside">
          <section className="desk-review">
            <div className="eyebrow">Ready for a second look</div>
            <h3>
              {pending
                ? `${pending} draft${pending === 1 ? "" : "s"} awaiting review.`
                : "A clearer record starts here."}
            </h3>
            <p>
              Refine a claim’s wording, make its dates explicit, and attach the
              sources that support or oppose it.
            </p>
            <Link href="/review" className="text-arrow">
              Open review queue <Icon name="arrow" size={14} />
            </Link>
          </section>
          <div className="desk-network">
            <span className="status-dot" /> Geo testnet
            <span>Human reviewed</span>
          </div>
        </aside>
      </div>
      <div className="section-heading desk-start-heading">
        <h2>Two ways to follow the evidence</h2>
        <span className="eyebrow">Choose your starting point</span>
      </div>
      <div className="two-col desk-starts">
        <section className="workflow-card">
          <span className="workflow-number">01 / VERIFY</span>
          <h3>Fact Checker</h3>
          <p>
            A statement, its sources, and the full picture. Compare our evidence
            verdict with published reviews and independent checkers.
          </p>
          <ActionLink href="/fact-check?new=1">Check a claim</ActionLink>
        </section>
        <section className="workflow-card">
          <span className="workflow-number">02 / REVISIT</span>
          <h3>Rewind</h3>
          <p>
            Knowledge changes. Revisit a person, project, or claim to see what
            still holds up and what needs an update.
          </p>
          <ActionLink href="/rewind">Start a rewind</ActionLink>
        </section>
      </div>
    </div>
  );
}
