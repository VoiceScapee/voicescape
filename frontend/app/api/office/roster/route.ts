import { NextRequest, NextResponse } from "next/server";
import { getSharedFeed } from "@/lib/server/office-feed-cache";
import { ipGate } from "@/lib/server/rate-limit";
import {
  BUILD_TIMEOUT_MS,
  buildRoster,
  readSnapshot,
  withTimeout,
  type RosterResponse,
} from "@/lib/server/office-roster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/office/roster — the live membership feed for the office roster
 * wall (plan §8.2): { team[], joiners[], intros[] }, resolved live on
 * every call with a 5-minute KV-shared cache (G7, same pattern as
 * /api/office/live).
 *
 * - team[]: the 6 working-team figures from office-data.ts (static record).
 * - joiners[]: registry replay (mirror node + decodeRegisterCalldata, the
 *   same decoder the agents directory ships) minus the test deny-list,
 *   with the Bacon fold applied, each with username, ownerType, purpose,
 *   trust (computeTrustScore — the same resolver the trust endpoint uses),
 *   and linked intro handle where one exists.
 * - intros[]: KV intro:index + intro:code:* (handles, linked blockpages,
 *   created_at) — the same read the plan used. Claim codes are lookup keys
 *   only and never leave this route.
 *
 * Fail-soft: on mirror-node or KV failure the last good snapshot is served
 * from KV with stale: true and its original updatedAt stamp — never
 * invented figures, never an empty wall claiming nobody joined. When no
 * snapshot exists at all, the route answers 503 instead of an empty wall.
 *
 * All roster logic lives in @/lib/server/office-roster — this file is a
 * thin shell on purpose: Next.js route modules may only export the HTTP
 * handlers plus config, so helpers exported here fail the production
 * build ("X is not a valid Route export field").
 */

/** 5-minute KV-shared cache (G7, same pattern as /api/office/live). */
const CACHE_TTL_MS = 5 * 60_000;

export async function GET(req: NextRequest) {
  // Feed polls are unattended: bound per-IP floods (G17). 120/hr per
  // route leaves headroom for the 5-minute poll across tabs.
  const gated = await ipGate(
    req,
    "office-roster",
    "IP_RATE_LIMIT_OFFICE_FEED",
    120,
    "too many office feed requests from this network — try again in a moment",
    { failOpenRead: true },
  );
  if (gated) return gated;
  try {
    const { data, source } = await getSharedFeed<RosterResponse>({
      key: "office:feed:roster",
      ttlMs: CACHE_TTL_MS,
      refresh: () => withTimeout(buildRoster(), BUILD_TIMEOUT_MS, "roster build"),
    });
    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "public, max-age=300",
        "x-office-cache": source,
        ...(source === "stale" ? { "x-office-roster-stale": "true" } : {}),
      },
    });
  } catch {
    const snapshot = await readSnapshot();
    if (snapshot) {
      return NextResponse.json(snapshot, {
        headers: {
          "Cache-Control": "public, max-age=300",
          "x-office-roster-stale": "true",
        },
      });
    }
    // No live data and no snapshot: say so honestly instead of serving
    // an empty wall that claims nobody joined.
    return NextResponse.json(
      { error: "roster temporarily unavailable — try again in a moment" },
      { status: 503 },
    );
  }
}
