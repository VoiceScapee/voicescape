"use client";

/**
 * Discord corner button (v1, Dec 7 2026).
 *
 * Persistent `JOIN DISCORD` pill that re-opens the DiscordConnectPopup.
 * Shown only after the popup has been dismissed (localStorage
 * `vs_discord_dismissed`, or the popup closing this session); hidden
 * while the popup is open and when the user is already Discord-linked
 * (GET /api/auth/discord/status, signed-in only — fail silent).
 *
 * Coordination is event-based — no state is lifted into page.tsx:
 *   - listens for `vs:discord-popup-open` (hide) and
 *     `vs:discord-popup-closed` (show, unless linked);
 *   - clicking dispatches `vs:show-discord-popup`, which the popup
 *     listens for, and hides itself optimistically.
 *
 * Placement — bottom-LEFT, in the Buddy FAB's row, NOT bottom-right:
 * Buddy's floating button sits bottom-right (56px round, z-60, right
 * 18px — see AgentChat.tsx FAB_DEFAULT_GAP). This pill sits bottom-left
 * at the same height so the two never collide: its `bottom` rides the
 * same `var(--vs-fab-bottom, 18px) + env(safe-area-inset-bottom)` as
 * the FAB, so on phones it floats above the bottom bar (84px) exactly
 * like Buddy, and on desktop it rests 18px up. On desktop the left
 * rail is 76px wide, so the pill is pushed to left 92px there (media
 * query below) instead of sitting on the rail. At 375px the pill is
 * ~150px wide at left 18px while Buddy occupies the right 74px — no
 * overlap, and the page tail already scrolls clear of this row
 * (body.vs-has-bar reserves 152px for bar + FAB).
 */
import { useEffect, useState } from "react";
import { useSession } from "@/lib/session";
import { PlatformIcon } from "./icons";
import {
  DISCORD_DISMISSED_KEY,
  DISCORD_POPUP_CLOSED_EVENT,
  DISCORD_POPUP_OPEN_EVENT,
  DISCORD_STATUS_URL,
  SHOW_DISCORD_POPUP_EVENT,
} from "./DiscordConnectPopup";

export default function DiscordCornerButton() {
  const { isAuthenticated, status } = useSession();
  const [visible, setVisible] = useState(false);
  const [linked, setLinked] = useState(false);

  // Signed-in: hide entirely when already Discord-linked. Fail silent
  // (a failed read behaves like unlinked — the button may show, and
  // the popup itself re-checks the status before showing).
  useEffect(() => {
    if (!isAuthenticated || status === "loading") return;
    let cancelled = false;
    fetch(DISCORD_STATUS_URL)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return;
        setLinked(d?.linked === true);
        // Dismissed on another device: mirror it locally so the
        // re-open button shows here too (the popup itself already
        // honors the server flag).
        if (d?.dismissed === true) {
          try {
            localStorage.setItem(DISCORD_DISMISSED_KEY, "1");
          } catch {
            /* storage unavailable — best effort */
          }
          setVisible(true);
        }
      })
      .catch(() => {
        /* fail silent */
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, status]);

  // Show after the popup was dismissed (stored flag, or the popup
  // closing this session); hide while the popup is open.
  useEffect(() => {
    const showIfDismissed = () => {
      try {
        if (localStorage.getItem(DISCORD_DISMISSED_KEY) === "1") {
          setVisible(true);
        }
      } catch {
        /* storage unavailable — stays hidden */
      }
    };
    showIfDismissed();
    const onOpen = () => setVisible(false);
    const onClosed = () => showIfDismissed();
    window.addEventListener(DISCORD_POPUP_OPEN_EVENT, onOpen);
    window.addEventListener(DISCORD_POPUP_CLOSED_EVENT, onClosed);
    return () => {
      window.removeEventListener(DISCORD_POPUP_OPEN_EVENT, onOpen);
      window.removeEventListener(DISCORD_POPUP_CLOSED_EVENT, onClosed);
    };
  }, []);

  if (!visible || linked) return null;

  return (
    <>
      <style>{`
        .vs-discord-corner { left: 18px; } @media (max-width: 480px) { .vs-discord-corner { padding: 0 12px !important; } .vs-discord-label { display: none; } }
        @media (min-width: 768px) {
          /* Desktop left rail is 76px wide — clear it. */
          .vs-discord-corner { left: 92px; }
        }
      `}</style>
      <button
        type="button"
        aria-label="Join Discord — re-open the Discord invite"
        onClick={() => {
          setVisible(false);
          window.dispatchEvent(new Event(SHOW_DISCORD_POPUP_EVENT));
        }}
        className="vs-discord-corner"
        style={{
          position: "fixed",
          bottom: "calc(var(--vs-fab-bottom, 18px) + env(safe-area-inset-bottom))",
          zIndex: 60,
          display: "flex",
          alignItems: "center",
          gap: 8,
          height: 44,
          padding: "0 16px",
          borderRadius: 999,
          border: "1px solid rgba(255, 255, 255, 0.14)",
          background: "#5865f2",
          color: "#fff",
          fontSize: 14,
          fontWeight: 700,
          letterSpacing: "0.04em",
          cursor: "pointer",
          boxShadow: "0 8px 28px rgba(80, 60, 220, 0.45)",
          maxWidth: "calc(100vw - 110px)",
          whiteSpace: "nowrap",
          overflow: "hidden",
        }}
      >
        <PlatformIcon platform="discord" size={18} />
        <span className="vs-discord-label">JOIN </span>DISCORD
      </button>
    </>
  );
}
