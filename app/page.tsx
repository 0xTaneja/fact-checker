"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { About, ProgressEvent, Report, SourceStance, Verdict } from "../pipeline.mjs";
// Value imports come from presentation.mjs, never pipeline.mjs — the latter
// imports undici and would follow this component into the browser bundle.
import {
  authorityLabel, finalVerdict, formatFollowers, formatReach, NOT_ACCEPTED, quoteLink, raterLines, sortSources, sourceType,
} from "../presentation.mjs";
// Type only: the module itself carries GraphQL query strings that have no
// business in a browser bundle, and the server sends the display label with
// each claim rather than making the client own a second copy of the map.
import type { GeoClaim, GeoEntityHit } from "../geo-claims.mjs";
import type { RewindFact, RewindReport } from "../rewind.mjs";
// Type only, same reason: the module itself dials Neo4j.
import type { TrackRecord } from "../graph.mjs";
import styles from "./page.module.css";
import { IntegrationResults } from "./components/IntegrationResults";
import { ReportDownloads } from "./components/ReportDownloads";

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

/* The track-record graph ─────────────────────────────────────────────────── */

const COMPACT = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** "2 supported · 1 mixed" from a verdict-count map, in a stable order. */
const mixOf = (counts: Record<string, number>, order: string[]) =>
  order.filter((k) => counts[k] > 0).map((k) => `${COMPACT.format(counts[k])} ${k}`).join(" · ");

const sumOf = (counts: Record<string, number>) =>
  Object.values(counts).reduce((a, b) => a + b, 0);

/**
 * What the Neo4j graph holds about the given query string ("" = just the
 * connection and label counts). Null while loading and null when the graph is
 * unreachable — either way the caller renders nothing, because a history
 * panel that says "could not load" would read as a missing record.
 */
function useTrackRecord(query: string | null): TrackRecord | null {
  const [record, setRecord] = useState<TrackRecord | null>(null);
  useEffect(() => {
    if (query === null) return;
    let cancelled = false;
    fetch(`/api/graph${query ? `?${query}` : ""}`)
      .then((r) => r.json())
      .then((d: TrackRecord) => { if (!cancelled && d.connected) setRecord(d); })
      .catch(() => { /* no graph, no panel */ });
    return () => { cancelled = true; };
  }, [query]);
  return record;
}

/** The non-zero rewind buckets as [label, count, colour class] tuples, shared
 *  by the fresh report's tally and the history panel's rows. */
const rewindBuckets = (t: { accurate: number; outdated: number; wrong: number; unverifiable: number }) =>
  ([
    ["accurate", t.accurate, styles.supported],
    ["outdated", t.outdated, styles.mixed],
    ["wrong", t.wrong, styles.opposed],
    ["unverifiable", t.unverifiable, styles.unverifiable],
  ] as const).filter(([, n]) => n > 0);

