/**
 * GET /api/auth/discord/login — start the Discord OAuth flow.
 *
 * Mints a single-use state nonce, stores it (10-min TTL), and 302s to
 * discord.com/oauth2/authorize (identify scope only). When the
 * requester is already signed in, their handle rides in the state so
 * the callback can link directly. Anonymous requesters are NOT 401'd
 * here — they link after sign-in via the pending flow.
 * 503 JSON when the Discord client is not configured.
 */
import { NextResponse, type NextRequest } from "next/server";
import {
  createDiscordState,
  discordAuthorizeUrl,
  discordClientConfig,
  resolveSignedInHandle,
} from "@/lib/server/discord-link";

export async function GET(req: NextRequest) {
  const config = discordClientConfig();
  if (!config) {
    return NextResponse.json({ ok: false, error: "discord not configured" }, { status: 503 });
  }
  // Best-effort: a signed-in requester links directly; anyone else
  // goes through the pending flow after sign-in.
  const sess = await resolveSignedInHandle(req, req.nextUrl.searchParams.get("username"));
  const handle = sess.ok ? sess.username : null;
  let state;
  try {
    state = await createDiscordState(handle);
  } catch {
    return NextResponse.json(
      { ok: false, error: "discord store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  return NextResponse.redirect(discordAuthorizeUrl(state.nonce, config), 302);
}
