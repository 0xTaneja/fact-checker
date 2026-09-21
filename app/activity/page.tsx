"use client";
import { useEffect, useState, useCallback } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useWorkspace } from "../components/WorkspaceProvider";
import {
  PageHead,
  ActionLink,
  EmptyState,
  Notice,
  Icon,
  Loading,
  Badge,
} from "../components/ui";
import { RunRow } from "../components/RunRow";
import { AccessGate } from "../components/AccessGate";
import { dateLabel, downloadJson, type Job } from "../lib/workspace";

export default function ActivityPage() {
  const { runs, hydrated, api, saveRun, status } = useWorkspace(),
    params = useSearchParams(),
    router = useRouter();
  const [tab, setTab] = useState(
      params.get("tab") === "background" ? "background" : "saved",
    ),
    [query, setQuery] = useState(""),
    [kind, setKind] = useState("all");
  const [jobs, setJobs] = useState<Job[]>([]),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [connected, setConnected] = useState<boolean | null>(null),
    [note, setNote] = useState("");
  const [offset, setOffset] = useState(0),
    [more, setMore] = useState(false),
    [busy, setBusy] = useState("");
  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError("");
      try {
        const res = await api(`/api/jobs?offset=${offset}`, { signal }),
          data = await res.json();
        if (!res.ok) throw new Error(data.error);
        if (!signal?.aborted) {
          setJobs(data.jobs);
          setConnected(data.connected);
          setNote(data.note ?? "");
          setMore(data.more);
        }
      } catch (e) {
        if (!signal?.aborted) setError((e as Error).message);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [api, offset],
  );
  useEffect(() => {
    if (tab !== "background" || !status?.unlocked) return;
    const controller = new AbortController();
    void load(controller.signal);
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") void load(controller.signal);
    }, 15000);
    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [tab, status?.unlocked, load]);
  async function open(job: Job) {
    setBusy(job.id);
    setError("");
    try {
      const res = await api(`/api/jobs?id=${encodeURIComponent(job.id)}`),
        data: Job & { error?: string } = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not open this run.");
      if (!data.report)
        throw new Error(
          data.status === "COMPLETED"
            ? "Hatchet has no readable report payload for this run. Check the token’s payload permissions."
            : `This run is ${data.status.toLowerCase()}. Refresh to check its progress.`,
        );
      await saveRun({
        id: data.id,
        kind: data.kind,
        geoId: data.geoId,
        title: data.title,
        report: data.report,
        createdAt: data.createdAt,
      });
      router.push(
        `/${data.kind === "claim" ? "fact-check" : "rewind"}?report=${encodeURIComponent(data.id)}`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function cancel(job: Job) {
    setBusy(job.id);
    setError("");
    try {
      const res = await api("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", id: job.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setNote(
        "Cancellation requested. Hatchet will update the run status; in-flight source requests may finish first.",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  const filtered = runs.filter(
    (r) =>
      (kind === "all" || r.kind === kind) &&
      r.title.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <>
      <PageHead
        eyebrow="Your research record"
        title="Activity"
        description="Reopen completed work and follow background rewinds. Local reports and drafts are saved in this browser."
        action={<ActionLink href="/rewind">Start a rewind</ActionLink>}
      />
      <AccessGate />
      <div className="pill-tabs">
        <button
          className={`tab-button ${tab === "saved" ? "tab-active" : ""}`}
          onClick={() => setTab("saved")}
        >
          Saved reports <Badge>{runs.length}</Badge>
        </button>
        <button
          className={`tab-button ${tab === "background" ? "tab-active" : ""}`}
          onClick={() => setTab("background")}
        >
          Background runs
        </button>
      </div>
      {tab === "saved" ? (
        <>
          <div className="search-bar">
            <div className="search-field">
              <Icon name="search" size={17} />
              <input
                className="field"
                aria-label="Search saved activity"
                type="search"
                placeholder="Search your saved reports…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              className="field"
              aria-label="Activity type"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              <option value="all">All work</option>
              <option value="claim">Claims</option>
              <option value="person">People</option>
              <option value="project">Projects</option>
            </select>
            <button
              className="secondary"
              disabled={!runs.length}
              onClick={() =>
                downloadJson(
                  { version: 1, exportedAt: new Date().toISOString(), runs },
                  "geo-verification-activity.json",
                )
              }
            >
              <Icon name="download" size={15} /> Export all
            </button>
          </div>
          <section className="panel">
            {!hydrated ? (
              <Loading />
            ) : filtered.length ? (
              filtered.map((r) => <RunRow key={r.id} run={r} />)
            ) : (
              <EmptyState
                icon="activity"
                title={
                  runs.length ? "No matching reports" : "No completed work yet"
                }
                action={
                  <ActionLink href="/fact-check" primary>
                    Check your first claim
                  </ActionLink>
                }
              >
                {runs.length
                  ? "Try another search or activity type."
                  : "Completed fact checks and rewinds will be saved here, with their evidence and context."}
              </EmptyState>
            )}
          </section>
        </>
      ) : (
        <>
          <div className="activity-toolbar">
            <p className="small muted">
              Hatchet runs from the last 30 days · refreshes every 15 seconds
            </p>
            <button
              className="secondary"
              onClick={() => load()}
              disabled={loading || !status?.unlocked}
            >
              <Icon name="rewind" size={14} />
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>
          {error && <Notice error>{error}</Notice>}
          {note && <Notice>{note}</Notice>}
          {params.get("job") && (
            <Notice>
              Run submitted to Hatchet. It will appear as the activity index
              updates; it can continue after you close this tab.
            </Notice>
          )}
          {loading && connected === null ? (
            <Loading text="Connecting to Hatchet…" />
          ) : connected === false ? (
            <section className="panel">
              <EmptyState
                icon="plug"
                title="Connect Hatchet to run in the background"
                action={
                  <ActionLink href="/connections">View connections</ActionLink>
                }
              >
                You can run Rewind in this tab now. Connecting a worker adds
                durable background execution and run tracking.
              </EmptyState>
            </section>
          ) : (
            <div className="job-list">
              {jobs.map((job) => (
                <article className="panel job-card" key={job.id}>
                  <span className="row-icon">
                    <Icon name="rewind" size={16} />
                  </span>
                  <div className="row-text">
                    <h3>{job.title}</h3>
                    <p>
                      {job.kind} · {dateLabel(job.createdAt)}
                    </p>
                    {job.error && <p>{job.error}</p>}
                  </div>
                  <Badge tone={job.status.toLowerCase()}>
                    {job.status.toLowerCase()}
                  </Badge>
                  {job.status === "COMPLETED" && (
                    <button
                      className="secondary"
                      onClick={() => open(job)}
                      disabled={busy === job.id}
                    >
                      Open report <Icon name="arrow" size={13} />
                    </button>
                  )}
                  {["RUNNING", "QUEUED"].includes(job.status) && (
                    <button
                      className="tertiary"
                      disabled={busy === job.id}
                      onClick={() => cancel(job)}
                    >
                      Cancel run
                    </button>
                  )}
                </article>
              ))}
              {!jobs.length && !error && connected && (
                <section className="panel">
                  <EmptyState
                    icon="rewind"
                    title="No background runs on this page"
                  >
                    Choose a Geo record in Rewind and select “Run in background”
                    to start.
                  </EmptyState>
                </section>
              )}
            </div>
          )}
          {(more || offset > 0) && (
            <div className="pager">
              <button
                className="secondary"
                disabled={offset === 0 || loading}
                onClick={() => setOffset((n) => n - 30)}
              >
                Previous
              </button>
              <span>Page {offset / 30 + 1}</span>
              <button
                className="secondary"
                disabled={!more || loading}
                onClick={() => setOffset((n) => n + 30)}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
