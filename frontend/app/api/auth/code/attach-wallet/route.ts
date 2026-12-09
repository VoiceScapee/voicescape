/**
 * POST /api/auth/code/attach-wallet — bind a wallet to an account, the
 * account's ownership credential + recovery root. Two callers:
 *
 * - A code/passkey session for the handle (in the x-vs-session header)
 *   + a full wallet session token in the body { walletToken }. The
 *   wallet must be a real wallet session (not a code/passkey/agent
 *   token). For a registered page, the wallet must own the page
 *   on-chain (checkWalletOwnsPage). For a handle-only account, the
 *   wallet is simply recorded as the owner — there is no page to check.
 *
 * Binding does NOT change the code. But it changes the account identity
 * address (handle-derived → owner wallet), so tokens minted before the
 * bind stop verifying — the caller signs in again with the code, once.
 * From then on the wallet is the recovery root: lose the code and the
 * wallet re-proof mints a new one (see /api/auth/code/issue).
 *
 * Nothing here costs gas: binding is an off-chain KV record; the wallet
 * proof is a free message signature (the wallet token already exists).
 */
import { NextResponse, type NextRequest } from "next/server";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { checkWalletOwnsPage } from "@/lib/server/code-route-auth";
import { checkNameClaimable } from "@/lib/server/name-claim-check";
import {
  bindWalletToAccount,
  getUserSigninCodeRecord,
  setAccountMeta,
} from "@/lib/server/user-signin-codes";

export async function POST(req: NextRequest) {
  // Caller 1: a code/passkey session for the handle.
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ ok: false, error: verified.error }, { status: 401 });
  }
  const session = verified.session;
  if (session.agent) {
    return NextResponse.json({ ok: false, error: "agent tokens cannot attach a wallet" }, { status: 403 });
  }
  if (session.authMethod !== "code" && session.authMethod !== "passkey") {
    return NextResponse.json(
      { ok: false, error: "attach a wallet from a code or passkey session, not a wallet session" },
      { status: 400 },
    );
  }
  if (!session.username) {
    return NextResponse.json({ ok: false, error: "invalid session" }, { status: 401 });
  }
  const username = session.username;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const walletToken = (body as Record<string, unknown>)?.walletToken;
  if (typeof walletToken !== "string" || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(walletToken.trim())) {
    return NextResponse.json({ ok: false, error: "a wallet session token is required" }, { status: 400 });
  }
  // Caller 2: a full wallet session (never a derived credential).
  const walletVerified = await defaultAuthPort().verifySession(walletToken.trim());
  if (!walletVerified.ok) {
    return NextResponse.json({ ok: false, error: "invalid wallet session" }, { status: 401 });
  }
  if (walletVerified.session.agent || walletVerified.session.authMethod) {
    return NextResponse.json(
      { ok: false, error: "a full wallet session is required — not a code, passkey, or agent token" },
      { status: 403 },
    );
  }
  const walletAddress = walletVerified.session.address.toLowerCase();
  const record = await getUserSigninCodeRecord(username);
  if (!record || record.revokedAt !== null) {
    return NextResponse.json({ ok: false, error: "no account for this handle" }, { status: 404 });
  }
  // For a registered page, the wallet must own the page on-chain. For a
  // handle-only account there is no page to check — the wallet is
  // recorded as the owner.
  if (record.kind === "page") {
    const owns = await checkWalletOwnsPage(username, walletAddress);
    if (!owns.ok) {
      return NextResponse.json({ ok: false, error: owns.error }, { status: owns.status });
    }
  }
  // Dual-path (Dec 9 2026) — the "who wins" rule: a handle account may
  // not bind a wallet when the name is already registered on-chain to a
  // different wallet (contested — the on-chain registration wins the
  // name) or reserved by another account. The page branch above already
  // proved ownership, so this passes through for it.
  const claimable = await checkNameClaimable({
    username,
    accountUsername: username,
    walletAddress,
  });
  if (!claimable.claimable) {
    return NextResponse.json({ ok: false, error: claimable.reason }, { status: claimable.status });
  }
  const bound = await bindWalletToAccount(username, walletAddress, record.kind);
  if (!bound) {
    return NextResponse.json(
      { ok: false, error: "account store unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  const meta = await setAccountMeta(username, { walletBoundAt: Date.now() });
  return NextResponse.json({
    ok: true,
    username,
    ownerAddress: walletAddress,
    kind: record.kind,
    walletBoundAt: meta?.walletBoundAt ?? Date.now(),
    // Tokens minted before the bind stop verifying (the identity address
    // changed) — sign in again with the code, once.
    signInAgain: true,
  });
}
