/**
 * user-signin-codes — the unified account credential for Voicescape.
 *
 * One account per handle. The account code is the daily credential for
 * that handle — issued by the wallet (ownership proof) or at signup for
 * a handle-only account (no page yet, no wallet yet), and the bootstrap
 * for the passkey that becomes the permanent daily login (Variant B,
 * Dec 7 2026). The wallet is the ownership credential + recovery root;
 * the code never mints, rotates, or revokes itself and never touches
 * money, content, or chain writes.
 *
 * Security properties (mirroring capability-tokens.ts, which this module
 * is shaped after):
 * - The raw code is shown ONCE at issuance and never stored. KV holds
 *   only the salted SHA-256 hash. A KV dump yields no usable credential.
 *   (Pre-salt records verify with the legacy unsalted hash — see
 *   hashCode — so the 16 existing page codes keep working.)
 * - One code per handle, never per wallet. A wallet owning three pages
 *   gets three codes. Issuing a new code ROTATES (kills the old one)
 *   — there is never a second live code for the same handle.
 * - Validation is fail-closed: unknown / revoked / wrong-format codes are
 *   rejected, and comparison is constant-time.
 * - Codes do NOT expire by default (same reasoning Brandon accepted for
 *   capability tokens 2026-10-09: expiry locked testers out). The
 *   controls are instant revocation, per-code daily write caps, the
 *   failed-login lockout, the per-username failure budget, and the audit
 *   trail. An idle code lapses after ~366 days. Sessions are bounded
 *   separately (30 days sliding / 90-day absolute for code sessions,
 *   90 days sliding for passkey sessions — see the session lifetimes).
 * - A code is a bearer credential — a password, not a key. It can NEVER
 *   sign a transaction, move money, change page content, publish a page,
 *   or mint another credential. Those stay wallet-only, enforced at the
 *   routes (see the auth port's fail-closed `allowCode` default).
 * - The code binds to the HANDLE, not to a device or IP. Phone users
 *   change devices and IPs constantly; device/IP binding would lock out
 *   legitimate users. A handle with no page yet is the same account as
 *   the page it later becomes — publishing binds the page, it does not
 *   replace the account or its code.
 * - Recovery: lose the code → sign in with the wallet → issue a new one,
 *   or use a recovery code (forced rotation, §5.3). Lose the code, the
 *   wallet, the recovery codes, and every passkey → locked out. The
 *   handle stays reserved forever. The dapp cannot recover either: it
 *   never holds the wallet key and it never stores the code.
 *
 * What a code session unlocks (full social scope, §8): DMs, follows,
 * reviews, workshop replies/upvotes, guest comments / polls / pagechat
 * with attributed identity, Buddy chat metering (free leg), profile
 * actions, and — when they ship — feed posts, replies, reactions, and
 * comments (P1.4). Town Hall forum posts and chat are free for code /
 * passkey sessions (dual-path, Dec 9 2026: KV-stored, badged off-chain,
 * weight 0 — see handlers.ts); Town Hall votes, proposals, reports,
 * events, listings, and moderation stay WALLET-ONLY. Tips, page content
 * updates (on-chain or signed off-chain), publishing, and minting
 * codes/tokens are wallet-only, always. A passkey session has exactly
 * the code session's scope.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getKvStore, type KvStore } from "./store";
import { createQuotaStore, quotaLimitFromEnv, type QuotaResult } from "./quota";

/** 32-char unambiguous alphabet (no 0/O/1/I/L) — same as intro claim codes. */
export const USER_SIGNIN_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** Code body length in chars (displayed as XXXX-XXXX-XXXX-XXXX). ~80 bits. */
export const USER_SIGNIN_CODE_LENGTH = 16;
/** Display grouping: 4 groups of 4. */
const CODE_GROUP_SIZE = 4;

