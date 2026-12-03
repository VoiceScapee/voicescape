/**
 * GET /api/agent/chat/build-credit — does the caller's wallet hold an
 * unspent 5-HBAR build payment?
 *
 * The widget queries this when the build paywall shows (and polls after
 * the visitor pays) to render "payment detected" vs "no build credit yet".
 * It answers ONLY about the caller's own session wallet — never any other
 * wallet's data. Fails closed (503) when the store is unreachable rather
 * than claiming "unpaid".
 */
import { NextRequest, NextResponse } from "next/server";

import {
  agentChatClientIp,
  buildCreditRateLimited,
} from "@/lib/agent/rate-limit";
import { checkBuildAccess } from "../metering";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { verifySessionToken } from "@/lib/server/townhall/auth";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  // Shared-KV limiter (audit M6): fails closed — a store outage answers
  // 503 (credit_unavailable) rather than serving unlimited checks.
  try {
    if (await buildCreditRateLimited(agentChatClientIp(req))) {
      return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    }
  } catch {
    return NextResponse.json({ error: "credit_unavailable" }, { status: 503 });
  }
  const cred = sessionCredentialFrom(req);
  const verified = typeof cred === "string" ? await verifySessionToken(cred) : null;
  if (verified && !verified.ok && verified.code === "unavailable") {
    // A store failure must never be reported as "unpaid" — the widget
    // would hide the pay button for a wallet that actually paid.
    return NextResponse.json({ error: "credit_unavailable" }, { status: 503 });
  }
  if (!verified || !verified.ok) {
    return NextResponse.json({ signedIn: false, hasCredit: false });
  }
  try {
    const access = await checkBuildAccess(verified.session.address);
    return NextResponse.json({ signedIn: true, hasCredit: access.allowed });
  } catch {
    return NextResponse.json({ error: "credit_unavailable" }, { status: 503 });
  }
}
