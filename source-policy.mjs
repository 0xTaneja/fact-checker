// Shared, browser-safe source acceptance and evidence rules.
export function sourceHost(url) {
  try {
    const u = new URL(url);
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password)
      return null;
    return u.hostname
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/\.$/, "");
  } catch {
    return null;
  }
}
// Matches news-worker/lib/trusted-sources.ts, including parent/subdomains.
export const sameSourceHost = (a, b) =>
  Boolean(a && b) && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
export function acceptedSource(url, registry) {
  const h = sourceHost(url);
  if (!h || !registry) return false;
  if (["x.com", "twitter.com"].some((d) => sameSourceHost(h, d))) {
    const handle = new URL(url).pathname
      .split("/")
      .filter(Boolean)[0]
      ?.toLowerCase();
    return Boolean(handle && registry.persons?.has(handle));
  }
  return [...registry.domains].some((d) => sameSourceHost(h, d));
}
export function countedEvidence(source) {
  return (
    ["supporting", "opposing"].includes(source.stance) &&
    source.independent !== false &&
    !source.notCounted &&
    Boolean(source.quote && source.quote !== "null") &&
    source.outlet?.accepted !== false
  );
}
export function exclusionReason(source) {
  if (source.notIndependent) return source.notIndependent;
  if (source.independent === false)
    return source.duplicateOf
      ? `Repeated coverage from ${source.duplicateOf}`
      : "Not independent evidence";
  if (source.notCounted) return source.notCounted;
  if (!["supporting", "opposing"].includes(source.stance))
    return "Background or unrelated material";
  if (!source.quote || source.quote === "null")
    return "No verified evidential quote";
  if (source.outlet?.accepted === false)
    return "Not in the approved-source list";
  return null;
}
