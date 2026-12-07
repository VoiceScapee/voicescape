/**
 * Voicescape Social Town Hall — wallet-signature session verification.
 *
 * Sign-in flow:
 *  1. The client signs an EIP-4361-style "Sign in with Voicescape" message
 *     (see ../../../session-message.ts) and POSTs { message, signature }
 *     ONCE to /api/auth/login. (Hedera wallets sign a 1-tinybar
 *     self-transfer carrying the login challenge in its memo instead —
 *     same effect, verified against the mirror node.)
 *  2. The server verifies the wallet signature (EVM: ecrecover; Hedera:
 *     Ed25519 against the mirror-node account key), binds the nonce, and
 *     issues a session token: an HMAC-signed (SESSION_SECRET) payload
 *     carrying address/chainId/nonce/expiry plus a revocation generation
 *     (`ver`). The token stays valid until the user signs out — there is
 *     no time-based expiry in practice (the `exp` claim is a 10-year
 *     structural backstop).
 *  3. The client sends the token in the `x-vs-session` header on every
 *     write. Verification is HMAC + expiry + a KV revocation-generation
 *     check — no mirror-node lookup, no per-request asymmetric crypto,
 *     works across N instances.
 *
 * Verification:
 *  - token path (string credential): HMAC verified with SESSION_SECRET,
 *    backstop expiry enforced from the token itself, and the token's
 *    generation must match the wallet's current generation in the shared
 *    store (missing key = generation 0 = the wallet never signed out).
 *  - legacy path ({ message, signature } object, used by /api/auth/login):
 *    message parses and passes semantic validation (app, chain id, nonce,
 *    issued-at/expiry, ORIGIN binding) — see session-message.ts
 *  - EVM sessions (0x address): ethers.verifyMessage must recover the
 *    claimed address
 *  - Hedera sessions (0.0.x address): the account's public key is fetched
 *    from the mirror node and the signature is verified against it —
 *    Ed25519 with Node's crypto, ECDSA (secp256k1) with @noble/curves
 *    (wallets sign keccak256(message), same convention as the Hedera SDK).
 *    Only ED25519 and ECDSA_SECP256K1 keys are supported — anything else
 *    is rejected, never faked.
 *
 * BEARER-TOKEN CAVEAT (do not soften this): the session token IS the
 * credential until the wallet's owner signs out. Anyone holding it can
 * write as that wallet; there is no per-request wallet signature.
 * Sign-out is genuine server-side revocation, not just client cleanup:
 * POST /api/auth/logout bumps the wallet's generation in the shared
 * store (`sessver:<address>`), and every outstanding token with an older
 * generation stops verifying on all instances immediately.
 * The login challenge itself is short-lived (15 minutes) AND single-use
 * for minting: a leaked sign-in message or login transaction cannot be
 * replayed into a fresh session after the victim signed out — only a NEW
 * wallet signature mints a new session. The nonce claim below rejects ANY
 * second presentation of a challenge (identical or different signature).
 * A lost-response retry within 60s does not re-mint: POST /api/auth/login
 * answers it from its idempotency record with the SAME already-issued
 * token — and after sign-out that token is invalid anyway (the generation
 * bump), which is the correct outcome. The generation check is what kills
 * issued tokens; single-use is what stops fresh ones being minted from a
 * spent challenge.
 * The real backstop remains: high-value actions (e.g. a marketplace
 * purchase) are signed by the wallet on-chain, not by the session.
 *  - nonces are claimed in the shared store with the session's expiry as
 *    TTL: the same nonce presented with a different signature is rejected
 *    on every instance.
 *
 * PRODUCTION CONFIG (fail closed): SESSION_SECRET and APP_ORIGIN are
 * required when NODE_ENV=production. Any auth attempt without them throws
 * instead of silently weakening security. Dev falls back with loud
 * warnings.
 *
 * The key fetcher is injectable so tests never touch the network.
 */

import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as cryptoVerify } from "crypto";
import { ethers } from "ethers";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { getActiveChain } from "../../chains";
import { getKvStore, type KvStore } from "../store";
import {
  accountIdentityAddress,
  CODE_SESSION_ABSOLUTE_TTL_MS,
  getAccountSessionVersion,
  getCodeSessionVersion,
  getUserSigninCodeRecord,
} from "../user-signin-codes";
import { getPasskeyCredential, getPasskeySessionVersion } from "../account-passkeys";
import { mirrorBaseUrl } from "./topics";
import { toMirrorTxId } from "../../tx-confirm";
import {
  canonicalAddress,
  hexToBytes,
  isHederaAccountId,
  validateSignInMessage,
  CLOCK_SKEW_MS,
  LOGIN_CHALLENGE_WINDOW_MS,
  SESSION_TTL_MS,
  type SessionCredential,
} from "../../session-message";

export type { SessionCredential };

export interface VerifiedSession {
  /** Canonical 0x address (lowercase) for registry-owner comparisons. */
  address: string;
  chainId: number;
  nonce: string;
  expiresAtMs: number;
  /**
   * How this session authenticated. Absent/"wallet" = a wallet signature
   * (the normal path). "code" = a per-handle sign-in code (see
   * ../user-signin-codes.ts); "passkey" = a WebAuthn passkey (see
   * ../account-passkeys.ts). Code and passkey sessions act as the
   * handle's identity, never as a wallet — they cannot sign, move money,
   * change page content, or touch Town Hall. Routes must treat them as a
   * weaker credential: the auth port REJECTS them unless the caller
   * passes { allowCode: true } (fail-closed default, same shape as
   * allowAgent). A passkey session has exactly the code session's scope.
   */
  authMethod?: "wallet" | "code" | "passkey";
  /**
   * Present ONLY on code sessions: the page username the code belongs to
   * (lowercase). The session's address is the account identity address
   * (the page owner's wallet, or the handle-derived address for a
   * handle-only account — see accountIdentityAddress).
   */
  username?: string;
  /**
   * Present ONLY on code sessions: the code credential version at mint
   * time. Rotation/revocation bumps the stored version, which kills
   * tokens minted from the old code.
   */
  codeVer?: number;
  /**
   * Present ONLY on passkey sessions: the credential ID the session was
   * minted from. Removing the credential kills tokens minted from it.
   */
  credentialId?: string;
  /**
   * Present ONLY on code/passkey sessions: the account-wide session
   * generation at mint time ("sign out everywhere" kills older tokens).
   */
  acctVer?: number;
  /**
   * Present ONLY on code sessions: the first-issue ms epoch of the
   * code session — the 90-day absolute cap runs from here.
   */
  iat0?: number;
  /**
   * Present ONLY when the credential was a scoped agent token (v2).
   * The agent may act solely as this username — never as the wallet's
   * human page, never as a mod, never on admin paths. Absent for full
   * human sessions. Routes must treat a missing `agent` as "full access"
   * and a present one as "scoped" — never the reverse.
   */
  agent?: { username: string };
}

/** Options for AuthPort.verifySession. */
export interface VerifyOptions {
  /**
   * When true, scoped agent tokens (v2) are accepted and returned with
   * `session.agent` set. When false/omitted (the default), agent tokens
   * are REJECTED — this is the fail-closed default every existing route
   * gets without changes. Only explicitly allowlisted routes opt in.
   */
  allowAgent?: boolean;
  /**
   * When true, per-page sign-in-code sessions are accepted and returned
   * with `session.authMethod === "code"` + `session.username` set. When
   * false/omitted (the default), code tokens are REJECTED — this is the
   * fail-closed default every existing route gets without changes. Only
   * explicitly allowlisted routes opt in (DMs, follows, reviews,
   * workshop replies/upvotes, guest comments / polls / pagechat identity,
   * Buddy chat metering, profile actions). Town Hall, tips, page content,
   * publishing, minting, admin, and agent-inbox routes never opt in.
   */
  allowCode?: boolean;
}

export type VerifyResult =
  | { ok: true; session: VerifiedSession }
  | {
      ok: false;
      error: string;
      /**
       * Present only when verification itself could not complete (e.g.
       * the store was unreachable for the revocation check) — as opposed
       * to the credential being invalid. Callers that must not confuse
       * "can't tell" with "no" (like the build-credit endpoint) check this.
       */
      code?: "unavailable";
    };

