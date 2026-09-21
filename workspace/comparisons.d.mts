import type { FactCheck, ProviderAssessment, Report } from "../pipeline.mjs";
type Assessment = NonNullable<ProviderAssessment["assessments"]>[number];
export function googleComparison(report: Report): {
  exact: FactCheck[];
  related: FactCheck[];
  status: string;
};
export function providerComparison(
  report: Report,
  provider: string,
): { status: string; exact: Assessment[]; related: Assessment[] };
export function comparisonStatus(status: string): string;
