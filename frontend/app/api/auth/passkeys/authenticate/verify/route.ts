/**
 * POST /api/auth/passkeys/authenticate/verify — finish passkey sign-in:
 * verifies the assertion against the stored challenge and the
 * credential's public key, then mints a passkey session token (90 days
 * sliding). Same scope as a code session — social only, never tips,
 * publish, content updates, or minting. Town Hall forum posts and chat
 * are free for passkey sessions (off-chain, badged, weight 0 — dual-path,
 * Dec 9 2026); votes, proposals, reports, and moderation stay wallet-only.
 *
 * Body: { username, response: AuthenticationResponseJSON }.
 */
import { NextResponse, type NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { getActiveChain } from "@/lib/chains";
import { issueSessionToken } from "@/lib/server/townhall/auth";
import { renewAccountReservation, reserveHandleForAccount } from "@/lib/server/claim-reservations";
import {
  accountIdentityAddress,
  getAccountSessionVersion,
  getUserSigninCodeRecord,
  normalizeUsername,
} from "@/lib/server/user-signin-codes";
import {
  getPasskeySessionVersion,
  PASSKEY_SESSION_TTL_MS,
  verifyPasskeyAuthentication,
} from "@/lib/server/account-passkeys";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const username = normalizeUsername((body as Record<string, unknown>)?.username);
  if (!username) {
    return NextResponse.json({ ok: false, error: "invalid username" }, { status: 400 });
  }
  const response = (body as Record<string, unknown>)?.response;
  if (!response || typeof response !== "object") {
    return NextResponse.json({ ok: false, error: "a passkey authentication response is required" }, { status: 400 });
  }
  const result = await verifyPasskeyAuthentication(
    username,
    response as Parameters<typeof verifyPasskeyAuthentication>[1],
  );
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 401 });
  }
  const record = await getUserSigninCodeRecord(username);
  if (!record || record.revokedAt !== null) {
    return NextResponse.json({ ok: false, error: "invalid passkey session" }, { status: 401 });
  }
  const version = await getPasskeySessionVersion(username);
  const acctVer = await getAccountSessionVersion(username);
  if (version < 0 || acctVer < 0) {
    return NextResponse.json(
      { ok: false, error: "session store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  const nowMs = Date.now();
  const session = {
    address: accountIdentityAddress(record.username, record.ownerAddress),
    chainId: getActiveChain().chainId,
    nonce: randomBytes(16).toString("hex"),
    expiresAtMs: nowMs + PASSKEY_SESSION_TTL_MS,
  };
  const token = issueSessionToken(session, nowMs, version, {
    authMethod: "passkey",
    username,
    credentialId: result.credentialId,
    acctVer,
  });
  // Dual-path (Dec 9 2026): a sign-in renews the account's own name
  // hold (or reserves it fresh for accounts created before holds
  // shipped). Best-effort — never blocks sign-in.
  try {
    if (!(await renewAccountReservation(username))) {
      await reserveHandleForAccount(username);
    }
  } catch {
    /* name hold is best-effort at sign-in */
  }
  return NextResponse.json({
    ok: true,
    token,
    session: {
      address: session.address,
      username,
      authMethod: "passkey",
      expiresAtMs: session.expiresAtMs,
    },
  });
}
