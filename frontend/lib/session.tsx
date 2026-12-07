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
import { friendlyWalletError, getHederaPairing, isMobileUserAgent, isPairingCancelled, isStaleConnectionError, openWalletForSignRequest, PairingCancelledError, useWallet, WALLET_ADAPTERS, type WalletAdapterId } from "./wallet";
import { getActiveChain } from "./chains";
import { setAuthHeaderProvider } from "./auth-client";
import { reportError } from "./report-error";
import { recordConversionEvent } from "./metrics";
// The Hedera login message is signed with the same primitive the
// gas-free signed page updates use — no cycle: signed-page-updates
// never imports this module.
import { bytesToHex, decodeSignatureMap, SIGN_MESSAGE_TIMEOUT_MS } from "./signed-page-updates";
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
  /** Sign out of the code session only (the wallet session is untouched). */
  signOutCode: () => Promise<void>;
  /**
   * Abort an in-flight signIn (the Hedera login polls the mirror for up to
   * 2 minutes). No-op when nothing is signing. Cancellation is quiet — it
   * returns to "connected", not an error state.
   */
  cancelSignIn: () => void;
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
  const cancelSignIn = useCallback(() => {
    signInCancelRef.current?.();
  }, []);
  /**
   * Manual deep link for a pending sign request (the "Open wallet to
   * approve" button while signing). Same helper the sign flow fires
   * automatically on mobile — this one is the on-demand fallback when
   * the automatic open didn't land or the user dismissed the wallet.
   * Never throws; a missing pairing just does nothing.
   */
  const openWalletApp = useCallback(() => {
    const pairing = getHederaPairing();
    if (!pairing) return;
    openWalletForSignRequest(pairing.hc, pairing.accountId);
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
    setStatus(walletOk || codeOk ? "authenticated" : account ? "connected" : "anonymous");
    restoredRef.current = true;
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
    if (stored && stored.chainId !== chain.chainId) {
      // Stale: wrong chain — same clear as the mount restore.
      writeStored(null);
      setSessionBoth(null);
      setStatus(codeOk ? "authenticated" : account ? "connected" : "anonymous");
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
    // wallet change — either credential alone authenticates.
    setStatus(
      stored || codeOk ? "authenticated" : account ? "connected" : "anonymous",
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
   * in-app browser (prompt never appears). The request races against
   * a 30s timeout, and `onCancel` rejects it immediately — it can
   * never stick on "Waiting for approval…" the way the old flow did. The
   * in-app browser can't load the app at all since the Dec 3 framing
   * headers, so the hang case is unreachable on the supported path
   * (Chrome + WalletConnect → HashPack app).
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
      const message = buildSignInMessage({
        address: accountId,
        // Bind the signature to this deployment (EIP-4361 "uri"): a
        // phishing site asking the user to sign the same text gets a
        // credential the real server rejects.
        uri: window.location.origin,
        chainId: chain.chainId,
        nonce: generateNonce(),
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
        if (isMobileUserAgent()) {
          openWalletForSignRequest(pairing.hc, accountId);
        }
        const result = (await Promise.race([
          signPromise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("No answer from your wallet yet — open the wallet app to check for a pending approval, then try again.")),
              SIGN_MESSAGE_TIMEOUT_MS,
            );
          }),
          onCancel,
        ])) as unknown as {
          result?: { signatureMap?: unknown };
          signatureMap?: unknown;
        } | null;
        // SignMessageResult is a JsonRpcResult: the map lives under
        // `.result.signatureMap`. Read the flat shape too — some
        // connectors return it unwrapped at runtime despite the type.
        const map = result?.result?.signatureMap ?? result?.signatureMap;
        if (typeof map !== "string" || !map) {
          throw new Error("Your wallet didn't send back its approval — try again.");
        }
        const signatureHex = bytesToHex(decodeSignatureMap(map));
        return { message, signature: `0x${signatureHex}` };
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
      if (signingRef.current) throw new Error("A sign-in request is already in progress.");
      signingRef.current = true;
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
          credential = await signHederaLoginMessage(activeAccount, signInCancelled);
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
      } catch (e) {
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
        setSignInStartedAt(null);
      }
    },
    [adapterId, account, chain.chainId, signEvmMessage, signHederaLoginMessage, wallet],
  );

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
      const username = usernameInput.trim().toLowerCase();
      if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
        throw new Error("Enter your page name (3–32 letters, numbers, _ or -).");
      }
      const words = codeInput.trim().split(/\s+/).filter(Boolean);
      if (words.length === 12 || words.length === 24) {
        throw new Error(
          "That looks like a wallet recovery phrase (12 or 24 words). Never enter your recovery phrase here — your sign-in code is 16 letters and numbers in 4 groups.",
        );
      }
      const code = codeInput.toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (code.length !== 16) {
        throw new Error("Enter your 16-character sign-in code (4 groups of 4).");
      }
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
      // A code session still authenticates on its own — stay signed in.
      setStatus(codeSessionRef.current ? "authenticated" : "anonymous");
    } catch {
      // Keep the session: the token is still valid server-side. Surface
      // the failure so the user can retry from the same sign-out button.
      setError(
        "Couldn't sign out — your session is still active. Check your connection and try signing out again.",
      );
    }
  }, [wallet, session, signOutCode]);

  /** The effective session: the wallet session when present, else the code session. */
  const effectiveSession = session ?? codeSession;

  const authHeader = useCallback((): Record<string, string> => {
    // Wallet token wins when both exist; the code token is the fallback.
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
      signer,
      account,
      error,
      signIn,
      signInWithCode,
      signOutCode,
      cancelSignIn,
      openWalletApp,
      signInStartedAt,
      signOut,
      authHeader,
      token,
      requireSession,
    }),
    [status, effectiveSession, codeSession, signer, account, error, signIn, signInWithCode, signOutCode, cancelSignIn, openWalletApp, signInStartedAt, signOut, authHeader, token, requireSession],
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
  description = "Sign in with your wallet, or with your page's sign-in code, to use this feature.",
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
 * Standalone sign-in button. Imported lazily-safe: it lives next to the
 * session context so gated pages don't need the wallet module's component.
 * (The header/nav `WalletConnect` in components/WalletConnect.tsx is the
 * same flow with full connection-state chrome.)
 */
export function SignInButton() {
  const { signIn, signInWithCode, status, error, cancelSignIn } = useSession();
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

  return (
    <div style={{ position: "relative", display: "inline-block" }}>
      <button
        onClick={() => setShowOptions((s) => !s)}
        disabled={busy}
        className="vs-btn vs-btn-primary"
        style={{ padding: "10px 26px", fontSize: 15 }}
      >
        {busy ? "Waiting for approval…" : "Sign in with wallet"}
      </button>
      {busy && (
        <button
          onClick={() => cancelSignIn()}
          className="vs-btn vs-btn-ghost"
          style={{ display: "block", margin: "8px auto 0", padding: "8px 14px", fontSize: 13 }}
        >
          Cancel
        </button>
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
          }}
        >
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
          <button
            onClick={() => setShowCodeForm((s) => !s)}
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
                seed phrase, NOT a private key.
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
          <div className="vs-mono" style={{ padding: "8px 12px", fontSize: 11, color: "var(--vs-muted)" }}>
            {chain.label}
          </div>
        </div>
      )}
    </div>
  );
}
