"use client";
import { useEffect, useState } from "react";
import type { GeoClaim, GeoEntityHit } from "../../geo-claims.mjs";
import { Icon, Notice, EmptyState, Loading, Badge } from "./ui";
import { dateLabel } from "../lib/workspace";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

export function RecordPicker({
  kind,
  onPick,
  library = false,
  disabled = false,
}: {
  kind: "claim" | "person" | "project";
  onPick?: (record: GeoClaim | GeoEntityHit) => void;
  library?: boolean;
  disabled?: boolean;
}) {
  const params = useSearchParams();
  const initialQuery = library ? (params.get("q") ?? "") : "";
  const [query, setQuery] = useState(""),
    [offset, setOffset] = useState(0),
    [retry, setRetry] = useState(0);
  const [items, setItems] = useState<(GeoClaim | GeoEntityHit)[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [more, setMore] = useState(false),
    [limited, setLimited] = useState(false);
  const [projectType, setProjectType] = useState("project");
  const pageSize = kind === "claim" ? 50 : 12;
  useEffect(() => {
    setQuery(initialQuery.slice(0, 120));
    setOffset(0);
  }, [initialQuery]);
  useEffect(() => {
    setOffset(0);
  }, [kind]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const timer = setTimeout(
      async () => {
        try {
          const res = await fetch(
            kind === "claim"
              ? `/api/check?q=${encodeURIComponent(query)}&offset=${offset}`
              : `/api/rewind?q=${encodeURIComponent(query)}&type=${kind === "project" ? projectType : kind}&offset=${offset}&first=${pageSize}`,
            { signal: controller.signal },
          );
          const body = await res.json();
          if (!res.ok)
            throw new Error(body.error ?? "Could not load Geo records.");
          setItems(body.claims ?? body.entities ?? []);
          setMore(body.more);
          setLimited(body.depthLimited);
        } catch (e) {
          if (!controller.signal.aborted) {
            setError((e as Error).message);
            setItems([]);
          }
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      },
      query ? 300 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, offset, kind, projectType, retry, pageSize]);
  return (
    <div>
      <div className="search-bar">
        <div className="search-field">
          <Icon name="search" size={17} />
          <input
            className="field"
            type="search"
            aria-label={`Search ${kind === "claim" ? "claims" : kind === "person" ? "people" : "projects"} in Geo`}
            placeholder={
              kind === "claim"
                ? "Search claims by a topic, name, or statement…"
                : `Search for a ${kind} in Geo…`
            }
            value={query}
            maxLength={120}
            onChange={(e) => {
              setQuery(e.target.value);
              setOffset(0);
            }}
          />
        </div>
        {library && <Badge>Live Geo records</Badge>}
        {kind === "project" && (
          <select
            className="field"
            aria-label="Project record type"
            value={projectType}
            onChange={(e) => {
              setProjectType(e.target.value);
              setOffset(0);
            }}
          >
            <option value="project">Projects</option>
            <option value="company">Companies</option>
          </select>
        )}
      </div>
      {loading ? (
        <Loading text="Finding records in Geo…" />
      ) : error ? (
        <Notice error>
          {error}{" "}
          <button
            type="button"
            className="text-link"
            onClick={() => setRetry((r) => r + 1)}
          >
            Try again
          </button>
        </Notice>
      ) : items.length === 0 ? (
        <EmptyState icon="search" title="No matching records">
          Try a shorter name or different search words. You can also paste text
          directly into Fact Checker or Rewind.
        </EmptyState>
      ) : (
        <div className={library ? "claim-grid" : "choice-list"}>
          {items.map((item) => {
            const claim = "claim" in item ? item : null;
            const title = claim ? claim.claim : (item as GeoEntityHit).name;
            return library ? (
              <article className="panel claim-card" key={item.id}>
                <div className="record-meta">
                  <Badge>Claim</Badge>
                  <span>{dateLabel(claim?.story_date)}</span>
                </div>
                <h3>{title}</h3>
                <p>{claim?.story ?? "Standalone claim in Geo"}</p>
                <div className="claim-card-footer">
                  <Link
                    className="button secondary"
                    href={`/fact-check?geo=${item.id}`}
                  >
                    Check claim <Icon name="arrow" size={13} />
                  </Link>
                  <Link href={`/rewind?kind=claim&geo=${item.id}`}>Rewind</Link>
                  <Link href={`/review?geo=${item.id}`}>
                    Improve <Icon name="edit" size={13} />
                  </Link>
                </div>
              </article>
            ) : (
              <button
                type="button"
                className="list-choice"
                disabled={disabled}
                key={item.id}
                onClick={() => onPick?.(item)}
              >
                <span className="row-icon">
                  <Icon name={kind === "claim" ? "quote" : kind} size={15} />
                </span>
                <span>
                  <strong>{title}</strong>
                  <small>
                    {claim
                      ? `${claim.story ?? "Geo claim"} · ${dateLabel(claim.story_date)}`
                      : ((item as GeoEntityHit).description?.slice(0, 160) ??
                        (item as GeoEntityHit).types.join(" · "))}
                  </small>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {!loading && !error && (offset > 0 || more || limited) && (
        <div className="pager">
          <button
            className="secondary"
            disabled={offset === 0}
            onClick={() => setOffset((n) => Math.max(0, n - pageSize))}
          >
            Previous
          </button>
          <span>Page {Math.floor(offset / pageSize) + 1}</span>
          <button
            className="secondary"
            disabled={!more}
            onClick={() => setOffset((n) => n + pageSize)}
          >
            Next
          </button>
        </div>
      )}
      {limited && (
        <p className="form-help">
          Use search to reach more records beyond Geo’s browsing limit.
        </p>
      )}
    </div>
  );
}
