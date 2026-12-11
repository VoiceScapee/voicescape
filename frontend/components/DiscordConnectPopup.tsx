"use client";

/**
 * Discord-connect popup (v1, Dec 7 2026).
 *
 * McLaren-style first-visit modal on the homepage: CONNECT DISCORD starts
 * Discord OAuth (plain navigation to /api/auth/discord/login) and links
 * the Discord identity to the visitor's Voicescape account. Discord is
 * a linked identity, NOT a login method — nothing here signs anyone in.
 *
 * Show logic:
 *   - Only AFTER the Christmas splash is dismissed. The splash dispatches
 *     `vs:splash-dismissed` from dismissSplash(); this popup listens for
 *     it, and on mount also checks localStorage `vs_splash_entered === "1"`
 *     so returning visitors (splash already gone) can see it on load.
 *   - Once per visitor: signed-out visitors are remembered in
 *     localStorage `vs_discord_dismissed`; signed-in visitors also consult
 *     GET /api/auth/discord/status (`dismissed`, and hide entirely when
 *     `linked`) and POST /api/auth/discord/dismiss on dismiss (best
 *     effort — localStorage is still written).
 *   - Callback states from the OAuth redirect bypass the once-per-visitor
 *     dismiss so the visitor always sees the result of the flow they
 *     just completed: `?discord=connected` (confirmation + invite link),
 *     `?discord=pending` (signed-out user must sign in to attach),
 *     `?discord=error` (retry).
 *
 * Coordination with DiscordCornerButton is event-based (documented on
 * that component): this popup dispatches `vs:discord-popup-open` when it
 * becomes visible and `vs:discord-popup-closed` when it closes, and
 * listens for `vs:show-discord-popup` to re-open. The corner button
 * hides while the popup is open and shows after it is dismissed.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "@/lib/session";
import { PlatformIcon } from "./icons";
import { SPLASH_DISMISSED_EVENT } from "./Splash";

export const DISCORD_INVITE_URL = "https://discord.gg/2KGzPduUN5";
export const DISCORD_LOGIN_URL = "/api/auth/discord/login";
export const DISCORD_STATUS_URL = "/api/auth/discord/status";
export const DISCORD_DISMISS_URL = "/api/auth/discord/dismiss";

/** Dispatched by Splash.dismissSplash() when the splash goes away. */
export { SPLASH_DISMISSED_EVENT };
/** Dispatched by DiscordCornerButton to re-open the popup. */
export const SHOW_DISCORD_POPUP_EVENT = "vs:show-discord-popup";
/** Dispatched by this popup when it becomes visible / closes. */
export const DISCORD_POPUP_OPEN_EVENT = "vs:discord-popup-open";
export const DISCORD_POPUP_CLOSED_EVENT = "vs:discord-popup-closed";

export const DISCORD_DISMISSED_KEY = "vs_discord_dismissed";
export const SPLASH_ENTERED_KEY = "vs_splash_entered";

export type DiscordPopupState = "invite" | "connected" | "pending" | "error";

/**
 * Focus-trap helpers (WCAG 2.2 AA 2.4.3/2.1.1, Dec 9 2026 human
 * polish): while the modal is open Tab must cycle inside it, never
 * escape into the page behind.
 *
 * `wrapTabIndex` is the pure wrap decision — the index Tab should land
 * on, or null when Tab stays put. `activeIndex` is the focused
 * element's index in the dialog's focusable list, or -1 when focus
 * sits outside the dialog (Tab then enters at the near end).
 */
export function wrapTabIndex(
  count: number,
  activeIndex: number,
  shift: boolean,
): number | null {
  if (count <= 0) return null;
  if (activeIndex < 0) return shift ? count - 1 : 0;
  if (shift && activeIndex === 0) return count - 1;
  if (!shift && activeIndex === count - 1) return 0;
  return null;
}

/** Focusable, non-disabled elements inside a container, in tab order. */
export function focusableIn(container: HTMLElement): HTMLElement[] {
  const els = container.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])',
  );
  return Array.from(els).filter((el) => el.tabIndex >= 0);
}

/**
 * Pure: which popup state the OAuth callback query asks for, if any.
 * Anything other than the three known values is not a callback state.
 */
