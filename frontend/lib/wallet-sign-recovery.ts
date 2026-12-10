/**
 * Lost-response recovery for wallet sign-in (Dec 10 2026).
 *
 * The Dec 8 race fix covers a LATE approval — one that arrives after the
 * 120s first wait. It cannot recover a LOST response: the approval is
 * produced in HashPack but never delivered, because the WalletConnect
 * relay socket died while the Chrome tab was backgrounded on the
 * app-switch and nothing in the sign-in path re-wakes it. This module
 * holds the small, pure pieces of the fix so they are unit-testable
 * without rendering the provider:
 *
 * - the pending sign attempt, persisted to localStorage so a reload
 *   (Android discarding the backgrounded tab, chunk-error recovery)
 *   doesn't orphan it the way the in-memory ref alone did;
 * - the lost-response decision: N consecutive still-waiting re-checks
 *   with an unsettled promise means the response is lost, not pending;
 * - the outcome log, mirroring reportBootRestoreOutcome: console.info
 *   always, founder-dashboard report only for the notable outcomes
 *   (deep-link failed, response lost, fresh request) so "request never
 *   surfaced" can be told apart from "response lost".
 *
 * No PII: the persisted attempt carries the account id, the message,
 * and the nonce — the same values the wallet already signed and the
 * server already received — never a signature, token, or key.
 */
import { reportError } from "./report-error";

/** localStorage key for the pending sign attempt. */
export const PENDING_SIGN_STORAGE_KEY = "vs-pending-sign-v1";

/**
 * How long a persisted sign attempt counts as fresh. A wallet request
 * has no documented expiry in HashPack, but an attempt older than an
 * hour is not one the user is still staring at — resuming it would
 * re-offer a stale approval. After an hour the boot resume offers a
 * fresh request instead.
 */
export const PENDING_SIGN_FRESH_MS = 60 * 60 * 1000;

/**
 * Grace after a relay rewake before a still-unsettled response counts
 * toward "lost". The rewake drops the connector singleton; the
 * in-flight promise keeps its own client reference and can still settle
 * if its socket resumes — the grace is that window. After it, a promise
 * that is still unsettled over a confirmed-live socket has no channel
 * home.
 */
export const LOST_SIGN_GRACE_MS = 10_000;

/**
 * Consecutive still-waiting re-checks (foreground returns and manual
 * Check again taps share one counter) before the response is declared
 * lost. Three is enough to separate a slow wallet from a dead channel
 * without making the user hammer Check again.
 */
export const LOST_SIGN_RECHECK_LIMIT = 3;

/** Minimum time between relay rewakes on foreground return. */
export const REWAKE_MIN_INTERVAL_MS = 30_000;

/** Shown when the wallet response is declared lost. */
export const SIGN_LOST_COPY =
  "Your wallet may have approved already — that approval didn't reach us.";

/** Shown when the automatic deep link into the wallet app failed. */
export const DEEP_LINK_FAILED_COPY =
  "We couldn't open your wallet app — open HashPack and look for the approval.";

export type PendingSignAttempt = {
  accountId: string;
  adapterId: string;
  message: string;
  nonce: string;
  startedAt: number;
};

/** Minimal storage surface, so tests can pass a fake. */
export type SignStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): SignStorage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function writePendingSignAttempt(
  attempt: PendingSignAttempt,
  storage: SignStorage | null = defaultStorage(),
): void {
  try {
    storage?.setItem(PENDING_SIGN_STORAGE_KEY, JSON.stringify(attempt));
  } catch {
    /* storage unavailable — the attempt just won't survive a reload */
  }
}

/**
 * Read the persisted attempt, or null when none exists, it is corrupt,
 * or it is older than PENDING_SIGN_FRESH_MS. A stale or corrupt record
 * is removed so it can never be re-offered.
 */
export function readPendingSignAttempt(
  storage: SignStorage | null = defaultStorage(),
  nowMs: number = Date.now(),
): PendingSignAttempt | null {
  let raw: string | null = null;
  try {
    raw = storage?.getItem(PENDING_SIGN_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    const a = parsed as Partial<PendingSignAttempt>;
    if (
      typeof a.accountId !== "string" ||
      !a.accountId ||
      typeof a.adapterId !== "string" ||
      !a.adapterId ||
      typeof a.message !== "string" ||
      !a.message ||
      typeof a.nonce !== "string" ||
      !a.nonce ||
      typeof a.startedAt !== "number" ||
      !Number.isFinite(a.startedAt)
    ) {
      throw new Error("bad shape");
    }
    if (nowMs - a.startedAt > PENDING_SIGN_FRESH_MS) {
      clearPendingSignAttempt(storage);
      return null;
    }
    return a as PendingSignAttempt;
  } catch {
    clearPendingSignAttempt(storage);
    return null;
  }
}

export function clearPendingSignAttempt(storage: SignStorage | null = defaultStorage()): void {
  try {
    storage?.removeItem(PENDING_SIGN_STORAGE_KEY);
  } catch {
    /* storage unavailable — nothing to clear */
  }
}

/**
 * True once N consecutive still-waiting re-checks have found the same
 * unsettled promise. A lost response is a state, not a failure — the
 * caller offers a fresh request instead of re-awaiting the dead one.
 */
export function shouldDeclareSignLost(stillWaitingRechecks: number): boolean {
  return stillWaitingRechecks >= LOST_SIGN_RECHECK_LIMIT;
}

export type SignInOutcomeStep =
  | "request-sent"
  | "deep-link-fired"
  | "deep-link-failed"
  | "response-received"
  | "first-wait-timeout"
  | "rewake"
  | "recheck-still-waiting"
  | "response-lost"
  | "fresh-request"
  | "pending-resumed"
  | "pending-discarded";

/**
 * Steps worth a founder-dashboard row (the diagnosable failures).
 * Everything is console.info'd; only these three are reported, so the
 * dashboard stays quiet on healthy sign-ins.
 */
const NOTABLE_STEPS: ReadonlySet<SignInOutcomeStep> = new Set([
  "deep-link-failed",
  "response-lost",
  "fresh-request",
]);

/**
 * Log one step of the sign-in outcome sequence. Never throws — telemetry
 * can never break sign-in. No PII: details carry only state words and
 * counts, never an address, message, nonce, or token.
 */
export function reportSignInOutcome(
  step: SignInOutcomeStep,
  details: Record<string, string | number | boolean> = {},
): void {
  const suffix = Object.entries(details)
    .map(([k, v]) => `${k}:${String(v)}`)
    .join(" ");
  const msg = `sign-in ${step}${suffix ? ` ${suffix}` : ""}`;
  try {
    // eslint-disable-next-line no-console
    console.info(`[wallet] ${msg}`);
  } catch {
    /* logging must never throw */
  }
  if (!NOTABLE_STEPS.has(step)) return;
  try {
    reportError(new Error(msg), "wallet-sign-in", {
      action: `sign-in-${step}`,
      walletState: "connected",
    });
  } catch {
    /* reporting must never throw */
  }
}
