/**
 * GET /api/auth/discord/callback?code&state — finish the Discord OAuth flow.
 *
 * Verifies + consumes the state nonce (single-use; missing/expired/
 * reused → redirect `/?discord=error&reason=bad_state`, never a 500
 * with a stack). Exchanges the code, fetches /users/@me, then:
 *   - signed-in requester → link record, redirect `/?discord=connected`;
 *   - anonymous requester → pending link + HttpOnly cookie, redirect
 *     `/?discord=pending` (POST /api/auth/discord/attach claims it
 *     after sign-in).
 * Any Discord API failure → redirect `/?discord=error&reason=discord`
 * (one log line, error class only — never tokens or bodies).
 */
import { NextResponse, type NextRequest } from "next/server";
import {
  DISCORD_PENDING_COOKIE,
  DISCORD_PENDING_TTL_MS,
  consumeDiscordState,
  createPendingLink,
  discordClientConfig,
  exchangeDiscordCode,
  putDiscordLink,
  resolveSignedInHandle,
} from "@/lib/server/discord-link";

function redirect(req: NextRequest, query: string): NextResponse {
  return NextResponse.redirect(new URL(`/?discord=${query}`, req.nextUrl.origin), 302);
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const code = params.get("code");
  const stateNonce = params.get("state");
  if (params.get("error")) {
    console.error("[discord] callback failed: discord");
    return redirect(req, "error&reason=discord");
  }
  if (!code || !stateNonce) {
    return redirect(req, "error&reason=bad_state");
  }
  const state = await consumeDiscordState(stateNonce);
  if (!state) {
    return redirect(req, "error&reason=bad_state");
  }
  if (!discordClientConfig()) {
    console.error("[discord] callback failed: not configured");
    return redirect(req, "error&reason=discord");
  }
  const exchanged = await exchangeDiscordCode(code);
  if (!exchanged.ok) {
    console.error(`[discord] callback failed: ${exchanged.error}`);
    return redirect(req, "error&reason=discord");
  }
  // The handle rides in the state when login started signed-in; the
  // requester may also have signed in during the OAuth round-trip.
  let handle = state.handle;
  if (!handle) {
    const sess = await resolveSignedInHandle(req);
    if (sess.ok) handle = sess.username;
  }
  if (handle) {
    try {
      await putDiscordLink(handle, exchanged.link);
    } catch {
      console.error("[discord] callback failed: discord");
      return redirect(req, "error&reason=discord");
    }
    return redirect(req, "connected");
  }
  let token: string;
  try {
    token = await createPendingLink(exchanged.link);
  } catch {
    console.error("[discord] callback failed: discord");
    return redirect(req, "error&reason=discord");
  }
  const res = redirect(req, "pending");
  res.cookies.set(DISCORD_PENDING_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(DISCORD_PENDING_TTL_MS / 1000),
    secure: process.env.NODE_ENV === "production",
  });
  return res;
}
