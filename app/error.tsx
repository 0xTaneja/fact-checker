"use client";
export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="error-page">
      <h1>This view could not load.</h1>
      <p className="muted">
        Your saved reports and drafts remain in this browser. Try opening the
        page again.
      </p>
      <button className="primary" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
