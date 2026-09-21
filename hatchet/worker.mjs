// The worker process. Run it with `npm run worker`.
//
// This is the piece Vercel cannot host: it is long-running, holds a gRPC
// connection to Hatchet, and waits for work. The Next app stays exactly as it
// is — `runRewind` is untouched, so the web UI and the CLI keep working
// in-process while this lane runs the scheduled sweeps.

import { hatchet, declareRateLimits, RATE_LIMITS, env } from "./client.mjs";
import { checkFactTask, rewindEntity, rewindSweep } from "./tasks.mjs";
import { workspaceRewind } from "./workspace-task.mjs";

// Fail loudly and early. A worker that starts without these connects fine and
// then produces nothing but `unchecked` facts, which is a much slower way to
// discover the same problem.
const missing = ["HATCHET_CLIENT_TOKEN", "GEMINI_API_KEY", "TAVILY_API_KEY"]
  .filter((k) => !env[k] || !String(env[k]).trim());
if (missing.length) {
  console.error(`worker: missing required env: ${missing.join(", ")}`);
  process.exit(1);
}

const limits = await declareRateLimits();
console.log(`worker: rate limits per minute — ${Object.entries(limits).map(([k, v]) => `${k} ${v}`).join(", ")}`);
if (limits.gemini <= 5) {
  console.warn("worker: GEMINI_RPM is at the free-tier floor (5/min); one entity costs ~13 calls. Set GEMINI_RPM to the paid tier's limit in production.");
}

// Say out loud whether this worker can change anything on Geo. A proposal is
// public and asks people to vote, so "which mode am I in" should never be a
// question answered by reading the source.
const mode = env.REWIND_PROPOSE ?? "off";
console.log(`worker: proposals ${mode === "send" ? "ENABLED — will file on-chain proposals" : mode === "dry" ? "dry run — composed and pinned to IPFS, never signed" : "off"}`);
if (mode === "send" && !env.REWIND_AUTHOR_SPACE_ID) {
  console.error("worker: REWIND_PROPOSE=send but no REWIND_AUTHOR_SPACE_ID — the checker has no space to propose as");
  process.exit(1);
}

// Slots are parallelism, NOT rate limiting — the declared per-minute budgets do
// that. Setting slots low to slow API calls deadlocks the worker instead: both
// `sweep` and `check-facts` occupy a slot while awaiting children that need
// slots of their own. With slots: 1 the sweep started, logged its entity count,
// and hung forever. Keep enough headroom for the deepest parent chain
// (sweep → rewind-entity → check-facts → children) plus the fan-out.
const slots = Math.max(Number(env.WORKER_SLOTS ?? 10), 6);

const worker = await hatchet.worker("rewind-worker", {
  workflows: [rewindEntity, checkFactTask, rewindSweep, workspaceRewind],
  slots,
});

console.log(`worker: registered rewind-entity, check-fact, rewind-sweep (cron ${env.SWEEP_CRON ?? "0 3 * * *"}) — waiting for work`);
await worker.start();
