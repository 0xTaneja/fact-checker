// Comparison semantics are kept outside JSX so related claims can never be
// accidentally promoted to verdicts on the submitted statement.
export function googleComparison(report) {
  const reviews = (report.fact_checks ?? []).filter(
    (r) => r.providerId === "google" || r.foundVia?.includes("google"),
  );
  const exact = reviews.filter((r) => r.match === "exact");
  const status = report.fact_check_statuses?.find(
    (s) => s.provider === "google",
  );
  return {
    exact,
    related: reviews.filter((r) => r.match !== "exact"),
    status: status?.status ?? "not_run",
  };
}
export function providerComparison(report, provider) {
  const result = report.provider_assessments?.find(
    (r) => r.provider === provider,
  );
  const assessments = result?.assessments ?? [];
  return {
    status: result?.status ?? "not_run",
    exact: assessments.filter((a) => a.claimMatch === "exact"),
    related: assessments.filter((a) => a.claimMatch !== "exact"),
  };
}
export const comparisonStatus = (status) =>
  ({
    needs_key: "Key needed",
    disabled: "Not enabled",
    not_run: "Not run",
    error: "Unavailable",
    timeout: "Timed out",
    pending: "Still processing",
    no_match: "No match found",
    ok: "No exact match",
    success: "No exact match",
    completed: "No exact match",
    quota_exhausted: "Quota reached",
  })[status] ?? String(status).replaceAll("_", " ");
