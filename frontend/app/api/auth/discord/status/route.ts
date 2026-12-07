/**
 * GET /api/auth/discord/status — the signed-in owner's Discord link.
 * `{ ok, linked, discord: { id, username, globalName, avatarUrl } | null,
 *   dismissed }`. 401 when anonymous. The shape is public-safe: no
 * token fields ever leave the server.
 */
import { NextResponse, type NextRequest } from "next/server";
import {
  getDiscordDismissed,
  getDiscordLink,
  publicProfileOf,
  resolveSignedInHandle,
} from "@/lib/server/discord-link";

export async function GET(req: NextRequest) {
  const sess = await resolveSignedInHandle(req, req.nextUrl.searchParams.get("username"));
  if (!sess.ok) {
    return NextResponse.json({ ok: false, error: sess.error }, { status: sess.status });
  }
  const [link, dismissed] = await Promise.all([
    getDiscordLink(sess.username),
    getDiscordDismissed(sess.username),
  ]);
  return NextResponse.json({
    ok: true,
    linked: link !== null,
    discord: link ? publicProfileOf(link) : null,
    dismissed,
  });
}
