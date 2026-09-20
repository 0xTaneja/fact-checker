"use client";
import { useEffect, useState } from "react";
import type { Report } from "../../../pipeline.mjs";
import { IntegrationResults } from "../../components/IntegrationResults";
import { ReportDownloads } from "../../components/ReportDownloads";

export default function SavedReport({ id }: { id: string }) {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  async function read(key: string) {
    try {
      const response = await fetch(`/api/reports/${id}`, { headers: { "x-access-password": key } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not load report.");
      setReport(data); setError(""); localStorage.setItem("geo-fact-checker-password", key);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load report."); }
  }
  useEffect(() => { void read(localStorage.getItem("geo-fact-checker-password") ?? ""); }, [id]);
  return <main style={{ maxWidth: 900, margin: "40px auto", padding: 24 }}>
    <a href="/">Fact checker</a>
    {error && <form onSubmit={(e) => { e.preventDefault(); void read(password); }}>
      <p role="alert">{error}</p><label>Access password <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <button type="submit">Open report</button>
    </form>}
    {!report && !error && <p>Loading report…</p>}
    {report && <>
      <h1>{report.claim}</h1><p>Evidence verdict: <strong>{report.evidence_verdict}</strong> · {report.checked_at}</p>
      <ReportDownloads report={report} />
      <IntegrationResults report={report} />
      {(["supporting", "opposing", "context"] as const).map((kind) => <section key={kind}>
        <h2>{kind}</h2>
        {report[kind].map((s) => <article key={s.url} style={{ margin: "20px 0" }}>
          <a href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a>
          <p>{s.notCounted || (s.independent === false ? "Not independent" : kind === "context" ? "Background" : "Counted evidence")}</p>
          {s.quote && <blockquote>{s.quote}</blockquote>}{s.related && <p>Related passage: {s.related}</p>}
        </article>)}
      </section>)}
    </>}
  </main>;
}
