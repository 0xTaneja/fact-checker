"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useWorkspace } from "../components/WorkspaceProvider";
import { useReviewDraft } from "../components/useReviewDraft";
import { AccessGate } from "../components/AccessGate";
import {
  PageHead,
  Icon,
  ActionLink,
  EmptyState,
  Notice,
  Badge,
  Loading,
} from "../components/ui";
import {
  dateLabel,
  downloadJson,
  type ReviewDraft,
  type DraftSource,
} from "../lib/workspace";
import { submitProposal, type PreparedProposal } from "../lib/wallet";

type Preview = {
  entityId: string;
  network: string;
  changes: Array<{
    field: string;
    before?: string;
    after?: string;
    url?: string;
    quote?: string;
  }>;
  spaces: Array<{ id: string; type: string; name?: string | null }>;
  ops: unknown[];
  evidenceNote: string;
  proposal?: PreparedProposal;
};
function Editor({ initial }: { initial: ReviewDraft }) {
  const { api, status, saveDraft } = useWorkspace();
  const [draft, setDraft] = useState(initial),
    [preview, setPreview] = useState<Preview | null>(null),
    [prepared, setPrepared] = useState<PreparedProposal | null>(null);
  const [space, setSpace] = useState(
      initial.entity.spaces.find((s) => s.type === "DAO")?.id ?? "",
    ),
    [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [saving, setSaving] = useState(false),
    [suggestion, setSuggestion] = useState<{
      text: string;
      notes: string[];
      unresolved: string[];
    } | null>(null);
  const [receipt, setReceipt] = useState(""),
    [recovery, setRecovery] = useState(false);
  const saveSequence = useRef(0),
    busyRef = useRef(false);
  const locked = draft.status !== "draft" || Boolean(busy);
  const changed = (patch: Partial<ReviewDraft>) => {
    const next = { ...draft, ...patch, updatedAt: new Date().toISOString() };
    setDraft(next);
    setPreview(null);
    setPrepared(null);
    setReviewed(false);
    setMessage("");
    const sequence = ++saveSequence.current;
    setSaving(true);
    void saveDraft(next)
      .catch((e) => setError(e.message))
      .finally(() => {
        if (sequence === saveSequence.current) setSaving(false);
      });
  };
  const sourceChange = (index: number, patch: Partial<DraftSource>) =>
    changed({
      sources: draft.sources.map((source, i) =>
        i === index ? { ...source, ...patch, provenance: "curator" } : source,
      ),
    });
  async function action(action: "preview" | "suggest" | "prepare") {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(action);
    setError("");
    setMessage("");
    try {
      const res = await api("/api/curation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, draft, spaceId: space, reviewed }),
        }),
        data = await res.json();
      if (!res.ok)
        throw new Error(data.error ?? "Could not prepare the correction.");
      if (action === "suggest") {
        setSuggestion(data);
        setMessage(
          "A wording suggestion is ready below. Compare it with the evidence before applying it.",
        );
      } else {
        setPreview(data);
        setPrepared(data.proposal ?? null);
        setMessage(
          action === "prepare"
            ? "Proposal prepared. Review the details, then submit it from your wallet."
            : "The draft matches the current Geo record. Review the proposed changes below.",
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      busyRef.current = false;
      setBusy("");
    }
  }
  async function submit() {
    if (!prepared || !reviewed || busyRef.current || draft.status !== "draft")
      return;
    busyRef.current = true;
    setBusy("wallet");
    setError("");
    let pending: ReviewDraft | undefined;
    try {
      const fresh = await api("/api/curation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preview", draft }),
      });
      if (!fresh.ok) {
        const problem = await fresh.json();
        throw new Error(
          problem.error ?? "The Geo record changed. Prepare a new proposal.",
        );
      }
      const hash = await submitProposal(prepared, async () => {
        pending = {
          ...draft,
          status: "wallet_pending",
          proposalId: prepared.proposalId,
          updatedAt: new Date().toISOString(),
        };
        await saveDraft(pending);
        setDraft(pending);
      });
      const submitted: ReviewDraft = {
        ...draft,
        status: "submitted",
        txHash: hash,
        proposalId: prepared.proposalId,
        updatedAt: new Date().toISOString(),
      };
      setDraft(submitted);
      await saveDraft(submitted);
      setMessage(
        "Transaction submitted. Confirm its receipt and the proposal in Geo before treating the edit as published; DAO editors still need to approve it.",
      );
    } catch (e) {
      const error = e as Error & { code?: number; cause?: { code?: number } };
      if (pending && (error.code === 4001 || error.cause?.code === 4001)) {
        const reset = { ...draft, status: "draft" as const };
        setDraft(reset);
        await saveDraft(reset).catch(() => {});
      }
      setError(
        error.message ||
          "The wallet did not confirm submission. Check its activity before trying again.",
      );
    } finally {
      busyRef.current = false;
      setBusy("");
    }
  }
  return (
    <section className="panel review-editor">
      <div className="panel-head">
        <div>
          <h2>
            {draft.field === "name"
              ? "Improve this claim"
              : `Update ${draft.entity.name}`}
          </h2>
          <p>Compare the current record with your proposed edit.</p>
        </div>
        <span className="save-status">
          {saving ? "Saving…" : "Draft in this browser"}
        </span>
      </div>
      <div className="review-section">
        <div className="record-meta">
          <Badge tone={draft.status === "draft" ? "review" : "neutral"}>
            {draft.status === "draft"
              ? "Draft · needs review"
              : draft.status === "wallet_pending"
                ? "Submission unconfirmed"
                : "Transaction submitted"}
          </Badge>
          <span>Geo testnet</span>
        </div>
        {draft.note && <Notice>{draft.note}</Notice>}
        <div className="before-after" style={{ marginTop: 19 }}>
          <div>
            <label className="form-label">
              Current {draft.field === "name" ? "claim" : "description"}
            </label>
            <div className="before-text">
              {draft.before || "No description in Geo"}
            </div>
          </div>
          <div>
            <label className="form-label" htmlFor="proposed-wording">
              Proposed wording
            </label>
            <textarea
              id="proposed-wording"
              className="field after-text"
              value={draft.after}
              maxLength={8000}
              disabled={locked}
              onChange={(e) => changed({ after: e.target.value })}
            />
          </div>
        </div>
        <p className="diff-hint">
          Name the subject explicitly. Replace “today,” “last year,” and
          ambiguous pronouns with context a reader can understand on its own.
        </p>
        <div className="inline-actions">
          <button
            className="secondary"
            disabled={locked || !status?.unlocked || !status.research}
            onClick={() => action("suggest")}
          >
            <Icon name="edit" size={14} />
            {busy === "suggest"
              ? "Finding clearer wording…"
              : "Suggest clearer wording"}
          </button>
          <span className="form-help">
            Suggestions stay separate until you apply them.
          </span>
        </div>
        {suggestion && (
          <div className="notice">
            <strong>Suggested wording</strong>
            <p style={{ margin: "10px 0" }}>{suggestion.text}</p>
            {suggestion.notes.map((note, i) => (
              <p key={i} className="small">
                {note}
              </p>
            ))}
            {suggestion.unresolved.length > 0 && (
              <p className="small">
                <strong>Still needs context:</strong>{" "}
                {suggestion.unresolved.join(" · ")}
              </p>
            )}
            <button
              className="secondary"
              disabled={locked}
              onClick={() => {
                changed({ after: suggestion.text });
                setSuggestion(null);
              }}
            >
              Apply suggestion
            </button>
          </div>
        )}
        {draft.field === "name" && (
          <div className="form-row">
            <div>
              <label className="form-label" htmlFor="statement-date">
                Statement publication date
              </label>
              <input
                id="statement-date"
                className="field"
                type="date"
                value={draft.date}
                disabled={locked}
                onChange={(e) => changed({ date: e.target.value })}
              />
              <p className="form-help">
                When the claim was made, if known. Event dates belong in the
                wording. Stored with day precision at midnight UTC.
              </p>
            </div>
            <div>
              <label className="form-label">Original date</label>
              <p className="small muted">{dateLabel(draft.originalDate)}</p>
              <p className="form-help">
                Keep unknown dates empty. Do not infer an event date from an
                article’s publication date.
              </p>
            </div>
          </div>
        )}
      </div>
      <div className="review-section">
        <div className="section-heading" style={{ marginTop: 0 }}>
          <h2>Evidence for review</h2>
          <Badge>{draft.sources.length} sources</Badge>
        </div>
        <p className="small muted">
          Check each passage in its original source. Supporting and opposing
          refer to the wording you are proposing; reassess them after changing
          it.
        </p>
        {draft.sources.map((source, index) => (
          <div className="source-edit" key={index}>
            <div className="source-edit-head">
              <select
                className="field"
                aria-label={`Source ${index + 1} stance`}
                value={source.stance}
                disabled={locked}
                onChange={(e) =>
                  sourceChange(index, {
                    stance: e.target.value as DraftSource["stance"],
                  })
                }
              >
                <option value="supporting">Supporting</option>
                <option value="opposing">Opposing</option>
              </select>
              <span className="tiny muted">
                {source.provenance === "report"
                  ? "From check report"
                  : "Curator supplied"}
              </span>
              <button
                className="icon-button"
                aria-label={`Remove source ${index + 1}`}
                disabled={locked}
                onClick={() =>
                  changed({
                    sources: draft.sources.filter((_, i) => i !== index),
                  })
                }
              >
                <Icon name="close" size={13} />
              </button>
            </div>
            <label className="form-label" htmlFor={`source-url-${index}`}>
              Source URL
            </label>
            <input
              id={`source-url-${index}`}
              className="field"
              type="url"
              placeholder="https://…"
              value={source.url}
              disabled={locked}
              onChange={(e) => sourceChange(index, { url: e.target.value })}
            />
            <div className="form-row">
              <div>
                <label className="form-label" htmlFor={`source-title-${index}`}>
                  Article title
                </label>
                <input
                  id={`source-title-${index}`}
                  className="field"
                  value={source.title}
                  maxLength={400}
                  disabled={locked}
                  onChange={(e) =>
                    sourceChange(index, { title: e.target.value })
                  }
                />
              </div>
              <div>
                <label className="form-label" htmlFor={`source-date-${index}`}>
                  Published on (if known)
                </label>
                <input
                  id={`source-date-${index}`}
                  className="field"
                  type="date"
                  value={source.date}
                  disabled={locked}
                  onChange={(e) =>
                    sourceChange(index, { date: e.target.value })
                  }
                />
              </div>
            </div>
            <label className="form-label" htmlFor={`source-quote-${index}`}>
              Relevant passage
            </label>
            <textarea
              id={`source-quote-${index}`}
              className="field"
              rows={3}
              value={source.quote}
              maxLength={5000}
              disabled={locked}
              onChange={(e) => sourceChange(index, { quote: e.target.value })}
            />
          </div>
        ))}
        <button
          className="secondary"
          disabled={locked || draft.sources.length >= 20}
          onClick={() =>
            changed({
              sources: [
                ...draft.sources,
                {
                  url: "",
                  title: "",
                  quote: "",
                  date: "",
                  stance: "supporting",
                  provenance: "curator",
                },
              ],
            })
          }
        >
          <Icon name="plus" size={14} /> Add a source
        </button>
      </div>
      <div className="review-section">
        <div className="inline-actions">
          <button
            className="primary"
            disabled={locked || !status?.unlocked}
            onClick={() => action("preview")}
          >
            {busy === "preview" ? "Comparing with Geo…" : "Preview Geo changes"}
            <Icon name="arrow" size={14} />
          </button>
          <button
            className="secondary"
            onClick={() =>
              downloadJson(
                { format: "geo-verification-draft-v1", draft },
                `correction-${draft.id}.json`,
              )
            }
          >
            <Icon name="download" size={14} /> Export draft
          </button>
        </div>
        {error && <Notice error>{error}</Notice>}
        {message && <Notice>{message}</Notice>}
        {preview && (
          <>
            <div className="section-heading">
              <h2>Proposed changes</h2>
              <Badge>{preview.changes.length} changes</Badge>
            </div>
            <ul className="small muted">
              {preview.changes.map((change, i) => (
                <li key={i}>
                  {change.field}
                  {change.url ? (
                    <>
                      {" "}
                      ·{" "}
                      <a href={change.url} target="_blank" rel="noreferrer">
                        Read source
                      </a>
                    </>
                  ) : change.field.includes("date") ? (
                    `: ${change.before || "unknown"} → ${change.after || "unknown"}`
                  ) : (
                    ""
                  )}
                </li>
              ))}
            </ul>
            <p className="form-help">{preview.evidenceNote}</p>
            <details className="result-details">
              <summary>Inspect proposed operations</summary>
              <pre className="json-preview">
                {JSON.stringify(preview.ops, null, 2)}
              </pre>
            </details>
            <button
              className="secondary"
              onClick={() =>
                downloadJson(
                  { format: "geo-ops-json-v1", ...preview },
                  `geo-edit-${draft.id}.json`,
                )
              }
            >
              <Icon name="download" size={14} /> Export Geo edit
            </button>
            <div className="form-row">
              <div>
                <label className="form-label" htmlFor="proposal-space">
                  Propose to a DAO space
                </label>
                <select
                  id="proposal-space"
                  className="field"
                  disabled={locked}
                  value={space}
                  onChange={(e) => {
                    setSpace(e.target.value);
                    setPrepared(null);
                  }}
                >
                  <option value="">Choose a space</option>
                  {preview.spaces.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name || `${s.id.slice(0, 8)}…${s.id.slice(-6)}`}
                    </option>
                  ))}
                </select>
                {preview.spaces.length === 0 && (
                  <p className="form-help">
                    This record has no DAO space available. Export the
                    correction for its curator.
                  </p>
                )}
              </div>
              <div>
                <label className="form-label">Publishing status</label>
                <p className="form-help">
                  DAO editors vote on the proposal. Preparing or exporting this
                  draft does not change the published record.
                </p>
              </div>
            </div>
            <label className="review-check">
              <input
                type="checkbox"
                checked={reviewed}
                disabled={locked}
                onChange={(e) => {
                  setReviewed(e.target.checked);
                  if (!e.target.checked) setPrepared(null);
                }}
              />
              <span>
                I have checked the wording, dates, source passages, and whether
                each source supports or opposes the proposed claim.
              </span>
            </label>
            <div className="inline-actions">
              <button
                className="primary"
                disabled={locked || !reviewed || !space || !status?.proposals}
                onClick={() => action("prepare")}
              >
                {busy === "prepare" ? "Preparing…" : "Prepare proposal"}
              </button>
              {prepared && (
                <button
                  className="secondary"
                  disabled={locked || !reviewed}
                  onClick={submit}
                >
                  {busy === "wallet"
                    ? "Waiting for wallet…"
                    : "Submit with wallet"}
                  <Icon name="arrow" size={14} />
                </button>
              )}
            </div>
            {!status?.proposals && (
              <p className="form-help">
                Proposal preparation needs an author space in{" "}
                <a href="/connections">Connections</a>. You can export the
                reviewed edit now.
              </p>
            )}
            {prepared && (
              <p className="form-help">
                Prepared for Geo testnet · author{" "}
                {prepared.authorSpaceId.slice(0, 8)}… · proposal{" "}
                {prepared.proposalId.slice(0, 12)}…
              </p>
            )}
          </>
        )}
        {draft.txHash && (
          <Notice>
            Transaction hash:{" "}
            <span className="mono" style={{ overflowWrap: "anywhere" }}>
              {draft.txHash}
            </span>
            <br />
            Submission is recorded. Check the transaction receipt and DAO
            decision before assuming the edit was applied.
          </Notice>
        )}
        {draft.status === "wallet_pending" && (
          <Notice>
            <strong>Submission needs reconciliation.</strong>
            <p>
              Check your wallet activity before resubmitting this correction. A
              transaction may already have been sent.
            </p>
            <label className="form-label" htmlFor="receipt-hash">
              Transaction hash, if sent
            </label>
            <input
              id="receipt-hash"
              className="field"
              value={receipt}
              onChange={(e) => setReceipt(e.target.value)}
              placeholder="0x…"
            />
            <button
              className="secondary"
              disabled={!/^0x[0-9a-fA-F]{64}$/.test(receipt)}
              onClick={async () => {
                const next = {
                  ...draft,
                  status: "submitted" as const,
                  txHash: receipt,
                };
                await saveDraft(next);
                setDraft(next);
              }}
            >
              Record transaction
            </button>
            <label className="review-check">
              <input
                type="checkbox"
                checked={recovery}
                onChange={(e) => setRecovery(e.target.checked)}
              />
              I checked my wallet and confirmed that no transaction was sent.
            </label>
            <button
              className="secondary"
              disabled={!recovery}
              onClick={async () => {
                const next = { ...draft, status: "draft" as const };
                await saveDraft(next);
                setDraft(next);
                setPrepared(null);
                setPreview(null);
                setReviewed(false);
              }}
            >
              Return to draft
            </button>
          </Notice>
        )}
      </div>
    </section>
  );
}

