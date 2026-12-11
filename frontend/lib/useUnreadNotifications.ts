/**
 * useUnreadNotifications — the ONE real unread-count source for nav
 * badges (C3, Dec 5 2026).
 *
 * There is no server-side unread endpoint: /api/notifications returns
 * the notification list (TipSent events from the Hedera mirror node
 * plus social events from the KV inbox) and unread is derived
 * client-side as "newer than the last-seen timestamp stored in
 * localStorage" — the exact pattern NotificationBell already shipped.
 * This hook extracts that logic so the More-sheet badge and the bell
 * can never disagree. A badge with no source would be vapor; this one
 * reads the same live list the bell reads.
 *
 * No wallet connected → unread is 0 and no badge renders (honest: we
 * cannot know what an anonymous visitor hasn't seen). A fetch failure
 * keeps the previous count, never a guessed number.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { startVisiblePoll } from "@/lib/visible-poll";

export type UnreadNotification = {
  type?: string;
  txId?: string;
  id?: string;
  timestamp?: string;
  tsMs?: number;
  /** Tip rows (mirror node): sender + amount. */
  from?: string;
  amountHbar?: string;
  /** Social rows (KV inbox): display copy + deep link. */
  title?: string;
  body?: string;
  url?: string;
};

/** Epoch ms for any notification row (tips carry mirror-node timestamp strings). */
export function tsMsOf(n: UnreadNotification): number {
  if (typeof n.tsMs === "number") return n.tsMs;
  return Math.round(parseFloat(n.timestamp ?? "0") * 1000);
}

/** Pure count: notifications newer than lastSeenMs. Unit-tested. */
export function countUnread(notifications: UnreadNotification[], lastSeenMs: number): number {
  return notifications.filter((n) => tsMsOf(n) > lastSeenMs).length;
}

/** Normalize a wallet account id (0.0.x or 0x...) to the EVM form the
 *  notifications API wants, or null when it isn't an address. */
export function toEvmAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const trimmed = address.trim();
  const m = /^0\.0\.(\d+)$/.exec(trimmed);
  if (m) {
    try {
      return ("0x" + BigInt(m[1]).toString(16).padStart(40, "0")).toLowerCase();
    } catch {
      return null;
    }
  }
  return /^0x[0-9a-fA-F]{40}$/.test(trimmed) ? trimmed.toLowerCase() : null;
}

export function lastSeenStorageKey(evmAddress: string): string {
  return `vs-notif-seen-${evmAddress}`;
}

/** Read the stored last-seen epoch ms (0 = never seen). Legacy values
 *  stored as mirror-node seconds are converted. */
export function readLastSeenMs(evmAddress: string): number {
  try {
    const raw = localStorage.getItem(lastSeenStorageKey(evmAddress)) ?? "0";
    const n = Number(raw);
    if (!Number.isFinite(n)) return 0;
    return raw.includes(".") && n < 1e13 ? n * 1000 : n;
  } catch {
    return 0;
  }
}

export function useUnreadNotifications(address: string | null | undefined): {
  unread: number;
  /** Latest notifications (newest first, as /api/notifications returns
   *  them) — the More sheet renders these, so the badge dot is always
   *  one tap from the real list. Empty when signed out or on fetch
   *  failure (never invented). */
  notifications: UnreadNotification[];
  /** Mark everything currently known as seen (call when the user opens
   *  the notifications surface). */
  markSeen: () => void;
} {
  const evmAddress = toEvmAddress(address);
  const [unread, setUnread] = useState(0);
  const [notifications, setNotifications] = useState<UnreadNotification[]>([]);
  const [latestTsMs, setLatestTsMs] = useState(0);

  useEffect(() => {
    if (!evmAddress) {
      setUnread(0);
      setNotifications([]);
      return;
    }
    let cancelled = false;
    const fetchNotifs = async () => {
      try {
        const res = await fetch(`/api/notifications?address=${evmAddress}`);
        const data = await res.json();
        if (cancelled) return;
        const notifs = (data.notifications || []) as UnreadNotification[];
        setNotifications(notifs);
        const latest = notifs.length > 0 ? Math.max(...notifs.map(tsMsOf)) : 0;
        setLatestTsMs(latest);
        setUnread(countUnread(notifs, readLastSeenMs(evmAddress)));
      } catch {
        // Keep the previous count — a failed poll is not zero unread.
      }
    };
    // 60s cadence kept; paused while hidden (Dec 11 2026 cost diet).
    const stop = startVisiblePoll(fetchNotifs, 60_000, { immediate: true });
    return () => {
      cancelled = true;
      stop();
    };
  }, [evmAddress]);

  const markSeen = useCallback(() => {
    if (!evmAddress) return;
    if (latestTsMs > 0) {
      try {
        localStorage.setItem(lastSeenStorageKey(evmAddress), String(latestTsMs));
      } catch {
        /* private-mode — badge just stays */
      }
    }
    setUnread(0);
  }, [evmAddress, latestTsMs]);

  return { unread, notifications, markSeen };
}
