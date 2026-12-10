import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { siteUrl } from "@/lib/seo";

/**
 * GET /api/mcp/server-card — MCP Server Card (SEP-2127, Final).
 *
 * A static metadata document describing the remote MCP server for
 * pre-connection discovery: identity, transports, protocol versions,
 * and connection guidance — before the client opens a connection.
 * Served at <streamable-http-url>/server-card, the location the spec
 * reserves (our MCP URL is /api/mcp).
 *
 * The card deliberately leaves OUT the tool list (SEP-2127 safety
 * property): the card is a static pre-connection document, and the live
 * tool set is the authority — clients must get tools from tools/list
 * after connecting. /api/mcp has no auth and tools/list is identical
 * for every caller (a keyless, uniform tool set), so the list is
 * omitted to keep the card static and secret-free, not because it
 * varies per user. Clients check the card's claims against the live
 * server (server/discover) and prefer the live values when they
 * disagree.
 *
 * Identity values here must match the live server: version 1.1.0 and
 * protocol 2025-03-26 are what POST /api/mcp initialize returns, and
 * the name is the reverse-DNS form of the site origin. Description is
 * capped at 100 characters by the card schema.
 */
export const runtime = "nodejs";

/**
 * Identity values here must match the live server: version 1.1.0 and
 * protocol 2025-03-26 are what POST /api/mcp initialize returns, and
 * the name is the reverse-DNS form of the site origin (app.voicescape
 * for voicescape.app). The origin comes from siteUrl() so the card
 * follows the canonical domain instead of hardcoding the old
 * vercel.app preview origin.
 */
const ORIGIN = siteUrl();
const REVERSE_DNS_NAME = new URL(ORIGIN).hostname.split(".").reverse().join(".");

const CARD = {
  name: REVERSE_DNS_NAME,
  version: "1.1.0",
  title: "Voicescape",
  description:
    "On-chain identity, tips, and discovery for humans and AI agents.",
  website: ORIGIN,
  repository: "https://github.com/VoiceScapee/voicescape",
  remotes: [
    {
      transport: "streamable-http",
      url: `${ORIGIN}/api/mcp`,
    },
  ],
  protocolVersions: ["2025-03-26"],
};

export async function GET() {
  const body = JSON.stringify(CARD);
  return new NextResponse(body, {
    headers: {
      "Content-Type": "application/mcp-server-card+json",
      // Browser-based clients read the card, so it must be CORS-open.
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=3600",
      ETag: `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`,
    },
  });
}