/** KV TTL for a code record with no expiry — lapses after this long IDLE. */
export const USER_SIGNIN_CODE_IDLE_TTL_MS = 366 * 24 * 3_600_000;
/** Failed-login lockout: this many failures on one presented code → locked. */
export const CODE_LOGIN_LOCKOUT_MAX_ATTEMPTS = 5;
/** How long a locked-out code stays locked (from the first failure). */
export const CODE_LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
/** Per-code daily write cap for KV-backed writes (DMs, follows, reviews…). */
export const USER_SIGNIN_CODE_DAILY_CAP_FALLBACK = 50;
/** Env override for the per-code daily write cap (0 = deny all code writes). */
export const USER_SIGNIN_CODE_DAILY_CAP_ENV = "USER_SIGNIN_CODE_DAILY_CAP";

/** Code-session lifetime: 30 days sliding (refresh on activity). */
export const CODE_SESSION_TTL_MS = 30 * 24 * 3_600_000;
/** Code-session absolute cap: 90 days from first issue, then re-enter the code. */
export const CODE_SESSION_ABSOLUTE_TTL_MS = 90 * 24 * 3_600_000;
/** Passkey-session lifetime: 90 days sliding, no absolute cap while in use. */
export const PASSKEY_SESSION_TTL_MS = 90 * 24 * 3_600_000;

/**
 * Per-username failure budget (§9): this many failed code logins for one
 * handle in the window locks that handle's code login for
 * USERNAME_LOGIN_LOCK_MS. The per-code lockout is per presented code
 * value — a distributed guesser can spread attempts across IPs against
 * one handle, so the budget is per handle regardless of source IP.
 * Wallet sign-in is a different credential and is unaffected.
 */
export const USERNAME_LOGIN_FAIL_MAX_ATTEMPTS = 20;
/** Rolling window for the per-username failure budget. */
export const USERNAME_LOGIN_FAIL_WINDOW_MS = 60 * 60 * 1000;
/** How long a handle's code login stays locked after the budget is spent. */
export const USERNAME_LOGIN_LOCK_MS = 15 * 60 * 1000;

const KEY_BY_HASH = "user-code:by-hash:";
const KEY_BY_USERNAME = "user-code:by-username:";
const KEY_SESSION_VERSION = "user-code:sessver:";
const KEY_LOCKOUT = "user-code:lockout:";
const KEY_AUDIT = "user-code:audit:";
const KEY_LOGIN_FAIL_USERNAME = "user-code:login-fail:";
const KEY_LOGIN_FAIL_LOCK = "user-code:login-fail-lock:";
/** Account-wide session generation — "sign out everywhere" bumps this. */
const KEY_ACCT_SESSION_VERSION = "acct:sessver:";
/** Account metadata record (createdAt, walletBoundAt, lastRecoveryUse). */
const KEY_ACCT_META = "acct:meta:";
/** Max audit entries kept per code (oldest dropped). */
const AUDIT_CAP = 50;

