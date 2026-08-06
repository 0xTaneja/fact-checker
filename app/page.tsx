"use client";

import { useEffect, useRef, useState } from "react";
import type { ProgressEvent, Report, SourceStance, Verdict } from "../pipeline.mjs";
import styles from "./page.module.css";

interface BenchmarkClaim {
  id: string;
  claim: string;
  expected: string | null;
  kind: string | null;
}

const PASSWORD_KEY = "geo-fact-checker-password";

const VERDICT_CLASS: Record<Verdict, string> = {
  supported: styles.supported,
  refuted: styles.refuted,
  mixed: styles.mixed,
  unverifiable: styles.unverifiable,
};

const VERDICT_MEANING: Record<Verdict, string> = {
  supported: "Independent sources confirm it",
  refuted: "Independent sources contradict it",
  mixed: "Credible sources genuinely conflict",
  unverifiable: "No independent evidence either way — not the same as false",
};

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

export default function Page() {
  const [claim, setClaim] = useState("");
  const [date, setDate] = useState("");
  const [benchmarkId, setBenchmarkId] = useState("");
  const [benchmark, setBenchmark] = useState<BenchmarkClaim[]>([]);

  const [authRequired, setAuthRequired] = useState(false);
  const [password, setPassword] = useState("");

  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<ProgressEvent[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    setPassword(localStorage.getItem(PASSWORD_KEY) ?? "");
    fetch("/api/check")
      .then((r) => r.json())
      .then((d) => {
        setAuthRequired(Boolean(d.authRequired));
        setBenchmark(d.benchmarkClaims ?? []);
      })
      .catch(() => { /* the form still works; the picker just stays empty */ });
  }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  function pickBenchmark(id: string) {
    setBenchmarkId(id);
    const found = benchmark.find((c) => c.id === id);
    if (found) setClaim(found.claim);
  }

  async function run() {
    if (running) return;
    setRunning(true);
    setError(null);
    setReport(null);
    setLog([]);

    if (authRequired && password) localStorage.setItem(PASSWORD_KEY, password);

    try {
      const res = await fetch("/api/check", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(password ? { "x-access-password": password } : {}),
        },
        body: JSON.stringify({
          // A picked benchmark claim keeps its id so the run carries the
          // expected verdict; edit the text and it becomes an ad-hoc claim.
          ...(benchmarkId && benchmark.find((c) => c.id === benchmarkId)?.claim === claim
            ? { id: benchmarkId }
            : { claim, date }),
        }),
      });

      if (!res.ok || !res.body) {
        const detail = await res.json().catch(() => ({ error: `Request failed (${res.status}).` }));
        throw new Error(detail.error ?? `Request failed (${res.status}).`);
      }

      // Server-sent events, read by hand because EventSource cannot POST.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const event = frame.match(/^event: (.+)$/m)?.[1];
          const raw = frame.match(/^data: (.*)$/m)?.[1];
          if (!event || !raw) continue;
          const data = JSON.parse(raw);
          if (event === "progress") setLog((prev) => [...prev, data as ProgressEvent]);
          else if (event === "report") setReport(data as Report);
          else if (event === "failed") setError(data.error ?? "The check failed.");
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  const canRun = claim.trim().length >= 15 && (!authRequired || password.length > 0);

  return (
    <main className={styles.shell}>
      <h1 className={styles.title}>Geo claim fact-checker</h1>
      <p className={styles.tagline}>
        Searches the web independently of where the claim came from — news, official documents,
        blogs, forums, and X — then judges every source it finds and gives two verdicts: one from
        the evidence, one from the research engine. When they disagree, it says so rather than
        picking a side.
      </p>

      <hr className={styles.rule} />

      <div className={styles.panel}>
        <label className={styles.label} htmlFor="claim">
          Claim to check
        </label>
        <textarea
          id="claim"
          className={styles.textarea}
          value={claim}
          onChange={(e) => { setClaim(e.target.value); setBenchmarkId(""); }}
          placeholder="Visa is purchasing BioCatch for $2.4 billion."
          disabled={running}
        />

        <div className={styles.row}>
          <div className={styles.rowItem}>
            <label className={styles.label} htmlFor="date">
              Story date (optional)
            </label>
            <input
              id="date"
              type="date"
              className={styles.input}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              disabled={running || Boolean(benchmarkId)}
            />
          </div>

          <div className={styles.rowItem}>
            <label className={styles.label} htmlFor="benchmark">
              Or load a benchmark claim
            </label>
            <select
              id="benchmark"
              className={styles.select}
              value={benchmarkId}
              onChange={(e) => pickBenchmark(e.target.value)}
              disabled={running || benchmark.length === 0}
            >
              <option value="">—</option>
              {benchmark.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id}
                  {c.expected ? ` · expect ${c.expected}` : ""} — {c.claim.slice(0, 60)}
                </option>
              ))}
            </select>
          </div>

          {authRequired && (
            <div className={styles.rowItem}>
              <label className={styles.label} htmlFor="password">
                Access password
              </label>
              <input
                id="password"
                type="password"
                className={styles.input}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={running}
              />
            </div>
          )}

          <button className={styles.button} onClick={run} disabled={running || !canRun}>
            {running ? "Checking…" : "Check claim"}
          </button>
        </div>

        <p className={styles.hint}>
          Works best on one self-contained fact per claim, with names spelled out. A check takes
          two to three minutes and costs roughly $0.05–0.08 in API credits.
        </p>

        {error && <div className={styles.error}>{error}</div>}
      </div>

      {(running || log.length > 0) && (
        <div className={styles.progress}>
          <div className={styles.progressHead}>
            {running && <span className={styles.spinner} />}
            {running ? "Working…" : "Run log"}
          </div>
          <pre className={styles.log} ref={logRef}>
            {log.map((e, i) => (
              <div key={i}>
                <span className={styles.logPhase}>{e.phase.padEnd(9)}</span>
                {e.message}
              </div>
            ))}
          </pre>
        </div>
      )}

      {report && <ReportView report={report} />}
    </main>
  );
}

