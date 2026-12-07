/**
 * Shared auth for the /api/auth/passkeys/* management routes (register
 * options/verify, remove, list, logout): any valid session for the
 * account may manage its passkeys.
 *
 * - Code/passkey sessions carry the handle in the session.
 * - Wallet sessions take the handle from the body and prove ownership:
 *   on-chain (checkWalletOwnsPage) for registered pages, or the bound
 *   owner address on the record for handle-only accounts.
 *
 * Agent tokens are rejected. A passkey session may manage passkeys
 * (it is the same credential family), but it may never mint a code
 * (see code-route-auth.ts).
 */
import type { NextRequest } from "next/server";
import { defaultAuthPort } from "./townhall/auth";
import { sessionCredentialFrom } from "./townhall/route-auth";
import { checkWalletOwnsPage } from "./code-route-auth";
import { getUserSigninCodeRecord, normalizeUsername } from "./user-signin-codes";

export type PasskeyRouteAuth =
  | { ok: true; username: string }
  | { ok: false; status: number; error: string };

export async function resolvePasskeyUsername(
  req: NextRequest,
  body: unknown,
): Promise<PasskeyRouteAuth> {
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return { ok: false, status: 401, error: verified.error };
  }
  const session = verified.session;
  if (session.agent) {
    return { ok: false, status: 403, error: "agent tokens cannot manage passkeys" };
  }
  if (session.authMethod === "code" || session.authMethod === "passkey") {
    if (!session.username) {
      return { ok: false, status: 401, error: "invalid session" };
    }
    return { ok: true, username: session.username };
  }
  // Wallet session: the handle comes from the body; ownership is proven
  // on-chain for pages, or against the bound owner address for
  // handle-only accounts.
  const username = normalizeUsername((body as Record<string, unknown>)?.username);
  if (!username) {
    return { ok: false, status: 400, error: "invalid username" };
  }
  const record = await getUserSigninCodeRecord(username);
  if (!record || record.revokedAt !== null) {
    return { ok: false, status: 404, error: "no account for this handle" };
  }
  if (record.kind === "page") {
    const owns = await checkWalletOwnsPage(username, session.address);
    if (!owns.ok) {
      return { ok: false, status: owns.status, error: owns.error };
    }
    return { ok: true, username };
  }
  if (!record.ownerAddress || record.ownerAddress !== session.address.toLowerCase()) {
    return {
      ok: false,
      status: 403,
      error: "this wallet is not bound to the account — attach it from a code session first",
    };
  }
  return { ok: true, username };
}
