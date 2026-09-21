"use client";
import { useWorkspace } from "./WorkspaceProvider";
import { BarChart } from "./Charts";
import { isClaimReport } from "../lib/workspace";
import { Badge } from "./ui";

export function OverviewInsights() {
  const { runs } = useWorkspace();
  const reports = runs.map((r) => r.report).filter(isClaimReport);
  const coverage = ["supporting", "opposing", "context"].map((label) => ({
    label,
    count: reports.reduce(
      (total, report) =>
        total + report[label as "supporting" | "opposing" | "context"].length,
      0,
    ),
  }));
  const verdicts = ["supported", "opposed", "mixed", "unverifiable"].map(
    (label) => ({
      label,
      count: reports.filter((r) => r.evidence_verdict === label).length,
    }),
  );
  return (
    <div className="overview-insights">
      <section className="chart-panel overview-outcomes">
        <div className="chart-panel-heading">
          <div>
            <span className="eyebrow">Verification outcomes</span>
            <h2>The picture so far</h2>
          </div>
          <Badge>{reports.length} saved checks</Badge>
        </div>
        <BarChart
          label="Verdicts in your saved reports"
          data={verdicts}
          empty="Your verdict breakdown will appear after your first check."
        />
        <p className="chart-caption">
          Completed claim checks saved in this browser.
        </p>
      </section>
      <section className="chart-panel overview-coverage">
        <div className="chart-panel-heading">
          <div>
            <span className="eyebrow">Source assessments</span>
            <h2>Behind the findings</h2>
          </div>
          <Badge>
            {coverage.reduce((total, group) => total + group.count, 0)}{" "}
            assessments
          </Badge>
        </div>
        <BarChart
          label="Source assessments across saved reports"
          data={coverage}
          empty="Source assessments will appear after your first check."
        />
        <p className="chart-caption">
          Across saved claim reports. A source can appear in more than one
          check; these totals include evidence that was not counted in the
          verdict.
        </p>
      </section>
    </div>
  );
}
