import { NextRequest, NextResponse } from "next/server";
import { readChainStats } from "@/lib/server/chain-stats-read";

export const runtime = "nodejs";

/**
 * GET /api/chain/stats → { pages, tips, purchases, x402 } (number|null each)
 *
 * Live community-pulse numbers for the landing page, read straight from the
 * official Hedera mainnet mirror node (proven Hedera-native path) — see
 * lib/server/chain-stats.ts for the counting logic — plus the recorded
 * x402 payments from the same KV store the verify and award paths read.
 *
 * The counting + 15-minute cache + fail-soft contract live in
 * lib/server/chain-stats-read.ts (shared with the homepage SSR shell, so
 * the shell and this route can never disagree); this handler only owns
 * the HTTP shape and the ?fresh=1 bypass.
 *
 * The payment-rails card derives its rows from these lanes:
 * direct = tips + purchases, total = direct + x402.
 *
 * Fail-soft by design: ANY mirror error (network, HTTP, parse, timeout)
 * returns 200 with all lanes null — never a 500 — so the landing page
 * hides the stat strips instead of showing invented numbers. When a
 * stale cache entry exists and a refresh fails, the stale entry ships
 * rather than nulls. A directory-cache miss nulls ONLY the x402 lane;
 * the mirror lanes still count.
 */

export async function GET(req: NextRequest) {
  // ?fresh=1 — force a live mirror sweep: skip the 15-minute
  // in-memory cache read, never serve the retained stale entry on
  // failure, and answer no-store. The desk's GET endpoint passes this
  // through on its self-fetch (2026-12-09).
  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  const headers = fresh
    ? { "cache-control": "no-cache, no-store, must-revalidate" }
    : undefined;
  const data = await readChainStats({ fresh });
  // A fresh read that failed returns the null payload (never stale);
  // a normal read returns the live data, the cache, or the stale entry.
  // The null payload is the honest "unknown" — never a 500.
  return NextResponse.json(data, headers ? { headers } : undefined);
}
