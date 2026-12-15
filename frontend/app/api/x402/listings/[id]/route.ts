import { NextRequest, NextResponse } from "next/server";
import { x402HTTPResourceServer } from "@x402/core/server";
import type { HTTPAdapter, HTTPRequestContext } from "@x402/core/server";
import { ipGate } from "@/lib/server/rate-limit";
import { getHbarUsdPrice } from "@/lib/x402-core";
import {
  checkBlocky402Mainnet,
  createSellerResourceServer,
  validateSellerTerms,
  X402_HBAR_ASSET_ID,
} from "@/lib/server/x402-facilitator";
import { buildSellerPaymentRequirements } from "@/lib/server/x402-seller-terms";
import { priceSellerService } from "@/lib/server/x402-seller-gateway";
import { recordX402Sale } from "@/lib/server/x402-sales";
import {
  extractCarriedRefundPromise,
  parsePinnedRefundPromise,
  refundPromiseExtension,
  refundPromiseReceiptHeaderValue,
  resolveRefundPromisePin,
  REFUND_PROMISE_EXTENSION_KEY,
  REFUND_PROMISE_RECEIPT_HEADER,
} from "@/lib/server/x402-refund-promise";
import { defaultDeps, getListingById, verifyBuySeller } from "@/lib/server/townhall/handlers";
import { hashscanTxUrl } from "@/lib/tx-proof";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET/POST /api/x402/listings/:id
 *
 * The x402 rail (payment rail 2) for marketplace listings — one rail a
 * buyer picks, alongside the 98/2 contract path (buyListing). Never the
 * default, never fused into the contract path, no contract change.
 *
 * A listing is bought exactly like a service is paid, minus the proxy:
 * there is no backing service to call — the "delivery" is the badge
 * award, which is computed from the verified sale record (badgesForUser
 * reads the x402 sale record and re-verifies the payment against the
 * mirror node). The settlement receipt + a mint URL for the AER-1
 * receipt come back in the 200 body.
 *
 * Seller binding (Clearance F3, same as the contract path): the listing
 * is resolved from the market topic and the seller is verified through
 * verifyBuySeller — the payout address must belong to the seller's
 * registered page. No terms are ever built for an unverified seller.
 *
 * payTo form: the x402 exact scheme's terms builder requires a
 * 0.0.x account id (it throws on an alias), and the live services rail
 * pays owner_account in that form. The alias form is the CONTRACT
 * path's buyListing parameter, not the x402 payTo — so this route
 * resolves the registry alias to 0.0.x via the mirror port before
 * building terms.
 *
 * Settlement, stated plainly: the x402 `exact` scheme pays the seller
 * 100% of the price in one settlement. The 2% platform share on this
 * rail is the best-effort post-payment forward (checkable at
 * /api/x402/verify-forward), NOT atomic. The atomic 98/2 split lives
 * only on the contract tip/purchase path. Settled sales are recorded
 * (x402-sales, serviceSlug null + listingId) so the trust score can
 * count them once the 2% forward is verified settled — the record is
 * only a pointer; every fact is re-read from the mirror node at check
 * time.
 *
 * Statuses:
 * Refund promise: listings declare none, so the 402 extension and the
 * receipt say so explicitly ({ status: "none" }, no url/digest) —
 * absence is stated, never left for the buyer to guess. See
 * x402-refund-promise.ts.
 *
 *   402 → unpaid (terms in PAYMENT-REQUIRED) or settlement failed.
 *   200 → paid; settlement receipt in the PAYMENT-RESPONSE header +
 *         X-Voicescape-Settlement-Tx, purchase + receipt-mint URL in
 *         the body.
 *   404 → unknown listing. 400 → not active / unpriced / over-cap /
 *         seller unverified. 502 → HBAR price or facilitator
 *         unreachable. 429 → per-IP rate limit (30/hour).
 */

const FACILITATOR_CACHE_TTL_MS = 60_000;
let facilitatorCache: { at: number; feePayer: string } | null = null;

function nextAdapter(req: NextRequest): HTTPAdapter {
  return {
    getHeader: (name: string) => req.headers.get(name) ?? undefined,
    getMethod: () => req.method,
    getPath: () => req.nextUrl.pathname,
    getUrl: () => req.url,
    getAcceptHeader: () => req.headers.get("accept") ?? "*/*",
    getUserAgent: () => req.headers.get("user-agent") ?? "",
  };
}

function errorJson(
  code: string,
  reason: string,
  status: number,
  extra: Record<string, unknown> = {},
): NextResponse {
  return NextResponse.json({ ok: false, code, reason, ...extra }, { status });
}

