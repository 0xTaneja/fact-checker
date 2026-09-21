"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useWorkspace } from "../components/WorkspaceProvider";
import { AccessGate } from "../components/AccessGate";
import {
  PageHead,
  Icon,
  Badge,
  Notice,
  Loading,
  EmptyState,
} from "../components/ui";
import { dateLabel } from "../lib/workspace";
type Solution = {
  id: string;
  name: string;
  kind: string;
  url: string;
  status: string;
  missing: string[];
  note?: string;
  freshness: {
    status: string;
    fetchedAt: string | null;
    count?: number;
    newestReviewAt?: string;
  } | null;
};
const labels: Record<string, string> = {
  configured: "Configured",
  data_available: "Dataset available",
  keyless_available: "Available without a key",
  implemented: "Available",
  disabled: "Not enabled",
  needs_key: "Key needed",
  needs_instance: "Workspace access needed",
  needs_access: "Licensed data needed",
  ready_to_import: "Ready to import",
  needs_refresh: "Refresh needed",
  manual_reference: "Reference only",
};
const capabilities: Record<string, string> = {
  rulings: "Published fact checks",
  dataset: "Fact-check dataset",
  assessment: "Automated verdict",
  export: "Structured report export",
  manual: "Methodology reference",
  triage: "Claim extraction",
  monitoring: "Monitoring data",
  review: "Editorial review",
  community: "Community comparisons",
  feed: "Published reviews",
  credentials: "Publisher credentials",
  directory: "Publisher directory",
};
export default function ConnectionsPage() {
  const { api, status, refreshStatus } = useWorkspace();
  const [solutions, setSolutions] = useState<Solution[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [filter, setFilter] = useState("all");
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api("/api/integrations"),
        data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSolutions(data.solutions);
      await refreshStatus();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [api, refreshStatus]);
  useEffect(() => {
    if (status?.unlocked) void load();
    else setLoading(false);
  }, [status?.unlocked, load]);
  const available = (s: Solution) =>
    [
      "configured",
      "data_available",
      "keyless_available",
      "implemented",
    ].includes(s.status);
  const visible = solutions.filter(
    (s) =>
      filter === "all" ||
      (filter === "available"
        ? available(s)
        : filter === "verdicts"
          ? ["assessment", "rulings", "community"].includes(s.kind)
          : ["dataset", "feed", "credentials", "directory"].includes(s.kind)),
  );
  return (
    <>
      <PageHead
        eyebrow="Your evidence network"
        title="Connections"
        description="See which checkers and datasets are available, what each contributes, and where access is still needed."
        action={
          <button
            className="secondary"
            onClick={load}
            disabled={loading || !status?.unlocked}
          >
            <Icon name="rewind" size={14} /> Refresh status
          </button>
        }
      />
      <AccessGate />
      {status?.unlocked && (
        <section className="source-policy-note" aria-label="Approved sources">
          <strong>
            {status.sourceApproval
              ? `${status.sourceApproval.domainCount} approved source domains`
              : "Approved-source list unavailable"}
          </strong>
          {status.sourceApproval ? (
            <p>
              {status.sourceApproval.geoDomainCount} Geo-tagged domains +{" "}
              {status.sourceApproval.newsDomainCount} news-worker domains, with
              duplicates removed. Geo refreshed{" "}
              {status.sourceApproval.geoFetchedAt?.slice(0, 10) ||
                "date unavailable"}
              ; news-worker imported{" "}
              {status.sourceApproval.newsImportedAt?.slice(0, 10) ||
                "date unavailable"}
              .
            </p>
          ) : (
            <p>
              Refresh the approved-source data before starting a new claim
              check.
            </p>
          )}
        </section>
      )}
      <div className="connection-summary">
        <div>
          <strong>{solutions.length || "—"}</strong>
          <span>Integrated solutions</span>
        </div>
        <div>
          <strong>{solutions.filter(available).length}</strong>
          <span>Configured or data available</span>
        </div>
        <div>
          <strong>{solutions.filter((s) => s.freshness).length}</strong>
          <span>Downloaded datasets</span>
        </div>
      </div>
      <section className="panel panel-body">
        <div className="two-col">
          <div>
            <h3 className="small">Research & background work</h3>
            <p className="small muted">
              Research model{" "}
              <Badge tone={status?.research ? "good" : "neutral"}>
                {status?.research ? "Configured" : "Key needed"}
              </Badge>{" "}
              · Web search{" "}
              <Badge tone={status?.search ? "good" : "neutral"}>
                {status?.search ? "Configured" : "Key needed"}
              </Badge>
            </p>
            <p className="small muted">
              Firecrawl page extraction{" "}
              <Badge tone={status?.extraction ? "good" : "neutral"}>
                {status?.extraction ? "Configured" : "Key needed"}
              </Badge>
            </p>
            <p className="small muted">
              Hatchet{" "}
              <Badge tone={status?.hatchet ? "good" : "neutral"}>
                {status?.hatchet ? "Token configured" : "Not connected"}
              </Badge>
            </p>
            <p className="form-help">
              Background runs need the worker running this version.{" "}
              <Link href="/activity?tab=background">
                Check worker readiness
              </Link>
              .
            </p>
          </div>
          <div>
            <h3 className="small">Geo proposals</h3>
            <p className="small muted">
              <Badge tone={status?.proposals ? "good" : "neutral"}>
                {status?.proposals
                  ? "Author space configured"
                  : "Drafts and exports available"}
              </Badge>
            </p>
            <p className="form-help">
              Proposals target a DAO space on Geo testnet and are submitted from
              your connected wallet after review.
            </p>
            {!status?.proposals && (
              <p className="form-help">
                Set <code>REWIND_AUTHOR_SPACE_ID</code> on the server to enable
                proposal preparation.
              </p>
            )}
          </div>
        </div>
        <div className="divider" style={{ margin: "18px 0" }} />
        <p className="small muted" style={{ marginBottom: 0 }}>
          Comparison mode:{" "}
          <strong>
            {status?.providerMode === "evidence" ? "Evidence" : "Shadow"}
          </strong>
          .{" "}
          {status?.providerMode === "evidence"
            ? "Provider citations go through the same reading, quote verification, and source checks before they can count."
            : "Provider assessments are displayed alongside our verdict. Their conclusions do not change it."}{" "}
          Status means configuration is present; a successful live call is
          reported during a check.
        </p>
      </section>
      <div className="filter-row">
        {[
          ["all", "All connections"],
          ["available", "Available"],
          ["verdicts", "Verdicts & comparisons"],
          ["data", "Data & directories"],
        ].map(([id, label]) => (
          <button
            className="filter-chip"
            key={id}
            aria-pressed={filter === id}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {error && <Notice error>{error}</Notice>}
      {loading ? (
        <Loading text="Reading integration status…" />
      ) : !visible.length ? (
        <section className="panel">
          <EmptyState
            icon="plug"
            title={
              status?.unlocked
                ? "No connections in this view"
                : "Unlock to view connection status"
            }
          >
            Connection details are available inside the shared workspace.
          </EmptyState>
        </section>
      ) : (
        <div className="connection-grid">
          {visible.map((s) => (
            <article className="panel connection-card" key={s.id}>
              <div className="connection-card-top">
                <span className="integration-initial">
                  {s.name.slice(0, 1)}
                </span>
                <div>
                  <h3>{s.name}</h3>
                  <p>{capabilities[s.kind] ?? s.kind}</p>
                </div>
              </div>
              <Badge tone={s.status}>{labels[s.status] ?? s.status}</Badge>
              {s.freshness && (
                <p>
                  Retrieved {dateLabel(s.freshness.fetchedAt)} ·{" "}
                  {s.freshness.status}
                  {s.freshness.count != null
                    ? ` · ${s.freshness.count.toLocaleString()} records`
                    : ""}
                  {s.freshness.newestReviewAt
                    ? ` · newest review ${dateLabel(s.freshness.newestReviewAt)}`
                    : ""}
                </p>
              )}
              {s.note && <p>{s.note}</p>}
              {s.missing.length > 0 &&
                !available(s) &&
                s.status !== "disabled" && (
                  <p>
                    Setup: <code>{s.missing.join(" / ")}</code>
                  </p>
                )}
              {["credentials", "directory"].includes(s.kind) && (
                <p>
                  Describes the publisher; does not issue a verdict on your
                  claim.
                </p>
              )}
              <a href={s.url} target="_blank" rel="noreferrer">
                Provider details <Icon name="arrow" size={12} />
              </a>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
