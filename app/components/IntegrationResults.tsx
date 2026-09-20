import type { Report } from "../../pipeline.mjs";
import styles from "../page.module.css";

export function IntegrationResults({ report }: { report: Report }) {
  const results = report.provider_assessments ?? [];
  const useful = results.filter((p) => !["needs_key", "disabled"].includes(p.status));
  const labels: Record<string, string> = { realcheck: "Real-Check", veritier: "Veritier", lenz: "Lenz", facticity: "Facticity", factiverse: "Factiverse" };
  return <>
    {useful.length > 0 && <div className={styles.priorChecks}>
      <div className={styles.priorHead}>Automated comparisons</div>
      <p className={styles.speakerNote}>Each service has its own rating and confidence scale. The headline verdict comes from the counted evidence.</p>
      {useful.map((p) => <div key={p.provider} style={{ margin: "14px 0" }}>
        <strong>{labels[p.provider] ?? p.provider}</strong> · {p.status.replaceAll("_", " ")}
        {p.error && <p className={styles.speakerNote}>{p.error}</p>}
        {p.reason && <p className={styles.speakerNote}>{p.reason.replaceAll("_", " ")}</p>}
        {p.warnings?.map((w) => <p key={w} className={styles.speakerNote}>{w}</p>)}
        {p.assessments?.map((a, i) => <div key={i} style={{ margin: "8px 0" }}>
          <span className={styles.priorRating}>{String(a.originalVerdict ?? "No mapped rating")}</span>
          <span> · {a.claimMatch === "exact" ? "same statement" : "related statement"}</span>
          {a.confidence != null && <span> · confidence {a.confidence} ({a.confidenceScale})</span>}
          {a.claimMatch !== "exact" && <p>{a.claim}</p>}
          {a.explanation && <p className={styles.speakerNote}>{a.explanation}</p>}
          {a.sources.length > 0 && <details><summary>{a.sources.length} cited sources</summary>
            <ul>{a.sources.map((s) => <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a></li>)}</ul>
          </details>}
        </div>)}
      </div>)}
    </div>}
    {!!report.fact_check_statuses?.length && <details className={styles.details}>
      <summary className={styles.summary}>Lookup coverage and data dates</summary>
      <p className={styles.speakerNote}>A lookup with no matches does not establish whether anyone has checked the claim elsewhere.</p>
      <ul>{report.fact_check_statuses.filter((s) => !["disabled", "not_applicable", "manual_reference"].includes(s.status)).map((s) => <li key={s.provider}>
        <strong>{s.provider}</strong>: {s.status.replaceAll("_", " ")}
        {s.freshness && <> · {s.freshness.status} data · retrieved {s.freshness.fetchedAt?.slice(0, 10) ?? "date unknown"}</>}
        {s.freshness?.newestReviewAt && <> · newest review {s.freshness.newestReviewAt.slice(0, 10)}</>}
        {s.error && <> · {s.error}</>}
      </li>)}</ul>
    </details>}
    {report.review_required && <p className={styles.speakerNote}>
      Human review needed: {report.review_reasons?.join("; ")}.
    </p>}
  </>;
}
