/**
 * Voicescape wallet sign-in — React session layer.
 *
 * `SessionProvider` sits inside `WalletProvider` and turns a wallet
 * *connection* into a wallet *sign-in*:
 *
 *  1. The user connects a wallet (existing `useWallet` flow).
 *  2. They sign the login message with their wallet key — a free
 *     message signature (`hedera_signMessage` via the WalletConnect
 *     pairing, `personal_sign` for EVM wallets). No transaction, no
 *     fee, ever (Dec 6 2026 simplification: the old 1-tinybar
 *     self-transfer login is cut — it charged a fee on every sign-in).
 *  3. The message + signature is POSTed ONCE to /api/auth/login, which
 *     verifies it server-side (Hedera keys against the mirror node,
 *     EVM via ecrecover) and returns a stateless HMAC session token
 *     (until sign-out; the `exp` claim is a 10-year structural
 *     backstop, not a user-facing lifetime).
 *  4. The token rides in the `x-vs-session` header on every write; the
 *     server verifies it with no I/O and no server-side session storage.
 *
 * Wallets that cannot sign stay connect-only and are labelled as such —
 * authentication is never faked.
 *
 * Usage:
 *   const { session, isAuthenticated, signIn, signOut, authHeader } = useSession();
 *   fetch(url, { headers: { ...authHeader() } })
 */

"use client";

import { usePathname } from "next/navigation";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { friendlyWalletError, getHederaPairing, getWalletDeepLinkFailureReason, isMobileUserAgent, isPairingCancelled, isStaleConnectionError, openWalletForSignRequest, PairingCancelledError, rewakeHederaPairing, useWallet, WALLET_ADAPTERS, type WalletAdapterId } from "./wallet";
import { getActiveChain } from "./chains";
import { setAuthHeaderProvider } from "./auth-client";
import { reportError } from "./report-error";
import { recordConversionEvent } from "./metrics";
// The Hedera login message is signed with the same primitive the
// gas-free signed page updates use — no cycle: signed-page-updates
// never imports this module.
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import DisplayOnceCodes from "@/components/DisplayOnceCodes";
import { bytesToHex, decodeSignatureMap, WALLET_SIGNIN_TIMEOUT_MS } from "./signed-page-updates";
import {
  clearPendingSignAttempt,
  LOST_SIGN_GRACE_MS,
  readPendingSignAttempt,
  reportSignInOutcome,
  REWAKE_MIN_INTERVAL_MS,
  shouldDeclareSignLost,
  SIGN_LOST_COPY,
  writePendingSignAttempt,
  type PendingSignAttempt,
} from "./wallet-sign-recovery";
import {
  SESSION_HEADER,
  SESSION_TTL_MS,
  SignInRequired,
  buildSignInMessage,
  canonicalAddress,
  createSession,
  generateNonce,
  isHederaAccountId,
  restoreSession,
  serializeSession,
  shouldReuseStoredSession,
  verifyEvmSignature,
  type StoredSession,
} from "./session-message";

export type { StoredSession };
export { SignInRequired, SESSION_HEADER };

/** localStorage key for the persisted wallet session (readable outside the provider). */
export const SESSION_STORAGE_KEY = "vs-session-v1";
const STORAGE_KEY = SESSION_STORAGE_KEY;
/**
 * localStorage key for the persisted sign-in-code session. A SEPARATE key
 * from the wallet session on purpose: the two credentials are independent
 * (different tokens, different revocation counters), and signing out of
 * one must never sign out of the other. Never write a code token under
 * vs-session-v1, and never a wallet token under this key.
 */
export const CODE_SESSION_STORAGE_KEY = "vs-code-session-v1";
/**
 * localStorage key for the persisted passkey session. A SEPARATE key
 * from the wallet and code sessions on purpose: the three credentials
 * are independent (different tokens, different revocation counters),
 * and signing out of one must never sign out of another. Never write a
 * passkey token under vs-session-v1 or vs-code-session-v1.
 */
export const PASSKEY_SESSION_STORAGE_KEY = "vs-passkey-session-v1";

/** How soon before expiry a code/passkey token is refreshed (7 days). */
const REFRESH_WITHIN_MS = 7 * 24 * 3600 * 1000;

/** One passkey credential on the account, as the list endpoint returns it. */
export interface PasskeyCredential {
  credentialId: string;
  label: string | null;
  createdAt: number | null;
  lastUsedAt: number | null;
  transports?: string[];
  deviceType?: string;
}

/** Account metadata, as GET /api/auth/code/account returns it. */
export interface AccountInfo {
  username: string;
  kind: "handle" | "page";
  ownerAddress: string | null;
  hasCode: boolean;
  codeVersion: number | null;
  passkeyCount: number;
  recoveryCodesRemaining: number;
  createdAt: number | null;
  lastRecoveryUse: number | null;
  walletBoundAt: number | null;
  audit: { ts: number; action: string; detail?: string }[];
}

/** Result of signing up with a code: the display-once secrets + session. */
export interface SignupResult {
  code: string;
  recoveryCodes: string[];
  session: StoredSession;
}

/** Result of a recovery-code use: the NEW display-once secrets (no token). */
export interface RecoverResult {
  code: string;
  recoveryCodes: string[];
}

/**
 * Validate a handle (3–32 chars, lowercase letters/numbers/_/-).
 * Throws a plain-words error when it doesn't fit.
 */
function validateHandle(usernameInput: string): string {
  const username = usernameInput.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    throw new Error("Enter a page name (3–32 letters, numbers, _ or -).");
  }
  return username;
}

/**
 * Reject seed-phrase-shaped input (12/24 words) with an explicit error.
 * A recovery phrase is never a sign-in code and must never be sent.
 */
function assertNotSeedPhrase(codeInput: string): void {
  const words = codeInput.trim().split(/\s+/).filter(Boolean);
  if (words.length === 12 || words.length === 24) {
    throw new Error(
      "That looks like a wallet recovery phrase (12 or 24 words). Never enter your recovery phrase here — your sign-in code is 16 letters and numbers in 4 groups.",
    );
  }
}

/**
 * Normalize a typed code/recovery code to its 16-char canonical form.
 * Throws a plain-words error when it isn't 16 letters/numbers.
 */