export interface AccountKey {
  keyHex: string; // raw hex, no 0x
  keyType: string; // e.g. "ED25519" or "ECDSA_SECP256K1" (mirror-node _type)
}

export interface AuthPort {
  verifySession(cred: unknown, opts?: VerifyOptions): Promise<VerifyResult>;
}

export interface AuthPortOpts {
  /** Override the expected chain id (tests). Defaults to the active chain. */
  chainId?: () => number;
  /** Override the mirror-node account key lookup (tests). */
  fetchAccountKey?: (accountId: string) => Promise<AccountKey | null>;
  /** Override "now" (tests). */
  nowMs?: () => number;
  /**
   * Override the origin sign-in messages must be addressed to (tests).
   * Defaults to APP_ORIGIN / NEXT_PUBLIC_APP_URL. Null skips the origin
   * check (local dev only — production must set APP_ORIGIN, otherwise a
   * signature minted for a phishing site would verify here).
   */
  origin?: () => string | null;
}

/**
 * The canonical origin sign-in messages must be addressed to (EIP-4361
 * "uri" binding). In production this is REQUIRED — fail closed instead of
 * silently accepting signatures minted for any site.
 */
export function appOriginFromEnv(): string | null {
  const raw = (process.env.APP_ORIGIN ?? process.env.NEXT_PUBLIC_APP_URL ?? "").trim();
  return raw ? raw : null;
}

let originWarned = false;

/**
 * Resolve the required sign-in origin. Throws in production when
 * unconfigured (fail closed); warns once in dev and returns null (check
 * skipped, local dev only).
 */
export function requireAppOrigin(): string | null {
  const origin = appOriginFromEnv();
  if (origin) return origin;
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "[auth] APP_ORIGIN is required in production — refusing to verify sign-ins " +
        "without origin binding (a signature minted for a phishing site would verify). " +
        "Set APP_ORIGIN (or NEXT_PUBLIC_APP_URL) to the deployment's public origin, e.g. https://voicescape.app",
    );
  }
  if (!originWarned) {
    originWarned = true;
    console.warn(
      "[auth] WARNING: APP_ORIGIN is not set — sign-in origin binding is SKIPPED. " +
        "This is only acceptable in local dev. Production refuses to boot auth without it.",
    );
  }
  return null;
}

let secretWarned = false;

/**
 * The HMAC secret that signs stateless session tokens. Required in
 * production (fail closed); dev falls back to a hardcoded value with a
 * loud warning (tokens then don't survive a secret change — fine for
 * dev, fatal for prod, hence the throw above).
 *
 * Generate with: openssl rand -hex 32
 */
export function getSessionSecret(): string {
  const secret = (process.env.SESSION_SECRET ?? "").trim();
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "[auth] SESSION_SECRET is required in production — refusing to issue or verify " +
        "session tokens without it. Generate one with `openssl rand -hex 32` and set SESSION_SECRET.",
    );
  }
  if (!secretWarned) {
    secretWarned = true;
    console.warn(
      "[auth] WARNING: SESSION_SECRET is not set — using an insecure dev default. " +
        "Session tokens are forgeable by anyone who reads this source. " +
        "Set SESSION_SECRET in production (the server refuses to run auth without it).",
    );
  }
  return "dev-only-session-secret-NEVER-use-in-production";
}

/* ------------------------------------------------------------------ */
/* Stateless session tokens (HMAC, no server storage)                  */
/* ------------------------------------------------------------------ */

export interface SessionTokenClaims {
  /** Token format version. */
  v: 1;
  /** Canonical address (0x lowercase). */
  addr: string;
  chainId: number;
  nonce: string;
  /** Issued-at, ms epoch. */
  iat: number;
  /** Expiry, ms epoch (10-year structural backstop — sessions end at sign-out, not by time). */
  exp: number;
  /**
   * Revocation generation. For wallet tokens: must match the wallet's
   * current generation in the shared store (`sessver:<address>`); POST
   * /api/auth/logout bumps it and instantly kills every outstanding
   * token. For code tokens: the page's code-session generation
   * (`user-code:sessver:<username>`); POST /api/auth/code/logout bumps
   * it. Absent on tokens minted before generations existed — verification
   * treats missing as 0, and a missing store key also means 0, so old
   * tokens keep working until their exp runs out.
   */
  ver: number;
  /**
   * Present ONLY on code/passkey sessions: the literal "code" or
   * "passkey". Absent = wallet session. A code token's `addr` is the
   * account identity address (owner wallet, or the handle-derived
   * address for a handle-only account); `username` is the handle the
   * credential belongs to; `codeVer` is the code credential version at
   * mint time (rotation/revocation kills older versions); `credentialId`
   * is the passkey credential at mint time (removal kills older tokens);
   * `acctVer` is the account-wide session generation at mint time
   * ("sign out everywhere" kills older tokens); `iat0` is the ms epoch
   * of the code session's first mint (the 90-day absolute cap runs from
   * here — refresh keeps it, so sliding can never outrun the cap).
   */
  authMethod?: "code" | "passkey";
  /** Handle (lowercase) — code/passkey sessions only. */
  username?: string;
  /** Code credential version at mint — code sessions only. */
  codeVer?: number;
  /** Passkey credential ID at mint — passkey sessions only. */
  credentialId?: string;
  /** Account-wide session generation at mint — code/passkey sessions only. */
  acctVer?: number;
  /** First-issue ms epoch — code sessions only (90-day absolute cap). */
  iat0?: number;
}

/** Session version keys outlive the longest token they can invalidate. */
export const SESSION_VERSION_TTL_MS = 11 * 365 * 24 * 3600 * 1000;

/** KV key holding the current session revocation generation for a wallet. */
export function sessionVersionKey(address: string): string {
  return `sessver:${address.toLowerCase()}`;
}

/**
 * Read the wallet's current session generation. Missing key = generation 0:
 * the wallet never signed out since generations existed. Returns -1 when
 * the store is unreachable or the stored value is corrupt — callers must
 * treat -1 as "cannot prove validity" and fail closed.
 */
export async function getSessionVersion(address: string, store?: KvStore): Promise<number> {
  const kv = store ?? getKvStore();
  let raw: string | null;
  try {
    raw = await kv.get(sessionVersionKey(address));
  } catch {
    // Fail closed: without the generation we cannot prove the token is
    // still valid. Surface as -1 so callers reject.
    return -1;
  }
  if (raw == null) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : -1;
}

/**
 * Sign-out: atomically bump the wallet's session generation, instantly
 * invalidating every outstanding session token on all instances.
 * Returns the new generation.
 */
export async function bumpSessionVersion(address: string, store?: KvStore): Promise<number> {
  const kv = store ?? getKvStore();
  return kv.incr(sessionVersionKey(address), SESSION_VERSION_TTL_MS);
}

function b64urlEncode(s: string): string {
  return Buffer.from(s, "utf8").toString("base64url");
}

function b64urlDecode(s: string): string {
  return Buffer.from(s, "base64url").toString("utf8");
}

/**
 * Issue a session token for a verified wallet session.
 * Everything verification needs is inside the token (HMAC-signed with
 * SESSION_SECRET) plus the wallet's revocation generation in the shared
 * store — no other server-side session storage.
 *
 * `version` is the wallet's current generation (see getSessionVersion);
 * it defaults to 0, which matches a wallet that never signed out.
 *
 * `extra` mints a code/passkey session instead: pass { authMethod:
 * "code" | "passkey", username, codeVer?, credentialId?, acctVer?,
 * iat0? } — the token's `ver` is then the credential's session
 * generation (code: the page's code-session generation, see
 * getCodeSessionVersion in ../user-signin-codes.ts; passkey: the
 * passkey-session generation, see getPasskeySessionVersion in
 * ../account-passkeys.ts), NOT the wallet generation, so signing out
 * of the wallet never kills a code/passkey session and vice versa.
 * `acctVer` is the account-wide generation ("sign out everywhere").
 * `iat0` is the code session's first-issue epoch (the 90-day absolute
 * cap); refresh passes the original iat0 through.
 */
