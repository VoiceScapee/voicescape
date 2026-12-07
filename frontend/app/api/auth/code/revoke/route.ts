/**
 * POST /api/auth/code/revoke — permanently delete the handle's sign-in
 * code. Every token minted from it fails closed immediately. The page
 * keeps its on-chain registration and its wallet sign-in; only the code
 * path dies.
 *
 * Two proofs are accepted:
 * - Full wallet session + on-chain ownership (the normal path).
 * - A recovery code in the body { username, recoveryCode } (no session
 *   needed — the recovery code IS the proof). The recovery set is
 *   deleted too, and every session for the account dies. A handle-only
 *   account with no passkey and no wallet is then locked out and the
 *   handle stays reserved forever — the response says so plainly.
 *
 * Idempotent: revoking a handle with no code returns revoked:false.
 */
import { NextResponse, type NextRequest } from "next/server";
import { verifyCodeOwner } from "@/lib/server/code-route-auth";
import {
  bumpAccountSessionVersion,
  bumpCodeSessionVersion,
  getUserSigninCodeRecord,
  normalizeUserSigninCode,
  normalizeUsername,
  revokeUserSigninCode,
} from "@/lib/server/user-signin-codes";
import { clearRecoveryCodes, verifyRecoveryCode } from "@/lib/server/account-recovery-codes";
import { bumpPasskeySessionVersion, passkeyCount } from "@/lib/server/account-passkeys";
import { bumpSessionVersion } from "@/lib/server/townhall/auth";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const fields = body as Record<string, unknown>;
  // Recovery-proof path: a recovery code in the body is the proof.
  if (typeof fields.recoveryCode === "string" && fields.recoveryCode.trim()) {
    const username = normalizeUsername(fields.username);
    if (!username) {
      return NextResponse.json({ ok: false, error: "invalid username" }, { status: 400 });
    }
    const recoveryCode = normalizeUserSigninCode(fields.recoveryCode);
    if (!recoveryCode) {
      return NextResponse.json(
        { ok: false, error: "invalid recovery code format — 16 letters and numbers in 4 groups" },
        { status: 400 },
      );
    }
    const verified = await verifyRecoveryCode(username, recoveryCode);
    if (!verified.ok) {
      if (verified.unavailable) {
        return NextResponse.json(
          { ok: false, error: "recovery store unavailable — try again in a moment" },
          { status: 503 },
        );
      }
      return NextResponse.json({ ok: false, error: "invalid username or recovery code" }, { status: 401 });
    }
    const record = await getUserSigninCodeRecord(username);
    if (!record) {
      return NextResponse.json({ ok: true, username, revoked: false });
    }
    let revoked: boolean;
    try {
      revoked = await revokeUserSigninCode(username);
    } catch {
      return NextResponse.json(
        { ok: false, error: "code store unavailable — try again in a moment" },
        { status: 503 },
      );
    }
    await clearRecoveryCodes(username);
    await bumpCodeSessionVersion(username);
    await bumpPasskeySessionVersion(username);
    await bumpAccountSessionVersion(username);
    if (record.ownerAddress) {
      await bumpSessionVersion(record.ownerAddress);
    }
    const passkeys = await passkeyCount(username);
    const lockedOut =
      record.kind === "handle" && !record.ownerAddress && passkeys === 0;
    return NextResponse.json({
      ok: true,
      username,
      revoked,
      ...(lockedOut
        ? {
            warning:
              "This account now has no code, no recovery codes, no passkey, and no wallet. It is locked out and this handle stays reserved forever.",
          }
        : {}),
    });
  }
  // Wallet path (unchanged): full wallet session + on-chain ownership.
  const owner = await verifyCodeOwner(req, fields.username);
  if (!owner.ok) {
    return NextResponse.json({ ok: false, error: owner.error }, { status: owner.status });
  }
  let revoked: boolean;
  try {
    revoked = await revokeUserSigninCode(owner.username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "code store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  return NextResponse.json({ ok: true, username: owner.username, revoked });
}
