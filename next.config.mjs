import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // This repo sits inside a larger workspace; without an explicit root,
  // Turbopack walks up and picks the parent's lockfile.
  turbopack: { root: dirname(fileURLToPath(import.meta.url)) },

  // The pipeline reads claims.json off disk and calls out to a dozen HTTP APIs;
  // bundling it would break both. Keep it external and required at runtime.
  serverExternalPackages: ["undici"],

  outputFileTracingIncludes: {
    // claims.json is read at runtime by loadClaims(), so the tracer has to be
    // told about it — nothing imports it statically.
    "/api/check": ["./claims.json"],
  },
};

export default nextConfig;
