/**
 * POST /api/auth/discord/dismiss — remember that the signed-in owner
 * dismissed the Discord-connect popup (flag lives a year).
 * Signed-in only. Returns `{ ok:true }`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { resolveSignedInHandle, setDiscordDismissed } from "@/lib/server/discord-link";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const sess = await resolveSignedInHandle(
    req,
    (body as Record<string, unknown>)?.username ?? req.nextUrl.searchParams.get("username"),
  );
  if (!sess.ok) {
    return NextResponse.json({ ok: false, error: sess.error }, { status: sess.status });
  }
  try {
    await setDiscordDismissed(sess.username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "discord store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  return NextResponse.json({ ok: true });
}
