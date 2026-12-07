/**
 * POST /api/auth/code/rotate — replace the handle's sign-in code with a
 * fresh one. Same shape as /issue (issue rotates when a code already
 * exists); a dedicated route so the UI can say "Rotate" plainly.
 *
 * Two proofs are accepted:
 * - Full wallet session + on-chain ownership (the normal path). The
 *   recovery set is untouched — no recovery code was spent.
 * - A recovery code in the body { username, recoveryCode } (no session
 *   needed — the recovery code IS the proof). The spent code is gone, a
 *   fresh recovery set is issued with the new code, and every session
 *   for the account dies (same forced-rotation discipline as /recover).
 *
 * A code/passkey session can never rotate a code — a derived credential
 * can never mint another credential.
 */
import { NextResponse, type NextRequest } from "next/server";
import { verifyCodeOwner } from "@/lib/server/code-route-auth";
import {
  appendCodeAudit,
  bumpAccountSessionVersion,
  bumpCodeSessionVersion,
  getUserSigninCodeRecord,
  mintUserSigninCode,
  normalizeUserSigninCode,
  normalizeUsername,
} from "@/lib/server/user-signin-codes";
import { issueRecoveryCodes, verifyRecoveryCode } from "@/lib/server/account-recovery-codes";
import { bumpPasskeySessionVersion } from "@/lib/server/account-passkeys";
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
    if (!record || record.revokedAt !== null) {
      return NextResponse.json({ ok: false, error: "invalid username or recovery code" }, { status: 401 });
    }
    let minted;
    let freshRecovery;
    try {
      minted = await mintUserSigninCode(username, record.ownerAddress, { kind: record.kind });
      freshRecovery = await issueRecoveryCodes(username);
    } catch {
      return NextResponse.json(
        { ok: false, error: "code store unavailable — try again in a moment" },
        { status: 503 },
      );
    }
    await bumpCodeSessionVersion(username);
    await bumpPasskeySessionVersion(username);
    await bumpAccountSessionVersion(username);
    if (record.ownerAddress) {
      await bumpSessionVersion(record.ownerAddress);
    }
    await appendCodeAudit(
      minted.record.codeId,
      "rotated",
      `code rotated with a recovery code for /${username} — all sessions revoked`,
    );
    return NextResponse.json({
      ok: true,
      code: minted.code,
      recoveryCodes: freshRecovery.codes,
      username,
      codeId: minted.record.codeId,
      version: minted.record.version,
      rotated: minted.rotated,
    });
  }
  // Wallet path (unchanged): full wallet session + on-chain ownership.
  const owner = await verifyCodeOwner(req, fields.username);
  if (!owner.ok) {
    return NextResponse.json({ ok: false, error: owner.error }, { status: owner.status });
  }
  let minted;
  try {
    minted = await mintUserSigninCode(owner.username, owner.ownerAddress);
  } catch {
    return NextResponse.json(
      { ok: false, error: "code store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  return NextResponse.json({
    ok: true,
    code: minted.code,
    username: owner.username,
    codeId: minted.record.codeId,
    version: minted.record.version,
    rotated: minted.rotated,
  });
}
