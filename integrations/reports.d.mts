import type { Report } from "../pipeline.mjs";
export function loadReport(id: string, env?: Record<string, string | undefined>): Report | null;
export function claimReviewExport(report: Report, options?: { baseUrl?: string; author?: string }): Record<string, unknown>;
