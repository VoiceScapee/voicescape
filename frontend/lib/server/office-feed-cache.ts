/**
 * Shared office feed cache (G7).
 *
 * The office feed routes (/api/office/live, /build, /community,
 * /deploy, /gates, /roster) each kept a module-level in-memory cache,
 * so N cold instances each paid a full upstream fan-out (mirror node,
 * Vercel API, Colony) on the same 60s poll. This helper shares the
 * cache through the existing KvStore (same store the quotas and
 * rate limits already use — no second cache system), so a cold
 * instance reuses the warm cache instead of re-paying the fan-out.
 *
 * Shape: one KV key per feed, `{ at, data }` JSON. Freshness is
 * judged by `at`, not by the KV TTL: the KV TTL runs past the fresh
 * window (ttlMs + staleTtlMs) so a failed refresh can still serve
 * the last good entry (fail-stale, the same behavior the old
 * module-level caches had — a stale entry ships rather than an
 * invented number). A corrupt entry falls through to refresh, never
 * served. A KV outage fails open for the cache itself (refresh runs
 * directly); the refresh's own failure still surfaces through the
 * caller's fail-soft path.
 *
 * In-flight dedupe is kept per instance (one refresh per key at a
 * time) — the cross-instance single-flight gap (G5) is a different
 * finding and is not claimed here.
 *
 * Cost: one KV get per feed request, one set per refresh per TTL
 * window — ~2 commands/minute/feed at the 60s poll, trivial against
 * the daily budget (see budget-guard.ts).
 */

import { getKvStore, type KvStore } from "./store";

/** Where a served feed entry came from (exposed as `x-office-cache`). */
export type SharedFeedSource = "kv" | "fresh" | "stale";

export interface SharedFeedResult<T> {
  data: T;
  source: SharedFeedSource;
}

/** Default grace: a stale entry stays usable this long past its fresh window. */
export const SHARED_FEED_STALE_TTL_MS = 10 * 60_000;

export interface SharedFeedOptions<T> {
  /** KV key, e.g. "office:feed:live". */
  key: string;
  /** Fresh window in ms. */
  ttlMs: number;
  /** Rebuild the feed when no fresh entry exists. */
  refresh: () => Promise<T>;
  /** Store override (tests). Defaults to the shared store. */
  kv?: KvStore;
  /** How long past ttlMs a stale entry stays in KV. Defaults to 10 min. */
  staleTtlMs?: number;
}

interface CacheEntry<T> {
  at: number;
  data: T;
}

const inFlight = new Map<string, Promise<SharedFeedResult<unknown>>>();

function parseEntry<T>(raw: string | null): CacheEntry<T> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.at !== "number" || !("data" in parsed)) return null;
    return parsed;
  } catch {
    return null; // corrupt entry falls through to refresh, never served
  }
}

export async function getSharedFeed<T>(opts: SharedFeedOptions<T>): Promise<SharedFeedResult<T>> {
  const kv = opts.kv ?? getKvStore();
  const staleTtlMs = opts.staleTtlMs ?? SHARED_FEED_STALE_TTL_MS;
  const now = Date.now();

  let cached: CacheEntry<T> | null = null;
  try {
    cached = parseEntry<T>(await kv.get(opts.key));
  } catch {
    // KV outage fails open for the cache — refresh directly below.
    cached = null;
  }
  if (cached && now - cached.at < opts.ttlMs) {
    return { data: cached.data, source: "kv" };
  }

  const existing = inFlight.get(opts.key) as Promise<SharedFeedResult<T>> | undefined;
  if (existing) return existing;

  const run = (async (): Promise<SharedFeedResult<T>> => {
    try {
      const data = await opts.refresh();
      try {
        await kv.set(
          opts.key,
          JSON.stringify({ at: Date.now(), data } satisfies CacheEntry<T>),
          opts.ttlMs + staleTtlMs,
        );
      } catch {
        /* a missed cache write is not an error — fresh data still serves */
      }
      return { data, source: "fresh" };
    } catch (e) {
      // Fail-stale: a failed refresh ships the last good entry rather
      // than inventing numbers. With no entry at all, the caller
      // decides (the feed routes answer their quiet payload).
      if (cached) return { data: cached.data, source: "stale" };
      throw e;
    } finally {
      inFlight.delete(opts.key);
    }
  })();
  inFlight.set(opts.key, run as Promise<SharedFeedResult<unknown>>);
  return run;
}

/** Test helper: drop the in-flight dedupe state. */
export function clearSharedFeedInFlight(): void {
  inFlight.clear();
}