function ReportView({ report }: { report: Report }) {
  const engineVerdict = report.engine.verdict;

  return (
    <section>
      <div className={styles.verdicts}>
        <div className={styles.verdictCard}>
          <div className={styles.verdictWho}>Evidence verdict</div>
          <div className={`${styles.verdictValue} ${VERDICT_CLASS[report.evidence_verdict]}`}>
            {report.evidence_verdict}
          </div>
          <div className={styles.verdictMeta}>{VERDICT_MEANING[report.evidence_verdict]}</div>
          <div className={styles.verdictMeta}>
            {report.supporting.length} supporting · {report.opposing.length} opposing ·{" "}
            {report.context.length} context
          </div>
        </div>

        <div className={styles.verdictCard}>
          <div className={styles.verdictWho}>Research engine</div>
          <div className={`${styles.verdictValue} ${engineVerdict ? VERDICT_CLASS[engineVerdict] : ""}`}>
            {engineVerdict ?? "error"}
          </div>
          <div className={styles.verdictMeta}>
            {report.engine.error
              ? report.engine.error
              : `${report.engine.name}${report.engine.confidence != null ? ` · confidence ${report.engine.confidence}` : ""}`}
          </div>
        </div>
      </div>

      {report.disagreement && (
        <div className={styles.disagreement}>
          <strong>Disagreement → human review.</strong> The evidence arm and the research engine
          reached different verdicts. In testing this fired only on genuinely ambiguous claims —
          imprecise wording, attributed statements, exact financial figures. Read the sources below
          and decide.
        </div>
      )}

      {report.engine.rationale && (
        <div className={styles.rationale}>
          <strong>Engine rationale</strong>
          {report.engine.rationale}
        </div>
      )}

      <SourceGroup name="Supporting" kind="Supporting" sources={report.supporting} />
      <SourceGroup name="Opposing" kind="Opposing" sources={report.opposing} />
      <SourceGroup name="Context" kind="Context" sources={report.context} />

      {/* Everything below is what the check saw but did not use. It is folded
          away rather than omitted: the counts alone give no way to tell a
          correct prune from a lost source. */}

      {(report.engine.sources?.length ?? 0) > 0 && (
        <details className={styles.details}>
          <summary className={styles.summary}>
            Sources the research engine cited
            <span className={styles.groupCount}>{report.engine.sources!.length}</span>
          </summary>
          <p className={styles.detailsNote}>
            Found and cited by the engine itself. These are separate from the sources above,
            which this pipeline retrieved and judged independently.
          </p>
          {report.engine.sources!.map((s, i) => (
            <div key={`${s.url}-${i}`} className={`${styles.source} ${styles.sourceContext}`}>
              {s.url ? (
                <a className={styles.sourceTitle} href={s.url} target="_blank" rel="noreferrer">
                  {s.title || s.url}
                </a>
              ) : (
                <span className={styles.sourceTitle}>{s.title || "(no link given)"}</span>
              )}
              <div className={styles.chips}>
                {s.url && <span className={`${styles.chip} ${styles.chipHost}`}>{hostOf(s.url)}</span>}
                {s.type && <span className={styles.chip}>{s.type}</span>}
                {s.stance && <span className={styles.chip}>{s.stance}</span>}
              </div>
              {s.note && <p className={styles.note}>{s.note}</p>}
            </div>
          ))}
        </details>
      )}

      {report.irrelevant.length > 0 && (
        <details className={styles.details}>
          <summary className={styles.summary}>
            Judged not about this claim
            <span className={styles.groupCount}>{report.irrelevant.length}</span>
          </summary>
          <p className={styles.detailsNote}>
            Read in full, then dropped as not actually about the claim. Worth a glance — a wrong
            call here is a source silently missing from the verdict.
          </p>
          {report.irrelevant.map((s) => (
            <div key={s.url} className={`${styles.source} ${styles.sourceContext}`}>
              <a className={styles.sourceTitle} href={s.url} target="_blank" rel="noreferrer">
                {s.title || s.url}
              </a>
              <div className={styles.chips}>
                <span className={`${styles.chip} ${styles.chipHost}`}>{hostOf(s.url)}</span>
                <span className={styles.chip}>{s.modality}</span>
                <span className={styles.chip}>via {s.via}</span>
              </div>
              {s.quote && s.quote !== "null" && <p className={styles.quote}>“{s.quote}”</p>}
            </div>
          ))}
        </details>
      )}

      {report.unread.length > 0 && (
        <details className={styles.details}>
          <summary className={styles.summary}>
            Found but could not be read
            <span className={styles.groupCount}>{report.unread.length}</span>
          </summary>
          <p className={styles.detailsNote}>
            Every extraction tier failed on these, so they never reached the verdict. Repeated
            infrastructure reasons here (quota, credentials) mean the check is running blind, not
            that the coverage is thin.
          </p>
          {report.unread.map((s) => (
            <div key={s.url} className={`${styles.source} ${styles.sourceUnread}`}>
              <a className={styles.sourceTitle} href={s.url} target="_blank" rel="noreferrer">
                {s.title || s.url}
              </a>
              <div className={styles.chips}>
                <span className={`${styles.chip} ${styles.chipHost}`}>{hostOf(s.url)}</span>
                <span className={styles.chip}>via {s.via}</span>
              </div>
              <p className={styles.note}>{s.reason}</p>
            </div>
          ))}
        </details>
      )}

      <details className={styles.details}>
        <summary className={styles.summary}>
          How the search narrowed down
          <span className={styles.groupCount}>
            {report.retrieval.found} → {report.retrieval.kept}
          </span>
        </summary>
        <p className={styles.detailsNote}>
          Each search arm is capped so one loud arm cannot dominate the evidence — and so a single
          check cannot run up an unbounded bill. Raise the caps in <code>pipeline.mjs</code> to
          read more per arm.
        </p>
        <table className={styles.funnel}>
          <tbody>
            <tr><th>Results found</th><td>{report.retrieval.found}</td></tr>
            <tr><th>Same URL twice</th><td>−{report.retrieval.duplicates}</td></tr>
            <tr><th>From the claim&rsquo;s own outlets</th><td>−{report.retrieval.originFiltered}</td></tr>
            <tr><th>Over the per-arm cap</th><td>−{report.retrieval.cappedOut}</td></tr>
            {report.retrieval.searchErrors > 0 && (
              <tr><th>Search arms that errored</th><td>{report.retrieval.searchErrors}</td></tr>
            )}
            <tr><th>Sent to be read</th><td>{report.retrieval.kept}</td></tr>
          </tbody>
        </table>
        <div className={styles.chips}>
          {report.retrieval.perArm.map((a) => (
            <span key={a.via} className={styles.chip}>
              {a.via} {a.kept}/{a.seen}
            </span>
          ))}
        </div>
      </details>

      <div className={styles.footerStats}>
        <span>stance model: {report.stance_model}</span>
        {report.stance_failed.length > 0 && (
          <span>{report.stance_failed.length} sources the stance model failed on</span>
        )}
      </div>
    </section>
  );
}

