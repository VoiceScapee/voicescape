/**
 * visible-poll — pause interval polling while the tab is hidden
 * (Vercel cost diet, Dec 11 2026).
 *
 * Background tabs were polling our API routes (and the mirror node)
 * at full cadence forever: every tick is a function invocation nobody
 * sees. `startVisiblePoll` wraps the usual `setInterval(fn, ms)`
 * pattern so that:
 *
 * - ticks are skipped while `document.hidden` (no network at all),
 * - returning to the foreground refreshes immediately IF at least
 *   one full interval elapsed since the last run (a quick tab-flip
 *   does not refetch data that is still fresh — that would defeat
 *   the diet), and
 * - the returned stop function clears the interval AND the
 *   visibility listener.
 *
 * Existing pollers that already hand-roll visibility handling
 * (NetworkPulse, HeartbeatBlock, townhall Presence, providers
 * app-update check) keep their own loops; this helper is for the
 * plain setInterval pollers.
 */

export interface VisibilityDocument {
  hidden: boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface VisiblePollOptions {
  /** Run once immediately on start (unless hidden). Default false —
   *  most callers already do their own initial load. */
  immediate?: boolean;
  /** Injectable document for tests; defaults to the global document
   *  when present. Pass null to disable visibility handling. */
  doc?: VisibilityDocument | null;
}

function defaultDoc(): VisibilityDocument | null {
  return typeof document === "undefined" ? null : document;
}

export function startVisiblePoll(
  fn: () => void | Promise<void>,
  intervalMs: number,
  opts: VisiblePollOptions = {},
): () => void {
  const doc = opts.doc === undefined ? defaultDoc() : opts.doc;
  let stopped = false;
  let lastRunAt: number | null = null;

  const run = () => {
    if (stopped) return;
    lastRunAt = Date.now();
    void fn();
  };

  if (opts.immediate && !(doc && doc.hidden)) run();

  const timer = setInterval(() => {
    if (doc && doc.hidden) return; // paused: no fetch from a hidden tab
    run();
  }, intervalMs);

  const onVisibility = () => {
    if (!doc || doc.hidden || stopped) return;
    // Immediate refresh on return — but only when the data is at
    // least one interval old, so flipping tabs doesn't refetch.
    if (lastRunAt === null || Date.now() - lastRunAt >= intervalMs) run();
  };
  doc?.addEventListener("visibilitychange", onVisibility);

  return () => {
    stopped = true;
    clearInterval(timer);
    doc?.removeEventListener("visibilitychange", onVisibility);
  };
}
