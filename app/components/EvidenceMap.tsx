"use client";
import { useState, useEffect } from "react";
import { host } from "../lib/workspace";
import { Badge, Icon } from "./ui";
export type GraphSource = {
  id?: string;
  url: string;
  title: string | null;
  domain: string | null;
  stance?: string;
  counted?: boolean;
  accepted?: boolean;
  exclusionReason?: string | null;
};

// Claim → assessment → source, using only the assessments saved in this report.
export function EvidenceMap({
  claim,
  sources,
}: {
  claim: string;
  sources: GraphSource[];
}) {
  const [selected, setSelected] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [filter, setFilter] = useState("all");
  const [offset, setOffset] = useState(0);
  const ordered = [...sources].sort(
    (a, b) => Number(Boolean(b.counted)) - Number(Boolean(a.counted)),
  );
  const filtered = ordered.filter(
    (s) =>
      filter === "all" ||
      (filter === "counted" ? s.counted : s.stance === filter),
  );
  const shown = filtered.slice(offset, offset + 8);
  const current = shown[selected];
  useEffect(() => {
    setSelected(0);
    setZoom(1);
    setOffset(0);
    setFilter("all");
  }, [claim, sources]);
  const height = Math.max(330, shown.length * 70 + 65);
  const middle = height / 2;
  return (
    <div className="evidence-map">
      <div className="map-toolbar">
        <span>
          <i className="status-dot" />
          This report · {sources.length} source connections
        </span>
        <div className="inline-actions">
          <button
            className="map-control"
            aria-label="Zoom out"
            disabled={zoom === 1}
            onClick={() => setZoom((z) => Math.max(1, z - 0.25))}
          >
            −
          </button>
          <button
            className="map-control map-reset"
            aria-label="Reset graph zoom"
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            className="map-control"
            aria-label="Zoom in"
            disabled={zoom === 1.75}
            onClick={() => setZoom((z) => Math.min(1.75, z + 0.25))}
          >
            +
          </button>
        </div>
      </div>
      <div className="map-filters" role="group" aria-label="Connection filters">
        {[
          ["all", "All connections"],
          ["counted", "Counted"],
          ["supporting", "Supporting"],
          ["opposing", "Opposing"],
          ["context", "Context"],
        ].map(([value, label]) => (
          <button
            key={value}
            aria-pressed={filter === value}
            onClick={() => {
              setFilter(value);
              setOffset(0);
              setSelected(0);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {shown.length ? (
        <>
          <div
            className="map-viewport"
            tabIndex={0}
            aria-label="Evidence connections. Scroll to pan when zoomed."
          >
            <svg
              className="network-svg"
              viewBox={`0 0 760 ${height}`}
              role="group"
              aria-label="Claim connected to its sources"
              style={{ width: `${zoom * 100}%`, minWidth: 600 }}
            >
              <text x="46" y="28" className="map-column-label">
                CLAIM
              </text>
              <text x="280" y="28" className="map-column-label">
                ASSESSMENT
              </text>
              <text x="465" y="28" className="map-column-label">
                SOURCE
              </text>
              {shown.map((s, i) => {
                const y = 67 + i * 70;
                return (
                  <g
                    key={s.id ?? s.url}
                    className={`map-branch ${selected === i ? "map-selected" : ""}`}
                  >
                    <path
                      d={`M220 ${middle} C310 ${middle}, 270 ${y}, 360 ${y} S410 ${y}, 462 ${y}`}
                      className={`map-edge edge-${s.stance ?? "context"}`}
                    />
                    <rect
                      x="285"
                      y={y - 12}
                      width="100"
                      height="24"
                      rx="12"
                      className="map-stance-bg"
                    />
                    <text
                      x="335"
                      y={y + 4}
                      textAnchor="middle"
                      className="map-stance"
                    >
                      {s.stance === "supporting"
                        ? "Supports"
                        : s.stance === "opposing"
                          ? "Opposes"
                          : s.stance === "irrelevant"
                            ? "Unrelated"
                            : s.stance === "stance_failed"
                              ? "Unassessed"
                              : "Context"}
                    </text>
                    <g
                      role="button"
                      tabIndex={0}
                      aria-label={`Inspect source ${host(s.url)}`}
                      aria-pressed={selected === i}
                      onClick={() => setSelected(i)}
                      onKeyDown={(e) => {
                        if (["Enter", " "].includes(e.key)) {
                          e.preventDefault();
                          setSelected(i);
                        }
                      }}
                      className="map-source"
                    >
                      <rect x="462" y={y - 25} width="257" height="50" rx="8" />
                      <circle
                        cx="481"
                        cy={y}
                        r="4"
                        className={`node-${s.stance ?? "context"}`}
                      />
                      <text x="496" y={y - 3} className="map-source-name">
                        {(s.domain || host(s.url)).slice(0, 29)}
                      </text>
                      <text x="496" y={y + 13} className="map-source-meta">
                        {s.counted
                          ? "Counted evidence"
                          : "Not counted in verdict"}
                      </text>
                    </g>
                  </g>
                );
              })}
              <g className="map-claim-node">
                <rect x="30" y={middle - 62} width="190" height="124" rx="10" />
                <text x="48" y={middle - 37} className="map-claim-label">
                  STATEMENT CHECKED
                </text>
                <foreignObject x="48" y={middle - 24} width="156" height="77">
                  <div className="map-claim-text">{claim}</div>
                </foreignObject>
              </g>
            </svg>
          </div>
          {current && (
            <div className="map-inspector">
              <span className="map-inspector-icon">
                <Icon name="book" />
              </span>
              <div>
                <span className="eyebrow">Selected source</span>
                <h4>{current.title || host(current.url)}</h4>
                <p>
                  {current.accepted && (
                    <Badge tone="good">Approved source</Badge>
                  )}{" "}
                  <Badge tone={current.stance ?? "neutral"}>
                    {current.stance ?? "source"}
                  </Badge>{" "}
                  {current.counted
                    ? "Counted in this check"
                    : current.exclusionReason || "Outside the counted verdict"}
                </p>
              </div>
              <a
                className="button secondary"
                href={safeEvidenceUrl(current.url)}
                target="_blank"
                rel="noreferrer"
              >
                Read source <Icon name="external" size={14} />
              </a>
            </div>
          )}
          {filtered.length > 8 && (
            <div className="map-pagination">
              <span>
                Connections {offset + 1}–{Math.min(offset + 8, filtered.length)}{" "}
                of {filtered.length}
              </span>
              <div className="inline-actions">
                <button
                  className="map-control"
                  disabled={offset === 0}
                  aria-label="Previous source connections"
                  onClick={() => {
                    setOffset((v) => Math.max(0, v - 8));
                    setSelected(0);
                  }}
                >
                  ←
                </button>
                <button
                  className="map-control"
                  disabled={offset + 8 >= filtered.length}
                  aria-label="Next source connections"
                  onClick={() => {
                    setOffset((v) => v + 8);
                    setSelected(0);
                  }}
                >
                  →
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <p className="map-limit muted">
          {sources.length
            ? "No connections match this filter."
            : "No source connections were saved for this claim."}
        </p>
      )}
    </div>
  );
}

export function safeEvidenceUrl(url: string) {
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol)
      ? parsed.href
      : undefined;
  } catch {
    return undefined;
  }
}
