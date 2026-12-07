/**
 * Shared auth for the /api/auth/code/* routes (issue / rotate / revoke /
 * status): a FULL wallet session that owns the username on-chain.
 *
 * A code or passkey session can never mint, rotate, or revoke a code —
 * a derived credential can never mint another credential (same rule as
 * agent tokens). Agent tokens are rejected here too. Ownership is proven the
 * same way Town Hall proves it (handlers.ts requirePageOwner): the
 * Registry's owner for the username, compared to the session address via
 * the mirror node's account resolution (handles long-zero vs alias EVM
 * forms of the same account), with a canonical-address fallback.
 */
import type { NextRequest } from "next/server";
import { defaultAuthPort, type VerifiedSession } from "./townhall/auth";
import { sessionCredentialFrom } from "./townhall/route-auth";
import { defaultRegistryPort } from "./townhall/registry-check";
import { defaultMirrorPort } from "./townhall/mirror";
import { canonicalAddress } from "../session-message";
import { normalizeUsername } from "./user-signin-codes";

/**
 * True when a handle is a live, claimed Registry page (on-chain lookup).
 * Null when the registry is unreachable — callers fail closed.
 * Exported for the signup route, which must 409 when a handle is already
 * a page: a handle-only account may never shadow a registered page.
 */
export async function isRegisteredPage(username: string): Promise<boolean | null> {
  try {
    return (await defaultRegistryPort().resolvePage(username)) !== null;
  } catch {
    return null;
  }
}

export type CodeOwnerCheck =
  | {
      ok: true;
      session: VerifiedSession;
      username: string;
      /** Canonical 0x owner address (lowercase). */
      ownerAddress: string;
    }
  | { ok: false; status: number; error: string };

/**
 * Check that a wallet address owns a handle on-chain: the handle must
 * be a live Registry page and the wallet must be its owner. Ownership is
 * proven the same way Town Hall proves it (handlers.ts
 * requirePageOwner): the Registry's owner for the username, compared to
 * the wallet via the mirror node's account resolution (handles long-zero
 * vs alias EVM forms of the same account), with a canonical-address
 * fallback. Returns the canonical owner address on success.
 */
export async function checkWalletOwnsPage(
  username: string,
  walletAddress: string,
): Promise<
  | { ok: true; ownerAddress: string }
  | { ok: false; status: number; error: string }
> {
  let page: { owner: string; ownerType: 0 | 1 } | null;
  try {
    page = await defaultRegistryPort().resolvePage(username);
  } catch {
    return { ok: false, status: 503, error: "registry unavailable — try again in a moment" };
  }
  if (!page) {
    return { ok: false, status: 404, error: `username "${username}" is not registered on-chain` };
  }
  // Ownership: mirror-node account resolution for both sides (long-zero
  // vs alias forms of the same account resolve to the same 0.0.x), with a
  // canonical-address fallback when the mirror is unreachable.
  let ownerMatch = false;
  try {
    const mirror = defaultMirrorPort();
    const [ownerId, sessionId] = await Promise.all([
      mirror.resolveAccountId(page.owner),
      mirror.resolveAccountId(walletAddress),
    ]);
    if (ownerId && sessionId) {
      ownerMatch = ownerId === sessionId;
    } else {
      const ownerCanonical = canonicalAddress(page.owner);
      ownerMatch = !!ownerCanonical && ownerCanonical === walletAddress;
    }
  } catch {
    const ownerCanonical = canonicalAddress(page.owner);
    ownerMatch = !!ownerCanonical && ownerCanonical === walletAddress;
  }
  if (!ownerMatch) {
    return {
      ok: false,
      status: 403,
      error: `this wallet does not own the "${username}" page — sign in with the page owner's wallet`,
    };
  }
  return { ok: true, ownerAddress: walletAddress.toLowerCase() };
}

/**
 * Verify the caller is a full wallet session that owns `username`
 * on-chain. `body` is the already-parsed JSON body (or null when the
 * route takes the username from the query string).
 */
export async function verifyCodeOwner(
  req: NextRequest,
  usernameInput: unknown,
): Promise<CodeOwnerCheck> {
  // allowCode: true so a code token VERIFIES here and the explicit
  // 403 below can tell its owner, in plain words, to use the wallet —
  // with the port default (allowCode false) a code token would fail
  // verification first and the caller would only see a bare 401.
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return { ok: false, status: 401, error: verified.error };
  }
  if (verified.session.agent) {
    return { ok: false, status: 403, error: "agent tokens cannot manage sign-in codes" };
  }
  if (verified.session.authMethod === "code") {
    return {
      ok: false,
      status: 403,
      error: "a sign-in code cannot manage sign-in codes — sign in with your wallet",
    };
  }
  if (verified.session.authMethod === "passkey") {
    return {
      ok: false,
      status: 403,
      error: "a passkey cannot manage sign-in codes — sign in with your wallet",
    };
  }
  const username = normalizeUsername(usernameInput);
  if (!username) {
    return { ok: false, status: 400, error: "invalid username" };
  }
  const owns = await checkWalletOwnsPage(username, verified.session.address);
  if (!owns.ok) {
    return { ok: false, status: owns.status, error: owns.error };
  }
  return { ok: true, session: verified.session, username, ownerAddress: owns.ownerAddress };
}
