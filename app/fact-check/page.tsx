"use client";
import { useEffect, useRef, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import type { GeoClaim } from "../../geo-claims.mjs";
import { useWorkspace } from "../components/WorkspaceProvider";
import { RecordPicker } from "../components/RecordPicker";
import { AccessGate } from "../components/AccessGate";
import { Progress } from "../components/Progress";
import { ClaimReport } from "../components/ClaimReport";
import {
  PageHead,
  ActionLink,
  Icon,
  Badge,
  Notice,
  Loading,
} from "../components/ui";
import { isClaimReport, dateLabel } from "../lib/workspace";

export default function FactCheckPage() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { api, run, runs, active, status, hydrated } = useWorkspace(),
    params = useSearchParams(),
    router = useRouter();
  const [mode, setMode] = useState<"write" | "geo">("write"),
    [text, setText] = useState(""),
    [date, setDate] = useState("");
  const [selected, setSelected] = useState<GeoClaim | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const geo = params.get("geo"),
    reportId = params.get("report"),
    fresh = params.has("new");
  const result = runs.find(
    (r) =>
      r.id ===
      (reportId ??
        (!fresh && !geo && active?.from === "fact-check"
          ? active.resultId
          : undefined)),
  );
  useEffect(() => {
    if (!fresh) return;
    setMode("write");
    setText("");
    setDate("");
    setSelected(null);
    setError("");
  }, [fresh]);
  useEffect(() => {
    if (!geo) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setMode("geo");
    api(`/api/claims/${encodeURIComponent(geo)}`, { signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok || !data.claim)
          throw new Error(data.error ?? "Select a Geo claim.");
        if (!controller.signal.aborted) setSelected(data.claim);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [geo, api]);
  const running = active?.state === "running";
  const showIntake = !reportId && !result;
  async function check() {
    setError("");
    const id = await run(
      "claim",
      selected?.claim ?? text,
      selected ? { geoId: selected.id } : { claim: text, date },
      "fact-check",
      selected?.id,
    );
    if (id && mounted.current)
      router.replace(`/fact-check?report=${encodeURIComponent(id)}`, {
        scroll: false,
      });
  }
  return (
    <>
      {showIntake && (
        <>
          <PageHead
            eyebrow="01 / Intake · Fact Checker"
            title="What needs checking?"
            description="Start with a statement. Follow it back to the evidence."
            action={<ActionLink href="/claims">Browse claims</ActionLink>}
          />
          <AccessGate />
          <div className="aside-grid claim-intake-layout">
            <div>
              <section className="panel composer">
                <div className="composer-mode">
                  <button
                    className={`tab-button ${mode === "write" ? "tab-active" : ""}`}
                    onClick={() => {
                      setMode("write");
                      setSelected(null);
                    }}
                    disabled={running}
                  >
                    <Icon name="edit" size={14} /> Write a claim
                  </button>
                  <button
                    className={`tab-button ${mode === "geo" ? "tab-active" : ""}`}
                    onClick={() => setMode("geo")}
                    disabled={running}
                  >
                    <Icon name="book" size={14} /> Choose from Geo
                  </button>
                </div>
                {loading ? (
                  <Loading text="Loading the current claim…" />
                ) : selected ? (
                  <div className="selected-record">
                    <Icon name="quote" size={22} />
                    <div>
                      <Badge>Existing Geo claim</Badge>
                      <strong>{selected.claim}</strong>
                      <small>
                        {selected.story ?? "Standalone claim"} ·{" "}
                        {dateLabel(selected.story_date)}
                      </small>
                    </div>
                    <button
                      className="icon-button"
                      aria-label="Choose a different claim"
                      onClick={() => setSelected(null)}
                      disabled={running}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                ) : mode === "geo" ? (
                  <div className="panel-body">
                    <RecordPicker
                      kind="claim"
                      disabled={running}
                      onPick={(r) => setSelected(r as GeoClaim)}
                    />
                  </div>
                ) : (
                  <>
                    <label className="sr-only" htmlFor="claim-text">
                      Claim to check
                    </label>
                    <textarea
                      id="claim-text"
                      className="field claim-input"
                      placeholder="Paste a claim. Start with what you want to know…"
                      value={text}
                      maxLength={8000}
                      onChange={(e) => setText(e.target.value)}
                      disabled={running}
                    />
                  </>
                )}
                <div className="composer-toolbar">
                  {selected ? (
                    <span className="small muted">
                      Geo context and original sources travel with this claim.
                    </span>
                  ) : (
                    <label htmlFor="claim-date">
                      Reference date{" "}
                      <input
                        id="claim-date"
                        className="field"
                        type="date"
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                        disabled={running}
                      />
                    </label>
                  )}
                  <button
                    className="primary"
                    onClick={check}
                    disabled={
                      running ||
                      loading ||
                      !status?.unlocked ||
                      (!selected && text.trim().length < 15)
                    }
                  >
                    <Icon name="check" size={15} />
                    {running ? "Check in progress" : "Check claim"}
                    <Icon name="arrow" size={14} />
                  </button>
                </div>
              </section>
              {error && <Notice error>{error}</Notice>}
            </div>
            <aside className="panel explainer intake-guide">
              <h3>A statement we can investigate</h3>
              <p>
                Name who or what the claim is about. Include an event or date
                when it matters.
              </p>
              <div className="divider" />
              <h3>Four perspectives, one place</h3>
              <p>
                Our evidence verdict, published reviews found through Google,
                and two independent checker comparisons.
              </p>
              <p>
                Missing results and unavailable services are labelled clearly.
              </p>
              <Badge>Supporting · Opposing · Context</Badge>
            </aside>
          </div>
        </>
      )}
      <Progress from="fact-check" />
      {reportId && !hydrated ? (
        <Loading />
      ) : reportId && !result ? (
        <Notice>
          This report is not saved in this browser. Open the browser where you
          ran the check, or start a new check.
        </Notice>
      ) : null}
      {result && isClaimReport(result.report) && (
        <ClaimReport
          key={result.id}
          run={{ ...result, report: result.report }}
        />
      )}
      {!result && !running && (
        <div className="two-col">
          <section className="panel explainer">
            <span className="workflow-icon">
              <Icon name="book" />
            </span>
            <h3>Show the work behind the verdict</h3>
            <p>
              Read exact quotes, inspect source credibility, and see which
              evidence counted. Duplicate reports and unrelated passages stay
              outside the verdict.
            </p>
          </section>
          <section className="panel explainer">
            <span className="workflow-icon">
              <Icon name="edit" />
            </span>
            <h3>Move from findings to improvements</h3>
            <p>
              Checking an existing Geo claim lets you add evidence and prepare a
              correction in the review queue.
            </p>
          </section>
        </div>
      )}
    </>
  );
}
