"use client";
import { useState } from "react";
import { useWorkspace } from "./WorkspaceProvider";
import type { TrackRecord } from "../../graph.mjs";
import { dateLabel } from "../lib/workspace";
import { Badge, Notice, Loading } from "./ui";
export function SharedHistory({
  claim,
  entityId,
  speaker,
}: {
  claim?: string;
  entityId?: string;
  speaker?: string;
}) {
  const { api } = useWorkspace();
  const [record, setRecord] = useState<TrackRecord | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    setError("");
    const params = new URLSearchParams();
    if (claim) params.set("claim", claim);
    if (entityId) params.set("entity", entityId);
    if (speaker) params.set("speaker", speaker);
    try {
      const res = await api(`/api/graph?${params}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setRecord(data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="result-details">
      <summary>Earlier checks in the shared record</summary>
      <div className="panel panel-body">
        <p className="small muted">
          Compare previous checks stored in the team’s track-record graph.
        </p>
        <button className="secondary" onClick={load} disabled={busy}>
          {record ? "Refresh history" : "Load shared history"}
        </button>
        {busy && <Loading />}
        {error && <Notice error>{error}</Notice>}
        {record && !record.connected && (
          <Notice>
            The shared graph is unavailable. Reports in this browser are still
            available in Activity.
          </Notice>
        )}
        {record?.connected && (
          <>
            <div className="filter-row">
              {record.claim?.checks.map((c, i) => (
                <Badge key={i} tone={c.verdict ?? "neutral"}>
                  {c.verdict ?? "No verdict"} · {dateLabel(c.date)}
                </Badge>
              ))}
              {record.entity?.rewinds.map((r, i) => (
                <Badge key={i}>
                  {dateLabel(r.date)} · {r.accurate} accurate ·{" "}
                  {r.outdated + r.wrong} updates
                </Badge>
              ))}
            </div>
            {!record.claim?.checks.length && !record.entity?.rewinds.length && (
              <p className="small muted">
                No earlier runs were returned for this record.
              </p>
            )}
            {record.speaker && (
              <p className="small muted">
                {record.speaker.name}:{" "}
                {Object.entries(record.speaker.rulings)
                  .map(([label, count]) => `${count} ${label}`)
                  .join(" · ") || "no published speaker history"}
                . Previous rulings describe other claims and do not determine
                this verdict.
              </p>
            )}
          </>
        )}
      </div>
    </details>
  );
}
