"use client";

import { useEffect, useRef, useState } from "react";
import type { ProgressEvent, Report, SourceStance, Verdict } from "../pipeline.mjs";
// Value imports come from presentation.mjs, never pipeline.mjs — the latter
// imports undici and would follow this component into the browser bundle.
import {
  authorityLabel, finalVerdict, formatReach, quoteLink, sortSources, sourceType,
} from "../presentation.mjs";
import styles from "./page.module.css";

interface BenchmarkClaim {
  id: string;
  claim: string;
  expected: string | null;
  kind: string | null;
}

const PASSWORD_KEY = "geo-fact-checker-password";

type SourceKind = "Supporting" | "Opposing" | "Context";

const RELIABILITY_CLASS: Record<string, string> = {
  High: styles.trustHigh, Medium: styles.trustMedium, Low: styles.trustLow,
};

const BIAS_LABEL: Record<string, string> = {
  left: "Left", "lean-left": "Leans left", center: "Center",
  "lean-right": "Leans right", right: "Right", fringe: "Fringe", satire: "Satire",
};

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
      <div className={styles.masthead}>
        <h1 className={styles.title}>Geo claim fact-checker</h1>
        <span className={styles.badge}>beta</span>
      </div>
      <p className={styles.tagline}>
        Searches the web independently of where the claim came from — news, official documents,
        blogs, forums and X — then reads every source and judges whether each one actually
        supports or refutes the claim.
      </p>

      <div className={styles.panel}>
        <textarea
          id="claim"
          className={styles.textarea}
          value={claim}
          onChange={(e) => { setClaim(e.target.value); setBenchmarkId(""); }}
          placeholder="Visa is purchasing BioCatch for $2.4 billion."
          disabled={running}
        />

        <div className={styles.controls}>
          <input
            aria-label="Story date (optional)"
            type="date"
            className={styles.input}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            disabled={running || Boolean(benchmarkId)}
          />
          <select
            aria-label="Or load a benchmark claim"
            className={styles.select}
            value={benchmarkId}
            onChange={(e) => pickBenchmark(e.target.value)}
            disabled={running || benchmark.length === 0}
          >
            <option value="">Benchmark claim…</option>
            {benchmark.map((c) => (
              <option key={c.id} value={c.id}>
                {c.id}{c.expected ? ` · expect ${c.expected}` : ""} — {c.claim.slice(0, 60)}
              </option>
            ))}
          </select>
          {authRequired && (
            <input
              aria-label="Access password"
              type="password"
              placeholder="Password"
              className={styles.input}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={running}
            />
          )}
          <span className={styles.spacer} />
          <button className={styles.button} onClick={run} disabled={running || !canRun}>
            {running ? "Checking…" : "Check claim"}
          </button>
        </div>
      </div>

      <p className={styles.hint}>
        Works best on one self-contained fact, with names spelled out. A check takes two to three
        minutes.
      </p>

      {error && <div className={styles.error}>{error}</div>}

      {(running || log.length > 0) && (
        <details className={styles.progress} open={running}>
          <summary className={styles.progressHead}>
            {running && <span className={styles.spinner} />}
            {running ? "Working…" : `Run log · ${log.length} steps`}
          </summary>
          {/* Two columns rather than padded text: "retrieval" is exactly as
              long as the old pad width, so it ran straight into its message,
              and a wrapped line used to snap back under the phase name. */}
          <pre className={styles.log} ref={logRef}>
            {log.map((e, i) => (
              <div key={i} className={styles.logRow}>
                <span className={styles.logPhase}>{e.phase}</span>
                <span>{e.message}</span>
              </div>
            ))}
          </pre>
        </details>
      )}

      {report && <ReportView report={report} />}
    </main>
  );
}

function ReportView({ report }: { report: Report }) {
  const { verdict, engineVerdict, disagreement } = finalVerdict(report);

  // A refuted claim leads with what contradicts it; anything else leads with
  // what backs it up. The reader should meet the decisive evidence first.
  const supporting = <SourceGroup key="s" name="Supporting" kind="Supporting" sources={report.supporting} />;
  const opposing = <SourceGroup key="o" name="Opposing" kind="Opposing" sources={report.opposing} />;

  const sup = report.supporting.filter((x) => x.independent !== false).length;
  const opp = report.opposing.filter((x) => x.independent !== false).length;
  const total = Math.max(1, sup + opp);

  return (
    <section className={styles.result}>
      <div className={`${styles.verdictCard} ${VERDICT_CLASS[verdict]}`}>
        <div className={styles.verdictValue}>{verdict}</div>
        <div className={styles.verdictMeaning}>{VERDICT_MEANING[verdict]}</div>

        {/* The split as a shape. A reader takes in 15-vs-1 from the bar before
            they have finished reading the word above it. */}
        <div className={styles.balance}>
          <div className={styles.balanceSupporting} style={{ width: `${(sup / total) * 100}%` }} />
          <div className={styles.balanceOpposing} style={{ width: `${(opp / total) * 100}%` }} />
        </div>
        <div className={styles.balanceLegend}>
          <span>
            <i className={styles.legendDot} style={{ background: "var(--good)" }} />
            {sup} independent supporting
          </span>
          <span>
            <i className={styles.legendDot} style={{ background: "var(--bad)" }} />
            {opp} independent opposing
          </span>
        </div>
      </div>

      {/* The rationale below comes from the research engine, so when the engine
          read the claim differently the rationale argues a different verdict
          than the headline. This line is what makes that legible. */}
      {disagreement && engineVerdict && (
        <p className={styles.disagreement}>
          Our research engine read this as <strong>{engineVerdict}</strong> — the sources below
          disagree. Worth reading them before relying on this.
        </p>
      )}

      {report.one_sided && (
        <p className={styles.disagreement}>
          Every rated source supporting this leans <strong>{report.one_sided.supporting}</strong> and
          every rated source opposing it leans <strong>{report.one_sided.opposing}</strong> — this is
          politically contested rather than factually settled.
        </p>
      )}

      {report.engine.rationale && <div className={styles.rationale}>{report.engine.rationale}</div>}

      {verdict === "refuted" ? [opposing, supporting] : [supporting, opposing]}

      {report.context.length > 0 && (
        <details className={styles.details}>
          <summary className={styles.summary}>
            Context
            <span className={styles.groupCount}>{report.context.length}</span>
          </summary>
          <p className={styles.detailsNote}>
            Relevant background that neither confirms nor contradicts the claim.
          </p>
          {sortSources(report.context).map((s) => (
            <SourceCard key={s.url} source={s} kind="Context" />
          ))}
        </details>
      )}
    </section>
  );
}

