import { NextRequest, NextResponse } from "next/server";
import { getPageHistory } from "@/lib/server/page-history-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

/**
 * GET /api/pages/:username/history — a blockpage's version history.
 *
 *   ?cursor=<offset>&limit=<n>  newest-first list, 20 per page (the
 *   limit is clamped to 20 — a caller can never ask for the whole list
 *   at once).
 *   ?v=<nonce|tx>               one version, for the old-version view
 *   (same URL with ?v=) — 404 when no version matches.
 *
 * The service lives in lib/server/page-history-service.ts (a route
 * file may only export handlers — an exported service function fails
 * the production build's route-type check). No auth, no session:
 * every version is public verification data (signatures and
 * transaction ids the owner already published).
 */

async function pathUsername(context: { params: Promise<{ username: string }> }): Promise<string | null> {
  const { username: raw } = await context.params;
  const username = (raw ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(username)) return null;
  return username;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ username: string }> },
): Promise<NextResponse> {
  const username = await pathUsername(context);
  if (!username) {
    return NextResponse.json({ error: "unknown page" }, { status: 404 });
  }
  const url = new URL(req.url);
  const limitRaw = url.searchParams.get("limit");
  const result = await getPageHistory(username, {
    cursor: url.searchParams.get("cursor"),
    limit: limitRaw == null ? undefined : Number(limitRaw),
    version: url.searchParams.get("v"),
  });
  if (result.kind === "not-found") {
    return NextResponse.json({ error: "version not found" }, { status: 404 });
  }
  if (result.kind === "version") {
    return NextResponse.json({ ok: true, username, version: result.version });
  }
  return NextResponse.json({ ok: true, ...result.list });
}
