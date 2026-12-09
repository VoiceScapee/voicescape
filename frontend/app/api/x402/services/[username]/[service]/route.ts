import { NextRequest, NextResponse } from "next/server";
import { x402HTTPResourceServer } from "@x402/core/server";
import type { HTTPAdapter, HTTPRequestContext } from "@x402/core/server";
import { ipGate } from "@/lib/server/rate-limit";
import { lookupBlockpage } from "@/lib/server/mcp-tools";
import { fetchPageJsonFromIpfs } from "@/lib/server/ipfs-fetch";
import { getHbarUsdPrice } from "@/lib/x402-core";
import {
  checkBlocky402Mainnet,
  createSellerResourceServer,
  validateSellerTerms,
  X402_HBAR_ASSET_ID,
} from "@/lib/server/x402-facilitator";
import { buildSellerPaymentRequirements } from "@/lib/server/x402-seller-terms";
import {
  priceSellerService,
  probeBackingService,
  proxyToBackingService,
  resolveSellerService,
} from "@/lib/server/x402-seller-gateway";
import { recordX402Sale } from "@/lib/server/x402-sales";
import { HASHSCAN_TX_BASE } from "@/lib/tx-proof";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET/POST /api/x402/services/:username/:service
 *
 * The x402 rail (payment rail 2) for blockpage services — one rail a
 * seller offers and a buyer picks, alongside the 98/2 contract path
 * and the Squid/Axelar cross-chain method. Never the default, never
 * fused into the contract path, no contract change.
 *
 * A seller publishes a service on their blockpage (name, description,
 * priceUsdCents, endpoint — the existing self-serve flow). This route
 * is the x402 endpoint buyers pay: unpaid requests get a 402 with
 * terms from the official Hedera exact scheme (payTo = the seller's
 * on-chain wallet, HBAR only, fee-payer = Blocky402 mainnet); paid
 * requests are verified + settled through the Blocky402 facilitator
 * and then proxied to the seller's registered backing service.
 *
 * Settlement, stated plainly: the x402 `exact` scheme pays the seller
 * 100% of the price in one settlement. The 2% platform share on this
 * rail is the best-effort post-payment forward (checkable at
 * /api/x402/verify-forward), NOT atomic. The atomic 98/2 split lives
 * only on the contract tip/purchase path. Settled sales are recorded
 * (x402-sales) so the trust score can count them once the 2% forward
 * is verified settled, and a missing forward can be shown on the
 * seller's proof layer — the record is only a pointer; every fact is
 * re-read from the mirror node at check time.
 *
 * Statuses:
 *   402 → unpaid (terms in PAYMENT-REQUIRED) or settlement failed.
 *   200 → paid + backing service answered; settlement receipt in the
 *         PAYMENT-RESPONSE header + X-Voicescape-Settlement-Tx.
 *   404 → unknown username/service. 400 → unpriced / over-cap /
 *         non-https backing endpoint. 409 → backing endpoint already
 *         answers 402 itself (buyer pays it directly, no double-gate).
 *   502 → HBAR price, facilitator, or backing service unreachable —
 *         including after settlement, in which case the body carries
 *         the settlement tx id + HashScan link (money moved, service
 *         not delivered is said out loud).
 *   429 → per-IP rate limit (30/hour).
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

function hashscanTxUrl(txId: string): string {
  return `${HASHSCAN_TX_BASE}${txId}`;
}

function errorJson(
  code: string,
  reason: string,
  status: number,
  extra: Record<string, unknown> = {},
): NextResponse {
  return NextResponse.json({ ok: false, code, reason, ...extra }, { status });
}

