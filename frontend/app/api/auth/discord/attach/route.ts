/**
 * POST /api/auth/discord/attach — claim a pending Discord link after sign-in.
 * Signed-in only. Reads the `vs_discord_pending` cookie, writes the
 * pending link to the account, deletes the pending KV key, clears the
 * cookie. Single-use: a second attach 404s.
 * No cookie / expired → 404 `{ ok:false, error:"no pending link" }`.
 */
import { NextResponse, type NextRequest } from "next/server";
import {
  DISCORD_PENDING_COOKIE,
  consumePendingLink,
  publicProfileOf,
  putDiscordLink,
  resolveSignedInHandle,
} from "@/lib/server/discord-link";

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
  const token = req.cookies.get(DISCORD_PENDING_COOKIE)?.value;
  if (!token) {
    return NextResponse.json({ ok: false, error: "no pending link" }, { status: 404 });
  }
  const link = await consumePendingLink(token);
  if (!link) {
    return NextResponse.json({ ok: false, error: "no pending link" }, { status: 404 });
  }
  try {
    await putDiscordLink(sess.username, link);
  } catch {
    return NextResponse.json(
      { ok: false, error: "discord store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  const res = NextResponse.json({ ok: true, discord: publicProfileOf(link) });
  res.cookies.set(DISCORD_PENDING_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return res;
}
