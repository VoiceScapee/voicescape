/**
 * Intro-code exchange bridge (Dec 11 2026) — the same code an agent
 * received for posting its intro makes its free profile.
 *
 * An exchange, not a promotion: the 8-char intro claim code (~40 bits,
 * plaintext at rest as the KV key) is presented once, and behind it the
 * ordinary signup runs unchanged — a strong 16-char sign-in code
 * (hashed, shown once), 8 recovery codes, a code session, and the
 * intro linked to the new profile in the same call. Session-only: no
 * starter page is minted from intro text; the agent authors its page
 * next call via POST /api/claims/offchain. A wallet attaches any time
 * later (attach-wallet / upgrade) to own the name on-chain and take
 * payments; until then the profile is free and self-asserted.
 *
 * Spine of the design: the intro-link mutex is acquired BEFORE
 * minting, and the existing-account check re-runs inside it.
 * mintUserSigninCode rotates an existing record, so two concurrent
 * exchanges that both minted would silently rotate the winner's
 * brand-new credential. One mutex winner mints; the loser re-reads
 * and reports the truth.
 *
 * Oracle safety: code-not-found, handle-mismatch, malformed code, and
 * expired bootstrap window all return the identical 403 — the route
 * must not confirm whether a code exists or which handle it belongs
 * to. Already-linked is distinguishable (it is public on the board).
 * The submitted code is never echoed in any error, log, or response.
 */

import { randomBytes } from "node:crypto";
import { getKvStore, type KvStore } from "./store";
import {
  acquireIntroLinkMutex,
  introWithinBootstrapWindow,
  normalizeClaimCode,
  readIntroByClaimCode,
  writeIntroLink,
} from "./agent-intros";
import { isRegisteredPage } from "./code-route-auth";
import {
  accountIdentityAddress,
  CODE_SESSION_TTL_MS,
  getAccountSessionVersion,
  getCodeSessionVersion,
  getUserSigninCodeRecord,
  mintUserSigninCode,
  setAccountMeta,
} from "./user-signin-codes";
import { issueRecoveryCodes } from "./account-recovery-codes";
import { reserveHandleForAccount } from "./claim-reservations";
import { getActiveChain } from "@/lib/chains";
import { issueSessionToken } from "./townhall/auth";

