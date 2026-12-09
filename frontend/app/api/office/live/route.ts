import { NextRequest, NextResponse } from "next/server";
import { getSharedFeed } from "@/lib/server/office-feed-cache";
import { ipGate } from "@/lib/server/rate-limit";
import { refreshOfficeLive, unavailableOfficeLive } from "@/lib/server/office-live";

export const runtime = "nodejs";

/**
 * GET /api/office/live — live Hedera numbers for the homepage office embed.
 *
 * 60-second KV-shared cache (G7, same pattern as the other office feeds):
 * a cold instance reuses the warm entry instead of re-paying the mirror
 * fan-out, and the response carries `x-office-cache` (`kv` / `fresh` /
 * `stale`). Fail-soft: ANY error returns 200 { live: false, ... } —
 * never a 500 — so the embed shows the honest "Live data unavailable"
 * state instead of invented numbers.
 *
 * Stale, never live (Dec 9 2026 honest-live fix — mirrors the roster
 * pattern): when a refresh fails and a cached entry exists, the entry
 * ships marked { live: false, stale: true } with its ORIGINAL checkedAt
 * — the numbers are the last good read, labeled stale in the UI, never
 * presented as live. The cache is served stale for at most MAX_STALE_MS
 * past the last good fetch; past that the route answers the honest
 * unavailable payload (live: false, stale: false, all nulls) instead of
 * an arbitrarily old snapshot. A failed refresh NEVER returns live: true.
 *
 * Feed polls are unattended, so per-IP floods are bounded (G17): 120/hr
 * per route leaves headroom for the 60s poll across tabs.
 */
const CACHE_TTL_MS = 60_000;
/** Max age of a cached entry served as stale after a failed refresh. */
const MAX_STALE_MS = 10 * 60_000;

export async function GET(req: NextRequest) {
  const gated = await ipGate(
    req,
    "office-live",
    "IP_RATE_LIMIT_OFFICE_FEED",
    120,
    "too many office feed requests from this network — try again in a moment",
  );
  if (gated) return gated;
  try {
    const { data, source } = await getSharedFeed({
      key: "office:feed:live",
      ttlMs: CACHE_TTL_MS,
      staleTtlMs: MAX_STALE_MS,
      refresh: () => refreshOfficeLive(fetch),
    });
    // A "stale" source means the refresh failed and the last good entry
    // shipped instead: the numbers are the last good read, honestly
    // labeled, never presented as live.
    const body = source === "stale" ? { ...data, live: false, stale: true } : data;
    return NextResponse.json(body, {
      headers: {
        "Cache-Control": "public, max-age=60",
        "x-office-cache": source,
      },
    });
  } catch {
    return NextResponse.json(unavailableOfficeLive());
  }
}
