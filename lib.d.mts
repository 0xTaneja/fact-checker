// Types for lib.mjs — see pipeline.d.ts for why the implementation is plain ESM.

export interface BenchmarkClaim {
  id: string;
  claim: string;
  story_date?: string | null;
  origin_urls?: string[];
  expected?: string | null;
  kind?: string;
}

export function loadEnv(): Record<string, string | undefined>;
export function loadClaims(): BenchmarkClaim[];
export function originHosts(claim: { origin_urls?: string[] }): string[];
export function buildPrompt(claim: BenchmarkClaim): string;
export function parseJson(text: string | null | undefined): unknown;
export function resolveRedirect(url: string, timeoutMs?: number): Promise<string>;
