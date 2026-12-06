/**
 * App-update check (Dec 6 2026 wallet-persist fix, Investigator B).
 *
 * The stale-bundle trap: a tab opened before a deploy and resumed from
 * memory keeps running the OLD bundle indefinitely — no-store HTML,
 * hashed chunks and the cache-free service worker are all irrelevant to
 * a tab that never fetches. The old bundle's auto-sign loop can then
 * keep charging re-signs long after the fix shipped. There was no
 * version check, update prompt, or reload-on-return anywhere in the app.
 *
 * This module is the pure, unit-testable core: extract the build id from
 * HTML / the running document, decide whether a newer build exists, and
 * throttle checks. The hook + banner live in app/providers.tsx.
 *
 * Safety rules (enforced by the hook, not this module):
 * - Never auto-reload: the banner offers a reload on an explicit tap
 *   only, so a sign-in or publish in flight is never interrupted.
 * - Never touch the session: a reload re-reads localStorage, where the
 *   bearer token lives — reloading cannot sign the user out.
 * - No animation on the banner (reduced-motion safe by construction).
 * - Silent on any failure (offline, no build id in dev, aborted fetch):
 *   the next foreground return retries.
 */

/** Minimum time between update checks (foreground returns in between are free). */
export const APP_UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Pull the Next.js build id out of a fetched HTML document.
 *
 * App Router renders NO `__NEXT_DATA__` blob (verified against a real
 * production build: `.next/server/app/index.html` contains no
 * "buildId" string at all). The id lives in the RSC flight payload
 * instead, as the root object's `"b"` field — escaped inside a script
 * string, i.e. the raw HTML contains `\"P\":null,\"b\":\"<id>\"`. Match
 * that anchored root shape first (the `P` key makes a false positive
 * on some other `"b"` field near-impossible), then a loose `"b"` match,
 * then the legacy `"buildId"` form (Pages Router / __NEXT_DATA__).
 * Null when the document carries no build id (dev, unexpected HTML).
 */
export function extractBuildId(html: string): string | null {
  if (!html) return null;
  // Root flight payload: {\"P\":null,\"b\":\"<id>\",...} (escaped) or
  // {"P":null,"b":"<id>",...} (unescaped). Backslashes optional.
  let m = /\\?"P\\?":null,\\?"b\\?":\\?"([A-Za-z0-9_-]{8,})\\?"/.exec(html);
  if (m?.[1]) return m[1];
  // Loose flight "b" field (same escaping rules).
  m = /\\?"b\\?":\\?"([A-Za-z0-9_-]{8,})\\?"/.exec(html);
  if (m?.[1]) return m[1];
  // Legacy Pages Router __NEXT_DATA__ form.
  m = /"buildId"\s*:\s*"([^"]+)"/.exec(html);
  const id = m?.[1] ?? null;
  return id ? id : null;
}

/**
 * Read the build id of the bundle currently running in this document.
 * Tries the `__NEXT_DATA__` script tag first (Pages Router), then scans
 * the serialized document for the App Router flight payload
 * (`\"P\":null,\"b\":\"<id>\"` — see extractBuildId). Null when absent
 * (older HTML, test DOM without one).
 */
export function readCurrentBuildId(doc?: Document): string | null {
  try {
    const root = doc ?? (typeof document !== "undefined" ? document : null);
    if (!root) return null;
    const el = root.getElementById("__NEXT_DATA__");
    const text = el?.textContent;
    if (text) {
      try {
        const data = JSON.parse(text) as { buildId?: unknown };
        if (typeof data.buildId === "string" && data.buildId) return data.buildId;
      } catch {
        /* malformed blob — fall through to the flight scan */
      }
    }
    const html = root.documentElement?.outerHTML ?? "";
    return html ? extractBuildId(html) : null;
  } catch {
    return null;
  }
}

/**
 * True only when BOTH ids are known and differ. An unknown id on either
 * side is never an update — it is a dev page, a failed fetch, or an
 * unexpected document, and prompting there would be a false alarm.
 */
export function isNewerBuildAvailable(current: string | null, latest: string | null): boolean {
  if (!current || !latest) return false;
  return current !== latest;
}

/** Throttle: true when no check has run yet, or the interval elapsed. */
export function shouldCheckForUpdate(
  nowMs: number,
  lastCheckMs: number | null,
  intervalMs: number = APP_UPDATE_CHECK_INTERVAL_MS,
): boolean {
  if (lastCheckMs === null) return true;
  return nowMs - lastCheckMs >= intervalMs;
}
