/**
 * POST /api/auth/code/recover — spend one recovery code to regain an
 * account whose code was lost. Recovery is NOT a backdoor daily login:
 * it signs in exactly once and FORCES rotation — the old code dies, a
 * new code is minted, every session for the account dies (code, passkey,
 * and wallet when one is bound), and a fresh recovery set is issued.
 *
 * The response carries the NEW code + the fresh recovery set ONCE and
 * NO session token: the caller signs in with the new code (or enrolls a
 * passkey from it). The used recovery code is gone.
 *
 * Rate limits: the shared auth IP gate (60/hr). A wrong recovery code
 * fails with the same generic 401 as a wrong sign-in code — do not leak
 * whether the handle or the code was wrong.
 */
import { NextResponse, type NextRequest } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { verifyRecoveryCode, issueRecoveryCodes } from "@/lib/server/account-recovery-codes";
import {
  appendCodeAudit,
  bumpAccountSessionVersion,
  bumpCodeSessionVersion,
  getUserSigninCodeRecord,
  mintUserSigninCode,
  normalizeUserSigninCode,
  normalizeUsername,
  setAccountMeta,
} from "@/lib/server/user-signin-codes";
import { bumpPasskeySessionVersion } from "@/lib/server/account-passkeys";
import { bumpSessionVersion } from "@/lib/server/townhall/auth";

export async function POST(req: NextRequest) {
  // Same 60/hr per-IP auth gate as wallet login (shared "auth" bucket).
  const gated = await ipGate(
    req,
    "auth",
    "IP_RATE_LIMIT_AUTH",
    60,
    "too many recovery attempts from this network — try again later",
  );
  if (gated) return gated;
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
  const recoveryCode = normalizeUserSigninCode((body as Record<string, unknown>)?.recoveryCode);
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
    // Generic on purpose: do not leak whether the username or the code was wrong.
    return NextResponse.json({ ok: false, error: "invalid username or recovery code" }, { status: 401 });
  }
  const record = await getUserSigninCodeRecord(username);
  if (!record || record.revokedAt !== null) {
    // The recovery code verified but the account record is gone — the
    // code was already spent against a deleted account. Fail closed.
    return NextResponse.json({ ok: false, error: "invalid username or recovery code" }, { status: 401 });
  }
  // Forced rotation: the old code dies, a new one is minted, the
  // recovery set is replaced, and every session for the account dies.
  let minted;
  let freshRecovery;
  try {
    minted = await mintUserSigninCode(username, record.ownerAddress, { kind: record.kind });
    freshRecovery = await issueRecoveryCodes(username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "account store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  await bumpCodeSessionVersion(username);
  await bumpPasskeySessionVersion(username);
  await bumpAccountSessionVersion(username);
  if (record.ownerAddress) {
    await bumpSessionVersion(record.ownerAddress);
  }
  await setAccountMeta(username, { lastRecoveryUse: Date.now() });
  await appendCodeAudit(
    minted.record.codeId,
    "recovered",
    `account recovered with a recovery code for /${username} — old code rotated, all sessions revoked`,
  );
  return NextResponse.json({
    ok: true,
    // Shown ONCE. The client must display them and let the owner copy
    // them; there is no later retrieval path. NO session token — the
    // caller signs in with the new code.
    code: minted.code,
    recoveryCodes: freshRecovery.codes,
    username,
  });
}