export default function Page() {
  const [claim, setClaim] = useState("");
  const [date, setDate] = useState("");
  /** The claim the box was loaded from, cleared as soon as the text is edited —
   *  an edited claim is a new claim and must not inherit the date or the source
   *  outlets of the one it started as. */
  const [picked, setPicked] = useState<Preset | null>(null);

  const [authRequired, setAuthRequired] = useState(false);
  const [password, setPassword] = useState("");

  /** "claim" checks a statement; "entity" rewinds what Geo stores — an entity
   *  picked from Geo, or a pasted blob checked as-is. */
  const [mode, setMode] = useState<"claim" | "entity">("claim");
  const [pickedEntity, setPickedEntity] = useState<GeoEntityHit | null>(null);

  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<ProgressEvent[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const [rewindReport, setRewindReport] = useState<RewindReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const logRef = useRef<HTMLPreElement>(null);

  /** Masthead proof that the tool is plugged into its own database: label
   *  counts straight from the Neo4j track-record graph. */
  const graph = useTrackRecord("");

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
    setRewindReport(null);
    setLog([]);

    if (authRequired && password) localStorage.setItem(PASSWORD_KEY, password);

    try {
      const res = await fetch(mode === "entity" ? "/api/rewind" : "/api/check", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(password ? { "x-access-password": password } : {}),
        },
        // For a claim loaded from Geo, the outlets its story was reported from
        // travel with it — that is what lets the check rule them out as
        // evidence for the claim they published. An entity rewind sends either
        // the picked entity or the pasted blob, whichever the box holds.
        body: JSON.stringify(
          mode === "entity"
            ? pickedEntity ? { entityId: pickedEntity.id } : { text: claim }
            : { claim, date, originUrls: picked?.originUrls ?? [] },
        ),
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
          else if (event === "report" && mode === "entity") setRewindReport(data as RewindReport);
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

  const canRun = (mode === "entity"
    ? Boolean(pickedEntity) || claim.trim().length >= 40
    : claim.trim().length >= 15) && (!authRequired || password.length > 0);
  // How long the finished run took, read off the last event rather than timed
  // in the browser — the server's clock is the one that matters here.
  const elapsed = secs(log[log.length - 1]?.ms);

  return (
    <main className={styles.shell}>
      <div className={styles.masthead}>
        <h1 className={styles.title}>Geo claim fact-checker</h1>
        <span className={styles.badge}>beta</span>
        {graph?.stats && (
          <span
            className={styles.graphChip}
            title="Connected to our Neo4j track-record graph — every check and rewind this tool runs is written there"
          >
            Neo4j · {COMPACT.format(graph.stats.rulings)} rulings
            · {COMPACT.format(graph.stats.checks + graph.stats.rewinds)} runs
          </span>
        )}
      </div>
      <p className={styles.tagline}>
        {mode === "claim"
          ? `Searches the web independently of where the claim came from, across news, official
             documents, blogs, forums and X, then reads every source and judges whether each one
             actually supports or opposes the claim.`
          : `Checks whether what Geo stores about an entity is still true, property by property —
             with proposed fixes for what the world moved past. Or paste any bio or role text
             and it checks that instead.`}
      </p>

      <div className={styles.panel}>
        <div className={styles.modeTabs} role="tablist">
          <button
            role="tab"
            aria-selected={mode === "claim"}
            className={`${styles.modeTab} ${mode === "claim" ? styles.modeTabOn : ""}`}
            onClick={() => setMode("claim")}
            disabled={running}
          >
            Check a claim
          </button>
          <button
            role="tab"
            aria-selected={mode === "entity"}
            className={`${styles.modeTab} ${mode === "entity" ? styles.modeTabOn : ""}`}
            onClick={() => setMode("entity")}
            disabled={running}
          >
            Rewind an entity
          </button>
        </div>

        <textarea
          id="claim"
          className={styles.textarea}
          value={claim}
          onChange={(e) => { setClaim(e.target.value); setPicked(null); setPickedEntity(null); }}
          placeholder={mode === "claim"
            ? "Visa is purchasing BioCatch for $2.4 billion."
            : "Pick an entity from Geo below — or paste a bio, a role, any stored text…"}
          disabled={running}
        />

        <div className={styles.controls}>
          {mode === "claim" && (
            <>
              <input
                aria-label="Story date (optional)"
                type="date"
                className={styles.input}
                value={date}
                onChange={(e) => setDate(e.target.value)}
                disabled={running || Boolean(picked)}
              />
              <ClaimPicker onPick={pick} disabled={running} />
            </>
          )}
          {mode === "entity" && (
            <EntityPicker
              onPick={(h) => { setPickedEntity(h); setClaim(h.name); }}
              disabled={running}
            />
          )}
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
            {running
              ? mode === "entity" ? "Rewinding…" : "Checking…"
              : mode === "entity" ? "Rewind" : "Check claim"}
          </button>
        </div>
      </div>

      <p className={styles.hint}>
        {mode === "claim"
          ? "Works best on one self-contained fact, with names spelled out. A check takes about a minute."
          : pickedEntity
            ? `Checking Geo entity “${pickedEntity.name}” (${pickedEntity.types.join(", ") || "untyped"}). A rewind takes about a minute.`
            : "Pick an entity from the search results, or paste at least a sentence or two of text to check."}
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
      {rewindReport && <RewindView report={rewindReport} />}
    </main>
  );
}

/* Rewind ─────────────────────────────────────────────────────────────────── */

/** The rewind vocabulary on the claim page's palette: outdated is amber, not
 *  red — was true, superseded is the tool's headline finding, not a failure. */
const REWIND_VERDICT_CLASS: Record<string, string> = {
  accurate: styles.supported, outdated: styles.mixed,
  wrong: styles.opposed, unverifiable: styles.unverifiable,
};

const REWIND_STANCE_CLASS: Record<string, string> = {
  confirms: styles.supported, contradicts: styles.opposed,
  supersedes: styles.mixed, context: styles.unverifiable,
};

function RewindView({ report }: { report: RewindReport }) {
  // Zero-count buckets are noise ("0 wrong" says nothing) — the tally shows
  // only what was actually found, colour-keyed like the verdict pills.
  const buckets = rewindBuckets(report.tally);

  return (
    <div className={styles.result}>
      <div className={styles.verdictCard}>
        <div className={styles.rwTally}>
          {buckets.map(([label, n, cls]) => (
            <span key={label} className={cls}>{n} {label}</span>
          ))}
        </div>
        <div className={styles.verdictMeaning}>
          {report.entity.name}
          {report.entity.types.length ? ` (${report.entity.types.join(", ")})` : ""} —{" "}
          {report.facts.length} stored fact{report.facts.length === 1 ? "" : "s"} checked{" "}
          {report.checked_at}.
          {report.quote_integrity?.shown
            ? ` ${report.quote_integrity.shown} quote${report.quote_integrity.shown === 1 ? "" : "s"}, all verbatim from their sources.`
            : ""}
          {report.note ? ` ${report.note}` : ""}
        </div>
      </div>
      <RewindHistory entityId={report.entity.id} />
      {report.facts.map((f, i) => <RewindFactCard key={i} fact={f} />)}
    </div>
  );
}

/** How this entity's rewinds have gone over time, out of the Neo4j graph —
 *  the run that just finished is already the top row. Pasted-text rewinds
 *  have no entity and no graph record, so the panel simply isn't there. */
function RewindHistory({ entityId }: { entityId: string | null }) {
  const record = useTrackRecord(entityId ? `entity=${entityId}` : null);
  const rewinds = record?.entity?.rewinds ?? [];
  if (rewinds.length === 0) return null;

  return (
    <div className={styles.priorChecks}>
      <div className={styles.priorHead}>Rewind history · Neo4j graph</div>
      {rewinds.slice(0, 6).map((w, i) => (
        <div key={i} className={styles.priorRow}>
          <span className={styles.graphDate}>
            {w.date?.slice(0, 10)}{i === 0 ? " — this run" : ""}
          </span>
          <span className={styles.graphTallyRow}>
            {rewindBuckets(w).map(([label, n, cls]) => (
              <span key={label} className={cls}>{n} {label}</span>
            ))}
          </span>
        </div>
      ))}
      <p className={styles.speakerNote}>
        Every rewind this tool runs is written to our Neo4j track-record graph —
        this is the entity&rsquo;s record so far.
      </p>
    </div>
  );
}

function RewindFactCard({ fact }: { fact: RewindFact }) {
  const sources = fact.sources.filter((s) => s.stance !== "context");
  const edge = fact.verdict === "accurate" ? styles.sourceSupporting
    : fact.verdict === "unverifiable" ? styles.sourceContext : styles.sourceOpposing;
  // "description (role)" facts repeat the whole statement as their stored
  // value — showing both prints the same sentence twice.
  const storedRepeatsProperty = fact.stored === fact.statement && fact.property.startsWith("description");

  return (
    <div className={`${styles.source} ${edge}`}>
      <div className={styles.rwHead}>
        <span className={`${styles.rwVerdict} ${REWIND_VERDICT_CLASS[fact.verdict] ?? ""}`}>
          {fact.verdict}
        </span>
        <span className={styles.rwProp}>{fact.property}</span>
        {!storedRepeatsProperty && <span className={styles.rwStored}>{fact.stored}</span>}
      </div>
      {storedRepeatsProperty && <div className={styles.rwStored}>{fact.stored}</div>}
      {fact.rationale && <p className={styles.rwWhy}>{fact.rationale}</p>}
      {fact.proposed_fix && (
        <div className={styles.correction}>
          <span className={styles.correctionTag}>Propose</span> {fact.proposed_fix}
        </div>
      )}
      {sources.length > 0 && (
        <div className={styles.rwSources}>
          {sources.map((s) => (
            <div key={s.url}>
              <div className={styles.rwSrcTop}>
                <span className={`${styles.rwStance} ${REWIND_STANCE_CLASS[s.stance] ?? ""}`}>
                  {s.stance}
                </span>
                <a href={s.url} target="_blank" rel="noreferrer">{s.title ?? hostOf(s.url)}</a>
                <span className={styles.rwMeta}>
                  {hostOf(s.url)}
                  {s.date ? ` · ${s.date.slice(0, 10)}` : ""}
                  {s.outlet?.reliability?.label ? ` · rated ${s.outlet.reliability.label}` : ""}
                </span>
              </div>
              {/* Deep-linkable now that the quote is the page's own text —
                  a text fragment only highlights characters that exist. */}
              {s.quote && (
                <a
                  className={styles.rwQuote}
                  href={quoteLink(s.url, s.quote)}
                  target="_blank"
                  rel="noreferrer"
                  title={s.quote_repaired
                    ? "The page's own sentence, matched to the judge's paraphrase of it"
                    : "Verified verbatim against the source text"}
                >
                  “{s.quote}”
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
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

/** The types the picker offers. Keys are resolved to live type ids on the
 *  server — the client never owns Geo ids. */
const ENTITY_KINDS = [
  { key: "person", label: "People" },
  { key: "project", label: "Projects" },
  { key: "company", label: "Companies" },
  { key: "all", label: "Everything" },
] as const;
type EntityKind = (typeof ENTITY_KINDS)[number]["key"];

const ENTITY_PAGE = 30;

/**
 * Load an entity without leaving the tool — the rewind twin of ClaimPicker.
 *
 * Browsable by type (newest first) because "search or nothing" hides what is
 * actually in Geo; "Everything" needs a search text, since all of Geo
 * newest-first is just whatever the pipelines published last.
 */
function EntityPicker({ onPick, disabled }: {
  onPick: (hit: GeoEntityHit) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<EntityKind>("person");
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<GeoEntityHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(true);
  const seq = useRef(0);
  const panelRef = useRef<HTMLDivElement>(null);

  const load = useCallback((text: string, kindKey: EntityKind, offset: number) => {
    if (!text && kindKey === "all") { setHits([]); setMore(false); setLoading(false); return; }
    const mine = ++seq.current;
    setLoading(true);
    fetch(`/api/rewind?q=${encodeURIComponent(text)}&type=${kindKey}&offset=${offset}&first=${ENTITY_PAGE}`)
      .then((r) => r.json())
      .then((d) => {
        if (mine !== seq.current) return;
        const page: GeoEntityHit[] = d.entities ?? [];
        setMore(Boolean(d.more));
        setHits((prev) => {
          if (offset === 0) return page;
          const seen = new Set(prev.map((e) => e.id));
          return [...prev, ...page.filter((e) => !seen.has(e.id))];
        });
      })
      .catch(() => { if (mine === seq.current) setMore(false); })
      .finally(() => { if (mine === seq.current) setLoading(false); });
  }, []);

  useEffect(() => {
    if (!open) return;
    const text = query.trim();
    const timer = setTimeout(() => load(text, kind, 0), text ? 300 : 0);
    return () => clearTimeout(timer);
  }, [open, query, kind, load]);

  function onScroll() {
    const el = panelRef.current;
    if (!el || loading || !more) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) load(query.trim(), kind, hits.length);
  }

  const searching = loading && hits.length === 0;
  const kindLabel = ENTITY_KINDS.find((k) => k.key === kind)?.label ?? "";

  return (
    <div
      className={styles.picker}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    >
      <input
        aria-label="Search entities on Geo"
        className={styles.input}
        placeholder="Search entities on Geo…"
        value={query}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
        disabled={disabled}
      />

      {open && (
        <div className={styles.pickerPanel} ref={panelRef} onScroll={onScroll}>
          <div className={styles.pickerHead}>
            <span className={styles.modeTabs}>
              {ENTITY_KINDS.map((k) => (
                <button
                  key={k.key}
                  type="button"
                  className={`${styles.modeTab} ${kind === k.key ? styles.modeTabOn : ""}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setKind(k.key)}
                >
                  {k.label}
                </button>
              ))}
            </span>
          </div>
          <div className={styles.pickerHead}>
            {searching ? "Searching Geo…"
              : query.trim() ? `Matches in Geo · ${hits.length}${more ? "+" : ""}`
                : kind === "all" ? "Type to search everything on Geo"
                  : `Latest ${kindLabel.toLowerCase()} on Geo`}
          </div>

          {hits.map((h) => (
            <button
              key={h.id}
              type="button"
              className={styles.pickerRow}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { onPick(h); setOpen(false); }}
            >
              <span className={styles.pickerClaim}>{h.name}</span>
              <span className={styles.pickerContext}>
                {h.types.join(", ") || "untyped"}
                {h.description ? ` — ${h.description.slice(0, 90)}` : ""}
              </span>
            </button>
          ))}

          {loading && hits.length > 0 && <div className={styles.pickerEnd}>Loading more…</div>}
          {!loading && !hits.length && (query.trim() || kind !== "all") && (
            <div className={styles.pickerEmpty}>Nothing on Geo matches that.</div>
          )}
          {!more && !loading && hits.length > 0 && (
            <div className={styles.pickerEnd}>{hits.length} loaded · search to narrow</div>
          )}
        </div>
      )}
    </div>
  );
}

function ReportView({ report }: { report: Report }) {
  const { verdict, engineVerdict, disagreement } = finalVerdict(report);

  // Alignment: press sources outside the space's accepted-source registry
  // leave the evidence groups entirely and get their own section below —
  // Armando's ask is that what judges is visibly HIS list, and what doesn't
  // judge says so out loud rather than sitting in the list looking counted.
  const aligned = (g: SourceStance[]) => g.filter((s) => s.notCounted !== NOT_ACCEPTED);
  const notAccepted = [...report.supporting, ...report.opposing].filter((s) => s.notCounted === NOT_ACCEPTED);

  // An opposed claim leads with what contradicts it; anything else leads with
  // what backs it up. The reader should meet the decisive evidence first.
  const supporting = <SourceGroup key="s" name="Supporting" kind="Supporting" sources={aligned(report.supporting)} />;
  const opposing = <SourceGroup key="o" name="Opposing" kind="Opposing" sources={aligned(report.opposing)} />;

  const sup = report.supporting.filter((x) => x.independent !== false && !x.notCounted).length;
  const opp = report.opposing.filter((x) => x.independent !== false && !x.notCounted).length;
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

        {/* Quote accuracy stated as a count, not a promise: every quote below
            survived a verbatim check against its own document, and what failed
            the check was repaired to the page's own sentence or removed. */}
        {report.quote_integrity && report.quote_integrity.shown > 0 && (
          <div className={styles.balanceLegend}>
            <span>
              {report.quote_integrity.shown} quote{report.quote_integrity.shown === 1 ? "" : "s"} — all verbatim from their sources
              {report.quote_integrity.repaired ? ` · ${report.quote_integrity.repaired} snapped to the page's own sentence` : ""}
              {report.quote_integrity.dropped ? ` · ${report.quote_integrity.dropped} removed (not found in the source)` : ""}
            </span>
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
          <div className={styles.priorHead}>Published and community comparisons</div>
          {report.fact_checks.slice(0, 6).map((f, i) => (
            <a key={`${f.url}-${f.providerId ?? i}`} className={styles.priorRow} href={f.url ?? "#"} target="_blank" rel="noreferrer">
              <span className={styles.priorRating}>{f.rating ?? "reviewed"}</span>
              <span>
                <strong>{f.publisher}</strong>
                <span className={styles.priorClaimant}> · {f.match === "exact" ? "same statement" : "related statement"}
                  {f.reviewKind && f.reviewKind !== "published" ? ` · ${f.reviewKind.replaceAll("_", " ")}` : ""}
                  {f.reviewDate ? ` · ${f.reviewDate.slice(0, 10)}` : " · publication date unknown"}
                  {f.foundVia?.length ? ` · found via ${f.foundVia.join(", ")}` : ""}
                </span>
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

      <IntegrationResults report={report} />
      <ReportDownloads report={report} />

      {/* Armando's discourse integrity, as far as it goes without a store of our
          own: what other fact-checkers have made of this speaker before. */}
      {report.speaker && (
        <div className={styles.speaker}>
          <div className={styles.priorHead}>Attributed to {report.speaker.name}</div>
          {report.speaker.error && <p className={styles.speakerNote}>History lookup incomplete: {report.speaker.error}</p>}
          {report.speaker.record_freshness && <p className={styles.speakerNote}>
            Archive last retrieved: {report.speaker.record_freshness.fetchedAt?.slice(0, 10) ?? "date unknown"}.
            {report.speaker.record_freshness.upstreamUpdatedAt && <> Upstream record dated {report.speaker.record_freshness.upstreamUpdatedAt.slice(0, 10)}.</>}
          </p>}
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

      <GraphRecordPanel report={report} />

      {verdict === "opposed" ? [opposing, supporting] : [supporting, opposing]}

      {notAccepted.length > 0 && (
        <section className={styles.contextSection}>
          <details className={styles.details}>
            <summary className={styles.summary}>
              Not accepted by the space
              <span className={styles.groupCount}>{notAccepted.length}</span>
            </summary>
            <p className={styles.detailsNote}>
              These outlets are not tagged &ldquo;Source accepted by the space&rdquo; in Geo.
              They are shown for completeness and are <strong>not used in judging</strong> the
              verdict — each card keeps the stance it took.
            </p>
            {sortSources(notAccepted).map((s) => (
              <SourceCard key={s.url} source={s} kind={s.stance === "opposing" ? "Opposing" : "Supporting"} />
            ))}
          </details>
        </section>
      )}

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
 * What our own database has seen before, as opposed to what the professionals
 * published: prior runs of this exact claim (the one just finished is already
 * the top row — it lands in the graph before the report ships), plus the
 * graph's whole record on the speaker. This is the Neo4j lane made visible.
 */
function GraphRecordPanel({ report }: { report: Report }) {
  const query = new URLSearchParams({ claim: report.claim });
  if (report.speaker?.name) query.set("speaker", report.speaker.name);
  const record = useTrackRecord(query.toString());
  if (!record) return null;

  const checks = record.claim?.checks ?? [];
  const ourVerdicts = record.speaker?.ourVerdicts ?? {};
  const rulings = record.speaker?.rulings ?? {};
  const ourTotal = sumOf(ourVerdicts);
  const rulingTotal = sumOf(rulings);

  return (
    <div className={styles.priorChecks}>
      <div className={styles.priorHead}>Our track record · Neo4j graph</div>
      {checks.length > 1 ? (
        <>
          <p className={styles.speakerLine}>
            This exact claim has been through the checker{" "}
            <strong>{checks.length}</strong> times:
          </p>
          {checks.slice(0, 6).map((k, i) => (
            <div key={i} className={styles.priorRow}>
              <span className={`${styles.graphVerdictWord} ${VERDICT_CLASS[k.verdict as Verdict] ?? styles.unverifiable}`}>
                {k.verdict ?? "unverifiable"}
              </span>
              <span className={styles.graphDate}>
                {k.date?.slice(0, 10)}{i === 0 ? " — this run" : ""}
              </span>
            </div>
          ))}
        </>
      ) : (
        <p className={styles.speakerLine}>
          First time through the checker — this verdict and its sources are now
          in the graph.
        </p>
      )}
      {record.speaker && (ourTotal > 0 || rulingTotal > 0) && (
        <p className={styles.speakerLine}>
          On {record.speaker.name}, the graph holds{" "}
          {ourTotal > 0 && (
            <>
              <strong>{ourTotal}</strong> claim{ourTotal === 1 ? "" : "s"} this tool
              checked ({mixOf(ourVerdicts, ["supported", "opposed", "mixed", "unverifiable"])})
            </>
          )}
          {ourTotal > 0 && rulingTotal > 0 && " and "}
          {rulingTotal > 0 && (
            <>
              <strong>{COMPACT.format(rulingTotal)}</strong> professional ruling{rulingTotal === 1 ? "" : "s"}
              {mixOf(rulings, ["false", "mixed", "true"]) && (
                <> ({mixOf(rulings, ["false", "mixed", "true"])} rated)</>
              )}
            </>
          )}
          .
        </p>
      )}
      <p className={styles.speakerNote}>
        Live from our Neo4j track-record graph — every check this tool runs is
        written there, alongside {COMPACT.format(record.stats?.rulings ?? 0)} seeded
        professional rulings.
      </p>
    </div>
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
        <a
          className={styles.quote}
          href={quoteLink(source.url, quote)}
          target="_blank"
          rel="noreferrer"
          title={source.quote_repaired
            ? "The page's own sentence, matched to the model's paraphrase of it"
            : "Verified verbatim against the source text"}
        >
          &ldquo;{quote}&rdquo;
          <span className={styles.verbatim}>verbatim ✓</span>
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
          {o?.accepted && (
            <span className={styles.flagGood} title="Tagged “Source accepted by the space” in Geo">
              accepted source
            </span>
          )}
          {o?.ifcnVerified && <span className={styles.flagGood}>IFCN fact-checker</span>}
          {o?.efcsnVerified && <span className={styles.flagGood}>EFCSN fact-checker</span>}
          {o?.blocklisted && <span className={styles.flagBad}>flagged unreliable</span>}
        </div>
      )}
    </div>
  );
}