export function discordStateFromSearch(search: string): DiscordPopupState | null {
  try {
    const v = new URLSearchParams(search).get("discord");
    if (v === "connected" || v === "pending" || v === "error") return v;
    return null;
  } catch {
    return null;
  }
}

/**
 * Pure: may the plain invite show? Callback states bypass this check
 * (they are decided by the caller), so this only gates the invite.
 */
export function shouldShowDiscordInvite(opts: {
  splashGone: boolean;
  dismissed: boolean;
  linked: boolean;
  serverDismissed: boolean;
  /** Dec 11 2026: the plain invite waits until the human has signed
   *  in or published — first visit is splash → front door, not a
   *  popup stack. Callback states and the corner button bypass. */
  signedInOrPublished: boolean;
}): boolean {
  return (
    opts.splashGone &&
    opts.signedInOrPublished &&
    !opts.dismissed &&
    !opts.linked &&
    !opts.serverDismissed
  );
}

export const PUBLISHED_USERNAME_KEY = "vs_published_username";

function readPublished(): boolean {
  try {
    return !!localStorage.getItem(PUBLISHED_USERNAME_KEY);
  } catch {
    return false;
  }
}

function readDismissed(): boolean {
  try {
    return localStorage.getItem(DISCORD_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

function readSplashEntered(): boolean {
  try {
    return localStorage.getItem(SPLASH_ENTERED_KEY) === "1";
  } catch {
    return false;
  }
}

type DiscordStatus = {
  linked: boolean;
  dismissed: boolean;
};

/** Presentational dialog — the modal markup for one popup state. */
export function DiscordPopupDialog({
  state,
  onDismiss,
  onConnect,
}: {
  state: DiscordPopupState;
  onDismiss: () => void;
  /** Navigate to /api/auth/discord/login (invite + error retry). */
  onConnect: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const primaryRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null);
  const titleId = "discord-popup-title";

  // Focus the primary action on open (spec: focus CONNECT on open).
  useEffect(() => {
    primaryRef.current?.focus();
  }, [state]);

  // Focus trap: Tab cycles inside the dialog; it never escapes into
  // the page behind (WCAG 2.2 AA 2.4.3/2.1.1).
  const onDialogKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab" || !dialogRef.current) return;
    const focusables = focusableIn(dialogRef.current);
    const target = wrapTabIndex(
      focusables.length,
      focusables.indexOf(document.activeElement as HTMLElement),
      e.shiftKey,
    );
    if (target === null) return;
    e.preventDefault();
    focusables[target].focus();
  };

  const title =
    state === "connected" ? "Discord connected" : "JOIN OUR DISCORD";

  return (
    <div
      role="presentation"
      onClick={onDismiss}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 70,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px 16px calc(16px + env(safe-area-inset-bottom))",
        background: "rgba(5, 7, 12, 0.72)",
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onDialogKeyDown}
        style={{
          width: "min(440px, calc(100vw - 32px))",
          maxHeight: "calc(100dvh - 32px - env(safe-area-inset-bottom))",
          overflowY: "auto",
          borderRadius: 20,
          border: "1px solid rgba(255, 255, 255, 0.09)",
          borderTop: "4px solid #ff8000",
          background: "linear-gradient(160deg, #181d2a, #12151f)",
          color: "#e8eaf0",
          boxShadow: "0 24px 70px rgba(0, 0, 0, 0.42)",
          padding: 24,
          textAlign: "center",
        }}
      >
        <div
          aria-hidden="true"
          style={{ display: "flex", justifyContent: "center", marginBottom: 12 }}
        >
          <span
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 56,
              height: 56,
              borderRadius: "50%",
              background: "#5865f2",
              color: "#fff",
            }}
          >
            <PlatformIcon platform="discord" size={28} />
          </span>
        </div>
        <h2
          id={titleId}
          style={{
            margin: "0 0 10px",
            fontSize: 22,
            fontWeight: 800,
            letterSpacing: "0.04em",
          }}
        >
          {title}
        </h2>
        {state === "invite" && (
          <>
            <p style={{ margin: "0 0 20px", fontSize: 15, lineHeight: 1.55, color: "#c6cad8" }}>
              Get early announcements and a direct line to the team.
              Connect your Discord to join the Voicescape community.
            </p>
            <div
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              <button
                type="button"
                ref={(el) => {
                  primaryRef.current = el;
                }}
                onClick={onConnect}
                className="vs-btn vs-btn-primary"
                style={{ padding: "14px 20px", fontSize: 16, cursor: "pointer" }}
              >
                CONNECT DISCORD
              </button>
              <button
                type="button"
                onClick={onDismiss}
                className="vs-btn vs-btn-ghost"
                style={{ padding: "12px 20px", fontSize: 15, cursor: "pointer" }}
              >
                MAYBE NEXT TIME
              </button>
            </div>
          </>
        )}
        {state === "connected" && (
          <>
            <p style={{ margin: "0 0 20px", fontSize: 15, lineHeight: 1.55, color: "#c6cad8" }}>
              Your Discord is now linked to your Voicescape account.
            </p>
            <div
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              <a
                href={DISCORD_INVITE_URL}
                target="_blank"
                rel="noreferrer"
                ref={(el) => {
                  primaryRef.current = el;
                }}
                className="vs-btn vs-btn-primary"
                style={{
                  padding: "14px 20px",
                  fontSize: 16,
                  textDecoration: "none",
                  textAlign: "center",
                }}
              >
                Join the server
              </a>
              <button
                type="button"
                onClick={onDismiss}
                className="vs-btn vs-btn-ghost"
                style={{ padding: "12px 20px", fontSize: 15, cursor: "pointer" }}
              >
                Close
              </button>
            </div>
          </>
        )}
        {state === "pending" && (
          <>
            <p style={{ margin: "0 0 20px", fontSize: 15, lineHeight: 1.55, color: "#c6cad8" }}>
              You&apos;re almost there — sign in to attach your Discord to
              your Voicescape account
            </p>
            <div
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              <a
                href="/account"
                ref={(el) => {
                  primaryRef.current = el;
                }}
                className="vs-btn vs-btn-primary"
                style={{
                  padding: "14px 20px",
                  fontSize: 16,
                  textDecoration: "none",
                  textAlign: "center",
                }}
              >
                Sign in from your Account page
              </a>
              <button
                type="button"
                onClick={onDismiss}
                className="vs-btn vs-btn-ghost"
                style={{ padding: "12px 20px", fontSize: 15, cursor: "pointer" }}
              >
                MAYBE NEXT TIME
              </button>
            </div>
          </>
        )}
        {state === "error" && (
          <>
            <p style={{ margin: "0 0 20px", fontSize: 15, lineHeight: 1.55, color: "#c6cad8" }}>
              Something went wrong — try again
            </p>
            <div
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              <button
                type="button"
                ref={(el) => {
                  primaryRef.current = el;
                }}
                onClick={onConnect}
                className="vs-btn vs-btn-primary"
                style={{ padding: "14px 20px", fontSize: 16, cursor: "pointer" }}
              >
                TRY AGAIN
              </button>
              <button
                type="button"
                onClick={onDismiss}
                className="vs-btn vs-btn-ghost"
                style={{ padding: "12px 20px", fontSize: 15, cursor: "pointer" }}
              >
                MAYBE NEXT TIME
              </button>
            </div>
          </>
        )}
        <p
          style={{
            margin: "16px 0 0",
            fontSize: 12,
            lineHeight: 1.5,
            color: "#8b90a3",
          }}
        >
          Discord is a linked identity, not a way to sign in.
        </p>
      </div>
    </div>
  );
}

