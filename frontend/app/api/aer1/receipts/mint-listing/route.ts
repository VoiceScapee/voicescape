import { NextRequest, NextResponse } from "next/server";
import { ipGate } from "@/lib/server/rate-limit";
import { mintAer1ListingReceipt } from "@/lib/server/aer1-receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/aer1/receipts/mint-listing
 * Body: { saleTx, listingId, sellerAccount, sellerUsername, amountTinybars, priceUsdCents, supersedes? }
 * → { ok, receipt, receiptUrl, replayed } | { ok:false, code, reason, retryable }
 *
 * Mint the AER-1 receipt for a settled x402 listing purchase. Anyone
 * may call it — the receipt is public by design — but nothing can be
 * invented: the payment is re-verified against the mirror node at mint
 * time (the tx must exist, be SUCCESS, credit the exact amount to the
 * seller, and its payer becomes the receipt's payer), and the award is
 * the deterministic rule (verified payment for a listing awards the
 * badge). A payment the mirror has not seen yet answers 422 with
 * retryable:true — the mint is safe to retry after settlement lands.
 *
 * Idempotent on the sale tx: a second mint for the same tx returns the
 * first receipt (replayed:true) — EXCEPT a mint WITH `supersedes`
 * naming that first receipt, which mints a new receipt that corrects
 * it (§9). The receipt mints UNSIGNED; the seller signs afterwards
 * (see /api/aer1/receipts/:id/sign) and the HCS anchor lands after
 * that (see /api/aer1/receipts/:id/anchor).
 */

function errorJson(code: string, reason: string, status: number, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ ok: false, code, reason, ...extra }, { status });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "aer1-mint",
    "IP_RATE_LIMIT_AER1_MINT",
    30,
    "receipt-mint rate limit exceeded (30/hour per IP)",
  );
  if (gated) return gated;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorJson("bad-body", "request body must be JSON", 400);
  }
  if (!body || typeof body !== "object") return errorJson("bad-body", "request body must be an object", 400);
  const b = body as Record<string, unknown>;
  const stringField = (k: string): string | null =>
    typeof b[k] === "string" && b[k].trim() ? (b[k] as string).trim() : null;
  const saleTx = stringField("saleTx");
  const listingId = stringField("listingId");
  const sellerAccount = stringField("sellerAccount");
  const sellerUsername = stringField("sellerUsername");
  const amountTinybars = stringField("amountTinybars");
  const priceUsdCents = typeof b.priceUsdCents === "number" ? b.priceUsdCents : null;
  const supersedes = typeof b.supersedes === "string" && b.supersedes.trim() ? b.supersedes.trim() : undefined;
  if (!saleTx || !listingId || !sellerAccount || !sellerUsername || !amountTinybars || priceUsdCents === null) {
    return errorJson(
      "bad-body",
      "saleTx, listingId, sellerAccount, sellerUsername, amountTinybars and priceUsdCents are required",
      400,
    );
  }
  const result = await mintAer1ListingReceipt({
    saleTx,
    listingId,
    sellerAccount,
    sellerUsername,
    amountTinybars,
    priceUsdCents,
    ...(supersedes ? { supersedes } : {}),
    origin: req.nextUrl.origin,
  });
  if (!result.ok) {
    const status = result.code === "payment-unverified" || result.code === "source-unavailable" ? 422 : 400;
    return errorJson(result.code, result.reason, status, { retryable: result.retryable ?? false });
  }
  const receiptUrl = `${req.nextUrl.origin}/receipts/aer1/${result.receipt.id}`;
  return NextResponse.json({
    ok: true,
    receipt: result.receipt,
    receiptUrl,
    attachmentsUrl: `${receiptUrl}/attachments`,
    replayed: result.replayed,
  });
}
