"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { About, ProgressEvent, Report, SourceStance, Verdict } from "../pipeline.mjs";
// Value imports come from presentation.mjs, never pipeline.mjs — the latter
// imports undici and would follow this component into the browser bundle.
import {
  authorityLabel, finalVerdict, formatFollowers, formatReach, quoteLink, raterLines, sortSources, sourceType,
} from "../presentation.mjs";
// Type only: the module itself carries GraphQL query strings that have no
// business in a browser bundle, and the server sends the display label with
// each claim rather than making the client own a second copy of the map.
import type { GeoClaim } from "../geo-claims.mjs";
import styles from "./page.module.css";

/**
 * A claim loaded from Geo, in the form the check needs.
 *
 * It brings its story's publish date and the outlets the story was reported
 * from — a claim typed by hand has neither, and the origin-outlet filter has
 * nothing to work with.
 */
interface Preset {
  claim: string;
  date: string;
  originUrls: string[];
}

const geoPreset = (c: GeoClaim): Preset => ({
  claim: c.claim,
  date: c.story_date ? c.story_date.slice(0, 10) : "",
  originUrls: c.origin_urls ?? [],
});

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
  opposed: styles.opposed,
  mixed: styles.mixed,
  unverifiable: styles.unverifiable,
};

const VERDICT_MEANING: Record<Verdict, string> = {
  supported: "Independent sources confirm it",
  opposed: "Independent sources contradict it",
  mixed: "Credible sources genuinely conflict",
  unverifiable: "No independent evidence either way — not the same as false",
};

