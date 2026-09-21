"use client";
import { useState } from "react";
import Link from "next/link";
import type { Report } from "../../pipeline.mjs";
import { useWorkspace } from "./WorkspaceProvider";
import { Icon } from "./ui";
export function ReportDownloads({ report }: { report: Report }) {
  const { api } = useWorkspace();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  if (report.report_storage !== "saved" || !report.report_id) return null;
  async function download() {
    setBusy(true);
    setError("");
    try {
      const response = await api(
        `/api/reports/${report.report_id}?format=claimreview`,
      );
      if (!response.ok)
        throw new Error((await response.json()).error ?? "Export failed.");
      const url = URL.createObjectURL(await response.blob()),
        link = document.createElement("a");
      link.href = url;
      link.download = `${report.report_id}.claimreview.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button className="secondary" onClick={download} disabled={busy}>
        <Icon name="download" size={15} /> Export ClaimReview
      </button>
      <Link className="small" href={`/reports/${report.report_id}`}>
        Server-saved report
      </Link>
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