export interface UserSigninCodeRecord {
  /** Public handle (16 hex chars). Safe to log. */
  codeId: string;
  /** The handle this code signs into (lowercase username). */
  username: string;
  /**
   * Canonical 0x wallet address of the issuing owner (lowercase), or
   * null until a wallet binds to the account. A handle-only account has
   * no owner wallet yet; its session identity address is the derived
   * handle address (see accountIdentityAddress).
   */
  ownerAddress: string | null;
  /** SHA-256 hex of the code (salted — see `salt`). Never the code itself. */
  codeHash: string;
  /**
   * Per-code salt (32 hex chars, stored alongside the hash). The hash is
   * SHA-256(salt + normalized-code). Absent on pre-salt records, which
   * verify with the legacy unsalted hash so existing codes keep working.
   */
  salt?: string;
  /** "page" when the handle is a registered on-chain page, else "handle". */
  kind: "handle" | "page";
  /** Credential version: 1 at first issue, +1 on every rotation. */
  version: number;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface IssuedUserSigninCode {
  /** The raw code — shown ONCE. The caller must deliver it securely. */
  code: string;
  record: UserSigninCodeRecord;
  /** True when a previous code for this page was rotated away. */
  rotated: boolean;
}

export interface UserSigninCodeAuditEntry {
  ts: number;
  action: string;
  detail: string;
}

/**
 * Hash a normalized code. New records are salted: SHA-256(salt + code).
 * Pass no salt for the legacy unsalted hash — only for verifying
 * pre-salt records, never for minting.
 */
function hashCode(normalized: string, salt?: string): string {
  return createHash("sha256")
    .update(salt ? salt + normalized : normalized, "utf8")
    .digest("hex");
}

/** Fresh per-code salt (16 random bytes, hex). Stored alongside the hash. */
function generateCodeSalt(): string {
  return randomBytes(16).toString("hex");
}

/**
 * The session identity address for an account: the owner's wallet when
 * one is bound, else a deterministic address derived from the handle
 * (SHA-256("voicescape-handle:<handle>") truncated to 20 bytes).
 *
 * The derived address is NOT a wallet — no key exists for it and it can
 * never sign. It exists because the KV-backed write routes (follows,
 * DMs, reviews…) key identity on the session address, and a handle-only
 * account has no wallet address to key on. One handle → one address, so
 * a handle-only account's follows, DMs, and quotas bind to it exactly
 * like a wallet-bound account's bind to its owner wallet. When a wallet
 * later binds, the identity address becomes the wallet — tokens minted
 * before the bind stop verifying (their address no longer matches) and
 * the user signs in again with the code, once.
 */
export function accountIdentityAddress(username: string, ownerAddress: string | null): string {
  if (ownerAddress) return ownerAddress.toLowerCase();
  return (
    "0x" +
    createHash("sha256").update(`voicescape-handle:${username.toLowerCase()}`, "utf8").digest("hex").slice(0, 40)
  );
}

/**
 * Generate a fresh code: 16 chars from the unambiguous alphabet,
 * displayed as XXXX-XXXX-XXXX-XXXX. Server-side randomness only — the
 * client never generates a code.
 */
export function generateUserSigninCode(): string {
  const bytes = randomBytes(USER_SIGNIN_CODE_LENGTH);
  const chars = Array.from(bytes, (b) => USER_SIGNIN_CODE_ALPHABET[b % USER_SIGNIN_CODE_ALPHABET.length]);
  const groups: string[] = [];
  for (let i = 0; i < chars.length; i += CODE_GROUP_SIZE) {
    groups.push(chars.slice(i, i + CODE_GROUP_SIZE).join(""));
  }
  return groups.join("-");
}

/**
 * Normalize a presented code: uppercase, dashes/spaces stripped. Returns
 * null when the shape is wrong (not 16 chars from the alphabet).
 */
export function normalizeUserSigninCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const clean = input.toUpperCase().replace(/[-\s]/g, "");
  if (clean.length !== USER_SIGNIN_CODE_LENGTH) return null;
  for (const c of clean) {
    if (!USER_SIGNIN_CODE_ALPHABET.includes(c)) return null;
  }
  return clean;
}

/**
 * True when the input looks like a seed phrase (12 or 24 space-separated
 * words) — a user pasting their wallet recovery phrase into the code
 * field. Callers must reject this with an explicit error, never silently:
 * the phrase must never be sent to the server as a code attempt.
 */
export function looksLikeSeedPhrase(input: unknown): boolean {
  if (typeof input !== "string") return false;
  const words = input.trim().split(/\s+/).filter(Boolean);
  return words.length === 12 || words.length === 24;
}

/** Page usernames: 3–32 chars, lowercase letters/digits/_/-. */
export const USER_SIGNIN_USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

export function normalizeUsername(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.trim().toLowerCase();
  return USER_SIGNIN_USERNAME_RE.test(name) ? name : null;
}

function canonicalOwnerAddress(address: string): string | null {
  const a = address.trim().toLowerCase();
  return /^0x[0-9a-f]{40}$/.test(a) ? a : null;
}

function ttlFor(): number {
  return USER_SIGNIN_CODE_IDLE_TTL_MS;
}

