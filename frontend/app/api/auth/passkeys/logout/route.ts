/**
 * POST /api/auth/passkeys/logout — sign out of the passkey session:
 * bumps the handle's passkey-session generation, killing every passkey
 * token for the account on all devices. Code and wallet sessions are
 * untouched (use /api/auth/code/logout and the wallet logout for those).
 */
import { NextResponse, type NextRequest } from "next/server";
import { resolvePasskeyUsername } from "@/lib/server/passkey-route-auth";
import { bumpPasskeySessionVersion } from "@/lib/server/account-passkeys";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const auth = await resolvePasskeyUsername(req, body);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  await bumpPasskeySessionVersion(auth.username);
  return NextResponse.json({ ok: true, username: auth.username, signedOut: "passkey" });
}