export default function ReviewPage() {
  const { drafts, hydrated } = useWorkspace(),
    params = useSearchParams(),
    router = useRouter(),
    create = useReviewDraft();
  const geo = params.get("geo"),
    id = params.get("draft");
  const started = useRef<string | null>(null);
  useEffect(() => {
    if (geo && hydrated && started.current !== geo) {
      started.current = geo;
      void create.create(geo);
    }
  }, [geo, hydrated, create]);
  const selected =
    drafts.find((d) => d.id === id) ?? (!id && !geo ? drafts[0] : undefined);
  return (
    <>
      <PageHead
        eyebrow="Turn findings into better knowledge"
        title="Review queue"
        description="Refine wording, make dates explicit, and connect the evidence. Every change starts as a draft for a curator to review."
        action={<ActionLink href="/claims">Find a claim</ActionLink>}
      />
      <AccessGate />
      {create.error && (
        <Notice error>
          {create.error}{" "}
          <button
            className="text-link"
            onClick={() => geo && create.create(geo)}
          >
            Try again
          </button>
        </Notice>
      )}
      {!hydrated || create.busy ? (
        <Loading text="Opening the review queue…" />
      ) : !drafts.length ? (
        <section className="panel">
          <EmptyState
            icon="edit"
            title="A place for thoughtful corrections"
            action={
              <ActionLink href="/claims" primary>
                Explore existing claims
              </ActionLink>
            }
          >
            Start from a Geo claim or a Rewind finding. Add supporting or
            opposing sources, improve the wording, and prepare the change for
            review.
          </EmptyState>
        </section>
      ) : (
        <div className="review-layout">
          <aside className="draft-list" aria-label="Review drafts">
            {drafts.map((draft) => (
              <button
                className="draft-item"
                key={draft.id}
                aria-pressed={selected?.id === draft.id}
                onClick={() =>
                  router.replace(`/review?draft=${draft.id}`, { scroll: false })
                }
              >
                <Badge tone={draft.status === "draft" ? "review" : "neutral"}>
                  {draft.status === "draft"
                    ? "Needs review"
                    : draft.status === "submitted"
                      ? "Submitted"
                      : "Check wallet"}
                </Badge>
                <strong>{draft.entity.name}</strong>
                <small>
                  {draft.sources.length} sources · {dateLabel(draft.updatedAt)}
                </small>
              </button>
            ))}
          </aside>
          {selected ? (
            <Editor key={selected.id} initial={selected} />
          ) : (
            <Notice>
              This draft was not found in this browser. Select one from the
              queue.
            </Notice>
          )}
        </div>
      )}
    </>
  );
}
