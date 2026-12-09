import { NextResponse } from "next/server";
import { refreshOfficeLive, unavailableOfficeLive } from "@/lib/server/office-live";

export const runtime = "nodejs";

/**
 * GET /api/office/live — live Hedera numbers for the homepage office embed.
 *
 * 60-second module-level in-memory cache ($0). Fail-soft: ANY error returns
 * 200 { live: false, ... } — never a 500 — so the embed shows the honest
 * "Live data unavailable" state instead of invented numbers.
 *
 * Stale, never live (Dec 9 2026 honest-live fix — mirrors the roster
 * pattern): when a refresh fails and a cached entry exists, the entry
 * ships marked { live: false, stale: true } with its ORIGINAL checkedAt
 * — the numbers are the last good read, labeled stale in the UI, never
 * presented as live. The cache is served stale for at most MAX_STALE_MS
 * past the last good fetch; past that the route answers the honest
 * unavailable payload (live: false, stale: false, all nulls) instead of
 * an arbitrarily old snapshot. A failed refresh NEVER returns live: true.
 */
const CACHE_TTL_MS = 60_000;
/** Max age of a cached entry served as stale after a failed refresh. */
const MAX_STALE_MS = 10 * 60_000;

let cache: { at: number; data: Awaited<ReturnType<typeof refreshOfficeLive>> } | null = null;
let inFlight: Promise<Awaited<ReturnType<typeof refreshOfficeLive>>> | null = null;

export async function GET() {
  const fresh = cache && Date.now() - cache.at < CACHE_TTL_MS;
  if (fresh && cache) return NextResponse.json(cache.data);
  try {
    if (!inFlight) {
      inFlight = (async () => {
        try {
          return await refreshOfficeLive(fetch);
        } finally {
          inFlight = null;
        }
      })();
    }
    const data = await inFlight;
    cache = { at: Date.now(), data };
    return NextResponse.json(data);
  } catch {
    if (cache && Date.now() - cache.at < MAX_STALE_MS) {
      // Last good numbers, honestly labeled: live is false, stale is
      // true, checkedAt is when they were actually read.
      return NextResponse.json({ ...cache.data, live: false, stale: true });
    }
    return NextResponse.json(unavailableOfficeLive());
  }
}