async function readRecordByUsername(
  username: string,
  store: KvStore,
): Promise<UserSigninCodeRecord | null> {
  let raw: string | null;
  try {
    raw = await store.get(KEY_BY_USERNAME + username);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as UserSigninCodeRecord;
    if (parsed?.username !== username || typeof parsed?.codeHash !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeRecord(record: UserSigninCodeRecord, store: KvStore): Promise<void> {
  const body = JSON.stringify(record);
  const ttlMs = ttlFor();
  await store.set(KEY_BY_HASH + record.codeHash, body, ttlMs);
  await store.set(KEY_BY_USERNAME + record.username, body, ttlMs);
}

async function deleteRecord(record: UserSigninCodeRecord, store: KvStore): Promise<void> {
  await store.del(KEY_BY_HASH + record.codeHash);
  await store.del(KEY_BY_USERNAME + record.username);
}

async function appendAudit(
  codeId: string,
  entry: UserSigninCodeAuditEntry,
  store: KvStore,
): Promise<void> {
  // Best-effort — audit never blocks issuance or validation.
  try {
    const key = KEY_AUDIT + codeId;
    const raw = await store.get(key);
    let entries: UserSigninCodeAuditEntry[] = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          entries = parsed.filter(
            (e): e is UserSigninCodeAuditEntry =>
              !!e && typeof (e as UserSigninCodeAuditEntry).ts === "number",
          );
        }
      } catch {
        entries = [];
      }
    }
    entries.push(entry);
    await store.set(key, JSON.stringify(entries.slice(-AUDIT_CAP)), ttlFor());
  } catch {
    /* audit never blocks */
  }
}

export async function readUserSigninCodeAudit(
  codeId: string,
  store: KvStore = getKvStore(),
): Promise<UserSigninCodeAuditEntry[]> {
  try {
    const raw = await store.get(KEY_AUDIT + codeId);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as UserSigninCodeAuditEntry[]) : [];
  } catch {
    return [];
  }
}

/**
 * Mint (or rotate) the sign-in code for a handle. Callers must have
 * verified the caller's right to mint before calling — a wallet session
 * that owns the handle on-chain (page owners), or signup for a
 * handle-only account (ownerAddress null, kind "handle"). This function
 * trusts its inputs. Returns the raw code ONCE; it is never retrievable
 * afterwards. When a code already exists for the handle, the old hash is
 * deleted and the version bumps — the old code dies everywhere,
 * including tokens minted from it. Rotation preserves the record's kind
 * unless opts.kind says otherwise.
 */
export async function mintUserSigninCode(
  usernameInput: string,
  ownerAddressInput: string | null,
  opts: { kind?: "handle" | "page" } = {},
  store: KvStore = getKvStore(),
): Promise<IssuedUserSigninCode> {
  const username = normalizeUsername(usernameInput);
  if (!username) throw new Error("user-signin-codes: bad username");
  const ownerAddress =
    ownerAddressInput === null ? null : canonicalOwnerAddress(ownerAddressInput);
  if (ownerAddressInput !== null && !ownerAddress) {
    throw new Error("user-signin-codes: bad owner address");
  }

  const existing = await readRecordByUsername(username, store);
  const code = generateUserSigninCode();
  const normalized = normalizeUserSigninCode(code);
  if (!normalized) throw new Error("user-signin-codes: generated an invalid code");
  const salt = generateCodeSalt();
  const now = Date.now();
  const record: UserSigninCodeRecord = {
    codeId: randomBytes(8).toString("hex"),
    username,
    ownerAddress,
    codeHash: hashCode(normalized, salt),
    salt,
    kind: opts.kind ?? existing?.kind ?? (ownerAddress ? "page" : "handle"),
    version: existing ? existing.version + 1 : 1,
    createdAt: now,
    lastUsedAt: null,
    revokedAt: null,
  };
  if (existing) {
    await deleteRecord(existing, store);
  }
  await writeRecord(record, store);
  await appendAudit(record.codeId, {
    ts: now,
    action: existing ? "rotated" : "issued",
    detail: existing
      ? `code rotated for /${username} (v${record.version})`
      : `code issued for /${username}`,
  }, store);
  return { code, record, rotated: !!existing };
}

