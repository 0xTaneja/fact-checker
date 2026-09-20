import SavedReport from "./saved-report";

export const metadata = { title: "Saved fact-check report", robots: { index: false, follow: false } };
export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SavedReport id={id} />;
}
