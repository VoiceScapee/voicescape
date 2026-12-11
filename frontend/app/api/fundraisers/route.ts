import { NextResponse } from "next/server";
import { defaultFundraiserDeps, listFundraisers } from "@/lib/server/fundraisers";
import { publicCacheHeaders } from "@/lib/server/public-cache";

export const runtime = "nodejs";

/**
 * GET /api/fundraisers — public read.
 * 200 → { fundraisers: FundraiserEntry[] } (newest first)
 * 503 → { error, fundraisers: [] } when the board index itself could
 *   not be read — an outage must never render as "No fundraisers yet."
 *
 * Aggregates every creator funding goal into fundraiser-board cards:
 * goal record + owner address + all-time on-chain tips (mirror node).
 * Never 500s — per-entry failures skip that entry.
 */
export async function GET() {
  try {
    const { fundraisers, ok } = await listFundraisers(defaultFundraiserDeps());
    if (!ok) {
      return NextResponse.json(
        { error: "The fundraiser board could not be loaded — try again in a moment.", fundraisers: [] },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { fundraisers },
      { headers: publicCacheHeaders(30, 120) },
    );
  } catch {
    return NextResponse.json(
      { error: "The fundraiser board could not be loaded — try again in a moment.", fundraisers: [] },
      { status: 503 },
    );
  }
}