export default function DiscordConnectPopup() {
  const { isAuthenticated, status } = useSession();
  const [visible, setVisible] = useState(false);
  const [popupState, setPopupState] = useState<DiscordPopupState>("invite");
  const [splashGone, setSplashGone] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [serverState, setServerState] = useState<DiscordStatus>({
    linked: false,
    dismissed: false,
  });
  // The open/closed events fire only on transitions, never on mount.
  const wasVisibleRef = useRef(false);
  // Focus return (WCAG 2.2 AA 2.4.3, Dec 9 2026 human polish): the
  // element that had focus when the popup opened — the corner button
  // on the re-open path — gets focus back when it closes.
  const returnFocusRef = useRef<HTMLElement | null>(null);

  // Mount: read the callback state + the stored flags, and listen for
  // the splash dismissal and for re-open requests from the corner button.
  useEffect(() => {
    const callback = discordStateFromSearch(window.location.search);
    if (callback) setPopupState(callback);
    setDismissed(readDismissed());
    if (readSplashEntered()) setSplashGone(true);
    const onSplashGone = () => setSplashGone(true);
    const onShow = () => {
      // Capture the trigger before the dialog moves focus to CONNECT,
      // so dismiss can return focus to it.
      returnFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setPopupState((prev) =>
        prev === "connected" || prev === "pending" || prev === "error"
          ? prev
          : "invite",
      );
      setVisible(true);
    };
    window.addEventListener(SPLASH_DISMISSED_EVENT, onSplashGone);
    window.addEventListener(SHOW_DISCORD_POPUP_EVENT, onShow);
    return () => {
      window.removeEventListener(SPLASH_DISMISSED_EVENT, onSplashGone);
      window.removeEventListener(SHOW_DISCORD_POPUP_EVENT, onShow);
    };
  }, []);

  // Signed-in: consult the server state (linked hides entirely,
  // server-dismissed counts like a local dismiss). Fail silent — a
  // failed read behaves like signed-out (localStorage decides).
  useEffect(() => {
    if (!isAuthenticated || status === "loading") return;
    let cancelled = false;
    fetch(DISCORD_STATUS_URL)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d || typeof d !== "object") return;
        setServerState({
          linked: d.linked === true,
          dismissed: d.dismissed === true,
        });
      })
      .catch(() => {
        /* fail silent — localStorage decides */
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, status]);

  // Decide visibility once the splash is gone. Callback states bypass
  // the once-per-visitor dismiss; the plain invite does not.
  useEffect(() => {
    if (!splashGone) return;
    if (popupState === "connected") {
      setVisible(true);
      return;
    }
    if (popupState === "pending" || popupState === "error") {
      if (!serverState.linked) setVisible(true);
      return;
    }
    if (
      shouldShowDiscordInvite({
        splashGone: true,
        dismissed,
        linked: serverState.linked,
        serverDismissed: serverState.dismissed,
        signedInOrPublished: isAuthenticated || readPublished(),
      })
    ) {
      setVisible(true);
    }
  }, [splashGone, popupState, dismissed, serverState, isAuthenticated]);

  // Tell the corner button when the popup opens / closes.
  useEffect(() => {
    if (visible === wasVisibleRef.current) return;
    wasVisibleRef.current = visible;
    window.dispatchEvent(
      new Event(
        visible ? DISCORD_POPUP_OPEN_EVENT : DISCORD_POPUP_CLOSED_EVENT,
      ),
    );
  }, [visible]);

  const dismiss = useCallback(() => {
    setVisible(false);
    setDismissed(true);
    // Return focus to the trigger, when it is still on the page.
    const trigger = returnFocusRef.current;
    returnFocusRef.current = null;
    if (trigger && trigger.isConnected) trigger.focus();
    try {
      localStorage.setItem(DISCORD_DISMISSED_KEY, "1");
    } catch {
      /* storage unavailable — best effort */
    }
    // Signed-in: remember the dismiss server-side too (best effort).
    if (isAuthenticated) {
      fetch(DISCORD_DISMISS_URL, { method: "POST" }).catch(() => {
        /* best effort — localStorage already recorded it */
      });
    }
    // A callback result has been seen — drop ?discord= (+ &reason=)
    // from the URL so a reload does not re-show the same state.
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("discord") || url.searchParams.has("reason")) {
        url.searchParams.delete("discord");
        url.searchParams.delete("reason");
        window.history.replaceState(null, "", url.toString());
      }
    } catch {
      /* URL handling unavailable — harmless */
    }
  }, [isAuthenticated]);

  // Escape dismisses.
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, dismiss]);

  const connect = useCallback(() => {
    window.location.href = DISCORD_LOGIN_URL;
  }, []);

  if (!visible) return null;
  return (
    <DiscordPopupDialog state={popupState} onDismiss={dismiss} onConnect={connect} />
  );
}
