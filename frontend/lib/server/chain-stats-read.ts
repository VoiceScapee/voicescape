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

/**
 * The one shared chain-stats read (G3, Dec 10 2026).
 *
 * Moved verbatim out of GET /api/chain/stats so the homepage SSR shell
 * reads the same numbers from the same source — the live stats read the
 * route serves — instead of inventing a second data source. The route
 * is now a thin wrapper over this; the homepage server component calls
 * it directly (no self-fetch at render time).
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
 * 15-minute module-level in-memory cache ($0; mirrors tolerate this read
 * rate easily). Fail-soft by design: NEVER throws — any mirror error
 * (network, HTTP, parse, timeout) returns the stale entry when one
 * exists, else all lanes null — so the homepage shell hides the stat
 * strips instead of showing invented numbers, exactly like the route.
 * A directory-cache miss nulls ONLY the x402 lane; the mirror lanes
 * still count. `fresh: true` skips the cache read and never serves the
 * retained stale entry on failure (the route's ?fresh=1 path).
 */

export interface ChainStatsPayload {
  pages: number | null;
  tips: number | null;
  purchases: number | null;
  x402: number | null;
}

export const NULL_CHAIN_STATS: ChainStatsPayload = {
  pages: null,
  tips: null,
  purchases: null,
  x402: null,
};

const CACHE_TTL_MS = 15 * 60_000; // 15 minutes

let cache: { at: number; data: ChainStatsPayload } | null = null;
let inFlight: Promise<ChainStatsPayload> | null = null;

async function refreshStats(): Promise<ChainStatsPayload> {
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

export async function readChainStats(
  opts: { fresh?: boolean } = {},
): Promise<ChainStatsPayload> {
  const fresh = opts.fresh === true;
  const cacheFresh = !fresh && cache && Date.now() - cache.at < CACHE_TTL_MS;
  if (cacheFresh && cache) return cache.data;
  try {
    const data = await refreshStats();
    cache = { at: Date.now(), data };
    return data;
  } catch {
    // Fail-soft: stale numbers beat fake ones; nulls beat crashing.
    // A fresh read never serves the stale entry — nulls instead.
    if (!fresh && cache) return cache.data;
    return { ...NULL_CHAIN_STATS };
  }
}
