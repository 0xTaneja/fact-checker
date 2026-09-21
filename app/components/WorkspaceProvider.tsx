"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ProgressEvent, Report } from "../../pipeline.mjs";
import type { RewindReport } from "../../rewind.mjs";
import { consumeEvents } from "../../workspace/stream.mjs";
import {
  PASSWORD_KEY,
  readStored,
  writeStored,
  deleteStored,
  type SavedRun,
  type ReviewDraft,
  type WorkspaceStatus,
  type RunKind,
} from "../lib/workspace";

type ActiveRun = {
  kind: RunKind;
  title: string;
  from: "fact-check" | "rewind";
  started: number;
  events: ProgressEvent[];
  state: "running" | "complete" | "error";
  error?: string;
  resultId?: string;
};
type Workspace = {
  runs: SavedRun[];
  drafts: ReviewDraft[];
  hydrated: boolean;
  storageError: string;
  status: WorkspaceStatus | null;
  active: ActiveRun | null;
  api: (url: string, init?: RequestInit) => Promise<Response>;
  unlock: (password: string) => Promise<void>;
  refreshStatus: () => Promise<void>;
  run: (
    kind: RunKind,
    title: string,
    body: object,
    from: "fact-check" | "rewind",
    geoId?: string,
  ) => Promise<string | null>;
  saveRun: (run: SavedRun) => Promise<void>;
  saveDraft: (draft: ReviewDraft) => Promise<void>;
  removeDraft: (id: string) => Promise<void>;
};
const Context = createContext<Workspace | null>(null);
const subscribeToHydration = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;
const initialWorkspaceData = {
  runs: [] as SavedRun[],
  drafts: [] as ReviewDraft[],
  hydrated: false,
  storageError: "",
  status: null,
  active: null,
};
export const useWorkspace = () => {
  const value = useContext(Context);
  // A streamed page can hydrate after this provider has restored IndexedDB
  // and fetched connection status. Its first render must still match the
  // server's empty snapshot. Client navigations use the current state at once.
  const client = useSyncExternalStore(
    subscribeToHydration,
    clientSnapshot,
    serverSnapshot,
  );
  if (!value) throw new Error("Workspace provider missing");
  return client ? value : { ...value, ...initialWorkspaceData };
};

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [runs, setRuns] = useState<SavedRun[]>([]),
    [drafts, setDrafts] = useState<ReviewDraft[]>([]);
  const [hydrated, setHydrated] = useState(false),
    [storageError, setStorageError] = useState("");
  const [status, setStatus] = useState<WorkspaceStatus | null>(null),
    [active, setActive] = useState<ActiveRun | null>(null);
  const busy = useRef(false);
  const api = useCallback((url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    try {
      headers.set(
        "x-access-password",
        localStorage.getItem(PASSWORD_KEY) ?? "",
      );
    } catch {
      /* Storage restrictions do not break public browsing. */
    }
    return fetch(url, { ...init, headers, cache: "no-store" });
  }, []);
  const refreshStatus = useCallback(async () => {
    try {
      const res = await api("/api/workspace");
      if (!res.ok) throw new Error();
      setStatus(await res.json());
    } catch {
      setStatus(null);
    }
  }, [api]);
  useEffect(() => {
    void refreshStatus();
    void Promise.all([
      readStored<SavedRun>("runs"),
      readStored<ReviewDraft>("drafts"),
    ])
      .then(([r, d]) => {
        setRuns(r.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
        setDrafts(d.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
      })
      .catch((e) => setStorageError(e.message))
      .finally(() => setHydrated(true));
  }, [refreshStatus]);
  useEffect(() => {
    if (active?.state !== "running") return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active?.state]);
  const saveRun = useCallback(async (value: SavedRun) => {
    setRuns((all) => [value, ...all.filter((r) => r.id !== value.id)]);
    try {
      await writeStored("runs", value);
    } catch (e) {
      setStorageError((e as Error).message);
    }
  }, []);
  const saveDraft = useCallback(async (value: ReviewDraft) => {
    setDrafts((all) => [value, ...all.filter((d) => d.id !== value.id)]);
    try {
      await writeStored("drafts", value);
    } catch (e) {
      setStorageError((e as Error).message);
      throw e;
    }
  }, []);
  const removeDraft = useCallback(async (id: string) => {
    await deleteStored("drafts", id);
    setDrafts((all) => all.filter((d) => d.id !== id));
  }, []);
  const unlock = useCallback(async (password: string) => {
    const res = await fetch("/api/workspace", {
      headers: { "x-access-password": password },
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Could not reach the workspace.");
    const value: WorkspaceStatus = await res.json();
    if (!value.unlocked) throw new Error("That password did not match.");
    localStorage.setItem(PASSWORD_KEY, password);
    setStatus(value);
  }, []);
  const run = useCallback(
    async (
      kind: RunKind,
      title: string,
      body: object,
      from: "fact-check" | "rewind",
      geoId?: string,
    ) => {
      if (busy.current) return null;
      busy.current = true;
      setActive({
        kind,
        title,
        from,
        started: Date.now(),
        events: [],
        state: "running",
      });
      let report: Report | RewindReport | undefined;
      try {
        const response = await api(
          from === "fact-check" ? "/api/check" : "/api/rewind",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        );
        await consumeEvents(
          response,
          (event: string, value: ProgressEvent | Report | RewindReport) => {
            if (event === "progress")
              setActive(
                (previous) =>
                  previous && {
                    ...previous,
                    events: [
                      ...previous.events.slice(-99),
                      value as ProgressEvent,
                    ],
                  },
              );
            if (event === "report") report = value as Report | RewindReport;
          },
        );
        if (!report) throw new Error("No report was returned.");
        if (
          kind === "claim"
            ? !(
                "claim" in report &&
                Array.isArray(report.supporting) &&
                Array.isArray(report.opposing) &&
                Array.isArray(report.context)
              )
            : !(
                "entity" in report &&
                Array.isArray(report.facts) &&
                report.tally
              )
        )
          throw new Error(
            "The server returned an incomplete report. No result was saved.",
          );
        const id =
          "report_id" in report && report.report_id
            ? report.report_id
            : crypto.randomUUID();
        await saveRun({
          id,
          kind,
          title: "claim" in report ? report.claim : report.entity.name,
          report,
          geoId,
          createdAt: new Date().toISOString(),
        });
        setActive(
          (previous) =>
            previous && { ...previous, state: "complete", resultId: id },
        );
        return id;
      } catch (e) {
        setActive(
          (previous) =>
            previous && {
              ...previous,
              state: "error",
              error: (e as Error).message,
            },
        );
        return null;
      } finally {
        busy.current = false;
      }
    },
    [api, saveRun],
  );
  return (
    <Context.Provider
      value={{
        runs,
        drafts,
        hydrated,
        storageError,
        status,
        active,
        api,
        unlock,
        refreshStatus,
        run,
        saveRun,
        saveDraft,
        removeDraft,
      }}
    >
      {children}
    </Context.Provider>
  );
}
