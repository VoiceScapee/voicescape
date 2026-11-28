import { NextRequest, NextResponse } from "next/server";
import { withAuth } from "@/lib/server/townhall/route-auth";
import { ipGate } from "@/lib/server/rate-limit";
import { isValidUsername } from "@/lib/identity";
import { wantsHtmlPage } from "@/lib/server/browser-redirect";
import {
  castRepVote,
  defaultDeps,
  getReputation,
  type CastRepVoteBody,
} from "@/lib/server/townhall/handlers";

export const runtime = "nodejs";

/**
 * GET /api/townhall/reputation?target=&voter= → {target,up,down,score,myVote}
 *
 * A browser opening this link (Accept: text/html) is redirected to the
 * target's blockpage, which shows the same reputation as a badge in the
 * header — the JSON feed is unchanged for machines. A missing or
 * malformed target keeps the JSON error even for browsers: a broken
 * request never redirects somewhere random.
 */
export async function GET(req: NextRequest) {
  const sp = new URL(req.url).searchParams;
  const target = sp.get("target") ?? undefined;
  if (
    wantsHtmlPage(req.headers.get("accept")) &&
    target &&
    isValidUsername(target.trim())
  ) {
    // Validated against the registry username charset ([a-z0-9_-]{3,32}),
    // so the trimmed target is safe to use as a path segment unencoded.
    return NextResponse.redirect(new URL(`/${target.trim()}`, req.url), 303);
  }
  const { status, json } = await getReputation(
    defaultDeps(),
    target,
    sp.get("voter") ?? undefined,
  );
  return NextResponse.json(json, { status });
}

/**
 * POST /api/townhall/reputation {target,voter,value}
 * One vote per voter per target (changeable). 400 on self-vote.
 */
export async function POST(req: NextRequest) {
  // Per-IP flood bound in front of the per-wallet quotas and dust fees.
  const gated = await ipGate(
    req,
    "townhall",
    "IP_RATE_LIMIT_TOWNHALL",
    300,
    "too many town hall writes from this network — try again later",
  );
  if (gated) return gated;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const { status, json } = await castRepVote(defaultDeps(), withAuth((body ?? {}) as CastRepVoteBody, req));
  return NextResponse.json(json, { status });
}