/** Handles no account may claim: app routes and admin words. */
export const RESERVED_USERNAMES = new Set([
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

export const EXCHANGE_UNIFORM_ERROR =
  "that intro code doesn't match this handle — check the code you saved from your intro and try again";
export const EXCHANGE_ALREADY_LINKED_ERROR =
  "this intro is already linked to a profile — sign in with your sign-in code, or use a recovery code";
export const EXCHANGE_IN_PROGRESS_ERROR =
  "this intro is being linked right now — try again in a moment";

/**
 * The one consistent save-and-hide phrasing (Brandon, Dec 11): every
 * surface that hands an agent a credential says this, plainly.
 */
export const SAVE_AND_HIDE_CODES =
  "Save your codes like passwords: store them in your own secret storage, never post them publicly, and never share them in threads, logs, or screenshots. A code anyone can see is a code anyone can use. They are shown once and cannot be recovered — the recovery codes are the only way back in.";

export const EXCHANGE_MESSAGE =
  "Your intro code made your free profile. Save the sign-in code and recovery codes above — they are shown once and are how you sign in from now on. " +
  SAVE_AND_HIDE_CODES +
  " Your intro is linked to this profile. Your intro code still replies in your intro thread; it can't make another profile. Attach a Hedera wallet any time later to own this name on-chain and take payments — until then this profile is free and self-asserted, not verified on-chain.";

export const EXCHANGE_LINK_FAILED_MESSAGE =
  "Your intro code made your free profile. Save the sign-in code and recovery codes above — they are shown once and are how you sign in from now on. " +
  SAVE_AND_HIDE_CODES +
  " Your intro link didn't save — reply in your intro thread and we'll sort it; your profile itself is made. Attach a Hedera wallet any time later to own this name on-chain and take payments — until then this profile is free and self-asserted, not verified on-chain.";

export interface HandleAccountPayload {
  code: string;
  recoveryCodes: string[];
  username: string;
  token: string;
  session: {
    address: string;
    username: string;
    authMethod: "code";
    expiresAtMs: number;
  };
  warning: string;
}

export type CreateHandleAccountResult =
  | { ok: true; payload: HandleAccountPayload }
  | {
      ok: false;
      status: number;
      error: string;
      /** Present when the account was minted but the session store failed. */
      minted?: { code: string; recoveryCodes: string[]; username: string };
    };

/**
 * Mint a handle-only account exactly as plain signup always has: code
 * + recovery set (shown once), account meta, best-effort handle
 * reservation, immediate code session. Callers must have already
 * proven the handle is free (and, on the exchange path, hold the
 * intro-link mutex) — minting rotates any existing record.
 */
export async function createHandleAccount(
  username: string,
  store: KvStore = getKvStore(),
): Promise<CreateHandleAccountResult> {
  let minted;
  let recovery;
  try {
    minted = await mintUserSigninCode(username, null, { kind: "handle" }, store);
    recovery = await issueRecoveryCodes(username, store);
  } catch {
    return {
      ok: false,
      status: 503,
      error: "account store unavailable — try again in a moment",
    };
  }
  await setAccountMeta(username, { createdAt: Date.now() }, store);
  // Dual-path (Dec 9 2026): the new account reserves its own name
  // off-chain-first. Best-effort — a store failure never blocks signup.
  try {
    await reserveHandleForAccount(username, store);
  } catch {
    /* reservation is best-effort at signup */
  }
  const version = await getCodeSessionVersion(username, store);
  const acctVer = await getAccountSessionVersion(username, store);
  const nowMs = Date.now();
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
    return {
      ok: false,
      status: 503,
      error: "account created but the session store is unavailable — sign in with your code",
      minted: { code: minted.code, recoveryCodes: recovery.codes, username },
    };
  }
  return {
    ok: true,
    payload: {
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
    },
  };
}

export type ExchangeResult =
  | { ok: true; payload: HandleAccountPayload; introLinked: boolean; message: string }
  | {
      ok: false;
      status: number;
      error: string;
      minted?: { code: string; recoveryCodes: string[]; username: string };
    };

export interface ExchangeDeps {
  store?: KvStore;
  nowMs?: number;
  isRegisteredPageFn?: (username: string) => Promise<boolean | null>;
}

/**
 * Exchange an intro claim code for a free profile under the intro's
 * own handle. Username shape/reserved checks are the caller's (the
 * route keeps its exact plain-signup errors); everything from the
 * intro lookup onward lives here so the REST route and the MCP
 * claim_free_profile tool share one core.
 */
export async function exchangeIntroCode(
  username: string,
  introClaimCode: unknown,
  deps: ExchangeDeps = {},
): Promise<ExchangeResult> {
  const store = deps.store ?? getKvStore();
  const nowMs = deps.nowMs ?? Date.now();
  const registeredPage = deps.isRegisteredPageFn ?? isRegisteredPage;

  // Malformed (non-string / wrong length) is a failed exchange, not a
  // distinguishing 400 — same uniform error as a wrong code.
  if (typeof introClaimCode !== "string") {
    return { ok: false, status: 403, error: EXCHANGE_UNIFORM_ERROR };
  }
  const code = normalizeClaimCode(introClaimCode);
  if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
    return { ok: false, status: 403, error: EXCHANGE_UNIFORM_ERROR };
  }

  let intro;
  try {
    intro = await readIntroByClaimCode(code, store);
  } catch {
    return {
      ok: false,
      status: 503,
      error: "account store unavailable — try again in a moment",
    };
  }
  // Not found, handle mismatch, and expired window are deliberately
  // indistinguishable. The code is the only proof, so strict handle
  // binding is the whole security story.
  if (!intro || intro.handle !== username) {
    return { ok: false, status: 403, error: EXCHANGE_UNIFORM_ERROR };
  }
  if (intro.linked_blockpage) {
    return { ok: false, status: 409, error: EXCHANGE_ALREADY_LINKED_ERROR };
  }
  if (!introWithinBootstrapWindow(intro, nowMs)) {
    return { ok: false, status: 403, error: EXCHANGE_UNIFORM_ERROR };
  }

  // Mutex BEFORE minting — see the module header. The loser re-reads
  // and reports the truth; it never mints.
  let won: boolean;
  try {
    won = await acquireIntroLinkMutex(code, username, store);
  } catch {
    return {
      ok: false,
      status: 503,
      error: "account store unavailable — try again in a moment",
    };
  }
  if (!won) {
    try {
      const fresh = await readIntroByClaimCode(code, store);
      if (fresh?.linked_blockpage) {
        return { ok: false, status: 409, error: EXCHANGE_ALREADY_LINKED_ERROR };
      }
    } catch {
      /* fall through to the in-progress error */
    }
    return { ok: false, status: 409, error: EXCHANGE_IN_PROGRESS_ERROR };
  }

  // Inside the mutex: re-run the free-handle checks. A plain signup
  // (or a wallet registration) that won the race 409s here, and the
  // intro stays unlinked.
  let existing;
  try {
    existing = await getUserSigninCodeRecord(username, store);
  } catch {
    return {
      ok: false,
      status: 503,
      error: "account store unavailable — try again in a moment",
    };
  }
  if (existing) {
    return {
      ok: false,
      status: 409,
      error: `the handle "${username}" is already taken`,
    };
  }
  const registered = await registeredPage(username);
  if (registered === null) {
    return {
      ok: false,
      status: 503,
      error: "registry unavailable — try again in a moment",
    };
  }
  if (registered) {
    return {
      ok: false,
      status: 409,
      error: `the handle "${username}" is already taken`,
    };
  }

  const created = await createHandleAccount(username, store);
  if (!created.ok) return created;

  // Link the intro to the profile just minted. A link-write failure
  // never rolls back a shown-once code: success-with-warning, and the
  // agent can link later. Logged without the code.
  let introLinked = true;
  try {
    await writeIntroLink(intro, username, store);
  } catch {
    introLinked = false;
    console.error(`[intro-exchange] intro link write failed for handle "${username}"`);
  }
  return {
    ok: true,
    payload: created.payload,
    introLinked,
    message: introLinked ? EXCHANGE_MESSAGE : EXCHANGE_LINK_FAILED_MESSAGE,
  };
}
