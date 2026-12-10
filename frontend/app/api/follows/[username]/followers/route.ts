import { NextRequest, NextResponse } from "next/server";
import { getKvStore } from "@/lib/server/store";
import { ipGate } from "@/lib/server/rate-limit";
import {
  readFollowerWallets,
  toPublicFollowEntry,
  USERNAME_RE,
} from "@/lib/follows";
import { resolvePageForOwner } from "@/lib/registry-reverse";

export const runtime = "nodejs";

/**
 * GET /api/follows/[username]/followers — public list of who follows a
 * page. The stored follower list is wallet addresses; each is resolved
 * to its blockpage name via the on-chain Registry (same reverse lookup
 * as G6) — a follower with no page shows as a shortened address.
 *
 * Allowlist (leak surface): each entry carries exactly { username,
 * ownerType, label }. Full wallet addresses are NEVER served, and no
 * claim codes, hashes, or session material ever flow through this
 * route — the rows it reads are follower wallets only.
 *
 * Response: { username, total, followers: PublicFollowEntry[] }.
 * The list is capped at 100 entries per page (total is the full count).
 * Per-IP gate (audit M9): 120/hr, mirroring the follows count route.
 */
const MAX_ENTRIES = 100;

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ username: string }> },
) {
  const gated = await ipGate(
    req,
    "follows-followers",
    "IP_RATE_LIMIT_FOLLOWS_LIST",
    120,
    "too many follower-list requests from this network — try again later",
  );
  if (gated) return gated;
  const { username: raw } = await context.params;
  const name = (raw ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(name)) {
    return NextResponse.json({ error: "invalid username" }, { status: 400 });
  }
  try {
    const wallets = await readFollowerWallets(getKvStore(), name);
    const total = wallets.length;
    // Name resolution is best-effort per wallet: one bad lookup must not
    // kill the whole list, and an unresolvable wallet still shows as a
    // shortened address rather than disappearing.
    const resolved = await Promise.all(
      wallets.slice(0, MAX_ENTRIES).map(async (wallet) => {
        try {
          const page = await resolvePageForOwner(wallet);
          return toPublicFollowEntry(wallet, page);
        } catch {
          return toPublicFollowEntry(wallet, null);
        }
      }),
    );
    return NextResponse.json({ username: name, total, followers: resolved });
  } catch (err) {
    console.error("[follows/followers] failed:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "could not load the follower list" }, { status: 503 });
  }
}
