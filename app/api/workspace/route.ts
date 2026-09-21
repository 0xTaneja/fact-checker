import { authorized, privateHeaders } from "../access";
import { sourceRegistry } from "../../../source-registry.mjs";
export const dynamic = "force-dynamic";
export function GET(req: Request) {
  let sourceApproval = null;
  if (authorized(req)) {
    try {
      sourceApproval = sourceRegistry().metadata;
    } catch {
      /* shown as unavailable */
    }
  }
  return Response.json(
    {
      authRequired: Boolean(process.env.ACCESS_PASSWORD),
      unlocked: authorized(req),
      ...(authorized(req)
        ? {
            hatchet: Boolean(process.env.HATCHET_CLIENT_TOKEN),
            proposals: Boolean(process.env.REWIND_AUTHOR_SPACE_ID),
            network: "Geo testnet",
            research: Boolean(process.env.GEMINI_API_KEY),
            search: Boolean(process.env.TAVILY_API_KEY),
            extraction: Boolean(process.env.FIRECRAWL_API_KEY),
            sourceApproval,
            providerMode:
              process.env.FACTCHECK_PROVIDER_MODE === "evidence"
                ? "evidence"
                : "shadow",
          }
        : {}),
    },
    { headers: privateHeaders },
  );
}