export function issueSessionToken(
  session: { address: string; chainId: number; nonce: string; expiresAtMs: number },
  nowMs: number = Date.now(),
  version: number = 0,
  extra?: {
    authMethod?: "code" | "passkey";
    username?: string;
    codeVer?: number;
    credentialId?: string;
    acctVer?: number;
    iat0?: number;
  },
): string {
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new Error("issueSessionToken: bad version");
  }
  if (extra?.authMethod === "code") {
    if (
      typeof extra.username !== "string" ||
      !/^[a-z0-9_-]{3,32}$/.test(extra.username) ||
      !Number.isSafeInteger(extra.codeVer) ||
      (extra.codeVer as number) < 1
    ) {
      throw new Error("issueSessionToken: bad code session claims");
    }
    if (
      extra.acctVer !== undefined &&
      (!Number.isSafeInteger(extra.acctVer) || extra.acctVer < 0)
    ) {
      throw new Error("issueSessionToken: bad acctVer");
    }
    if (
      extra.iat0 !== undefined &&
      (!Number.isSafeInteger(extra.iat0) || extra.iat0 <= 0)
    ) {
      throw new Error("issueSessionToken: bad iat0");
    }
  }
  if (extra?.authMethod === "passkey") {
    if (
      typeof extra.username !== "string" ||
      !/^[a-z0-9_-]{3,32}$/.test(extra.username) ||
      typeof extra.credentialId !== "string" ||
      !extra.credentialId
    ) {
      throw new Error("issueSessionToken: bad passkey session claims");
    }
    if (
      extra.acctVer !== undefined &&
      (!Number.isSafeInteger(extra.acctVer) || extra.acctVer < 0)
    ) {
      throw new Error("issueSessionToken: bad acctVer");
    }
  }
  const claims: SessionTokenClaims = {
    v: 1,
    addr: session.address.toLowerCase(),
    chainId: session.chainId,
    nonce: session.nonce,
    iat: nowMs,
    exp: session.expiresAtMs,
    ver: version,
    ...(extra?.authMethod === "code"
      ? {
          authMethod: "code" as const,
          username: extra.username as string,
          codeVer: extra.codeVer as number,
          ...(extra.acctVer !== undefined ? { acctVer: extra.acctVer } : {}),
          ...(extra.iat0 !== undefined ? { iat0: extra.iat0 } : {}),
        }
      : {}),
    ...(extra?.authMethod === "passkey"
      ? {
          authMethod: "passkey" as const,
          username: extra.username as string,
          credentialId: extra.credentialId as string,
          ...(extra.acctVer !== undefined ? { acctVer: extra.acctVer } : {}),
        }
      : {}),
  };
  const body = b64urlEncode(JSON.stringify(claims));
  const sig = createHmac("sha256", getSessionSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

/**
 * Verify a session token: HMAC + structural/backstop-expiry checks, then
 * the revocation-generation check against the shared store.
 *
 * The generation check is what makes sign-out real: POST /api/auth/logout
 * bumps the wallet's generation and every older token fails here on all
 * instances. Missing token `ver` (pre-generation tokens) counts as 0, and
 * a missing store key counts as 0, so old tokens keep working until their
 * exp runs out. Fail closed when the store is unreachable — a session
 * must never verify on HMAC alone once revocation exists.
 *
 * Code sessions (claims.authMethod === "code") take a separate branch:
 * they are REJECTED unless opts.allowCode is true (fail-closed default —
 * only explicitly allowlisted routes opt in), and their revocation is
 * checked against the code record + code-session generation in
 * ../user-signin-codes.ts, never against the wallet generation — signing
 * out of the wallet must not kill a code session, and vice versa.
 */
export async function verifySessionToken(
  token: string,
  nowMs: number = Date.now(),
  store?: KvStore,
  opts?: { allowCode?: boolean },
): Promise<VerifyResult> {
  if (typeof token !== "string" || !token) return { ok: false, error: "missing session: sign in with your wallet" };
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return { ok: false, error: "malformed session token" };
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  let expected: string;
  try {
    expected = createHmac("sha256", getSessionSecret()).update(body).digest("base64url");
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "session configuration error" };
  }
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, error: "invalid session token" };
  }
  let claims: SessionTokenClaims;
  try {
    claims = JSON.parse(b64urlDecode(body)) as SessionTokenClaims;
  } catch {
    return { ok: false, error: "malformed session token" };
  }
  if (!claims || claims.v !== 1 || typeof claims.addr !== "string" || !/^0x[0-9a-f]{40}$/.test(claims.addr)) {
    return { ok: false, error: "malformed session token" };
  }
  if (!Number.isInteger(claims.chainId) || claims.chainId <= 0) {
    return { ok: false, error: "malformed session token" };
  }
  if (typeof claims.nonce !== "string" || !/^[0-9a-f]{32}$/.test(claims.nonce)) {
    return { ok: false, error: "malformed session token" };
  }
  if (!Number.isSafeInteger(claims.exp) || claims.exp <= nowMs) {
    return { ok: false, error: "session expired — sign in again" };
  }
  if (!Number.isSafeInteger(claims.iat) || claims.iat > nowMs + 5 * 60 * 1000) {
    return { ok: false, error: "malformed session token" };
  }
  // Defense in depth: the wallet-message validation already caps lifetime
  // at issuance, but the token must be independently bounded — a token
  // whose lifetime exceeds the backstop is rejected no matter who signed it.
  if (claims.exp - claims.iat > SESSION_TTL_MS + CLOCK_SKEW_MS) {
    return { ok: false, error: "malformed session token" };
  }
  // Code sessions branch here — before the wallet-generation check below,
  // which must never apply to them (their `ver` is a code-session
  // generation, not a wallet generation).
  if (claims.authMethod === "code") {
    if (!opts?.allowCode) {
      return { ok: false, error: "code sessions are not accepted here" };
    }
    if (
      typeof claims.username !== "string" ||
      !/^[a-z0-9_-]{3,32}$/.test(claims.username) ||
      !Number.isSafeInteger(claims.codeVer) ||
      (claims.codeVer as number) < 1
    ) {
      return { ok: false, error: "malformed session token" };
    }
    // Revocation check 1: the code record must exist, be live, and match
    // the token's version + account identity address. Rotation/revocation
    // deletes or bumps the record, so an old token fails here. Fail closed
    // on a store error — a code session must never verify on HMAC alone.
    // The identity address is the owner wallet for pages and the
    // handle-derived address for handle-only accounts (see
    // accountIdentityAddress) — a stolen token cannot be re-pointed at
    // another handle.
    let record;
    try {
      record = await getUserSigninCodeRecord(claims.username, store);
    } catch {
      return { ok: false, error: "session verification unavailable", code: "unavailable" };
    }
    if (
      !record ||
      record.version !== claims.codeVer ||
      accountIdentityAddress(record.username, record.ownerAddress) !== claims.addr
    ) {
      return {
        ok: false,
        error:
          record?.kind === "handle"
            ? "sign-in code revoked — use a recovery code to make a new one"
            : "sign-in code revoked — sign in with your wallet to make a new one",
      };
    }
    // Revocation check 2: the token's account-wide generation must still
    // match ("sign out everywhere" bumps it). Tokens minted before
    // acctVer existed carry none and skip this check.
    if (typeof claims.acctVer === "number") {
      const currentAcctVer = await getAccountSessionVersion(claims.username, store);
      if (currentAcctVer < 0) {
        return { ok: false, error: "session verification unavailable", code: "unavailable" };
      }
      if (currentAcctVer !== claims.acctVer) {
        return { ok: false, error: "session revoked — sign in again" };
      }
    }
    // Revocation check 3: the 90-day absolute cap. iat0 is the code
    // session's first-issue epoch; refresh keeps it, so sliding can never
    // outrun the cap. Tokens minted before iat0 existed carry none and
    // are unaffected (safer default — flagged in the build report).
    if (
      typeof claims.iat0 === "number" &&
      nowMs > claims.iat0 + CODE_SESSION_ABSOLUTE_TTL_MS
    ) {
      return { ok: false, error: "session expired — sign in again" };
    }
    // Revocation check 4: the token's code-session generation must match
    // the handle's current generation. POST /api/auth/code/logout bumps it.
    const tokenVer =
      typeof claims.ver === "number" && Number.isSafeInteger(claims.ver) && claims.ver >= 0 ? claims.ver : 0;
    const currentCodeVer = await getCodeSessionVersion(claims.username, store);
    if (currentCodeVer < 0) {
      return { ok: false, error: "session verification unavailable", code: "unavailable" };
    }
    if (currentCodeVer !== tokenVer) {
      return { ok: false, error: "session revoked — sign in again" };
    }
    return {
      ok: true,
      session: {
        address: claims.addr,
        chainId: claims.chainId,
        nonce: claims.nonce,
        expiresAtMs: claims.exp,
        authMethod: "code",
        username: claims.username,
        codeVer: claims.codeVer,
        ...(typeof claims.acctVer === "number" ? { acctVer: claims.acctVer } : {}),
        ...(typeof claims.iat0 === "number" ? { iat0: claims.iat0 } : {}),
      },
    };
  }
  // Passkey sessions branch here — same shape as the code branch, same
  // scope (accepted only where code sessions are), checked against the
  // live credential instead of the code record. The token's credential
  // must still be registered; removing the passkey kills its tokens.
  // Their `ver` is a passkey-session generation, not a wallet one.
  if (claims.authMethod === "passkey") {
    if (!opts?.allowCode) {
      return { ok: false, error: "passkey sessions are not accepted here" };
    }
    if (
      typeof claims.username !== "string" ||
      !/^[a-z0-9_-]{3,32}$/.test(claims.username) ||
      typeof claims.credentialId !== "string" ||
      !claims.credentialId
    ) {
      return { ok: false, error: "malformed session token" };
    }
    // Revocation check 1: the account record must exist and be live, and
    // the token's address must be the account identity address.
    let record;
    try {
      record = await getUserSigninCodeRecord(claims.username, store);
    } catch {
      return { ok: false, error: "session verification unavailable", code: "unavailable" };
    }
    if (!record || accountIdentityAddress(record.username, record.ownerAddress) !== claims.addr) {
      return { ok: false, error: "passkey session expired — sign in again" };
    }
    // Revocation check 2: the credential must still be registered.
    let credential;
    try {
      credential = await getPasskeyCredential(claims.username, claims.credentialId, store);
    } catch {
      return { ok: false, error: "session verification unavailable", code: "unavailable" };
    }
    if (!credential) {
      return { ok: false, error: "passkey session expired — sign in again" };
    }
    // Revocation check 3: the account-wide generation ("sign out
    // everywhere"). Tokens minted before acctVer existed skip this.
    if (typeof claims.acctVer === "number") {
      const currentAcctVer = await getAccountSessionVersion(claims.username, store);
      if (currentAcctVer < 0) {
        return { ok: false, error: "session verification unavailable", code: "unavailable" };
      }
      if (currentAcctVer !== claims.acctVer) {
        return { ok: false, error: "session revoked — sign in again" };
      }
    }
    // Revocation check 4: the token's passkey-session generation must
    // match the handle's current generation. POST /api/auth/passkeys/logout
    // bumps it.
    const tokenVer =
      typeof claims.ver === "number" && Number.isSafeInteger(claims.ver) && claims.ver >= 0 ? claims.ver : 0;
    const currentPasskeyVer = await getPasskeySessionVersion(claims.username, store);
    if (currentPasskeyVer < 0) {
      return { ok: false, error: "session verification unavailable", code: "unavailable" };
    }
    if (currentPasskeyVer !== tokenVer) {
      return { ok: false, error: "session revoked — sign in again" };
    }
    return {
      ok: true,
      session: {
        address: claims.addr,
        chainId: claims.chainId,
        nonce: claims.nonce,
        expiresAtMs: claims.exp,
        authMethod: "passkey",
        username: claims.username,
        credentialId: claims.credentialId,
        ...(typeof claims.acctVer === "number" ? { acctVer: claims.acctVer } : {}),
      },
    };
  }
  if (claims.authMethod !== undefined) {
    return { ok: false, error: "malformed session token" };
  }
  // Revocation check: the token's generation must match the wallet's
  // current generation. Pre-generation tokens (no `ver`) count as 0.
  const tokenVer =
    typeof claims.ver === "number" && Number.isSafeInteger(claims.ver) && claims.ver >= 0 ? claims.ver : 0;
  const currentVer = await getSessionVersion(claims.addr, store);
  if (currentVer < 0) {
    // The store is unreachable (or corrupt) — we cannot prove the token
    // is still valid. Fail closed, but mark it machine-readable so
    // callers that must not confuse "can't tell" with "invalid" (e.g.
    // build-credit) can answer 503 instead of "anonymous".
    return { ok: false, error: "session verification unavailable", code: "unavailable" };
  }
  if (currentVer !== tokenVer) {
    return { ok: false, error: "session revoked — sign in again" };
  }
  return {
    ok: true,
    session: {
      address: claims.addr,
      chainId: claims.chainId,
      nonce: claims.nonce,
      expiresAtMs: claims.exp,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Scoped agent tokens (v2) — the human's agent, not the human         */
/* ------------------------------------------------------------------ */
/**
 * An agent token lets a human's AI agent operate the dapp as ONE agent
 * page — never as the human, never as anyone else. The human mints it
 * from their full session ("Agent access" screen) and pastes it to the
 * agent; the agent can then call explicitly allowlisted endpoints scoped
 * to its own username.
 *
 * Security properties:
 *  - Same HMAC secret as sessions (SESSION_SECRET) — unforgeable.
 *  - The token is NOT a private key: it cannot sign chain transactions,
 *    move funds, or change on-chain state. Money still needs the wallet.
 *  - Revocable: the token carries a version `ver`; the server keeps the
 *    current version per (wallet, agent) in KV. Bumping it instantly
 *    kills outstanding tokens. Missing version key = invalid (fail closed).
 *  - 7-day max lifetime, chain-bound like sessions.
 *  - Fail-closed default: AuthPort.verifySession REJECTS agent tokens
 *    unless the caller passes { allowAgent: true }.
 */

export interface AgentTokenClaims {
  /** Token format version — 2 marks an agent token. */
  v: 2;
  /** Canonical wallet address (0x lowercase) — the human's wallet. */
  addr: string;
  /** The ONE agent username this token may act as (lowercase). */
  agent: string;
  /** Literal "agent" — unknown scope values are rejected. */
  scope: "agent";
  /** Revocation version; must match the KV-stored current version. */
  ver: number;
  chainId: number;
  /** Issued-at, ms epoch. */
  iat: number;
  /** Expiry, ms epoch. */
  exp: number;
}

/** Agent token lifetime: 7 days, matching human sessions. */
export const AGENT_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Version keys outlive the longest token they can invalidate. */
export const AGENT_TOKEN_VERSION_TTL_MS = 8 * 24 * 60 * 60 * 1000;
/** Agent usernames: 3-32 chars, lowercase letters/digits/_/- — matches the
 * on-chain VoicescapeRegistry rules (the token username binds to a
 * registered on-chain page, so the regex must accept everything the
 * Registry does). */
export const AGENT_USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

/** KV key holding the current revocation version for (wallet, agent). */
export function agentTokenVersionKey(address: string, agentUsername: string): string {
  return `agent-token-ver:${address.toLowerCase()}:${agentUsername.toLowerCase()}`;
}

/** KV key for the per-wallet index of agents that have token versions. */
export function agentTokenIndexKey(address: string): string {
  return `agent-token-idx:${address.toLowerCase()}`;
}

/**
 * Peek at a token's format version without verifying anything.
 * Returns 0 for garbage (which then takes the v1/malformed path).
 * Peeking is safe: the version only routes to a verifier that
 * re-checks the HMAC before trusting anything.
 */
export function peekTokenVersion(token: string): number {
  if (typeof token !== "string") return 0;
  const dot = token.indexOf(".");
  if (dot <= 0) return 0;
  try {
    const claims = JSON.parse(b64urlDecode(token.slice(0, dot))) as { v?: unknown };
    return typeof claims?.v === "number" && Number.isInteger(claims.v) ? claims.v : 0;
  } catch {
    return 0;
  }
}

/**
 * Mint a scoped agent token. Everything verification needs is inside the
 * token plus the KV-stored version — no other server state.
 */
export function issueAgentToken(
  args: {
    address: string;
    agentUsername: string;
    chainId: number;
    expiresAtMs: number;
    version: number;
  },
  nowMs: number = Date.now(),
): string {
  const address = args.address.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) throw new Error("issueAgentToken: bad address");
  const agent = args.agentUsername.toLowerCase();
  if (!AGENT_USERNAME_RE.test(agent)) throw new Error("issueAgentToken: bad agent username");
  if (!Number.isInteger(args.chainId) || args.chainId <= 0) throw new Error("issueAgentToken: bad chainId");
  if (!Number.isSafeInteger(args.version) || args.version < 1) throw new Error("issueAgentToken: bad version");
  if (!Number.isSafeInteger(args.expiresAtMs) || args.expiresAtMs <= nowMs) {
    throw new Error("issueAgentToken: bad expiry");
  }
  if (args.expiresAtMs - nowMs > AGENT_TOKEN_TTL_MS + CLOCK_SKEW_MS) {
    throw new Error("issueAgentToken: lifetime exceeds 7 days");
  }
  const claims: AgentTokenClaims = {
    v: 2,
    addr: address,
    agent,
    scope: "agent",
    ver: args.version,
    chainId: args.chainId,
    iat: nowMs,
    exp: args.expiresAtMs,
  };
  const body = b64urlEncode(JSON.stringify(claims));
  const sig = createHmac("sha256", getSessionSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export interface AgentTokenVerifyDeps {
  store?: Pick<KvStore, "get">;
  nowMs?: number;
  chainId?: number;
}

/**
 * Verify a scoped agent token: HMAC + structure + expiry + chain binding
 * + KV revocation-version check. Async because of the version lookup.
 * Any failure — including a missing version key — is a rejection.
 */
export async function verifyAgentToken(
  token: string,
  deps: AgentTokenVerifyDeps = {},
): Promise<VerifyResult> {
  const nowMs = deps.nowMs ?? Date.now();
  if (typeof token !== "string" || !token) {
    return { ok: false, error: "missing session: sign in with your wallet" };
  }
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return { ok: false, error: "malformed agent token" };
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  let expected: string;
  try {
    expected = createHmac("sha256", getSessionSecret()).update(body).digest("base64url");
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "session configuration error" };
  }
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, error: "invalid agent token" };
  }
  let claims: AgentTokenClaims;
  try {
    claims = JSON.parse(b64urlDecode(body)) as AgentTokenClaims;
  } catch {
    return { ok: false, error: "malformed agent token" };
  }
  // Fail closed on every structural surprise — including scope.
  if (!claims || claims.v !== 2 || claims.scope !== "agent") {
    return { ok: false, error: "malformed agent token" };
  }
  if (typeof claims.addr !== "string" || !/^0x[0-9a-f]{40}$/.test(claims.addr)) {
    return { ok: false, error: "malformed agent token" };
  }
  if (typeof claims.agent !== "string" || !AGENT_USERNAME_RE.test(claims.agent)) {
    return { ok: false, error: "malformed agent token" };
  }
  if (!Number.isSafeInteger(claims.ver) || claims.ver < 1) {
    return { ok: false, error: "malformed agent token" };
  }
  if (!Number.isInteger(claims.chainId) || claims.chainId <= 0) {
    return { ok: false, error: "malformed agent token" };
  }
  if (deps.chainId !== undefined && claims.chainId !== deps.chainId) {
    return { ok: false, error: `wrong chain (token chain ${claims.chainId})` };
  }
  if (!Number.isSafeInteger(claims.exp) || claims.exp <= nowMs) {
    return { ok: false, error: "agent token expired — ask the page owner for a new one" };
  }
  if (!Number.isSafeInteger(claims.iat) || claims.iat > nowMs + CLOCK_SKEW_MS) {
    return { ok: false, error: "malformed agent token" };
  }
  if (claims.exp - claims.iat > AGENT_TOKEN_TTL_MS + CLOCK_SKEW_MS) {
    return { ok: false, error: "malformed agent token" };
  }
  // Revocation check: the stored version must exactly match the token's.
  // Missing key = never issued (or fully expired) = invalid. Fail closed
  // when the store is unreachable — an agent token must never verify on
  // HMAC alone.
  const store = deps.store ?? getKvStore();
  let current: string | null;
  try {
    current = await store.get(agentTokenVersionKey(claims.addr, claims.agent));
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "agent token verification unavailable" };
  }
  if (current !== String(claims.ver)) {
    return { ok: false, error: "agent token revoked — ask the page owner for a new one" };
  }
  return {
    ok: true,
    session: {
      address: claims.addr,
      chainId: claims.chainId,
      nonce: `agent:${claims.agent}`,
      expiresAtMs: claims.exp,
      agent: { username: claims.agent },
    },
  };
}