async function handle(req: NextRequest, username: string, serviceSlug: string): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "x402-seller-gateway",
    "IP_RATE_LIMIT_X402_SELLER_GATEWAY",
    30,
    "x402 seller-gateway rate limit exceeded (30/hour per IP)",
  );
  if (gated) return gated;

  // 1. Resolve the published service. payTo comes from the on-chain owner.
  let resolved;
  try {
    resolved = await resolveSellerService(username, serviceSlug, {
      lookupBlockpage: async (name) => {
        const found = await lookupBlockpage(name);
        if (!found.found || !found.owner_account || !found.ipfs_hash) return null;
        return { owner_account: found.owner_account, ipfs_hash: found.ipfs_hash };
      },
      fetchPageJson: async (cid) => {
        try {
          return (await fetchPageJsonFromIpfs(cid)).data;
        } catch {
          return null;
        }
      },
    });
  } catch {
    return errorJson("X402_SELLER_PAGE_UNRESOLVABLE", "blockpage could not be resolved", 404);
  }
  if (!resolved.ok || !resolved.service || !resolved.sellerAccount) {
    const status = resolved.code === "X402_SELLER_SERVICE_NOT_FOUND" ? 404 : 404;
    return errorJson(resolved.code ?? "X402_SELLER_SERVICE_NOT_FOUND", resolved.reason ?? "service not found", status);
  }
  const { service, sellerAccount } = resolved;

  if (!service.endpoint.startsWith("https://")) {
    return errorJson("X402_SELLER_NO_ENDPOINT", "service backing endpoint must be https", 400);
  }

  // 2. Refuse to double-gate an endpoint that already answers 402.
  const probe = await probeBackingService(service.endpoint);
  if (!probe.ok) {
    if (probe.code === "X402_SELLER_ALREADY_GATED") {
      return errorJson(probe.code, probe.reason ?? "backing endpoint already gated", 409, {
        endpoint: service.endpoint,
      });
    }
    const status = probe.code === "X402_SELLER_ENDPOINT_UNREACHABLE" ? 502 : 400;
    return errorJson(probe.code ?? "X402_SELLER_NO_ENDPOINT", probe.reason ?? "bad endpoint", status);
  }

  // 3. Price in tinybars at the live HBAR price.
  const hbarUsdPrice = await getHbarUsdPrice();
  const priced = priceSellerService(service, hbarUsdPrice);
  if (!priced.ok) {
    const status = priced.code === "X402_PRICE_UNAVAILABLE" ? 502 : 400;
    return errorJson(priced.code, priced.reason, status);
  }

  // 4. Live facilitator advertisement (cached 60s) + terms.
  let feePayer = facilitatorCache && Date.now() - facilitatorCache.at < FACILITATOR_CACHE_TTL_MS
    ? facilitatorCache.feePayer
    : null;
  if (!feePayer) {
    const check = await checkBlocky402Mainnet();
    if (!check.ok || !check.feePayer) {
      const status = check.code === "X402_FACILITATOR_UNAUTHORIZED" ? 502 : 502;
      return errorJson(
        check.code ?? "X402_FACILITATOR_UNREACHABLE",
        check.reason ?? "facilitator unreachable",
        status,
      );
    }
    feePayer = check.feePayer;
    facilitatorCache = { at: Date.now(), feePayer };
  }
  const terms = buildSellerPaymentRequirements({
    sellerAccount,
    amountTinybars: priced.amountTinybars,
    feePayer,
    description: service.description || service.name,
  });
  const termsCheck = validateSellerTerms(terms, feePayer);
  if (!termsCheck.ok) {
    return errorJson("X402_TERMS_INVALID", termsCheck.errors.join("; "), 502);
  }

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
      description: service.description || service.name,
      serviceName: service.name,
    },
  });
  let rawBody: string | null = null;
  if (req.method !== "GET" && req.method !== "HEAD") {
    try {
      rawBody = await req.text();
    } catch {
      rawBody = null;
    }
  }
  const context: HTTPRequestContext = {
    adapter: nextAdapter(req),
    path: req.nextUrl.pathname,
    method: req.method,
    paymentHeader:
      req.headers.get("PAYMENT-SIGNATURE") ?? req.headers.get("X-Payment") ?? undefined,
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

  // 6. Settle through the facilitator, then deliver via the backing service.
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
  // Record the sale for trust + forward tracking. Best-effort on purpose:
  // a KV failure must never break a paid response — the money already
  // moved — and the sale is re-read from the mirror node at check time
  // anyway, so a missed record only delays trust, never invents it.
  // Recorded before the proxy call so the sale is kept even when the
  // backing service fails afterwards (the 502 path below).
  await recordX402Sale({
    txId,
    sellerUsername: username,
    sellerAccount,
    serviceSlug,
    amountTinybars: priced.amountTinybars.toString(),
  }).catch(() => {});
  const settlementHeaders = httpServer.createSettlementHeaders(settled);
  const receiptHeaders: Record<string, string> = {
    ...settlementHeaders,
    "X-Voicescape-Settlement-Tx": txId,
    "X-Voicescape-Settlement-HashScan": hashscanTxUrl(txId),
  };
  let proxied;
  try {
    proxied = await proxyToBackingService(
      service.endpoint,
      req.method,
      req.headers,
      rawBody,
    );
  } catch (error) {
    // Money moved, service not delivered — say so with the receipt.
    return NextResponse.json(
      {
        ok: false,
        code: "X402_SELLER_DELIVERY_FAILED",
        reason: `payment settled but the backing service did not answer: ${error instanceof Error ? error.message : "fetch failed"}`,
        settlementTx: txId,
        hashscan: hashscanTxUrl(txId),
        verifyForward: `/api/x402/verify-forward?paymentTx=${encodeURIComponent(txId)}`,
      },
      { status: 502, headers: receiptHeaders },
    );
  }
  return new NextResponse(proxied.bodyText, {
    status: proxied.status,
    headers: {
      ...(proxied.contentType ? { "Content-Type": proxied.contentType } : {}),
      ...receiptHeaders,
    },
  });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ username: string; service: string }> },
): Promise<NextResponse> {
  const { username, service } = await params;
  return handle(req, username, service);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ username: string; service: string }> },
): Promise<NextResponse> {
  const { username, service } = await params;
  return handle(req, username, service);
}