function SourceGroup({
  name,
  kind,
  sources,
}: {
  name: string;
  kind: SourceKind;
  sources: SourceStance[];
}) {
  // An empty group says nothing a reader needs — the counts are on the verdict.
  if (sources.length === 0) return null;

  const tone = { Supporting: styles.supported, Opposing: styles.refuted, Context: "" }[kind];
  // The verdict counts independent sources; the header has to say the same
  // number or the page contradicts itself.
  const independentCount = sources.filter((s) => s.independent !== false).length;

  return (
    <div className={styles.group}>
      <div className={styles.groupHead}>
        <span className={`${styles.groupName} ${tone}`}>{name}</span>
        <span className={styles.groupCount}>
          {independentCount < sources.length
            ? `${independentCount} of ${sources.length} independent`
            : sources.length}
        </span>
        <span className={styles.groupRule} />
      </div>
      {sortSources(sources).map((s) => (
        <SourceCard key={s.url} source={s} kind={kind} />
      ))}
    </div>
  );
}

function SourceCard({ source, kind }: { source: SourceStance; kind: SourceKind }) {
  const quote = source.quote && source.quote !== "null" ? source.quote : null;
  const standing = authorityLabel(source);
  const reach = formatReach(source.account);
  const o = source.outlet;

  return (
    <div
      className={`${styles.source} ${
        { Supporting: styles.sourceSupporting, Opposing: styles.sourceOpposing, Context: styles.sourceContext }[kind]
      }`}
    >
      {/* Who published it, set above and smaller than the headline so the
          headline still leads the card. */}
      <div className={styles.identity}>
        <span className={styles.identityHost}>{hostOf(source.url)}</span>
        <span className={styles.dot}>·</span>
        <span>{sourceType(source.url).label}</span>
        {reach && (<><span className={styles.dot}>·</span><span>{reach}</span></>)}
        {source.account?.location && (<><span className={styles.dot}>·</span><span>{source.account.location}</span></>)}
        {source.date && (<><span className={styles.dot}>·</span><span>{String(source.date).slice(0, 10)}</span></>)}
      </div>

      <a className={styles.sourceTitle} href={source.url} target="_blank" rel="noreferrer">
        {source.title || source.url}
      </a>

      {/* The quote is the evidence, so it is the loudest element here. It opens
          the article scrolled to this sentence where the browser supports text
          fragments, and to the top where it doesn't. */}
      {quote && (
        <a className={styles.quote} href={quoteLink(source.url, quote)} target="_blank" rel="noreferrer">
          &ldquo;{quote}&rdquo;
        </a>
      )}

      {source.content_note && source.content_note !== "null" && (
        <p className={styles.sourceNote}>Note: {source.content_note}</p>
      )}

      {source.independent === false && (
        <p className={styles.sourceNote}>
          {source.notIndependent
            ? `${source.notIndependent} — not counted toward the verdict.`
            : source.sameOutlet
              ? "Another copy of the same story from this outlet — counted once."
              : `Same text as ${source.duplicateOf} — counted once toward the verdict.`}
        </p>
      )}

      {/* Quietest line on the card: what we know about the outlet, for a reader
          who wants it. "est" marks anything we worked out rather than looked up. */}
      {(o || standing) && (
        <div className={styles.trust}>
          {o?.reliability.label && (
            <span
              className={`${styles.pill} ${RELIABILITY_CLASS[o.reliability.label]}`}
              title={o.reliability.basis === "rated"
                ? `Factual-reporting rating from ${o.reliability.from ?? "a media rater"}`
                : o.reliability.why.join(" · ") || "Worked out from the outlet's own site"}
            >
              {o.reliability.label} reliability
              {o.reliability.basis === "computed" && <span className={styles.est}>est</span>}
            </span>
          )}
          {o?.bias.label && (
            <>
              <span
                className={`${styles.pill} ${styles.pillBias}`}
                title={o.bias.basis === "rated"
                  ? `Bias rating from ${o.bias.from ?? "a media rater"}`
                  : `Estimated from the outlet's own pages — not a published rating. ${o.bias.why?.join(" ") ?? ""}`}
              >
                {BIAS_LABEL[o.bias.label] ?? o.bias.label}
                {o.bias.basis === "estimated" && <span className={styles.est}>est</span>}
              </span>
            </>
          )}
          {o?.owner && <span className={styles.owner}>{o.owner}</span>}
          {standing && <span className={styles.pill}>{standing}</span>}
          {o?.ifcnVerified && <span className={styles.flagGood}>IFCN fact-checker</span>}
          {o?.blocklisted && <span className={styles.flagBad}>flagged unreliable</span>}
        </div>
      )}
    </div>
  );
}
