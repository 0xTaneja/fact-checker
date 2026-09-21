"use client";
import { useEffect, useState } from "react";
import type { Report } from "../../../pipeline.mjs";
import { useWorkspace } from "../../components/WorkspaceProvider";
import { ClaimReport } from "../../components/ClaimReport";
import { AccessGate } from "../../components/AccessGate";
import { PageHead, Loading, Notice } from "../../components/ui";
export default function SavedReport({ id }: { id: string }) {
  const { api, status, saveRun } = useWorkspace();
  const [report, setReport] = useState<Report | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    if (!status?.unlocked) return;
    const controller = new AbortController();
    api(`/api/reports/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then(async (res) => {
        const value = await res.json();
        if (!res.ok) throw new Error(value.error ?? "Could not open report.");
        if (!controller.signal.aborted) {
          setReport(value);
          setError("");
          await saveRun({
            id,
            kind: "claim",
            title: value.claim,
            report: value,
            createdAt: value.checked_at ?? new Date().toISOString(),
            geoId: /^[0-9a-f]{32}$/.test(value.claim_id)
              ? value.claim_id
              : undefined,
          });
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [id, api, status?.unlocked, saveRun]);
  return (
    <>
      <PageHead
        eyebrow="Saved research"
        title="Fact check report"
        description="Review the evidence and comparisons behind a completed check."
      />
      <AccessGate />
      {error ? (
        <Notice error>{error}</Notice>
      ) : report ? (
        <ClaimReport
          run={{
            id,
            kind: "claim",
            title: report.claim,
            report,
            createdAt: report.checked_at ?? "",
            geoId: /^[0-9a-f]{32}$/.test(report.claim_id)
              ? report.claim_id
              : undefined,
          }}
        />
      ) : status?.unlocked ? (
        <Loading />
      ) : null}
    </>
  );
}