/** Elapsed seconds, as a fixed-width run-log column: 0.4s · 12s · 1:47. */
function secs(ms: number | undefined): string {
  if (typeof ms !== "number") return "";
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  return `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}`;
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

export default function Page() {
  const [claim, setClaim] = useState("");
  const [date, setDate] = useState("");
  /** The claim the box was loaded from, cleared as soon as the text is edited —
   *  an edited claim is a new claim and must not inherit the date or the source
   *  outlets of the one it started as. */
  const [picked, setPicked] = useState<Preset | null>(null);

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
      .then((d) => setAuthRequired(Boolean(d.authRequired)))
      .catch(() => { /* the form still works without knowing about the gate */ });
  }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  function pick(preset: Preset) {
    setPicked(preset);
    setClaim(preset.claim);
    setDate(preset.date);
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
        // For a claim loaded from Geo, the outlets its story was reported from
        // travel with it — that is what lets the check rule them out as
        // evidence for the claim they published.
        body: JSON.stringify({ claim, date, originUrls: picked?.originUrls ?? [] }),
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
  // How long the finished run took, read off the last event rather than timed
  // in the browser — the server's clock is the one that matters here.
  const elapsed = secs(log[log.length - 1]?.ms);

  return (
    <main className={styles.shell}>
      <div className={styles.masthead}>
        <h1 className={styles.title}>Geo claim fact-checker</h1>
        <span className={styles.badge}>beta</span>
      </div>
      <p className={styles.tagline}>
        Searches the web independently of where the claim came from, across news, official
        documents, blogs, forums and X, then reads every source and judges whether each one
        actually supports or opposes the claim.
      </p>

      <div className={styles.panel}>
        <textarea
          id="claim"
          className={styles.textarea}
          value={claim}
          onChange={(e) => { setClaim(e.target.value); setPicked(null); }}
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
            disabled={running || Boolean(picked)}
          />
          <ClaimPicker onPick={pick} disabled={running} />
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
        Works best on one self-contained fact, with names spelled out. A check takes about a minute.
      </p>

      {error && <div className={styles.error}>{error}</div>}

      {(running || log.length > 0) && (
        <details className={styles.progress} open={running}>
          <summary className={styles.progressHead}>
            {running && <span className={styles.spinner} />}
            {running
              ? "Working…"
              : `Run log · ${log.length} steps${elapsed ? ` · ${elapsed}` : ""}`}
          </summary>
          {/* Two columns rather than padded text: "retrieval" is exactly as
              long as the old pad width, so it ran straight into its message,
              and a wrapped line used to snap back under the phase name. */}
          <pre className={styles.log} ref={logRef}>
            {log.map((e, i) => (
              <div key={i} className={styles.logRow}>
                <span className={styles.logTime}>{secs(e.ms)}</span>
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

/**
 * Load a claim without leaving the tool.
 *
 * The search runs on Geo's side. There are 273,000 claims, so a picker that
 * filtered only what it had already fetched would report "no match" for a claim
 * that plainly exists — the failure a user has no way to tell from a real
 * absence. Benchmark claims are matched here in the browser instead: there are
 * 25 of them and they never change.
 */
function ClaimPicker({ onPick, disabled }: {
  onPick: (preset: Preset) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [claims, setClaims] = useState<GeoClaim[]>([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(true);
  /** True when the list stopped because Geo will not page any deeper, rather
   *  than because it ran out of claims — a distinction the reader needs, since
   *  one means "that's everything" and the other means "search from here". */
  const [depthLimited, setDepthLimited] = useState(false);
  const seq = useRef(0);
  const panelRef = useRef<HTMLDivElement>(null);

  /**
   * Load one page. `offset` of 0 replaces the list — a new search — and
   * anything else appends.
   *
   * The sequence guard drops a response whose search is no longer the current
   * one, so a slow early request cannot overwrite a later one and leave the
   * list showing results for a prefix of what was typed.
   */
  const load = useCallback((text: string, offset: number) => {
    const mine = ++seq.current;
    setLoading(true);
    fetch(`/api/check?q=${encodeURIComponent(text)}&offset=${offset}`)
      .then((r) => r.json())
      .then((d) => {
        if (mine !== seq.current) return;
        const page: GeoClaim[] = d.claims ?? [];
        setMore(Boolean(d.more));
        setDepthLimited(Boolean(d.depthLimited));
        setClaims((prev) => {
          if (offset === 0) return page;
          // Offset paging can repeat a row when something is published between
          // pages, and a repeated React key is a real bug rather than a
          // cosmetic one.
          const seen = new Set(prev.map((c) => c.id));
          return [...prev, ...page.filter((c) => !seen.has(c.id))];
        });
      })
      .catch(() => { if (mine === seq.current) setMore(false); })
      .finally(() => { if (mine === seq.current) setLoading(false); });
  }, []);

  // Debounced, so a typed word costs one query rather than one per keystroke.
  useEffect(() => {
    const text = query.trim();
    const timer = setTimeout(() => load(text, 0), text ? 300 : 0);
    return () => clearTimeout(timer);
  }, [query, load]);

  /** Next page once the list is near its end, so scrolling never stops at a
   *  boundary the reader can feel. */
  function onScroll() {
    const el = panelRef.current;
    if (!el || loading || !more) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) load(query.trim(), claims.length);
  }

  const searching = loading && claims.length === 0;

  return (
    <div
      className={styles.picker}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    >
      <input
        aria-label="Search claims on Geo"
        className={styles.input}
        placeholder="Search claims on Geo…"
        value={query}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
        disabled={disabled}
      />

      {open && (
        <div className={styles.pickerPanel} ref={panelRef} onScroll={onScroll}>
          <div className={styles.pickerHead}>
            {searching ? "Searching Geo…"
              : query.trim() ? `Matches in Geo · ${claims.length}${more ? "+" : ""}`
                : "Latest claims on Geo"}
          </div>

          {claims.map((c) => {
            const preset = geoPreset(c);
            return (
              <button
                key={c.id}
                type="button"
                className={styles.pickerRow}
                // Keeps focus in the input, so the click lands before the blur
                // that would otherwise close the panel out from under it.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { onPick(preset); setOpen(false); }}
              >
                <span className={styles.pickerClaim}>{c.claim}</span>
                {c.story && <span className={styles.pickerContext}>{c.story}</span>}
              </button>
            );
          })}

          {loading && claims.length > 0 && <div className={styles.pickerEnd}>Loading more…</div>}
          {!loading && !claims.length && (
            <div className={styles.pickerEmpty}>Nothing on Geo matches that.</div>
          )}
          {!more && !loading && claims.length > 0 && (
            <div className={styles.pickerEnd}>
              {depthLimited
                ? `${claims.length} loaded · search to reach older claims`
                : `${claims.length} claim${claims.length === 1 ? "" : "s"} · that’s all of them`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ReportView({ report }: { report: Report }) {
  // The gate refused the claim: nothing was searched and every list is empty.
  // Said as its own page rather than rendered as a hollow "unverifiable" —
  // which would read as a finding about the world when the finding is about
  // the claim.
  if (report.not_checkable) {
    const kind = report.not_checkable.kind;
    const label =
      kind === "opinion" ? "an opinion"
        : kind === "prediction" ? "a prediction about events that haven't happened"
          : kind === "question" ? "a question, not an assertion"
            : "too vague for evidence to settle";
    return (
      <section className={styles.result}>
        <div className={`${styles.verdictCard} ${styles.unverifiable}`}>
          <div className={styles.verdictValue}>not checkable</div>
          <div className={styles.verdictMeaning}>
            This reads as {label}
            {report.not_checkable.why ? ` — ${report.not_checkable.why}` : ""}. Evidence cannot
            support or refute it, so nothing was searched. Rephrase it as a specific factual
            assertion and it can be checked.
          </div>
        </div>
      </section>
    );
  }

  const { verdict, engineVerdict, disagreement } = finalVerdict(report);

  // An opposed claim leads with what contradicts it; anything else leads with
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

        {/* The lean of what counted — the number the balance work exists to
            move, so the reader gets the count rather than counting pills. */}
        {report.balance && (report.balance.left + report.balance.right + report.balance.center) > 0 && (
          <div className={styles.balanceLegend}>
            <span>
              Lean of counted sources: {report.balance.left} left · {report.balance.center} center
              · {report.balance.right} right
              {report.balance.unrated ? ` · ${report.balance.unrated} unrated` : ""}
            </span>
            {report.balance.widened && (
              <span>
                widened for {report.balance.widened.for.join(" and ")}
                {report.balance.widened.added ? ` (+${report.balance.widened.added})` : " (nothing found)"}
              </span>
            )}
          </div>
        )}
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

      {/* What the professionals concluded, shown beside our working rather than
          folded into it. Deferring to their verdict would make this a search
          engine for other people's conclusions; hiding it would be worse. */}
      {report.fact_checks.length > 0 && (
        <div className={styles.priorChecks}>
          <div className={styles.priorHead}>Already fact-checked</div>
          {report.fact_checks.slice(0, 6).map((f, i) => (
            <a key={f.url ?? i} className={styles.priorRow} href={f.url ?? "#"} target="_blank" rel="noreferrer">
              <span className={styles.priorRating}>{f.rating ?? "reviewed"}</span>
              <span>
                <strong>{f.publisher}</strong>
                {f.claimant && <span className={styles.priorClaimant}> · claim by {f.claimant}</span>}
                {f.claim && <span className={styles.priorClaim}>{f.claim}</span>}
                {/* The fact-checker's stated reason, carried by the bulk-feed
                    mirror — the query API never returns it. */}
                {f.explanation && (
                  <span className={styles.priorClaim}>
                    {f.explanation.length > 220 ? `${f.explanation.slice(0, 220)}…` : f.explanation}
                  </span>
                )}
              </span>
            </a>
          ))}
        </div>
      )}

      {/* Armando's discourse integrity, as far as it goes without a store of our
          own: what other fact-checkers have made of this speaker before. */}
      {report.speaker && (
        <div className={styles.speaker}>
          <div className={styles.priorHead}>Attributed to {report.speaker.name}</div>
          {report.speaker.reviews.length > 0 ? (
            <>
              <p className={styles.speakerLine}>
                Fact-checkers have ruled on <strong>{report.speaker.reviews.length}</strong> of their
                claims before
                {report.speaker.ratings.false > 0 && <> — <strong>{report.speaker.ratings.false}</strong> rated false</>}
                {report.speaker.ratings.mixed > 0 && <>, {report.speaker.ratings.mixed} mixed</>}
                {report.speaker.ratings.true > 0 && <>, {report.speaker.ratings.true} true</>}.
              </p>
              <p className={styles.speakerNote}>
                A record of what others published, not of this claim. It says nothing about whether
                this one is true.
              </p>
            </>
          ) : (
            <p className={styles.speakerNote}>
              No prior rulings on their claims found in the fact-checkers&rsquo; index.
            </p>
          )}
        </div>
      )}

      {verdict === "opposed" ? [opposing, supporting] : [supporting, opposing]}

      {(report.context.length > 0 || report.about) && (
        <section className={styles.contextSection}>
          <h2 className={styles.contextHead}>Extra context</h2>

          {/* What the claim is about, kept out of the fold. The background
              sources below are worth a click; knowing what any of this refers
              to is not optional reading. */}
          {report.about && <AboutBlock about={report.about} report={report} />}

          {report.context.length > 0 && (
            <details className={styles.details}>
              <summary className={styles.summary}>
                Background sources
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
      )}
    </section>
  );
}

/**
 * What the claim is about, as opposed to whether it is true: the event, the
 * instrument at issue, why it was classified as it was, and the parties, each
 * linked to where it speaks for itself.
 *
 * These pages are deliberately not evidence. An exchange's own account of an
 * incident on its own exchange is an interested party, which is why this heads
 * Extra context rather than the source list.
 */
function AboutBlock({ about, report }: { about: About; report: Report }) {
  const counting = (g: SourceStance[]) => g.filter((s) => s.independent !== false && !s.notCounted).length;
  const sup = counting(report.supporting);
  const opp = counting(report.opposing);

  const why =
    report.evidence_verdict === "unverifiable"
      ? `Classified unverifiable: ${sup + opp === 0 ? "no independent source settles it either way" : "too little independent evidence to decide"}.`
      : report.evidence_verdict === "mixed"
        ? `Classified mixed: ${sup} independent sources support it and ${opp} oppose it, too even a split to call.`
        : `Classified ${report.evidence_verdict}: ${sup} independent sources support it, ${opp} oppose it.`;

  return (
    <div className={styles.about}>
      {(about.incident || about.product) && (
        <p className={styles.aboutLine}>
          {about.incident && <>This is a <strong>{about.incident}</strong></>}
          {about.incident && about.product ? ", concerning " : about.product ? <>This concerns </> : null}
          {about.product && <strong>{about.product}</strong>}.
        </p>
      )}
      <p className={styles.aboutWhy}>{why}</p>

      {about.entities.length > 0 && (
        <>
          <div className={styles.priorHead}>Who and what is involved</div>
          <div className={styles.involvedGrid}>
            {about.entities.map((e) => (
              <div key={e.name} className={styles.involved}>
                <div className={styles.involvedTop}>
                  <span className={styles.involvedName}>{e.name}</span>
                  {e.kind && <span className={styles.involvedKind}>{e.kind}</span>}
                </div>
                {e.role && <p className={styles.involvedRole}>{e.role}</p>}
                <div className={styles.involvedLinks}>
                  {e.site && (
                    <a className={styles.involvedLink} href={e.site} target="_blank" rel="noreferrer">
                      Official site
                    </a>
                  )}
                  {e.x && (
                    <a className={styles.involvedLink} href={e.x.url} target="_blank" rel="noreferrer">
                      @{e.x.handle}
                      <span className={styles.involvedMeta}>
                        {formatFollowers(e.x.followers)}
                        {e.x.isVerified ? " · verified" : ""}
                      </span>
                    </a>
                  )}
                  {/* Sometimes a post-mortem, sometimes the product page for
                      the thing at issue. Worded to be true of both. */}
                  {e.statement && (
                    <a className={styles.involvedLink} href={e.statement.url} target="_blank" rel="noreferrer">
                      Their page on this
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
          <p className={styles.detailsNote}>
            Primary pages from the parties themselves. Useful for understanding what happened,
            and not counted as evidence: each has an interest in it.
          </p>
        </>
      )}
    </div>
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

  const tone = { Supporting: styles.supported, Opposing: styles.opposed, Context: "" }[kind];

  // Sources that carry someone else's report are folded away. They are exactly
  // the ones that make a long list long and exactly the ones that do not count
  // toward the verdict, so collapsing them leaves every piece of evidence on
  // screen rather than cutting the list at an arbitrary number.
  const ranked = sortSources(sources);
  const independent = ranked.filter((s) => s.independent !== false);
  const repeats = ranked.filter((s) => s.independent === false);
  // The same test the verdict applies, so the header cannot say a number the
  // headline disagrees with.
  const counted = independent.filter((s) => !s.notCounted).length;

  return (
    <div className={styles.group}>
      <div className={styles.groupHead}>
        <span className={`${styles.groupName} ${tone}`}>{name}</span>
        {/* The verdict counts independent sources, so the header says the same
            number — otherwise the page contradicts its own headline. */}
        <span className={styles.groupCount}>
          {counted < sources.length
            ? `${counted} of ${sources.length} counted`
            : sources.length}
        </span>
        <span className={styles.groupRule} />
      </div>

      {independent.map((s) => <SourceCard key={s.url} source={s} kind={kind} />)}

      {repeats.length > 0 && (
        <details className={styles.repeats}>
          <summary className={styles.repeatsHead}>
            {repeats.length} more carrying the same report{repeats.length === 1 ? "" : "s"}
          </summary>
          {repeats.map((s) => <SourceCard key={s.url} source={s} kind={kind} />)}
        </details>
      )}
    </div>
  );
}

function SourceCard({ source, kind }: { source: SourceStance; kind: SourceKind }) {
  const quote = source.quote && source.quote !== "null" ? source.quote : null;
  const related = source.related && source.related !== "null" ? source.related : null;
  const standing = authorityLabel(source);
  const reach = formatReach(source.account);
  const o = source.outlet;
  // Every rater's opinion, one per line, shown on hover of either pill. The
  // pills keep saying one thing; the hover is where the dissent lives until
  // the UI revamp gives it real estate.
  const raters = raterLines(o);
  const ratersTitle = raters.length > 1 ? `All raters:\n${raters.join("\n")}` : "";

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

      {/* No sentence in this source settles the claim by itself, so the closest
          one is shown as context instead of leaving a card that says nothing.
          Deliberately unlike the quote above — labelled, unfilled, quieter —
          because a related passage that reads as evidence is the exact defect
          the quote check exists to prevent. */}
      {!quote && related && (
        <a className={styles.related} href={quoteLink(source.url, related)} target="_blank" rel="noreferrer">
          <span className={styles.relatedTag}>Related</span>
          <span className={styles.relatedText}>{related}</span>
        </a>
      )}

      {source.content_note && source.content_note !== "null" && (
        <p className={styles.sourceNote}>Note: {source.content_note}</p>
      )}

      {/* A published correction on this article. Shown as information, never
          scored — an outlet correcting the record is a mark in its favour. */}
      {source.correction && (
        <p className={styles.correction}>
          <span className={styles.correctionTag}>Correction on this article</span>
          {source.correction}
        </p>
      )}

      {/* Independent, but not solid enough to decide anything. Said plainly so
          a reader is not left wondering why the counts do not add up. */}
      {source.independent !== false && source.notCounted && (
        <p className={styles.sourceNote}>
          {source.notCounted === "tertiary source"
            ? "Summarises other sources rather than reporting — shown, not counted."
            : `${source.notCounted[0].toUpperCase()}${source.notCounted.slice(1)} — shown, but not counted toward the verdict.`}
        </p>
      )}

      {source.independent === false && (
        <p className={styles.sourceNote}>
          {source.notIndependent
            ? `${source.notIndependent} — not counted toward the verdict.`
            : source.sameAccount
              ? `Another post from ${source.duplicateOf} — the same voice, counted once.`
              : source.sameOutlet
                ? "Another copy of the same story from this outlet — counted once."
                  : source.reprint
                    // Said plainly: the headline matches, we did not open it.
                    ? `Carries ${source.duplicateOf}'s report — not read separately, not counted.`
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
              title={[
                o.reliability.basis === "rated"
                  ? `Factual-reporting rating from ${o.reliability.from ?? "a media rater"}`
                  : o.reliability.why.join(" · ") || "Worked out from the outlet's own site",
                ratersTitle,
              ].filter(Boolean).join("\n\n")}
            >
              {o.reliability.label} reliability
              {o.reliability.basis === "computed" && <span className={styles.est}>est</span>}
            </span>
          )}
          {o?.bias.label && (
            <>
              <span
                className={`${styles.pill} ${styles.pillBias}`}
                title={[
                  o.bias.basis === "rated"
                    ? `Bias rating from ${o.bias.from ?? "a media rater"}`
                    : `Estimated from the outlet's own pages — not a published rating. ${o.bias.why?.join(" ") ?? ""}`,
                  ratersTitle,
                ].filter(Boolean).join("\n\n")}
              >
                {BIAS_LABEL[o.bias.label] ?? o.bias.label}
                {o.bias.basis === "estimated" && <span className={styles.est}>est</span>}
              </span>
            </>
          )}
          {/* One rater says High while another says Low. Surfaced, not
              averaged — hovering lists every opinion by name. */}
          {o?.ratersDisagree && (
            <span className={styles.flagWarn} title={ratersTitle || raters.join("\n")}>
              raters disagree
            </span>
          )}
          {/* Reach is not quality: shown as its own fact, never folded into
              the reliability score. */}
          {o?.audience?.trust != null && (
            <span
              className={styles.pill}
              title={`Pew ${o.audience.year} US survey: ${o.audience.reach ?? "?"}% get news here · ${o.audience.trust}% trust it (Republicans ${o.audience.trustRepublican ?? "?"}% · Democrats ${o.audience.trustDemocrat ?? "?"}%)`}
            >
              US audience
            </span>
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
