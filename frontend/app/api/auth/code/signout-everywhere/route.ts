/**
 * POST /api/auth/code/signout-everywhere — sign out of every device at
 * once: bumps the account-wide session generation (kills every
 * code/passkey token), the code-session generation, the passkey-session
 * generation, and — when a wallet is bound — the wallet generation.
 * The caller signs in again everywhere afterwards.
 *
 * Who may call: any valid session for the account — a code/passkey
 * session (the handle is in the session) or a full wallet session (the
 * handle comes from the body and ownership is proven on-chain, same as
 * the code-management routes). Agent tokens are rejected.
 */
import { NextResponse, type NextRequest } from "next/server";
import { defaultAuthPort, bumpSessionVersion } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { verifyCodeOwner } from "@/lib/server/code-route-auth";
import {
  bumpAccountSessionVersion,
  bumpCodeSessionVersion,
  getUserSigninCodeRecord,
} from "@/lib/server/user-signin-codes";
import { bumpPasskeySessionVersion } from "@/lib/server/account-passkeys";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ ok: false, error: verified.error }, { status: 401 });
  }
  const session = verified.session;
  if (session.agent) {
    return NextResponse.json(
      { ok: false, error: "agent tokens cannot sign out everywhere" },
      { status: 403 },
    );
  }
  let username: string;
  if (session.authMethod === "code" || session.authMethod === "passkey") {
    if (!session.username) {
      return NextResponse.json({ ok: false, error: "invalid session" }, { status: 401 });
    }
    username = session.username;
  } else {
    // Wallet session: the handle comes from the body and ownership is
    // proven on-chain (same as the code-management routes).
    const owner = await verifyCodeOwner(req, (body as Record<string, unknown>)?.username);
    if (!owner.ok) {
      return NextResponse.json({ ok: false, error: owner.error }, { status: owner.status });
    }
    username = owner.username;
  }
  const record = await getUserSigninCodeRecord(username);
  if (!record || record.revokedAt !== null) {
    return NextResponse.json({ ok: false, error: "no account for this handle" }, { status: 404 });
  }
  await bumpAccountSessionVersion(username);
  await bumpCodeSessionVersion(username);
  await bumpPasskeySessionVersion(username);
  if (record.ownerAddress) {
    await bumpSessionVersion(record.ownerAddress);
  }
  return NextResponse.json({
    ok: true,
    username,
    signedOut: "everywhere",
  });
}
