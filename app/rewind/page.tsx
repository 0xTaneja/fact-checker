"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import type { GeoClaim, GeoEntityHit } from "../../geo-claims.mjs";
import type { RewindReport, RewindFact } from "../../rewind.mjs";
import { useWorkspace } from "../components/WorkspaceProvider";
import { useReviewDraft } from "../components/useReviewDraft";
import { RecordPicker } from "../components/RecordPicker";
import { RewindFactCard } from "../components/EvidenceDetails";
import { ClaimReport } from "../components/ClaimReport";
import { AccessGate } from "../components/AccessGate";
import { Progress } from "../components/Progress";
import { SharedHistory } from "../components/SharedHistory";
import {
  PageHead,
  Icon,
  Badge,
  Notice,
  Loading,
  ActionLink,
  EmptyState,
} from "../components/ui";
import {
  dateLabel,
  downloadJson,
  isClaimReport,
  type RunKind,
  type SavedRun,
} from "../lib/workspace";

function RewindResult({ run }: { run: SavedRun & { report: RewindReport } }) {
  const { report } = run,
    [filter, setFilter] = useState("all"),
    review = useReviewDraft();
  const facts = report.facts.filter(
    (f) =>
      filter === "all" ||
      (filter === "changes"
        ? ["outdated", "wrong"].includes(f.verdict)
        : f.verdict === filter),
  );
  async function correct(fact: RewindFact) {
    if (!run.geoId || !fact.proposed_fix) return;
    await review.create(
      run.geoId,
      fact.sources
        .filter(
          (s) => s.quote && ["supersedes", "contradicts"].includes(s.stance),
        )
        .map((s) => ({
          url: s.url,
          title: s.title ?? "",
          quote: s.quote!,
          date: s.date?.slice(0, 10) ?? "",
          stance: "opposing",
          provenance: "report",
        })),
      run.id,
      { stored: fact.stored, proposed: fact.proposed_fix },
    );
  }
  return (
    <section aria-label="Rewind report">
      <div className="report-toolbar">
        <Link href="/rewind" className="button secondary back-button">
          ← New rewind
        </Link>
        <span className="eyebrow">{run.kind} · Research record</span>
      </div>
      <div className="report-header">
        <div className="eyebrow">{run.kind} rewind</div>
        <h2>{report.entity.name}</h2>
        <div className="report-meta">
          <Badge>
            {report.facts.length} {report.facts.length === 1 ? "fact" : "facts"}{" "}
            reviewed
          </Badge>
          <span>Checked {dateLabel(report.checked_at)}</span>
          <span>
            {report.quote_integrity?.shown ?? 0} verified source{" "}
            {report.quote_integrity?.shown === 1 ? "passage" : "passages"}
          </span>
        </div>
      </div>
      <div className="inline-actions">
        <button
          className="secondary"
          onClick={() => downloadJson(report, `rewind-${run.id}.json`)}
        >
          <Icon name="download" size={15} /> Export rewind
        </button>
        {run.geoId && report.entity.spaceIds?.[0] && (
          <a
            className="button secondary"
            href={`https://www.geobrowser.io/space/${report.entity.spaceIds[0]}/${run.geoId}`}
            target="_blank"
            rel="noreferrer"
          >
            Open Geo record <Icon name="arrow" size={14} />
          </a>
        )}
      </div>
      <div className="rewind-counts">
        {(
          [
            "accurate",
            "outdated",
            "wrong",
            "unverifiable",
            "unchecked",
          ] as const
        ).map((key) => (
          <div className="rewind-count" key={key}>
            <Badge tone={key}>
              {key === "unverifiable"
                ? "Not established"
                : key === "unchecked"
                  ? "Could not check"
                  : key}
            </Badge>
            <strong>{report.tally[key] ?? 0}</strong>
          </div>
        ))}
      </div>
      {report.note && <Notice>{report.note}</Notice>}
      {review.error && <Notice error>{review.error}</Notice>}
      <div className="filter-row" aria-label="Rewind filters">
        {[
          ["all", "All facts"],
          ["changes", "Needs an update"],
          ["accurate", "Still accurate"],
          ["unverifiable", "Not established"],
          ["unchecked", "Could not check"],
        ].map(([key, label]) => (
          <button
            className="filter-chip"
            key={key}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {facts.map((fact, i) => (
        <article className="rw-fact-wrap" key={`${fact.property}-${i}`}>
          <RewindFactCard fact={fact} />
          {fact.proposed_fix && (
            <div className="inline-actions">
              {run.geoId &&
              fact.property.startsWith("description") &&
              ["outdated", "wrong"].includes(fact.verdict) &&
              fact.sources.some(
                (s) =>
                  s.quote && ["supersedes", "contradicts"].includes(s.stance),
              ) ? (
                <button
                  className="secondary"
                  disabled={review.busy}
                  onClick={() => correct(fact)}
                >
                  <Icon name="edit" size={14} /> Review correction
                </button>
              ) : (
                <p className="source-review-note">
                  {!run.geoId
                    ? "This is pasted text. Export the suggested correction for your review."
                    : "This finding concerns a relationship. Review the linked Geo record before changing its target."}
                </p>
              )}
            </div>
          )}
        </article>
      ))}
      {!facts.length && (
        <div className="panel">
          <EmptyState icon="rewind" title="No facts in this view">
            Choose another filter to review the rest of the findings.
          </EmptyState>
        </div>
      )}
      {run.geoId && <SharedHistory entityId={run.geoId} />}
    </section>
  );
}
export default function RewindPage() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { api, status, active, run, runs, hydrated } = useWorkspace(),
    params = useSearchParams(),
    router = useRouter();
  const initialKind = params.get("kind");
  const [kind, setKind] = useState<RunKind>(
    initialKind === "claim" || initialKind === "project"
      ? initialKind
      : "person",
  );
  const [mode, setMode] = useState<"geo" | "paste">("geo"),
    [selected, setSelected] = useState<GeoClaim | GeoEntityHit | null>(null),
    [text, setText] = useState("");
  const [background, setBackground] = useState(false),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const geo = params.get("geo"),
    reportId = params.get("report");
  const result = runs.find(
    (r) =>
      r.id ===
      (reportId ?? (active?.from === "rewind" ? active.resultId : undefined)),
  );
  const running = active?.state === "running";
  useEffect(() => {
    if (!geo) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    api(`/api/claims/${encodeURIComponent(geo)}`, { signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        if (!controller.signal.aborted) {
          setSelected(data.claim ?? data.entity);
          setKind(
            data.claim
              ? "claim"
              : data.entity.typeIds.includes("7ed45f2bc48b419e8e4664d5ff680b0d")
                ? "person"
                : "project",
          );
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [geo, api]);
  const title = selected
    ? "claim" in selected
      ? selected.claim
      : selected.name
    : text;
  async function start() {
    setBusy(true);
    setError("");
    const body = { kind, ...(selected ? { entityId: selected.id } : { text }) };
    try {
      if (background) {
        const res = await api("/api/jobs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, action: "start", title }),
          }),
          data = await res.json();
        if (!res.ok)
          throw new Error(data.error ?? "Could not start background run.");
        router.push(
          `/activity?tab=background&job=${encodeURIComponent(data.id)}`,
        );
      } else {
        const id = await run(kind, title, body, "rewind", selected?.id);
        if (id && mounted.current)
          router.replace(`/rewind?report=${encodeURIComponent(id)}`, {
            scroll: false,
          });
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {!reportId && (
        <>
          <PageHead
            eyebrow="Keep knowledge current"
            title="Rewind"
            description="Revisit a person, project, or claim. Find what is still accurate, what has changed, and where the evidence is missing."
            action={
              <ActionLink href="/activity?tab=background">
                Background activity
              </ActionLink>
            }
          />
          <AccessGate />
          <div className="kind-grid">
            {(
              [
                {
                  id: "person",
                  label: "A person",
                  note: "Roles, affiliations & biography",
                  icon: "person",
                },
                {
                  id: "project",
                  label: "A project",
                  note: "Status, team & milestones",
                  icon: "project",
                },
                {
                  id: "claim",
                  label: "A claim",
                  note: "Evidence, dates & context",
                  icon: "quote",
                },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                className="kind-card"
                aria-pressed={kind === item.id}
                disabled={running || busy}
                onClick={() => {
                  setKind(item.id);
                  setSelected(null);
                  setText("");
                  setError("");
                }}
              >
                <Icon name={item.icon} size={23} />
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.note}</small>
                </span>
              </button>
            ))}
          </div>
          <div className="aside-grid">
            <div>
              <section className="panel composer">
                <div className="composer-mode">
                  <button
                    className={`tab-button ${mode === "geo" ? "tab-active" : ""}`}
                    disabled={running || busy}
                    onClick={() => setMode("geo")}
                  >
                    <Icon name="book" size={14} /> Choose from Geo
                  </button>
                  <button
                    className={`tab-button ${mode === "paste" ? "tab-active" : ""}`}
                    disabled={running || busy}
                    onClick={() => {
                      setMode("paste");
                      setSelected(null);
                      setBackground(false);
                    }}
                  >
                    <Icon name="edit" size={14} /> Paste text
                  </button>
                </div>
                {loading ? (
                  <Loading text="Loading the current record…" />
                ) : selected ? (
                  <div className="selected-record">
                    <Icon name={kind === "claim" ? "quote" : kind} size={22} />
                    <div>
                      <Badge>Geo {kind}</Badge>
                      <strong>{title}</strong>
                      <small>
                        {"description" in selected
                          ? selected.description?.slice(0, 240)
                          : selected.story}
                      </small>
                    </div>
                    <button
                      className="icon-button"
                      aria-label="Choose a different record"
                      disabled={running || busy}
                      onClick={() => setSelected(null)}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                ) : mode === "geo" ? (
                  <div className="panel-body">
                    <RecordPicker
                      key={kind}
                      kind={kind}
                      onPick={setSelected}
                      disabled={running || busy}
                    />
                  </div>
                ) : (
                  <>
                    <label className="sr-only" htmlFor="rewind-text">
                      Text to rewind
                    </label>
                    <textarea
                      id="rewind-text"
                      className="field claim-input"
                      value={text}
                      maxLength={8000}
                      disabled={running || busy}
                      onChange={(e) => setText(e.target.value)}
                      placeholder={
                        kind === "claim"
                          ? "Paste the factual claim you want to revisit…"
                          : `Paste a ${kind === "person" ? "biography" : "project description"} with the name and the facts you want to revisit…`
                      }
                    />
                  </>
                )}
                <div className="composer-toolbar">
                  <label htmlFor="background-run">
                    <input
                      id="background-run"
                      type="checkbox"
                      checked={background}
                      disabled={
                        !status?.hatchet || !selected || running || busy
                      }
                      onChange={(e) => setBackground(e.target.checked)}
                    />{" "}
                    Run in background
                  </label>
                  <button
                    className="primary"
                    disabled={
                      busy ||
                      running ||
                      loading ||
                      !status?.unlocked ||
                      (!selected &&
                        text.trim().length < (kind === "claim" ? 15 : 40))
                    }
                    onClick={start}
                  >
                    <Icon name="rewind" size={15} />
                    {busy ? "Starting…" : "Start rewind"}
                    <Icon name="arrow" size={14} />
                  </button>
                </div>
              </section>
              {error && <Notice error>{error}</Notice>}
            </div>
            <aside className="panel explainer">
              <h3>
                {kind === "claim"
                  ? "A claim, in today’s context"
                  : "What still holds up?"}
              </h3>
              <p>
                {kind === "claim"
                  ? "Existing claims keep their original sources and reference date. The Fact Checker evaluates their evidence, then you can improve the wording and add sources."
                  : "Rewind breaks the record into checkable facts and searches the web for confirmation and newer developments."}
              </p>
              <div className="divider" />
              <h3>Research now. Review next.</h3>
              <p>
                Findings include evidence and proposed corrections. You review
                the changes before preparing a Geo proposal.
              </p>
              <Link href="/connections" className="small">
                {status?.hatchet
                  ? "Hatchet connection settings"
                  : "Connect Hatchet for background runs"}{" "}
                <Icon name="arrow" size={12} />
              </Link>
            </aside>
          </div>
        </>
      )}
      <Progress from="rewind" />
      {reportId && !hydrated ? (
        <Loading />
      ) : reportId && !result ? (
        <Notice>
          This rewind is not saved in this browser. Check Activity for completed
          background runs.
        </Notice>
      ) : null}
      {result &&
        (isClaimReport(result.report) ? (
          <ClaimReport
            key={result.id}
            run={{ ...result, report: result.report }}
          />
        ) : (
          <RewindResult
            key={result.id}
            run={{ ...result, report: result.report }}
          />
        ))}
    </>
  );
}
