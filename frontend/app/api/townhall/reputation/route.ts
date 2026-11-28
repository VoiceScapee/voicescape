import { NextRequest, NextResponse } from "next/server";
import { withAuth } from "@/lib/server/townhall/route-auth";
import { ipGate } from "@/lib/server/rate-limit";
import { isValidUsername } from "@/lib/identity";
import { wantsHtmlPage } from "@/lib/server/browser-redirect";
import { checkRegistration } from "@/lib/server/townhall/registry-check";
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
 * header — the JSON feed is unchanged for machines. Before redirecting,
 * the target is resolved against the on-chain Registry (the source of
 * truth for names): registry names are lowercase, so the target is
 * normalized first, and the redirect only happens for a registered name
 * — or when the registry can't be reached at all, in which case the
 * redirect still happens (fail open: the blockpage itself says the name
 * doesn't exist in plain words). A missing/malformed target, or a name
 * the registry definitively says is unregistered, keeps the JSON error
 * even for browsers: a broken request never redirects somewhere random,
 * and a human never lands on a dead page for a name that doesn't exist.
 * The JSON path passes the target through exactly as given — vote
 * tallying/matching itself is untouched.
 */
export async function GET(req: NextRequest) {
  const sp = new URL(req.url).searchParams;
  const target = sp.get("target") ?? undefined;
  if (wantsHtmlPage(req.headers.get("accept")) && target) {
    // Registry names are lowercase: normalize before the lookup and the
    // redirect, so ?target=Bacon-The-Dino lands on /bacon-the-dino.
    const name = target.trim().toLowerCase();
    if (isValidUsername(name)) {
      const registration = await checkRegistration(name);
      if (registration === "not-registered") {
        return NextResponse.json({ error: "unknown username" }, { status: 404 });
      }
      // "registered", or "unreachable" (fail open — the blockpage's own
      // not-found state covers it in words).
      return NextResponse.redirect(new URL(`/${name}`, req.url), 303);
    }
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
