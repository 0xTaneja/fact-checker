"use client";
import type { About, Report, SourceStance } from "../../pipeline.mjs";
import type { RewindFact } from "../../rewind.mjs";
import { countedEvidence } from "../../source-policy.mjs";
import {
  authorityLabel,
  formatFollowers,
  formatReach,
  quoteLink,
  raterLines,
  sortSources,
  sourceType,
} from "../../presentation.mjs";
import styles from "../page.module.css";
type SourceKind = "Supporting" | "Opposing" | "Context";
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};
const RELIABILITY_CLASS: Record<string, string> = {
  High: styles.trustHigh,
  Medium: styles.trustMedium,
  Low: styles.trustLow,
};
const BIAS_LABEL: Record<string, string> = {
  left: "Left",
  "lean-left": "Leans left",
  center: "Center",
  "lean-right": "Leans right",
  right: "Right",
  fringe: "Fringe",
  satire: "Satire",
};
const REWIND_VERDICT_CLASS: Record<string, string> = {
  accurate: styles.supported,
  outdated: styles.mixed,
  wrong: styles.opposed,
  unverifiable: styles.unverifiable,
};

const REWIND_STANCE_CLASS: Record<string, string> = {
  confirms: styles.supported,
  contradicts: styles.opposed,
  supersedes: styles.mixed,
  context: styles.unverifiable,
};

