// The Hatchet client, and the rate limits the whole worker shares.
//
// Plain ESM like the rest of the project — `pipeline.d.mts` states the rule:
// the implementation runs with no build step, types live in a sibling .d.mts.
//
// The import path is deliberate. The package root still exports the v0 surface
// and warns that it was removed in 1.14; the live API is the `/v1` subpath, and
// because the package ships no `exports` map the file has to be named outright
// (`/v1/index.js`) or Node refuses the directory import.

import { loadEnv } from "../lib.mjs";
import { HatchetClient, RateLimitDuration } from "@hatchet-dev/typescript-sdk/v1/index.js";

// The SDK reads process.env directly. `loadEnv` starts from process.env and
// writes anything the .env file adds back into it, so calling it here is what
// makes a bare `node hatchet/worker.mjs` see the same keys the CLI does.
export const env = loadEnv();

export const hatchet = HatchetClient.init();

/**
 * Rate limits, declared once and enforced across every concurrent run.
 *
 * This is the part the hand-rolled pool in rewind.mjs cannot do. That pool
 * bounds one invocation: two rewinds at once put eight searches in flight, not
 * four, while the comment above it names Tavily's limit as the binding
 * constraint. A limit declared here is shared by every task on every worker.
 *
 * `gemini` is the one to watch, and the default is the free-tier floor.
 * Measured 2026-09-06: a free key allows 5 requests a minute for
 * gemini-3-flash, while one entity costs ~13 calls. Set GEMINI_RPM to whatever
 * the production key actually permits rather than discovering the ceiling as a
 * run full of `unchecked` facts.
 */
export const RATE_LIMITS = {
  tavily: Number(env.TAVILY_RPM ?? 40),
  gemini: Number(env.GEMINI_RPM ?? 5),
  // Onchain writes: irreversible, and paid for. Deliberately tiny.
  propose: Number(env.PROPOSE_RPM ?? 2),
};

/** Idempotent — safe on every worker start. */
export async function declareRateLimits() {
  await Promise.all(
    Object.entries(RATE_LIMITS).map(([key, limit]) =>
      hatchet.ratelimits.upsert({ key, limit, duration: RateLimitDuration.MINUTE })),
  );
  return RATE_LIMITS;
}