function SourceGroup({
  name,
  kind,
  sources,
}: {
  name: string;
  kind: "Supporting" | "Opposing" | "Context";
  sources: SourceStance[];
}) {
  const tone = { Supporting: styles.supported, Opposing: styles.refuted, Context: "" }[kind];

  return (
    <div className={styles.group}>
      <div className={styles.groupHead}>
        <span className={`${styles.groupName} ${tone}`}>{name}</span>
        <span className={styles.groupCount}>{sources.length}</span>
      </div>

      {sources.length === 0 ? (
        <p className={styles.empty}>None found.</p>
      ) : (
        sources.map((s) => (
          <div
            key={s.url}
            className={`${styles.source} ${
              { Supporting: styles.sourceSupporting, Opposing: styles.sourceOpposing, Context: styles.sourceContext }[kind]
            }`}
          >
            <a className={styles.sourceTitle} href={s.url} target="_blank" rel="noreferrer">
              {s.title || s.url}
            </a>
            <div className={styles.chips}>
              <span className={`${styles.chip} ${styles.chipHost}`}>{hostOf(s.url)}</span>
              <span className={styles.chip}>{s.modality}</span>
              <span className={styles.chip}>via {s.via}</span>
              {s.date && <span className={styles.chip}>{String(s.date).slice(0, 10)}</span>}
            </div>
            {s.quote && s.quote !== "null" && <p className={styles.quote}>“{s.quote}”</p>}
            {s.content_note && s.content_note !== "null" && (
              <p className={styles.note}>Note: {s.content_note}</p>
            )}
          </div>
        ))
      )}
    </div>
  );
}
