import { NextRequest, NextResponse } from "next/server";
import { readChainStats } from "@/lib/server/chain-stats-read";
import { publicCacheControl } from "@/lib/server/public-cache";

export const runtime = "nodejs";

/**
 * GET /api/chain/stats -> { pages, tips, purchases, x402 } (number|null each)
 * Counting + 15-min cache + fail-soft live in chain-stats-read.ts, shared
 * with homepage SSR. Plain reads CDN-cache 60s; fresh/nulls never cached.
 */
export async function GET(req: NextRequest) {
  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  const data = await readChainStats({ fresh });
  const allNull = data.pages === null && data.tips === null && data.purchases === null && data.x402 === null;
  const headers = {
    "cache-control": fresh || allNull
      ? "no-cache, no-store, must-revalidate"
      : publicCacheControl(60, 900),
  };
  return NextResponse.json(data, { headers });
}
