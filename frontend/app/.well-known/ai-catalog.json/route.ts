import { NextResponse } from "next/server";

/**
 * GET /.well-known/ai-catalog.json — domain-level AI discovery (SEP-2127).
 *
 * The AI Catalog is how a client finds this domain's MCP server before
 * connecting: one entry per artifact, each either a URL to the hosted
 * Server Card or an embedded card. Clients select entries with type
 * `application/mcp-server-card+json` and follow the URL.
 *
 * Static document (no secrets, no chain access). The card itself lives
 * at <MCP URL>/server-card, i.e. /api/mcp/server-card.
 */
export const runtime = "nodejs";

export async function GET() {
  // Canonical production URL, not siteUrl(): this catalog is the
  // domain-level discovery document — it must point at the production
  // server even when rendered from a preview deployment.
  const origin = "https://voicescape.vercel.app";
  return NextResponse.json(
    {
      specVersion: "1.0",
      entries: [
        {
          identifier: "urn:air:voicescape.vercel.app:mcp:voicescape",
          type: "application/mcp-server-card+json",
          url: `${origin}/api/mcp/server-card`,
        },
      ],
    },
    {
      headers: {
        "Content-Type": "application/ai-catalog+json",
        "Cache-Control": "public, max-age=3600",
      },
    },
  );
}
