import { NextRequest, NextResponse } from "next/server";
import { getKvStore } from "@/lib/server/store";
import { ipGate } from "@/lib/server/rate-limit";
import { followerCount, USERNAME_RE } from "@/lib/follows";

export const runtime = "nodejs";

/**
 * GET /api/follows/count?username=<name> — public follower count for a
 * page (honest social proof: distinct wallets following it).
 * Response: { username, followers }
 *
 * Per-IP gate (audit M9): 120/hr, mirroring the follows write gate —
 * the count is 1 store command per request, attacker-paced without it.
 */
export async function GET(req: NextRequest) {
  const gated = await ipGate(
    req,
    "follows-count",
    "IP_RATE_LIMIT_FOLLOWS_COUNT",
    120,
    "too many follower-count requests from this network — try again later",
    { failOpenRead: true },
  );
  if (gated) return gated;
  const name = (req.nextUrl.searchParams.get("username") ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(name)) {
    return NextResponse.json({ error: "invalid username" }, { status: 400 });
  }
  try {
    const followers = await followerCount(getKvStore(), name);
    return NextResponse.json({ username: name, followers });
  } catch (err) {
    console.error("[follows/count] failed:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "could not load the follower count" }, { status: 503 });
  }
}
