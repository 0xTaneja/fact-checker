"use client";
import { useState } from "react";
import type { Report } from "../../pipeline.mjs";

export function ReportDownloads({ report }: { report: Report }) {
  const [error, setError] = useState("");
  async function download(format: string) {
    setError("");
    try {
      let blob;
      if (format === "json") blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
      else {
        const response = await fetch(`/api/reports/${report.report_id}?format=claimreview`, {
          headers: { "x-access-password": localStorage.getItem("geo-fact-checker-password") ?? "" },
        });
        if (!response.ok) throw new Error((await response.json()).error ?? "Export failed.");
        blob = await response.blob();
      }
      const url = URL.createObjectURL(blob), link = document.createElement("a");
      link.href = url; link.download = `${report.report_id ?? report.claim_id}${format === "json" ? "" : ".claimreview"}.json`;
      link.click(); URL.revokeObjectURL(url);
    } catch (e) { setError(e instanceof Error ? e.message : "Download failed."); }
  }
  return <div style={{ margin: "16px 0", display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
    <button type="button" onClick={() => download("json")}>Download report</button>
    {report.report_storage === "download_only" && <span>Download this report to keep it after leaving this page.</span>}
    {report.report_storage === "unavailable" && <span>Saving is unavailable. Download a copy to keep this result.</span>}
    {report.report_storage === "saved" && <>
      <button type="button" onClick={() => download("claimreview")}>Download ClaimReview</button>
      <a href={`/reports/${report.report_id}`}>Open saved report</a>
    </>}
    {error && <span role="alert">{error}</span>}
  </div>;
}
