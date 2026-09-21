import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import "./workspace.css";
import "./research.css";
import { Suspense } from "react";
import { WorkspaceProvider } from "./components/WorkspaceProvider";
import { Shell } from "./components/Shell";
import { Loading } from "./components/ui";

const inter = localFont({
  src: "./fonts/inter-variable.woff2",
  weight: "100 900",
  variable: "--font-interface",
  display: "swap",
});
const jetbrains = localFont({
  src: "./fonts/jetbrains-mono-latin.woff2",
  weight: "400 500",
  variable: "--font-record",
  display: "swap",
  preload: false,
});

export const metadata: Metadata = {
  title: { default: "Geo Verification", template: "%s · Geo Verification" },
  description:
    "Check a claim against independent sources — news, official documents, blogs, forums, and X — with a verdict from the evidence and a verdict from the research engine.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrains.variable}`}>
      <body>
        <WorkspaceProvider>
          <Shell>
            <Suspense fallback={<Loading />}>{children}</Suspense>
          </Shell>
        </WorkspaceProvider>
      </body>
    </html>
  );
}
