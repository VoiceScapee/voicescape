/**
 * account-recovery-codes — the spare credential for wallet-less accounts.
 *
 * A set of 8 single-use recovery codes, issued alongside the account code
 * at signup (and on demand from a signed-in session). Each code is 16
 * chars from the same unambiguous alphabet as the account code (~80
 * bits, clearing NIST SP 800-63B-4's 64-bit floor for saved recovery
 * codes). Hash-only storage, one KV record per handle, marked used on
 * first presentation and then deleted.
 *
 * Use (§5.3, §6f): a recovery code signs in exactly once and FORCES
 * rotation — the recover route invalidates the old account code, mints
 * a new one, bumps the session generations (all sessions die), and shows
 * the new account code + a fresh recovery set once. The used recovery
 * code is gone. Recovery ends in cleanup (NIST §4.2 discipline).
 *
 * A recovery code can never mint another credential except through that
 * forced rotation, and a recovery-code sign-in can do nothing else first
 * — recovery is not a backdoor daily login.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getKvStore, type KvStore } from "./store";
import {
  USER_SIGNIN_CODE_IDLE_TTL_MS,
  generateUserSigninCode,
  normalizeUserSigninCode,
} from "./user-signin-codes";

/** Recovery codes per set (§5.3). */
export const RECOVERY_CODE_SET_SIZE = 8;

/** KV key holding a handle's recovery-code set. */
const KEY_RECOVERY = "acct:recovery:";

export interface RecoveryCodeEntry {
  /** SHA-256(salt + normalized code), hex. Never the code itself. */
  hash: string;
  used: boolean;
}

export interface RecoveryCodeSet {
  /** Public handle (16 hex chars). Safe to log. */
  setId: string;
  username: string;
  /** Per-set salt (32 hex chars), stored alongside the hashes. */
  salt: string;
  codes: RecoveryCodeEntry[];
  createdAt: number;
}

function hashRecoveryCode(normalized: string, salt: string): string {
  return createHash("sha256").update(salt + normalized, "utf8").digest("hex");
}

function recoveryKey(username: string): string {
  return `${KEY_RECOVERY}${username.toLowerCase()}`;
}

/** Generate a fresh set of 8 recovery codes (raw — shown ONCE). */
export function generateRecoveryCodes(): string[] {
  const codes: string[] = [];
  for (let i = 0; i < RECOVERY_CODE_SET_SIZE; i++) {
    codes.push(generateUserSigninCode());
  }
  return codes;
}

async function readSet(username: string, store: KvStore): Promise<RecoveryCodeSet | null> {
  let raw: string | null;
  try {
    raw = await store.get(recoveryKey(username));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as RecoveryCodeSet;
    if (
      parsed?.username !== username.toLowerCase() ||
      typeof parsed?.salt !== "string" ||
      !Array.isArray(parsed?.codes)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function writeSet(set: RecoveryCodeSet, store: KvStore): Promise<void> {
  await store.set(recoveryKey(set.username), JSON.stringify(set), USER_SIGNIN_CODE_IDLE_TTL_MS);
}

/**
 * Issue a fresh set of 8 recovery codes for a handle. Replaces any
 * existing set — the old codes die with it. Returns the raw codes ONCE;
 * they are never retrievable afterwards.
 */
export async function issueRecoveryCodes(
  usernameInput: string,
  store: KvStore = getKvStore(),
): Promise<{ codes: string[]; setId: string }> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    throw new Error("account-recovery-codes: bad username");
  }
  const codes = generateRecoveryCodes();
  const salt = randomBytes(16).toString("hex");
  const set: RecoveryCodeSet = {
    setId: randomBytes(8).toString("hex"),
    username,
    salt,
    codes: codes.map((c) => {
      const normalized = normalizeUserSigninCode(c);
      if (!normalized) throw new Error("account-recovery-codes: generated an invalid code");
      return { hash: hashRecoveryCode(normalized, salt), used: false };
    }),
    createdAt: Date.now(),
  };
  await writeSet(set, store);
  return { codes, setId: set.setId };
}

export type VerifyRecoveryResult =
  | { ok: true; setId: string }
  | { ok: false; error: string; unavailable?: boolean };

/**
 * Verify a presented recovery code. On success the code is marked used
 * (single-use) BEFORE returning — a store failure to mark it used fails
 * closed (unavailable, 503) so the code is never left half-consumed.
 * Generic error on purpose: do not leak whether the handle or the code
 * was wrong.
 */
export async function verifyRecoveryCode(
  usernameInput: string,
  codeInput: unknown,
  store: KvStore = getKvStore(),
): Promise<VerifyRecoveryResult> {
  const username = usernameInput.trim().toLowerCase();
  const normalized = normalizeUserSigninCode(codeInput);
  if (!/^[a-z0-9_-]{3,32}$/.test(username) || !normalized) {
    return { ok: false, error: "invalid recovery code" };
  }
  const set = await readSet(username, store);
  if (!set) return { ok: false, error: "invalid recovery code" };
  const presented = hashRecoveryCode(normalized, set.salt);
  const idx = set.codes.findIndex((entry) => {
    if (entry.used) return false;
    const a = Buffer.from(presented, "hex");
    const b = Buffer.from(entry.hash, "hex");
    return a.length === b.length && timingSafeEqual(a, b);
  });
  if (idx < 0) return { ok: false, error: "invalid recovery code" };
  // Mark used first — a failed write fails closed, the code stays unused.
  set.codes[idx] = { ...set.codes[idx], used: true };
  try {
    await writeSet(set, store);
  } catch {
    return { ok: false, error: "recovery store unavailable — try again in a moment", unavailable: true };
  }
  return { ok: true, setId: set.setId };
}

/** How many unused recovery codes a handle has left (0 when none issued). */
export async function countRemainingRecoveryCodes(
  usernameInput: string,
  store: KvStore = getKvStore(),
): Promise<number> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) return 0;
  const set = await readSet(username, store);
  if (!set) return 0;
  return set.codes.filter((c) => !c.used).length;
}

/** Delete a handle's recovery-code set (revocation hygiene). Best-effort. */
export async function clearRecoveryCodes(
  usernameInput: string,
  store: KvStore = getKvStore(),
): Promise<void> {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) return;
  try {
    await store.del(recoveryKey(username));
  } catch {
    /* best-effort */
  }
}
