/**
 * POST /api/auth/code/logout — sign out of a code session. Bumps the
 * page's code-session generation, which instantly kills every token
 * minted from the current code — without revoking the code itself (the
 * code still works to sign in again) and without touching the wallet
 * session (different generation, different key).
 *
 * The caller authenticates with the code session itself, so this route
 * verifies with { allowCode: true }.
 */
import { NextResponse, type NextRequest } from "next/server";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { bumpCodeSessionVersion } from "@/lib/server/user-signin-codes";

export async function POST(req: NextRequest) {
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ ok: false, error: verified.error }, { status: 401 });
  }
  if (verified.session.authMethod !== "code" || !verified.session.username) {
    return NextResponse.json(
      { ok: false, error: "this endpoint signs out a code session, not a wallet session" },
      { status: 400 },
    );
  }
  const version = await bumpCodeSessionVersion(verified.session.username);
  if (version < 0) {
    return NextResponse.json(
      { ok: false, error: "session store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  return NextResponse.json({ ok: true, username: verified.session.username });
}