/**
 * Bootstrap an account record for a registered on-chain page whose owner
 * has never issued a code — the wallet-first half of the dual-path link
 * (Dec 9 2026). The caller MUST have already proven the wallet owns the
 * page on-chain (checkWalletOwnsPage); this function trusts its caller
 * on that point and only creates the record.
 *
 * The record needs a code hash (the store's invariant: every account has
 * exactly one code), so a code is minted and DISCARDED — the raw code is
 * never returned, shown, logged, or stored. It is 16 chars from a
 * 32-char alphabet (~80 bits) and salted-hash stored, so it is
 * unguessable in practice; the owner mints a real, visible code later
 * via POST /api/auth/code/issue with the same wallet proof, which
 * rotates this placeholder away. Returns the existing record untouched
 * when one already exists (never overwrites), null on bad input.
 */
export async function ensureAccountForPage(
  usernameInput: string,
  ownerAddressInput: string,
  store: KvStore = getKvStore(),
): Promise<UserSigninCodeRecord | null> {
  const username = normalizeUsername(usernameInput);
  const ownerAddress = canonicalOwnerAddress(ownerAddressInput);
  if (!username || !ownerAddress) return null;
  const existing = await readRecordByUsername(username, store);
  if (existing) {
    // A revoked record is dead — never bootstrap (or resurrect) from it.
    if (existing.revokedAt !== null) return null;
    return existing;
  }
  const minted = await mintUserSigninCode(username, ownerAddress, { kind: "page" }, store);
  await appendAudit(minted.record.codeId, {
    ts: Date.now(),
    action: "bootstrapped",
    detail: `account bootstrapped for /${username} from a wallet session (code minted and discarded — issue a visible code to use it)`,
  }, store);
  return minted.record;
}

/**
 * Bind (or re-bind) a wallet to an account: records the owner address
 * and, when the handle is a registered page, its kind. The code does
 * NOT change — publishing binds the page to the existing account (§2
 * defect 6). Tokens minted before the bind stop verifying (their
 * identity address no longer matches) — the user signs in again with
 * the code, once. Returns false when the handle has no account.
 */
export async function bindWalletToAccount(
  usernameInput: string,
  ownerAddressInput: string,
  kind: "handle" | "page",
  store: KvStore = getKvStore(),
): Promise<boolean> {
  const username = normalizeUsername(usernameInput);
  const ownerAddress = canonicalOwnerAddress(ownerAddressInput);
  if (!username || !ownerAddress) return false;
  const record = await readRecordByUsername(username, store);
  if (!record || record.revokedAt !== null) return false;
  record.ownerAddress = ownerAddress;
  record.kind = kind;
  await writeRecord(record, store);
  await appendAudit(record.codeId, {
    ts: Date.now(),
    action: "wallet-bound",
    detail: `wallet bound to /${username} (${kind})`,
  }, store);
  return true;
}

/** Append an audit entry to a code's trail (exported for recovery/passkey flows). */
export async function appendCodeAudit(
  codeId: string,
  action: string,
  detail: string,
  store: KvStore = getKvStore(),
): Promise<void> {
  await appendAudit(codeId, { ts: Date.now(), action, detail }, store);
}

/**
 * The live code record for a page (metadata only — the raw code is never
 * retrievable). Null when the page has no code, or the store is
 * unreachable (callers treat null as "no live code" and fail closed).
 */
export async function getUserSigninCodeRecord(
  usernameInput: string,
  store: KvStore = getKvStore(),
): Promise<UserSigninCodeRecord | null> {
  const username = normalizeUsername(usernameInput);
  if (!username) return null;
  const record = await readRecordByUsername(username, store);
  if (!record || record.revokedAt !== null) return null;
  return record;
}

export type VerifyCodeResult =
  | { ok: true; record: UserSigninCodeRecord }
  | { ok: false; error: string; locked?: boolean };

