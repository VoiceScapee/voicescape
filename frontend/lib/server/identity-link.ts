/**
 * identity-link — the one verified store both dual-path directions read.
 *
 * A Voicescape account is ONE record, not two parallel identities: the
 * user-signin-codes record (handle, owner wallet, kind, code version)
 * plus the account meta (walletBoundAt) plus the passkey credential set.
 * The wallet-first direction (passkey enrollment from a wallet session)
 * and the code-first direction (attach-wallet from a code/passkey
 * session) both read and write this same record — see
 * `ensureAccountForPage` (wallet-first bootstrap) and
 * `bindWalletToAccount` (code-first bind) in user-signin-codes.ts.
 *
 * Nothing here mints credentials, moves money, or touches the chain:
 * it only reads the link, so any route or handler can call it to answer
 * "are this handle and this wallet the same account?".
 */
import {
  getAccountMeta,
  getUserSigninCodeRecord,
  normalizeUsername,
} from "./user-signin-codes";
import { listPasskeyCredentials } from "./account-passkeys";
import type { KvStore } from "./store";

export interface LinkedIdentity {
  /** Lowercase handle. */
  username: string;
  /** "page" when the handle is a registered on-chain page, else "handle". */
  kind: "handle" | "page";
  /** Bound owner wallet (canonical 0x, lowercase), or null until a wallet binds. */
  ownerAddress: string | null;
  /** ms epoch when a wallet was first bound, or null. */
  walletBoundAt: number | null;
  /** Number of enrolled passkeys on the account. */
  passkeyCount: number;
  /** Code credential version at read time. */
  codeVersion: number;
  // Note: a revoked record reads as null (getUserSigninCodeRecord fails
  // closed) — there is no "revoked but readable" state to report.
}

/**
 * Read the verified handle↔wallet link for a handle. Null when no
 * account record exists for the handle — the caller must not invent
 * one. The read is fail-closed on store errors (null, not a guess).
 */
export async function getLinkedIdentity(
  usernameInput: string,
  store?: KvStore,
): Promise<LinkedIdentity | null> {
  const username = normalizeUsername(usernameInput);
  if (!username) return null;
  let record;
  try {
    record = await getUserSigninCodeRecord(username, store);
  } catch {
    return null;
  }
  if (!record) return null;
  let meta: Awaited<ReturnType<typeof getAccountMeta>> = null;
  try {
    meta = await getAccountMeta(username, store);
  } catch {
    meta = null;
  }
  let passkeyCount = 0;
  try {
    passkeyCount = (await listPasskeyCredentials(username, store)).length;
  } catch {
    passkeyCount = 0;
  }
  return {
    username: record.username,
    kind: record.kind,
    ownerAddress: record.ownerAddress,
    walletBoundAt: meta?.walletBoundAt ?? null,
    passkeyCount,
    codeVersion: record.version,
  };
}

/**
 * True when the wallet is the bound owner of the handle's account —
 * the check both link directions share before treating a wallet
 * session and a handle session as the same account.
 */
export async function isWalletLinkedToHandle(
  usernameInput: string,
  walletAddressInput: string,
  store?: KvStore,
): Promise<boolean> {
  const link = await getLinkedIdentity(usernameInput, store);
  if (!link || !link.ownerAddress) return false;
  return link.ownerAddress === walletAddressInput.trim().toLowerCase();
}
