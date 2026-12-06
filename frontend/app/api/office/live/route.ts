import { NextResponse } from "next/server";
import { refreshOfficeLive, unavailableOfficeLive } from "@/lib/server/office-live";

export const runtime = "nodejs";

/**
 * GET /api/office/live — live Hedera numbers for the homepage office embed.
 *
 * 60-second module-level in-memory cache ($0). Fail-soft: ANY error returns
 * 200 { live: false, ... } — never a 500 — so the embed shows the honest
 * "Live data unavailable" state instead of invented numbers. When a stale
 * cache entry exists and a refresh fails, the stale entry ships.
 */
const CACHE_TTL_MS = 60_000;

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
    if (cache) return NextResponse.json(cache.data);
    return NextResponse.json(unavailableOfficeLive());
  }
}
