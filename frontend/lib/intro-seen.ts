/**
 * "New replies" seen-markers for intros — client-side, per reader, in
 * localStorage (not sessionStorage, not the server).
 *
 * Visitors are usually signed out, so there is no account to hang
 * server-side read state on, and "since your last visit" spans visits,
 * so tab-scoped storage is the wrong lifetime. Stored data is handles +
 * timestamps only — no PII, no account, no cross-device sync: "new" is
 * counted on this device.
 *
 * Marking seen: opening /intros/[handle] marks that intro seen at its
 * newest reply. Visiting the board alone marks nothing seen. A thread
 * with no marker yet shows no badge — with no last visit there is no
 * baseline to count "new" against, so the badge stays silent until the
 * reader has opened the thread once.
 */

export type IntroSeenMarker = {
  /** ISO timestamp of the newest reply the reader had seen. */
  lastSeenReplyAt: string;
  /** Reply count the reader had seen. */
  lastSeenCount: number;
};

export const INTRO_SEEN_KEY_PREFIX = "voicescape:intro-seen:";

export function introSeenKey(handle: string): string {
  return `${INTRO_SEEN_KEY_PREFIX}${handle}`;
}

type MinimalStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function browserStorage(): MinimalStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readSeenMarker(
  handle: string,
  storage: MinimalStorage | null = browserStorage(),
): IntroSeenMarker | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(introSeenKey(handle));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<IntroSeenMarker>;
    if (
      typeof parsed.lastSeenReplyAt !== "string" ||
      typeof parsed.lastSeenCount !== "number"
    ) {
      return null;
    }
    return {
      lastSeenReplyAt: parsed.lastSeenReplyAt,
      lastSeenCount: parsed.lastSeenCount,
    };
  } catch {
    return null;
  }
}

export function markIntroSeen(
  handle: string,
  args: { replies: Array<{ created_at: string }>; createdAt: string },
  storage: MinimalStorage | null = browserStorage(),
): void {
  if (!storage) return;
  const newest = args.replies.reduce<string | null>(
    (acc, r) => (acc === null || r.created_at > acc ? r.created_at : acc),
    null,
  );
  const marker: IntroSeenMarker = {
    lastSeenReplyAt: newest ?? args.createdAt,
    lastSeenCount: args.replies.length,
  };
  try {
    storage.setItem(introSeenKey(handle), JSON.stringify(marker));
  } catch {
    // Private mode etc. — the badge just never appears for this visit.
  }
}

/**
 * How many replies are new since the marker. Replies newer than the
 * marker's timestamp count; when timestamps tie but the count grew, the
 * count difference counts instead (clock ties must not hide a reply).
 * No marker → 0: no baseline, no badge.
 */
export function countNewReplies(
  replies: Array<{ created_at: string }>,
  marker: IntroSeenMarker | null,
): number {
  if (!marker) return 0;
  const byTime = replies.filter(
    (r) => r.created_at > marker.lastSeenReplyAt,
  ).length;
  if (byTime > 0) return byTime;
  return Math.max(0, replies.length - marker.lastSeenCount);
}
