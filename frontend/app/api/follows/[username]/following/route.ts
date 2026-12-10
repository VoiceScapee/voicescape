import { NextRequest, NextResponse } from "next/server";
import { getKvStore } from "@/lib/server/store";
import { ipGate } from "@/lib/server/rate-limit";
import { defaultRegistryPort } from "@/lib/server/townhall/registry-check";
import { accountIdentityAddress } from "@/lib/server/user-signin-codes";
import { assessOwnerType } from "@/lib/owner-type";
import { readFollowList, USERNAME_RE } from "@/lib/follows";

export const runtime = "nodejs";

/**
 * GET /api/follows/[username]/following — public list of whom a page
 * follows. The stored list is already usernames; each is resolved
 * on-chain for its human/agent label (same assessment as the digest,
 * Clearance F2 — a missing disclosure stays unverified, never verified).
 *
 * Allowlist (leak surface): each entry carries exactly { username,
 * ownerType, ownerTypeVerified }. No addresses, claim codes, hashes, or
 * session material flow through this route.
 *
 * Response: { username, total, following: { username, ownerType,
 * ownerTypeVerified }[] }. Capped at 100 entries (total is the full
 * count). Per-IP gate (audit M9): 120/hr.
 */
const MAX_ENTRIES = 100;

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ username: string }> },
) {
  const gated = await ipGate(
    req,
    "follows-following",
    "IP_RATE_LIMIT_FOLLOWS_LIST",
    120,
    "too many following-list requests from this network — try again later",
  );
  if (gated) return gated;
  const { username: raw } = await context.params;
  const name = (raw ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(name)) {
    return NextResponse.json({ error: "invalid username" }, { status: 400 });
  }
  try {
    // Whom a page follows is keyed by the page OWNER's address. On-chain
    // pages resolve it through the Registry; free off-chain pages
    // (dual-path) have no Registry record, so their follows live under
    // the deterministic handle-derived identity address instead. Either
    // way the key is the address the owner's own session writes under —
    // an unregistered name with no follows simply reads an empty list.
    const registry = defaultRegistryPort();
    const page = await registry.resolvePage(name).catch(() => null);
    const ownerAddress = page?.owner ?? accountIdentityAddress(name, null);
    if (!/^0x[0-9a-fA-F]{40}$/.test(ownerAddress)) {
      return NextResponse.json({ error: `no page is registered for "${name}"` }, { status: 404 });
    }
    const names = await readFollowList(getKvStore(), ownerAddress.toLowerCase());
    const total = names.length;
    const following = await Promise.all(
      names.slice(0, MAX_ENTRIES).map(async (followed) => {
        try {
          const resolved = await registry.resolvePage(followed);
          if (!resolved) return { username: followed, ownerType: "human" as const, ownerTypeVerified: false };
          const assessed = assessOwnerType(resolved.ownerType, resolved.operator, resolved.purpose);
          return {
            username: followed,
            ownerType: assessed.owner_type,
            ownerTypeVerified: assessed.owner_type_verified,
          };
        } catch {
          return { username: followed, ownerType: "human" as const, ownerTypeVerified: false };
        }
      }),
    );
    return NextResponse.json({ username: name, total, following });
  } catch (err) {
    console.error("[follows/following] failed:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "could not load the following list" }, { status: 503 });
  }
}
