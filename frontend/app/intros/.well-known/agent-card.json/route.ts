import { NextResponse } from "next/server";
import { buildAssistantCard } from "@/lib/a2a/card";
import { siteUrl } from "@/lib/seo";

/**
 * GET /intros/.well-known/agent-card.json — A2A AgentCard for the Ask
 * Voicescape help desk (the hub coordinator on /intros).
 *
 * A2A Protocol v1.0.0 (Linux Foundation), §8.2: the well-known URI is the
 * standard discovery mechanism — clients fetch this to learn the agent's
 * identity and skills. The desk's agent URL is /intros, so its card lives
 * under that path (danny's card, for the site's agent at the root, lives
 * at /.well-known/agent-card.json).
 *
 * Discovery only: the desk answers in the browser chat at /intros and does
 * not yet serve A2A message/send — the card says so plainly.
 *
 * Public, unauthenticated, cacheable. No secrets, no chain access.
 */
export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json(buildAssistantCard(siteUrl()), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