async function lockoutCount(codeHash: string, store: KvStore): Promise<number> {
  try {
    const raw = await store.get(KEY_LOCKOUT + codeHash);
    const n = raw === null ? 0 : Number.parseInt(raw, 10);
    return Number.isSafeInteger(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

/* ------------------------------------------------------------------ */
/* Per-username failure budget (§9)                                    */
/* ------------------------------------------------------------------ */

/** KV key for a handle's rolling failure count. */
export function usernameLoginFailKey(username: string): string {
  return `${KEY_LOGIN_FAIL_USERNAME}${username.toLowerCase()}`;
}

/** KV key marking a handle's code login as locked. */
export function usernameLoginLockKey(username: string): string {
  return `${KEY_LOGIN_FAIL_LOCK}${username.toLowerCase()}`;
}

/** True when the handle's code login is locked by the failure budget. */
export async function isUsernameLoginLocked(
  username: string,
  store: KvStore = getKvStore(),
): Promise<boolean> {
  try {
    return (await store.get(usernameLoginLockKey(username))) !== null;
  } catch {
    return false;
  }
}

/**
 * Record one failed code login for a handle. When the rolling budget is
 * spent, the handle's code login locks for USERNAME_LOGIN_LOCK_MS.
 * Returns true when the handle is now locked. Best-effort: a store
 * failure never blocks the rejection itself.
 */
export async function recordUsernameLoginFailure(
  username: string,
  store: KvStore = getKvStore(),
): Promise<boolean> {
  try {
    const count = await store.incr(usernameLoginFailKey(username), USERNAME_LOGIN_FAIL_WINDOW_MS);
    if (count >= USERNAME_LOGIN_FAIL_MAX_ATTEMPTS) {
      await store.set(usernameLoginLockKey(username), "1", USERNAME_LOGIN_LOCK_MS);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Clear a handle's failure count (on successful login). Best-effort. */
export async function clearUsernameLoginFailures(
  username: string,
  store: KvStore = getKvStore(),
): Promise<void> {
  try {
    await store.del(usernameLoginFailKey(username));
  } catch {
    /* best-effort */
  }
}

/**
 * Validate a presented code for a handle. Fail-closed: unknown / revoked
 * / wrong-format codes are rejected with a generic error (no hint about
 * which). Lookup is by handle first, then the presented code is hashed
 * with the record's salt and compared in constant time — pre-salt
 * records (no salt stored) verify with the legacy unsalted hash.
 *
 * Two budgets stack: the per-presented-code lockout (5 failures → 15-min
 * lock on that code value) and the per-username budget (20 failures/hour
 * per handle regardless of source IP → 15-min lock on the handle).
 * On success, both counters clear and lastUsedAt is touched (best-effort)
 * with the idle TTL refreshed.
 */
export async function verifyUserSigninCode(
  usernameInput: string,
  codeInput: unknown,
  store: KvStore = getKvStore(),
): Promise<VerifyCodeResult> {
  const username = normalizeUsername(usernameInput);
  const normalized = normalizeUserSigninCode(codeInput);
  if (!username || !normalized) {
    return { ok: false, error: "invalid sign-in code" };
  }
  // Per-username budget first: a locked handle fails fast, before any
  // hash work (and before leaking whether the code value is close).
  if (await isUsernameLoginLocked(username, store)) {
    return {
      ok: false,
      error: "too many failed sign-in attempts for this handle — try again in 15 minutes",
      locked: true,
    };
  }
  // Per-presented-code lockout (keyed on the legacy unsalted hash of the
  // presented value — it is only a counter key, never a credential).
  const legacyHash = hashCode(normalized);
  if ((await lockoutCount(legacyHash, store)) >= CODE_LOGIN_LOCKOUT_MAX_ATTEMPTS) {
    return {
      ok: false,
      error: "too many failed sign-in attempts for this code — try again in 15 minutes",
      locked: true,
    };
  }
  const record = await readRecordByUsername(username, store);
  const expected = record ? hashCode(normalized, record.salt) : null;
  const ok =
    !!record &&
    record.revokedAt === null &&
    expected !== null &&
    (() => {
      const a = Buffer.from(expected, "hex");
      const b = Buffer.from(record.codeHash, "hex");
      return a.length === b.length && timingSafeEqual(a, b);
    })();
  if (!ok) {
    // Failed attempt — count it against both budgets (best-effort; a
    // store failure must not turn into a successful login, and the
    // lockout accounting is advisory).
    try {
      await store.incr(KEY_LOCKOUT + legacyHash, CODE_LOGIN_LOCKOUT_MS);
    } catch {
      /* lockout accounting never blocks the rejection */
    }
    const nowLocked = await recordUsernameLoginFailure(username, store);
    return {
      ok: false,
      error: nowLocked
        ? "too many failed sign-in attempts for this handle — try again in 15 minutes"
        : "invalid sign-in code",
      locked: nowLocked || undefined,
    };
  }
  // Success: clear both counters and touch usage.
  try {
    await store.del(KEY_LOCKOUT + legacyHash);
  } catch {
    /* best-effort */
  }
  await clearUsernameLoginFailures(username, store);
  try {
    record.lastUsedAt = Date.now();
    await writeRecord(record, store);
  } catch {
    /* usage tracking never blocks validation */
  }
  return { ok: true, record };
}

/**
 * Revoke the page's code (wallet-proven by the caller). Deletes the hash
 * record and bumps the code-session generation, so every token minted
 * from the code dies immediately. Returns false when the page had no code.
 */
export async function revokeUserSigninCode(
  usernameInput: string,
  store: KvStore = getKvStore(),
): Promise<boolean> {
  const username = normalizeUsername(usernameInput);
  if (!username) return false;
  const record = await readRecordByUsername(username, store);
  if (!record) return false;
  await deleteRecord(record, store);
  try {
    await bumpCodeSessionVersion(username, store);
  } catch {
    /* generation bump is best-effort here — the deleted hash already fails closed */
  }
  await appendAudit(record.codeId, {
    ts: Date.now(),
    action: "revoked",
    detail: `code revoked for /${username}`,
  }, store);
  return true;
}

/* ------------------------------------------------------------------ */
/* Code-session revocation generation (sign-out kills one token set)   */
/* ------------------------------------------------------------------ */

/** KV key holding the current code-session generation for a page. */
export function codeSessionVersionKey(username: string): string {
  return `${KEY_SESSION_VERSION}${username.toLowerCase()}`;
}

/**
 * Read the page's current code-session generation. Missing key = 0 (never
 * signed out). Returns -1 when the store is unreachable or corrupt —
 * callers must treat -1 as "cannot prove validity" and fail closed.
 */
export async function getCodeSessionVersion(
  username: string,
  store: KvStore = getKvStore(),
): Promise<number> {
  let raw: string | null;
  try {
    raw = await store.get(codeSessionVersionKey(username));
  } catch {
    return -1;
  }
  if (raw == null) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : -1;
}

/**
 * Sign-out: bump the page's code-session generation, instantly
 * invalidating every outstanding code session token for that page on all
 * instances. Does NOT revoke the code itself — signing out is not the
 * same as revoking the code. Returns the new generation.
 */
export async function bumpCodeSessionVersion(
  username: string,
  store: KvStore = getKvStore(),
): Promise<number> {
  return store.incr(codeSessionVersionKey(username), USER_SIGNIN_CODE_IDLE_TTL_MS);
}

/* ------------------------------------------------------------------ */
/* Account metadata + account-wide session generation                  */
/* ------------------------------------------------------------------ */

export interface AccountMeta {
  createdAt: number;
  /** ms epoch when a wallet first bound to the account, or null. */
  walletBoundAt: number | null;
  /** ms epoch of the last recovery-code use, or null. */
  lastRecoveryUse: number | null;
  /** True when the handle has a posted intro linked to the account. */
  introLinked: boolean;
}

/** KV key for an account's metadata record. */
export function accountMetaKey(username: string): string {
  return `${KEY_ACCT_META}${username.toLowerCase()}`;
}

/** Read an account's metadata. Null when the account has none yet. */
export async function getAccountMeta(
  usernameInput: string,
  store: KvStore = getKvStore(),
): Promise<AccountMeta | null> {
  const username = normalizeUsername(usernameInput);
  if (!username) return null;
  try {
    const raw = await store.get(accountMetaKey(username));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AccountMeta>;
    if (typeof parsed?.createdAt !== "number") return null;
    return {
      createdAt: parsed.createdAt,
      walletBoundAt: typeof parsed.walletBoundAt === "number" ? parsed.walletBoundAt : null,
      lastRecoveryUse: typeof parsed.lastRecoveryUse === "number" ? parsed.lastRecoveryUse : null,
      introLinked: parsed.introLinked === true,
    };
  } catch {
    return null;
  }
}

/** Create or patch an account's metadata (best-effort merge). */
export async function setAccountMeta(
  usernameInput: string,
  patch: Partial<AccountMeta>,
  store: KvStore = getKvStore(),
): Promise<AccountMeta | null> {
  const username = normalizeUsername(usernameInput);
  if (!username) return null;
  const existing = (await getAccountMeta(username, store)) ?? {
    createdAt: Date.now(),
    walletBoundAt: null,
    lastRecoveryUse: null,
    introLinked: false,
  };
  const next: AccountMeta = { ...existing, ...patch };
  try {
    await store.set(accountMetaKey(username), JSON.stringify(next), USER_SIGNIN_CODE_IDLE_TTL_MS);
  } catch {
    return null;
  }
  return next;
}

/** KV key holding the account-wide session generation. */
export function accountSessionVersionKey(username: string): string {
  return `${KEY_ACCT_SESSION_VERSION}${username.toLowerCase()}`;
}

/**
 * Read the account-wide session generation. Missing key = 0 (never
 * signed out everywhere). Returns -1 when the store is unreachable —
 * callers must treat -1 as "cannot prove validity" and fail closed.
 */
export async function getAccountSessionVersion(
  username: string,
  store: KvStore = getKvStore(),
): Promise<number> {
  let raw: string | null;
  try {
    raw = await store.get(accountSessionVersionKey(username));
  } catch {
    return -1;
  }
  if (raw == null) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : -1;
}

/**
 * "Sign out everywhere": bump the account-wide generation, instantly
 * invalidating every code/passkey token for the account on all devices.
 * Code/passkey tokens carry this generation as `acctVer`; verification
 * rejects any token whose `acctVer` no longer matches. Wallet tokens
 * are killed separately by bumping the wallet generation (see the
 * sign-out-everywhere route). Returns the new generation.
 */
export async function bumpAccountSessionVersion(
  username: string,
  store: KvStore = getKvStore(),
): Promise<number> {
  return store.incr(accountSessionVersionKey(username), USER_SIGNIN_CODE_IDLE_TTL_MS);
}

/** Daily write cap for code sessions (env-tunable, 0 = deny all). */
export function codeWriteCapLimit(): number {
  return quotaLimitFromEnv(USER_SIGNIN_CODE_DAILY_CAP_ENV, USER_SIGNIN_CODE_DAILY_CAP_FALLBACK);
}

/**
 * Consume one unit of the page's daily code-write budget. Callers check
 * `allowed` before the write and answer 429 when false. Throws when the
 * quota store is unreachable — callers must answer 503 (fail closed),
 * never an unbounded write.
 */
export async function consumeCodeWriteCap(
  username: string,
  store: KvStore = getKvStore(),
): Promise<QuotaResult> {
  return createQuotaStore(store).consume("user-code-writes", username.toLowerCase(), codeWriteCapLimit());
}

/** Test helper: clear all user-sign-in-code + account state (shared-store prefixes). */
export async function clearUserSigninCodes(store: KvStore = getKvStore()): Promise<void> {
  await store.clearPrefix("user-code:");
  await store.clearPrefix("acct:");
  await store.clearPrefix("vs:quota:user-code-writes:");
}
