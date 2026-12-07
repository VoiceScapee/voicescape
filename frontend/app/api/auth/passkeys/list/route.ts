/**
 * GET /api/auth/passkeys/list — the handle's registered passkeys
 * (public metadata only: id, label, device type, backup state, dates).
 * Any valid session for the account may list them.
 */
import { NextResponse, type NextRequest } from "next/server";
import { resolvePasskeyUsername } from "@/lib/server/passkey-route-auth";
import { listPasskeyCredentials } from "@/lib/server/account-passkeys";

export async function GET(req: NextRequest) {
  // GET has no body — the username rides the query string for wallet sessions.
  const auth = await resolvePasskeyUsername(req, {
    username: req.nextUrl.searchParams.get("username"),
  });
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  const creds = await listPasskeyCredentials(auth.username);
  return NextResponse.json({
    ok: true,
    username: auth.username,
    passkeys: creds.map((c) => ({
      credentialId: c.credentialId,
      label: c.label,
      deviceType: c.deviceType,
      backedUp: c.backedUp,
      createdAt: c.createdAt,
      lastUsedAt: c.lastUsedAt,
    })),
  });
}
