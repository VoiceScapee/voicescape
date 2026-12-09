import { NextResponse } from "next/server";
import { refreshContractWatch, unavailableContractWatch } from "@/lib/server/contract-watch";

export const runtime = "nodejs";

/**
 * GET /api/office/contracts — live renewal status for the Registry and
 * Tips contracts, read from the official Hedera mirror node.
 *
 * 60-second module-level in-memory cache ($0) + in-flight dedupe, the
 * same pattern as /api/office/live. Fail-soft: ANY error returns
 * 200 { live: false, ... } — never a 500 — so the embed shows the
 * honest "renewal status unavailable" state instead of invented
 * numbers. Unlike /api/office/live, a failed refresh never serves the
 * stale cache as if it were live: a renewal status is only useful
 * fresh, and the embed keeps its last good state on its own.
 *
 * Response: { live, checkedAt, registry, tips, overallStatus, summary }
 * where each contract carries its live expiration_timestamp (ISO +
 * unix seconds + "Mar 9, 2027" display), balance in HBAR, whether the
 * balance covers the next ~$0.026 renewal fee, days to expiry, and a
 * plain-English status ("ok" | "watch" | "urgent" | "expired" |
 * "unknown"). Read-only public data. No keys, no HBAR movement.
 */
const CACHE_TTL_MS = 60_000;

let cache: { at: number; data: Awaited<ReturnType<typeof refreshContractWatch>> } | null = null;
let inFlight: Promise<Awaited<ReturnType<typeof refreshContractWatch>>> | null = null;

export async function GET() {
  const fresh = cache && Date.now() - cache.at < CACHE_TTL_MS;
  if (fresh && cache) return NextResponse.json(cache.data);
  try {
    if (!inFlight) {
      inFlight = (async () => {
        try {
          return await refreshContractWatch(fetch);
        } finally {
          inFlight = null;
        }
      })();
    }
    const data = await inFlight;
    cache = { at: Date.now(), data };
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(unavailableContractWatch());
  }
}
