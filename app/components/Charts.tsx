"use client";
import type { CSSProperties } from "react";

export type BarDatum = { label: string; count: number; tone?: string };
export const verdictTone = (label: string) =>
  ["supported", "supporting", "true", "accurate"].includes(label)
    ? "good"
    : ["opposed", "opposing", "false", "wrong"].includes(label)
      ? "bad"
      : ["mixed", "outdated"].includes(label)
        ? "warn"
        : "neutral";
export const labelOf = (label: string) =>
  label === "other"
    ? "Other / unclassified"
    : label.charAt(0).toUpperCase() + label.slice(1);

export function BarChart({
  data,
  label,
  empty = "No records to chart yet.",
}: {
  data: BarDatum[];
  label: string;
  empty?: string;
}) {
  const max = Math.max(...data.map((d) => d.count), 1);
  return (
    <figure className="bar-chart" aria-label={label}>
      {data.some((d) => d.count > 0) ? (
        <ul>
          {data.map((d, i) => (
            <li key={d.label}>
              <div className="bar-label">
                <span>{labelOf(d.label)}</span>
                <strong>{d.count.toLocaleString("en-US")}</strong>
              </div>
              <div className="bar-track" aria-hidden="true">
                <span
                  className={`bar-fill bar-${d.tone ?? verdictTone(d.label)}`}
                  style={
                    {
                      width: `${(d.count / max) * 100}%`,
                      "--bar-delay": `${i * 45}ms`,
                    } as CSSProperties
                  }
                />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="chart-empty">
          <span aria-hidden="true">—</span>
          <p>{empty}</p>
        </div>
      )}
    </figure>
  );
}

export function EvidenceBalance({
  support,
  oppose,
  context,
}: {
  support: number;
  oppose: number;
  context: number;
}) {
  const total = support + oppose + context;
  const items = [
    { label: "Supporting", count: support, tone: "good" },
    { label: "Opposing", count: oppose, tone: "bad" },
    { label: "Context", count: context, tone: "neutral" },
  ];
  return (
    <figure
      className="evidence-balance"
      aria-label={`${support} supporting, ${oppose} opposing, ${context} context sources`}
    >
      <div className="balance-track" aria-hidden="true">
        {items.map(
          (d) =>
            d.count > 0 && (
              <span
                key={d.label}
                className={`bar-${d.tone}`}
                style={{ width: `${(d.count / total) * 100}%` }}
              />
            ),
        )}
      </div>
      <figcaption>
        {items.map((d) => (
          <span key={d.label}>
            <i className={`bar-${d.tone}`} />
            {d.label}
            <strong>{d.count}</strong>
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
