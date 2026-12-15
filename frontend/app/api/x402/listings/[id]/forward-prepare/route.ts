import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { getX402Sale, prepareX402ListingForward } from "@/lib/server/x402-sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/x402/listings/:id/forward-prepare?paymentTx=…
 * → { ok, forward, verifyForward, note } | { ok:false, code, reason }
 *
 * The production forward mechanism's server half for x402 listing
 * sales: given a recorded sale, return the EXACT 2% transfer the
 * seller must sign (from seller, to treasury 0.0.10424063, HBAR,
 * integer tinybars). This endpoint submits nothing and signs nothing
 * and holds no key — the seller's own job (or the operator job for
 * the test) signs and submits the transfer with the seller's key, and
 * the forward is verified afterwards at /api/x402/verify-forward,
 * exactly like a service sale's forward.
 *
 * When 2% is below the dust threshold (100,000 tinybars) no forward
 * is required — the response says so (required:false) instead of
 * inventing a transfer. The 1-cent badge sale's forward is 414,095
 * tinybars at the Dec 10 live price — above dust, so REQUIRED.
 */

function errorJson(code: string, reason: string, status: number) {
  return NextResponse.json({ ok: false, code, reason }, { status });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "x402-listing-forward-prepare",
    "IP_RATE_LIMIT_X402_LISTING_FORWARD_PREPARE",
    30,
    "forward-prepare rate limit exceeded (30/hour per IP)",
  );
  if (gated) return gated;
  const listingId = (await params).id;
  const paymentTx = (req.nextUrl.searchParams.get("paymentTx") ?? "").trim();
  if (!paymentTx) return errorJson("bad-body", "paymentTx is required", 400);
  let sale;
  try {
    sale = await getX402Sale(paymentTx);
  } catch {
    // Store error is not "no sale" — say unavailable, never not-found.
    return errorJson("sale-lookup-unavailable", "sale lookup failed — try again in a moment", 503);
  }
  if (!sale || sale.listingId !== listingId) {
    return errorJson("sale-not-found", "no recorded x402 listing sale for that payment", 404);
  }
  const forward = prepareX402ListingForward(sale);
  if (!forward) {
    return errorJson("forward-unavailable", "could not compute the forward for this sale", 400);
  }
  return NextResponse.json({
    ok: true,
    forward,
    verifyForward: `/api/x402/verify-forward?paymentTx=${encodeURIComponent(sale.txId)}`,
    note: forward.required
      ? "Sign and submit this transfer with the seller's key (a plain Hedera transfer, seller → treasury). The forward is verified on the mirror node afterwards — check it at verifyForward."
      : "No forward is required for this sale: 2% is below the dust threshold (100,000 tinybars). Nothing to sign.",
  });
}
