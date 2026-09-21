import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { atomicWrite, readJson, dataDir, digest } from "./storage.mjs";
import { publicUrl, request, runProvider, ProviderError } from "./http.mjs";
import { countedEvidence } from "../source-policy.mjs";

const reportDir = (env) => env.FACTCHECK_REPORT_DIR || path.join(dataDir(env), "reports");
const validId = (id) => /^[a-f0-9-]{36}$/.test(id);
export const downloadsOnly = (env = process.env) => env.VERCEL === "1" || env.FACTCHECK_REPORT_STORAGE === "download";
export function loadReport(id, env = process.env) {
  return !downloadsOnly(env) && validId(id) ? readJson(path.join(reportDir(env), `${id}.json`)) : null;
}
export function persistReport(report, env = process.env) {
  if (downloadsOnly(env)) throw new Error("This deployment provides report downloads without server-side report storage");
  const id = report.report_id || crypto.randomUUID();
  if (!validId(id)) throw new Error("Invalid report identifier");
  const stored = { ...report, report_id: id, checked_at: report.checked_at || new Date().toISOString() };
  atomicWrite(path.join(reportDir(env), `${id}.json`), JSON.stringify(stored));
  return { id, report: stored };
}

export const countedSources = (report) => [...report.supporting ?? [], ...report.opposing ?? []].filter(countedEvidence);
export function claimReviewExport(report, { baseUrl, author = "Geo automated fact checker" } = {}) {
  if (!validId(report.report_id)) throw new Error("Save the report before exporting ClaimReview");
  const origin = publicUrl(baseUrl);
  if (!origin) throw new Error("Configure FACTCHECK_PUBLIC_URL with the report site's public URL");
  const url = new URL(`/reports/${report.report_id}`, origin).href;
  const sources = countedSources(report);
  const supporting = sources.filter((s) => s.stance === "supporting").length;
  const opposing = sources.filter((s) => s.stance === "opposing").length;
  const labels = { supported: "Supported", opposed: "Opposed", mixed: "Mixed evidence", unverifiable: "Unverifiable" };
  return {
    "@context": "https://schema.org", "@type": "ClaimReview", "@id": `${url}#claimreview`, url,
    claimReviewed: report.claim, datePublished: report.checked_at,
    author: { "@type": "Organization", name: author, url: new URL("/", origin).href },
    itemReviewed: { "@type": "Claim", text: report.claim, ...(report.story_date ? { datePublished: report.story_date } : {}),
      ...(report.speaker?.name ? { author: { "@type": "Person", name: report.speaker.name } } : {}) },
    reviewRating: { "@type": "Rating", alternateName: `${labels[report.evidence_verdict] ?? "Unverifiable"} (automated)` },
    reviewBody: `Automated assessment. ${supporting} independent supporting sources and ${opposing} independent opposing sources counted. ${report.review_required ? "Human review is pending." : "No human editorial review is recorded."}`,
    citation: [...new Set(sources.map((s) => publicUrl(s.url)).filter(Boolean))],
  };
}

export function reviewReasons(report) {
  const reasons = [];
  if (report.disagreement) reasons.push("Research engine and evidence disagree");
  if (report.evidence_verdict === "unverifiable") reasons.push("Insufficient independent evidence");
  if (report.evidence_verdict === "mixed") reasons.push("Conflicting evidence");
  for (const p of report.provider_assessments ?? []) for (const a of p.assessments ?? []) {
    if (p.status === "ok" && a.claimMatch === "exact" && a.verdict && a.verdict !== report.evidence_verdict) reasons.push(`${p.provider} assessment differs`);
  }
  if (report.one_sided) reasons.push("Sources split along political lines");
  return [...new Set(reasons)];
}

export function finalizeReport(report, env = process.env) {
  report.report_id ||= crypto.randomUUID();
  report.checked_at ||= new Date().toISOString();
  report.review_reasons = reviewReasons(report);
  report.review_required = report.review_reasons.length > 0;
  if (downloadsOnly(env)) {
    report.report_storage = "download_only";
    report.review_queue = { status: report.review_required ? "not_persisted" : "not_needed" };
    return report;
  }
  try {
    persistReport(report, env);
    report.report_storage = "saved";
    try { report.review_queue = queueReview(report, env); }
    catch { report.review_queue = { status: "unavailable", error: "Configure FACTCHECK_DATA_DIR on writable storage for the review queue" }; }
    // Persist the queue reference and storage state shown in the live result.
    persistReport(report, env);
  } catch {
    report.report_storage = "unavailable";
    report.report_storage_error = "Report storage is not writable; download this report to keep a copy";
  }
  return report;
}

