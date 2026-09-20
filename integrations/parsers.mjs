import { publicUrl } from "./http.mjs";
import { normalizeReview, unpackReviews } from "./reviews.mjs";

export const decode = (s) => String(s ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => { const x = parseInt(n, 16); return x <= 0x10ffff ? String.fromCodePoint(x) : ""; })
  .replace(/&#(\d+);/g, (_, n) => +n <= 0x10ffff ? String.fromCodePoint(+n) : "")
  .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
export const plain = (s) => decode(s).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
export const domain = (s) => { try { return new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; } };
export function links(html, base) {
  return [...String(html).matchAll(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)].flatMap((m) => {
    try { const url = publicUrl(new URL(decode(m[2]), base).href); return url ? [{ url, text: plain(m[3]) }] : []; } catch { return []; }
  });
}

export function parseCsv(text) {
  const rows = []; let row = [], field = "", quoted = false;
  text = String(text).replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted;
    } else if (c === "," && !quoted) { row.push(field); field = ""; }
    else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); if (row.some((x) => x.trim())) rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (quoted) throw new Error("Unterminated quoted CSV field");
  if (field || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift();
  if (!header?.length) throw new Error("Missing CSV header");
  return rows.map((cells) => Object.fromEntries(header.map((key, i) => [key, cells[i] ?? ""])));
}

export function parseDataset(text, provider) {
  const input = text.trim().replace(/^\uFEFF/, "");
  let data;
  if (input.startsWith("[") || input.startsWith("{")) {
    try { data = JSON.parse(input); } catch { data = input.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line)); }
  } else data = parseCsv(input);
  return unpackReviews(data, provider);
}

export function claimReviewsFromHtml(html, provider) {
  const reviews = [];
  for (const m of String(html).matchAll(/<script\b[^>]*type\s*=\s*['"]application\/ld\+json['"][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { reviews.push(...unpackReviews(JSON.parse(m[1]), provider)); } catch { /* malformed unrelated JSON-LD is not a ruling */ }
  }
  return reviews;
}

// Check Your Fact now links older fact-checks hosted by its parent. These
// pages use NewsArticle metadata plus a labelled Verdict paragraph, rather
// than ClaimReview. Require both and preserve the actual hosting publisher.
export function parseCheckYourFact(html, url) {
  const structured = claimReviewsFromHtml(html, "checkyourfact");
  if (structured.length) return structured;
  if (!["checkyourfact.com", "dailycaller.com"].includes(domain(url))) return [];
  const headline = plain(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1]);
  if (!/^FACT CHECK:/i.test(headline)) return [];
  const paragraphs = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => plain(m[1]));
  const verdictIndex = paragraphs.findIndex((p) => /^Verdict:\s*\S/i.test(p) && p.length < 100);
  if (verdictIndex < 0) return [];
  const objects = [];
  const visit = (v) => { if (Array.isArray(v)) v.forEach(visit); else if (v && typeof v === "object") {
    if (v["@type"] === "NewsArticle") objects.push(v);
    if (v["@graph"]) visit(v["@graph"]);
  } };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*['"]application\/ld\+json['"][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(m[1])); } catch { /* an unrelated script is not metadata */ }
  }
  const article = objects.find((a) => /^FACT CHECK:/i.test(a.headline ?? ""));
  if (!article) return [];
  const row = normalizeReview({ claim: headline.replace(/^FACT CHECK:\s*/i, ""), url, title: headline,
    publisher: article.publisher?.name ?? domain(url), publisherSite: new URL(url).origin,
    rating: paragraphs[verdictIndex].replace(/^Verdict:\s*/i, ""), reviewDate: article.datePublished,
    explanation: paragraphs[verdictIndex + 1] || null }, "checkyourfact");
  return row ? [{ ...row, linkedBy: "https://checkyourfact.com/", metadataKind: "NewsArticle with labelled verdict" }] : [];
}