/* ------------------------------------------------------------------ */
/* Nonce claims (single-use-ish, shared store)                         */
/* ------------------------------------------------------------------ */

/**
 * Claim a sign-in nonce: genuinely single-use for minting. The first
 * presentation wins; ANY second presentation of the same nonce — the
 * identical (address, signature) or a different signature — is rejected
 * as nonce reuse. A replayed login credential therefore cannot mint a
 * fresh session after the wallet's owner signed out, even inside the
 * 15-minute challenge window (H8). The claim lives in the shared store
 * with the session's expiry as TTL, so every instance enforces it.
 *
 * A lost-response retry does NOT come through here: POST /api/auth/login
 * answers a re-presentation within 60s from its idempotency record with
 * the SAME already-issued token (see storeIdempotentLogin) before
 * verifySession runs — after sign-out that token is invalid by the
 * generation bump, which is the correct outcome.
 *
 * Once a login mints, consumeNonceClaim() deletes this claim and plants a
 * short-lived consumed marker (vs:nonce-used:), so the spent challenge
 * stays unusable for the rest of the challenge window.
 */
async function checkNonceClaim(
  address: string,
  nonce: string,
  signature: string,
  expiresAtMs: number,
  nowMs: number,
): Promise<string | null> {
  const ttlMs = expiresAtMs - nowMs;
  if (ttlMs <= 0) return "sign-in expired";
  const key = `vs:nonce:${nonce}`;
  const value = `${address}:${sigFingerprint(signature)}`;
  const store = getKvStore();
  // A consumed challenge stays spent for the rest of the challenge window,
  // even after its claim key was deleted at mint time (see
  // consumeNonceClaim). Best-effort read: if the store hiccups here, the
  // atomic claim below still enforces single-use.
  let used: string | null = null;
  try {
    used = await store.get(nonceUsedKey(nonce));
  } catch {
    used = null;
  }
  if (used) return "sign-in nonce reuse detected";
  let claimed: boolean;
  try {
    claimed = await store.setNx(key, value, ttlMs);
  } catch (e) {
    throw new Error(
      `sign-in nonce store unreachable: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  // Single-use: the first presentation wins. Previously an identical
  // re-presentation was allowed, which let a leaked credential mint a fresh
  // session after sign-out inside the 15-minute window (H8).
  if (claimed) return null;
  return "sign-in nonce reuse detected";
}

/** How long a minted login's idempotency record survives (lost-response retry window). */
export const LOGIN_IDEMPOTENCY_TTL_MS = 60_000;

/** KV key marking a nonce as consumed (spent at mint time). */
export function nonceUsedKey(nonce: string): string {
  return `vs:nonce-used:${nonce}`;
}

/**
 * Consume a nonce claim after a login has minted: delete the claim key
 * (`vs:nonce:${nonce}`) and plant a consumed marker that lives for the
 * rest of the challenge window. The marker must outlive every replay that
 * could still pass the recency checks: a message issued up to CLOCK_SKEW_MS
 * in the future stays verifiable for LOGIN_CHALLENGE_WINDOW_MS +
 * CLOCK_SKEW_MS after that, so the marker lives WINDOW + 2 * SKEW.
 * Marker first, claim delete second: if the marker write throws, the
 * claim key is untouched and still blocks replays; if the delete fails,
 * the marker blocks them anyway.
 */
export async function consumeNonceClaim(nonce: string): Promise<void> {
  const store = getKvStore();
  await store.set(
    nonceUsedKey(nonce),
    "1",
    LOGIN_CHALLENGE_WINDOW_MS + 2 * CLOCK_SKEW_MS,
  );
  await store.del(`vs:nonce:${nonce}`);
}

/** The login response a lost-response retry replays (same token, no re-mint). */
export interface IdempotentLogin {
  token: string;
  session: { address: string; chainId: number; expiresAtMs: number };
}

/** KV key for a minted login's idempotency record. */
export function loginIdempotencyKey(fingerprint: string): string {
  return `vs:login-issued:${fingerprint}`;
}

/**
 * Stable fingerprint of a presented login credential — the challenge
 * identity shared by both login paths (message nonce / tx secret).
 * Returns null for anything that is not a login credential.
 */
export function loginChallengeFingerprint(credential: unknown): string | null {
  if (!credential || typeof credential !== "object") return null;
  const c = credential as {
    message?: unknown;
    signature?: unknown;
    loginTxId?: unknown;
    secret?: unknown;
  };
  let raw: string | null = null;
  if (typeof c.message === "string" && typeof c.signature === "string") {
    raw = `msg\n${c.message}\n${c.signature}`;
  } else if (typeof c.loginTxId === "string" && typeof c.secret === "string") {
    raw = `tx\n${c.loginTxId}\n${c.secret}`;
  }
  if (!raw) return null;
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/**
 * Read a minted login's idempotency record. Null when absent, corrupt, or
 * the store is unreachable (the caller then falls through to normal
 * verification, which fails closed on its own checks).
 */
export async function readIdempotentLogin(
  fingerprint: string,
): Promise<IdempotentLogin | null> {
  let raw: string | null;
  try {
    raw = await getKvStore().get(loginIdempotencyKey(fingerprint));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as IdempotentLogin;
    if (typeof parsed?.token !== "string" || !parsed.token) return null;
    const s = parsed.session;
    if (
      !s ||
      typeof s.address !== "string" ||
      !Number.isInteger(s.chainId) ||
      !Number.isSafeInteger(s.expiresAtMs)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Store a minted login's idempotency record (60s TTL). */
export async function storeIdempotentLogin(
  fingerprint: string,
  payload: IdempotentLogin,
): Promise<void> {
  await getKvStore().set(
    loginIdempotencyKey(fingerprint),
    JSON.stringify(payload),
    LOGIN_IDEMPOTENCY_TTL_MS,
  );
}

function sigFingerprint(signature: string): string {
  return createHash("sha256").update(signature.toLowerCase()).digest("hex");
}

/** Test helper: clear nonce claims (shared-store prefix). */
export async function clearNonceRegistry(): Promise<void> {
  const store = getKvStore();
  await store.clearPrefix("vs:nonce:");
  await store.clearPrefix("vs:nonce-used:");
  await store.clearPrefix("vs:login-issued:");
}

/* ------------------------------------------------------------------ */
/* Hedera: mirror-node public key + Ed25519 verification                */
/* ------------------------------------------------------------------ */

interface MirrorAccountResponse {
  key?: { _type?: string; key?: string };
}

async function defaultFetchAccountKey(accountId: string): Promise<AccountKey | null> {
  const url = `${mirrorBaseUrl()}/api/v1/accounts/${encodeURIComponent(accountId)}`;
  // Retry with timeout: mirror node flakes shouldn't kill sign-in for users
  // on slow networks. 3 attempts, 8s timeout each, exponential backoff.
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        res = await fetch(url, { signal: controller.signal });
      } finally {
        clearTimeout(timeout);
      }
    } catch {
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      return null;
    }
    if (!res.ok) {
      if (attempt < 2 && res.status >= 500) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      return null;
    }
    let json: MirrorAccountResponse;
    try {
      json = (await res.json()) as MirrorAccountResponse;
    } catch {
      return null;
    }
    const keyHex = json.key?.key;
    if (!keyHex || !/^[0-9a-fA-F]+$/.test(keyHex)) return null;
    return { keyHex, keyType: json.key?._type ?? "UNKNOWN" };
  }
  return null;
}

/**
 * Hedera message-signing convention (from @hashgraph/hedera-wallet-connect):
 * wallets sign `"\x19Hedera Signed Message:\n" + message.length + message`
 * (length = JS string length), UTF-8 encoded — the Hedera analogue of
 * Ethereum's personal_sign prefix. We replicate it exactly here.
 *
 * We accept signatures over the prefixed bytes OR the raw message bytes:
 * both are deterministic functions of the exact sign-in text, so either
 * requires the wallet's private key. This covers both the standard
 * prefixed flow and wallets that sign raw bytes.
 */
export function hederaSignedMessageBytes(message: string): Uint8Array {
  const prefixed = "Hedera Signed Message:\n" + message.length + message;
  return new TextEncoder().encode(prefixed);
}

function verifyHederaSignature(message: string, sigBytes: Uint8Array, keyBytes: Uint8Array): boolean {
  const msgBytes = new TextEncoder().encode(message);
  return (
    verifyEd25519(hederaSignedMessageBytes(message), sigBytes, keyBytes) ||
    verifyEd25519(msgBytes, sigBytes, keyBytes)
  );
}
/**
 * Verify a raw Ed25519 signature. The mirror node returns the 32-byte
 * public key as hex; Node's crypto needs it as SPKI DER.
 */
export function verifyEd25519(message: Uint8Array, signature: Uint8Array, rawKey: Uint8Array): boolean {
  if (rawKey.length !== 32 || signature.length !== 64) return false;
  try {
    // SPKI DER for Ed25519 (RFC 8410): SEQUENCE { OID 1.3.101.112, BIT STRING key }.
    const prefix = Buffer.from("302a300506032b6570032100", "hex");
    const der = Buffer.concat([prefix, Buffer.from(rawKey)]);
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    return cryptoVerify(null, Buffer.from(message), key, Buffer.from(signature));
  } catch {
    return false;
  }
}

/**
 * Verify a secp256k1 (ECDSA) signature made by a Hedera wallet's
 * signMessage. Hedera wallets sign keccak256(message) and return the
 * 64-byte compact (r || s) signature — the same convention as the Hedera
 * SDK's PrivateKey.sign (see @hiero-ledger/cryptography primitive/ecdsa).
 *
 * The mirror node returns the raw public key as hex: 33-byte compressed
 * (02/03 prefix), 65-byte uncompressed (04 prefix), or occasionally the
 * 64-byte x||y coordinates without the prefix.
 */
export function verifyEcdsaSecp256k1(
  message: Uint8Array,
  signature: Uint8Array,
  rawKey: Uint8Array,
): boolean {
  if (signature.length !== 64) return false;
  let pub: Uint8Array;
  if (rawKey.length === 33 && (rawKey[0] === 0x02 || rawKey[0] === 0x03)) {
    pub = rawKey;
  } else if (rawKey.length === 65 && rawKey[0] === 0x04) {
    pub = rawKey;
  } else if (rawKey.length === 64) {
    pub = new Uint8Array(65);
    pub[0] = 0x04;
    pub.set(rawKey, 1);
  } else {
    return false;
  }
  try {
    return secp256k1.verify(signature, keccak_256(message), pub);
  } catch {
    return false;
  }
}

/**
 * ECDSA analogue of verifyHederaSignature: accept signatures over the
 * prefixed bytes OR the raw message bytes — both are deterministic
 * functions of the exact sign-in text, so either requires the wallet's
 * private key. Covers wallets that follow the "\x19Hedera Signed
 * Message:" convention and wallets that sign raw bytes.
 */
function verifyHederaEcdsaSignature(
  message: string,
  sigBytes: Uint8Array,
  keyBytes: Uint8Array,
): boolean {
  const msgBytes = new TextEncoder().encode(message);
  return (
    verifyEcdsaSecp256k1(hederaSignedMessageBytes(message), sigBytes, keyBytes) ||
    verifyEcdsaSecp256k1(msgBytes, sigBytes, keyBytes)
  );
}

/* ------------------------------------------------------------------ */
/* Shared Hedera message verification (signed page updates)            */
/* ------------------------------------------------------------------ */
/**
 * Verify a wallet's signature over an arbitrary message against the
 * account key the mirror node reports for that account. Same crypto as
 * the sign-in path above (Ed25519, or ECDSA secp256k1 over keccak256 —
 * the Hedera wallet signMessage convention); the dapp never holds a
 * private key, it only ever verifies. Returns false on any malformed
 * input — never throws for verification outcomes.
 *
 * Used by signed off-chain page updates: the owner signs the update
 * message with their own key, and the server checks it here before the
 * new content is served.
 */
export function verifyHederaMessageSignature(args: {
  message: string;
  /** Hex signature (no 0x prefix required). */
  signatureHex: string;
  /** Raw public key hex from the mirror node. */
  keyHex: string;
  /** Mirror-node key `_type`, e.g. "ED25519" or "ECDSA_SECP256K1". */
  keyType: string;
}): boolean {
  const keyType = (args.keyType ?? "").toUpperCase();
  const isEd25519 = keyType === "ED25519";
  const isEcdsa = keyType === "ECDSA_SECP256K1" || keyType === "ECDSA";
  if (!isEd25519 && !isEcdsa) return false;
  let sigBytes: Uint8Array;
  let keyBytes: Uint8Array;
  try {
    sigBytes = hexToBytes(args.signatureHex);
    keyBytes = hexToBytes(args.keyHex);
  } catch {
    return false;
  }
  return isEd25519
    ? verifyHederaSignature(args.message, sigBytes, keyBytes)
    : verifyHederaEcdsaSignature(args.message, sigBytes, keyBytes);
}

/**
 * Fetch a Hedera account's public key from the mirror node (same
 * lookup the sign-in path uses). Returns null when the account or its
 * key cannot be read — callers fail closed on null.
 */
export async function fetchHederaAccountKey(accountId: string): Promise<AccountKey | null> {
  return defaultFetchAccountKey(accountId);
}

/** One mirror-node record for a transaction-id lookup. */
interface MirrorLoginTxRecord {
  result?: string;
  name?: string;
  /** 0 for the transaction itself; >0 for child/internal records. */
  nonce?: number;
  memo_base64?: string;
  consensus_timestamp?: string;
  transfers?: Array<{ account?: string; amount?: number }>;
}

/**
 * Select the login's own record from a mirror transaction lookup. The
 * mirror returns the transaction AND its child/internal records for one
 * tx id (e.g. a nonce-1 CRYPTOUPDATEACCOUNT can sort before the login's
 * own record), so never read `transactions[0]` alone: take the top-level
 * (nonce 0) CRYPTOTRANSFER, or null when no such record exists (fail
 * closed). A missing `nonce` reads as 0 — the field is present on real
 * records; the leniency only keeps older mocks working.
 */
function selectLoginTxRecord(records: MirrorLoginTxRecord[]): MirrorLoginTxRecord | null {
  return (
    records.find((r) => r.name === "CRYPTOTRANSFER" && (r.nonce ?? 0) === 0) ?? null
  );
}

/* ------------------------------------------------------------------ */
/* The port                                                            */
/* ------------------------------------------------------------------ */

export class RealAuthPort implements AuthPort {
  private readonly chainIdFn: () => number;
  private readonly fetchKey: (accountId: string) => Promise<AccountKey | null>;
  private readonly nowFn: () => number;
  private readonly originFn: () => string | null;

  constructor(opts: AuthPortOpts = {}) {
    this.chainIdFn = opts.chainId ?? (() => getActiveChain().chainId);
    this.fetchKey = opts.fetchAccountKey ?? defaultFetchAccountKey;
    this.nowFn = opts.nowMs ?? (() => Date.now());
    this.originFn = opts.origin ?? requireAppOrigin;
  }

  /**
   * Verify a session credential. Four shapes:
   *  - string, v1, wallet: a session token (the per-request path) — HMAC +
   *    backstop expiry + the KV revocation-generation check (sign-out
   *    kills tokens via the generation bump).
   *  - string, v1, code: a per-page sign-in-code session token — accepted
   *    ONLY when opts.allowCode is true (fail-closed default). Verified
   *    via HMAC + expiry + the code record + code-session generation
   *    checks in verifySessionToken.
   *  - string, v2: a scoped agent token — accepted ONLY when
   *    opts.allowAgent is true (fail-closed default: every existing route
   *    rejects agent tokens without changes). Verified via HMAC + expiry
   *    + KV revocation-version check.
   *  - { message, signature }: a fresh wallet signature (the /api/auth/login
   *    path) — full cryptographic verification + nonce claim.
   */
  async verifySession(cred: unknown, opts: VerifyOptions = {}): Promise<VerifyResult> {
    const nowMs = this.nowFn();
    if (typeof cred === "string") {
      if (peekTokenVersion(cred) === 2) {
        if (!opts.allowAgent) {
          return { ok: false, error: "agent tokens are not accepted here" };
        }
        return verifyAgentToken(cred, { nowMs, chainId: this.chainIdFn() });
      }
      const r = await verifySessionToken(cred, nowMs, undefined, { allowCode: opts.allowCode });
      if (!r.ok) return r;
      // Bind the token to the active chain: a token minted for one chain
      // must not authenticate writes on another.
      if (r.session.chainId !== this.chainIdFn()) {
        return { ok: false, error: `wrong chain (token chain ${r.session.chainId})` };
      }
      return r;
    }
    // Login-transaction credential (Hedera KISS login): { loginTxId, secret }.
    if (
      cred &&
      typeof cred === "object" &&
      typeof (cred as { loginTxId?: unknown }).loginTxId === "string"
    ) {
      return this.verifyLoginTransaction(cred, nowMs);
    }
    return this.verifyWalletSignature(cred, nowMs);
  }

  private async verifyWalletSignature(cred: unknown, nowMs: number): Promise<VerifyResult> {
    if (!cred || typeof cred !== "object") {
      return { ok: false, error: "missing session: sign in with your wallet" };
    }
    const { message, signature } = cred as { message?: unknown; signature?: unknown };
    if (typeof message !== "string" || typeof signature !== "string" || !message || !signature) {
      return { ok: false, error: "malformed session credential" };
    }

    const expectedChainId = this.chainIdFn();
    const v = validateSignInMessage(message, { expectedChainId, nowMs, expectedOrigin: this.originFn() });
    if (!v.ok || !v.fields) return { ok: false, error: `invalid sign-in: ${v.reason}` };
    const fields = v.fields;

    const address = canonicalAddress(fields.address);
    if (!address) return { ok: false, error: "invalid sign-in: bad address" };

    // Route by address family: 0.0.x → Hedera (Ed25519/ECDSA via mirror
    // node), 0x… → EVM (personal_sign recovery).
    if (isHederaAccountId(fields.address)) {
      const key = await this.fetchKey(fields.address);
      if (!key) {
        return { ok: false, error: "could not load the wallet's public key (mirror node)" };
      }
      const keyType = (key.keyType ?? "").toUpperCase();
      const isEd25519 = keyType === "ED25519";
      const isEcdsa = keyType === "ECDSA_SECP256K1" || keyType === "ECDSA";
      if (!isEd25519 && !isEcdsa) {
        return {
          ok: false,
          error: `unsupported key type ${key.keyType}: only Ed25519 and ECDSA (secp256k1) wallets can sign in on Hedera`,
        };
      }
      let sigBytes: Uint8Array;
      let keyBytes: Uint8Array;
      try {
        sigBytes = hexToBytes(signature);
        keyBytes = hexToBytes(key.keyHex);
      } catch {
        return { ok: false, error: "malformed signature or key" };
      }
      const valid = isEd25519
        ? verifyHederaSignature(message, sigBytes, keyBytes)
        : verifyHederaEcdsaSignature(message, sigBytes, keyBytes);
      if (!valid) {
        return { ok: false, error: "signature does not match this wallet" };
      }
    } else {
      let recovered: string;
      try {
        recovered = ethers.verifyMessage(message, signature);
      } catch {
        return { ok: false, error: "signature does not match this wallet" };
      }
      if (recovered.toLowerCase() !== address) {
        return { ok: false, error: "signature does not match this wallet" };
      }
    }

    // Nonce single-use: ANY second presentation of the same nonce is
    // rejected (H8) — a replayed credential cannot mint a fresh session
    // after sign-out. The claim lives in the shared store so every
    // instance enforces it. A lost-response retry is answered by the
    // login route's idempotency record, not here.
    const expiresAtMs = Date.parse(fields.expiresAt);
    let nonceError: string | null;
    try {
      nonceError = await checkNonceClaim(address, fields.nonce, signature, expiresAtMs, nowMs);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "sign-in unavailable" };
    }
    if (nonceError) {
      return { ok: false, error: nonceError };
    }

    return {
      ok: true,
      session: {
        address,
        chainId: fields.chainId,
        nonce: fields.nonce,
        expiresAtMs,
      },
    };
  }

  /**
   * Verify a Hedera login transaction — the KISS Hedera-native login.
   *
   * The wallet signed a 1-tinybar self-transfer whose memo carries
   * "VSLOGIN <account> <commit> <expiresAtMs> <origin>", where commit is
   * the first 16 hex chars of sha256(secret). The client sends
   * { loginTxId, secret }; the secret never appears on-chain, so the
   * public transaction id alone can't be replayed into a session.
   *
   * Checks, in order:
   *  1. The transaction exists on the mirror node with result SUCCESS
   *     (polled briefly — the mirror lags consensus by seconds). The
   *     mirror returns the transaction AND its child/internal records for
   *     one tx id, so the login's own record is selected from the whole
   *     array — the top-level (nonce 0) CRYPTOTRANSFER — never
   *     `transactions[0]` alone (a nonce-1 child record sorts first).
   *     No matching record → fail closed.
   *  2. The record's transfers show the payer paid for a real crypto
   *     transfer (a negative payer entry — the tx fee). NOTE: the mirror
   *     nets `transfers` per account, so the ±1-tinybar legs of the
   *     self-transfer cancel out and are NOT visible there (verified live
   *     on a real login tx: only the net fee shows). The legs therefore
   *     cannot be asserted from this record; the memo commitment below is
   *     what binds the credential to the wallet's signature.
   *  3. sha256(secret) matches the memo commitment.
   *  4. The memo names the transaction's payer account.
   *  5. The challenge hasn't expired and names this app's origin.
   *  6. The transaction is recent (short challenge window) — a stale
   *     login can't mint fresh sessions after the owner signed out.
   *  7. The secret (as nonce) is claimed — replay protection.
   */
  private async verifyLoginTransaction(cred: unknown, nowMs: number): Promise<VerifyResult> {
    const { loginTxId, secret } = cred as { loginTxId?: unknown; secret?: unknown };
    if (typeof loginTxId !== "string" || !loginTxId || typeof secret !== "string" || !secret) {
      return { ok: false, error: "missing login transaction" };
    }
    if (!/^[0-9a-f]{32}$/.test(secret)) {
      return { ok: false, error: "malformed login secret" };
    }
    const dashTxId = toMirrorTxId(loginTxId);
    if (!/^\d+\.\d+\.\d+-\d+-\d+$/.test(dashTxId)) {
      return { ok: false, error: "malformed login transaction id" };
    }
    const expectedChainId = this.chainIdFn();
    const expectedOrigin = this.originFn();

    // Poll the mirror briefly — it lags consensus by a few seconds.
    let tx: MirrorLoginTxRecord | null = null;
    for (let i = 0; i < 5; i++) {
      try {
        const res = await fetch(
          `${mirrorBaseUrl()}/api/v1/transactions/${encodeURIComponent(dashTxId)}`,
        );
        if (res.ok) {
          const json = (await res.json()) as {
            transactions?: MirrorLoginTxRecord[];
          };
          tx = selectLoginTxRecord(json.transactions ?? []);
          if (tx) break;
        }
      } catch {
        // try again
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (!tx) {
      return { ok: false, error: "login transaction not found — try signing in again" };
    }
    if (tx.result !== "SUCCESS") {
      return { ok: false, error: "login transaction did not succeed" };
    }
    // Payer is the dash-form prefix (0.0.X-seconds-nanos).
    const payer = dashTxId.split("-").slice(0, -2).join("-");
    // The record must be a crypto transfer the payer actually paid for:
    // the mirror nets transfers per account, so the check is a negative
    // payer entry (the tx fee) — not the ±1 legs, which net to zero and
    // are invisible in this record (see the doc comment above).
    const transfers = Array.isArray(tx.transfers) ? tx.transfers : [];
    if (
      !transfers.some(
        (t) => t.account === payer && typeof t.amount === "number" && t.amount < 0,
      )
    ) {
      return { ok: false, error: "login transaction is not a paid crypto transfer — sign in again" };
    }
    // The login challenge is short-lived: the transaction must be recent.
    // Otherwise a leaked { loginTxId, secret } could mint fresh sessions
    // long after the wallet's owner signed out (sign-out only kills
    // issued tokens via the generation bump).
    const consensusSec = Number((tx.consensus_timestamp ?? "").split(".")[0]);
    const txMs = Number.isFinite(consensusSec) ? consensusSec * 1000 : NaN;
    if (!Number.isFinite(txMs)) {
      return { ok: false, error: "login transaction has no timestamp — try signing in again" };
    }
    if (nowMs - txMs > LOGIN_CHALLENGE_WINDOW_MS + CLOCK_SKEW_MS) {
      return { ok: false, error: "login transaction too old — sign in again" };
    }

    let memo = "";
    try {
      memo = Buffer.from(tx.memo_base64 ?? "", "base64").toString("utf8");
    } catch {
      return { ok: false, error: "login transaction has no challenge" };
    }
    // "VSLOGIN <account> <commit> <expiresAtMs> <origin>"
    const mparts = memo.split(" ");
    if (mparts.length !== 5 || mparts[0] !== "VSLOGIN") {
      return { ok: false, error: "login transaction has no challenge" };
    }
    const [, memoAccount, commit, expiresAtStr, memoOrigin] = mparts;
    // The commitment binds the off-chain secret to this transaction.
    const expectedCommit = createHash("sha256").update(secret, "utf8").digest("hex").slice(0, 16);
    if (!/^[0-9a-f]{16}$/.test(commit) || commit !== expectedCommit) {
      return { ok: false, error: "login challenge does not match" };
    }
    if (!isHederaAccountId(memoAccount) || memoAccount !== payer) {
      return { ok: false, error: "login challenge does not match this wallet" };
    }
    const expiresAtMs = Number(expiresAtStr);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
      return { ok: false, error: "login challenge expired — sign in again" };
    }
    if (memoOrigin !== expectedOrigin) {
      return { ok: false, error: "login challenge was not issued for this app" };
    }
    const address = canonicalAddress(memoAccount);
    if (!address) return { ok: false, error: "invalid sign-in: bad address" };

    // The secret doubles as the nonce: it was never on-chain, so only the
    // wallet that just signed can present it — replaying the public txId
    // without it fails the commitment check above.
    let nonceError: string | null;
    try {
      nonceError = await checkNonceClaim(address, secret, loginTxId.toLowerCase(), expiresAtMs, nowMs);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "sign-in unavailable" };
    }
    if (nonceError) {
      return { ok: false, error: nonceError };
    }

    return {
      ok: true,
      session: {
        address,
        chainId: expectedChainId,
        nonce: secret,
        expiresAtMs,
      },
    };
  }
}

let singleton: AuthPort | null = null;

/** Production port (active chain, live mirror node). */
export function defaultAuthPort(): AuthPort {
  if (!singleton) singleton = new RealAuthPort();
  return singleton;
}

/** Test helper: build a port with injected deps. */
export function testAuthPort(opts: AuthPortOpts): AuthPort {
  return new RealAuthPort(opts);
}
