// Armando's workbook is the inventory. Capabilities have different contracts:
// a publisher credential, a previous ruling and an automated opinion are never
// interchangeable votes about whether a claim is true.
export const SOLUTIONS = [
  { id: "google", name: "Google Fact Check Tools", kind: "rulings", keys: ["FACTCHECK_API_KEY"], url: "https://developers.google.com/fact-check/tools/api" },
  { id: "insights", name: "Fact-Check Insights", kind: "dataset", keys: ["FACTCHECK_INSIGHTS_FILE", "FACTCHECK_INSIGHTS_URL"], url: "https://www.factcheckinsights.org/download" },
  { id: "claimreview", name: "ClaimReview", kind: "export", keys: [], url: "https://schema.org/ClaimReview" },
  { id: "veritier", name: "Veritier", kind: "assessment", keys: ["VERITIER_API_KEY"], url: "https://veritier.ai/docs" },
  { id: "lenz", name: "Lenz", kind: "assessment", keys: ["LENZ_API_KEY"], url: "https://lenz.io/developers" },
  { id: "realcheck", name: "Real-Check.org", kind: "assessment", keys: ["REALCHECK_API_KEY"], anonymous: true, url: "https://real-check.org/docs/api" },
  { id: "facticity", name: "Facticity.AI", kind: "assessment", keys: ["FACTICITY_API_KEY"], url: "https://app.facticity.ai/api" },
  { id: "factiverse", name: "Factiverse", kind: "assessment", keys: ["FACTIVERSE_API_KEY"], url: "https://www.factiverse.ai/solutions/api" },
  { id: "veridi", name: "Veridi", kind: "manual", keys: [], url: "https://veridi.org/" },
  { id: "claimbuster", name: "ClaimBuster", kind: "triage", keys: ["CLAIMBUSTER_API_KEY"], url: "https://idir.uta.edu/claimbuster/api/" },
  { id: "fullfact", name: "Full Fact AI", kind: "monitoring", keys: ["FULLFACT_EXPORT_FILE", "FULLFACT_EXPORT_URL"], url: "https://fullfact.ai/" },
  { id: "meedan", name: "Check by Meedan", kind: "review", keys: ["MEEDAN_API_URL", "MEEDAN_API_KEY", "MEEDAN_TEAM_ID"], url: "https://github.com/meedan/check" },
  { id: "cofacts", name: "Cofacts", kind: "community", keys: [], url: "https://github.com/cofacts/rumors-api" },
  { id: "gigafact", name: "Gigafact", kind: "feed", keys: [], url: "https://gigafact.org/" },
  { id: "efcsn", name: "EFCSN", kind: "credentials", keys: [], url: "https://members.efcsn.com/signatories" },
  { id: "ifcn", name: "IFCN Code of Principles", kind: "credentials", keys: [], url: "https://ifcncodeofprinciples.poynter.org/signatories" },
  { id: "duke", name: "Duke Reporters’ Lab", kind: "directory", keys: [], url: "https://reporterslab.org/fact-checking/" },
  { id: "factcheckdatabase", name: "FactCheckDatabase.com", kind: "dataset", keys: ["FACTCHECK_DATABASE_FILE", "FACTCHECK_DATABASE_URL"], url: "https://factcheckdatabase.com/dataset" },
  { id: "checkyourfact", name: "Check Your Fact", kind: "feed", keys: [], url: "https://checkyourfact.com/" },
];

export const solution = (id) => SOLUTIONS.find((s) => s.id === id);
export const configured = (env, key) => typeof env?.[key] === "string" && env[key].trim().length > 0;
// Deploy the public integrations by default. Account-based optional checkers
// require an explicit selection on Vercel as well as their configured key.
export const VERCEL_DEFAULT_PROVIDERS = "google,realcheck,cofacts,gigafact,ifcn,efcsn,duke,checkyourfact,claimreview";
export function enabled(id, env = {}) {
  const setting = env.FACTCHECK_PROVIDERS?.trim() || (env.VERCEL === "1" ? VERCEL_DEFAULT_PROVIDERS : undefined);
  const selection = setting?.split(",").map((s) => s.trim()).filter(Boolean);
  return !selection || selection.includes("all") || selection.includes(id);
}