const queueFile = (id, env) => path.join(dataDir(env), "review-queue", `${id}.json`);
export function queueReview(report, env = process.env) {
  const reasons = reviewReasons(report);
  if (!reasons.length) return { status: "not_needed" };
  if (downloadsOnly(env)) return { status: "not_persisted" };
  const id = digest(report.claim.trim().toLowerCase());
  const existing = readJson(queueFile(id, env));
  const item = { id, claim: report.claim, reasons, reportId: report.report_id, updatedAt: new Date().toISOString(),
    methodologyReference: "https://veridi.org/",
    checks: ["Read the original evidence", "Check dates and attribution", "Identify shared sources and conflicts of interest", "Record unresolved uncertainty"],
    status: existing?.remoteId ? "sent" : existing?.status === "delivery_unknown" ? "delivery_unknown" : "queued",
    lastError: existing?.lastError ?? null, remoteId: existing?.remoteId ?? null, createdAt: existing?.createdAt ?? new Date().toISOString() };
  atomicWrite(queueFile(id, env), JSON.stringify(item));
  return item;
}

export const MEEDAN_CREATE = `mutation CreateReview($input: CreateProjectMediaInput!) {
  createProjectMedia(input: $input) { project_media { id } }
}`;

export async function sendReview(item, env, { fetchImpl } = {}) {
  if (item.status === "delivery_unknown") return { provider: "meedan", status: "delivery_unknown", error: "Reconcile the previous submission before retrying" };
  const required = ["MEEDAN_API_URL", "MEEDAN_API_KEY", "MEEDAN_TEAM_ID"];
  if (required.some((k) => !env[k])) return { provider: "meedan", status: "needs_access", error: `Configure ${required.join(", ")}` };
  if (item.remoteId) return { provider: "meedan", status: "already_sent", remoteId: item.remoteId };
  return runProvider("meedan", async () => {
    const teamId = Number(env.MEEDAN_TEAM_ID);
    if (!Number.isInteger(teamId) || teamId < 1) throw new ProviderError("error", "MEEDAN_TEAM_ID must be a numeric team ID");
    const response = await request(`${env.MEEDAN_API_URL.replace(/\/$/, "")}/graphql`, { fetchImpl,
      headers: { "X-Check-Token": env.MEEDAN_API_KEY, ...(env.MEEDAN_TEAM_SLUG ? { "X-Check-Team": env.MEEDAN_TEAM_SLUG } : {}) }, retries: 0,
      json: { query: MEEDAN_CREATE, variables: { input: { team_id: teamId, media_type: "Claim", quote: item.claim,
        clientMutationId: item.id, set_claim_description: `Automated check awaiting review. ${item.reasons.join("; ")}.${env.FACTCHECK_PUBLIC_URL ? ` Report: ${new URL(`/reports/${item.reportId}`, env.FACTCHECK_PUBLIC_URL).href}` : ""}` } } } });
    const remoteId = response.data?.createProjectMedia?.project_media?.id;
    if (response.errors?.length || !remoteId) throw new ProviderError("error", "Meedan did not confirm review creation");
    atomicWrite(queueFile(item.id, env), JSON.stringify({ ...item, remoteId, status: "sent", sentAt: new Date().toISOString() }));
    return { remoteId, status: "ok" };
  });
}

export async function flushReviews(env, options = {}) {
  if (downloadsOnly(env)) return [];
  const dir = path.join(dataDir(env), "review-queue");
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const file of fs.readdirSync(dir).filter((f) => /^[a-f0-9]{64}\.json$/.test(f))) {
    const item = readJson(path.join(dir, file));
    if (item?.status !== "queued") continue;
    const sent = await sendReview(item, env, options); results.push(sent);
    // A transport failure may have happened after creation. Do not blindly
    // create another item; the operator must reconcile the uncertain delivery.
    if (!["ok", "already_sent", "needs_access"].includes(sent.status)) {
      atomicWrite(path.join(dir, file), JSON.stringify({ ...item, status: "delivery_unknown", lastError: sent.error }));
      break;
    }
    if (sent.status === "needs_access") break;
  }
  return results;
}
