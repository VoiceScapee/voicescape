/**
 * Shared KV read for the agent directory cache — one reader for both
 * GET /api/agents/directory and the server-rendered /agents page, so
 * the two can never drift apart about what "the cached directory" is.
 *
 * The cached value is the canonical build ({v: 2, storedAt, dir}),
 * written by the directory route; readers validate the shape before
 * trusting it. Freshness policy lives with each reader: the API route
 * serves <15min as fresh and <24h as explicit `stale: true` fallback;
 * the /agents server page serves anything inside the 24h retain window
 * (its ISR revalidate is 900s, and a stale list beats "Loading…" —
 * the client still refreshes from the API after mount).
 */
import { getKvStore } from "./store";
import type { DirectoryResponse } from "./agents-directory";

/** Shared cache key for the canonical directory build. */
export const DIRECTORY_CACHE_KEY = "agents:directory:v2";
/** How long a cached build is RETAINED for serving after its freshness
 *  window lapses. A build older than this is never served. */
export const DIRECTORY_CACHE_RETAIN_MS = 24 * 60 * 60_000;

export interface CachedDirectory {
  v: 2;
  storedAt: number;
  dir: DirectoryResponse;
}

export function parseCachedDirectory(raw: string | null): CachedDirectory | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CachedDirectory;
    if (parsed?.v !== 2 || typeof parsed.storedAt !== "number" || !parsed.dir) return null;
    if (!Array.isArray(parsed.dir.agents)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Read the cached directory build. Fail-open: a broken cache returns
 * null and the caller falls back (live build for the API route,
 * client fetch for the /agents page) — a cache failure must never take
 * the directory offline.
 */
export async function readCachedDirectory(): Promise<CachedDirectory | null> {
  try {
    return parseCachedDirectory(await getKvStore().get(DIRECTORY_CACHE_KEY));
  } catch {
    return null;
  }
}