async function handle(req: NextRequest, listingId: string): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "x402-listing-gateway",
    "IP_RATE_LIMIT_X402_LISTING_GATEWAY",
    30,
    "x402 listing-gateway rate limit exceeded (30/hour per IP)",
  );
  if (gated) return gated;

  const deps = defaultDeps();

  // 1. Resolve the listing from the market topic.
  const listing = await getListingById(deps, listingId);
  if (!listing) {
    return errorJson("X402_LISTING_NOT_FOUND", `listing "${listingId}" not found`, 404);
  }
  if (listing.status !== "active") {
    return errorJson(
      "X402_LISTING_NOT_ACTIVE",
      `listing "${listingId}" is ${listing.status} — it cannot be bought`,
      400,
    );
  }
  if (!listing.priceUsdCents || listing.priceUsdCents <= 0) {
    return errorJson("X402_LISTING_BAD_PRICE", "listing has no price set", 400);
  }

  // 2. Verify the seller (same pre-check as the contract path): the
  // payout address must belong to the seller's registered page.
  const sellerCheck = await verifyBuySeller(deps, listingId);
  const sellerBody = sellerCheck.json as Record<string, unknown>;
  if (!sellerBody.verified || typeof sellerBody.sellerAddress !== "string") {
    return errorJson(
      "X402_LISTING_UNVERIFIED_SELLER",
      typeof sellerBody.reason === "string"
        ? sellerBody.reason
        : "this listing's seller could not be verified — do not buy",
      400,
    );
  }
  // payTo must be a 0.0.x account id (the terms builder throws on an
  // alias). Resolve the registry alias via the mirror port.
  const sellerAccount = await deps.mirror.resolveAccountId(sellerBody.sellerAddress);
  if (!sellerAccount || !/^0\.0\.\d+$/.test(sellerAccount)) {
    return errorJson(
      "X402_LISTING_UNVERIFIED_SELLER",
      "could not confirm the seller's account — try again in a moment",
      502,
    );
  }
  const sellerUsername =
    typeof listing.sellerUsername === "string" && listing.sellerUsername ? listing.sellerUsername : null;

  // 3. Price in tinybars at the live HBAR price (Math.round — same
  // rounding rule as the contract path's usdToTinybars).
  const hbarUsdPrice = await getHbarUsdPrice();
  const priced = priceSellerService({ priceUsdCents: listing.priceUsdCents }, hbarUsdPrice);
  if (!priced.ok) {
    const status = priced.code === "X402_PRICE_UNAVAILABLE" ? 502 : 400;
    const code =
      priced.code === "X402_SELLER_BAD_PRICE"
        ? "X402_LISTING_BAD_PRICE"
        : priced.code === "X402_SELLER_OVER_CAP"
          ? "X402_LISTING_OVER_CAP"
          : "X402_PRICE_UNAVAILABLE";
    return errorJson(code, priced.reason, status);
  }

  // 4. Live facilitator advertisement (cached 60s) + terms.
  let feePayer =
    facilitatorCache && Date.now() - facilitatorCache.at < FACILITATOR_CACHE_TTL_MS
      ? facilitatorCache.feePayer
      : null;
  if (!feePayer) {
    const check = await checkBlocky402Mainnet();
    if (!check.ok || !check.feePayer) {
      return errorJson(
        check.code ?? "X402_FACILITATOR_UNREACHABLE",
        check.reason ?? "facilitator unreachable",
        502,
      );
    }
    feePayer = check.feePayer;
    facilitatorCache = { at: Date.now(), feePayer };
  }
  const terms = buildSellerPaymentRequirements({
    sellerAccount,
    amountTinybars: priced.amountTinybars,
    feePayer,
    description: listing.title,
  });
  const termsCheck = validateSellerTerms(terms, feePayer);
  if (!termsCheck.ok) {
    return errorJson("X402_TERMS_INVALID", termsCheck.errors.join("; "), 502);
  }

  // 4b. Refund-promise pin: listings declare no promise, so this is the
  // explicit "none" pin (or the buyer's carried echo of it), evaluated
  // at 402 time and carried into the receipt. Never gates settlement.
  const paymentHeader =
    req.headers.get("PAYMENT-SIGNATURE") ?? req.headers.get("X-Payment") ?? undefined;
  const carriedPin = extractCarriedRefundPromise(paymentHeader);
  const refundPromisePin = await resolveRefundPromisePin({
    declared: null,
    carried: carriedPin,
    payTo: sellerAccount,
    amountTinybars: priced.amountTinybars.toString(),
    nowMs: Date.now(),
    maxAgeMs: 180_000,
    // No declaration exists to verify; a carried "promised" pin cannot
    // verify here and re-evaluates to explicit none.
    verifySignature: async () => false,
  });
  const advertisedPin = parsePinnedRefundPromise(carriedPin) ?? refundPromisePin;

  // 5. Run the request through the official x402 HTTP resource server.
  const resourceUrl = req.url;
  const httpServer = new x402HTTPResourceServer(createSellerResourceServer(), {
    [`${req.method} ${req.nextUrl.pathname}`]: {
      accepts: {
        scheme: "exact",
        network: "hedera:mainnet",
        payTo: sellerAccount,
        price: { amount: priced.amountTinybars.toString(), asset: X402_HBAR_ASSET_ID },
        maxTimeoutSeconds: 180,
        extra: { feePayer },
      },
      resource: resourceUrl,
      description: listing.title,
      serviceName: listing.title,
      extensions: { [REFUND_PROMISE_EXTENSION_KEY]: refundPromiseExtension(advertisedPin) },
    },
  });
  const context: HTTPRequestContext = {
    adapter: nextAdapter(req),
    path: req.nextUrl.pathname,
    method: req.method,
    paymentHeader,
  };
  let processed;
  try {
    await httpServer.initialize();
    processed = await httpServer.processHTTPRequest(context);
  } catch (error) {
    return errorJson(
      "X402_FACILITATOR_UNREACHABLE",
      error instanceof Error ? error.message : "payment processing failed",
      502,
    );
  }
  if (processed.type === "payment-error") {
    const { status, headers, body } = processed.response;
    return new NextResponse(
      typeof body === "string" ? body : JSON.stringify(body ?? {}),
      { status, headers: { "Content-Type": "application/json", ...headers } },
    );
  }
  if (processed.type !== "payment-verified") {
    return errorJson("X402_FACILITATOR_UNREACHABLE", "payment was not verified", 502);
  }

  // 6. Settle through the facilitator. There is no backing service to
  // proxy to — the delivery is the badge award, computed from the
  // verified sale record.
  const settled = await httpServer.processSettlement(
    processed.paymentPayload,
    processed.paymentRequirements,
  );
  if (!settled.success) {
    const { response } = settled;
    return new NextResponse(
      typeof response.body === "string" ? response.body : JSON.stringify(response.body ?? {}),
      { status: response.status, headers: { "Content-Type": "application/json", ...response.headers } },
    );
  }
  const txId = settled.transaction;
  // Record the sale for trust + forward tracking + badge award.
  // Best-effort on purpose: a KV failure must never break a paid
  // response — the money already moved — and the sale is re-read from
  // the mirror node at check time anyway, so a missed record only
  // delays trust, never invents it.
  await recordX402Sale({
    txId,
    sellerUsername: sellerUsername ?? "",
    sellerAccount,
    serviceSlug: null,
    listingId,
    amountTinybars: priced.amountTinybars.toString(),
    refundPromise: refundPromisePin,
  }).catch(() => {});
  const settlementHeaders = httpServer.createSettlementHeaders(settled);
  const receiptHeaders: Record<string, string> = {
    ...settlementHeaders,
    "X-Voicescape-Settlement-Tx": txId,
    "X-Voicescape-Settlement-HashScan": hashscanTxUrl(txId),
    [REFUND_PROMISE_RECEIPT_HEADER]: refundPromiseReceiptHeaderValue(refundPromisePin),
  };
  return NextResponse.json(
    {
      ok: true,
      purchased: true,
      listingId,
      title: listing.title,
      priceUsdCents: listing.priceUsdCents,
      amountTinybars: priced.amountTinybars.toString(),
      sellerAccount,
      ...(sellerUsername ? { sellerUsername } : {}),
      settlementTx: txId,
      hashscan: hashscanTxUrl(txId),
      refundPromise: refundPromisePin,
      verifyForward: `/api/x402/verify-forward?paymentTx=${encodeURIComponent(txId)}`,
      // The badge award is computed from this verified sale; the AER-1
      // receipt mints after the mirror node has the settlement (the
      // mint endpoint re-verifies the payment, so it is safe to retry).
      mintReceipt: `/api/aer1/receipts/mint-listing`,
      mintBody: { saleTx: txId, listingId },
      note: "Seller receives 100% of the price on this rail. The 2% platform share forwards after the sale — check it at verifyForward. The badge is awarded from this verified sale on the buyer's blockpage.",
    },
    { status: 200, headers: receiptHeaders },
  );
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return handle(req, (await params).id);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return handle(req, (await params).id);
}
