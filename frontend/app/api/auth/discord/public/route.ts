/**
 * GET /api/auth/discord/public?username=<handle> — PUBLIC, no auth.
 * Badge data for a blockpage: `{ ok, linked, discord: { username,
 * avatarUrl } | null }`. Only what the user consented to share by
 * linking. Unknown/invalid handle → `{ ok:true, linked:false, discord:null }`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { badgeProfileOf, getDiscordLink } from "@/lib/server/discord-link";
import { normalizeUsername } from "@/lib/server/user-signin-codes";

export async function GET(req: NextRequest) {
  const handle = normalizeUsername(req.nextUrl.searchParams.get("username"));
  if (!handle) {
    return NextResponse.json({ ok: true, linked: false, discord: null });
  }
  const link = await getDiscordLink(handle);
  if (!link) {
    return NextResponse.json({ ok: true, linked: false, discord: null });
  }
  return NextResponse.json({ ok: true, linked: true, discord: badgeProfileOf(link) });
}
