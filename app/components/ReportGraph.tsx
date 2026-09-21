"use client";
import { useMemo, useState } from "react";
import type { Report } from "../../pipeline.mjs";
import { EvidenceMap } from "./EvidenceMap";
import { Icon } from "./ui";
import { countedEvidence, exclusionReason } from "../../source-policy.mjs";

export function ReportGraph({ report }: { report: Report }) {
  const [open, setOpen] = useState(false);
  const sources = useMemo(
    () =>
      [
        ...report.supporting,
        ...report.opposing,
        ...report.context,
        ...(report.irrelevant ?? []),
        ...(report.stance_failed ?? []),
      ].map((s, i) => ({
        id: `${i}-${s.url}`,
        url: s.url,
        title: s.title ?? null,
        domain: s.outlet?.domain ?? null,
        stance: s.stance,
        counted: countedEvidence(s),
        accepted: s.outlet?.accepted === true,
        exclusionReason: exclusionReason(s),
      })),
    [report],
  );
  return (
    <section
      className={`report-graph ${open ? "report-graph-open" : ""}`}
      aria-label="Report evidence graph"
    >
      <button
        className="report-graph-toggle"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls="report-source-graph"
      >
        <span className="report-graph-icon">
          <Icon name="network" size={23} />
        </span>
        <span>
          <strong>Evidence graph</strong>
          <small>
            Trace this claim to its {sources.length} source assessments.
          </small>
        </span>
        <span className="graph-toggle-label">
          {open ? "Close graph" : "Explore connections"}
          <Icon name={open ? "close" : "arrow"} size={16} />
        </span>
      </button>
      {open && (
        <div id="report-source-graph" className="report-graph-content">
          <p>
            Connections use the assessments in this report. Select a source to
            inspect it, or filter by how it relates to the claim.
          </p>
          <EvidenceMap claim={report.claim} sources={sources} />
        </div>
      )}
    </section>
  );
}
