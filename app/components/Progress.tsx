"use client";
import { useEffect, useState } from "react";
import { useWorkspace } from "./WorkspaceProvider";
import { Notice } from "./ui";
const stages = ["Research", "Read sources", "Verify evidence", "Build report"];
export function Progress({ from }: { from: "fact-check" | "rewind" }) {
  const { active } = useWorkspace();
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (active?.state !== "running") return;
    const timer = setInterval(
      () => setElapsed(Math.floor((Date.now() - active.started) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [active?.state, active?.started]);
  if (!active || active.from !== from) return null;
  if (active.state === "error") return <Notice error>{active.error}</Notice>;
  if (active.state !== "running") return null;
  const last = active.events.at(-1),
    phase = last?.phase;
  const index = ["done", "rating"].includes(phase ?? "")
    ? 3
    : ["verify", "stance"].includes(phase ?? "")
      ? 2
      : phase === "extract"
        ? 1
        : 0;
  return (
    <section className="run-panel" aria-label="Check progress">
      <h3>
        <span className="spinner" /> Following the evidence
        <span className="muted tiny" style={{ marginLeft: "auto" }}>
          {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}
        </span>
      </h3>
      <div className="progress-stages">
        {stages.map((s, i) => (
          <div
            key={s}
            className={`progress-stage ${i === index ? "current" : i < index ? "finished" : ""}`}
          >
            {s}
          </div>
        ))}
      </div>
      <p className="run-message" role="status">
        {last?.message ?? "Starting research…"}
      </p>
      <p className="tiny muted">
        You can move between workspace pages while this runs. Keep this browser
        tab open.
      </p>
      <details>
        <summary className="small muted">Research log</summary>
        <div className="run-log">
          {active.events.map((e, i) => (
            <div key={i}>
              <span>{Math.round(e.ms / 1000)}s</span>
              {e.message}
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
