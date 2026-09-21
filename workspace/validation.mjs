export const GEO_ID = /^[0-9a-f]{32}$/;
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TYPES = Object.freeze({
  person: "7ed45f2bc48b419e8e4664d5ff680b0d",
  project: "484a18c5030a499cb0f2ef588ff16d50",
  company: "e059a29e6f6b437bbc15c7983d078c0d",
  claim: "96f859efa1ca4b229372c86ad58b694b",
});

export function inputError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
export function plainBody(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw inputError("Expected a JSON object.");
  return value;
}
export function validDate(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function publicUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const u = new URL(value);
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password)
      return null;
    if (
      !u.hostname.includes(".") ||
      /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(
        u.hostname,
      )
    )
      return null;
    u.hash = "";
    return u.href;
  } catch {
    return null;
  }
}
export function rewindInput(value) {
  const body = plainBody(value);
  const kind = body.kind ?? "person";
  if (!["person", "project", "claim"].includes(kind))
    throw inputError("Choose a person, project or claim.");
  if (body.entityId != null && !GEO_ID.test(body.entityId))
    throw inputError("Invalid Geo entity ID.");
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (
    !body.entityId &&
    (text.length < (kind === "claim" ? 15 : 40) || text.length > 8000)
  ) {
    throw inputError(
      kind === "claim"
        ? "Enter a factual statement between 15 and 8,000 characters."
        : "Select a Geo record or enter 40–8,000 characters to review.",
    );
  }
  return { kind, ...(body.entityId ? { entityId: body.entityId } : { text }) };
}