function normalizeSigninCode(codeInput: string): string {
  assertNotSeedPhrase(codeInput);
  const code = codeInput.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 16) {
    throw new Error("Enter your 16-character sign-in code (4 groups of 4).");
  }
  return code;
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const json = (await res.json()) as unknown;
    return json && typeof json === "object" ? (json as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export type SessionStatus =
  | "loading" // restoring from storage
  | "anonymous" // no wallet connected
  | "connected" // wallet connected, not signed in
  | "signing" // signature request in flight
  | "authenticated";

export interface SignerInfo {
  /** Human label, e.g. "HashPack", "Blade". */
  name: string;
  /** False → this wallet is connect-only; sign-in is not offered. */
  canSign: boolean;
  /** Why not, when canSign is false. */
  noSignReason?: string;
}

const ADAPTER_SIGNERS: Record<WalletAdapterId, SignerInfo> = {
  hashpack: { name: "HashPack", canSign: true },
  blade: { name: "Blade", canSign: true },
  walletconnect: { name: "WalletConnect", canSign: true },
};

export interface SessionContextValue {
  status: SessionStatus;
  /** Null unless status === "authenticated". Wallet session when present, else the code session. */
  session: StoredSession | null;
  isAuthenticated: boolean;
  /** The code session, when signed in with a sign-in code (null otherwise). */
  codeSession: StoredSession | null;
  /** The page username of the code session, or null. */
  codeUsername: string | null;
  /** Connected wallet info (null when no wallet). */
  signer: SignerInfo | null;
  /** Connected wallet account id (0.0.x or 0x…), regardless of sign-in. */
  account: string | null;
  /** Last sign-in error, if any. */
  error: string | null;
  /** Connect (if needed) and complete the wallet sign-in (message or login transaction). */
  signIn: (adapterId?: WalletAdapterId) => Promise<StoredSession>;
  /** Sign in with a per-page sign-in code — no wallet, no gas. */
  signInWithCode: (username: string, code: string) => Promise<StoredSession>;
  /** The passkey session, when signed in with a passkey (null otherwise). */
  passkeySession: StoredSession | null;
  /** The account username of the passkey session, or null. */
  passkeyUsername: string | null;
  /** Sign in with a passkey (face/fingerprint) — no wallet, no gas, nothing to type. */
  signInWithPasskey: (username: string) => Promise<StoredSession>;
  /**
   * Create an account with a handle — no wallet, no gas. Returns the
   * display-once code + recovery codes (show them once, never store or
   * log them) and signs the user in with the code session.
   */
  signUpWithCode: (username: string) => Promise<SignupResult>;
  /**
   * Use a recovery code to get a fresh sign-in code + fresh recovery
   * set. Returns NO token — the user signs in with the new code. The
   * old code dies everywhere when this runs.
   */
  recoverWithCode: (username: string, recoveryCode: string) => Promise<RecoverResult>;
  /**
   * Add a passkey to this device (face/fingerprint, one tap). Needs a
   * code or wallet session — a passkey-only session cannot enroll.
   */
  enrollPasskey: (label?: string, username?: string) => Promise<{ credentialId: string; label: string | null; passkeyCount: number }>;
  /** List this account's passkeys (needs a code or wallet session). */
  listPasskeys: () => Promise<PasskeyCredential[]>;
  /**
   * Remove a passkey. Needs a code or wallet session — a passkey-only
   * session gets a plain-words error, not a silent failure.
   */
  removePasskey: (credentialId: string) => Promise<number>;
  /** Sign out of the passkey session only (the code/wallet sessions are untouched). */
  signOutPasskey: () => Promise<void>;
  /**
   * Sign out everywhere: kills every token for the account on all
   * devices. The sign-in code itself stays valid. Local code + passkey
   * sessions are cleared; the wallet session is the wallet's own
   * credential and is left alone (sign out of the wallet separately).
   */
  signOutEverywhere: () => Promise<void>;
  /**
   * Link the connected wallet to the code/passkey account, for revenue
   * and contracts. Signs in with the wallet first when no wallet
   * session exists. The code session never gains money scope — the
   * wallet signs each money action itself.
   *
   * `signInAgain` is true when the bind changes the account's identity
   * address: tokens minted before the bind stop verifying, so the local
   * account session is cleared and the user signs in again with the
   * code, once.
   */
  attachWallet: () => Promise<{ username: string; ownerAddress: string; kind: string; signInAgain: boolean }>;
  /**
   * Best-effort background refresh of the code/passkey token when it
   * expires within 7 days. Silent on failure — the stored token stays
   * until it expires. Returns true when a fresh token was stored.
   */
  refreshSession: () => Promise<boolean>;
  /** Sign out of the code session only (the wallet session is untouched). */
  signOutCode: () => Promise<void>;
  /**
   * Abort an in-flight signIn, or clear a sign-in that is still waiting
   * on a late wallet approval (Dec 7 2026 race fix). No-op when nothing
   * is signing or waiting. Cancellation is quiet — it returns to
   * "connected", not an error state.
   */
  cancelSignIn: () => void;
  /**
   * Re-read a wallet sign request that outlived the first wait — the
   * "Check again" button and the foreground re-check. If the approval
   * already landed, the sign-in completes exactly as if it had arrived
   * on time; if the wallet still hasn't answered, the wait continues.
   * Never mints a new sign request. Throws when nothing is waiting.
   */
  checkSignInAgain: () => Promise<StoredSession>;
  /**
   * True while a wallet sign-in is waiting on a late approval — the
   * panel shows the Check again button instead of a terminal error.
   */
  signInWaiting: boolean;
  /**
   * True when the wallet response was declared lost (Dec 10 2026
   * lost-response fix): N consecutive still-waiting re-checks found the
   * same unsettled promise over a confirmed-live socket. The panel shows
   * the lost copy and a one-tap fresh request instead of Check again —
   * re-awaiting the dead promise is never offered.
   */
  signInLost: boolean;
  /**
   * Supersede a lost (or resumed) sign attempt with a fresh request —
   * new message, new nonce, explicitly replacing the old one. The old
   * wallet request is abandoned (its approval, if it ever arrives, does
   * nothing — same as Cancel). Throws when no sign is in flight.
   */
  requestFreshSignIn: () => Promise<StoredSession>;
  /**
   * True when the automatic deep link into the wallet app failed on
   * this attempt (Dec 10 2026 lost-response fix). The panel says so
   * plainly instead of falling back to a silent wait; the reason goes
   * to the outcome log, not the user.
   */
  deepLinkFailed: boolean;
  /**
   * A sign attempt persisted from a previous page load (Dec 10 2026
   * lost-response fix). The in-memory promise is gone after a reload,
   * so the old request can never complete — the panel says so and
   * offers a fresh request instead of silently dropping it. Null when
   * nothing was resumed.
   */
  resumedPendingSign: PendingSignAttempt | null;
  /** Dismiss a resumed attempt (clears the persisted record too). */
  dismissResumedPendingSign: () => void;
  /**
   * Open the wallet app for a pending sign request (mobile only) — the
   * manual "Open wallet to approve" button while signing. No-op when no
   * live Hedera pairing exists or the platform isn't mobile. Never
   * throws; a failed deep link just leaves the plain wait in place.
   */
  openWalletApp: () => void;
  /**
   * Wall-clock ms when the current sign-in attempt started, or null when
   * not signing. UIs render elapsed-time copy from this ("42s elapsed").
   */
  signInStartedAt: number | null;
  /** Clear the session and disconnect the wallet (also revokes the token server-side). */
  signOut: () => Promise<void>;
  /** Headers to attach to authenticated API calls. {} when signed out. */
  authHeader: () => Record<string, string>;
  /** The session token for the header, or null. */
  token: () => string | null;
  /** Throw SignInRequired unless authenticated. */
  requireSession: () => StoredSession;
}

const SessionContext = createContext<SessionContextValue | null>(null);

function readStored(): StoredSession | null {
  try {
    const { session } = restoreSession(window.localStorage.getItem(STORAGE_KEY));
    return session;
  } catch {
    return null;
  }
}

/**
 * Read the persisted wallet session (if any) without a provider — for
 * pair-only reconnect decisions in the header (WalletConnect) and other
 * components that render outside the session tree. Returns null on the
 * server, when storage is unavailable, or when the stored session is
 * expired, corrupt, or for another chain. Never returns a code session:
 * those live under their own key (vs-code-session-v1).
 */
export function getStoredWalletSession(): StoredSession | null {
  if (typeof window === "undefined") return null;
  try {
    const { session } = restoreSession(window.localStorage.getItem(STORAGE_KEY));
    if (!session) return null;
    if (session.chainId !== getActiveChain().chainId) return null;
    return session;
  } catch {
    return null;
  }
}

function writeStored(s: StoredSession | null) {
  try {
    if (s) window.localStorage.setItem(STORAGE_KEY, serializeSession(s));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable — session just won't persist */
  }
}

/** Read the persisted code session. Only a session minted as a code session counts. */
function readStoredCode(): StoredSession | null {
  try {
    const { session } = restoreSession(window.localStorage.getItem(CODE_SESSION_STORAGE_KEY));
    return session?.authMethod === "code" ? session : null;
  } catch {
    return null;
  }
}

function writeStoredCode(s: StoredSession | null) {
  try {
    if (s) window.localStorage.setItem(CODE_SESSION_STORAGE_KEY, serializeSession(s));
    else window.localStorage.removeItem(CODE_SESSION_STORAGE_KEY);
  } catch {
    /* storage unavailable — session just won't persist */
  }
}

/** Read the persisted passkey session. Only a session minted as a passkey session counts. */
function readStoredPasskey(): StoredSession | null {
  try {
    const { session } = restoreSession(window.localStorage.getItem(PASSKEY_SESSION_STORAGE_KEY));
    return session?.authMethod === "passkey" ? session : null;
  } catch {
    return null;
  }
}

function writeStoredPasskey(s: StoredSession | null) {
  try {
    if (s) window.localStorage.setItem(PASSKEY_SESSION_STORAGE_KEY, serializeSession(s));
    else window.localStorage.removeItem(PASSKEY_SESSION_STORAGE_KEY);
  } catch {
    /* storage unavailable — session just won't persist */
  }
}

/**
 * Thrown when the first wait for a wallet approval runs out (Dec 7 2026
 * race fix). This is NOT a failure: the request is still alive in the
 * wallet app, and a late approval still signs the user in. The sign-in
 * catch turns this into the waiting state (status stays "signing", the
 * panel shows Check again) instead of the old terminal error.
 */
class WalletSignStillWaitingError extends Error {
  constructor() {
    super(
      "We stopped waiting — your approval in your wallet app may still count. Tap Check again, or try again.",
    );
    this.name = "WalletSignStillWaitingError";
  }
}

/**
 * Read the signature out of a WalletConnect signMessage result. The map
 * lives under `.result.signatureMap`; some connectors return it unwrapped
 * at runtime despite the type. Shared by the live race and by the
 * re-check path so both read the result the same way.
 */
function extractSignCredential(
  result: unknown,
  message: string,
): { message: string; signature: string } {
  const map =
    (result as { result?: { signatureMap?: unknown }; signatureMap?: unknown } | null)?.result
      ?.signatureMap ?? (result as { signatureMap?: unknown } | null)?.signatureMap;
  if (typeof map !== "string" || !map) {
    throw new Error("Your wallet didn't send back its approval — try again.");
  }
  const signatureHex = bytesToHex(decodeSignatureMap(map));
  return { message, signature: `0x${signatureHex}` };
}

/**
 * A wallet sign request that outlived the first wait. The connector
 * promise is never cancelled — HashPack may still deliver the approval
 * after the timeout — so the attempt is kept here with its settlement
 * recorded, and a foreground return or "Check again" re-reads it
 * instead of minting a new request (Dec 7 2026 race fix).
 */
type PendingWalletSign = {
  accountId: string;
  adapterId: WalletAdapterId;
  message: string;
  /** The raw connector promise; settled by the recorder attached to it. */
  promise: Promise<unknown>;
  settled: "pending" | "ok" | "error";
  credential?: { message: string; signature: string };
  error?: Error;
};

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const wallet = useWallet();
  const chain = getActiveChain();
  const [status, setStatus] = useState<SessionStatus>("loading");
  const [session, setSession] = useState<StoredSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const signingRef = useRef(false);
  /**
   * Cancellation for the in-flight sign-in. signIn() installs a closure
   * here that rejects the current step's cancel race (pairing wait,
   * signature wait, login exchange); cancelSignIn invokes it. Cleared
   * when the attempt settles. Every long wait in signIn() races against
   * it, so a stuck prompt can never leave the UI on "Check your
   * wallet…" with no way out (Dec 6 2026 builder stuck state).
   */
  const signInCancelRef = useRef<(() => void) | null>(null);
  const [signInStartedAt, setSignInStartedAt] = useState<number | null>(null);
  /**
   * A wallet sign request that outlived the first wait (Dec 7 2026 race
   * fix) — the connector promise, kept alive with its settlement
   * recorded, so a late approval is never discarded. Null when no sign
   * is waiting.
   */
  const pendingWalletSignRef = useRef<PendingWalletSign | null>(null);
  /**
   * Current status mirrored in a ref so the foreground listener reads
   * it without stale closures. The listener must act while status is
   * "signing" — both the first wait and the waiting state.
   */
  const statusRef = useRef<SessionStatus>("loading");
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  /**
   * Whether the wallet response was declared lost (Dec 10 2026
   * lost-response fix). Mirrored in a ref so the re-check counter reads
   * it without stale closures; the state drives the panel's fresh-request
   * offer.
   */
  const [signInLost, setSignInLost] = useState(false);
  const signInLostRef = useRef(false);
  const setSignInLostBoth = useCallback((v: boolean) => {
    signInLostRef.current = v;
    setSignInLost(v);
  }, []);
  /**
   * Whether the automatic deep link into the wallet app failed on this
   * attempt. The panel shows the plain failure copy; the reason goes to
   * the outcome log.
   */
  const [deepLinkFailed, setDeepLinkFailed] = useState(false);
  /**
   * A sign attempt resumed from storage after a reload (Dec 10 2026
   * lost-response fix). Set once by the mount restore; cleared by a
   * fresh sign, a dismiss, or a cancel.
   */
  const [resumedPendingSign, setResumedPendingSign] = useState<PendingSignAttempt | null>(null);
  /**
   * Consecutive still-waiting re-checks on the same unsettled promise
   * (foreground returns and manual Check again taps share one counter).
   * Reset on every fresh attempt, success, or cancel.
   */
  const lostRecheckCountRef = useRef(0);
  /** Guard so overlapping foreground returns don't stack rewakes. */
  const rewakeInFlightRef = useRef(false);
  /** Last foreground rewake, so returns don't rebuild the relay twice. */
  const lastRewakeAtRef = useRef(0);
  /**
   * Count one still-waiting re-check on the same unsettled promise, and
   * declare the response lost at the limit (Dec 10 2026 lost-response
   * fix). A lost response is a state, not a failure — the panel offers
   * a fresh request instead of re-awaiting the dead promise. No-op when
   * nothing is signing, when the response is already declared lost, or
   * when the pending attempt is gone (cancelled, superseded, completed).
   */
  const noteStillWaitingRecheck = useCallback(() => {
    if (statusRef.current !== "signing" || signInLostRef.current) return;
    if (!pendingWalletSignRef.current) return;
    lostRecheckCountRef.current += 1;
    const count = lostRecheckCountRef.current;
    reportSignInOutcome("recheck-still-waiting", { rechecks: count });
    if (!shouldDeclareSignLost(count)) return;
    setSignInLostBoth(true);
    setError(SIGN_LOST_COPY);
    reportSignInOutcome("response-lost", { rechecks: count });
  }, [setSignInLostBoth]);
  /**
   * Whether a wallet sign-in is in the waiting state. Mirrored in a ref
   * so callbacks and the foreground listener read it without stale
   * closures; the state drives the panel's Check again button.
   */
  const [signInWaiting, setSignInWaiting] = useState(false);
  const signInWaitingRef = useRef(false);
  const setSignInWaitingBoth = useCallback((v: boolean) => {
    signInWaitingRef.current = v;
    setSignInWaiting(v);
  }, []);
  const cancelSignIn = useCallback(() => {
    // A cancelled attempt is abandoned, not waiting: clear the persisted
    // record too (Dec 10 2026 lost-response fix), so a later reload
    // never re-offers it, and reset the lost-response counters.
    clearPendingSignAttempt();
    lostRecheckCountRef.current = 0;
    setSignInLostBoth(false);
    setDeepLinkFailed(false);
    setResumedPendingSign(null);
    // Waiting state (Dec 7 2026 race fix): the sign-in already returned
    // with the soft timeout, so there is no live cancel race left —
    // clear the pending attempt and the waiting UI instead. The
    // underlying wallet request is simply abandoned; the wallet may
    // still show the approval, and approving it then does nothing.
    if (signInWaitingRef.current) {
      pendingWalletSignRef.current = null;
      setSignInWaitingBoth(false);
      setSignInStartedAt(null);
      setError(null);
      if (sessionRef.current) setStatus("authenticated");
      else setStatus(wallet.account ? "connected" : "anonymous");
      return;
    }
    signInCancelRef.current?.();
  }, [wallet.account, setSignInWaitingBoth, setSignInLostBoth]);
  /**
   * Manual deep link for a pending sign request (the "Open wallet to
   * approve" button while signing). Same helper the sign flow fires
   * automatically on mobile — this one is the on-demand fallback when
   * the automatic open didn't land or the user dismissed the wallet.
   * Never throws; a missing pairing just does nothing. A failed deep
   * link is surfaced plainly (Dec 10 2026 lost-response fix) instead of
   * falling back to a silent wait — the reason goes to the outcome log
   * so "request never surfaced" can be told apart from "response lost".
   */
  const openWalletApp = useCallback(() => {
    const pairing = getHederaPairing();
    if (!pairing) return;
    const opened = openWalletForSignRequest(pairing.hc, pairing.accountId);
    if (opened) {
      reportSignInOutcome("deep-link-fired", {});
      return;
    }
    const reason = getWalletDeepLinkFailureReason(pairing.hc, pairing.accountId);
    setDeepLinkFailed(true);
    reportSignInOutcome("deep-link-failed", { reason: reason ?? "unavailable" });
  }, []);

  /** Dismiss a sign attempt resumed from storage after a reload. */
  const dismissResumedPendingSign = useCallback(() => {
    clearPendingSignAttempt();
    setResumedPendingSign(null);
    reportSignInOutcome("pending-discarded", {});
  }, []);
  /**
   * Fresh read of the session that never goes stale inside effects. The
   * account-sync effect below must see the session restored by the mount
   * effect even though both run in the same commit (state closures would
   * still hold the initial null).
   */
  const sessionRef = useRef<StoredSession | null>(null);
  const setSessionBoth = useCallback((s: StoredSession | null) => {
    sessionRef.current = s;
    setSession(s);
  }, []);
  /** The code session, parallel to the wallet session above — its own state, own key. */
  const [codeSession, setCodeSession] = useState<StoredSession | null>(null);
  const codeSessionRef = useRef<StoredSession | null>(null);
  const setCodeSessionBoth = useCallback((s: StoredSession | null) => {
    codeSessionRef.current = s;
    setCodeSession(s);
  }, []);
  /** The passkey session, parallel to both above — its own state, own key. */
  const [passkeySession, setPasskeySession] = useState<StoredSession | null>(null);
  const passkeySessionRef = useRef<StoredSession | null>(null);
  const setPasskeySessionBoth = useCallback((s: StoredSession | null) => {
    passkeySessionRef.current = s;
    setPasskeySession(s);
  }, []);
  /** In-flight refresh guard: one refresh at a time, best-effort. */
  const refreshingRef = useRef(false);

  /**
   * Best-effort background refresh of the code/passkey token when it
   * expires within 7 days. A failed refresh is silent — the stored
   * token stays until it expires. Returns true when a fresh token was
   * stored. Code sessions live 30d sliding / 90d absolute, passkeys 90d
   * sliding; past the absolute cap the server answers 401/403 and the
   * user signs in with their code again.
   */
  const refreshSession = useCallback(async (): Promise<boolean> => {
    if (refreshingRef.current) return false;
    const targets = [codeSessionRef.current, passkeySessionRef.current].filter(
      (s): s is StoredSession => !!s && s.expiresAtMs - Date.now() <= REFRESH_WITHIN_MS,
    );
    if (targets.length === 0) return false;
    refreshingRef.current = true;
    try {
      let refreshed = false;
      for (const s of targets) {
        try {
          const res = await fetch("/api/auth/code/refresh", {
            method: "POST",
            headers: { [SESSION_HEADER]: s.token },
          });
          const json = await readJson(res);
          if (!res.ok || !json?.ok || typeof json.token !== "string") continue;
          const sess = json.session as { expiresAtMs?: number } | undefined;
          if (typeof sess?.expiresAtMs !== "number" || sess.expiresAtMs <= Date.now()) continue;
          const updated: StoredSession = { ...s, token: json.token, expiresAtMs: sess.expiresAtMs };
          if (s.authMethod === "passkey") {
            setPasskeySessionBoth(updated);
            writeStoredPasskey(updated);
          } else {
            setCodeSessionBoth(updated);
            writeStoredCode(updated);
          }
          refreshed = true;
        } catch {
          // Silent per session: a failed refresh leaves that stored
          // token in place until it expires.
        }
      }
      return refreshed;
    } finally {
      refreshingRef.current = false;
    }
  }, [setCodeSessionBoth, setPasskeySessionBoth]);

  const account = wallet.account;
  const adapterId = (wallet.adapterName ?? null) as WalletAdapterId | null;
  const signer: SignerInfo | null = adapterId ? (ADAPTER_SIGNERS[adapterId] ?? null) : null;

  /* Restore persisted sessions on mount (effect, not render — avoids an
     SSR hydration mismatch). The wallet session is a bearer token
     (server-signed, verified on every request), so it stays valid even
     before the wallet reconnects — that gives the honest reload-persists
     sign-in: the token stays valid until sign-out.
     The code session restores the same way, independently: either
     credential alone authenticates. */
  const restoredRef = useRef(false);
  const pathname = usePathname();
  useEffect(() => {
    const stored = readStored();
    const walletOk = !!stored && stored.chainId === chain.chainId;
    if (walletOk) {
      setSessionBoth(stored);
    } else {
      if (stored) writeStored(null); // stale: wrong chain or expired
      setSessionBoth(null);
    }
    const storedCode = readStoredCode();
    const codeOk = !!storedCode && storedCode.chainId === chain.chainId;
    if (codeOk) {
      setCodeSessionBoth(storedCode);
    } else {
      if (storedCode) writeStoredCode(null); // stale: wrong chain or expired
      setCodeSessionBoth(null);
    }
    const storedPasskey = readStoredPasskey();
    const passkeyOk = !!storedPasskey && storedPasskey.chainId === chain.chainId;
    if (passkeyOk) {
      setPasskeySessionBoth(storedPasskey);
    } else {
      if (storedPasskey) writeStoredPasskey(null); // stale: wrong chain or expired
      setPasskeySessionBoth(null);
    }
    // A sign attempt persisted from a previous page load (Dec 10 2026
    // lost-response fix): the in-memory promise is gone after a reload,
    // so the old request can never complete — but the user is told, and
    // offered a fresh request, instead of silently dropping it. Only
    // when no session was restored: an authenticated user has no
    // outstanding sign-in, and the stale record is cleared quietly.
    const persistedAttempt = readPendingSignAttempt();
    if (persistedAttempt && !walletOk && !codeOk && !passkeyOk) {
      setResumedPendingSign(persistedAttempt);
      reportSignInOutcome("pending-resumed", {});
    } else if (persistedAttempt) {
      clearPendingSignAttempt();
    }
    setStatus(walletOk || codeOk || passkeyOk ? "authenticated" : account ? "connected" : "anonymous");
    restoredRef.current = true;
    // Best-effort refresh: a code/passkey token expiring within 7 days
    // is renewed quietly in the background. Silent on failure.
    void refreshSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Re-verify the sessions on every route change. HashPack's in-app browser
     can drop React context on navigation — this restores the sessions from
     storage so the user never has to sign in twice. Never wipes, only restores. */
  useEffect(() => {
    if (!restoredRef.current) return; // mount effect handles the first load
    const stored = readStored();
    if (stored && stored.chainId === chain.chainId && !sessionRef.current) {
      setSessionBoth(stored);
      setStatus("authenticated");
    }
    const storedCode = readStoredCode();
    if (storedCode && storedCode.chainId === chain.chainId && !codeSessionRef.current) {
      setCodeSessionBoth(storedCode);
      setStatus("authenticated");
    }
    const storedPasskey = readStoredPasskey();
    if (storedPasskey && storedPasskey.chainId === chain.chainId && !passkeySessionRef.current) {
      setPasskeySessionBoth(storedPasskey);
      setStatus("authenticated");
    }
    void refreshSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  /* React to wallet connect / disconnect / account switch. Never runs
     before the restore above, so a page reload can't wipe a valid session
     before the wallet has had a chance to reconnect — that was the
     "asked to reconnect on every navigation" bug: the old code deleted
     the stored session whenever wallet.account was momentarily null.
     The same rule applies to a wallet SWITCH or an account-format change
     (a wallet reporting 0.0.x one moment and its alias EVM address the
     next): a stored session is a bearer token and stays valid — it is
     NEVER wiped here. Wiping on mismatch plus the header's auto-sign
     turned every blockpage → home trip into a HashPack popup, and every
     failed sign into the next popup — a loop (Dec 6 2026). Only explicit
     sign-out (or a dead token, via a 401) clears a stored session. */
  useEffect(() => {
    if (!restoredRef.current) return;
    if (status === "loading" || status === "signing") return;
    const stored = sessionRef.current;
    const codeOk = codeSessionRef.current?.chainId === chain.chainId;
    const passkeyOk = passkeySessionRef.current?.chainId === chain.chainId;
    if (stored && stored.chainId !== chain.chainId) {
      // Stale: wrong chain — same clear as the mount restore.
      writeStored(null);
      setSessionBoth(null);
      setStatus(codeOk || passkeyOk ? "authenticated" : account ? "connected" : "anonymous");
      return;
    }
    // Stored session for this chain: authenticated, whatever the wallet
    // currently reports — connected, absent, a different wallet, or the
    // same wallet in alias form. The wallet is only needed for new
    // signatures; API calls authenticate on the bearer token alone.
    // (Wallet-loop fix, Dec 6 2026: wiping on account mismatch turned
    // every blockpage → home trip into a HashPack popup, because the same
    // wallet can report its alias EVM address instead of 0.0.x — so an
    // address-equality check here would reintroduce the loop.)
    // A code session is a separate credential and is never wiped by a
    // wallet change — either credential alone authenticates. The same
    // holds for a passkey session.
    setStatus(
      stored || codeOk || passkeyOk ? "authenticated" : account ? "connected" : "anonymous",
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, status, chain.chainId]);

  /**
   * Hedera login via a free message signature — the simple Hedera
   * standard (Dec 6 2026 simplification, Brandon: "Make simple using
   * our voicescape Hedera standards").
   *
   * The wallet signs the EIP-4361-style login message with its own key
   * (`hedera_signMessage` via the WalletConnect pairing) — no
   * transaction, no fee, ever. The server verifies the signature
   * against the mirror-node account key (Ed25519 or ECDSA secp256k1)
   * and issues the session token. Same primitive the gas-free signed
   * page updates already use (lib/signed-page-updates), same message
   * the EVM branch signs — only the transport differs
   * (connector.signMessage instead of personal_sign).
   *
   * CUT (same change): the old 1-tinybar self-transfer login
   * (tx-based login + mirror polling) is deleted, not deprecated.
   * It charged a network fee on EVERY sign-in — the loop Brandon
   * reported — and it is the step the message path replaces. The
   * server still accepts tx credentials for old bundles in
   * transition; the client never mints one.
   *
   * Known limit, bounded: `hedera_signMessage` hangs in HashPack's
   * in-app browser (prompt never appears). The in-app browser can't
   * load the app at all since the Dec 3 framing headers, so the hang
   * case is unreachable on the supported path (Chrome + WalletConnect
   * → HashPack app).
   *
   * The first wait is 120s (WALLET_SIGNIN_TIMEOUT_MS) — and when it
   * runs out the request is NOT cancelled (Dec 7 2026 race fix): the
   * attempt is kept in the pending-sign record, a late approval still
   * signs the user in, and the panel offers Check again plus a
   * foreground re-check. Before this fix the 30s timeout orphaned the
   * request — a good signature approved a second late was discarded
   * (Brandon's phone, Dec 6–7 2026, three times). `onCancel` still
   * rejects immediately, so the wait can never stick on "Waiting for
   * approval…" with no way out.
   *
   * Dec 6 2026 (Pixel video): the request CAN hang on the supported
   * path too — pairing worked every time, but the sign request never
   * surfaced in HashPack: no push, no app-switch, three attempts timed
   * out at 30s. Pairing deep-links the wallet app (openDeepLinkPairing);
   * the sign request never did — it relied on the wallet's background
   * relay subscription. The fix mirrors pairing: when the request is
   * sent on mobile, the live session's `wc:` URI is opened so the
   * approval is on screen, plus an "Open wallet to approve" button
   * while signing. The timeout copy now says the approval may still be
   * waiting in the wallet app.
   */
  const signHederaLoginMessage = useCallback(
    async (
      accountId: string,
      adapterId: WalletAdapterId,
      onCancel: Promise<never>,
    ): Promise<{ message: string; signature: string }> => {
      const pairing = getHederaPairing();
      if (!pairing) throw new Error("Your wallet isn't connected yet — connect it and try again.");
      const connector = pairing.hc as unknown as {
        signMessage?: (args: { signerAccountId: string; message: string }) => Promise<unknown>;
      };
      if (typeof connector.signMessage !== "function") {
        throw new Error("This wallet can't approve a sign-in — update your wallet app and try again.");
      }
      const now = new Date();
      const nonce = generateNonce();
      const message = buildSignInMessage({
        address: accountId,
        // Bind the signature to this deployment (EIP-4361 "uri"): a
        // phishing site asking the user to sign the same text gets a
        // credential the real server rejects.
        uri: window.location.origin,
        chainId: chain.chainId,
        nonce,
        issuedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // Send first, then deep-link the wallet app (mobile only): the
        // request is already in flight over the relay, and opening the
        // session's `wc:` URI puts the pending approval on screen
        // instead of waiting on a push that may never arrive (Dec 6
        // 2026). Fire-and-forget — the link never blocks or rejects
        // the sign. The navigation does not unload the page.
        const signPromise = connector.signMessage({ signerAccountId: `hedera:mainnet:${accountId}`, message });
        // A failed deep link is surfaced, not swallowed (Dec 10 2026
        // lost-response fix): a false return means the wallet app was
        // never opened, so the user is told to open HashPack
        // themselves — and the reason goes to the outcome log so
        // "request never surfaced" can be told apart from "response
        // lost". The request itself keeps waiting either way.
        if (isMobileUserAgent()) {
          const opened = openWalletForSignRequest(pairing.hc, accountId);
          if (opened) {
            reportSignInOutcome("deep-link-fired", {});
          } else {
            const reason = getWalletDeepLinkFailureReason(pairing.hc, accountId);
            setDeepLinkFailed(true);
            reportSignInOutcome("deep-link-failed", { reason: reason ?? "unavailable" });
          }
        }
        // Record the attempt BEFORE racing it (Dec 7 2026 race fix):
        // if the first wait runs out, the request is still alive in
        // the wallet app — the recorder below catches the late approval
        // into this record instead of discarding it, and Check again /
        // foreground return completes the sign-in from it.
        const pending: PendingWalletSign = {
          accountId,
          adapterId,
          message,
          promise: signPromise,
          settled: "pending",
        };
        pendingWalletSignRef.current = pending;
        // Persist the attempt too (Dec 10 2026 lost-response fix): the
        // in-memory record dies with the page, so a reload (Android
        // discarding the backgrounded tab, chunk-error recovery) would
        // orphan the request. The persisted record lets the next load
        // say so and offer a fresh request instead of dropping it.
        writePendingSignAttempt({ accountId, adapterId, message, nonce, startedAt: Date.now() });
        lostRecheckCountRef.current = 0;
        setSignInLostBoth(false);
        reportSignInOutcome("request-sent", {});
        signPromise.then(
          (raw) => {
            try {
              pending.credential = extractSignCredential(raw, message);
              pending.settled = "ok";
              reportSignInOutcome("response-received", {});
            } catch (e) {
              pending.settled = "error";
              pending.error =
                e instanceof Error
                  ? e
                  : new Error("Your wallet didn't send back its approval — try again.");
            }
          },
          (e) => {
            pending.settled = "error";
            pending.error =
              e instanceof Error
                ? e
                : new Error("Your wallet didn't send back its approval — try again.");
          },
        );
        // The timeout resolves to a sentinel instead of rejecting: a
        // timed-out wait is a state, not a failure — the request keeps
        // running and the caller turns the sentinel into the waiting
        // state. Only an explicit cancel rejects the race.
        const outcome = (await Promise.race([
          signPromise.then((raw) => ({ kind: "signed" as const, raw })),
          new Promise<{ kind: "timeout" }>((resolve) => {
            timer = setTimeout(
              () => resolve({ kind: "timeout" as const }),
              WALLET_SIGNIN_TIMEOUT_MS,
            );
          }),
          onCancel,
        ])) as { kind: "signed"; raw: unknown } | { kind: "timeout" };
        if (outcome.kind === "timeout") {
          reportSignInOutcome("first-wait-timeout", {});
          throw new WalletSignStillWaitingError();
        }
        // Settled in time: nothing left to re-check.
        pendingWalletSignRef.current = null;
        clearPendingSignAttempt();
        lostRecheckCountRef.current = 0;
        setSignInLostBoth(false);
        setDeepLinkFailed(false);
        return extractSignCredential(outcome.raw, message);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    [chain.chainId],
  );

  const signEvmMessage = useCallback(async (message: string, address: string): Promise<string> => {
    const eth = (window as unknown as { ethereum?: unknown }).ethereum as
      | { request?: (args: { method: string; params: unknown[] }) => Promise<unknown> }
      | undefined;
    if (!eth?.request) throw new Error("No Ethereum provider found.");
    const signature = (await eth.request({
      method: "personal_sign",
      params: [message, address],
    })) as string;
    if (typeof signature !== "string" || !signature.startsWith("0x")) {
      throw new Error("The wallet did not return a signature.");
    }
    return signature;
  }, []);

  /**
   * Exchange a fresh wallet signature for a session token (POST
   * /api/auth/login). Shared by signIn() and by the re-check path
   * (checkSignInAgain) so a late approval completes exactly like a
   * prompt one — same verification, same session, same status. The
   * 30s abort here bounds the server exchange only, not the wallet
   * wait (that wait is WALLET_SIGNIN_TIMEOUT_MS in the sign step).
   * Throws on verification/network failure; the caller decides the UI.
   */
  const exchangeWalletCredential = useCallback(
    async (
      credential: { message: string; signature: string },
      activeAdapter: WalletAdapterId,
      activeAccount: string,
    ): Promise<StoredSession> => {
      const canonical = canonicalAddress(activeAccount);
      if (!canonical) throw new Error("Unsupported wallet address format.");
      // Exchange the fresh wallet signature for a session token: the
      // server verifies the signature (Hedera keys are checked against
      // the mirror node), binds the nonce, and returns a long-lived HMAC
      // token (valid until sign-out — no time expiry in practice). This
      // is what surfaces connect-only wallets with a clear error instead
      // of a session that 401s on every write. The client never sends
      // the raw signature again.
      let token: string;
      let expiresAtMs: number;
      try {
        // Bounded (Dec 6 2026 builder stuck state): an untimed login
        // exchange leaves the sign-in stuck on "Waiting for approval…"
        // forever when the connection stalls — a hung fetch is a dead
        // end the user can only escape by reloading. 30s: the server
        // verifies against the mirror node, which can take a few
        // seconds; a timeout here surfaces as a retryable error
        // instead of a hang.
        // Cancel (SignInButton) aborts the fetch too, so the user can
        // always back out — a user cancel surfaces as "Sign-in
        // cancelled." and the catch below handles it quietly.
        const ctrl = new AbortController();
        let userCancelled = false;
        signInCancelRef.current = () => {
          userCancelled = true;
          ctrl.abort();
        };
        const timer = setTimeout(() => ctrl.abort(), 30_000);
        let loginRes: Response;
        try {
          loginRes = await fetch("/api/auth/login", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ credential }),
            signal: ctrl.signal,
          });
        } catch (e) {
          if (userCancelled) throw new Error("Sign-in cancelled.");
          if (e instanceof Error && e.name === "AbortError") {
            throw new Error("Sign-in timed out — check your connection and try again.");
          }
          throw e;
        } finally {
          clearTimeout(timer);
        }
        const loginJson = (await loginRes.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
          token?: string;
          session?: { address?: string; chainId?: number; expiresAtMs?: number };
        } | null;
        if (!loginRes.ok || !loginJson?.ok || typeof loginJson.token !== "string") {
          throw new Error(loginJson?.error ?? "Wallet sign-in could not be verified.");
        }
        token = loginJson.token;
        expiresAtMs = loginJson.session?.expiresAtMs ?? 0;
      } catch (e) {
        if (e instanceof Error) throw e;
        throw new Error("Wallet sign-in could not be verified — check your connection and try again.");
      }
      const created = createSession({
        token,
        address: canonical,
        chainId: chain.chainId,
        adapterId: activeAdapter,
        expiresAtMs,
      });
      setSessionBoth(created);
      writeStored(created);
      setStatus("authenticated");
      return created;
    },
    [chain.chainId, setSessionBoth],
  );

  /**
   * Re-read a wallet sign request that outlived the first wait (Dec 7
   * 2026 race fix) — the "Check again" button and the foreground
   * re-check. If the approval already landed, the sign-in completes
   * exactly as if it had arrived on time. If the wallet still hasn't
   * answered, the wait continues (still-waiting error, same state). If
   * the wallet rejected, the rejection surfaces and the wait ends.
   * Never mints a new sign request: the same message/nonce is reused,
   * so HashPack never shows a second approval for one tap.
   */
  const checkSignInAgain = useCallback(async (): Promise<StoredSession> => {
    const pending = pendingWalletSignRef.current;
    if (!pending) throw new Error("No sign-in is waiting for your wallet.");
    if (signingRef.current) throw new Error("A sign-in request is already in progress.");
    signingRef.current = true;
    // Nudge the wallet app to the foreground on mobile (Dec 6 2026):
    // the pending approval may be sitting there unnoticed. A failed
    // deep link is surfaced, not swallowed (Dec 10 2026 lost-response
    // fix) — same plain copy as the sign step, same outcome log.
    if (isMobileUserAgent()) {
      const pairing = getHederaPairing();
      if (pairing) {
        const opened = openWalletForSignRequest(pairing.hc, pending.accountId);
        if (opened) {
          reportSignInOutcome("deep-link-fired", {});
        } else {
          const reason = getWalletDeepLinkFailureReason(pairing.hc, pending.accountId);
          setDeepLinkFailed(true);
          reportSignInOutcome("deep-link-failed", { reason: reason ?? "unavailable" });
        }
      }
    }
    const priorSession = sessionRef.current;
    const finishWaiting = () => {
      pendingWalletSignRef.current = null;
      clearPendingSignAttempt();
      lostRecheckCountRef.current = 0;
      setSignInLostBoth(false);
      setDeepLinkFailed(false);
      setSignInWaitingBoth(false);
      setSignInStartedAt(null);
    };
    try {
      // Already settled? Complete from the record — no new wait.
      if (pending.settled === "ok" && pending.credential) {
        finishWaiting();
        setError(null);
        return await exchangeWalletCredential(pending.credential, pending.adapterId, pending.accountId);
      }
      if (pending.settled === "error") {
        finishWaiting();
        throw pending.error ?? new Error("Your wallet didn't send back its approval — try again.");
      }
      // Still pending: give the wallet one more bounded window. The
      // request itself is untouched — this only bounds the wait.
      const settled = await Promise.race([
        pending.promise.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 30_000)),
      ]);
      if (!settled) throw new WalletSignStillWaitingError();
      // The promise settled — the recorder has the credential (or the
      // error) by now; re-read the record.
      if (pending.settled === "ok" && pending.credential) {
        finishWaiting();
        setError(null);
        return await exchangeWalletCredential(pending.credential, pending.adapterId, pending.accountId);
      }
      finishWaiting();
      throw pending.error ?? new Error("Your wallet didn't send back its approval — try again.");
    } catch (e) {
      if (e instanceof WalletSignStillWaitingError) {
        // Still waiting: keep the waiting state exactly as it is — the
        // same pending attempt, the same truthful message. Count the
        // re-check (Dec 10 2026 lost-response fix): N consecutive
        // still-waiting re-checks declare the response lost and offer
        // a fresh request instead of looping the dead promise forever.
        noteStillWaitingRecheck();
        setError(signInLostRef.current ? SIGN_LOST_COPY : e.message);
        throw e;
      }
      // A deliberate cancel — the pairing modal was dismissed, or the
      // user hit Cancel on the re-check. Back to the pre-sign-in state
      // quietly: no error banner, no failure telemetry.
      const msg = e instanceof Error ? e.message : "Sign-in failed.";
      if (isPairingCancelled(e) || msg === "Sign-in cancelled.") {
        setError(null);
        if (priorSession && priorSession.chainId === chain.chainId) {
          setSessionBoth(priorSession);
          setStatus("authenticated");
        } else {
          setSessionBoth(null);
          writeStored(null);
          setStatus(account ? "connected" : "anonymous");
        }
        throw e instanceof Error ? e : new Error(msg);
      }
      // A real failure (rejection, bad signature, exchange failure):
      // end the wait, restore any prior session, surface the reason.
      pendingWalletSignRef.current = null;
      clearPendingSignAttempt();
      lostRecheckCountRef.current = 0;
      setSignInLostBoth(false);
      setSignInWaitingBoth(false);
      setSignInStartedAt(null);
      const rejected = /user (rejected|denied)|rejected the request/i.test(msg);
      reportError(e, "sign-in", { action: "sign-in-check-again", walletState: "connected" });
      recordConversionEvent("signin_failed");
      setError(rejected ? "Signature request was dismissed in the wallet." : friendlyWalletError(msg));
      if (priorSession && priorSession.chainId === chain.chainId) {
        setSessionBoth(priorSession);
        setStatus("authenticated");
      } else {
        setSessionBoth(null);
        writeStored(null);
        setStatus(account && !isStaleConnectionError(msg) ? "connected" : "anonymous");
      }
      throw e instanceof Error ? e : new Error(msg);
    } finally {
      signingRef.current = false;
      signInCancelRef.current = null;
    }
  }, [chain.chainId, account, exchangeWalletCredential, setSessionBoth, setSignInWaitingBoth, setSignInLostBoth, noteStillWaitingRecheck]);

  /**
   * Rewake the relay and re-check the pending sign on foreground return
   * (Dec 10 2026 lost-response fix).
   *
   * When the tab was backgrounded for the wallet app-switch, the
   * WalletConnect relay socket is often dead even though the session
   * itself is persisted and healthy — the approval may have been
   * produced in HashPack but have no live channel home. Rebuilding the
   * connector (drop + restore, 12s bound) reconnects the relay; the
   * recorded promise keeps its own client reference and can still
   * settle if its socket resumes, so the grace below is that window.
   * After the grace, a promise that is still unsettled over a
   * confirmed-live socket counts toward "lost" — never re-awaited.
   *
   * Throttled: at most one rewake per 30s, and never two in flight, so
   * rapid focus changes don't rebuild the relay in a loop.
   */
  const rewakeAndRecheck = useCallback(async (): Promise<void> => {
    const pending = pendingWalletSignRef.current;
    if (!pending || pending.settled !== "pending") return;
    if (rewakeInFlightRef.current) return;
    if (Date.now() - lastRewakeAtRef.current < REWAKE_MIN_INTERVAL_MS) return;
    rewakeInFlightRef.current = true;
    lastRewakeAtRef.current = Date.now();
    try {
      const rewoken = await rewakeHederaPairing();
      reportSignInOutcome("rewake", { ok: rewoken !== null });
      // Grace for the old socket to resume and the recorder to settle.
      await new Promise((resolve) => setTimeout(resolve, LOST_SIGN_GRACE_MS));
      // Settled during the grace, or the attempt went away meanwhile
      // (cancel / fresh request / success): nothing to count.
      if (pendingWalletSignRef.current !== pending || pending.settled !== "pending") {
        if (pending.settled !== "pending" && signInWaitingRef.current) {
          void checkSignInAgain().catch(() => {
            // The error (if any) is already in session.error.
          });
        }
        return;
      }
      // Still unsettled over a live socket: one more still-waiting
      // re-check toward the lost declaration.
      noteStillWaitingRecheck();
    } finally {
      rewakeInFlightRef.current = false;
    }
  }, [checkSignInAgain, noteStillWaitingRecheck]);

  /**
   * Foreground re-check (Dec 7 2026 race fix, extended Dec 10 2026):
   * when the tab comes back to the foreground while a wallet sign is
   * in flight, a late approval that already landed completes the
   * sign-in without another tap — and a lost response is recovered
   * instead of waited on forever.
   *
   * Waiting state: a settled attempt completes via checkSignInAgain;
   * an unsettled one gets a relay rewake + grace, then counts toward
   * the lost declaration. First wait: the live signIn await owns the
   * request, so the same rewake runs — the recorded promise is the
   * same one the await is racing, and the grace lets it settle if its
   * socket resumes. The app-update banner's own visibilitychange
   * handler is separate and untouched.
   */
  useEffect(() => {
    const onForeground = () => {
      if (document.hidden) return;
      if (statusRef.current !== "signing") return;
      const pending = pendingWalletSignRef.current;
      if (!pending) return;
      if (pending.settled !== "pending") {
        // A late approval already landed: complete it. During the
        // first wait the live await completes it instead, so only
        // re-check from the waiting state.
        if (signInWaitingRef.current) {
          void checkSignInAgain().catch(() => {
            // The error (if any) is already in session.error.
          });
        }
        return;
      }
      void rewakeAndRecheck();
    };
    const onVisible = () => {
      if (!document.hidden) onForeground();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [checkSignInAgain, rewakeAndRecheck]);

  const signIn = useCallback(
    async (targetAdapter?: WalletAdapterId): Promise<StoredSession> => {
      // Idempotent on a live session (Dec 6 2026 wallet-persist fix):
      // signing in while a valid session already exists must NEVER mint
      // a fresh login credential — the stored bearer token is already
      // good until sign-out. Return it untouched instead. This is the
      // belt-and-braces guard behind the header's pair-only reconnect:
      // no caller (picker, publish fallback, agent access) can
      // accidentally re-sign a signed-in user. A different connected
      // wallet does NOT reuse the old session — the user is switching
      // accounts and the fresh sign-in is the real one.
      // Checked before the in-flight guard so a redundant call never
      // even claims the signing slot.
      if (
        shouldReuseStoredSession({
          stored: sessionRef.current,
          chainId: chain.chainId,
          connectedAccount: account,
        })
      ) {
        const existing = sessionRef.current as StoredSession;
        setStatus("authenticated");
        return existing;
      }
      // The response was declared lost (Dec 10 2026 lost-response fix):
      // do NOT re-read the dead promise — supersede it with a fresh
      // request (new message, new nonce). The old wallet request is
      // abandoned, same as Cancel.
      if (signInLostRef.current) {
        pendingWalletSignRef.current = null;
        clearPendingSignAttempt();
        lostRecheckCountRef.current = 0;
        setSignInLostBoth(false);
        setDeepLinkFailed(false);
      }
      // A wallet sign is still waiting on a late approval (Dec 7 2026
      // race fix): re-read the pending result instead of minting a new
      // request — a second request would put a second approval in
      // HashPack for one tap.
      if (pendingWalletSignRef.current && signInWaitingRef.current) {
        return checkSignInAgain();
      }
      if (signingRef.current) throw new Error("A sign-in request is already in progress.");
      signingRef.current = true;
      // A fresh sign supersedes any attempt resumed from storage after
      // a reload (Dec 10 2026 lost-response fix).
      setResumedPendingSign(null);
      // A failed or cancelled re-sign must not destroy the session the
      // user already had — the catch below restores it (Dec 6 2026 loop
      // fix: every failed sign wiped the session and re-armed the popup).
      const priorSession = sessionRef.current;
      setError(null);
      setStatus("signing");
      setSignInStartedAt(Date.now());
      // Cancel race (Dec 6 2026 simplification: no stuck "checking"
      // state): every long wait below races against this promise, and
      // cancelSignIn() rejects it — the user can always back out of a
      // hanging prompt. The .catch() keeps a late cancel from surfacing
      // as an unhandled rejection after the sign-in already settled.
      let cancelSignInStep: (() => void) | null = null;
      const signInCancelled = new Promise<never>((_, reject) => {
        cancelSignInStep = () => reject(new Error("Sign-in cancelled."));
      });
      signInCancelled.catch(() => {});
      signInCancelRef.current = () => cancelSignInStep?.();
      // Tracks whether this attempt ended in the waiting state, so the
      // finally below keeps the progress clock running (Dec 7 2026).
      let stillWaiting = false;
      try {
        let activeAdapter = adapterId;
        let activeAccount = account;
        if ((!activeAdapter || !activeAccount) && targetAdapter) {
          // connect() throws with the specific failure reason on error,
          // so the catch block below will show the actual message.
          activeAccount = await Promise.race([wallet.connect(targetAdapter), signInCancelled]);
          activeAdapter = targetAdapter;
        }
        if (!activeAdapter || !activeAccount) {
          throw new Error("Connect a wallet first.");
        }
        const info = ADAPTER_SIGNERS[activeAdapter];
        if (!info?.canSign) {
          throw new Error(
            `${info?.name ?? "This wallet"} is connect-only: it cannot sign messages, so it can't sign you in.`,
          );
        }

        let credential: { message: string; signature: string };
        if (isHederaAccountId(activeAccount)) {
          // Hedera login = free message signature (Dec 6 2026
          // simplification). No transaction, no fee — the wallet signs
          // the login message and the server verifies it against the
          // mirror-node key.
          credential = await signHederaLoginMessage(activeAccount, activeAdapter, signInCancelled);
        } else {
          const now = new Date();
          const message = buildSignInMessage({
            address: activeAccount,
            // Bind the signature to this deployment (EIP-4361 "uri"): a
            // phishing site asking the user to sign the same text gets a
            // credential the real server rejects.
            uri: window.location.origin,
            chainId: chain.chainId,
            nonce: generateNonce(),
            issuedAt: now.toISOString(),
            expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
          });
          const signature = await Promise.race([
            signEvmMessage(message, activeAccount),
            signInCancelled,
          ]);
          // Client-side check before we trust the session locally.
          if (!verifyEvmSignature(message, signature, activeAccount)) {
            throw new Error(
              "Signature verification failed — the wallet may have signed with a different account.",
            );
          }
          credential = { message, signature };
        }

        const completed = await exchangeWalletCredential(credential, activeAdapter, activeAccount);
        // Signed in: nothing left to re-check or resume.
        clearPendingSignAttempt();
        lostRecheckCountRef.current = 0;
        setSignInLostBoth(false);
        setDeepLinkFailed(false);
        return completed;
      } catch (e) {
        // Still waiting (Dec 7 2026 race fix): the first wait ran out
        // but the wallet request is still alive — a late approval
        // completes the sign-in via Check again / foreground return.
        // Keep status "signing" and the started-at clock so the panel
        // keeps showing the progress UI; touch nothing else, and do
        // NOT report this as a failure — it isn't one.
        if (e instanceof WalletSignStillWaitingError) {
          stillWaiting = true;
          setSignInWaitingBoth(true);
          setError(e.message);
          throw e;
        }
        const msg = e instanceof Error ? e.message : "Sign-in failed.";
        // A deliberate cancel — the pairing modal was dismissed, or the
        // user hit Cancel on a hanging prompt. Back to the pre-sign-in
        // state quietly: no error banner, no failure telemetry.
        if (isPairingCancelled(e) || msg === "Sign-in cancelled.") {
          setError(null);
          if (priorSession && priorSession.chainId === chain.chainId) {
            setSessionBoth(priorSession);
            setStatus("authenticated");
          } else {
            setSessionBoth(null);
            writeStored(null);
            setStatus(account ? "connected" : "anonymous");
          }
          throw e instanceof Error ? e : new PairingCancelledError();
        }
        // Report the reason (not just a failed attempt) so the founder
        // dashboard can show WHY sign-ins fail; fail-silent by design.
        // The wallet is connected at this point (it just signed the login
        // message) — a failure here is verification/network, not pairing.
        reportError(e, "sign-in", { action: "sign-in", walletState: "connected" });
        recordConversionEvent("signin_failed");
        // User rejection shouldn't look like an app error.
        const rejected = /user (rejected|denied)|rejected the request/i.test(msg);
        // Stale WalletConnect session: the wallet never responded. Auto-
        // disconnect so the next attempt starts with a clean pairing instead
        // of reusing the broken one — the user shouldn't have to manually
        // nuke both apps.
        const staleSession = isStaleConnectionError(msg);
        if (staleSession) {
          try {
            await wallet.disconnect();
          } catch {
            // Best effort — the error message below is what matters.
          }
        }
        setError(rejected ? "Signature request was dismissed in the wallet." : friendlyWalletError(msg));
        if (priorSession && priorSession.chainId === chain.chainId) {
          // A failed re-sign must not destroy the session the user
          // already had — keep it, so the next navigation doesn't
          // re-prompt (Dec 6 2026 loop fix).
          setSessionBoth(priorSession);
          setStatus("authenticated");
        } else {
          setSessionBoth(null);
          writeStored(null);
          setStatus(account && !staleSession ? "connected" : "anonymous");
        }
        throw e instanceof Error ? e : new Error(msg);
      } finally {
        signingRef.current = false;
        signInCancelRef.current = null;
        // Still waiting: keep the clock running so the progress UI (and
        // its Check again button) stays on screen.
        if (!stillWaiting) setSignInStartedAt(null);
      }
    },
    [adapterId, account, chain.chainId, signEvmMessage, signHederaLoginMessage, wallet, checkSignInAgain, exchangeWalletCredential, setSignInLostBoth],
  );

  /**
   * One-tap fresh sign request after the response was declared lost (or
   * an attempt was resumed from storage) — Dec 10 2026 lost-response
   * fix. Supersedes the old attempt with a new message and nonce; the
   * old wallet request is abandoned, same as Cancel.
   *
   * The cancelled attempt's finally runs in a microtask and clears the
   * signing guard — the one-macrotask pause lets it land before the
   * fresh signIn() claims the slot, so the old finally can never
   * clobber the new attempt's guard.
   */
  const requestFreshSignIn = useCallback(async (): Promise<StoredSession> => {
    cancelSignIn();
    await new Promise((resolve) => setTimeout(resolve, 0));
    clearPendingSignAttempt();
    lostRecheckCountRef.current = 0;
    setSignInLostBoth(false);
    setDeepLinkFailed(false);
    setResumedPendingSign(null);
    reportSignInOutcome("fresh-request", {});
    return await signIn();
  }, [cancelSignIn, signIn, setSignInLostBoth]);

  /**
   * Sign in with a per-page sign-in code — no wallet, no gas. The code is
   * exchanged once at /api/auth/code/login for an HMAC session token that
   * carries authMethod:"code" + the page username. The token lives under
   * its own localStorage key (vs-code-session-v1) and is independent of
   * the wallet session: signing out of one never signs out of the other.
   * A seed-phrase-shaped input (12/24 words) is rejected client-side
   * with an explicit error — it is never sent to the server.
   */
  const signInWithCode = useCallback(
    async (usernameInput: string, codeInput: string): Promise<StoredSession> => {
      const username = validateHandle(usernameInput);
      const code = normalizeSigninCode(codeInput);
      setError(null);
      let res: Response;
      try {
        res = await fetch("/api/auth/code/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username, code }),
        });
      } catch {
        throw new Error("Sign-in could not be reached — check your connection and try again.");
      }
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        token?: string;
        session?: { address?: string; username?: string; expiresAtMs?: number };
      } | null;
      if (!res.ok || !json?.ok || typeof json.token !== "string") {
        const msg = json?.error ?? "Sign-in with code failed.";
        setError(msg);
        throw new Error(msg);
      }
      const created = createSession({
        token: json.token,
        address: (json.session?.address ?? "").toLowerCase(),
        chainId: chain.chainId,
        adapterId: "code",
        expiresAtMs: json.session?.expiresAtMs ?? 0,
        username,
        authMethod: "code",
      });
      setCodeSessionBoth(created);
      writeStoredCode(created);
      setStatus("authenticated");
      return created;
    },
    [chain.chainId, setCodeSessionBoth],
  );

  /**
   * Sign out of the code session only: POST /api/auth/code/logout bumps
   * the page's code-session generation so the token dies everywhere, then
   * clears local code state. The wallet session is untouched. On network
   * failure the code session is kept (same pattern as wallet signOut) and
   * the failure surfaces via `error`.
   */
  const signOutCode = useCallback(async () => {
    const t = codeSessionRef.current?.token;
    if (!t) {
      setCodeSessionBoth(null);
      writeStoredCode(null);
      setError(null);
      if (!sessionRef.current) setStatus("anonymous");
      return;
    }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      let res: Response;
      try {
        res = await fetch("/api/auth/code/logout", {
          method: "POST",
          headers: { [SESSION_HEADER]: t },
          signal: ctrl.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok && res.status !== 401) {
        throw new Error(`sign-out failed (HTTP ${res.status})`);
      }
      setCodeSessionBoth(null);
      writeStoredCode(null);
      setError(null);
      if (!sessionRef.current) setStatus("anonymous");
    } catch {
      setError(
        "Couldn't sign out of the code session — it's still active. Check your connection and try again.",
      );
    }
  }, [setCodeSessionBoth]);

  /**
   * Create an account with a handle — no wallet, no gas, no fee, ever.
   * The server mints the code + 8 recovery codes and returns them ONCE
   * in the signup response. The caller shows them on the display-once
   * screen and never stores or logs them; only the session token is
   * persisted (under the code key). 409 = handle taken (the server's
   * message tells the user to claim it with their wallet when a page
   * already exists under that name).
   */
  const signUpWithCode = useCallback(
    async (usernameInput: string): Promise<SignupResult> => {
      const username = validateHandle(usernameInput);
      setError(null);
      let res: Response;
      try {
        res = await fetch("/api/auth/code/signup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username }),
        });
      } catch {
        throw new Error("Sign-up could not be reached — check your connection and try again.");
      }
      const json = await readJson(res);
      if (!res.ok || !json?.ok || typeof json.token !== "string" || typeof json.code !== "string") {
        const msg = typeof json?.error === "string" ? json.error : "Could not create that account.";
        setError(msg);
        throw new Error(msg);
      }
      const sess = json.session as { address?: string; username?: string; expiresAtMs?: number } | undefined;
      const created = createSession({
        token: json.token,
        address: (sess?.address ?? "").toLowerCase(),
        chainId: chain.chainId,
        adapterId: "code",
        expiresAtMs: sess?.expiresAtMs ?? 0,
        username,
        authMethod: "code",
      });
      setCodeSessionBoth(created);
      writeStoredCode(created);
      setStatus("authenticated");
      return {
        code: json.code,
        recoveryCodes: Array.isArray(json.recoveryCodes) ? (json.recoveryCodes as string[]) : [],
        session: created,
      };
    },
    [chain.chainId, setCodeSessionBoth],
  );

  /**
   * Use a recovery code to get a fresh sign-in code + fresh recovery
   * set. The server returns NO token — the user signs in with the new
   * code. Using a recovery code kills the old code everywhere, so a
   * local code session for that handle is cleared too (it is dead
   * server-side). The caller shows the new secrets once, never stores
   * or logs them.
   */
  const recoverWithCode = useCallback(
    async (usernameInput: string, recoveryCodeInput: string): Promise<RecoverResult> => {
      const username = validateHandle(usernameInput);
      const recoveryCode = normalizeSigninCode(recoveryCodeInput);
      setError(null);
      let res: Response;
      try {
        res = await fetch("/api/auth/code/recover", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username, recoveryCode }),
        });
      } catch {
        throw new Error("Recovery could not be reached — check your connection and try again.");
      }
      const json = await readJson(res);
      if (!res.ok || !json?.ok || typeof json.code !== "string") {
        const msg = typeof json?.error === "string" ? json.error : "That recovery code didn't work.";
        setError(msg);
        throw new Error(msg);
      }
      if (codeSessionRef.current?.username === username) {
        setCodeSessionBoth(null);
        writeStoredCode(null);
        if (!sessionRef.current && !passkeySessionRef.current) setStatus("anonymous");
      }
      return {
        code: json.code,
        recoveryCodes: Array.isArray(json.recoveryCodes) ? (json.recoveryCodes as string[]) : [],
      };
    },
    [setCodeSessionBoth],
  );

  /**
   * Sign in with a passkey — face/fingerprint, nothing to type, no
   * wallet, no gas. Options from the server → the device signs the
   * challenge (WebAuthn, origin-bound to voicescape.app) → verify.
   * The token lives under its own localStorage key
   * (vs-passkey-session-v1). A cancelled prompt surfaces as a plain
   * "try again" message, never a crash.
   */
  const signInWithPasskey = useCallback(
    async (usernameInput: string): Promise<StoredSession> => {
      const username = validateHandle(usernameInput);
      setError(null);
      let optionsRes: Response;
      try {
        optionsRes = await fetch("/api/auth/passkeys/authenticate/options", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username }),
        });
      } catch {
        throw new Error("Passkey sign-in could not be reached — check your connection and try again.");
      }
      const optionsJson = await readJson(optionsRes);
      if (!optionsRes.ok || !optionsJson?.ok || !optionsJson.options) {
        const msg =
          typeof optionsJson?.error === "string"
            ? optionsJson.error
            : "No passkey is set up for that name — sign in with your code and add one first.";
        setError(msg);
        throw new Error(msg);
      }
      let assertion: unknown;
      try {
        assertion = await startAuthentication({
          optionsJSON: optionsJson.options as Parameters<typeof startAuthentication>[0]["optionsJSON"],
        });
      } catch (e) {
        const name = e instanceof Error ? e.name : "";
        const msg =
          name === "NotAllowedError"
            ? "No passkey was used — try again, or sign in with your code instead."
            : "Passkey sign-in didn't complete — try again, or sign in with your code instead.";
        setError(msg);
        throw new Error(msg);
      }
      let verifyRes: Response;
      try {
        verifyRes = await fetch("/api/auth/passkeys/authenticate/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username, assertionResponse: assertion }),
        });
      } catch {
        throw new Error("Passkey sign-in could not be reached — check your connection and try again.");
      }
      const json = await readJson(verifyRes);
      if (!verifyRes.ok || !json?.ok || typeof json.token !== "string") {
        const msg = typeof json?.error === "string" ? json.error : "Passkey sign-in failed.";
        setError(msg);
        throw new Error(msg);
      }
      const sess = json.session as { address?: string; username?: string; expiresAtMs?: number } | undefined;
      const created = createSession({
        token: json.token,
        address: (sess?.address ?? "").toLowerCase(),
        chainId: chain.chainId,
        adapterId: "passkey",
        expiresAtMs: sess?.expiresAtMs ?? 0,
        username,
        authMethod: "passkey",
      });
      setPasskeySessionBoth(created);
      writeStoredPasskey(created);
      setStatus("authenticated");
      return created;
    },
    [chain.chainId, setPasskeySessionBoth],
  );

  /**
   * The token that may manage passkeys: a code session first, else the
   * wallet session. A passkey-only session cannot enroll, list, or
   * remove passkeys — the server requires a different credential as
   * the proof, so this throws a plain-words error instead of letting
   * the call 403.
   */
  const passkeyManagerToken = useCallback((): string => {
    const t = codeSessionRef.current?.token ?? sessionRef.current?.token;
    if (!t) {
      throw new Error(
        "You're signed in with a passkey only — sign in with your sign-in code or your wallet first to manage passkeys.",
      );
    }
    return t;
  }, []);

  /**
   * Add a passkey to this device: register options → the device creates
   * the key pair (private key never leaves the authenticator) → verify.
   * The server stores only the public key.
   */
  const enrollPasskey = useCallback(
    async (
      label?: string,
      username?: string,
    ): Promise<{ credentialId: string; label: string | null; passkeyCount: number }> => {
      const token = passkeyManagerToken();
      // Wallet sessions carry no username in the token — the server
      // resolves the handle from this body field and proves ownership
      // on-chain (or bootstraps the account record for a page owner who
      // never issued a code). Code/passkey sessions carry the handle in
      // the token and ignore the field.
      const handle =
        username?.trim().toLowerCase() ||
        codeSessionRef.current?.username ||
        passkeySessionRef.current?.username ||
        sessionRef.current?.username ||
        "";
      if (!handle) {
        throw new Error("Sign in first — there's no handle to attach this passkey to.");
      }
      setError(null);
      let optionsRes: Response;
      try {
        optionsRes = await fetch("/api/auth/passkeys/register/options", {
          method: "POST",
          headers: { "content-type": "application/json", [SESSION_HEADER]: token },
          body: JSON.stringify({ username: handle }),
        });
      } catch {
        throw new Error("Could not reach the server — check your connection and try again.");
      }
      const optionsJson = await readJson(optionsRes);
      if (!optionsRes.ok || !optionsJson?.ok || !optionsJson.options) {
        const msg = typeof optionsJson?.error === "string" ? optionsJson.error : "Could not start passkey setup.";
        setError(msg);
        throw new Error(msg);
      }
      let attestation: unknown;
      try {
        attestation = await startRegistration({
          optionsJSON: optionsJson.options as Parameters<typeof startRegistration>[0]["optionsJSON"],
        });
      } catch (e) {
        const name = e instanceof Error ? e.name : "";
        const msg =
          name === "NotAllowedError"
            ? "No passkey was created — try again when you're ready."
            : "Passkey setup didn't complete — try again.";
        setError(msg);
        throw new Error(msg);
      }
      let verifyRes: Response;
      try {
        verifyRes = await fetch("/api/auth/passkeys/register/verify", {
          method: "POST",
          headers: { "content-type": "application/json", [SESSION_HEADER]: token },
          // `response` is the field the server reads; `attestationResponse`
          // is the legacy alias it also accepts — send both so enrollment
          // works against either field name (the old client sent only the
          // alias while the server read only `response`, so enrollment
          // always 400'd — dual-path, Dec 9 2026).
          body: JSON.stringify({
            username: handle,
            response: attestation,
            attestationResponse: attestation,
            ...(label ? { label } : {}),
          }),
        });
      } catch {
        throw new Error("Could not reach the server — check your connection and try again.");
      }
      const json = await readJson(verifyRes);
      if (!verifyRes.ok || !json?.ok || typeof json.credentialId !== "string") {
        const msg = typeof json?.error === "string" ? json.error : "Could not save that passkey.";
        setError(msg);
        throw new Error(msg);
      }
      return {
        credentialId: json.credentialId,
        label: typeof json.label === "string" ? json.label : null,
        passkeyCount: typeof json.passkeyCount === "number" ? json.passkeyCount : 0,
      };
    },
    [passkeyManagerToken],
  );

  /** List this account's passkeys (code or wallet session only).
   * The server returns the list under `passkeys` (the contract doc
   * said `credentials` — accept either so a rename on either side
   * doesn't break the list). */
  const listPasskeys = useCallback(async (): Promise<PasskeyCredential[]> => {
    const token = passkeyManagerToken();
    const username =
      codeSessionRef.current?.username ?? passkeySessionRef.current?.username ?? sessionRef.current?.username ?? "";
    let res: Response;
    try {
      res = await fetch(`/api/auth/passkeys/list?username=${encodeURIComponent(username)}`, {
        headers: { [SESSION_HEADER]: token },
      });
    } catch {
      throw new Error("Could not load your passkeys — check your connection and try again.");
    }
    const json = await readJson(res);
    const list = (json as { passkeys?: unknown; credentials?: unknown } | null)?.passkeys ??
      (json as { credentials?: unknown } | null)?.credentials;
    if (!res.ok || !json?.ok || !Array.isArray(list)) {
      throw new Error(typeof json?.error === "string" ? json.error : "Could not load your passkeys.");
    }
    return (list as PasskeyCredential[]).map((c) => ({
      credentialId: String(c.credentialId ?? ""),
      label: typeof c.label === "string" ? c.label : null,
      createdAt: typeof c.createdAt === "number" ? c.createdAt : null,
      lastUsedAt: typeof c.lastUsedAt === "number" ? c.lastUsedAt : null,
      transports: Array.isArray(c.transports) ? (c.transports as string[]) : undefined,
      deviceType: typeof c.deviceType === "string" ? c.deviceType : undefined,
    }));
  }, [passkeyManagerToken]);

  /**
   * Remove a passkey (code or wallet session only — see passkeyManagerToken).
   * The server returns no count, so the fresh count is read back with a
   * list call; -1 when that read fails (the removal itself succeeded).
   */
  const removePasskey = useCallback(
    async (credentialId: string): Promise<number> => {
      const token = passkeyManagerToken();
      setError(null);
      let res: Response;
      try {
        res = await fetch("/api/auth/passkeys/remove", {
          method: "POST",
          headers: { "content-type": "application/json", [SESSION_HEADER]: token },
          body: JSON.stringify({ credentialId }),
        });
      } catch {
        throw new Error("Could not reach the server — check your connection and try again.");
      }
      const json = await readJson(res);
      if (!res.ok || !json?.ok) {
        const msg =
          res.status === 403
            ? "You're signed in with a passkey only — sign in with your sign-in code or your wallet first to remove a passkey."
            : typeof json?.error === "string"
              ? json.error
              : "Could not remove that passkey.";
        setError(msg);
        throw new Error(msg);
      }
      try {
        const remaining = await listPasskeys();
        return remaining.length;
      } catch {
        return -1;
      }
    },
    [passkeyManagerToken, listPasskeys],
  );

  /**
   * Sign out of the passkey session only: POST /api/auth/passkeys/logout
   * kills the token server-side, then clears local passkey state. The
   * code and wallet sessions are untouched. On network failure the
   * passkey session is kept (same pattern as signOutCode) and the
   * failure surfaces via `error`.
   */
  const signOutPasskey = useCallback(async () => {
    const t = passkeySessionRef.current?.token;
    if (!t) {
      setPasskeySessionBoth(null);
      writeStoredPasskey(null);
      setError(null);
      if (!sessionRef.current && !codeSessionRef.current) setStatus("anonymous");
      return;
    }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      let res: Response;
      try {
        res = await fetch("/api/auth/passkeys/logout", {
          method: "POST",
          headers: { [SESSION_HEADER]: t },
          signal: ctrl.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok && res.status !== 401) {
        throw new Error(`sign-out failed (HTTP ${res.status})`);
      }
      setPasskeySessionBoth(null);
      writeStoredPasskey(null);
      setError(null);
      if (!sessionRef.current && !codeSessionRef.current) setStatus("anonymous");
    } catch {
      setError(
        "Couldn't sign out of the passkey session — it's still active. Check your connection and try again.",
      );
    }
  }, [setPasskeySessionBoth]);

  /**
   * Sign out everywhere: one call bumps the account's session
   * generation, so every token dies on all devices. The sign-in code
   * itself stays valid. Local code + passkey sessions are cleared; the
   * wallet session is the wallet's own credential and is left alone.
   */
  const signOutEverywhere = useCallback(async () => {
    const s = sessionRef.current ?? passkeySessionRef.current ?? codeSessionRef.current;
    const username =
      codeSessionRef.current?.username ?? passkeySessionRef.current?.username ?? sessionRef.current?.username;
    if (!s || !username) {
      throw new Error("Sign in first — there's no account session to sign out everywhere.");
    }
    setError(null);
    let res: Response;
    try {
      res = await fetch("/api/auth/code/signout-everywhere", {
        method: "POST",
        headers: { "content-type": "application/json", [SESSION_HEADER]: s.token },
        body: JSON.stringify({ username }),
      });
    } catch {
      throw new Error("Could not reach the server — check your connection and try again.");
    }
    const json = await readJson(res);
    if (!res.ok || !json?.ok) {
      const msg = typeof json?.error === "string" ? json.error : "Could not sign out everywhere.";
      setError(msg);
      throw new Error(msg);
    }
    setCodeSessionBoth(null);
    writeStoredCode(null);
    setPasskeySessionBoth(null);
    writeStoredPasskey(null);
    setStatus(sessionRef.current ? "authenticated" : "anonymous");
  }, [setCodeSessionBoth, setPasskeySessionBoth]);

  /**
   * Link the connected wallet to the code/passkey account, for revenue
   * and contracts. When no wallet session exists yet, the normal wallet
   * sign-in runs first (free message signature, no gas). The server
   * binds the wallet as the account's recovery root and revenue wallet.
   * The code session never gains money scope — each money action still
   * asks the wallet to sign itself.
   */
  const attachWallet = useCallback(async (): Promise<{ username: string; ownerAddress: string; kind: string; signInAgain: boolean }> => {
    const accountToken = codeSessionRef.current?.token ?? passkeySessionRef.current?.token;
    if (!accountToken) {
      throw new Error("Sign in with your code or passkey first — attaching a wallet links it to that account.");
    }
    let walletToken = sessionRef.current?.token;
    if (!walletToken) {
      try {
        const walletSession = await signIn();
        walletToken = walletSession.token;
      } catch (e) {
        // No wallet connected yet is the common case from a code
        // session — say where to connect instead of a bare error.
        if (e instanceof Error && e.message === "Connect a wallet first.") {
          throw new Error("Connect your wallet first — then tap “Link a wallet” again.");
        }
        throw e;
      }
    }
    setError(null);
    let res: Response;
    try {
      res = await fetch("/api/auth/code/attach-wallet", {
        method: "POST",
        headers: { "content-type": "application/json", [SESSION_HEADER]: accountToken },
        body: JSON.stringify({ walletToken }),
      });
    } catch {
      throw new Error("Could not reach the server — check your connection and try again.");
    }
    const json = await readJson(res);
    if (!res.ok || !json?.ok || typeof json.username !== "string") {
      const msg = typeof json?.error === "string" ? json.error : "Could not link that wallet.";
      setError(msg);
      throw new Error(msg);
    }
    const signInAgain = json.signInAgain === true;
    if (signInAgain) {
      // Tokens minted before the bind stop verifying (the identity
      // address changed) — clear the local account session so the UI
      // stops presenting a dead token. The wallet session stays.
      if (accountToken === passkeySessionRef.current?.token) {
        setPasskeySessionBoth(null);
        writeStoredPasskey(null);
      } else {
        setCodeSessionBoth(null);
        writeStoredCode(null);
      }
      setStatus(sessionRef.current ? "authenticated" : "anonymous");
    }
    return {
      username: json.username,
      ownerAddress: typeof json.ownerAddress === "string" ? json.ownerAddress : "",
      kind: typeof json.kind === "string" ? json.kind : "handle",
      signInAgain,
    };
  }, [signIn, setCodeSessionBoth, setPasskeySessionBoth]);

  /**
   * Clear the session and disconnect the wallet — only after the server
   * confirms the kill. POST /api/auth/logout bumps the wallet's session
   * generation so the token dies everywhere, not just on this device.
   * The local state is NOT cleared until that call succeeds (10s
   * timeout): if it fails (offline/flaky) the session is kept and the
   * failure is surfaced via `error`, so the user can retry instead of
   * believing they signed out while the token is still valid elsewhere.
   * A 401 also clears locally: the server is telling us the token is
   * already dead (revoked/expired), so there is nothing left to kill.
   *
   * Signing out of one credential never signs out of the other:
   * signOut() signs out the wallet session when one exists, else the
   * code session (use signOutCode() to drop the code session while
   * keeping the wallet session).
   */
  const signOut = useCallback(async () => {
    if (!session?.token) {
      if (passkeySessionRef.current) {
        await signOutPasskey();
        return;
      }
      if (codeSessionRef.current) {
        await signOutCode();
        return;
      }
      // No session of either kind — just clear local state.
      setSessionBoth(null);
      writeStored(null);
      setError(null);
      void wallet.disconnect();
      setStatus("anonymous");
      return;
    }
    const t = session.token;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      let res: Response;
      try {
        res = await fetch("/api/auth/logout", {
          method: "POST",
          headers: { [SESSION_HEADER]: t },
          signal: ctrl.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok && res.status !== 401) {
        throw new Error(`sign-out failed (HTTP ${res.status})`);
      }
      // Server confirmed the generation bump (or the token was already
      // dead) — now clear local state and disconnect.
      setSessionBoth(null);
      writeStored(null);
      setError(null);
      void wallet.disconnect();
      // A code or passkey session still authenticates on its own — stay signed in.
      setStatus(codeSessionRef.current || passkeySessionRef.current ? "authenticated" : "anonymous");
    } catch {
      // Keep the session: the token is still valid server-side. Surface
      // the failure so the user can retry from the same sign-out button.
      setError(
        "Couldn't sign out — your session is still active. Check your connection and try signing out again.",
      );
    }
  }, [wallet, session, signOutCode, signOutPasskey]);

  /**
   * The effective session: the wallet session when present, else the
   * passkey session, else the code session. Wallet wins, then passkey,
   * then code — the wallet is the ownership credential, the passkey is
   * the phishing-resistant daily credential, the code is the bootstrap.
   */
  const effectiveSession = session ?? passkeySession ?? codeSession;

  const authHeader = useCallback((): Record<string, string> => {
    // Wallet token wins when several exist, then passkey, then code.
    if (!effectiveSession) return {};
    return { [SESSION_HEADER]: effectiveSession.token };
  }, [effectiveSession]);

  /* Keep the plain client helpers (postJson, pin*) in sync: they attach the
     session header automatically, including across dust-fee retries. */
  useEffect(() => {
    setAuthHeaderProvider(() => authHeader());
    return () => setAuthHeaderProvider(null);
  }, [authHeader]);

  const token = useCallback(() => {
    if (!effectiveSession) return null;
    return effectiveSession.token;
  }, [effectiveSession]);

  const requireSession = useCallback((): StoredSession => {
    if (!effectiveSession || status !== "authenticated") throw new SignInRequired();
    return effectiveSession;
  }, [effectiveSession, status]);

  const value = useMemo<SessionContextValue>(
    () => ({
      status,
      session: status === "authenticated" ? effectiveSession : null,
      isAuthenticated: status === "authenticated" && !!effectiveSession,
      codeSession,
      codeUsername: codeSession?.username ?? null,
      passkeySession,
      passkeyUsername: passkeySession?.username ?? null,
      signer,
      account,
      error,
      signIn,
      signInWithCode,
      signInWithPasskey,
      signUpWithCode,
      recoverWithCode,
      enrollPasskey,
      listPasskeys,
      removePasskey,
      signOutPasskey,
      signOutEverywhere,
      attachWallet,
      refreshSession,
      signOutCode,
      cancelSignIn,
      checkSignInAgain,
      signInWaiting,
      signInLost,
      requestFreshSignIn,
      deepLinkFailed,
      resumedPendingSign,
      dismissResumedPendingSign,
      openWalletApp,
      signInStartedAt,
      signOut,
      authHeader,
      token,
      requireSession,
    }),
    [status, effectiveSession, codeSession, passkeySession, signer, account, error, signIn, signInWithCode, signInWithPasskey, signUpWithCode, recoverWithCode, enrollPasskey, listPasskeys, removePasskey, signOutPasskey, signOutEverywhere, attachWallet, refreshSession, signOutCode, cancelSignIn, checkSignInAgain, signInWaiting, signInLost, requestFreshSignIn, deepLinkFailed, resumedPendingSign, dismissResumedPendingSign, openWalletApp, signInStartedAt, signOut, authHeader, token, requireSession],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside <SessionProvider>.");
  return ctx;
}

/**
 * Non-throwing session read for components that can render outside the
 * provider tree (e.g. the Buddy chat widget, which mounts outside
 * RootProviders, and anything it renders like the in-chat page preview).
 * Returns null when no SessionProvider is above — callers degrade to
 * logged-out behavior instead of crashing the render.
 */
export function useSessionOptional(): SessionContextValue | null {
  return useContext(SessionContext);
}

/* ------------------------------------------------------------------ */
/* Route/UI gating                                                     */
/* ------------------------------------------------------------------ */

/**
 * Gate children behind an active signed-in session. When the user is not
 * signed in, renders a sign-in card instead — with the wallet CTA, never a
 * dead end.
 */
export function RequireSession({
  children,
  title = "Sign in to continue",
  description = "Sign in with your wallet, your sign-in code, or a passkey to use this feature.",
}: {
  children: React.ReactNode;
  title?: string;
  description?: string;
}) {
  const { status, isAuthenticated } = useSession();

  if (status === "loading") {
    return (
      <div style={{ padding: "48px 24px", textAlign: "center", color: "var(--vs-muted)" }}>
        Restoring your session…
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div style={{ maxWidth: 480, margin: "48px auto", padding: "0 24px", textAlign: "center" }}>
        <div
          className="vs-glass"
          style={{ padding: 32, display: "flex", flexDirection: "column", gap: 12, alignItems: "center" }}
        >
          <div style={{ fontSize: 20, fontWeight: 700 }}>{title}</div>
          <p style={{ color: "var(--vs-muted)", fontSize: 14, margin: 0 }}>{description}</p>
          <div style={{ marginTop: 8 }}>
            <SignInButton />
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

/**
 * Elapsed-time + deep-link guidance while a wallet sign-in waits (Dec 9
 * 2026, Brandon's phone: the builder's "Waiting for approval…" button
 * showed no way forward). Mirrors components/WalletConnect's
 * SignInProgress — same words, same deep link, same "just a yes" copy —
 * kept here (not imported) because WalletConnect imports this module
 * and the reverse import would cycle.
 */
function SignInWaitGuidance({
  startedAt,
  waiting,
  onOpenWallet,
  onCheckAgain,
  onCancel,
}: {
  startedAt: number | null;
  waiting: boolean;
  onOpenWallet?: () => void;
  onCheckAgain?: () => void;
  onCancel: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const secs = startedAt ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0;
  return (
    <div
      style={{
        marginTop: 8,
        fontSize: 12,
        color: "var(--vs-muted)",
        textAlign: "center",
        maxWidth: 300,
      }}
    >
      Waiting for your approval in your wallet app… {secs}s
      {onOpenWallet ? (
        <button
          onClick={onOpenWallet}
          className="vs-btn vs-btn-ghost"
          style={{ padding: "4px 10px", fontSize: 12, marginLeft: 8 }}
        >
          Open wallet to approve
        </button>
      ) : null}
      <div style={{ marginTop: 2 }}>
        Open your wallet and tap Approve — it&apos;s just a yes, no payment, no fee.
      </div>
      {waiting && onCheckAgain ? (
        <button
          onClick={onCheckAgain}
          className="vs-btn vs-btn-primary"
          style={{ padding: "4px 10px", fontSize: 12, marginTop: 8 }}
        >
          Check again
        </button>
      ) : null}
      <button
        onClick={onCancel}
        className="vs-btn vs-btn-ghost"
        style={{ padding: "4px 10px", fontSize: 12, marginLeft: 8 }}
      >
        Cancel
      </button>
    </div>
  );
}

/**
 * Standalone sign-in button. Imported lazily-safe: it lives next to the
 * session context so gated pages don't need the wallet module's component.
 * (The header/nav `WalletConnect` in components/WalletConnect.tsx is the
 * same flow with full connection-state chrome.)
 */
export function SignInButton({ variant = "wallet" }: { variant?: "wallet" | "free" } = {}) {
  // Free variant (human onboarding, Dec 11 2026): the navbar door for
  // people without a wallet. Same forms, same session — only the label
  // and menu order change: code account first (username-first, the
  // Lucia/Auth.js signup pattern), wallet as the unlock below.
  const freeFirst = variant === "free";
  const {
    signIn,
    signInWithCode,
    signInWithPasskey,
    signUpWithCode,
    recoverWithCode,
    status,
    error,
    cancelSignIn,
    openWalletApp,
    signInStartedAt,
    signInWaiting,
    checkSignInAgain,
  } = useSession();
  const chain = getActiveChain();
  const [showOptions, setShowOptions] = useState(false);
  const options = WALLET_ADAPTERS.filter((a) => a.chains.includes(chain.key));
  const busy = status === "signing";
  // Sign-in-with-code form state (local: a code error must never
  // clobber the wallet sign-in error above).
  const [showCodeForm, setShowCodeForm] = useState(false);
  const [codeUsername, setCodeUsername] = useState("");
  const [codeValue, setCodeValue] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [codeBusy, setCodeBusy] = useState(false);
  // Sign-in-with-passkey form state.
  const [showPasskeyForm, setShowPasskeyForm] = useState(false);
  const [passkeyUsername, setPasskeyUsername] = useState("");
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  // Create-an-account form state.
  const [showSignupForm, setShowSignupForm] = useState(false);
  const [signupHandle, setSignupHandle] = useState("");
  const [signupError, setSignupError] = useState<string | null>(null);
  const [signupBusy, setSignupBusy] = useState(false);
  // Recovery-code form state.
  const [showRecoverForm, setShowRecoverForm] = useState(false);
  const [recoverUsername, setRecoverUsername] = useState("");
  const [recoverValue, setRecoverValue] = useState("");
  const [recoverError, setRecoverError] = useState<string | null>(null);
  const [recoverBusy, setRecoverBusy] = useState(false);
  // Display-once secrets from signup / recovery. Shown in a fixed
  // overlay (never in the dropdown) until the user confirms they saved
  // them. The secrets live here in React state only — never stored.
  const [displayOnce, setDisplayOnce] = useState<{
    code: string;
    recoveryCodes: string[];
    title: string;
    note?: string;
    action: "signup" | "recover";
    username: string;
  } | null>(null);

  // One form open at a time — opening one closes the others.
  function openForm(which: "code" | "passkey" | "signup" | "recover") {
    setShowCodeForm(which === "code");
    setShowPasskeyForm(which === "passkey");
    setShowSignupForm(which === "signup");
    setShowRecoverForm(which === "recover");
  }

  async function submitCode() {
    setCodeBusy(true);
    setCodeError(null);
    try {
      await signInWithCode(codeUsername, codeValue);
      setShowOptions(false);
      setShowCodeForm(false);
      setCodeValue("");
    } catch (e) {
      setCodeError(e instanceof Error ? e.message : "Sign-in failed.");
    } finally {
      setCodeBusy(false);
    }
  }

  async function submitPasskey() {
    setPasskeyBusy(true);
    setPasskeyError(null);
    try {
      await signInWithPasskey(passkeyUsername);
      setShowOptions(false);
      setShowPasskeyForm(false);
    } catch (e) {
      setPasskeyError(e instanceof Error ? e.message : "Sign-in failed.");
    } finally {
      setPasskeyBusy(false);
    }
  }

  async function submitSignup() {
    setSignupBusy(true);
    setSignupError(null);
    try {
      const r = await signUpWithCode(signupHandle);
      setDisplayOnce({
        code: r.code,
        recoveryCodes: r.recoveryCodes,
        title: "Your account is ready",
        action: "signup",
        username: signupHandle.trim().toLowerCase(),
      });
      setShowSignupForm(false);
    } catch (e) {
      setSignupError(e instanceof Error ? e.message : "Sign-up failed.");
    } finally {
      setSignupBusy(false);
    }
  }

  async function submitRecover() {
    setRecoverBusy(true);
    setRecoverError(null);
    try {
      const r = await recoverWithCode(recoverUsername, recoverValue);
      setDisplayOnce({
        code: r.code,
        recoveryCodes: r.recoveryCodes,
        title: "Your new sign-in code",
        note: "This replaces your old code — the old one stops working everywhere, immediately.",
        action: "recover",
        username: recoverUsername.trim().toLowerCase(),
      });
      setShowRecoverForm(false);
      setRecoverValue("");
    } catch (e) {
      setRecoverError(e instanceof Error ? e.message : "Recovery failed.");
    } finally {
      setRecoverBusy(false);
    }
  }

  return (
    <div style={{ position: "relative", display: "inline-block" }}>
      <button
        onClick={() => setShowOptions((s) => !s)}
        disabled={busy}
        className="vs-btn vs-btn-primary"
        style={{ padding: "10px 26px", fontSize: 15, minHeight: 44 }}
        aria-haspopup="menu"
        aria-expanded={showOptions}
      >
        {busy ? "Waiting for approval…" : freeFirst ? "Sign in free" : "Sign in with wallet"}
      </button>
      {busy && (
        <SignInWaitGuidance
          startedAt={signInStartedAt}
          waiting={signInWaiting}
          onOpenWallet={isMobileUserAgent() ? openWalletApp : undefined}
          onCheckAgain={
            signInWaiting
              ? () => {
                  void checkSignInAgain().catch(() => {
                    // Error surfaces via session.error.
                  });
                }
              : undefined
          }
          onCancel={() => cancelSignIn()}
        />
      )}
      {error && !busy && (
        <div
          role="alert"
          style={{
            marginTop: 8,
            padding: "8px 12px",
            borderRadius: 8,
            background: "rgba(255,80,80,0.12)",
            border: "1px solid rgba(255,80,80,0.4)",
            color: "#ff9a9a",
            fontSize: 13,
            maxWidth: 300,
          }}
        >
          {error}
        </div>
      )}
      {showOptions && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            transform: "translateX(-50%)",
            top: "115%",
            zIndex: 50,
            minWidth: 220,
            padding: 6,
            overflow: "hidden",
            background: "var(--vs-panel)",
            border: "1px solid var(--vs-border)",
            borderRadius: "var(--vs-radius)",
            boxShadow: "0 8px 32px rgba(0,0,0,0.5)",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {freeFirst && (
            <div style={{ padding: "8px 12px 4px", fontSize: 12.5, color: "var(--vs-muted)", lineHeight: 1.5 }}>
              Free account — pick a name, get a sign-in code. No wallet, no gas.
              Save the code like a password; it is shown once.
            </div>
          )}
          <div style={{ order: freeFirst ? 1 : 0 }}>
          {freeFirst && (
            <div style={{ padding: "8px 12px 2px", fontSize: 12.5, color: "var(--vs-muted)" }}>
              Or sign in with a wallet — it unlocks earning:
            </div>
          )}
          {options.map((o) => (
            <button
              key={o.id}
              onClick={() => {
                setShowOptions(false);
                void signIn(o.id).catch(() => {});
              }}
              style={{
                display: "block",
                width: "100%",
                padding: "10px 12px",
                textAlign: "left",
                cursor: "pointer",
                background: "none",
                border: "none",
                borderRadius: 8,
                color: "var(--vs-text)",
                fontFamily: "var(--vs-font)",
                fontSize: 14,
              }}
            >
              {o.name}
            </button>
          ))}
          <div
            style={{
              margin: "4px 6px",
              borderTop: "1px solid var(--vs-border)",
            }}
          />
          </div>
          <button
            onClick={() => openForm("code")}
            style={{
              display: "block",
              width: "100%",
              padding: "10px 12px",
              textAlign: "left",
              cursor: "pointer",
              background: "none",
              border: "none",
              borderRadius: 8,
              color: "var(--vs-text)",
              fontFamily: "var(--vs-font)",
              fontSize: 14,
            }}
          >
            Sign in with code
          </button>
          {showCodeForm && (
            <div
              style={{
                padding: "8px 12px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <input
                value={codeUsername}
                onChange={(e) => setCodeUsername(e.target.value)}
                placeholder="Your page name"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                style={{
                  padding: "9px 10px",
                  borderRadius: 8,
                  border: "1px solid var(--vs-border)",
                  background: "var(--vs-panel)",
                  color: "var(--vs-text)",
                  fontFamily: "var(--vs-font)",
                  fontSize: 14,
                }}
              />
              <input
                value={codeValue}
                onChange={(e) => setCodeValue(e.target.value)}
                placeholder="XXXX-XXXX-XXXX-XXXX"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                className="vs-mono"
                style={{
                  padding: "9px 10px",
                  borderRadius: 8,
                  border: "1px solid var(--vs-border)",
                  background: "var(--vs-panel)",
                  color: "var(--vs-text)",
                  fontSize: 14,
                  textTransform: "uppercase",
                }}
              />
              <p style={{ margin: 0, fontSize: 11, lineHeight: 1.5, color: "var(--vs-muted)" }}>
                Your sign-in code only signs you in to Voicescape. It is NOT your wallet key, NOT a
                seed phrase, NOT a private key. Only enter your code on voicescape.app —
                Voicescape will never ask for your sign-in code.
              </p>
              {codeError && (
                <div
                  role="alert"
                  style={{
                    padding: "8px 12px",
                    borderRadius: 8,
                    background: "rgba(255,80,80,0.12)",
                    border: "1px solid rgba(255,80,80,0.4)",
                    color: "#ff9a9a",
                    fontSize: 13,
                  }}
                >
                  {codeError}
                </div>
              )}
              <button
                onClick={() => void submitCode()}
                disabled={codeBusy}
                className="vs-btn vs-btn-primary"
                style={{ padding: "9px 12px", fontSize: 14 }}
              >
                {codeBusy ? "Signing in…" : "Sign in with code"}
              </button>
            </div>
          )}
          <button
            onClick={() => openForm("passkey")}
            style={{
              display: "block",
              width: "100%",
              padding: "10px 12px",
              textAlign: "left",
              cursor: "pointer",
              background: "none",
              border: "none",
              borderRadius: 8,
              color: "var(--vs-text)",
              fontFamily: "var(--vs-font)",
              fontSize: 14,
            }}
          >
            Sign in with passkey
          </button>
          {showPasskeyForm && (
            <div
              style={{
                padding: "8px 12px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <input
                value={passkeyUsername}
                onChange={(e) => setPasskeyUsername(e.target.value)}
                placeholder="Your page name"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                style={{
                  padding: "9px 10px",
                  borderRadius: 8,
                  border: "1px solid var(--vs-border)",
                  background: "var(--vs-panel)",
                  color: "var(--vs-text)",
                  fontFamily: "var(--vs-font)",
                  fontSize: 14,
                }}
              />
              <p style={{ margin: 0, fontSize: 11, lineHeight: 1.5, color: "var(--vs-muted)" }}>
                Your device will ask for your face or fingerprint — nothing to type, and it only
                works on voicescape.app.
              </p>
              {passkeyError && (
                <div
                  role="alert"
                  style={{
                    padding: "8px 12px",
                    borderRadius: 8,
                    background: "rgba(255,80,80,0.12)",
                    border: "1px solid rgba(255,80,80,0.4)",
                    color: "#ff9a9a",
                    fontSize: 13,
                  }}
                >
                  {passkeyError}
                </div>
              )}
              <button
                onClick={() => void submitPasskey()}
                disabled={passkeyBusy}
                className="vs-btn vs-btn-primary"
                style={{ padding: "9px 12px", fontSize: 14 }}
              >
                {passkeyBusy ? "Waiting for your device…" : "Sign in with passkey"}
              </button>
            </div>
          )}
          <button
            onClick={() => openForm("signup")}
            style={{
              display: "block",
              width: "100%",
              padding: "10px 12px",
              textAlign: "left",
              cursor: "pointer",
              background: "none",
              border: "none",
              borderRadius: 8,
              color: "var(--vs-text)",
              fontFamily: "var(--vs-font)",
              fontSize: 14,
            }}
          >
            Create an account
          </button>
          {showSignupForm && (
            <div
              style={{
                padding: "8px 12px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <input
                value={signupHandle}
                onChange={(e) => setSignupHandle(e.target.value)}
                placeholder="Pick a page name"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                style={{
                  padding: "9px 10px",
                  borderRadius: 8,
                  border: "1px solid var(--vs-border)",
                  background: "var(--vs-panel)",
                  color: "var(--vs-text)",
                  fontFamily: "var(--vs-font)",
                  fontSize: 14,
                }}
              />
              <p style={{ margin: 0, fontSize: 11, lineHeight: 1.5, color: "var(--vs-muted)" }}>
                No wallet needed, no email, no fee — ever. You&apos;ll get a sign-in code and
                recovery codes to save. There is no email to reset this: your code and your
                recovery codes are the account.
              </p>
              {signupError && (
                <div
                  role="alert"
                  style={{
                    padding: "8px 12px",
                    borderRadius: 8,
                    background: "rgba(255,80,80,0.12)",
                    border: "1px solid rgba(255,80,80,0.4)",
                    color: "#ff9a9a",
                    fontSize: 13,
                  }}
                >
                  {signupError}
                </div>
              )}
              <button
                onClick={() => void submitSignup()}
                disabled={signupBusy}
                className="vs-btn vs-btn-primary"
                style={{ padding: "9px 12px", fontSize: 14 }}
              >
                {signupBusy ? "Creating…" : "Create an account"}
              </button>
            </div>
          )}
          <button
            onClick={() => openForm("recover")}
            style={{
              display: "block",
              width: "100%",
              padding: "10px 12px",
              textAlign: "left",
              cursor: "pointer",
              background: "none",
              border: "none",
              borderRadius: 8,
              color: "var(--vs-text)",
              fontFamily: "var(--vs-font)",
              fontSize: 14,
            }}
          >
            Use a recovery code
          </button>
          {showRecoverForm && (
            <div
              style={{
                padding: "8px 12px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <input
                value={recoverUsername}
                onChange={(e) => setRecoverUsername(e.target.value)}
                placeholder="Your page name"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                style={{
                  padding: "9px 10px",
                  borderRadius: 8,
                  border: "1px solid var(--vs-border)",
                  background: "var(--vs-panel)",
                  color: "var(--vs-text)",
                  fontFamily: "var(--vs-font)",
                  fontSize: 14,
                }}
              />
              <input
                value={recoverValue}
                onChange={(e) => setRecoverValue(e.target.value)}
                placeholder="XXXX-XXXX-XXXX-XXXX"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                className="vs-mono"
                style={{
                  padding: "9px 10px",
                  borderRadius: 8,
                  border: "1px solid var(--vs-border)",
                  background: "var(--vs-panel)",
                  color: "var(--vs-text)",
                  fontSize: 14,
                  textTransform: "uppercase",
                }}
              />
              <p style={{ margin: 0, fontSize: 11, lineHeight: 1.5, color: "var(--vs-muted)" }}>
                One recovery code makes a new sign-in code and a fresh set of recovery codes —
                your old code stops working everywhere, immediately. Each recovery code works
                once.
              </p>
              {recoverError && (
                <div
                  role="alert"
                  style={{
                    padding: "8px 12px",
                    borderRadius: 8,
                    background: "rgba(255,80,80,0.12)",
                    border: "1px solid rgba(255,80,80,0.4)",
                    color: "#ff9a9a",
                    fontSize: 13,
                  }}
                >
                  {recoverError}
                </div>
              )}
              <button
                onClick={() => void submitRecover()}
                disabled={recoverBusy}
                className="vs-btn vs-btn-primary"
                style={{ padding: "9px 12px", fontSize: 14 }}
              >
                {recoverBusy ? "Recovering…" : "Get a new sign-in code"}
              </button>
            </div>
          )}
          <div className="vs-mono" style={{ padding: "8px 12px", fontSize: 11, color: "var(--vs-muted)" }}>
            {chain.label}
          </div>
        </div>
      )}
      {displayOnce && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100,
            overflowY: "auto",
            background: "rgba(0,0,0,0.75)",
            padding: "24px 16px",
            boxSizing: "border-box",
          }}
        >
          <div style={{ maxWidth: 480, margin: "0 auto" }}>
            <DisplayOnceCodes
              code={displayOnce.code}
              recoveryCodes={displayOnce.recoveryCodes}
              title={displayOnce.title}
              note={displayOnce.note}
              onDone={() => {
                const action = displayOnce.action;
                const username = displayOnce.username;
                setDisplayOnce(null);
                setShowOptions(false);
                if (action === "recover") {
                  // The new code signs the user in — open the code form
                  // with their name filled in so the next tap is the code.
                  setCodeUsername(username);
                  setShowOptions(true);
                  openForm("code");
                }
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
