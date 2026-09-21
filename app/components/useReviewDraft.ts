"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useWorkspace } from "./WorkspaceProvider";
import type { GeoEntityFull } from "../../geo-claims.mjs";
import type { DraftSource, ReviewDraft } from "../lib/workspace";
export function useReviewDraft() {
  const { api, saveDraft } = useWorkspace(),
    router = useRouter();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const create = async (
    id: string,
    sources: DraftSource[] = [],
    reportId?: string,
    fix?: { stored: string; proposed: string },
  ) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await api(`/api/claims/${id}`),
        data = await res.json();
      if (!res.ok)
        throw new Error(data.error ?? "Could not load the current Geo record.");
      const entity: GeoEntityFull = data.entity;
      const field = data.claim ? "name" : "description";
      const before = entity[field] ?? "";
      const date =
        field === "name"
          ? String(
              entity.values.find(
                (v) => v.propertyId === "94e43fe8faf241009eb887ab4f999723",
              )?.value ?? "",
            ).slice(0, 10)
          : "";
      const now = new Date().toISOString();
      const draft: ReviewDraft = {
        id: crypto.randomUUID(),
        entity,
        field,
        before,
        after:
          fix && before.includes(fix.stored)
            ? before.replace(fix.stored, fix.proposed)
            : before,
        date,
        originalDate: date,
        sources,
        note: fix ? `Suggested correction: ${fix.proposed}` : "",
        createdAt: now,
        updatedAt: now,
        status: "draft",
        reportId,
      };
      await saveDraft(draft);
      router.push(`/review?draft=${draft.id}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { create, busy, error };
}
