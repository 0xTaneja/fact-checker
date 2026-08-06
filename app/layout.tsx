import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Geo claim fact-checker",
  description:
    "Check a claim against independent sources — news, official documents, blogs, forums, and X — with a verdict from the evidence and a verdict from the research engine.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
