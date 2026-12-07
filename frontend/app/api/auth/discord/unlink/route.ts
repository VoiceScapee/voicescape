/**
 * DELETE /api/auth/discord/unlink — remove the signed-in owner's
 * Discord link. Signed-in owner only. Returns `{ ok:true }`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { deleteDiscordLink, resolveSignedInHandle } from "@/lib/server/discord-link";

export async function DELETE(req: NextRequest) {
  const sess = await resolveSignedInHandle(req, req.nextUrl.searchParams.get("username"));
  if (!sess.ok) {
    return NextResponse.json({ ok: false, error: sess.error }, { status: sess.status });
  }
  await deleteDiscordLink(sess.username);
  return NextResponse.json({ ok: true });
}
