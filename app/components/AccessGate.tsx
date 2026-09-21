"use client";
import { useState } from "react";
import { useWorkspace } from "./WorkspaceProvider";
import { Notice } from "./ui";
export function AccessGate() {
  const { status, unlock } = useWorkspace();
  const [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  if (!status?.authRequired || status.unlocked) return null;
  return (
    <>
      <div className="panel unlock-panel" id="access">
        <div>
          <h3>Unlock your research workspace</h3>
          <p>Enter the shared password to run checks and review proposals.</p>
        </div>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            try {
              await unlock(password);
              setPassword("");
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="sr-only" htmlFor="workspace-password">
            Workspace password
          </label>
          <input
            className="field"
            id="workspace-password"
            type="password"
            value={password}
            autoComplete="current-password"
            placeholder="Workspace password"
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <button className="primary" disabled={busy}>
            {busy ? "Unlocking…" : "Unlock"}
          </button>
        </form>
      </div>
      {error && <Notice error>{error}</Notice>}
    </>
  );
}
