import Link from "next/link";
import { Icon, Badge } from "./ui";
import { dateLabel, isClaimReport, type SavedRun } from "../lib/workspace";
export function RunRow({ run }: { run: SavedRun }) {
  const verdict = isClaimReport(run.report)
    ? run.report.evidence_verdict
    : run.report.tally.outdated + run.report.tally.wrong > 0
      ? "Updates found"
      : run.report.tally.unchecked > 0
        ? "Incomplete"
        : "Reviewed";
  return (
    <Link
      className="row-link"
      href={`/${run.kind === "claim" ? "fact-check" : "rewind"}?report=${encodeURIComponent(run.id)}`}
    >
      <span className="row-icon">
        <Icon name={run.kind === "claim" ? "check" : "rewind"} size={17} />
      </span>
      <span className="row-text">
        <strong>{run.title}</strong>
        <small>
          {run.kind === "claim"
            ? "Fact check"
            : `${run.kind === "person" ? "Person" : "Project"} rewind`}{" "}
          · {dateLabel(run.createdAt)}
        </small>
      </span>
      <Badge tone={verdict}>{verdict}</Badge>
      <Icon name="arrow" size={16} />
    </Link>
  );
}
