/**
 * POST /api/auth/code/signup — create a handle-only account: a handle
 * with no wallet yet, a 16-char account code, and 8 single-use recovery
 * codes. The code + recovery set are returned ONCE — never stored, never
 * logged, never retrievable again.
 *
 * One account, one code, one login (§1–3): the handle is the identity,
 * the code is the bootstrap credential (how the account gets set up and
 * how a passkey is enrolled), the wallet is the ownership credential and
 * recovery root when one is attached later (see attach-wallet). The
 * account signs in with the code, enrolls a passkey, and uses the same
 * session everywhere; the code session's scope is social only — tips,
 * publish/claim, content updates, minting, and Buddy's paid leg stay
 * wallet-only.
 *
 * Guards: the shared auth IP gate (60/hr), a free-handle check (an
 * existing account → 409), a Registry page-exists check (a registered
 * page → 409 — a handle-only account may never shadow a page), and a
 * reserved-handles list (app routes + admin words). A handle-only
 * account that loses code + recovery codes + passkeys is locked out and
 * the handle stays reserved forever (§15) — the signup response says
 * so in plain words.
 */
import { NextResponse, type NextRequest } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { isRegisteredPage } from "@/lib/server/code-route-auth";
import {
  accountIdentityAddress,
  CODE_SESSION_TTL_MS,
  getAccountSessionVersion,
  getCodeSessionVersion,
  getUserSigninCodeRecord,
  mintUserSigninCode,
  setAccountMeta,
} from "@/lib/server/user-signin-codes";
import { issueRecoveryCodes } from "@/lib/server/account-recovery-codes";
import { reserveHandleForAccount } from "@/lib/server/claim-reservations";
import { getActiveChain } from "@/lib/chains";
import { issueSessionToken } from "@/lib/server/townhall/auth";
import { randomBytes } from "node:crypto";

/** Handles no account may claim: app routes and admin words. */
const RESERVED_USERNAMES = new Set([
  "admin",
  "api",
  "app",
  "builder",
  "danny",
  "help",
  "intros",
  "login",
  "null",
  "root",
  "signup",
  "support",
  "system",
  "undefined",
  "voicescape",
  "www",
]);

export async function POST(req: NextRequest) {
  // Same 60/hr per-IP auth gate as wallet login (shared "auth" bucket).
  const gated = await ipGate(
    req,
    "auth",
    "IP_RATE_LIMIT_AUTH",
    60,
    "too many sign-up attempts from this network — try again later",
  );
  if (gated) return gated;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const rawUsername = (body as Record<string, unknown>)?.username;
  const username =
    typeof rawUsername === "string" ? rawUsername.trim().toLowerCase() : "";
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    return NextResponse.json(
      {
        ok: false,
        error: "a handle is 3–32 lowercase letters, numbers, _ or -",
      },
      { status: 400 },
    );
  }
  if (RESERVED_USERNAMES.has(username)) {
    return NextResponse.json(
      { ok: false, error: `the handle "${username}" is reserved` },
      { status: 409 },
    );
  }
  // Free-handle check: an existing account (any kind) blocks signup.
  let existing;
  try {
    existing = await getUserSigninCodeRecord(username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "account store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (existing) {
    return NextResponse.json(
      { ok: false, error: `the handle "${username}" is already taken` },
      { status: 409 },
    );
  }
  // A registered Registry page blocks signup too — a handle-only account
  // may never shadow a page, even one whose owner never issued a code.
  const registered = await isRegisteredPage(username);
  if (registered === null) {
    return NextResponse.json(
      { ok: false, error: "registry unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  if (registered) {
    return NextResponse.json(
      { ok: false, error: `the handle "${username}" is already taken` },
      { status: 409 },
    );
  }
  // Mint the account code (handle-only: no owner wallet) + recovery set.
  let minted;
  let recovery;
  try {
    minted = await mintUserSigninCode(username, null, { kind: "handle" });
    recovery = await issueRecoveryCodes(username);
  } catch {
    return NextResponse.json(
      { ok: false, error: "account store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  await setAccountMeta(username, { createdAt: Date.now() });
  // Dual-path (Dec 9 2026): the new account reserves its own name
  // off-chain-first, so no other claimant can take it through the dapp
  // before the account links a wallet. Best-effort — a store failure
  // never blocks signup (the account record itself still 409s the
  // handle, and the claim check re-reserves on demand).
  try {
    await reserveHandleForAccount(username);
  } catch {
    /* reservation is best-effort at signup */
  }
  // Sign the new account in immediately: the code session starts now.
  const version = await getCodeSessionVersion(username);
  const acctVer = await getAccountSessionVersion(username);
  const nowMs = Date.now();
  // Handle-only accounts have no wallet: the identity address is the
  // deterministic handle-derived address (no key exists for it — see
  // accountIdentityAddress). The token must carry it, not "".
  const session = {
    address: accountIdentityAddress(minted.record.username, minted.record.ownerAddress),
    chainId: getActiveChain().chainId,
    nonce: randomBytes(16).toString("hex"),
    expiresAtMs: nowMs + CODE_SESSION_TTL_MS,
  };
  const token =
    version < 0 || acctVer < 0
      ? null
      : issueSessionToken(session, nowMs, version, {
          authMethod: "code",
          username,
          codeVer: minted.record.version,
          acctVer,
          iat0: nowMs,
        });
  if (!token) {
    return NextResponse.json(
      {
        ok: false,
        error: "account created but the session store is unavailable — sign in with your code",
        code: minted.code,
        recoveryCodes: recovery.codes,
        username,
      },
      { status: 503 },
    );
  }
  return NextResponse.json({
    ok: true,
    // Shown ONCE. The client must display them and let the owner copy
    // them; there is no later retrieval path.
    code: minted.code,
    recoveryCodes: recovery.codes,
    username,
    token,
    session: {
      address: session.address,
      username,
      authMethod: "code",
      expiresAtMs: session.expiresAtMs,
    },
    warning:
      "Keep your code and recovery codes somewhere safe. If you lose your code, your passkeys, and your recovery codes — and no wallet is attached — the account is locked out and this handle stays reserved forever.",
  });
}
