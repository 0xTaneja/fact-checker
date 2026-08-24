// How a source is named, ordered and linked.
//
// These are properties of the evidence rather than of any one view, so they
// live in one module that the CLI, the pipeline and the browser all read. That
// last one is why this file has no Node or network imports: the client bundle
// pulls it in directly, and anything reaching for `undici` here would drag the
// whole fact-checker into the browser.

export const host = (u) => {
  try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; }
};

export function modality(u) {
  const h = host(u);
  if (/(^|\.)x\.com$|twitter\.com$/.test(h)) return "x-post";
  if (/reddit\.com$/.test(h)) return "forum";
  if (/medium\.com$|substack\.com$|wordpress\.|blogspot\.|github\.io$|mirror\.xyz$/.test(h)) return "blog";
  if (/\.gov$|\.mil$|europa\.eu$|\.courts\.|courtlistener\.com$|federalregister\.gov$/.test(h)) return "official";
  return "web";
}

/** Reader-facing name for a source's kind. Says what the source IS, not which
 *  search arm happened to find it. */
const TYPE_LABEL = {
  official: "Official",
  web: "News",
  blog: "Blog",
  forum: "Forum",
  "x-post": "Post",
};

/** Evidentiary order: official documents first, individual posts last. */
const TYPE_ORDER = ["official", "web", "blog", "forum", "x-post"];

export function sourceType(url) {
  const key = modality(url);
  const rank = TYPE_ORDER.indexOf(key);
  return { key, label: TYPE_LABEL[key] ?? "News", rank: rank === -1 ? TYPE_ORDER.length : rank };
}

/**
 * Strongest source first.
 *
 * `score` is the ranking the pipeline worked out before reading anything — what
 * kind of source it is, what the outlet is, how much of the web links to it,
 * how close to the event it published. It replaced a hand-rolled ordering here
 * that could only see the source's kind, and it is the same number that decided
 * the order things were read in, so the page and the run agree.
 *
 * The fallbacks matter for posts, which the ranking scores alike: among those,
 * the account with the most standing leads, then the newest.
 */
export function sortSources(sources) {
  return [...sources].sort((a, b) =>
    (b.score ?? 0) - (a.score ?? 0) ||
    sourceType(a.url).rank - sourceType(b.url).rank ||
    (b.authority?.score ?? 0) - (a.authority?.score ?? 0) ||
    String(b.date ?? "").localeCompare(String(a.date ?? "")),
  );
}

/** Short label for a post's standing, or null for non-post sources. */
export function authorityLabel(source) {
  const tier = source?.authority?.tier;
  if (tier === "authoritative") return "Authoritative";
  if (tier === "notable") return "Not authoritative";
  return null;
}

const compact = (n) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`
    : n >= 1_000 ? `${Math.round(n / 1000)}K`
      : String(n);

/** Compact reach, e.g. 61712 → "62K followers". */
export function formatFollowers(n) {
  return !n || n <= 0 ? null : `${compact(n)} followers`;
}

/**
 * How far a post reaches, in the units its platform actually uses: followers on
 * X, upvotes on Reddit. Returns null when there is nothing to report — the
 * SERP fallback path knows neither.
 */
export function formatReach(account) {
  if (!account) return null;
  if (account.kind === "reddit") {
    return account.score == null ? null : `${compact(account.score)} upvotes`;
  }
  return formatFollowers(account.followers);
}

/**
 * Link that lands on the quoted sentence inside the source article.
 *
 * Uses a text fragment, so a browser that supports it scrolls to and highlights
 * the quote while one that doesn't simply opens the page — this can never be
 * worse than a plain link. Only a short prefix of the quote is used: a longer
 * fragment has more opportunities to disagree with the page's own whitespace,
 * and a fragment that disagrees anywhere matches nothing at all. X posts are
 * skipped because x.com renders in JS, where a fragment never matches.
 */
export function quoteLink(url, quote) {
  if (!quote || quote === "null") return url;
  if (/(^|\.)x\.com$|twitter\.com$/.test(host(url))) return url;
  const prefix = String(quote).trim().split(/\s+/).slice(0, 8).join(" ");
  if (prefix.length < 20) return url;
  // `-` and `,` are syntax inside a text fragment, so they must not survive raw.
  const encoded = encodeURIComponent(prefix).replace(/-/g, "%2D").replace(/,/g, "%2C");
  return `${url}${url.includes("#") ? "" : "#"}:~:text=${encoded}`;
}

/**
 * The verdict word for a claim the evidence contradicts used to be "refuted".
 * It is "opposed" now, matching the claim ontology and the section of sources
 * that produced it. Reports saved before the rename still say the old word, so
 * anything reading historical results normalises through here rather than
 * comparing against both spellings in five places.
 */
export const normalizeVerdict = (v) => (v === "refuted" ? "opposed" : v);

/** The notCounted reason carried by press sources outside the space's
 *  accepted-source registry — the report UI groups these into their own
 *  "Not accepted by the space" section, shown but never judging. */
export const NOT_ACCEPTED = "not a space-accepted source";

/**
 * The single verdict shown to a reader.
 *
 * The evidence arm wins: the sources listed beneath the verdict are exactly
 * what produced it, so it is the only one the page can justify. Showing the
 * engine's verdict instead would let a headline read "supported" above six
 * opposing sources — which is what happened on 4 of the 25 probe claims. The
 * engine's independent read survives as a disagreement marker, not as a second
 * verdict competing with the first.
 */
export function finalVerdict(report) {
  return {
    verdict: report.evidence_verdict,
    engineVerdict: report.engine?.verdict ?? null,
    disagreement: Boolean(report.disagreement),
  };
}

/**
 * One line per rater, for the trust-pill hover: every opinion under its own
 * name, never averaged. The order is the order they earn trust — published
 * human raters first, community consensus, then the LLM-origin estimates,
 * each labelled as what it is.
 */
export function raterLines(outlet) {
  const lines = [];
  for (const r of outlet?.raters ?? []) {
    if (r.key === "mbfc") {
      lines.push(r.kind === "reliability" ? `MBFC: ${r.label} (${r.value}/100)` : `MBFC bias: ${r.label}`);
    } else if (r.key === "allsides") {
      lines.push(`AllSides: ${r.label}${r.split ? " — desks differ" : ""}`);
    } else if (r.key === "adfontes") {
      const bias = r.biasLabel ? ` · bias ${r.biasLabel} (${r.bias > 0 ? "+" : ""}${r.bias} of ±42)` : "";
      lines.push(`Ad Fontes: ${r.label} (${r.raw}/64)${bias}`);
    } else if (r.key === "wikipedia_rsp") {
      lines.push(`Wikipedia editors: ${r.label}${r.split ? " — split decision" : ""}`);
    } else if (r.key === "verity_llm") {
      lines.push(`Verity (LLM estimate): left-right ${r.lr}/5 · establishment ${r.cp}/5 · from ${r.n} stories`);
    } else if (r.key === "scope_selfhosted") {
      const bias = r.bias != null ? ` · bias ${r.bias > 0 ? "+" : ""}${r.bias} of ±10` : "";
      lines.push(`SCOPE (our own profile): reliability ${r.value ?? "?"}/100${bias}`);
    }
  }
  return lines;
}
