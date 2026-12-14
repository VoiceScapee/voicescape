"use client";

/**
 * Wallet sign-in button. Session-aware: drives full wallet sign-in when the
 * root SessionProvider is mounted, degrades to connect-only otherwise.
 *
 * Lives here (not in lib/wallet) so lib/wallet and lib/session stay
 * cycle-free: this component imports from both, neither imports it.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import ExternalLink from "./ExternalLink";
import { deriveUsername, getVanityName } from "@/lib/identity";
import { NotificationBell } from "./NotificationBell";
import {
  hasInjectedHederaWallet,
  isHashPackInAppBrowser,
  isMobileUserAgent,
  isPairingCancelled,
  OPEN_WALLET_CONNECT_EVENT,
  resolveInAppHeaderState,
  resolveReconnectAdapterId,
  shouldSuggestWalletInstall,
  useWallet,
  WALLET_ADAPTERS,
  type WalletAdapterId,
} from "@/lib/wallet";
import { getStoredWalletSession, useSession } from "@/lib/session";
import { DEEP_LINK_FAILED_COPY, SIGN_LOST_COPY } from "@/lib/wallet-sign-recovery";
import { getActiveChain } from "@/lib/chains";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { recordConversionEvent } from "@/lib/metrics";

/* Wallet sign-in button (reskinned in the design pass)                     */
/* ------------------------------------------------------------------ */

function shortAccount(account: string): string {
  return account.length > 13 ? `${account.slice(0, 6)}…${account.slice(-4)}` : account;
}

/**
 * localStorage key for the connected-but-unsigned panel dismissal.
 * The value is the account id the dismissal belongs to — a different
 * wallet connecting shows the panel again for that account.
 */
const WALLET_PANEL_DISMISSED_KEY = "vs-wallet-panel-dismissed";

/**
 * True when the browser has an injected EVM provider (MetaMask or another
 * Ethereum wallet). Those wallets can't sign Hedera-native transactions,
 * but the underlying key IS a valid Hedera key: importing it into HashPack
 * gives the same address. Used to show the same-seed import hint in the
 * wallet picker instead of letting the user hit a dead end.
 */
function hasEvmProvider(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as { ethereum?: unknown };
  return w.ethereum !== undefined && w.ethereum !== null;
}

/**
 * Elapsed-time + cancel for the wallet sign-in wait. The wallet signs a
 * login message — no transaction, no fee — and the first wait is 2
 * minutes; without this the user stares at "Waiting for approval…" with
 * no sense of progress and no way out. When the first wait runs out
 * (Dec 7 2026 race fix) the request stays alive in the wallet app and
 * the panel offers Check again instead of a terminal error: `waiting`
 * shows the button, `onCheckAgain` re-reads the pending approval.
 *
 * `onOpenWallet` (mobile only): the sign request is sent over the relay
 * and the wallet's push may never surface it — Dec 6 2026, three timed-out
 * attempts on Brandon's Pixel with HashPack never appearing. The button
 * deep-links the wallet app onto the live session so the pending approval
 * is on screen. The sign flow also fires it automatically when the
 * request is sent; this is the on-demand fallback.
 *
 * `lost` (Dec 10 2026 lost-response fix): the response was declared lost
 * after N still-waiting re-checks over a live socket. The panel says so
 * and offers a fresh request instead of Check again — re-awaiting the
 * dead promise is never offered. Cancel stays available throughout.
 *
 * `deepLinkFailed`: the automatic deep link into the wallet app failed,
 * so the user is told to open HashPack themselves.
 */