export function parseFeed(xml) {
  if (!/<(?:rss|feed)\b/i.test(xml)) throw new Error("Expected RSS or Atom feed");
  const tag = (s, name) => new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, "i").exec(s)?.[1];
  return [...xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(([, , body]) => {
    const link = tag(body, "link") || /<link\b[^>]*href=["']([^"']+)["']/i.exec(body)?.[1];
    return { url: publicUrl(decode(link)), title: plain(tag(body, "title")), date: tag(body, "pubDate") ?? tag(body, "published"),
      content: decode(tag(body, "content:encoded") ?? tag(body, "description") ?? tag(body, "content") ?? "") };
  }).filter((r) => r.url);
}

export function parseIfcn(data) {
  if (!Array.isArray(data.organizations)) throw new Error("IFCN organizations array missing");
  return data.organizations.flatMap((o) => {
    const site = o.organization_owner?.website?.trim();
    const d = site && domain(site);
    if (!d?.includes(".")) return [];
    const verified = o.signatory_status === "Verified Signatory" && o.expired === false;
    return [{ domain: d, name: o.name?.trim(), credential: "ifcn", status: verified ? "verified" : "expired",
      validFrom: o.signatory_status_approval_date ?? null, validUntil: o.expires_at ?? null,
      sourceUrl: `https://ifcncodeofprinciples.poynter.org/profile/${o.slug}` }];
  });
}

export function parseEfcsnProfile(html, url, now = Date.now()) {
  const website = /Website:\s*<\/span>\s*<a\b[^>]*href="([^"]+)"/i.exec(html)?.[1];
  const validUntilText = plain(/Valid Until:\s*<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/i.exec(html)?.[1] ?? "");
  const until = Date.parse(validUntilText);
  if (!website || !Number.isFinite(until)) throw new Error("EFCSN profile is missing its website or validity date");
  return { domain: domain(website), name: plain(/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? domain(website)), credential: "efcsn",
    status: until + 86400000 > now ? "verified" : "expired", validUntil: new Date(until).toISOString().slice(0, 10), sourceUrl: url };
}

export function parseDuke(html) {
  const records = new Map();
  for (const m of html.matchAll(/mapdata\d+\s*=\s*"([A-Za-z0-9+/=]+)"/g)) {
    const map = JSON.parse(Buffer.from(m[1], "base64").toString());
    for (const place of map.places ?? []) {
      const fields = place.location?.extra_fields ?? {};
      const url = publicUrl(decode(fields.url));
      if (!url) continue;
      records.set(String(place.id), { id: String(place.id), name: plain(place.title), domain: domain(url), url,
        country: place.location?.country ?? null, city: place.location?.city ?? null,
        status: /^active$/i.test(fields.active) ? "active" : "inactive", scope: "unknown", sourceUrl: "https://reporterslab.org/fact-checking/" });
    }
  }
  if (!records.size) throw new Error("Duke directory map data was not found");
  return [...records.values()];
}

export function parseGigafact(rows, organizations = []) {
  if (!Array.isArray(rows)) throw new Error("Expected Gigafact fact-brief array");
  const orgs = new Map(organizations.map((o) => [o.id, plain(o.title?.rendered)]));
  return rows.flatMap((r) => {
    if (r.type !== "giga-fact-brief" || r.status !== "publish" || !["yes", "no"].includes(r.meta?.answer)) return [];
    const url = publicUrl(r.meta.canonical_url) || publicUrl(r.link);
    const review = normalizeReview({ id: r.id, claim: plain(r.title?.rendered), url,
      publisher: orgs.get(r.meta.organization_id) || r.meta.author_name || "Gigafact publisher",
      publisherSite: url ? new URL(url).origin : null, claimant: r.meta.claimant, rating: r.meta.answer,
      reviewDate: r.date_gmt ? `${r.date_gmt}Z` : r.date,
      explanation: plain(r.meta.content), appearances: [r.meta.original_claim_url].filter(Boolean) }, "gigafact");
    return review ? [{ ...review, scope: r.meta.is_national ? "national" : "unknown", syndicationUrl: r.link }] : [];
  });
}
