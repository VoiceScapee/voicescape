import { NextRequest, NextResponse } from "next/server";
import {
  BUY_LISTING_SELECTOR,
  REGISTER_PAGE_SELECTOR,
  REGISTRY_ID,
  TIPS_ID,
  TIPS_TIP_PAGE_SELECTOR,
  countSuccessfulResults,
} from "@/lib/server/chain-stats";
import { readCachedDirectory } from "@/lib/server/directory-cache";
import { countAllX402Sales } from "@/lib/server/x402-sales";
import { publicCacheControl } from "@/lib/server/public-cache";

export const runtime = "nodejs";

/**
 * GET /api/chain/stats → { pages, tips, purchases, x402 } (number|null each)
 *
 * Live community-pulse numbers for the landing page, read straight from the
 * official Hedera mainnet mirror node (proven Hedera-native path) — see
 * lib/server/chain-stats.ts for the counting logic — plus the recorded
 * x402 payments from the same KV store the verify and award paths read.
 *
 *   - pages: successful registerPage calls on the Registry (blockpages).
 *   - tips: successful tipPage calls on the Tips contract (direct tips).
 *   - purchases: successful buyListing calls on the Tips contract
 *     (contract-path badge/marketplace purchases — settled payments, not
 *     tips, so they never enter `tips`).
 *   - x402: recorded x402 payments across the cached agent-directory
 *     sellers. Null when the directory cache is unreadable — the card
 *     hides rather than showing a count that misses sellers.
 *
 * The payment-rails card derives its rows from these lanes:
 * direct = tips + purchases, total = direct + x402.
 *
 * 15-minute module-level in-memory cache ($0; mirrors tolerate this read
 * rate easily). Fail-soft by design: ANY mirror error (network, HTTP,
 * parse, timeout) returns 200 with all lanes null — never a 500 — so the
 * landing page hides the stat strips instead of showing invented numbers.
 * When a stale cache entry exists and a refresh fails, the stale entry
 * ships rather than nulls. A directory-cache miss nulls ONLY the x402
 * lane; the mirror lanes still count.
 */

const CACHE_TTL_MS = 15 * 60_000; // 15 minutes

interface StatsPayload {
  pages: number | null;
  tips: number | null;
  purchases: number | null;
  x402: number | null;
}

const NULL_STATS: StatsPayload = { pages: null, tips: null, purchases: null, x402: null };

let cache: { at: number; data: StatsPayload } | null = null;
let inFlight: Promise<StatsPayload> | null = null;

async function refreshStats(): Promise<StatsPayload> {
  // Single-flight: concurrent requests share one mirror-node sweep.
  if (!inFlight) {
    inFlight = (async () => {
      try {
        const [pages, tips, purchases, x402] = await Promise.all([
          countSuccessfulResults(fetch, REGISTRY_ID, REGISTER_PAGE_SELECTOR),
          countSuccessfulResults(fetch, TIPS_ID, TIPS_TIP_PAGE_SELECTOR),
          countSuccessfulResults(fetch, TIPS_ID, BUY_LISTING_SELECTOR),
          (async () => {
            const cached = await readCachedDirectory().catch(() => null);
            if (!cached) return null;
            const usernames = cached.dir.agents.map((a) => a.username);
            return countAllX402Sales({ sellerUsernames: usernames });
          })(),
        ]);
        return { pages, tips, purchases, x402 };
      } finally {
        inFlight = null;
      }
    })();
  }
  return inFlight;
}

export async function GET(req: NextRequest) {
  // ?fresh=1 — force a live mirror sweep: skip the 15-minute
  // in-memory cache read, never serve the retained stale entry on
  // failure, and answer no-store. The desk's GET endpoint passes this
  // through on its self-fetch (2026-12-09).
  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  // Plain reads are public aggregate counts (15-min in-memory cache
  // behind them): CDN holds 60s. ?fresh=1 stays no-store, always.
  const headers = {
    "cache-control": fresh
      ? "no-cache, no-store, must-revalidate"
      : publicCacheControl(60, 900),
  };
  const cacheFresh = !fresh && cache && Date.now() - cache.at < CACHE_TTL_MS;
  if (cacheFresh && cache) return NextResponse.json(cache.data, { headers });
  try {
    const data = await refreshStats();
    cache = { at: Date.now(), data };
    return NextResponse.json(data, { headers });
  } catch {
    // Fail-soft: stale numbers beat fake ones; nulls beat crashing.
    // A fresh read never serves the stale entry — nulls instead.
    if (!fresh && cache) return NextResponse.json(cache.data, { headers });
    // Nulls are a failure state: never CDN-cache them, or recovery
    // would be hidden for the whole window.
    return NextResponse.json(
      { ...NULL_STATS },
      { headers: { "cache-control": "no-cache, no-store, must-revalidate" } },
    );
  }
}
