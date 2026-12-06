/**
 * user-signin-codes — per-page sign-in codes for published blockpage owners.
 *
 * The wallet + Hedera contracts exist for exactly two things: building the
 * blockpage (publish) and starting the identity (blockpage / human / agent)
 * + tips jar. After that, the owner signs in with their own unique code —
 * shaped like the agents' intro claim code — and posts/interacts with that.
 * HashPack / the wallet stays the secure backup (recovery), not the daily
 * driver.
 *
 * Security properties (mirroring capability-tokens.ts, which this module
 * is shaped after):
 * - The raw code is shown ONCE at issuance and never stored. KV holds
 *   only the SHA-256 hash. A KV dump yields no usable credential.
 * - One code per page (username), never per wallet. A wallet owning three
 *   pages gets three codes. Issuing a new code ROTATES (kills the old one)
 *   — there is never a second live code for the same page.
 * - Validation is fail-closed: unknown / revoked / wrong-format codes are
 *   rejected, and comparison is constant-time.
 * - Codes do NOT expire by default (same reasoning Brandon accepted for
 *   capability tokens 2026-10-09: expiry locked testers out). The controls
 *   are instant revocation, per-code daily write caps, the failed-login
 *   lockout, and the audit trail. An idle code lapses after ~366 days.
 * - A code is a bearer credential — a password, not a key. It can NEVER
 *   sign a transaction, move money, change page content, publish a page,
 *   or mint another credential. Those stay wallet-only, enforced at the
 *   routes (see the auth port's fail-closed `allowCode` default).
 * - The code binds to the PAGE (username), not to a device or IP. Phone
 *   users change devices and IPs constantly; device/IP binding would lock
 *   out legitimate users.
 * - Recovery: lose the code → sign in with the wallet → issue a new one.
 *   Lose both the code and wallet access → locked out of code sign-in.
 *   The dapp cannot recover either: it never holds the wallet key and it
 *   never stores the code.
 *
 * What a code unlocks (Option B — Brandon, 2026-12-06): DMs, follows,
 * reviews, workshop replies/upvotes, guest comments / polls / pagechat
 * with attributed identity, Buddy chat metering, profile actions. Town
 * Hall stays WALLET-ONLY: code sessions are explicitly rejected on every
 * Town Hall write path (see handlers.ts requireSession). Tips, page
 * content updates (on-chain or signed off-chain), publishing, and minting
 * codes/tokens are wallet-only, always.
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

const KEY_BY_HASH = "user-code:by-hash:";
const KEY_BY_USERNAME = "user-code:by-username:";
const KEY_SESSION_VERSION = "user-code:sessver:";
const KEY_LOCKOUT = "user-code:lockout:";
const KEY_AUDIT = "user-code:audit:";
/** Max audit entries kept per code (oldest dropped). */
const AUDIT_CAP = 50;

export interface UserSigninCodeRecord {
  /** Public handle (16 hex chars). Safe to log. */
  codeId: string;
  /** The page this code signs into (lowercase username). */
  username: string;
  /** Canonical 0x wallet address of the issuing owner (lowercase). */
  ownerAddress: string;
  /** SHA-256 hex of the normalized code. Never the code itself. */
  codeHash: string;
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

function hashCode(normalized: string): string {
  return createHash("sha256").update(normalized, "utf8").digest("hex");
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

async function readRecordByHash(
  codeHash: string,
  store: KvStore,
): Promise<UserSigninCodeRecord | null> {
  let raw: string | null;
  try {
    raw = await store.get(KEY_BY_HASH + codeHash);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as UserSigninCodeRecord;
    if (typeof parsed?.username !== "string" || typeof parsed?.codeHash !== "string") return null;
    // Constant-time compare of the hashes (both 64-hex → 32 bytes).
    const a = Buffer.from(codeHash, "hex");
    const b = Buffer.from(parsed.codeHash, "hex");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return parsed;
  } catch {
    return null;
  }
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
 * Mint (or rotate) the sign-in code for a page. Callers must have verified
 * the caller's wallet session owns the username on-chain before calling —
 * this function trusts its inputs. Returns the raw code ONCE; it is never
 * retrievable afterwards. When a code already exists for the page, the old
 * hash is deleted and the version bumps — the old code dies everywhere,
 * including tokens minted from it.
 */
export async function mintUserSigninCode(
  usernameInput: string,
  ownerAddressInput: string,
  store: KvStore = getKvStore(),
): Promise<IssuedUserSigninCode> {
  const username = normalizeUsername(usernameInput);
  if (!username) throw new Error("user-signin-codes: bad username");
  const ownerAddress = canonicalOwnerAddress(ownerAddressInput);
  if (!ownerAddress) throw new Error("user-signin-codes: bad owner address");

  const existing = await readRecordByUsername(username, store);
  const code = generateUserSigninCode();
  const normalized = normalizeUserSigninCode(code);
  if (!normalized) throw new Error("user-signin-codes: generated an invalid code");
  const now = Date.now();
  const record: UserSigninCodeRecord = {
    codeId: randomBytes(8).toString("hex"),
    username,
    ownerAddress,
    codeHash: hashCode(normalized),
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

/**
 * Validate a presented code for a page. Fail-closed: unknown / revoked /
 * wrong-format codes are rejected with a generic error (no hint about
 * which). Failed attempts count against the presented code — 5 failures
 * lock that code value for 15 minutes. On success, touches lastUsedAt
 * (best-effort) and refreshes the idle TTL.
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
  const codeHash = hashCode(normalized);
  if ((await lockoutCount(codeHash, store)) >= CODE_LOGIN_LOCKOUT_MAX_ATTEMPTS) {
    return {
      ok: false,
      error: "too many failed sign-in attempts for this code — try again in 15 minutes",
      locked: true,
    };
  }
  const record = await readRecordByHash(codeHash, store);
  if (!record || record.username !== username || record.revokedAt !== null) {
    // Failed attempt — count it (best-effort; a store failure must not
    // turn into a successful login, and the lockout is advisory).
    try {
      await store.incr(KEY_LOCKOUT + codeHash, CODE_LOGIN_LOCKOUT_MS);
    } catch {
      /* lockout accounting never blocks the rejection */
    }
    return { ok: false, error: "invalid sign-in code" };
  }
  // Success: clear any lockout counter for this code value and touch usage.
  try {
    await store.del(KEY_LOCKOUT + codeHash);
  } catch {
    /* best-effort */
  }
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
/* Per-code daily write cap                                            */
/* ------------------------------------------------------------------ */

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

/** Test helper: clear all user-sign-in-code state (shared-store prefix). */
export async function clearUserSigninCodes(store: KvStore = getKvStore()): Promise<void> {
  await store.clearPrefix("user-code:");
  await store.clearPrefix("vs:quota:user-code-writes:");
}