export function RewindFactCard({ fact }: { fact: RewindFact }) {
  const sources = fact.sources.filter((s) => s.stance !== "context");
  const edge =
    fact.verdict === "accurate"
      ? styles.sourceSupporting
      : fact.verdict === "unverifiable"
        ? styles.sourceContext
        : styles.sourceOpposing;
  // "description (role)" facts repeat the whole statement as their stored
  // value — showing both prints the same sentence twice.
  const storedRepeatsProperty =
    fact.stored === fact.statement && fact.property.startsWith("description");

  return (
    <div className={`${styles.source} ${edge}`}>
      <div className={styles.rwHead}>
        <span
          className={`${styles.rwVerdict} ${REWIND_VERDICT_CLASS[fact.verdict] ?? ""}`}
        >
          {fact.verdict}
        </span>
        <span className={styles.rwProp}>{fact.property}</span>
        {!storedRepeatsProperty && (
          <span className={styles.rwStored}>{fact.stored}</span>
        )}
      </div>
      {storedRepeatsProperty && (
        <div className={styles.rwStored}>{fact.stored}</div>
      )}
      {fact.rationale && <p className={styles.rwWhy}>{fact.rationale}</p>}
      {fact.proposed_fix && (
        <div className={styles.correction}>
          <span className={styles.correctionTag}>Propose</span>{" "}
          {fact.proposed_fix}
        </div>
      )}
      {sources.length > 0 && (
        <div className={styles.rwSources}>
          {sources.map((s) => (
            <div key={s.url}>
              <div className={styles.rwSrcTop}>
                <span
                  className={`${styles.rwStance} ${REWIND_STANCE_CLASS[s.stance] ?? ""}`}
                >
                  {s.stance}
                </span>
                <a href={s.url} target="_blank" rel="noreferrer">
                  {s.title ?? hostOf(s.url)}
                </a>
                <span className={styles.rwMeta}>
                  {hostOf(s.url)}
                  {s.date ? ` · ${s.date.slice(0, 10)}` : ""}
                  {s.outlet?.reliability?.label
                    ? ` · rated ${s.outlet.reliability.label}`
                    : ""}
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
                  title={
                    s.quote_repaired
                      ? "The page's own sentence, matched to the judge's paraphrase of it"
                      : "Verified verbatim against the source text"
                  }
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

export function AboutBlock({
  about,
  report,
}: {
  about: About;
  report: Report;
}) {
  const counting = (g: SourceStance[]) => g.filter(countedEvidence).length;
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
          {about.incident && (
            <>
              This is a <strong>{about.incident}</strong>
            </>
          )}
          {about.incident && about.product ? (
            ", concerning "
          ) : about.product ? (
            <>This concerns </>
          ) : null}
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
                  {e.kind && (
                    <span className={styles.involvedKind}>{e.kind}</span>
                  )}
                </div>
                {e.role && <p className={styles.involvedRole}>{e.role}</p>}
                <div className={styles.involvedLinks}>
                  {e.site && (
                    <a
                      className={styles.involvedLink}
                      href={e.site}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Official site
                    </a>
                  )}
                  {e.x && (
                    <a
                      className={styles.involvedLink}
                      href={e.x.url}
                      target="_blank"
                      rel="noreferrer"
                    >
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
                    <a
                      className={styles.involvedLink}
                      href={e.statement.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Their page on this
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
          <p className={styles.detailsNote}>
            Primary pages from the parties themselves. Useful for understanding
            what happened, and not counted as evidence: each has an interest in
            it.
          </p>
        </>
      )}
    </div>
  );
}

export function SourceGroup({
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

  const tone = {
    Supporting: styles.supported,
    Opposing: styles.opposed,
    Context: "",
  }[kind];

  // Sources that carry someone else's report are folded away. They are exactly
  // the ones that make a long list long and exactly the ones that do not count
  // toward the verdict, so collapsing them leaves every piece of evidence on
  // screen rather than cutting the list at an arbitrary number.
  const ranked = sortSources(sources);
  const independent = ranked.filter((s) => s.independent !== false);
  const repeats = ranked.filter((s) => s.independent === false);
  // The same test the verdict applies, so the header cannot say a number the
  // headline disagrees with.
  const counted = independent.filter(countedEvidence).length;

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

      {independent.map((s) => (
        <SourceCard key={s.url} source={s} kind={kind} />
      ))}

      {repeats.length > 0 && (
        <details className={styles.repeats}>
          <summary className={styles.repeatsHead}>
            {repeats.length} more carrying the same report
            {repeats.length === 1 ? "" : "s"}
          </summary>
          {repeats.map((s) => (
            <SourceCard key={s.url} source={s} kind={kind} />
          ))}
        </details>
      )}
    </div>
  );
}

export function SourceCard({
  source,
  kind,
}: {
  source: SourceStance;
  kind: SourceKind;
}) {
  const quote = source.quote && source.quote !== "null" ? source.quote : null;
  const related =
    source.related && source.related !== "null" ? source.related : null;
  const standing = authorityLabel(source);
  const reach = formatReach(source.account);
  const o = source.outlet;
  // Every rater's opinion, one per line, shown on hover of either pill. The
  // pills keep saying one thing; the hover is where the dissent lives until
  // the UI revamp gives it real estate.
  const raters = raterLines(o);
  const ratersTitle =
    raters.length > 1 ? `All raters:\n${raters.join("\n")}` : "";

  return (
    <div
      className={`${styles.source} ${
        {
          Supporting: styles.sourceSupporting,
          Opposing: styles.sourceOpposing,
          Context: styles.sourceContext,
        }[kind]
      }`}
    >
      {/* Who published it, set above and smaller than the headline so the
          headline still leads the card. */}
      <div className={styles.identity}>
        <span className={styles.identityHost}>{hostOf(source.url)}</span>
        <span className={styles.dot}>·</span>
        <span>{sourceType(source.url).label}</span>
        {reach && (
          <>
            <span className={styles.dot}>·</span>
            <span>{reach}</span>
          </>
        )}
        {source.account?.location && (
          <>
            <span className={styles.dot}>·</span>
            <span>{source.account.location}</span>
          </>
        )}
        {source.date && (
          <>
            <span className={styles.dot}>·</span>
            <span>{String(source.date).slice(0, 10)}</span>
          </>
        )}
      </div>

      <a
        className={styles.sourceTitle}
        href={source.url}
        target="_blank"
        rel="noreferrer"
      >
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
          title={
            source.quote_repaired
              ? "The page's own sentence, matched to the model's paraphrase of it"
              : "Verified verbatim against the source text"
          }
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
        <a
          className={styles.related}
          href={quoteLink(source.url, related)}
          target="_blank"
          rel="noreferrer"
        >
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
          <span className={styles.correctionTag}>
            Correction on this article
          </span>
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
                  ? // Said plainly: the headline matches, we did not open it.
                    `Carries ${source.duplicateOf}'s report — not read separately, not counted.`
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
                  : o.reliability.why.join(" · ") ||
                    "Worked out from the outlet's own site",
                ratersTitle,
              ]
                .filter(Boolean)
                .join("\n\n")}
            >
              {o.reliability.label} reliability
              {o.reliability.basis === "computed" && (
                <span className={styles.est}>est</span>
              )}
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
                ]
                  .filter(Boolean)
                  .join("\n\n")}
              >
                {BIAS_LABEL[o.bias.label] ?? o.bias.label}
                {o.bias.basis === "estimated" && (
                  <span className={styles.est}>est</span>
                )}
              </span>
            </>
          )}
          {/* One rater says High while another says Low. Surfaced, not
              averaged — hovering lists every opinion by name. */}
          {o?.ratersDisagree && (
            <span
              className={styles.flagWarn}
              title={ratersTitle || raters.join("\n")}
            >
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
            <span
              className={styles.flagGood}
              title="Approved through Geo’s accepted-source tags or news-worker’s source configuration"
            >
              accepted source
            </span>
          )}
          {o?.ifcnVerified && (
            <span className={styles.flagGood}>IFCN fact-checker</span>
          )}
          {o?.efcsnVerified && (
            <span className={styles.flagGood}>EFCSN fact-checker</span>
          )}
          {o?.blocklisted && (
            <span className={styles.flagBad}>flagged unreliable</span>
          )}
        </div>
      )}
    </div>
  );
}