function SignInProgress({ startedAt, onCancel, onOpenWallet, onCheckAgain, waiting, lost, onFreshRequest, deepLinkFailed }: { startedAt: number; onCancel: () => void; onOpenWallet?: () => void; onCheckAgain?: () => void; waiting?: boolean; lost?: boolean; onFreshRequest?: () => void; deepLinkFailed?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const secs = Math.max(0, Math.round((now - startedAt) / 1000));
  return (
    <div style={{ fontSize: 12, color: "var(--vs-muted)", width: "100%" }}>
      Waiting for your approval in your wallet app… {secs}s
      {onOpenWallet ? (
        <button
          onClick={onOpenWallet}
          className="vs-btn vs-btn-ghost"
          style={{ padding: "10px 14px", minHeight: 44, fontSize: 12, marginLeft: 8 }}
        >
          Open wallet to approve
        </button>
      ) : null}
      <div style={{ marginTop: 2 }}>
        Open your wallet and tap Approve — it&apos;s just a yes, no payment, no fee.
      </div>
      {deepLinkFailed ? (
        <div style={{ marginTop: 6, color: "#fbbf24" }}>{DEEP_LINK_FAILED_COPY}</div>
      ) : null}
      {lost ? (
        <div style={{ marginTop: 8 }}>
          <div style={{ color: "#fbbf24" }}>{SIGN_LOST_COPY}</div>
          {onFreshRequest ? (
            <button
              onClick={onFreshRequest}
              className="vs-btn vs-btn-primary"
              style={{ padding: "10px 14px", minHeight: 44, fontSize: 12, marginTop: 8 }}
            >
              Send a fresh request
            </button>
          ) : null}
        </div>
      ) : waiting && onCheckAgain ? (
        <button
          onClick={onCheckAgain}
          className="vs-btn vs-btn-primary"
          style={{ padding: "10px 14px", minHeight: 44, fontSize: 12, marginTop: 8 }}
        >
          Check again
        </button>
      ) : null}
      <button
        onClick={onCancel}
        className="vs-btn vs-btn-ghost"
        style={{ padding: "10px 14px", minHeight: 44, fontSize: 12, marginLeft: 8 }}
      >
        Cancel
      </button>
    </div>
  );
}

export function WalletConnect({ popover = false }: { popover?: boolean } = {}) {
  const { account, isConnecting, error, bootSettled, userDisconnected, inAppBrowser, connect, disconnect } = useWallet();
  const { t } = useLanguage();
  const pathname = usePathname();
  // SessionProvider is mounted at the root layout; when present the button
  // drives full sign-in, otherwise it degrades to connect-only.
  let session: ReturnType<typeof useSession> | null = null;
  try {
    session = useSession();
  } catch {
    session = null;
  }
  const [showOptions, setShowOptions] = useState(false);
  // Connected-but-unsigned panel dismissal (Dec 7 2026 phone test):
  // the panel is big — status lines, My Blockpage, Sign in, explainer,
  // Disconnect — and the header is sticky, so on phones it sat over
  // every screen for the whole visit with no way to dismiss it. The
  // dismissal is per account, persisted in localStorage: once dismissed
  // the panel collapses to just the account pill (tapping the pill
  // re-expands it), and a different wallet connecting shows the panel
  // again for that account. UI only — no change to sign-in, session,
  // or payout mechanics (wallet + payouts are frozen).
  const [dismissedAccount, setDismissedAccount] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage.getItem(WALLET_PANEL_DISMISSED_KEY);
    } catch {
      return null;
    }
  });
  const panelDismissed = account !== null && dismissedAccount === account;
  function dismissPanel() {
    if (!account) return;
    setDismissedAccount(account);
    try {
      window.localStorage.setItem(WALLET_PANEL_DISMISSED_KEY, account);
    } catch {
      /* storage unavailable — dismissal still holds for this visit */
    }
  }
  function expandPanel() {
    setDismissedAccount(null);
    try {
      window.localStorage.removeItem(WALLET_PANEL_DISMISSED_KEY);
    } catch {
      /* storage unavailable — nothing persisted to clear */
    }
  }
  // No-wallet pre-flight (desktop): when no wallet extension is installed,
  // opening the QR pairing modal is a dead end — every option funnels into
  // the same modal and it waits forever. Show install guidance instead,
  // with an explicit "show the QR code anyway" escape hatch for people
  // pairing from a phone wallet.
  const [showNoWalletHelp, setShowNoWalletHelp] = useState(false);
  const [pendingAdapter, setPendingAdapter] = useState<WalletAdapterId | null>(null);
  const [qrBypass, setQrBypass] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const chain = getActiveChain();
  const options = WALLET_ADAPTERS.filter((a) => a.chains.includes(chain.key));

  const status = session?.status ?? (account ? "connected" : "anonymous");
  const isAuthenticated = session?.isAuthenticated ?? false;
  const signing = status === "signing";
  const signInError = session?.error;
  // Inside HashPack's browser the wallet auto-connects on mount — show a
  // connecting state only while something is actually happening (boot
  // detection still running, or a real connect attempt in flight). Never
  // show "Connecting…" when the user explicitly disconnected or when boot
  // already settled with no attempt running — that was the unsolicited
  // frozen "Connecting…" state.
  // Single source of truth (B8): the async probe result stored in wallet
  // context. The sync isHashPackInAppBrowser() is blind inside HashPack's
  // iOS in-app browser, so while the probe is still running (null) we fall
  // back to the sync signals rather than the dead-end QR picker.
  const inHashPackBrowser = inAppBrowser ?? isHashPackInAppBrowser();
  const inAppState = resolveInAppHeaderState({
    inHashPackBrowser,
    account,
    isConnecting,
    bootSettled,
    userDisconnected,
    error,
    signInError: signInError ?? null,
  });
  const autoConnectPending = inAppState === "connecting";
  // In-app browser, boot settled, nothing in flight, no error: offer an
  // explicit one-tap reconnect instead of a fake "Connecting…" or a QR
  // picker that can't work inside the wallet app.
  const showInAppRetry = inAppState === "retry";

  async function runPick(adapterId: WalletAdapterId) {
    setShowOptions(false);
    setShowNoWalletHelp(false);
    try {
      if (session) {
        // Pair-only reconnect (Dec 6 2026 wallet-persist fix): when a
        // valid stored session already exists, reconnecting the wallet
        // must NOT mint a fresh login transaction — pairing is free,
        // re-signing costs a network fee every time. Pair only; the
        // stored bearer token already authenticates. Sign in only when
        // there is no session to reuse. (signIn() itself has the same
        // guard as belt-and-braces.)
        if (getStoredWalletSession()) {
          await connect(adapterId);
          return;
        }
        try {
          await session.signIn(adapterId);
        } catch {
          // Error surfaces via session.error.
        }
      } else {
        await connect(adapterId);
      }
    } catch (e) {
      // A dismissed pairing modal is a deliberate cancel — the button
      // already reset quietly inside connect()/signIn; nothing to show.
      if (!isPairingCancelled(e)) throw e;
    }
  }

  /**
   * Explicit pair-only reconnect (Dec 6 2026 wallet-persist fix): the
   * path-2 equivalent of the in-app retry button. Re-pairs the wallet
   * the stored session was issued with — free, no signature, no fee —
   * and never calls signIn(). Used by the "Reconnect wallet" buttons
   * below. A dismissed pairing modal is a quiet cancel.
   */
  async function handleReconnectWallet() {
    const stored = getStoredWalletSession();
    const adapterId = resolveReconnectAdapterId(stored?.adapterId ?? null);
    try {
      await connect(adapterId);
    } catch (e) {
      if (!isPairingCancelled(e)) throw e;
    }
  }

  async function handlePick(adapterId: WalletAdapterId) {
    // Desktop with no wallet installed: say so plainly instead of opening
    // the identical dead-end modal — unless the user explicitly asked for
    // the QR code (they may be pairing from their phone).
    if (
      !qrBypass &&
      shouldSuggestWalletInstall({
        isMobile: isMobileUserAgent(),
        inHashPackBrowser: isHashPackInAppBrowser(),
        hasInjectedWallet: hasInjectedHederaWallet(),
      })
    ) {
      setPendingAdapter(adapterId);
      setShowNoWalletHelp(true);
      return;
    }
    await runPick(adapterId);
  }

  function handleShowQrAnyway() {
    const adapter = pendingAdapter;
    setQrBypass(true);
    setPendingAdapter(null);
    if (adapter) void runPick(adapter);
    else setShowNoWalletHelp(false);
  }

  async function handleSignIn() {
    if (!session) return;
    try {
      await session.signIn();
    } catch {
      // Error surfaces via session.error.
    }
  }

  // Sign-in is EXPLICIT only — never automatic. A wallet signature prompt
  // must come from the user's own tap on "Sign in", never from a mount or
  // a navigation. The old auto-sign effect fired session.signIn() 1.5s
  // after every mount with a connected-but-unsigned wallet; combined with
  // the session layer wiping the stored session on a wallet switch, that
  // turned every blockpage → home trip into a HashPack popup, and every
  // failed sign into the next popup — a loop (Dec 6 2026). The step-2
  // copy below stays on screen so the user knows what the Sign in button
  // does; the button itself is the only way step 2 starts.
  //
  // Funnel telemetry only: record a wallet connection once per account.
  // No signature, no prompt — just the aggregate counter.
  const connectedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!account) return;
    if (connectedFor.current === account) return;
    connectedFor.current = account;
    // Funnel telemetry: a wallet connection succeeded. Aggregate counter
    // only — recordConversionEvent never throws and never stores identity.
    recordConversionEvent("wallet_connected");
  }, [account]);

  // The picker is a transient popover, not navigation state: close it on
  // route change so it can't linger across pages (Dec 6 2026 video: the
  // wallet panel stayed visible at the top of the homepage on every
  // return). The connected-but-unsigned panel is header state, not the
  // picker — it clears when the user signs in or disconnects.
  useEffect(() => {
    setShowOptions(false);
    setShowNoWalletHelp(false);
    setPendingAdapter(null);
    setQrBypass(false);
  }, [pathname]);

  // In-chat one-tap approvals (BuddyActionCard) live outside the wallet
  // provider, so they can't call connect() directly. When the pairing is
  // missing or stale they dispatch OPEN_WALLET_CONNECT_EVENT; the nearest
  // mounted WalletConnect opens its pairing UI in response.
  useEffect(() => {
    const open = () => setShowOptions(true);
    window.addEventListener(OPEN_WALLET_CONNECT_EVENT, open);
    return () => window.removeEventListener(OPEN_WALLET_CONNECT_EVENT, open);
  }, []);

  // Close the wallet picker when clicking outside or pressing Escape.
  useEffect(() => {
    if (!showOptions) return;
    const closePicker = () => {
      setShowOptions(false);
      setShowNoWalletHelp(false);
      setPendingAdapter(null);
      setQrBypass(false);
    };
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        closePicker();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePicker();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showOptions]);

  // Popover (top bar) only: Escape dismisses the expanded panel to the
  // account pill, same as the ×. No-op while signing (see canDismiss).
  useEffect(() => {
    if (!popover || panelDismissed || !account) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismissPanel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // dismissPanel closes over `account`, which is a dep here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [popover, panelDismissed, account]);

  // Authenticated: address chip + sign out.
  if (isAuthenticated && account) {
    // Prefer the wallet's claimed custom name (remembered at publish);
    // the derived name is only the fallback. Otherwise a wallet that
    // claimed a vanity name lands on a 404 for its derived username.
    const myUsername = getVanityName(account) ?? deriveUsername(account);
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <NotificationBell address={account} />
        {myUsername && (
          <Link
            href={`/${myUsername}`}
            className="vs-btn vs-btn-ghost"
            style={{ padding: "6px 14px", fontSize: 13, textDecoration: "none" }}
          >
            {t("wallet.myPage")}
          </Link>
        )}
        <span
          className="vs-mono"
          title={account}
          style={{
            padding: "6px 12px",
            borderRadius: 999,
            border: "1px solid var(--vs-border)",
            background: "var(--vs-glass)",
            fontSize: 13,
            color: "var(--vs-text)",
          }}
        >
          {shortAccount(account)}
        </span>
        <button
          onClick={() => session?.signOut()}
          className="vs-btn vs-btn-ghost"
          style={{ padding: "6px 14px", fontSize: 13 }}
        >
          {t("wallet.signOut")}
        </button>
        </div>
        {signInError && (
          <div
            role="alert"
            style={{ color: "#f87171", fontSize: 12, maxWidth: 300, textAlign: "right" }}
          >
            {signInError}
          </div>
        )}
      </div>
    );
  }

  // Signed in from a previous visit, wallet not connected yet: the session
  // still authenticates API calls. Offer sign-out, not a second sign-in —
  // and a free pair-only "Reconnect wallet" for the dead-pairing case
  // (Dec 6 2026 wallet-persist fix): the wallet is only needed for new
  // signatures, and re-pairing it must never re-charge a sign-in.
  if (isAuthenticated && session?.session) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <span
          className="vs-mono"
          title={session.session.address}
          style={{
            padding: "6px 12px",
            borderRadius: 999,
            border: "1px solid var(--vs-border)",
            background: "var(--vs-glass)",
            fontSize: 13,
            color: "var(--vs-text)",
          }}
        >
          {shortAccount(session.session.address)} ✓
        </span>
        <button
          onClick={() => void handleReconnectWallet()}
          disabled={isConnecting}
          className="vs-btn vs-btn-ghost"
          style={{ padding: "6px 14px", fontSize: 13 }}
          title="Reconnect your wallet — free, no new approval needed. You're already signed in."
        >
          Reconnect wallet
        </button>
        <button
          onClick={() => session?.signOut()}
          className="vs-btn vs-btn-ghost"
          style={{ padding: "6px 14px", fontSize: 13 }}
        >
          {t("wallet.signOut")}
        </button>
        </div>
        <div style={{ fontSize: 11.5, color: "var(--vs-muted)", maxWidth: 300, textAlign: "right" }}>
          You&apos;re still signed in — reconnecting the wallet is free and needs no new approval.
        </div>
        {signInError && (
          <div
            role="alert"
            style={{ color: "#f87171", fontSize: 12, maxWidth: 300, textAlign: "right" }}
          >
            {signInError}
          </div>
        )}
      </div>
    );
  }

  // Connected but not signed in: prompt for the signature.
  if (account) {
    // Same vanity-name preference as the authenticated branch above.
    const myUsername = getVanityName(account) ?? deriveUsername(account);
    const signInStartedAt = session?.signInStartedAt ?? null;
    const showProgress = signing && signInStartedAt !== null;
    // Dismissal stays available while signing (Dec 10 2026 lost-response
    // fix): the Dec 7 exception trapped the user in the panel exactly
    // when the sign-in hung — the "wallet box that never closes".
    // Collapsing is safe now because the pill shows the signing state
    // ("signing…") and tapping it re-expands the full panel with Cancel
    // / Check again / fresh request. The wait keeps running in the
    // background; only Cancel ends it.
    const canDismiss = true;
    // Dismissed: just the account pill. Tapping it re-expands the panel.
    // The pill is the only thing rendered, so it can never cover content.
    if (panelDismissed) {
      return (
        <button
          type="button"
          onClick={expandPanel}
          disabled={!canDismiss}
          aria-expanded={false}
          aria-label={signing ? `Wallet signing in as ${shortAccount(account)} — show sign-in options` : `Wallet connected as ${shortAccount(account)} — show sign-in options`}
          title="Wallet connected — tap to show sign-in"
          className="vs-mono"
          style={{
            padding: "6px 12px",
            borderRadius: 999,
            border: "1px dashed var(--vs-border)",
            background: "var(--vs-glass)",
            fontSize: 13,
            color: "var(--vs-muted)",
            fontFamily: "var(--vs-mono)",
            cursor: "pointer",
          }}
        >
          {shortAccount(account)}
          {signing ? " · signing…" : ""}
        </button>
      );
    }
    // The full panel body, shared by the in-flow render (More sheet and
    // every other page) and the top-bar popover render below. The ×
    // dismisses to the pill; the pill inside the panel is the same
    // account chip the collapsed state shows.
    const panelBody = (
      <>
        {/* Two-step sequence, always visible: step 1 done, step 2 pending.
            The wallet's signature prompt never arrives as a surprise. */}
        <div style={{ fontSize: 12, color: "var(--vs-muted)", width: "100%", paddingRight: canDismiss ? 28 : 0 }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
            <span>✓ Wallet connected ({shortAccount(account)})</span>
            {canDismiss && (
              <button
                type="button"
                onClick={dismissPanel}
                aria-label="Dismiss wallet panel"
                title="Hide this panel — tap your account to show sign-in again"
                style={{
                  flex: "none",
                  width: 24,
                  height: 24,
                  minWidth: 24,
                  padding: 0,
                  border: "none",
                  borderRadius: "50%",
                  background: "transparent",
                  color: "var(--vs-muted)",
                  fontSize: 14,
                  lineHeight: 1,
                  cursor: "pointer",
                }}
              >
                ✕
              </button>
            )}
          </div>
          <div>
            {showProgress
              ? "Waiting for your approval in your wallet app…"
              : "Now approve the sign-in in your wallet"}
          </div>
        </div>
        {myUsername && (
          <Link
            href={`/${myUsername}`}
            className="vs-btn vs-btn-ghost"
            style={{ padding: "6px 14px", fontSize: 13, textDecoration: "none" }}
          >
            {t("wallet.myPage")}
          </Link>
        )}
        {!popover && (
          <span
            className="vs-mono"
            title={account}
            style={{
              padding: "6px 12px",
              borderRadius: 999,
              border: "1px dashed var(--vs-border)",
              background: "var(--vs-glass)",
              fontSize: 13,
              color: "var(--vs-muted)",
            }}
          >
            {shortAccount(account)}
          </span>
        )}
        {session ? (
          <>
            {session?.resumedPendingSign && !showProgress && !session?.signInWaiting ? (
              <div style={{ fontSize: 12, color: "var(--vs-muted)", width: "100%" }}>
                <div>
                  Your sign-in from earlier didn&apos;t finish — the approval may still be waiting in your
                  wallet.
                </div>
                <button
                  onClick={() => {
                    void session?.requestFreshSignIn().catch(() => {
                      // Error surfaces via session.error.
                    });
                  }}
                  className="vs-btn vs-btn-primary"
                  style={{ padding: "10px 14px", minHeight: 44, fontSize: 12, marginTop: 8 }}
                >
                  Send a fresh request
                </button>
                <button
                  onClick={() => session?.dismissResumedPendingSign()}
                  className="vs-btn vs-btn-ghost"
                  style={{ padding: "10px 14px", minHeight: 44, fontSize: 12, marginLeft: 8 }}
                >
                  Dismiss
                </button>
              </div>
            ) : null}
            <button
              onClick={handleSignIn}
              disabled={signing}
              className="vs-btn vs-btn-primary"
              style={{ padding: "6px 14px", fontSize: 13 }}
            >
              {signing ? t("wallet.checkWallet") : t("wallet.signIn")}
            </button>
            {showProgress ? (
              <SignInProgress
                startedAt={signInStartedAt as number}
                onCancel={() => session?.cancelSignIn()}
                onOpenWallet={isMobileUserAgent() ? () => session?.openWalletApp() : undefined}
                waiting={session?.signInWaiting ?? false}
                lost={session?.signInLost ?? false}
                onFreshRequest={
                  session?.signInLost
                    ? () => {
                        void session?.requestFreshSignIn().catch(() => {
                          // Error surfaces via session.error.
                        });
                      }
                    : undefined
                }
                deepLinkFailed={session?.deepLinkFailed ?? false}
                onCheckAgain={
                  session?.signInWaiting
                    ? () => {
                        void session?.checkSignInAgain().catch(() => {
                          // Error surfaces via session.error.
                        });
                      }
                    : undefined
                }
              />
            ) : (
              <div
                style={{
                  fontSize: 11.5,
                  color: "var(--vs-muted)",
                  width: "100%",
                }}
              >
                This proves the wallet is yours. It&apos;s just a yes — no payment, no fee.
                Sign once and you stay signed in until you sign out. Reconnecting later is free too.
              </div>
            )}
          </>
        ) : null}
        <button
          onClick={() => void disconnect()}
          className="vs-btn vs-btn-ghost"
          style={{ padding: "6px 14px", fontSize: 13 }}
        >
          {t("wallet.disconnect")}
        </button>
        {signInError && (
          <div style={{ color: "#f87171", fontSize: 12, width: "100%" }}>{signInError}</div>
        )}
      </>
    );
    // Top bar (desktop + desktop-site phones): the header is sticky, so
    // an in-flow panel would stretch the header over the hero on every
    // screen. Render the expanded panel as a dropdown anchored under
    // the account pill instead — the pill is the toggle, the panel
    // overlays nothing until opened and dismisses back to the pill.
    if (popover) {
      return (
        <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
          <button
            type="button"
            onClick={dismissPanel}
            disabled={!canDismiss}
            aria-expanded={true}
            aria-label={signing ? `Wallet signing in as ${shortAccount(account)} — hide sign-in options` : `Wallet connected as ${shortAccount(account)} — hide sign-in options`}
            title="Wallet connected — tap to hide sign-in"
            className="vs-mono"
            style={{
              padding: "6px 12px",
              borderRadius: 999,
              border: "1px dashed var(--vs-border)",
              background: "var(--vs-glass)",
              fontSize: 13,
              color: "var(--vs-muted)",
              fontFamily: "var(--vs-mono)",
              cursor: "pointer",
            }}
          >
            {shortAccount(account)}
            {signing ? " · signing…" : ""}
          </button>
          <div
            style={{
              position: "absolute",
              right: 0,
              top: "calc(100% + 8px)",
              zIndex: 60,
              width: "min(320px, calc(100vw - 32px))",
              display: "flex",
              gap: 8,
              alignItems: "center",
              flexWrap: "wrap",
              padding: 12,
              background: "var(--vs-panel)",
              border: "1px solid var(--vs-border)",
              borderRadius: "var(--vs-radius)",
              boxShadow: "0 8px 32px rgba(0,0,0,0.5)",
            }}
          >
            {panelBody}
          </div>
        </div>
      );
    }
    return (
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {panelBody}
      </div>
    );
  }

  // Anonymous: inside HashPack's browser the wallet is auto-connecting —
  // show a connecting state only while the attempt is real (see above).
  if (autoConnectPending) {
    return (
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button
          disabled
          className="vs-btn vs-btn-primary"
          style={{ padding: "12px 22px", fontSize: 14, opacity: 0.75, cursor: "wait" }}
        >
          {t("wallet.connectingHashPack")}
        </button>
      </div>
    );
  }

  // Anonymous: in-app browser, boot settled, nothing happening — one-tap
  // reconnect the user explicitly triggers.
  if (showInAppRetry) {
    return (
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button
          onClick={() => void connect("hashpack").catch(() => {
            // Failure surfaces via wallet.error below.
          })}
          disabled={isConnecting}
          className="vs-btn vs-btn-primary"
          style={{ padding: "12px 22px", fontSize: 14 }}
        >
          {t("wallet.connectHashPack")}
        </button>
      </div>
    );
  }

  // Anonymous: in-app browser with a failed attempt (B8). The generic
  // QR/deep-link picker below cannot work inside the wallet app, so offer
  // the explicit one-tap retry with the error visible instead of a dead end.
  // resolveInAppHeaderState deliberately keeps error → "default" (its unit
  // tests pin that), so this branch lives here in the component.
  if (inHashPackBrowser && (error || signInError) && !account) {
    return (
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button
          onClick={() => void connect("hashpack").catch(() => {
            // Failure surfaces via wallet.error below.
          })}
          disabled={isConnecting}
          className="vs-btn vs-btn-primary"
          style={{ padding: "12px 22px", fontSize: 14 }}
        >
          {t("wallet.connectHashPack")} — try again
        </button>
        <div style={{ color: "#f87171", fontSize: 12, width: "100%", maxWidth: 260 }}>
          {signInError ?? error}
        </div>
      </div>
    );
  }

  // Anonymous, path 2: a valid stored session means the user is already
  // signed in and only the pairing is gone (or the provider hasn't
  // restored yet) — offer the free pair-only reconnect up front instead
  // of funnelling them into a fresh paid sign-in. The picker stays
  // available below for a first-ever sign-in or a wallet switch.
  const storedSession = getStoredWalletSession();

  return (
    <div ref={wrapRef} style={{ position: "relative", display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-end" }}>
      {storedSession && (
        <>
          <button
            onClick={() => void handleReconnectWallet()}
            disabled={isConnecting || signing}
            className="vs-btn vs-btn-primary"
            style={{ padding: "12px 22px", fontSize: 14 }}
            title="Reconnect your wallet — free, no new approval needed. You're already signed in."
          >
            {isConnecting ? t("wallet.connecting") : "Reconnect wallet"}
          </button>
          <div style={{ fontSize: 11.5, color: "var(--vs-muted)", maxWidth: 240, textAlign: "right" }}>
            You&apos;re still signed in — this just reconnects your wallet. No new signature, no fee.
          </div>
        </>
      )}
      <button
        onClick={() => setShowOptions((s) => !s)}
        disabled={isConnecting || signing}
        className={`vs-btn ${storedSession ? "vs-btn-ghost" : "vs-btn-primary"}`}
        style={{ padding: "12px 22px", fontSize: 14 }}
      >
        {isConnecting ? t("wallet.connecting") : signing ? t("wallet.checkWallet") : t("wallet.signInWithWallet")}
      </button>
      {isConnecting && (
        <div style={{ fontSize: 11.5, color: "var(--vs-muted)", maxWidth: 240, textAlign: "right" }}>
          {bootSettled
            ? "Waiting for your wallet — open the wallet app and approve the connection."
            : "Checking whether you&apos;re still signed in…"}
        </div>
      )}
      {showOptions && (
        <div
          style={{
            position: "absolute",
            right: 0,
            top: "115%",
            zIndex: 50,
            minWidth: 210,
            padding: 6,
            overflow: "hidden",
            background: "var(--vs-panel)",
            border: "1px solid var(--vs-border)",
            borderRadius: "var(--vs-radius)",
            boxShadow: "0 8px 32px rgba(0,0,0,0.5)",
          }}
        >
          {showNoWalletHelp ? (
            <div style={{ padding: "10px 12px" }}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 6 }}>
                You&apos;ll need a Hedera wallet to connect
              </div>
              <div style={{ fontSize: 12.5, color: "var(--vs-muted)", marginBottom: 10 }}>
                Voicescape signs you in with your wallet — no passwords. No
                wallet app was found in this browser, so the sign-in screen
                would just wait forever.
              </div>
              <ExternalLink
                href="https://www.hashpack.app"
                className="vs-btn vs-btn-primary"
                style={{
                  display: "block",
                  textAlign: "center",
                  padding: "9px 12px",
                  fontSize: 13,
                  textDecoration: "none",
                  marginBottom: 8,
                }}
              >
                Get HashPack (free)
              </ExternalLink>
              <div style={{ fontSize: 12, color: "var(--vs-muted)" }}>
                HashPack is free and takes about 2 minutes to set up.
              </div>
              <button
                onClick={handleShowQrAnyway}
                style={{
                  display: "block",
                  width: "100%",
                  marginTop: 10,
                  padding: "8px 12px",
                  background: "none",
                  border: "1px solid var(--vs-border)",
                  borderRadius: 8,
                  color: "var(--vs-soft-link)",
                  fontFamily: "var(--vs-font)",
                  fontSize: 13,
                  cursor: "pointer",
                }}
              >
                I have a wallet on my phone — show the QR code
              </button>
            </div>
          ) : (
            options.map((o) => (
              <button
                key={o.id}
                onClick={() => void handlePick(o.id)}
                style={{
                  display: "block",
                  width: "100%",
                  padding: "12px",
                  textAlign: "left",
                  cursor: "pointer",
                  background: "none",
                  border: "none",
                  borderRadius: 8,
                  color: "var(--vs-text)",
                  fontFamily: "var(--vs-font)",
                  fontSize: 14,
                }}
                onMouseEnter={(e) => {
                  (e.currentTarget as HTMLButtonElement).style.background = "rgba(130,89,239,0.15)";
                }}
                onMouseLeave={(e) => {
                  (e.currentTarget as HTMLButtonElement).style.background = "none";
                }}
              >
                {o.name}
              </button>
            ))
          )}
          <div
            className="vs-mono"
            style={{ padding: "8px 12px", fontSize: 11, color: "var(--vs-muted)" }}
          >
            {chain.label}
          </div>
          <div
            style={{
              padding: "8px 12px",
              borderTop: "1px solid var(--vs-border)",
              fontSize: 12,
              color: "var(--vs-muted)",
            }}
          >
            New to crypto?{" "}
            <Link
              href="/new-to-web3"
              style={{ color: "var(--vs-soft-link)", textDecoration: "underline" }}
            >
              Start here →
            </Link>
            <div style={{ marginTop: 4 }}>
              New to wallets?{" "}
              <ExternalLink
                href="https://www.hashpack.app"
                style={{ color: "var(--vs-soft-link)", textDecoration: "underline" }}
              >
                Get HashPack (free)
              </ExternalLink>
            </div>
            {hasEvmProvider() && (
              <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--vs-border)" }}>
                Using MetaMask or another Ethereum wallet?{" "}
                <ExternalLink
                  href="https://www.hashpack.app"
                  style={{ color: "var(--vs-soft-link)", textDecoration: "underline" }}
                >
                  Import your existing key into HashPack
                </ExternalLink>
                <div style={{ marginTop: 4, fontSize: 11 }}>
                  It&apos;s the same key, so it&apos;s the same address — no new
                  wallet to back up. Takes about 2 minutes.
                </div>
              </div>
            )}
            <div style={{ marginTop: 4, fontSize: 11 }}>
              A wallet lets you create pages and receive tips.
            </div>
          </div>
        </div>
      )}
      {(error || signInError) && (
        <div
          style={{
            color: "#f87171",
            fontSize: 12,
            marginTop: 6,
            maxWidth: 240,
          }}
        >
          {signInError ?? error}
        </div>
      )}
    </div>
  );
}
