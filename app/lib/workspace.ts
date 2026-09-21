import type { Report, SourceStance } from "../../pipeline.mjs";
import type { RewindReport } from "../../rewind.mjs";
import type { GeoEntityFull } from "../../geo-claims.mjs";

export type RunKind = "claim" | "person" | "project";
export type SavedRun = {
  id: string;
  kind: RunKind;
  title: string;
  createdAt: string;
  geoId?: string;
  report: Report | RewindReport;
};
export type DraftSource = {
  url: string;
  title: string;
  quote: string;
  date: string;
  stance: "supporting" | "opposing";
  provenance: "report" | "curator";
};
export type ReviewDraft = {
  id: string;
  entity: GeoEntityFull;
  field: "name" | "description";
  before: string;
  after: string;
  date: string;
  originalDate: string;
  sources: DraftSource[];
  note: string;
  createdAt: string;
  updatedAt: string;
  status: "draft" | "submitted" | "wallet_pending";
  txHash?: string;
  proposalId?: string;
  reportId?: string;
};
export type WorkspaceStatus = {
  sourceApproval?: {
    domainCount: number;
    geoDomainCount: number;
    newsDomainCount: number;
    geoFetchedAt: string | null;
    newsImportedAt: string | null;
    version: string;
  } | null;
  authRequired: boolean;
  unlocked: boolean;
  hatchet?: boolean;
  proposals?: boolean;
  research?: boolean;
  search?: boolean;
  extraction?: boolean;
  providerMode?: string;
  network?: string;
};
export type Job = {
  id: string;
  title: string;
  kind: RunKind;
  status: string;
  createdAt: string;
  error?: string;
  report?: Report | RewindReport;
  geoId?: string;
};

export const PASSWORD_KEY = "geo-fact-checker-password";
export function isClaimReport(report: Report | RewindReport): report is Report {
  return "evidence_verdict" in report;
}
export function sourceDraft(source: SourceStance): DraftSource {
  return {
    url: source.url,
    title: source.title ?? "",
    quote: source.quote ?? "",
    date: source.date?.slice(0, 10) ?? "",
    stance: source.stance === "opposing" ? "opposing" : "supporting",
    provenance: "report",
  };
}
export function host(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
export function dateLabel(date?: string | null) {
  if (!date) return "Date unknown";
  const d = new Date(date);
  return Number.isFinite(d.getTime())
    ? new Intl.DateTimeFormat("en", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(d)
    : "Date unknown";
}
export function downloadJson(value: unknown, name: string) {
  const url = URL.createObjectURL(
    new Blob(
      [
        JSON.stringify(
          value,
          (_key, v) => (typeof v === "bigint" ? v.toString() : v),
          2,
        ),
      ],
      { type: "application/json" },
    ),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let dbPromise: Promise<IDBDatabase> | undefined;
function database() {
  return (dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("geo-verification-workspace", 1);
    req.onupgradeneeded = () => {
      for (const name of ["runs", "drafts"])
        req.result.createObjectStore(name, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = undefined;
      reject(
        new Error(
          "Browser storage is unavailable. Download your work to keep a copy.",
        ),
      );
    };
    req.onblocked = () =>
      reject(
        new Error(
          "Close other workspace tabs to finish opening browser storage.",
        ),
      );
  }));
}
export async function readStored<T>(store: "runs" | "drafts"): Promise<T[]> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export async function writeStored(
  store: "runs" | "drafts",
  value: SavedRun | ReviewDraft,
) {
  const db = await database();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        new Error(
          "Could not save to this browser. Download a copy before leaving.",
        ),
      );
    tx.onabort = () =>
      reject(
        new Error("Saving was interrupted. Download a copy before leaving."),
      );
  });
}
export async function deleteStored(store: "runs" | "drafts", id: string) {
  const db = await database();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
